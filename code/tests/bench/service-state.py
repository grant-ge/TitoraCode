"""Read-only acceptance checks. Never print DNS, proxy values or IP addresses."""
import argparse
import hashlib
import json
import re
import subprocess
from pathlib import Path


def query(*args, optional=False):
    result = subprocess.run(args, capture_output=True, text=True, timeout=5, env={"LC_ALL": "C"})
    # Darwin route may report a missing IPv6 route on stderr with status 0.
    if result.returncode or not result.stdout.strip():
        if optional and re.search("not in table|Network is unreachable|No such process", result.stderr, re.I):
            return "unreachable"
        raise SystemExit(f"{Path(args[0]).name} failed ({result.returncode})")
    return result.stdout


def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()


def route(ip):
    family = "-inet6" if ":" in ip else "-inet"
    output = query("/sbin/route", "-n", "get", family, ip, optional=True)
    if output == "unreachable":
        return output
    values = re.findall(r"^\s*(interface|gateway|destination|mask):\s*(.+)$", output, re.M)
    if not any(key == "interface" for key, _ in values):
        raise SystemExit("Cannot identify routing interface")
    return digest(json.dumps(sorted(values)))


def snapshot():
    state = {key: digest(query("/usr/sbin/scutil", "--" + key)) for key in ("proxy", "dns")}
    for index, address in enumerate(("9.9.9.9", "208.67.222.222", "2606:4700:4700::1111", "2001:4860:4860::8888")):
        state[f"route{index}"] = route(address)
    return state


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("baseline", type=Path)
    parser.add_argument("--record", action="store_true")
    args = parser.parse_args()
    current = snapshot()
    if args.record:
        with args.baseline.open("x") as file:
            json.dump(current, file, indent=2)
        print("Recorded proxy, DNS and four kernel route fingerprints")
        return
    previous = json.loads(args.baseline.read_text())
    if not isinstance(previous, dict) or previous.keys() != current.keys():
        raise SystemExit("Invalid baseline")
    changes = [key for key in current if current[key] != previous[key]]
    if changes:
        raise SystemExit("Changed since baseline: " + ", ".join(changes))
    print("PASS proxy, DNS and four kernel route fingerprints match")


if __name__ == "__main__":
    main()
