import { createHash, createPublicKey, verify, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { readFile, writeFile, rename, rm, stat, link, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { verifyDMG, installMac } from './mac-update.mjs';

export const defaults = 'https://github.com/hayate-agent/desktop';
const keys = ['MCowBQYDK2VwAyEAT64u7MfwgZVTowFmsRQjEoLFY/oqM5jQCjnKOZsjZ94=', 'MCowBQYDK2VwAyEAc2m5B/KparurrL9Y5GdBW53+PUnx9+hU33jm5U9dPN4='];
const name = 'Hayate-x86_64.AppImage';
const versionPattern = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
export function newer(next,current) {
  if (!versionPattern.test(next) || !versionPattern.test(current)) return false;
  const a=next.split('.').map(Number), b=current.split('.').map(Number);
  for(let i=0;i<3;i++) if(a[i]!==b[i]) return a[i]>b[i];
  return false;
}
export function source(input) {
  const url = new URL(input);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/^\/[\w-]+\/[\w.-]+\/?$/.test(url.pathname)) throw Error('HTTPS repository URL required');
  const repo = url.pathname.replace(/\/$/,'').replace(/\.git$/,'');
  const github = url.origin === 'https://github.com';
  return { url:url.origin+repo, api:(github?'https://api.github.com':url.origin+'/api/v1')+'/repos'+repo, github };
}
export function validate(data,version,publicKeys=keys) {
  const m=data?.manifest;
  if (m?.version!==version || !versionPattern.test(version) || m.name!==name || !Number.isSafeInteger(m.size) || m.size<1 || m.size>1073741824 || !/^[a-f0-9]{64}$/.test(m.sha256) ||
    !publicKeys.some(key=>verify(null,Buffer.from(JSON.stringify(m)), createPublicKey({format:'der',type:'spki',key:Buffer.from(key,'base64')}),Buffer.from(data.signature,'base64')))) throw Error('Invalid release signature');
  return m;
}
async function matches(path,m) {
  try {
    if ((await stat(path)).size!==m.size) return false;
    const hash=createHash('sha256'); for await(const b of createReadStream(path)) hash.update(b);
    return hash.digest('hex')===m.sha256;
  } catch { return false; }
}
async function smallJson(r) {
  const chunks=[];let size=0;
  for await (const chunk of r.body) { if ((size+=chunk.length)>1024*1024) throw Error('Excess release metadata'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString());
}
export async function updater({dir,image,version,vault,notify,send=fetch,publicKeys=keys,mac=false,verifyMac=verifyDMG,replaceMac=installMac}) {
  const path=join(dir,'updates.json');
  let config=await readFile(path,'utf8').then(JSON.parse).catch(e=>{if(e.code!=='ENOENT')throw e;return {url:defaults};});
  let pending,task,state='idle',lastPrompt;
  const status=()=>({version,url:config.url,hasKey:!!config.sealed,state,next:pending?.manifest.version,enabled:!!image});
  async function configure({url,token,remove}) {
    if(task)throw Error('Update in progress');
    const next={url:source(url).url};
    if(token){
      if(!vault.isEncryptionAvailable() || vault.getSelectedStorageBackend?.()==='basic_text')throw Error('Secure storage unavailable');
      next.sealed=vault.encryptString(token).toString('base64');
    } else if(!remove && config.url===next.url)next.sealed=config.sealed;
    await writeFile(path+'.new',JSON.stringify(next),{mode:0o600});await rename(path+'.new',path);
    config=next;pending=undefined;lastPrompt=undefined;state='idle';return status();
  }
  async function download() {
    const src=source(config.url);
    const token=config.sealed && vault.decryptString(Buffer.from(config.sealed,'base64'));
    const get=async (url,asset=false)=>{
      const headers={'User-Agent':'Hayate-Agent/1.0','Accept':asset?'application/octet-stream':'application/json'};
      if(token)headers.Authorization=(src.github?'Bearer ':'token ')+token;
      let r=await send(url,{headers,redirect:'manual',signal:AbortSignal.timeout(asset?600000:25000)});
      if(asset && [301,302,303,307,308].includes(r.status)) {
        const target=new URL(r.headers.get('location'),url);
        if(target.protocol!=='https:' || target.username || target.password)throw Error('Invalid asset redirect');
        r=await send(target.href,{redirect:'error',signal:AbortSignal.timeout(600000)});
      }
      if(!r.ok)throw Error(`Release HTTP ${r.status}`);return r;
    };
    state='checking';
    const release=await smallJson(await get(src.api+'/releases/latest'));
    const next=String(release.tag_name).replace(/^v/,'');
    if(!versionPattern.test(next) || release.draft || release.prerelease)throw Error('Invalid stable release');
    if(!newer(next,version)){state='current';pending=undefined;return;}
    const asset=filename=>{
      const entry=release.assets.find(a=>a.name===filename);
      if(!entry)throw Error('Incomplete release');
      if(src.github){if(!Number.isSafeInteger(entry.id))throw Error('Invalid GitHub asset');return src.api+'/releases/assets/'+entry.id;}
      const target=new URL(entry.browser_download_url);
      if(target.origin!==new URL(src.url).origin || target.username || target.password || !target.href.startsWith(src.url+'/releases/download/'))throw Error('Unexpected asset URL');
      return target.href;
    };
    if(!image){state='unsupported';return;}
    const file=mac?`Hayate-${next}-arm64.dmg`:name;
    let data,m;
    if(mac){
      const entry=release.assets.find(a=>a.name===file);
      if(!entry){state='current';return;}
      if(!Number.isSafeInteger(entry.size)||entry.size<=0||entry.size>1073741824)throw Error('Invalid DMG size');
      const checksum=await get(asset(file+'.sha256'),true);
      const chunks=[];let total=0;
      for await(const b of checksum.body){if((total+=b.length)>512)throw Error('Invalid checksum');chunks.push(b);}
      const line=Buffer.concat(chunks).toString().trim();const sha256=line.slice(0,64);
      if(!/^[a-f0-9]{64}$/.test(sha256)||line!==`${sha256}  ${file}`)throw Error('Invalid checksum');
      m={name:file,version:next,size:entry.size,sha256}; data={manifest:m};
    } else {data=await smallJson(await get(asset('update.json'),true));m=validate(data,next,publicKeys);}
    const ready=mac?join(dir,`update-${m.sha256}.dmg`):image+'.update-'+m.sha256;
    if(!await matches(ready,m)) {
      state='downloading'; const temp=ready+'.'+randomUUID();
      try {
        const response=await get(asset(file),true);
        await pipeline(response.body,async function* (stream) {let size=0;for await(const chunk of stream){if((size+=chunk.length)>m.size)throw Error('Oversize update');yield chunk;}},createWriteStream(temp,{flags:'wx',mode:0o600}));
        if(!await matches(temp,m))throw Error('Update checksum mismatch');
        await rename(temp,ready);
      } finally { await rm(temp,{force:true}); }
    }
    if(mac)await verifyMac(ready);
    pending={...data,ready};state='ready';
    if(lastPrompt!==m.sha256){lastPrompt=m.sha256;notify(next);}
  }
  async function check(){
    if(!task)task=download().catch(e=>{state=pending?'ready':'error';throw e;}).finally(()=>{task=undefined;});
    await task;return status();
  }
  async function install(){
    if(task)await task;
    if(!pending || !image)throw Error('No update staged');
    const m=mac?pending.manifest:validate(pending,pending.manifest.version,publicKeys);
    if(!newer(m.version,version)||!await matches(pending.ready,m))throw Error('Staged update invalid');
    if(mac){const path=await replaceMac(pending.ready,image,m.version);pending=undefined;state='installed';return path;}
    const backup=image+'.previous',tmp=backup+'.'+randomUUID();
    await chmod(pending.ready,0o755); await link(image,tmp);
    try { await rename(tmp,backup); await rename(pending.ready,image); } finally { await rm(tmp,{force:true}); }
    pending=undefined;state='installed';return image;
  }
  return {status,configure,check,install};
}
