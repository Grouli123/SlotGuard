"""Offline advisory checks. No package install, firewall writes or raw logs."""
import hashlib
import os
import re
import stat
import sys
import time
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
from host_monitor import STATE, atomic, command


def rules(data, approved):
    if not data or not approved or not re.fullmatch(r"[a-f0-9]{64}",approved):
        return "unknown"
    if hashlib.sha256(data.encode()).hexdigest()!=approved:
        return "failed"
    return "ok" if all(t in data for t in ("hook input","hook forward","hook output","sg_denied"," drop")) else "warning"


def upgrades(data, age):
    if data is None or not 0<=age<=86400 or not data.startswith("Reading package lists"):
        return "unknown"
    if "0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded." in data.splitlines():
        return "ok"
    return "warning"


def main():
    if sys.argv[1:]==["--dry-run"]:
        print("Offline ruleset digest and apt simulation. No policy changes.")
        return
    if sys.argv[1:]!=["--run"] or os.getuid() or STATE.is_symlink() or STATE.stat().st_uid or STATE.stat().st_mode & 0o077:
        raise ValueError()
    path=STATE/"firewall.sha256"
    approved=None
    if path.exists():
        m=path.lstat()
        if stat.S_ISREG(m.st_mode) and not m.st_uid and not m.st_mode & 0o077 and m.st_size<=66:
            approved=path.read_text().strip()
    atomic(STATE/"firewall",rules(command("nft","-s","list","ruleset"),approved))
    stamp=Path("/var/lib/apt/periodic/update-success-stamp")
    age=time.time()-stamp.stat().st_mtime if stamp.exists() else -1
    atomic(STATE/"updates",upgrades(command("setpriv","--no-new-privs","--bounding-set=-all","--reuid=nobody","--regid=nogroup","--clear-groups","apt-get","-s","-o","Debug::NoLocking=true","upgrade"),age))


if __name__=="__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Local check unavailable")
