"""Dispatch web links to an isolated debug bundle without changing system defaults."""
import os
import pathlib
import json
import signal
import subprocess
import tempfile
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from queue import Queue
from threading import Thread

ROOT = pathlib.Path(__file__).resolve().parents[2]
APP = ROOT / 'src-tauri/target/debug/bundle/macos/TitoraLinkTest.app'
HOST = APP / 'Contents/MacOS/titora-desktop'
BROWSER = ROOT / 'release/titora-browser/Titora Browser.app/Contents/MacOS/Titora Browser'


def processes():
    lines = subprocess.check_output(['ps', '-axww', '-o', 'pid,ppid,comm'], text=True, timeout=5)
    return [(int(pid), int(parent), os.path.normpath(path)) for pid, parent, path in
            (line.split(None, 2) for line in lines.splitlines()[1:])]


def running():
    rows = processes()
    hosts = [pid for pid, _, path in rows if path == str(HOST)]
    children = [pid for pid, parent, path in rows if path == str(BROWSER) and parent in hosts]
    return hosts, children


class Page(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        body = b'<!doctype html><title>Link test</title>'
        self.send_response(200)
        if self.path.startswith('/cold'):
            self.send_header('Set-Cookie', 'link_test=1; Path=/; SameSite=Lax')
        self.send_header('Content-Type', 'text/html')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)
        if self.path != '/favicon.ico':
            self.server.seen.put((self.path, self.headers.get('Cookie', '')))


def exercise(home, server):
    server.seen = Queue()
    Thread(target=server.serve_forever, daemon=True).start()
    base = f'http://127.0.0.1:{server.server_port}'
    target = ['open', '-a', str(APP)]
    launch = ['--env', 'TITORA_MOLIO_PREVIEW=1', '--env', f'HOME={home}',
              '--env', f'CFFIXED_USER_HOME={home}']
    cold = '/cold?state=a%2Fb'
    subprocess.run(target + launch + [base + cold + '#section'], check=True, timeout=10)
    assert server.seen.get(timeout=25) == (cold, '')
    original = running()
    assert len(original[0]) == len(original[1]) == 1, (original, [p for p in processes() if p[1] in original[0]])
    for path in ('/warm', '/another'):
        subprocess.run(target + [base + path], check=True, timeout=10)
        assert server.seen.get(timeout=15) == (path, 'link_test=1')
        assert running() == original
    print('PASS Launch Services cold and warm web links, single host, single browser and shared cookie')


if __name__ == '__main__':
    info = json.loads(subprocess.check_output(['plutil', '-convert', 'json', '-o', '-', APP / 'Contents/Info.plist']))
    assert info['CFBundleIdentifier'] == 'com.titora.code.linktest'
    assert info['CFBundleURLTypes'][0]['CFBundleURLSchemes'] == ['http', 'https']
    assert BROWSER.is_file() and not running()[0]
    with tempfile.TemporaryDirectory() as home, ThreadingHTTPServer(('127.0.0.1', 0), Page) as server:
        try:
            exercise(home, server)
        finally:
            server.shutdown()
            hosts, children = running()
            for pid in hosts:
                os.kill(pid, signal.SIGTERM)
            deadline = time.monotonic() + 6
            while any(pid in hosts + children for pid, _, _ in processes()):
                if time.monotonic() > deadline:
                    raise RuntimeError('Test workspace or browser did not exit')
                time.sleep(0.1)
