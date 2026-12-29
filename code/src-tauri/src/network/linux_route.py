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

CORE = Path("/usr/lib/TitoraCode/mihomo/mihomo")
DIGEST = "183f7f842cd7cd5d545e663c83dfa40af50dd82ed1984670157297ad1f3aa6d4"
DEVICE = "titora0"
TABLE = 20542
PRIORITY = 18420
CHECKS = ["9.9.9.9", "208.67.222.222", "2606:4700:4700::1111", "2001:4860:4860::8888"]


class Conflict(Exception):
    pass


class StaleProxy(Exception):
    def __init__(self, port):
        self.port = port


class Desktop:
    """Keep an on-disk undo record across logout, power loss and SIGKILL."""
    keys = ((".http", "host"), (".http", "port"), (".https", "host"),
            (".https", "port"), ("", "mode"))

    def __init__(self, confirmed=None):
        from gi.repository import Gio, GLib
        self.gio = Gio
        self.loop = GLib.MainContext.default()
        self.settings = {name: Gio.Settings.new("org.gnome.system.proxy" + name)
                         for name in ("", ".http", ".https", ".ftp", ".socks")}
        self.confirmed = confirmed
        self.saved = None
        self.lock = None
        self.directory = Path(GLib.get_user_state_dir()) / "titoracode"
        self.record = self.directory / "gnome-proxy-v1.json"

    def acquire(self):
        os.umask(0o077)
        self.directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock = os.open(self.directory, os.O_DIRECTORY | os.O_RDONLY | os.O_NOFOLLOW)
        info = os.fstat(self.lock)
        if info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise RuntimeError()
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise Conflict()

    def read(self, user=False):
        while self.loop.pending():
            self.loop.iteration(False)
        values = []
        for group, key in self.keys:
            item = self.settings[group]
            val = item.get_user_value(key) if user else item.get_value(key)
            values.append(None if val is None else val.unpack())
        return values

    @staticmethod
    def target(port):
        return ["127.0.0.1", port, "127.0.0.1", port, "manual"]

    def write(self, index, value):
        from gi.repository import GLib
        group, key = self.keys[index]
        item = self.settings[group]
        if not item.is_writable(key):
            raise RuntimeError()
        if value is None:
            item.reset(key)
        elif not item.set_value(key, GLib.Variant("i" if key == "port" else "s", value)):
            raise RuntimeError()

    def remember(self, port, before):
        data = json.dumps([port, before], ensure_ascii=False).encode()
        if len(data) > 8192:
            raise RuntimeError()
        with tempfile.NamedTemporaryFile(dir=self.directory, delete=False) as f:
            try:
                f.write(data)
                f.flush()
                os.fsync(f.fileno())
                os.replace(f.name, self.record)
                os.fsync(self.lock)
            finally:
                Path(f.name).unlink(missing_ok=True)
        self.saved = port, before

    def forget(self):
        self.record.unlink(missing_ok=True)
        os.fsync(self.lock)
        self.saved = None

    def extra_proxy(self):
        return (self.settings[".http"].get_boolean("use-authentication")
                or any(self.settings[name].get_string("host") for name in (".ftp", ".socks")))

    @staticmethod
    def unused(port):
        # Only an explicit refusal qualifies. A timeout might be a busy owner.
        import errno
        import socket
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
            sock.settimeout(0.3)
            return sock.connect_ex(("127.0.0.1", port)) == errno.ECONNREFUSED

    def recover(self):
        if not self.record.exists():
            return
        try:
            with open(self.record, "rb") as f:
                data = f.read(8193)
            port, before = json.loads(data)
            if not (len(data) <= 8192 and type(port) is int and 1024 <= port <= 65535
                    and isinstance(before, list) and len(before) == 5 and before[4] in (None, "none")
                    and all(before[i] is None or isinstance(before[i], str) for i in (0, 2))
                    and all(before[i] is None or (type(before[i]) is int and 0 <= before[i] <= 65535)
                            for i in (1, 3))):
                raise ValueError()
        except (ValueError, TypeError):
            # Invalid records never supply values for a settings write.
            self.forget()
            return
        current = self.read()
        target = self.target(port)
        # A different manual proxy or PAC belongs to someone else. Never
        # restore over it. Disabled mode can also be an interrupted write.
        if current[4] != "none" and (current != target or self.extra_proxy()):
            self.forget()
            return
        if current[4] == "manual" and not self.unused(port):
            raise Conflict()
        self.saved = port, before
        if not self.close():
            raise RuntimeError()

    def start(self, port, _):
        self.acquire()
        self.recover()
        current = self.read()
        if self.extra_proxy():
            raise Conflict()
        if current[4] != "none":
            old = current[1]
            if old < 1024 or current != self.target(old) or not self.unused(old):
                raise Conflict()
            # Older releases left no proof of ownership. Only a matching
            # second, explicit user action can retire a dead loopback proxy.
            if self.confirmed != old:
                raise StaleProxy(old)
            if self.read() != current or not self.unused(old):
                raise Conflict()
            self.write(4, "none")
            self.gio.Settings.sync()
        before = self.read(user=True)
        if self.read()[4] != "none" or before[4] not in (None, "none"):
            raise Conflict()
        if select.select([0], [], [], 0)[0]:
            raise RuntimeError()
        self.remember(port, before)
        if self.read(user=True) != before:
            self.forget()
            raise Conflict()
        for index, value in enumerate(self.target(port)):
            self.write(index, value)
        self.gio.Settings.sync()
        if not self.healthy():
            raise RuntimeError()

    def healthy(self):
        return self.read() == self.target(self.saved[0])

    def close(self):
        if self.saved is None:
            return True
        port, before = self.saved
        current = self.read()
        target = self.target(port)
        if current[4] != "none" and current != target:
            self.forget()
            return True
        # Disable first. Only undo values still matching this lease.
        restored = []
        for index in reversed(range(len(self.keys))):
            if current[index] == target[index]:
                self.write(index, before[index])
                restored.append(index)
        self.gio.Settings.sync()
        check = self.read(user=True)
        if any(check[i] != before[i] for i in restored):
            return False
        self.forget()
        return True


def ip(*args):
    result = subprocess.run(["/usr/sbin/ip", "-j", *args], stdin=subprocess.DEVNULL,
                            stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=1, check=True,
                            env={"LC_ALL": "C", "PATH": "/usr/sbin:/usr/bin:/bin"})
    return json.loads(result.stdout)


def paths():
    result = []
    for target in CHECKS:
        try:
            result.append(ip("route", "get", target)[0]["dev"])
        except subprocess.CalledProcessError as error:
            # Only an explicit ENETUNREACH means there is no IPv6 path.
            if (":" not in target or error.returncode != 2
                    or error.stderr.strip() != b"RTNETLINK answers: Network is unreachable"):
                raise
            result.append(None)
    return result


def config(port, token, ipv4_only=False):
    # The privileged engine only forwards to the verified user gateway. It
    # never loads profiles, scripts, subscription data or a REST controller.
    return {
        "mode": "rule", "log-level": "silent", "allow-lan": False, "ipv6": True,
        "profile": {"store-selected": False, "store-fake-ip": False},
        "tun": {
            # Keep TCP inside the userspace stack. A host policy that blocks
            # the mixed stack's synthetic return peer can stall the SYN.
            "enable": True, "device": DEVICE, "stack": "gvisor",
            "auto-route": True, "auto-redirect": False, "auto-detect-interface": True,
            # With no IPv6 uplink Mihomo must block IPv6 even if a default
            # route appears later. Do not relax an existing dual-stack lease.
            "strict-route": ipv4_only,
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
    ipv4_only = False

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
        before = paths()
        if any(dev and dev.startswith(("tun", "tap", "wg", "tailscale", "ppp", "ipsec"))
               for dev in before):
            raise Conflict()
        self.ipv4_only = before[2:] == [None, None]
        self.directory = tempfile.TemporaryDirectory(prefix="titora-", dir="/run")
        root = self.directory.name
        settings = Path(root, "config.json")
        settings.write_text(json.dumps(config(port, token, self.ipv4_only)))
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
        if self.child.poll() is not None:
            return False
        current = paths()
        if current == [DEVICE] * len(CHECKS):
            return True
        if not self.ipv4_only or current != [DEVICE, DEVICE, None, None]:
            return False
        # A missing route alone is insufficient. Verify Mihomo's strict rule
        # at startup and every heartbeat, including after a Wi-Fi change.
        return any(rule.get("priority") == PRIORITY and rule.get("src") == "all"
                   and rule.get("action") == "unreachable"
                   for rule in ip("-6", "rule", "list"))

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
    except StaleProxy as exc:
        status = b"L" + exc.port.to_bytes(2, "big")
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
    elif sys.argv[1:] == ["recover"] and os.geteuid() != 0:
        desktop = Desktop()
        if desktop.record.exists():
            desktop.acquire()
            desktop.recover()
    elif len(sys.argv) in (2, 3) and sys.argv[1] == "desktop" and os.geteuid() != 0:
        lease(Desktop(int(sys.argv[2]) if len(sys.argv) == 3 else None), True)
    else:
        sys.exit(1)
