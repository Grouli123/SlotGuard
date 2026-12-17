"""One backend release. Never print subprocess output, environment or report contents."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import time
from urllib.parse import urlsplit

BASE = "a41f4b42479dff857ebfe374d7a1c44d0b3d49a4"
PREVIOUS = "997f9435143eace715296d3804cf2f9ccfb0d505"
OLD = "d26fe523c7ce1d6c2fe5a60cc674b09635343b43"
ROOT = Path(__file__).resolve().parents[1]
LIVE = Path("/opt/SlotGuard-recovery")
UPDATES = Path("/opt/slotguard-updates")
ADMIN = Path("/var/www/lavie/admin")
REPORT = Path("/var/lib/slotguard-report")
WRITER = Path("/usr/local/lib/slotguard/backup-evidence.py")
CERT = Path("/etc/slotguard/certs/russian-root.crt")
RUNTIME = UPDATES/f"release-{OLD}"/"runtime.url"
EXTRA = Path("/etc/slotguard/extra-paths")
DAILY = Path("/usr/local/lib/slotguard/one-host-backup.sh")
BACKUPS = Path("/var/backups/slotguard")
FILES = ["docker-compose.yml","docker-compose.telegram.yml","docker-compose.schedule.yml",
         "docker-compose.timezone.yml",f"release-{OLD}/new.yml","runtime.yml",f"patch-{BASE}/patch.yml","max-admin.yml",
         f"final-{PREVIOUS}/final.yml"]
CHECK = (ROOT/"scripts/check-runtime.cjs").read_text()
PROBE = """
(async()=>{
  if(process.getuid()!==1000 || process.getgid()!==1000) {console.log("FAIL UID");throw Error();}
  if(require('./dist/shield/max').maxSettings()?.daily!=='09:00') {console.log("FAIL DAILY");throw Error();}
  const b=await require('./dist/shield/health').backup();
  if(!b.backup && b.state!=='failed') {console.log('FAIL REPORT');throw Error();}
  console.log('evidence '+JSON.stringify([b.state,!!b.backup,!!b.restore,b.result]));
})().catch(()=>{process.exitCode=1});
"""

class Stop(ValueError):
    """Only fixed operator messages may reach the console."""

def require(value, reason):
    if not value:
        raise Stop(reason)

def runtime_url():
    try:
        with os.fdopen(os.open(RUNTIME, os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),"rb") as f:
            s=os.fstat(f.fileno())
            require(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and
                    stat.S_IMODE(s.st_mode) in (0o400,0o600),"runtime.url: expected root 0400/0600, regular file")
            raw=f.read(8193)
            value=raw.decode().removesuffix("\n").removesuffix("\r")
            require(len(raw)<=8192 and not re.search(r"[\x00-\x20\x7f]",value),"runtime.url: expected one URL")
            url=urlsplit(value)
            require(url.scheme in ("postgresql","postgres") and url.username=="sg_runtime" and url.hostname,
                    "runtime.url: expected PostgreSQL URL for sg_runtime")
            return value
    except Stop:
        raise
    except (OSError,ValueError):
        raise Stop("runtime.url: missing, symlink, unreadable or malformed") from None

NODE_ERRORS={"UID":"backend UID/GID must be 1000:1000","DAILY":"MAX Admin or 09:00 daily setting",
             "REPORT":"backup.json unreadable or no valid backup date","CONFIG":"backend configuration",
             "STRICT":"RU_STRICT or Telegram isolation","CAPTCHA":"SmartCaptcha configuration",
             "CHANNELS":"VK, MAX or channel keys","SMTP":"SMTP configuration","ADMIN":"MAX Admin configuration",
             "DB":"sg_runtime connection or grants"}

def run(*args, cwd=LIVE, data=None, timeout=120):
    env=None
    operation={"curl":"local /health","git":"Git checkout","python3":"backup-evidence.py probe",
               "bash":"encrypted snapshot"}.get(args[0],"Docker operation")
    if args[:2]==("docker","compose"):
        env=dict(os.environ,SG_RUNTIME_URL=runtime_url())
        action=next((x for x in args if x in ("config","ps","run","exec","up")),"project")
        layer=next((k for k in ("final.yml","rollback.yml") if any(str(x).endswith("/"+k) for x in args)),"9 overlays")
        operation="Compose "+action+" ("+layer+")"
        if "--no-env-resolution" in args:
            operation+=" env file inventory"
    elif args[0]=="docker":
        operation="Docker "+args[1]+(" "+args[2] if args[1]=="image" else "")
    elif args[0]=="git":
        operation+=" "+args[1]
    try:
        return subprocess.run(args,cwd=cwd,check=True,input=data,env=env,stdout=subprocess.PIPE,
                              stderr=subprocess.DEVNULL,text=True,timeout=timeout).stdout.strip()
    except subprocess.CalledProcessError as e:
        if data:
            for key,reason in NODE_ERRORS.items():
                if "FAIL "+key in (e.stdout or "").splitlines():
                    raise Stop(operation+": "+reason) from None
        raise Stop(operation+" failed (exit "+str(e.returncode)+")") from None
    except (OSError,subprocess.TimeoutExpired):
        raise Stop(operation+" unavailable or timed out") from None

def daily_paths(r):
    # The existing timer consumes relative paths using tar -C / -T extra-paths.
    return [(r/name).relative_to("/").as_posix().encode() for name in ("final.yml","compose-paths","env-paths")]

def check_daily():
    metadata(DAILY)
    require(any("-T" in line and "extra-paths" in line and not line.lstrip().startswith("#")
                for line in DAILY.read_text().splitlines()),"daily backup: extra-paths consumer not found")
    metadata(EXTRA)
    require(BACKUPS.is_dir() and not BACKUPS.is_symlink() and BACKUPS.stat().st_uid==0
            and stat.S_IMODE(BACKUPS.stat().st_mode)==0o700,"backup directory must be root 0700")
    require(os.access(EXTRA.parent,os.W_OK),"daily backup: extra-paths directory not writable")

def daily(r, mode):
    check_daily()
    lock=os.open(BACKUPS/".lock",os.O_WRONLY|os.O_CREAT|os.O_NOFOLLOW,0o600)
    try:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            raise Stop("daily backup is running; retry after completion")
        meta=metadata(EXTRA)
        original=EXTRA.read_bytes()
        entries=daily_paths(r)
        if mode=="preflight":
            return
        if mode=="verify":
            require(all(x in original.splitlines() for x in entries),"daily backup: release paths missing")
            return
        marker=r/"daily-added"
        if mode=="rollback":
            if not marker.exists():
                return
            addition=marker.read_bytes()
            if not original.endswith(addition):
                require(not any(x in original.splitlines() for x in addition.splitlines() if x),
                        "daily backup list changed; preserved for review")
                return
            output=original.removesuffix(addition)
        else:
            missing=[x for x in entries if x not in original.splitlines()]
            if not missing:
                return
            addition=(b"\n" if original and not original.endswith(b"\n") else b"")+b"\n".join(missing)+b"\n"
            marker.write_bytes(addition)
            output=original+addition
        with tempfile.NamedTemporaryFile(dir=EXTRA.parent,delete=False) as f:
            tmp=Path(f.name)
            try:
                os.fchown(f.fileno(),meta.st_uid,meta.st_gid)
                os.fchmod(f.fileno(),stat.S_IMODE(meta.st_mode))
                f.write(output)
                f.flush()
                os.fsync(f.fileno())
                require(EXTRA.read_bytes()==original,"daily backup list changed concurrently")
                tmp.replace(EXTRA)
            finally:
                tmp.unlink(missing_ok=True)
    finally:
        os.close(lock)

where="Git and local release directories"

def stage(name):
    global where
    where=name
    print(name, flush=True)

def validate_paths(paths):
    require(len(paths)==len(FILES), 'expected exactly nine Compose files')
    for p,suffix in zip(paths,FILES):
        require(p.is_absolute() and p.is_file() and p.as_posix().endswith("/"+suffix), 'Compose file missing or out of order: '+suffix)
        require(p.resolve().is_relative_to(LIVE) or p.resolve().is_relative_to(UPDATES) or
                p.resolve().is_relative_to("/etc/slotguard"), 'Compose file outside approved roots: '+suffix)

def canonical(cid):
    require(re.fullmatch("[0-9a-f]{12,64}",cid), 'expected one backend container ID')
    full=run("docker","inspect","-f","{{.Id}}",cid)
    require(len(full)==64 and full.startswith(cid), 'Docker ID mismatch')
    return full

def current():
    cid=run("docker","ps","-aq","--filter","label=com.docker.compose.project=slotguard",
            "--filter","label=com.docker.compose.service=backend","--filter","label=com.docker.compose.oneoff=False")
    return canonical(cid) if cid else None

def inspect(cid):
    return json.loads(run("docker","inspect",cid))[0]

def wait_ready(compose, image, attempts=45):
    last="no health samples"
    for _ in range(attempts):
        try:
            cid=canonical(run(*compose,"ps","-q","backend"))
            info=inspect(cid)
            require(info["Image"]==image,"unexpected running image ID")
            require(info["State"]["Running"],"backend is not running")
            require(info["State"].get("Health",{}).get("Status","healthy")=="healthy",
                    "Docker health is not healthy yet")
            response=run("curl","-q","--noproxy","*","-fsS","--max-time","3",
                         "http://127.0.0.1:3000/health")
            require(json.loads(response).get("status")=="ok","local /health did not return ok")
            return info
        except Stop as e:
            last=str(e)
        except (ValueError, KeyError, AttributeError, IndexError, subprocess.SubprocessError):
            last="invalid Docker inspect or /health response"
        time.sleep(2)
    raise Stop("readiness timeout: "+last)

def metadata(path):
    label={REPORT:"report directory",WRITER:"backup-evidence.py",DAILY:"one-host-backup.sh",
           EXTRA:"extra-paths"}.get(path,"backup.json" if path.name=="backup.json" else "technical report")
    try:
        s=path.lstat()
    except OSError:
        raise Stop(label+" missing or unreadable") from None
    require(s.st_uid==0 and not s.st_mode & 0o022 and
            (stat.S_ISDIR(s.st_mode) if path==REPORT else stat.S_ISREG(s.st_mode) and s.st_nlink==1), 'unsafe ownership, type or mode: '+label)
    return s

def admin_index():
    index=ADMIN/"index.html"
    require(ADMIN.is_dir() and not ADMIN.is_symlink() and index.is_file() and not index.is_symlink()
            and (ADMIN/"assets").is_dir() and not (ADMIN/"assets").is_symlink(),
            "expected regular admin index.html and assets directory")
    return index

def build_admin(d,r):
    stage("Building admin with bundled fonts and logo")
    (d/"Dockerfile").write_text("""FROM node:24-bookworm-slim AS build
WORKDIR /work/admin
COPY admin/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY admin/ ./
COPY site/ /work/site/
RUN npm run build
FROM scratch
COPY --from=build /work/admin/dist/ /
""")
    run("docker","build","--output","type=local,dest="+str(r/"admin"),d,timeout=1800)

def publish_admin(r,mode):
    index=admin_index()
    old=(r/"before.html").read_bytes()
    dist=r/"admin"
    new=(dist/"index.html").read_bytes()
    active=index.read_bytes()
    require(active in (old,new),"admin index changed outside this release")
    if mode!="rollback":
        assets=list((dist/"assets").iterdir())
        require(new and all(any(p.suffix==ext for p in assets) for ext in (".js",".css",".woff2",".png")),
                "admin build incomplete")
        for src in assets:
            dst=ADMIN/"assets"/src.name
            require(src.is_file() and not src.is_symlink() and not dst.is_symlink(),"unexpected admin asset")
            if dst.exists():
                require(dst.read_bytes()==src.read_bytes(),"admin asset hash collision")
            elif mode in ("prepare","install"):
                with tempfile.NamedTemporaryFile(dir=dst.parent,delete=False) as f:
                    f.write(src.read_bytes())
                    os.fchmod(f.fileno(),0o644)
                try:
                    os.link(f.name,dst)
                finally:
                    Path(f.name).unlink()
            else:
                raise Stop("admin asset missing")
    if mode=="prepare":
        require(active==old,"expected previous admin page")
        return
    if mode=="verify":
        require(active==new,"new admin page is not active")
        return
    content=old if mode=="rollback" else new
    if active!=content:
        meta=index.stat()
        with tempfile.NamedTemporaryFile(dir=ADMIN,delete=False) as f:
            os.fchown(f.fileno(),meta.st_uid,meta.st_gid)
            os.fchmod(f.fileno(),stat.S_IMODE(meta.st_mode))
            f.write(content)
            f.flush()
            os.fsync(f.fileno())
        Path(f.name).replace(index)
    require(index.read_bytes()==content,"admin switch verification failed")

def mount(info):
    target="/run/slotguard"
    for m in info["Mounts"]:
        src=Path(m["Source"]).resolve()
        if src==CERT or m["Source"]==str(CERT) or m["Destination"]==str(CERT):
            require(m.get("Type")=="bind" and m["Source"]==m["Destination"]==str(CERT)
                    and src==CERT and CERT.is_file() and m["RW"] is False,
                    "Russian CA: require exact file bind to same path, read-only, no symlink")
            continue
        require(m["Destination"]!="/var/run/docker.sock" and src.name!="docker.sock", 'Docker socket mount forbidden')
        require(not any(src.is_relative_to(root) for root in
                        [Path("/var/backups"),Path("/root"),Path("/etc/slotguard")]), 'protected directory or file mount forbidden')
        require(not REPORT.is_relative_to(src) or src==REPORT, 'parent of report directory mounted')
        if m.get("Type")=="bind" and src!=REPORT:
            require(m["RW"] is False and src.is_file() and src.suffix.lower() in (".crt",".pem",".cer"), 'invalid bind outside report directory')
        if src==REPORT:
            require(not m["RW"], 'report mount must be read-only')
            target=m["Destination"]
    require(re.fullmatch(r"/[a-zA-Z0-9_/-]+",target), 'invalid report destination')
    require(all(m["Destination"]!=target or m["Source"]==str(REPORT) for m in info["Mounts"]), 'report destination conflict')
    require(any(m["Source"]==str(CERT) for m in info["Mounts"]),"backend: missing Russian CA bind")
    return target

def check_cert(volumes):
    require(any(v.get("type")=="bind" and v.get("source")==v.get("target")==str(CERT)
                and v.get("read_only") is True for v in volumes),"Compose: missing exact read-only Russian CA bind")
    mount({"Mounts":[dict(Source=v["source"],Destination=v["target"],Type="bind",RW=not v.get("read_only"))
                     for v in volumes if v["type"]=="bind"]})

def evidence(out):
    line=next((l[9:] for l in out.splitlines() if l.startswith("evidence ")),None)
    require(line,"backend did not return backup evidence")
    status,recorded,dated,result=json.loads(line)
    require(status in ("missing","ok","failed","stale","restore","unverified") and result in ("успешно","ошибка","не проверено"), 'unexpected evidence response')
    stage("Backup record "+("present" if recorded else "absent")+" | overall "+status+
          " | restore "+(result if dated else "не проверено"))

def check_live(compose,image,target):
    info=wait_ready(compose,image)
    require(mount(info)==target and any(m["Source"]==str(REPORT) and m["Destination"]==target
                                        and not m["RW"] for m in info["Mounts"]), 'report mount missing or changed')
    evidence(run(*compose,"exec","-T","backend","node","-",data=CHECK+PROBE))
    stage("OK: backend health, image, sg_runtime, RU_STRICT, SMTP/MAX settings, report mount")

def deploy(args):
    sha=args.sha
    require(os.geteuid()==0 and re.fullmatch("[a-f0-9]{40}",sha), 'run as root with full lowercase SHA')
    git=lambda *cmd:run("git",*cmd,cwd=ROOT)
    require(git("rev-parse","HEAD")==sha,"checkout SHA mismatch")
    require(git("rev-parse","HEAD^")==PREVIOUS,
            "expected parent 997f943")
    require(not git("status","--porcelain","--untracked-files=no"), 'tracked checkout files modified')
    r=UPDATES/("final-"+sha)
    new="slotguard-backend:"+sha
    old="slotguard-backend:before-"+sha
    c=["docker","compose","-p","slotguard"]
    lock=os.open(UPDATES/".slotguard-final.lock",os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    stage("Checking existing project and nine overlays")
    cid=current()
    info=inspect(cid) if cid else None
    state=r/"state.json"
    if state.exists():
        require(not r.is_symlink() and r.stat().st_uid==0 and stat.S_IMODE(r.stat().st_mode)==0o700, 'unsafe state directory')
        st=json.loads(state.read_text())
    else:
        require(args.action in ("install","preflight") and info, 'no current backend or release not prepared')
        labels=info["Config"]["Labels"]
        require(labels.get("com.docker.compose.project.config_files"),"Compose config_files label missing")
        require(labels.get("com.docker.compose.project.working_dir")==str(LIVE), 'Compose working directory mismatch')
        files=labels["com.docker.compose.project.config_files"].split(",")
        envs=args.env_file or list(filter(None,labels.get("com.docker.compose.project.environment_file","").split(",")))
        require(info["Config"]["Image"]=="slotguard-backend:"+PREVIOUS, 'expected production backend tag 997f943')
        st=dict(files=files,envs=envs,previous=info["Image"],cid=cid,target=mount(info))
    paths=list(map(Path,st["files"]))
    validate_paths(paths)
    if args.env_file:
        require(args.env_file==st["envs"], 'previous env-file paths changed')
    for f in st["envs"]:
        require(Path(f).is_absolute() and Path(f).is_file() and "\n" not in f, 'Compose env-file missing or path not absolute')
        c+=["--env-file",f]
    for f in paths:
        c+=["-f",str(f)]
    n=c+["-f",str(r/"final.yml")]
    o=c+["-f",str(r/"rollback.yml")]
    target=st["target"]
    def image(tag):
        return run("docker","image","inspect","-f","{{.Id}}",tag)
    def up(cmd):
        run(*cmd,"up","-d","--no-deps","--no-build","--pull","never","backend",timeout=240)
    runtime_url()
    if args.action=="rollback":
        require((r/"started").is_file() and image(old)==st["previous"], 'no switch marker or saved rollback image mismatch')
        require(not info or info["Image"] in (st["previous"],st["image"]), 'unrelated image active; rollback refused')
        run(*o,"config","--quiet")
        stage("Returning to saved backend image")
        up(o)
        mount(wait_ready(o,st["previous"]))
        run(*o,"exec","-T","backend","node","-",data=CHECK)
        publish_admin(r,"rollback")
        daily(r,"rollback")
        st["cid"]=current()
        (r/"state.tmp").write_text(json.dumps(st))
        (r/"state.tmp").replace(state)
        (r/"started").unlink()
        stage("Rollback OK")
        return
    if args.action in ("diagnose","backup") or (info and info["Image"]==st.get("image")):
        stage("Checking installed release")
        require(info and info["Image"]==st["image"], 'requested release is not running')
        check_live(n,st["image"],target)
        publish_admin(r,"install" if args.action=="install" else "verify")
        daily(r,"install" if args.action=="install" else "verify")
        if args.action=="diagnose":
            out=run(*n,"exec","-T","backend","node","-",data=(ROOT/"scripts/diagnose-final.cjs").read_text())
            summary=next((line for line in out.splitlines() if line.startswith("summary ")),"")
            require(re.fullmatch(r"summary (?:[a-z-]+=(?:ok|unknown|unverified|unconfigured|stale|issue) ){10}incidents=\d+ pending=\d+",summary), 'unexpected diagnostic response')
            stage(summary)
        if args.action=="backup":
            stage("Creating separate encrypted snapshot")
            run("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",r,timeout=3900)
            stage("Snapshot verified by checksum only")
        return
    require(info and cid==st["cid"] and info["Image"]==st["previous"], 'previous backend container or image changed')
    require(canonical(run(*c,"ps","-q","backend"))==cid, 'Compose and Docker disagree on backend ID')
    cfg=json.loads(run(*c,"config","--format","json"))["services"]["backend"]
    check_cert(cfg.get("volumes",[]))
    require(cfg["environment"].get("DATABASE_URL")==runtime_url(),"Compose DATABASE_URL differs from runtime.url")
    stage("Checking daily backup list and backup lock")
    daily(r,"preflight")
    env=dict(item.split("=",1) for item in info["Config"]["Env"])
    require(all(env.get(k)==v for k,v in cfg["environment"].items()), 'rendered Compose environment differs from active backend')
    require(all(env.get(k)==cfg["environment"].get(k) for k in env if k.startswith(
        ("SHIELD_","MAX_","VK_","RU_","SMTP_","SMARTCAPTCHA_","TELEGRAM_","DATABASE_","NODE_EXTRA_CA_CERTS"))), 'integration environment missing or changed in Compose')
    require(info["Config"]["Cmd"]==["node","dist/index.js"],"unexpected running backend command")
    require(not cfg.get("privileged"),"privileged backend refused")
    wait_ready(c,st["previous"])
    stage("Checking installed report and admin paths")
    metadata(REPORT)
    metadata(REPORT/"backup.json")
    admin_index()
    if not state.exists():
        r.mkdir(mode=0o700,exist_ok=True)
        require(not r.is_symlink() and r.stat().st_uid==0 and stat.S_IMODE(r.stat().st_mode)==0o700, 'unsafe build directory')
        stage("Saving current image and building once from git archive")
        run("docker","image","tag",st["previous"],old)
        (r/"before.html").write_bytes(admin_index().read_bytes())
        with tempfile.TemporaryDirectory(dir=r) as d:
            with tempfile.TemporaryFile(dir=r) as archive:
                subprocess.run(["git","archive",sha,"backend","admin","site/fonts","site/fonts.css","site/images/brand/logo-gold-160.png"],cwd=ROOT,stdout=archive,check=True)
                archive.seek(0)
                subprocess.run(["tar","-xf","-","-C",d],stdin=archive,check=True)
            run("docker","build","--label","org.opencontainers.image.revision="+sha,"-t",new,Path(d)/"backend",timeout=1800)
            build_admin(Path(d),r)
        st["image"]=image(new)
        overlay={"image":new,"environment":{"SHIELD_BACKUP_STATUS_FILE":target+"/backup.json"},
                 "volumes":[{"type":"bind","source":str(REPORT),"target":target,"read_only":True,
                             "bind":{"create_host_path":False}}]}
        for name,service in [("final",overlay),("rollback",{"image":old})]:
            (r/(name+".yml")).write_text(json.dumps({"services":{"backend":service}}))
        (r/"compose-paths").write_text("\n".join(st["files"]+[str(r/"final.yml")])+"\n")
        # Store paths only. Never persist rendered configuration.
        raw=json.loads(run(*c,"config","--no-env-resolution","--format","json"))
        extra=set(st["envs"]+st["files"]+[str(RUNTIME),str(CERT)])
        for service in raw["services"].values():
            for e in service.get("env_file",[]):
                path=Path(e["path"] if isinstance(e,dict) else e)
                if path.is_file():
                    require(path.is_absolute() and "\n" not in str(path), 'invalid backup env-file path')
                    extra.add(str(path))
        (r/"env-paths").write_text("".join(f+"\n" for f in st["envs"]))
        # Avoid duplicate tar members already covered by the daily list or explicit files.
        extra.difference_update("/"+line for line in EXTRA.read_text().splitlines())
        extra.difference_update(st["files"][:5])
        extra.difference_update(map(str,[LIVE/".env",LIVE/"backend/.env",RUNTIME.parent/"shield.env"]))
        (r/"snapshot-paths").write_text("".join(f[1:]+"\n" for f in sorted(extra)))
        (r/"state.tmp").write_text(json.dumps(st))
        (r/"state.tmp").replace(state)
    require(image(old)==st["previous"],"saved rollback tag changed")
    require(image(new)==st["image"],"candidate image tag changed")
    stage("Testing candidate without starting bots or workers")
    run(*o,"config","--quiet")
    merged=json.loads(run(*n,"config","--format","json"))["services"]["backend"]
    check_cert(merged.get("volumes",[]))
    require(merged["image"]==new,"candidate Compose image mismatch")
    require(merged["environment"]==dict(cfg["environment"],SHIELD_BACKUP_STATUS_FILE=target+"/backup.json"),
            "candidate Compose environment changed")
    require(any(m.get("source")==str(REPORT) and m["target"]==target and m.get("read_only") for m in merged["volumes"]), 'candidate report bind missing or writable')
    evidence(run(*n,"run","-T","--rm","--no-deps","--pull","never","--entrypoint","node","backend","-",data=CHECK+PROBE))
    if args.action=="preflight":
        stage("Preflight OK")
        return
    publish_admin(r,"prepare")
    require(current()==cid, 'backend changed before switch')
    (r/"started").touch()
    stage("Switching backend only. On failure run rollback.")
    up(n)
    check_live(n,st["image"],target)
    publish_admin(r,"install")
    stage("Registering daily backup paths")
    daily(r,"install")
    daily(r,"verify")
    stage("Install OK")

if __name__=="__main__":
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=["install","preflight","rollback","diagnose","backup"])
    parser.add_argument("sha")
    parser.add_argument("--env-file",action="append")
    try:
        require_local = os.environ.get("DOCKER_HOST","unix:///var/run/docker.sock")
        require(require_local=="unix:///var/run/docker.sock" and not os.getenv("DOCKER_CONTEXT"), 'local Docker socket required')
        os.environ.pop("SG_RUNTIME_URL",None)
        os.environ["DOCKER_HOST"]=require_local
        deploy(parser.parse_args())
    except Stop as e:
        sys.exit("STOP: "+str(e))
    except PermissionError:
        sys.exit("STOP: access denied at "+where+"; check local ownership and permissions")
    except FileNotFoundError:
        sys.exit("STOP: required file missing at "+where)
    except BlockingIOError:
        sys.exit("STOP: another release operation holds the lock")
    except Exception as e:
        import traceback
        frame=next(f for f in reversed(traceback.extract_tb(e.__traceback__)) if f.filename==__file__)
        sys.exit(f"STOP: {frame.name} line {frame.lineno} ({type(e).__name__}). No database rollback.")
