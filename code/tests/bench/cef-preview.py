"""Offline preview check with real Mihomo, a disposable profile and mock Keychain."""
import json
import os
import queue
import select
import socket
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

events = queue.Queue()
diagnostics = Path.home() / 'Library/Logs/DiagnosticReports'
started = time.time_ns()
binary = Path(sys.argv[1] if len(sys.argv) == 2 else 'release/a8/Titora Browser.app/Contents/MacOS/Titora Browser').resolve()
core = Path('dist/tauri-assets/mihomo/mihomo').resolve()

class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        if self.path != '/':
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header('Content-Type', 'text/html')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(b"""<script>
            const results = [navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone,
              localStorage.getItem('check'), document.cookie]
            localStorage.setItem('check', 'saved')
            document.cookie = 'check=ok; Max-Age=3600'
            fetch('/report', {method:'POST',body:JSON.stringify(results)})
            </script>""")

    def do_POST(self):
        if self.path == '/report':
            events.put(json.loads(self.rfile.read(int(self.headers['Content-Length']))) +
                       [self.headers.get('Proxy-Authorization'), self.headers.get('Accept-Language').split(',')[0]])
        self.send_response(204)
        self.end_headers()

def run(profile, port, locale, zone, expected):
    env = dict(HOME=profile, CFFIXED_USER_HOME=profile, TZ=zone, PATH='/usr/bin:/bin')
    config = dict(profile=profile + '/profile', port=port, password='local-test' if expected else 'wrong',
                  url=f'http://browser.test:{server.server_port}/', locale=locale, fixture=True)
    # Start on the bundled home page, then dispatch a normal link over the
    # same control pipe. A missing home resource must fail the signed build.
    target = config['url']
    config['url'] = ''
    with subprocess.Popen([binary], stdin=subprocess.PIPE, stdout=subprocess.PIPE, env=env) as app:
        try:
            for msg in (config, {'url': ''}, {'url': target}):
                app.stdin.write((json.dumps(msg) + '\n').encode())
                app.stdin.flush()
                assert select.select([app.stdout], [], [], 12)[0], 'startup timeout'
                ack = app.stdout.readline()
                if expected is None:
                    assert not ack and events.empty(), 'failed proxy auth must prevent navigation'
                    return
                assert ack == b'ready\n', ack
            result = events.get(timeout=5)
            assert result == [locale, zone, *expected, None, locale], result
        finally:
            app.stdin.close()
            try:
                app.wait(timeout=4)
            except subprocess.TimeoutExpired:
                app.kill()
                app.wait()
                raise
            assert app.returncode == 0, app.returncode

with tempfile.TemporaryDirectory() as profile, ThreadingHTTPServer(('127.0.0.1', 0), Site) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(('127.0.0.1', 0))
        port = sock.getsockname()[1]
    cfg = {'mixed-port': port, 'allow-lan': False, 'authentication': ['titora:local-test'],
           'hosts': {'browser.test': '127.0.0.1'}, 'dns': {'enable': False}, 'tun': {'enable': False},
           'rules': ['DOMAIN,proxy-check.titora.invalid,REJECT', 'DOMAIN,browser.test,DIRECT', 'MATCH,REJECT']}
    Path(profile, 'config.yaml').write_text(json.dumps(cfg))
    with subprocess.Popen([core, '-d', profile], env={'HOME':profile}, stdout=subprocess.DEVNULL) as proxy:
        try:
            for _ in range(50):
                try:
                    socket.create_connection(('127.0.0.1', port), timeout=.2).close()
                    break
                except OSError:
                    time.sleep(.05)
            assert proxy.poll() is None
            run(profile, port, 'ja-JP', 'Asia/Tokyo', None)
            run(profile, port, 'ja-JP', 'Asia/Tokyo', [None, ''])
            run(profile, port, 'en-SG', 'Asia/Singapore', ['saved', 'check=ok'])
        finally:
            proxy.terminate()
            try:
                proxy.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proxy.kill()
    server.shutdown()
    # Chromium launches a final cleanup process after the window has closed.
    # A successful browser exit alone missed a nested-bundle startup crash.
    time.sleep(5)
    for report in diagnostics.glob('Titora Browser*.ips'):
        if report.stat().st_mtime_ns >= started:
            raise RuntimeError('Browser or helper crash during the check: ' + report.name)
    print('PASS CEF, Mihomo auth failure and recovery, locale change and persisted site data')
