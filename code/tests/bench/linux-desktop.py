"""Local fixtures only. Never exercise TUN in the runner's network namespace."""
import base64
import http.server
import json
import os
from pathlib import Path
import select
import socket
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

    class Proxy(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            expected = b"Basic " + base64.b64encode(b"titora:fixture")
            if self.headers.get("Proxy-Authorization", "").encode() != expected:
                self.send_response(407)
                self.send_header("Proxy-Authenticate", 'Basic realm="test"')
                self.end_headers()
                return
            if self.path == "http://browser.test/isolated":
                passed.set()
            self.send_response(200)
            self.send_header("Content-Type", "text/html")
            self.end_headers()
            self.wfile.write(b'<script>if (!window.api && !window.__TAURI_INTERNALS__) fetch("/isolated")</script>')

    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), Proxy) as server, tempfile.TemporaryDirectory() as profile:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        root = ROOT / "browser"
        proc = subprocess.Popen(["/usr/bin/python3", "-I", str(root / "linux.py"),
                                 (root / "home.html").read_text()], stdin=-1, stdout=-1)
        request = dict(port=server.server_port, password="fixture", chinese=False,
                       profile=profile, locale="en-US", url="http://browser.test/")
        exchange(proc, json.dumps(request).encode() + b"\n", b"ready\n")
        assert passed.wait(12), "No authenticated WebKit request from isolated page"
        for _ in range(5):
            exchange(proc, b'{"url":"http://browser.test/"}\n', b"ready\n")
        exchange(proc, b'{"url":"http://browser.test/"}\n', b"limit\n")
        close(proc)
        server.shutdown()


def desktop():
    # The parent and helper share an isolated dconf database in a private bus.
    assert os.environ["GSETTINGS_BACKEND"] == "keyfile"
    def setting(group, name, value=None):
        args = ["gsettings", "set" if value else "get", "org.gnome.system.proxy" + group, name]
        if value:
            args.append(value)
        return subprocess.check_output(args, text=True).strip()

    def start(expect):
        proc = subprocess.Popen(["/usr/bin/python3", "-I", str(ROOT / "network/linux_route.py"), "desktop"],
                                stdin=-1, stdout=-1)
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
    proc = start(b"+")
    setting("", "mode", "auto")
    close(proc)
    assert setting("", "mode") == "'auto'"


def tun():
    assert os.geteuid() == 0
    assert os.readlink("/proc/self/ns/net") != os.readlink("/proc/1/ns/net")
    assert socket.if_nameindex() == [(1, "lo")]
    def ip(*args):
        return subprocess.check_output(["ip", *args], text=True).strip()

    ip("link", "set", "lo", "up")
    ip("link", "add", "eth0", "type", "dummy")
    ip("link", "set", "eth0", "up")
    ip("addr", "add", "10.0.4.31/22", "dev", "eth0")
    ip("-6", "addr", "add", "2001:db8::2/64", "dev", "eth0", "nodad")
    ip("route", "add", "default", "via", "10.0.4.1")
    ip("-6", "route", "add", "default", "via", "2001:db8::1")
    helper = "/usr/lib/titora-code/route"
    frame = b"TTR2" + (43761).to_bytes(2, "big") + b"a" * 32
    before = [ip(f, "rule", "show") for f in ("-4", "-6")]
    for explicit in (True, False):
        proc = subprocess.Popen([helper], stdin=-1, stdout=-1)
        exchange(proc, frame, b"+")
        exchange(proc, b"?", b"+")
        assert "dev titora0" in ip("route", "get", "9.9.9.9")
        assert "dev titora0" in ip("-6", "route", "get", "2001:4860:4860::8888")
        assert "dev eth0" in ip("route", "get", "10.0.5.188")
        if explicit:
            exchange(proc, b"-", b".")
        close(proc)
        assert before == [ip(f, "rule", "show") for f in ("-4", "-6")]
        assert "titora0" not in ip("link", "show")
        assert "dev eth0" in ip("route", "get", "9.9.9.9")


if __name__ == "__main__":
    if sys.argv[1:] == ["tun"]:
        tun()
    else:
        desktop()
        browser()
