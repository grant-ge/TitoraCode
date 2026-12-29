"""Local fixtures only. Never exercise TUN in the runner's network namespace."""
import base64
import http.server
import json
import os
from pathlib import Path
import select
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading

ROOT = Path(__file__).resolve().parents[2] / "src-tauri/src"


def exchange(process, message, expect):
    process.stdin.write(message)
    process.stdin.flush()
    assert select.select([process.stdout], [], [], 15)[0], "No helper reply"
    reply = process.stdout.read(len(expect))
    assert reply == expect, (reply, expect)


def close(process):
    process.stdin.close()
    assert process.wait(timeout=9) == 0


def browser():
    passed = threading.Event()
    embedded = threading.Event()
    frame = threading.Event()

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            expected = b"Basic " + base64.b64encode(b"titora:fixture")
            if self.headers.get("Proxy-Authorization", "").encode() != expected:
                self.send_response(407)
                self.send_header("Proxy-Authenticate", 'Basic realm="test"')
                self.end_headers()
                return
            if self.path == "http://browser.test/isolated" and "fixture=ok" in self.headers.get("Cookie", ""):
                passed.set()
            elif self.path == "http://browser.test/embedded":
                embedded.set()
            elif self.path == "http://frame.test/loaded":
                frame.set()
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            if self.path == "http://browser.test/":
                self.send_header("Set-Cookie", "fixture=ok; SameSite=Lax; Path=/")
            self.end_headers()
            if self.path == "http://frame.test/":
                self.wfile.write(b'<script>fetch("/loaded")</script>')
            elif self.path == "http://browser.test/":
                self.wfile.write(b"""<!doctype html><body>
                  <script>
                    addEventListener('message', event => {
                      if (event.data === 'inline') fetch('/embedded')
                    })
                    localStorage.setItem('probe', 'ok')
                    if (!window.api && !window.__TAURI_INTERNALS__ &&
                        localStorage.getItem('probe') === 'ok' &&
                        Intl.DateTimeFormat().resolvedOptions().timeZone === 'America/Chicago')
                      fetch('/isolated')
                  </script>
                  <iframe srcdoc="<script>parent.postMessage('inline', '*')</script>"></iframe>
                  <iframe src="http://frame.test/"></iframe>""")

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as server, tempfile.TemporaryDirectory() as profile:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        root = ROOT / "browser"
        proc = subprocess.Popen(["/usr/bin/python3", "-I", str(root / "linux.py"),
                                 (root / "home.html").read_text()], stdin=-1, stdout=-1,
                                env=dict(os.environ, TZ="America/Chicago"))
        request = dict(port=server.server_port, password="fixture", chinese=False,
                       profile=profile, locale="en-US", url="http://browser.test/")
        # A non-directory profile must be reported without exposing its path.
        bad = subprocess.run(["/usr/bin/python3", "-I", str(root / "linux.py"), ""],
                             input=json.dumps(dict(request, profile="/dev/null/child")).encode() + b"\n",
                             stdout=-1, timeout=12)
        assert bad.returncode != 0 and bad.stdout == b"store\n", bad.stdout
        exchange(proc, json.dumps(request).encode() + b"\n", b"ready\n")
        assert passed.wait(12), "Check WebKit isolation, proxy, storage, cookies and JS time zone"
        assert embedded.wait(6), "Inline iframe should run scripts and post messages"
        assert frame.wait(6), "Cross-origin iframe should load through the authenticated proxy"
        for _ in range(8):
            exchange(proc, b'{"url":"","activation":"_TIME0"}\n', b"ready\n")
        # Open past the old six-tab limit on the authenticated route.
        for _ in range(7):
            exchange(proc, b'{"url":"http://browser.test/"}\n', b"ready\n")
        exchange(proc, b'{"url":""}\n', b"ready\n")
        exchange(proc, b'{"url":"http://browser.test/","newWindow":true}\n', b"ready\n")
        close(proc)
        # The status bar sends no URL. Test that path without any proxy or
        # public network request, including the second tab and shutdown.
        empty = subprocess.Popen(["/usr/bin/python3", "-I", "-c", (root / "linux.py").read_text(),
                                  "<html><title>Offline</title></html>"], stdin=-1, stdout=-1)
        initial = dict(request, url="", port=0, password="", locale="", chinese=True)
        exchange(empty, json.dumps(initial).encode() + b"\n", b"ready\n")
        exchange(empty, b'{"url":""}\n', b"ready\n")
        close(empty)
        server.shutdown()


def desktop():
    # The parent and helper share an isolated dconf database in a private bus.
    assert os.environ["GSETTINGS_BACKEND"] == "keyfile"
    def setting(group, name, value=None):
        args = ["gsettings", "set" if value else "get", "org.gnome.system.proxy" + group, name]
        if value:
            args.append(value)
        return subprocess.check_output(args, text=True).strip()

    helper = ["/usr/bin/python3", "-I", str(ROOT / "network/linux_route.py")]
    state = Path(os.environ["XDG_STATE_HOME"]) / "titoracode/gnome-proxy-v1.json"

    def start(expect, *args):
        proc = subprocess.Popen([*helper, "desktop", *args], stdin=-1, stdout=-1)
        exchange(proc, b"TTP2" + (43123).to_bytes(2, "big") + bytes(32), expect)
        return proc

    setting(".http", "port", "41234")
    proc = start(b"+")
    assert setting("", "mode") == "'manual'"
    assert setting(".https", "host") == "'127.0.0.1'"
    assert setting(".http", "port") == "43123"
    exchange(proc, b"?", b"+")
    close(start(b"#"))
    close(proc)
    assert setting("", "mode") == "'none'"
    assert setting(".http", "port") == "41234"
    assert not state.exists()
    # SIGKILL denies the helper any chance to run finally, just like power loss.
    proc = start(b"+")
    assert state.stat().st_mode & 0o077 == 0
    proc.kill()
    proc.wait(timeout=5)
    assert setting("", "mode") == "'manual'"
    subprocess.run([*helper, "recover"], timeout=5, check=True)
    assert setting("", "mode") == "'none'" and not state.exists()
    assert setting(".http", "port") == "41234"
    proc = start(b"+")
    proc.kill()
    proc.wait(timeout=5)
    close(start(b"+"))
    assert setting("", "mode") == "'none'"
    # Simulate a legacy installation. Never take over an untracked port
    # automatically, with stale consent, or when a listener has reappeared.
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        old = listener.getsockname()[1]
        for name in (".http", ".https"):
            setting(name, "host", "127.0.0.1")
            setting(name, "port", str(old))
        setting("", "mode", "manual")
        stale = b"L" + old.to_bytes(2, "big")
        close(start(stale))
        close(start(stale, "1024"))
        assert setting("", "mode") == "'manual'"
        listener.listen()
        close(start(b"#", str(old)))
        assert setting(".https", "port") == str(old)
    close(start(b"+", str(old)))
    assert setting("", "mode") == "'none'"
    proc = start(b"+")
    proc.kill()
    proc.wait(timeout=5)
    setting(".http", "host", "other.example")
    subprocess.run([*helper, "recover"], timeout=5, check=True)
    assert setting(".http", "host") == "'other.example'"
    assert setting("", "mode") == "'manual'"
    close(start(b"#"))
    setting("", "mode", "none")
    state.write_text("corrupt")
    proc = start(b"+")
    setting("", "mode", "auto")
    close(proc)
    assert setting("", "mode") == "'auto'"
    close(start(b"#"))


class TestGateway(socketserver.StreamRequestHandler):
    """A loopback SOCKS fixture. No outbound connections."""
    def handle(self):
        self.connection.settimeout(4)
        read = self.rfile.read
        assert read(1) == bytes([5])
        assert 2 in read(read(1)[0])
        self.wfile.write(bytes([5, 2]))
        assert read(1) == bytes([1])
        assert read(read(1)[0]) == b"titora"
        assert read(read(1)[0]) == b"a" * 32
        self.wfile.write(bytes([1, 0]))
        assert read(3) == bytes([5, 1, 0])
        family, length = {1: (socket.AF_INET, 4), 4: (socket.AF_INET6, 16)}[read(1)[0]]
        destination = socket.inet_ntop(family, read(length))
        assert int.from_bytes(read(2), "big") == 8443
        self.wfile.write(bytes([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
        assert read(4) == b"test"
        self.wfile.write(destination.encode() + bytes([10]))


def tun():
    assert os.geteuid() == 0
    assert os.readlink("/proc/self/ns/net") != os.readlink("/proc/1/ns/net")
    assert socket.if_nameindex() == [(1, "lo")]
    def ip(*args):
        return subprocess.check_output(["ip", *args], text=True).strip()

    ip("link", "set", "lo", "up")
    ip("link", "add", "eth0", "type", "dummy")
    ip("link", "set", "eth0", "up")
    ip("addr", "add", "192.168.76.2/24", "dev", "eth0")
    ip("-6", "addr", "add", "2001:db8::2/64", "dev", "eth0", "nodad")
    ip("route", "add", "default", "via", "192.168.76.1")
    ip("-6", "route", "add", "default", "via", "2001:db8::1")
    helper = "/usr/lib/titora-code/route"
    gateway = socketserver.ThreadingTCPServer(("127.0.0.1", 0), TestGateway)
    threading.Thread(target=gateway.serve_forever, daemon=True).start()
    frame = b"TTR2" + gateway.server_address[1].to_bytes(2, "big") + b"a" * 32
    before = [ip(f, "rule", "show") for f in ("-4", "-6")]
    # Simulate a user cancelling the app while an authorization dialog is open.
    # Both the frame and EOF must be present before the helper gets the pipe.
    read_fd, write_fd = os.pipe()
    os.write(write_fd, frame)
    os.close(write_fd)
    stale = subprocess.run([helper], stdin=read_fd, stdout=-1, timeout=12, check=True)
    os.close(read_fd)
    assert stale.stdout == b"!" and "titora0" not in ip("link", "show")
    for explicit in (True, False):
        proc = subprocess.Popen([helper], stdin=-1, stdout=-1)
        exchange(proc, frame, b"+")
        exchange(proc, b"?", b"+")
        assert "dev titora0" in ip("route", "get", "9.9.9.9")
        assert "dev titora0" in ip("-6", "route", "get", "2001:4860:4860::8888")
        assert "dev eth0" in ip("route", "get", "192.168.76.3")
        # Plain sockets ignore proxy environment variables and must reach the
        # loopback gateway via the installed TUN. No outside interface exists.
        for target in ("9.9.9.9", "2001:4860:4860::8888"):
            with socket.create_connection((target, 8443), 5) as client:
                client.sendall(b"test")
                assert client.makefile("rb").readline(100).strip() == target.encode()
        if explicit:
            exchange(proc, b"-", b".")
        close(proc)
        assert before == [ip(f, "rule", "show") for f in ("-4", "-6")]
        assert "titora0" not in ip("link", "show")
        assert "dev eth0" in ip("route", "get", "9.9.9.9")

    # An IPv4-only Wi-Fi network used to fail the six-second readiness check.
    # Adding an IPv6 uplink during a lease must not create a direct path.
    ip("-6", "route", "del", "default")
    ip("-6", "addr", "del", "2001:db8::2/64", "dev", "eth0")
    proc = subprocess.Popen([helper], stdin=-1, stdout=-1)
    try:
        exchange(proc, frame, b"+")
        assert "dev titora0" in ip("route", "get", "9.9.9.9")
        assert "dev eth0" in ip("route", "get", "192.168.76.3")
        # Model a blocked synthetic return peer in the disposable namespace.
        # Routing checks alone used to pass while a new TCP handshake hung.
        ip("rule", "add", "priority", "900", "to", "198.18.0.2/32", "unreachable")
        try:
            with socket.create_connection(("9.9.9.9", 8443), 5) as client:
                client.sendall(b"test")
                assert client.makefile("rb").readline(100).strip() == b"9.9.9.9"
        finally:
            ip("rule", "del", "priority", "900")
        ip("-6", "addr", "add", "2001:db8::2/64", "dev", "eth0", "nodad")
        ip("-6", "route", "add", "default", "via", "2001:db8::1")
        exchange(proc, b"?", b"+")
        target = "2001:4860:4860::8888"
        route = subprocess.run(["ip", "-6", "route", "get", target], capture_output=True)
        assert route.returncode == 2 or b"dev titora0" in route.stdout, route
        exchange(proc, b"-", b".")
    finally:
        close(proc)
    assert "dev eth0" in ip("-6", "route", "get", target)
    assert before == [ip(f, "rule", "show") for f in ("-4", "-6")]
    assert "titora0" not in ip("link", "show")
    gateway.shutdown()
    gateway.server_close()


if __name__ == "__main__":
    if sys.argv[1:] == ["tun"]:
        tun()
    elif sys.argv[1:] == ["browser"]:
        browser()
    else:
        with tempfile.TemporaryDirectory() as state:
            os.environ["XDG_STATE_HOME"] = state
            desktop()
        browser()
