"""Trusted release host only: sign a verified local Apple Silicon preview, notarize and staple."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shlex
import subprocess as sp
import tempfile


def run(*args, capture=False, timeout=300):
    return sp.run(args, check=True, timeout=timeout, text=True, stdout=sp.PIPE if capture else None).stdout


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('preview', type=Path)
    parser.add_argument('--sha256', required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    os.umask(0o077)
    os.environ['PATH'] = '/usr/bin:/bin:/usr/sbin:/sbin'
    identity = os.environ['MAC_SIGN_IDENTITY']
    keychain = Path(os.environ['MAC_SIGN_KEYCHAIN']).resolve(strict=True)
    password_file = Path(os.environ['MAC_SIGN_PASSWORD_FILE'])
    auth = ['--key', os.environ['ASC_KEY_PATH'], '--key-id', os.environ['ASC_KEY_ID'], '--issuer', os.environ['ASC_ISSUER_ID']]
    if not re.fullmatch('[A-F0-9]{40}', identity) or password_file.stat().st_mode & 0o077:
        raise ValueError('Check identity fingerprint and signing file permissions')
    args.out.mkdir(exist_ok=True, parents=True)
    with open(keychain.parent/'.release.lock', 'a') as lock, tempfile.TemporaryDirectory(dir=args.out) as temp:
        fcntl.flock(lock, fcntl.LOCK_EX)
        work = Path(temp)
        mount = work/'mount'; mount.mkdir()
        stage = work/'stage'; stage.mkdir()
        app = stage/'Hayate.app'; contents = app/'Contents'
        preview = work/'input.dmg'
        run('cp', args.preview, preview)
        if hashlib.sha256(preview.read_bytes()).hexdigest() != args.sha256:
            raise ValueError('Wrong preview digest')
        run('hdiutil','attach','-nobrowse','-readonly','-mountpoint',mount,preview)
        try:
            if (mount/'Hayate.app').is_symlink(): raise ValueError('Unexpected app symlink')
            run('ditto',mount/'Hayate.app',app)
        finally:
            run('hdiutil','detach',mount)
        run('codesign','--verify','--strict',app)
        for path in app.rglob('*'):
            if path.is_symlink() and not path.resolve().is_relative_to(app.resolve()):
                raise ValueError('External link in app')
        info = plistlib.loads((contents/'Info.plist').read_bytes())
        version = info['CFBundleShortVersionString']
        if info['CFBundleIdentifier'] != 'net.hayate.desktop' or not re.fullmatch(r'\d+\.\d+\.\d+',version):
            raise ValueError('Wrong bundle identifier or version')
        filename = f'Hayate-{version}-arm64.dmg'
        dmg = work/filename
        if (args.out/filename).exists(): raise FileExistsError(filename)
        jit = {'com.apple.security.cs.allow-jit':True}
        for name,extra in [('jit',{}),('main',{'com.apple.security.device.audio-input':True}),('node',{'com.apple.security.cs.allow-unsigned-executable-memory':True})]:
            (work/name).write_bytes(plistlib.dumps({**jit,**extra}))
        def sign(path, ent=None):
            flags = ['--entitlements',work/ent] if ent else []
            run('codesign','--force','--sign',identity,'--keychain',keychain,'--options','runtime','--timestamp',*flags,path)
        old = shlex.split(run('security','list-keychains','-d','user',capture=True))
        try:
            command = shlex.join(['unlock-keychain','-p',password_file.read_text().strip(),str(keychain)])
            sp.run(['security','-i'],input=command+'\n',text=True,capture_output=True,check=True,timeout=15)
            run('security','list-keychains','-d','user','-s',*old,keychain)
            if identity not in run('security','find-identity','-v','-p','codesigning',keychain,capture=True):
                raise ValueError('Signing identity unavailable')
            for path in contents.rglob('*'):
                if path.is_symlink() or not path.is_file(): continue
                if path.suffix in ('.node','.dylib') or path.name in ('app_shim_loader','chrome_crashpad_handler','ShipIt'):
                    if 'Mach-O' in run('file','-b',path,capture=True): sign(path)
            sign(contents/'Resources/node','node')
            for path in (contents/'Frameworks').glob('*.framework'): sign(path)
            for helper in (contents/'Frameworks').glob('*.app'):
                suffix = helper.stem.replace('Electron Helper','').strip(' ()').lower()
                run('plutil','-replace','CFBundleIdentifier','-string','net.hayate.desktop.helper'+('.'+suffix if suffix else ''),helper/'Contents/Info.plist')
                sign(helper,'jit')
            sign(app,'main')
            run('codesign','--verify','--deep','--strict',app)
            (stage/'Applications').symlink_to('/Applications')
            run('hdiutil','create','-quiet','-volname','Hayate','-srcfolder',stage,'-format','UDZO','-fs','HFS+',dmg)
            sign(dmg)
        finally:
            try: run('security','lock-keychain',keychain)
            finally: run('security','list-keychains','-d','user','-s',*old)
        result = json.loads(run('xcrun','notarytool','submit',dmg,*auth,'--output-format','json',capture=True,timeout=900))
        print('Apple submission:',result['id'],flush=True)
        # Preserve a submitted image even if the Apple wait is interrupted.
        submitted = args.out/(result['id']+'.dmg'); dmg.rename(submitted)
        status = json.loads(run('xcrun','notarytool','wait',result['id'],*auth,'--output-format','json','--timeout','25m',capture=True,timeout=1560))
        if status['status'] != 'Accepted': raise RuntimeError(status['status'])
        run('xcrun','stapler','staple',submitted)
        run('xcrun','stapler','validate',submitted)
        run('spctl','--assess','--type','open','--context','context:primary-signature','-vv',submitted)
        run('hdiutil','attach','-nobrowse','-readonly','-mountpoint',mount,submitted)
        try: run('spctl','--assess','--type','execute','-vv',mount/'Hayate.app')
        finally: run('hdiutil','detach',mount)
        submitted.rename(args.out/filename)
        digest = hashlib.sha256((args.out/filename).read_bytes()).hexdigest()
        (args.out/(filename+'.sha256')).write_text(f'{digest}  {filename}\n')
        print(filename,digest)


if __name__ == '__main__': main()
