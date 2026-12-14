// CI publisher. Run only on main, after the build job, with a repository-scoped token.
import { readFile, stat } from 'node:fs/promises';
import { openAsBlob, createReadStream } from 'node:fs';
import { createHash, sign } from 'node:crypto';
import { basename } from 'node:path';
const { RELEASE_API:api, RELEASE_REPO:repo, RELEASE_TOKEN:token, RELEASE_SHA:sha, HAYATE_LINUX_SIGNING_KEY:key } = process.env;
const github = new URL(api).hostname === 'api.github.com';
const {version} = JSON.parse(await readFile('package.json'));
if (!/^\d+\.\d+\.\d+$/.test(version) || !key || !token || !/^[a-f0-9]{40}$/.test(sha)) throw Error('Release configuration missing');
const tag = 'v'+version;
const base = `${api}/repos/${repo}`;
async function request(path, method='GET', data, type) {
  const url = path.startsWith('https://') ? path : base + path;
  if (new URL(url).origin !== new URL(api).origin && !(github && new URL(url).origin === 'https://uploads.github.com')) throw Error('Unexpected release origin');
  const r = await fetch(url,{method,headers:{Authorization:(github?'Bearer ':'token ')+token,'User-Agent':'Hayate-Agent/1.0', ...(type?{'Content-Type':type}:data && !(data instanceof FormData)?{'Content-Type':'application/json'}:{})},redirect:'error',body:!data?undefined:type||data instanceof FormData?data:JSON.stringify(data),signal:AbortSignal.timeout(600000)});
  if (r.status===404 && method==='GET') return null;
  if (!r.ok) throw Error(`${method} ${new URL(url).pathname}: ${r.status}`);
  return r.status===204?null:r.json();
}
const existing = await request('/releases/tags/'+tag);
if (existing && !existing.draft) {
  if (!['Hayate-x86_64.AppImage','update.json','SHA256SUMS'].every(name => existing.assets?.some(a => a.name === name && a.size > 0))) throw Error('Published release incomplete');
  console.log('Existing release unchanged:',tag,existing.target_commitish,'requested revision:',sha,'Bump package version to publish new code.'); process.exit(0);
}
const image = 'dist/Hayate-x86_64.AppImage';
const size = (await stat(image)).size;
if (size < 50000000) throw Error('Incomplete AppImage');
const hash = createHash('sha256'); for await (const chunk of createReadStream(image)) hash.update(chunk);
const digest = hash.digest('hex');
const manifest = { version, name:basename(image), size, sha256:digest };
const signature = sign(null,Buffer.from(JSON.stringify(manifest)),key).toString('base64');
const files = [[manifest.name, await openAsBlob(image)],['update.json',new Blob([JSON.stringify({manifest,signature})])],['SHA256SUMS',new Blob([`${digest}  ${manifest.name}\n`])]];
const release = existing || await request('/releases','POST',{tag_name:tag,target_commitish:sha,name:`Hayate Desktop ${tag} · Linux x86_64`,draft:true,prerelease:false,body:'Download **Hayate-x86_64.AppImage**, enable execution and open it. No archive or separate Node installation. Automatic updates: Settings → Updates.'});
if (!release.draft || release.target_commitish !== sha) throw Error('Unexpected draft owner or revision');
for (const [name,blob] of files) {
  const old=release.assets?.find(a=>a.name===name);
  if(old) await request(`/releases/${release.id}/assets/${old.id}`,'DELETE');
  const path=`/releases/${release.id}/assets?name=${encodeURIComponent(name)}`;
  const form=new FormData(); form.append('attachment',blob,name);
  const asset = github ? await request('https://uploads.github.com/repos/'+repo+path,'POST',blob,'application/octet-stream') : await request(path,'POST',form);
  if(asset.name!==name || asset.size!==blob.size) throw Error('Release upload incomplete: '+name);
  console.log('Uploaded',name,blob.size);
}
const published = await request('/releases/'+release.id,'PATCH',{draft:false});
if (published.draft || published.tag_name!==tag) throw Error('Release not published');
console.log(published.html_url);
