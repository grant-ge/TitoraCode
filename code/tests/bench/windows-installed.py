"""Installed x64 NSIS smoke. Only for a disposable Windows CI user."""
import base64
import ctypes
import hashlib
import http.server
import json
import os
from pathlib import Path
import queue
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import winreg

assert os.environ.get("GITHUB_ACTIONS") == "true" and sys.platform == "win32"
root = Path(os.environ["ProgramFiles"]) / "TitoraCode"
app = root / "titora-desktop.exe"
browser = root / "windows" / "TitoraBrowser.exe"
route = root / "windows" / "TitoraRoute.exe"
engine = root / "mihomo" / "mihomo.exe"
manifest = json.loads(Path("build/mihomo-resources.json").read_text())
for file in (app, browser, route, engine, engine.with_name("wintun.dll")):
    assert file.is_file(), file
for key, file in [("windows-amd64", engine), *[(s,engine.with_name(s)) for s in ("geoip-cn.mrs","geosite-cn.mrs")]]:
    assert hashlib.sha256(file.read_bytes()).hexdigest() == manifest[key]
for scheme in ("http","https"):
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, r"Software\TitoraCode\Capabilities\URLAssociations") as k:
        assert winreg.QueryValueEx(k,scheme)[0] == "TitoraCode.URL"


def run(exe, *args, **env):
    return subprocess.Popen([exe, *args], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                            env={**os.environ, **env})


def reply(child, data, expected):
    if data:
        child.stdin.write(data)
        child.stdin.flush()
    result = queue.Queue()
    threading.Thread(target=lambda: result.put(child.stdout.read(len(expected))),daemon=True).start()
    actual = result.get(timeout=25)
    assert actual == expected, (actual,expected,child.poll())


def wait_for(fn, seconds=18):
    until = time.monotonic() + seconds
    while time.monotonic() < until:
        if fn():
            return
        time.sleep(.15)
    raise AssertionError("Timed out waiting for " + fn.__name__)


def workspace():
    user = ctypes.windll.user32
    hwnd = user.FindWindowW(None, "TitoraCode")
    return hwnd and user.IsWindowVisible(hwnd)


def test_app():
    with run(app) as process:
        try:
            wait_for(workspace)
            assert process.poll() is None
            with run(app) as second:
                try:
                    assert second.wait(15) == 0
                finally:
                    if second.poll() is None:
                        second.kill()
            assert process.poll() is None
        finally:
            hwnd = ctypes.windll.user32.FindWindowW(None, "TitoraCode")
            if hwnd:
                ctypes.windll.user32.PostMessageW(hwnd,0x10,0,0)
            if process.poll() is None:
                try:
                    process.wait(12)
                except subprocess.TimeoutExpired:
                    process.kill()
                    raise
    print("PASS installed workspace and activation")


def test_desktop():
    settings = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER,settings,0,winreg.KEY_READ|winreg.KEY_SET_VALUE) as key:
        def value(name):
            try:
                return winreg.QueryValueEx(key,name)
            except FileNotFoundError:
                return None
        initial = {name:value(name) for name in ("ProxyServer","ProxyEnable","AutoConfigURL")}
        assert not any(item and item[0] for item in (initial["ProxyEnable"],initial["AutoConfigURL"]))
        with socket.socket() as sock:
            sock.bind(("127.0.0.1",0))
            port = sock.getsockname()[1]
            frame = b"TTP2" + struct.pack("!H",port) + bytes(32)
            try:
                for action in ("normal","crash","external"):
                    child = run(route)
                    try:
                        reply(child,frame,b"+")
                        assert value("ProxyServer")[0] == "127.0.0.1:" + str(port)
                        assert value("ProxyEnable")[0] == 1
                        reply(child,b"?",b"+")
                        if action == "crash":
                            child.kill()
                            child.wait(5)
                            subprocess.run([route,"--recover"],check=True,timeout=10)
                        elif action == "external":
                            winreg.SetValueEx(key,"ProxyServer",0,winreg.REG_SZ,"127.0.0.1:12345")
                            reply(child,b"?",b"R")
                            assert value("ProxyServer")[0] == "127.0.0.1:12345"
                            with run(route) as conflict:
                                reply(conflict,frame,b"#")
                            break
                        else:
                            child.stdin.close()
                            reply(child,None,b".")
                        child.wait(5)
                        assert all(value(n) == old for n,old in initial.items())
                    finally:
                        if child.poll() is None:
                            child.stdin.close()
                            child.wait(5)
            finally:
                for n,old in initial.items():
                    if old is None:
                        if value(n) is not None:
                            winreg.DeleteValue(key,n)
                    else:
                        winreg.SetValueEx(key,n,0,old[1],old[0])
                for opt in (39,37):
                    ctypes.windll.wininet.InternetSetOptionW(None,opt,None,0)
    print("PASS system proxy restore, crash recovery, conflict and external changes")


def test_browser():
    token = "abcd" * 8
    auth = "Basic " + base64.b64encode(("titora:" + token).encode()).decode()
    events = queue.Queue()
    class Proxy(http.server.BaseHTTPRequestHandler):
        def log_message(self,*args):
            pass

        def do_GET(self):
            if not self.path.startswith("http://browser.test/"):
                return self.send_error(404)
            if self.headers.get("Proxy-Authorization") != auth:
                self.send_response(407)
                self.send_header("Proxy-Authenticate",'Basic realm="test"')
                self.end_headers()
                return
            if "/ok" in self.path:
                events.put(self.headers.get("Cookie"))
            self.send_response(200)
            self.send_header("Content-Type","text/html")
            self.end_headers()
            if "/ok" not in self.path:
                self.wfile.write(b"""<script>if (!window.__TAURI_INTERNALS__ && !window.api &&
                    Intl.DateTimeFormat().resolvedOptions().timeZone==='Asia/Tokyo'){
                    document.cookie='tested=1; path=/';fetch('/ok')}</script>""")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder, http.server.ThreadingHTTPServer(("127.0.0.1",0),Proxy) as server:
        threading.Thread(target=server.serve_forever,daemon=True).start()
        with run(browser,TZ="Asia/Tokyo") as child:
            try:
                for i in range(2):
                    req = dict(profile=folder,port=server.server_port,password=token,locale="ja-JP",url="http://browser.test/",newWindow=bool(i))
                    reply(child,(json.dumps(req)+"\n").encode(),b"ready\n")
                    assert events.get(timeout=20) == "tested=1"
                child.stdin.close()
                assert child.wait(timeout=10)==0
            finally:
                if child.poll() is None:
                    child.kill()
                server.shutdown()
    print("PASS WebView2 authenticated proxy, timezone, isolated bridge and two windows")


if __name__ == "__main__":
    import traceback
    failed = []
    for test in (test_app, test_desktop, test_browser):
        try:
            test()
        except Exception:
            traceback.print_exc()
            failed.append(test.__name__)
    assert not failed, failed
