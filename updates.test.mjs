import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { source, newer, updater, validate, defaults } from './updates.mjs';
const {publicKey, privateKey}=generateKeyPairSync('ed25519');
const publicKeys=[publicKey.export({format:'der',type:'spki'}).toString('base64')];
const imageData=Buffer.from('test AppImage');
const manifest={name:'Hayate-x86_64.AppImage',version:'0.3.0',size:imageData.length,sha256:createHash('sha256').update(imageData).digest('hex')};
const signed={manifest,signature:sign(null,Buffer.from(JSON.stringify(manifest)),privateKey).toString('base64')};
test('locked release identities and strict upgrades',()=>{
  assert(newer('1.10.0','1.9.9'));for(const v of ['1.2.0','0.9.3','1.3.0-rc','3.0','1.2.0.1'])assert(!newer(v,'1.2.0'));
  assert.equal(source(defaults).api,'https://api.github.com/repos/hayate-agent/desktop');
  for(const url of ['http://example.org/o/r','https://foo@bar/a/b','https://example.com/o/r?token=key','https://example.com/o/../r'])assert.throws(()=>source(url));
  assert.throws(()=>validate(signed,'0.3.0'));assert.throws(()=>validate({...signed,manifest:{...manifest,size:2}},'0.3.0',publicKeys));
});
test('macOS requires trusted DMG before prompt, explicit restart and an unchanged download',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mac-update-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file='Hayate-0.3.0-arm64.dmg',assets=[{name:file,id:1,size:imageData.length},{name:file+'.sha256',id:2}];
  let trusted=false,prompts=0,applied=false;
  const send=async path=>path.endsWith('/latest')?Response.json({tag_name:'v0.3.0',assets}):path.endsWith('/2')?new Response(`${manifest.sha256}  ${file}\n`):new Response(imageData);
  const u=await updater({dir,image:'/Applications/Hayate.app',version:'0.2.0',mac:true,send,notify:()=>prompts++,verifyMac:async()=>{if(!trusted)throw Error('wrong team');},replaceMac:async(path,app,version)=>{assert.equal(version,'0.3.0');assert.deepEqual(await readFile(path),imageData);applied=true;return app;}});
  await assert.rejects(u.check(),/wrong team/);assert.equal(prompts,0);trusted=true;
  assert.equal((await u.check()).state,'ready');assert.equal(prompts,1);assert(!applied);
  await u.install();assert(applied);
});
for(const github of [true,false])test(`${github?'GitHub':'Forgejo'} signed download, deferred restart, rollback copy and tamper rejection`,async t=>{
  const dir=await mkdtemp(join(tmpdir(),'hayate-update-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const image=join(dir,'Hayate.AppImage');await writeFile(image,'old');
  const url=github?defaults:'https://forge.example/team/desktop'; const api=source(url).api;
  const assets=['update.json',manifest.name].map((name,i)=>({name,id:i+1,browser_download_url:`${url}/releases/download/v0.3.0/${name}`}));
  let prompts=0,downloads=0,broken=true;
  const send=async (target,options)=>{
    if(target==='https://assets.example/file'){assert(!options.headers?.Authorization);downloads++;return new Response(broken?'bad':imageData);}
    if(!github)assert.equal(options.headers.Authorization,'token example-only');
    if(target===api+'/releases/latest')return Response.json({tag_name:'v0.3.0',assets});
    if(target===(github?api+'/releases/assets/1':assets[0].browser_download_url))return Response.json(signed);
    assert.equal(target,github?api+'/releases/assets/2':assets[1].browser_download_url);
    return new Response(null,{status:302,headers:{location:'https://assets.example/file'}});
  };
  const vault={isEncryptionAvailable:()=>true,encryptString:v=>Buffer.from(v),decryptString:b=>b.toString()};
  const u=await updater({dir,image,version:'0.2.0',vault,send,publicKeys,notify:()=>prompts++});
  if(!github)await u.configure({url,token:'example-only'});
  await assert.rejects(u.check(),/checksum/);assert.equal(prompts,0);broken=false;
  await Promise.all([u.check(),u.check()]);await u.check();assert.equal(prompts,1);assert.equal(downloads,2);
  assert.equal(await readFile(image,'utf8'),'old');
  await writeFile(image+'.update-'+manifest.sha256,'tampered');await assert.rejects(u.install(),/invalid/);
  await u.check();await u.install();assert.deepEqual(await readFile(image),imageData);assert.equal(await readFile(image+'.previous','utf8'),'old');
});
