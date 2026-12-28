#!/usr/bin/python3 -I
"""Single Linux route lease. Only a loopback port and a fixed-size token cross stdin."""
import ctypes
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import select
import signal
import subprocess
import sys
import tempfile
import time

CORE = Path("/usr/lib/TitoraCode Preview/mihomo/mihomo")
DIGEST = "183f7f842cd7cd5d545e663c83dfa40af50dd82ed1984670157297ad1f3aa6d4"
DEVICE = "titora0"
TABLE = 20542
PRIORITY = 18420
CHECKS = ["9.9.9.9", "208.67.222.222", "2606:4700:4700::1111", "2001:4860:4860::8888"]


class Conflict(Exception):
    pass


class Desktop:
    """Do not overwrite an existing proxy or undo edits made by another app."""
    def __init__(self):
        from gi.repository import Gio, GLib
        self.gio = Gio
        self.loop = GLib.MainContext.default()
        self.saved = []
        self.settings = {name: Gio.Settings.new("org.gnome.system.proxy" + name)
                         for name in ("", ".http", ".https", ".ftp", ".socks")}

    def start(self, port, _):
        base = self.settings[""]
        if (base.get_string("mode") != "none" or self.settings[".http"].get_boolean("use-authentication")
                or any(self.settings[name].get_string("host") for name in (".ftp", ".socks"))):
            raise Conflict()
        for group in (".http", ".https"):
            self.set(group, "host", "127.0.0.1")
            self.set(group, "port", port)
        self.set("", "mode", "manual")
        self.gio.Settings.sync()
        if not self.healthy():
            raise RuntimeError()

    def set(self, group, key, value):
        from gi.repository import GLib
        item = self.settings[group]
        previous = item.get_user_value(key)
        new = GLib.Variant("s" if isinstance(value, str) else "i", value)
        if not item.is_writable(key) or not item.set_value(key, new):
            raise RuntimeError()
        self.saved.append((item, key, previous, value))

    def healthy(self):
        while self.loop.pending():
            self.loop.iteration(False)
        return all(item.get_value(key).unpack() == value for item, key, _, value in self.saved)

    def close(self):
        self.healthy()
        # A new owner may have taken over manual mode. Do not turn it off.
        replaced = any(k == "host" and obj.get_string(k) != wanted
                       or k == "port" and obj.get_int(k) != wanted
                       for obj, k, _, wanted in self.saved)
        restored = []
        for item, key, previous, value in reversed(self.saved):
            if (replaced and key == "mode") or item.get_value(key).unpack() != value:
                continue
            if previous is None:
                item.reset(key)
            else:
                item.set_value(key, previous)
            restored.append((item, key, previous))
        self.gio.Settings.sync()
        return all(obj.get_user_value(k) == prior for obj, k, prior in restored)


def ip(*args):
    result = subprocess.run(["/usr/sbin/ip", "-j", *args], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=1, check=True)
    return json.loads(result.stdout)


def paths():
    result = []
    for target in CHECKS:
        try:
            result.append(ip("route", "get", target)[0]["dev"])
        except subprocess.CalledProcessError:
            if ":" not in target:
                raise
            result.append(None)
    return result


def config(port, token):
    # The privileged engine only forwards to the verified user gateway. It
    # never loads profiles, scripts, subscription data or a REST controller.
    return {
        "mode": "rule", "log-level": "silent", "allow-lan": False, "ipv6": True,
        "profile": {"store-selected": False, "store-fake-ip": False},
        "tun": {
            "enable": True, "device": DEVICE, "stack": "mixed",
            "auto-route": True, "auto-redirect": False, "auto-detect-interface": True,
            "iproute2-table-index": TABLE, "iproute2-rule-index": PRIORITY,
            "inet6-address": ["fdfe:dcba:9876::1/126"],
            "route-exclude-address": ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                                      "169.254.0.0/16", "fc00::/7", "fe80::/10"],
            "dns-hijack": ["any:53", "tcp://any:53"],
        },
        "dns": {"enable": True, "ipv6": True, "enhanced-mode": "redir-host",
                "nameserver": ["https://223.5.5.5/dns-query", "https://1.1.1.1/dns-query"]},
        "proxies": [{"name": "Workspace", "type": "socks5", "udp": True,
                     "server": "127.0.0.1", "port": port, "username": "titora", "password": token}],
        "rules": ["PROCESS-PATH," + str(CORE) + ",DIRECT",
                  "IP-CIDR,127.0.0.0/8,DIRECT,no-resolve", "IP-CIDR,::1/128,DIRECT,no-resolve",
                  "MATCH,Workspace", "MATCH,REJECT"],
    }


def reserved():
    for family in ("-4", "-6"):
        if any(str(rule.get("table")) == str(TABLE) or PRIORITY <= rule.get("priority", -1) < PRIORITY + 20
               for rule in ip(family, "rule", "list")):
            return True
        if any(str(route.get("table")) == str(TABLE) for route in ip(family, "route", "show", "table", "all")):
            return True
    return False


class Tunnel:
    child = None
    directory = None

    def start(self, port, token):
        if os.geteuid() != 0 or not Path("/dev/net/tun").is_char_device():
            raise RuntimeError()
        os.umask(0o077)
        # The package-owned directory is shared only by this helper.
        self.lock = os.open("/usr/lib/titora-code", os.O_DIRECTORY | os.O_RDONLY)
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Conflict()
        for path in (CORE, *CORE.parents):
            meta = path.lstat()
            if path.is_symlink() or meta.st_uid != 0 or meta.st_mode & 0o022:
                raise RuntimeError()
        if not CORE.is_file() or CORE.stat().st_size > 128 * 1024 * 1024:
            raise RuntimeError()
        digest = hashlib.sha256()
        with CORE.open("rb") as binary:
            for chunk in iter(lambda: binary.read(65536), b""):
                digest.update(chunk)
        if digest.hexdigest() != DIGEST:
            raise RuntimeError()
        if reserved() or Path("/sys/class/net/" + DEVICE).exists():
            raise Conflict()
        if any(dev and dev.startswith(("tun", "tap", "wg", "tailscale", "ppp", "ipsec"))
               for dev in paths()):
            raise Conflict()
        self.directory = tempfile.TemporaryDirectory(prefix="titora-", dir="/run")
        root = self.directory.name
        settings = Path(root, "config.json")
        settings.write_text(json.dumps(config(port, token)))
        parent = os.getpid()

        def parent_guard():
            # Linux PR_SET_PDEATHSIG covers an unexpected helper death.
            if ctypes.CDLL(None).prctl(1, signal.SIGTERM, 0, 0, 0) or os.getppid() != parent:
                os._exit(1)

        # Authorization may have completed after the owner cancelled or quit.
        if select.select([0], [], [], 0)[0]:
            raise RuntimeError()
        self.child = subprocess.Popen(
            [str(CORE), "-d", root, "-f", str(settings)], cwd=root,
            env={"HOME": root, "PATH": "/usr/sbin:/usr/bin:/bin"}, preexec_fn=parent_guard,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        deadline = time.monotonic() + 6
        while time.monotonic() < deadline:
            if self.child.poll() is not None or select.select([0], [], [], 0.1)[0]:
                raise RuntimeError()
            if self.healthy():
                return
        raise RuntimeError()

    def healthy(self):
        return self.child.poll() is None and paths() == [DEVICE] * len(CHECKS)

    def close(self):
        if self.child is not None:
            self.child.terminate()
            try:
                self.child.wait(3)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait(1)
            finally:
                self.directory.cleanup()
            return not Path("/sys/class/net/" + DEVICE).exists() and not reserved()
        if self.directory:
            self.directory.cleanup()
        return True


def lease(owner, desktop):
    status = b"!"
    try:
        ready = select.select([0], [], [], 5)[0]
        frame = os.read(0, 38) if ready else b""
        port = int.from_bytes(frame[4:6], "big")
        if len(frame) != 38 or port < 1024 or not valid(frame, desktop):
            raise ValueError()
        if select.select([0], [], [], 0)[0]:
            raise RuntimeError()
        owner.start(port, frame[6:].decode("ascii"))
        os.write(1, b"+")
        status = b"R"
        while select.select([0], [], [], 35)[0]:
            if os.read(0, 1) != b"?":
                status = b"."
                break
            if not owner.healthy():
                break
            os.write(1, b"+")
    except Conflict:
        status = b"#"
    except Exception:
        pass
    finally:
        try:
            if not owner.close():
                status = b"X"
        except Exception:
            status = b"X"
        os.write(1, status)


def valid(frame, desktop):
    if desktop:
        return frame[:4] == b"TTP2" and frame[6:] == bytes(32)
    return frame[:4] == b"TTR2" and re.fullmatch(b"[a-fA-F0-9]{32}", frame[6:])


if __name__ == "__main__":
    if len(sys.argv) == 1 and os.geteuid() == 0:
        lease(Tunnel(), False)
    elif sys.argv[1:] == ["desktop"] and os.geteuid() != 0:
        lease(Desktop(), True)
    else:
        sys.exit(1)
