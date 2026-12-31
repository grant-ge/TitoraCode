"""Hosted CI only. A separate helper has automatic routes and DNS disabled."""
import ctypes
import os
from pathlib import Path
import queue
import socket
import socketserver
import subprocess
import threading
import time

assert os.environ.get('TITORA_RUNNER') == 'github-hosted'
assert os.environ.get('GITHUB_ACTIONS') == 'true'
assert ctypes.windll.shell32.IsUserAnAdmin()
helper = Path(os.environ['RUNNER_TEMP']) / 'route-fixture/windows/RouteFixture.exe'
targets = ('198.51.100.77', '2001:db8::77')


class Gateway(socketserver.StreamRequestHandler):
    def handle(self):
        self.connection.settimeout(5)
        read = self.rfile.read
        assert read(1) == b'\x05' and 2 in read(read(1)[0])
        self.wfile.write(b'\x05\x02')
        assert read(1) == b'\x01'
        assert read(read(1)[0]) == b'titora'
        assert read(read(1)[0]) == b'a' * 32
        self.wfile.write(b'\x01\x00')
        assert read(3) == b'\x05\x01\x00'
        family, size = {1: (socket.AF_INET, 4), 4: (socket.AF_INET6, 16)}[read(1)[0]]
        target = socket.inet_ntop(family, read(size))
        assert target in targets and int.from_bytes(read(2), 'big') == 8443
        self.wfile.write(bytes([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
        assert read(4) == b'test'
        self.wfile.write(target.encode() + b'\n')


def check(child, expected):
    q = queue.Queue()
    threading.Thread(target=lambda: q.put(child.stdout.read(1)), daemon=True).start()
    reply = q.get(timeout=23)
    assert reply == expected, (reply, expected, child.poll())


def routes(action):
    for family, prefix, gateway in [('ipv4', targets[0] + '/32', '0.0.0.0'), ('ipv6', targets[1] + '/128', '::')]:
        subprocess.run(['netsh.exe', 'interface', family, action, 'route', prefix, 'TitoraTun',
                        gateway, 'store=active'], timeout=10, check=action == 'add')


with socketserver.ThreadingTCPServer(('127.0.0.1', 0), Gateway) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    frame = b'TTR2' + server.server_address[1].to_bytes(2, 'big') + b'a' * 32
    child = subprocess.Popen([helper], stdin=-1, stdout=-1)
    try:
        child.stdin.write(frame)
        child.stdin.flush()
        check(child, b'+')
        try:
            time.sleep(2)
            routes('add')
            for target in targets:
                with socket.create_connection((target, 8443), 6) as sock:
                    sock.sendall(b'test')
                    assert sock.makefile('rb').readline(100).strip() == target.encode()
                print('PASS Wintun local forwarding', target)
            child.stdin.write(b'?')
            child.stdin.flush()
            check(child, b'+')
        finally:
            routes('delete')
        child.stdin.close()
        check(child, b'.')
        assert child.wait(8) == 0
        print('PASS route heartbeat and release')
    finally:
        if not child.stdin.closed:
            child.stdin.close()
        if child.poll() is None:
            try:
                child.wait(10)
            except subprocess.TimeoutExpired:
                child.kill()
        server.shutdown()
        log = Path(str(helper) + '.log')
        if log.exists():
            print(log.read_text(encoding='utf-8', errors='replace')[-3800:])
