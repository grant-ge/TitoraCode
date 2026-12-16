"""Run the packaged supervisor after the build script verifies both signatures."""
import json
import os
from pathlib import Path
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time


def listening(address):
    with socket.socket() as probe:
        probe.settimeout(0.2)
        return probe.connect_ex(address) == 0


def exercise(contents, root, crash):
    with socket.socket() as reservation:
        reservation.bind(("127.0.0.1", 0))
        address = reservation.getsockname()
    config = json.dumps({
        "mixed-port": address[1], "allow-lan": False, "bind-address": address[0],
        "rules": ["MATCH,REJECT"], "mode": "rule", "log-level": "silent", "ipv6": False,
    }).encode()
    command = [contents / "MacOS/titora-desktop", "--supervise-mihomo",
               contents / "Resources/mihomo/mihomo"]
    child = subprocess.Popen(command, stdin=subprocess.PIPE, start_new_session=True,
                             env={"TMPDIR": str(root)})
    try:
        child.stdin.write(struct.pack(">I", len(config)) + config + bytes(8))
        child.stdin.flush()
        deadline = time.monotonic() + 8
        while not listening(address):
            if child.poll() is not None or time.monotonic() >= deadline:
                raise RuntimeError("Packaged Mihomo failed to start")
            time.sleep(0.05)
        if len(list(root.glob("titora-net-*/config.json"))) != 1:
            raise RuntimeError("Missing private core config")
        if crash:
            pid = int(subprocess.check_output(
                ["pgrep", "-P", str(child.pid), "-x", "mihomo"], timeout=3))
            if child.poll() is not None or os.getpgid(pid) != child.pid:
                raise RuntimeError("Unexpected core owner")
            os.kill(pid, signal.SIGKILL)
        else:
            child.stdin.close()
        if child.wait(timeout=5) or listening(address) or any(root.glob("titora-net-*")):
            raise RuntimeError("Supervisor failed to release its port or files")
        print("PASS packaged Mihomo cleanup after", "core crash" if crash else "app EOF")
    finally:
        child.stdin.close()
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            os.killpg(child.pid, signal.SIGKILL)
            child.wait(timeout=5)


if __name__ == "__main__":
    for simulate_crash in (False, True):
        with tempfile.TemporaryDirectory() as temp:
            exercise(Path(sys.argv[1]).resolve() / "Contents", Path(temp), simulate_crash)
