"""One-way local status feed. No raw command output leaves this process."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
import time

STATE = Path("/var/lib/slotguard-private")
PUBLIC = Path("/var/lib/slotguard-report/status.json")
BASE = STATE / "baseline.json"
ROOTS = [Path(p) for p in (
    "/etc/passwd", "/etc/group", "/etc/shadow", "/etc/sudoers", "/etc/sudoers.d",
    "/etc/ssh", "/etc/nginx", "/etc/cron.d", "/etc/crontab", "/etc/cron.daily",
    "/var/spool/cron", "/etc/systemd/system", "/usr/lib/systemd/system",
    "/etc/docker", "/etc/slotguard", "/usr/local/lib/slotguard", "/usr/sbin/sshd",
    "/usr/sbin/nginx", "/usr/bin/docker", "/usr/bin/sudo", "/var/www/lavie",
    "/root/.ssh/authorized_keys", "/opt/SlotGuard-recovery/.env",
    "/opt/SlotGuard-recovery/backend/.env")]
ROOTS += list(Path("/home").glob("*/.ssh/authorized_keys"))
ROOTS += list(Path("/opt/SlotGuard-recovery").glob("docker-compose*.yml"))
for pattern in ("release-*/shield.env","release-*/new.yml"):
    ROOTS += list(Path("/opt/slotguard-updates").glob(pattern))


def atomic(path, data, public=False):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as out:
        json.dump(data, out, sort_keys=True, separators=(",", ":"))
        out.flush()
        os.fsync(out.fileno())
        os.fchmod(out.fileno(), 0o640 if public else 0o600)
    os.replace(out.name, path)


def inventory(roots):
    result = {}
    def visit(path):
        st = path.lstat()
        info = [st.st_uid, st.st_gid, st.st_mode]
        if stat.S_ISLNK(st.st_mode):
            info.append(os.readlink(path))
        elif stat.S_ISDIR(st.st_mode):
            for entry in path.iterdir():
                visit(entry)
        elif stat.S_ISREG(st.st_mode):
            fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            with os.fdopen(fd,"rb") as stream:
                if not os.path.samestat(st,os.fstat(fd)):
                    raise ValueError()
                digest = hashlib.sha256()
                for block in iter(lambda:stream.read(131072), b""):
                    digest.update(block)
                info.append(digest.hexdigest())
        result[str(path)] = info
    for root in roots:
        if os.path.lexists(root):
            visit(root)
    return result


def command(*args):
    try:
        proc = subprocess.run(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL, timeout=5, env={"PATH":"/usr/sbin:/usr/bin:/sbin:/bin","LC_ALL":"C"})
        if not proc.returncode:
            return proc.stdout.decode("utf8","replace")
    except (OSError,subprocess.TimeoutExpired):
        pass
    return None


def evidence(path, seconds):
    try:
        st=path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid or st.st_mode & 0o077 or st.st_size>128:
            return "unknown"
        value=path.read_text().strip().strip(chr(34))
        if 0<=time.time()-st.st_mtime<=seconds and value in ("ok","warning","failed"):
            return value
    except OSError:
        pass
    return "unknown"


def cpu():
    v=list(map(int,Path("/proc/stat").read_text().splitlines()[0].split()[1:9]))
    return sum(v),v[3]+v[4]


def percent(free,total):
    return round(min(100,max(0,100-100*free/max(1,total))),1)


def grade(value):
    return "failed" if value>=95 else "warning" if value>=85 else "ok"


def report():
    total,idle=cpu()
    memory={r.split(":")[0]:int(r.split()[1]) for r in Path("/proc/meminfo").read_text().splitlines()}
    disks=[os.statvfs(s) for s in ("/","/var/lib/docker","/var/backups") if Path(s).is_dir()]
    metrics=dict(ram=percent(memory["MemAvailable"],memory["MemTotal"]),
                 disk=max(percent(d.f_bavail,d.f_blocks) for d in disks),
                 inodes=max(percent(d.f_favail,d.f_files) for d in disks),
                 connections=sum(max(0,len(p.read_text().splitlines())-1) for p in map(Path,("/proc/net/tcp","/proc/net/tcp6")) if p.exists()))
    time.sleep(1)
    t,i=cpu()
    metrics["cpu"]=percent(i-idle,t-total)
    checks={k:grade(metrics[k]) for k in ("ram","disk","inodes")}
    checks["server"]=grade(metrics["cpu"])
    checks["network"]="warning" if metrics["connections"]>=2000 else "unknown"
    for service in ("nginx","ssh","fail2ban"):
        state=command("systemctl","is-active",service)
        checks[service]="ok" if state and state.strip()=="active" else "unknown"
        if command("systemctl","is-failed",service) is not None:
            checks[service]="failed"
    running=command("docker","ps","--filter","label=com.docker.compose.project=slotguard","--format",'{{.Label "com.docker.compose.service"}} {{.Status}}')
    checks["containers"]="unknown" if running is None else ("ok" if all(any(line.startswith(n+" Up ") and "(healthy)" in line for line in running.splitlines()) for n in ("backend","postgres","client-bot")) else "warning")
    # Local loopback, actual TLS host verification, no redirects and no response bodies.
    results=[]
    for host in ("lavie-massage.ru","admin.lavie-massage.ru"):
        code=command("curl","-q","--silent","--noproxy","*","--max-time","4","--resolve",host+":443:127.0.0.1","-o","/dev/null","-w","%{http_code}","https://"+host+"/")
        results.append(code=="200")
    checks["panel"]="ok" if results[1] else "failed"
    checks["certificate"]="unknown" if all(results) else "failed"
    certs=[Path("/etc/letsencrypt/live")/domain/"fullchain.pem" for domain in ("lavie-massage.ru","admin.lavie-massage.ru")]
    if all(results) and all(c.is_file() for c in certs):
        checks["certificate"]="ok" if all(command("openssl","x509","-in",str(c),"-noout","-checkend","1209600") is not None for c in certs) else "warning"
    for k,ttl in (("integrity",93600),("updates",93600),("firewall",600),("waf",600),("vulnerabilities",604800)):
        checks[k]=evidence(STATE/k,ttl)
    return dict(version=1,at=int(time.time()*1000),checks=checks,metrics=metrics)


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("mode",choices=["baseline","integrity","report","dry-run"])
    parser.add_argument("--approved-clean-state",action="store_true")
    args=parser.parse_args()
    if args.mode=="dry-run":
        print("Read-only preview. Configured roots:",len(ROOTS))
        return
    if os.getuid()!=0 or STATE.is_symlink() or STATE.stat().st_uid or STATE.stat().st_mode & 0o077:
        raise ValueError()
    if args.mode=="baseline":
        if not args.approved_clean_state or os.path.lexists(BASE):
            raise ValueError()
        data=inventory(ROOTS)
        with BASE.open("x") as f:
            os.fchmod(f.fileno(),0o600)
            json.dump(data,f,sort_keys=True)
    elif args.mode=="integrity":
        match=BASE.exists() and inventory(ROOTS)==json.loads(BASE.read_text())
        atomic(STATE/"integrity","ok" if match else "failed")
        if not match:
            raise ValueError()
    else:
        if PUBLIC.parent.is_symlink() or PUBLIC.parent.stat().st_uid or PUBLIC.parent.stat().st_mode & 0o022:
            raise ValueError()
        atomic(PUBLIC,report(),True)


if __name__=="__main__":
    try:
        main()
    except Exception:
        raise SystemExit("Check unavailable or drift detected. Inspect locally. Baseline unchanged.")
