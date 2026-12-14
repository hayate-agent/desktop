import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, dirname, basename } from 'node:path';
import { mkdtemp, rm, rename, lstat, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
const exec = promisify(execFile);
const requirement = 'anchor apple generic and certificate leaf[subject.OU] = "TMHNA2JLUR" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
const run = async (path,...args) => (await exec(path,args,{timeout:120000})).stdout.trim();
export async function verifyDMG(path) {
  await run('/usr/bin/codesign','--verify','--strict','-R='+requirement,path);
  await run('/usr/sbin/spctl','--assess','--type','open','--context','context:primary-signature',path);
}
async function verifyApp(app, version) {
  await run('/usr/bin/codesign','--verify','--deep','--strict','-R='+requirement+' and identifier "net.hayate.desktop"',app);
  await run('/usr/sbin/spctl','--assess','--type','execute',app);
  const actual = await run('/usr/bin/plutil','-extract','CFBundleShortVersionString','raw','-o','-',join(app,'Contents/Info.plist'));
  if(actual!==version) throw Error('Unexpected Hayate version');
}
export async function installMac(dmg,app,version) {
  if(process.platform!=='darwin' || !app.endsWith('.app') || (await realpath(app))!==app || app.startsWith('/Volumes/') || app.includes('/AppTranslocation/')) throw Error('Move Hayate to a writable Applications folder first.');
  await verifyDMG(dmg);
  const parent=dirname(app), stage=await mkdtemp(join(parent,'.hayate-update-'));
  const candidate=join(stage,'Hayate.app'), previous=join(stage,'Previous.app');
  let preserve=false;
  try {
    const mount=await mkdtemp(join(tmpdir(),'hayate-dmg-'));
    await run('/usr/bin/hdiutil','attach','-nobrowse','-readonly','-mountpoint',mount,dmg);
    try {
      const source=join(mount,'Hayate.app');
      if(!(await lstat(source)).isDirectory()) throw Error('Missing Hayate.app');
      await verifyApp(source,version);
      await run('/usr/bin/ditto',source,candidate);
      await verifyApp(candidate,version);
    } finally { await run('/usr/bin/hdiutil','detach',mount); await rm(mount,{recursive:true,force:true}); }
    await rename(app,previous);preserve=true;
    try { await rename(candidate,app); }
    catch(e){await rename(previous,app);preserve=false;throw e;}
    return join(app,'Contents/MacOS',basename(process.execPath));
  } finally { if(!preserve)await rm(stage,{recursive:true,force:true}); }
}
