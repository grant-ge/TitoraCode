"""Assemble the browser and sign nested code from the inside out."""
import json
import os
import plistlib
import shutil
import subprocess
import tempfile
from pathlib import Path

root = Path(os.environ['TITORA_CODE_ROOT'])
destination = os.environ.get('TITORA_CEF_DEST')
identifier = 'com.titora.code.browser' + ('' if destination else '.preview')
release = json.loads((root / 'package.json').read_text())['version']

def sign(path, renderer=False):
    flags = ['-s', '-']
    if destination:
        flags = ['--timestamp', '--options', 'runtime', '-s', os.environ['APPLE_SIGNING_IDENTITY']]
        if renderer:
            jit = Path(tmp) / 'jit.plist'
            jit.write_bytes(plistlib.dumps({'com.apple.security.cs.allow-jit': True}))
            flags.extend(['--entitlements', jit])
    subprocess.run(['codesign', '-f', *flags, path], check=True)

def bundle(parent, name, executable, suffix=''):
    app = parent / (name + '.app') / 'Contents'
    (app / 'MacOS').mkdir(parents=True)
    (app / 'Resources').mkdir()
    info = dict(CFBundleName=name, CFBundleExecutable=name,
                CFBundleIdentifier=identifier + suffix,
                CFBundlePackageType='APPL', CFBundleVersion=release, CFBundleShortVersionString=release,
                NSHighResolutionCapable=True, LSUIElement=bool(suffix), LSMinimumSystemVersion='13.0')
    (app / 'Info.plist').write_bytes(plistlib.dumps(info))
    shutil.copy2(executable, app / 'MacOS' / name)
    return app

name = 'Titora Browser'
kit = 'Chromium Embedded Framework'
with tempfile.TemporaryDirectory(dir='.') as tmp:
    app = bundle(Path(tmp), name, 'browser')
    fw = app / 'Frameworks'
    dest = fw / (kit + '.framework')
    version = dest / 'Versions/A'
    shutil.copytree(Path('sdk/Release') / dest.name, version, symlinks=True)
    (dest / 'Versions/Current').symlink_to('A')
    for path in ['Resources', 'Libraries', kit]:
        (dest / path).symlink_to('Versions/A/' + path)
    # CEF resolves the full locale only if the macOS resource folder exists.
    resources = version / 'Resources'
    for target, source in [('ja_JP','ja'), ('de_DE','de'), ('ko_KR','ko'),
                           ('zh_HK','zh_TW'), ('en_SG','en_GB'), ('en_AU','en_GB')]:
        for src in resources.glob(source + '*.lproj'):
            if src.stem == source or src.stem[len(source):] in ('_MASCULINE','_FEMININE','_NEUTER'):
                shutil.copytree(src, resources / src.name.replace(source, target, 1))
    for lib in (version / 'Libraries').glob('*.dylib'):
        sign(lib)
    sign(dest)
    for kind in ['Renderer', 'GPU', 'Plugin', 'Alerts', '']:
        title = name + ' Helper' + (' (' + kind + ')' if kind else '')
        sign(bundle(fw, title, 'helper', '.helper' + kind.lower()).parent, renderer=kind == 'Renderer')
    shutil.copy2('sdk/LICENSE.txt', app / 'Resources')
    shutil.copy2('sdk/CREDITS.html', app / 'Resources')
    shutil.copy2(root / 'src-tauri/src/browser/home.html', app / 'Resources')
    shutil.copy2(root / 'resources/icon.icns', app / 'Resources')
    plist = app / 'Info.plist'
    metadata = plistlib.loads(plist.read_bytes())
    metadata['CFBundleIconFile'] = 'icon.icns'
    plist.write_bytes(plistlib.dumps(metadata))
    sign(app.parent)
    subprocess.run(['codesign', '--verify', '--strict', '--deep', app.parent], check=True)
    final = (Path(destination) if destination else root / 'release/cef') / app.parent.name
    final.parent.mkdir(parents=True, exist_ok=True)
    if destination and final.exists():
        raise RuntimeError('Refusing to overwrite an existing nested app')
    if final.exists():
        final.rename(Path(tmp) / 'previous.app')
    app.parent.rename(final)
