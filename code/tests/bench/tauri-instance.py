"""Run only the supplied local macOS bundle, with isolated app data."""
import os
from pathlib import Path
import plistlib
import subprocess
import sys
import tempfile
import time


def exercise(bundle, home):
    with (bundle / 'Contents/Info.plist').open('rb') as info:
        identifier = plistlib.load(info)['CFBundleIdentifier']
    if identifier not in ('com.titora.code.preview', 'com.titora.code'):
        raise ValueError('Expected a TitoraCode bundle')

    binary = bundle / 'Contents/MacOS/titora-desktop'
    marker = home / 'Library/Application Support' / identifier / 'workspace-v1/.running-v1'
    env = dict(os.environ, HOME=str(home), CFFIXED_USER_HOME=str(home), SHELL='/bin/sh')
    terminate = home / 'quit'
    subprocess.run(['clang', '-framework', 'AppKit', '-x', 'objective-c', '-', '-o', terminate],
                   input="""
#import <AppKit/AppKit.h>
int main(int argc, char **argv) {
    @autoreleasepool {
        NSRunningApplication *app =
            [NSRunningApplication runningApplicationWithProcessIdentifier:atoi(argv[1])];
        return [app terminate] ? 0 : 1;
    }
}
""", text=True, check=True)

    for crash in (True, False):
        owner = subprocess.Popen([binary], env=env)
        try:
            time.sleep(3)
            assert owner.poll() is None and marker.is_file(), 'Missing isolated owner'
            subprocess.run([binary], env=env, timeout=8, check=True)
            assert owner.poll() is None and marker.is_file(), 'Duplicate replaced owner'
            if crash:
                owner.kill()
                owner.wait(timeout=5)
                assert marker.exists(), 'Abnormal termination should retain the marker'
            else:
                subprocess.run([terminate, str(owner.pid)], timeout=5, check=True)
                assert owner.wait(timeout=10) == 0 and not marker.exists(), 'Incomplete shutdown'
        finally:
            if owner.poll() is None:
                owner.kill()
                owner.wait(timeout=5)
    print('PASS duplicate launch, crash, relaunch and clean shutdown')


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        exercise(Path(sys.argv[1]).resolve(strict=True), Path(directory))
