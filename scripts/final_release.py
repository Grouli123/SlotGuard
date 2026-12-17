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

BASE = "a41f4b42479dff857ebfe374d7a1c44d0b3d49a4"
OLD = "d26fe523c7ce1d6c2fe5a60cc674b09635343b43"
ROOT = Path(__file__).resolve().parents[1]
LIVE = Path("/opt/SlotGuard-recovery")
UPDATES = Path("/opt/slotguard-updates")
REPORT = Path("/var/lib/slotguard-report")
WRITER = Path("/usr/local/lib/slotguard/backup-evidence.py")
FILES = ["docker-compose.yml","docker-compose.telegram.yml","docker-compose.schedule.yml",
         "docker-compose.timezone.yml",f"release-{OLD}/new.yml","runtime.yml",f"patch-{BASE}/patch.yml","max-admin.yml"]
CHECK = (ROOT/"scripts/check-runtime.cjs").read_text()
PROBE = """
(async()=>{
  if(process.getuid()!==1000 || process.getgid()!==1000 ||
     require('./dist/shield/max').maxSettings()?.daily!=='09:00') throw Error();
  const b=await require('./dist/shield/health').backup();
  if(!b.backup && b.state!=='failed') throw Error();
  console.log('evidence '+JSON.stringify([b.state,!!b.backup,!!b.restore,b.result]));
})().catch(()=>{process.exitCode=1});
"""

def require(value):
    if not value:
        raise ValueError()

def run(*args, cwd=LIVE, data=None, timeout=120):
    return subprocess.run(args,cwd=cwd,check=True,input=data,stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL,text=True,timeout=timeout).stdout.strip()

def stage(name):
    print(name, flush=True)

def validate_paths(paths):
    require(len(paths)==len(FILES))
    for p,suffix in zip(paths,FILES):
        require(p.is_absolute() and p.is_file() and p.as_posix().endswith("/"+suffix))
        require(p.resolve().is_relative_to(LIVE) or p.resolve().is_relative_to(UPDATES) or
                p.resolve().is_relative_to("/etc/slotguard"))

def canonical(cid):
    require(re.fullmatch("[0-9a-f]{12,64}",cid))
    full=run("docker","inspect","-f","{{.Id}}",cid)
    require(len(full)==64 and full.startswith(cid))
    return full

def current():
    cid=run("docker","ps","-aq","--filter","label=com.docker.compose.project=slotguard",
            "--filter","label=com.docker.compose.service=backend","--filter","label=com.docker.compose.oneoff=False")
    return canonical(cid) if cid else None

def inspect(cid):
    return json.loads(run("docker","inspect",cid))[0]

def wait_ready(compose, image, attempts=45):
    for _ in range(attempts):
        try:
            cid=canonical(run(*compose,"ps","-q","backend"))
            info=inspect(cid)
            if (info["Image"]==image and info["State"]["Running"] and
                info["State"].get("Health",{}).get("Status","healthy")=="healthy" and
                json.loads(run("curl","-q","--noproxy","*","-fsS","--max-time","3",
                               "http://127.0.0.1:3000/health"))["status"]=="ok"):
                return info
        except (ValueError, KeyError, subprocess.SubprocessError):
            pass
        time.sleep(2)
    raise RuntimeError()

def metadata(path):
    s=path.lstat()
    require(s.st_uid==0 and not s.st_mode & 0o022 and
            (stat.S_ISDIR(s.st_mode) if path==REPORT else stat.S_ISREG(s.st_mode) and s.st_nlink==1))
    return s

def reports():
    metadata(REPORT)
    metadata(WRITER)
    file=REPORT/"backup.json"
    metadata(file)
    for p in REPORT.iterdir():
        require(p.name in ("backup.json","status.json"))
        metadata(p)
    # No extra access outside this directory. New temp files inherit GID before rename.
    os.chown(REPORT,0,1000)
    os.chmod(REPORT,0o2750)
    for p in REPORT.iterdir():
        require(p.name in ("backup.json","status.json"))
        metadata(p)
        os.chown(p,0,1000)
        os.chmod(p,0o640)
    with tempfile.TemporaryDirectory(dir=REPORT) as d:
        test=Path(d)/"backup.json"
        for result in ("backup-ok","backup-failed","backup-ok"):
            run("python3","-I",WRITER,test,result)
            s=metadata(test)
            require(s.st_gid==1000 and stat.S_IMODE(s.st_mode)==0o640)
            require("restoreOK" not in json.loads(test.read_text()))

def mount(info):
    target="/run/slotguard"
    for m in info["Mounts"]:
        src=Path(m["Source"]).resolve()
        require(m["Destination"]!="/var/run/docker.sock" and src.name!="docker.sock")
        require(not any(src.is_relative_to(root) for root in
                        [Path("/var/backups"),Path("/root"),Path("/etc/slotguard")]))
        require(not REPORT.is_relative_to(src) or src==REPORT)
        if m.get("Type")=="bind" and src!=REPORT:
            require(m["RW"] is False and src.is_file() and src.suffix.lower() in (".crt",".pem",".cer"))
        if src==REPORT:
            require(not m["RW"])
            target=m["Destination"]
    require(re.fullmatch(r"/[a-zA-Z0-9_/-]+",target))
    require(all(m["Destination"]!=target or m["Source"]==str(REPORT) for m in info["Mounts"]))
    return target

def evidence(out):
    status,recorded,dated,result=json.loads(next(l[9:] for l in out.splitlines() if l.startswith("evidence ")))
    require(status in ("missing","ok","failed","stale","restore","unverified") and result in ("успешно","ошибка","не проверено"))
    stage("Backup record "+("present" if recorded else "absent")+" | overall "+status+
          " | restore "+(result if dated else "не проверено"))

def check_live(compose,image,target):
    info=wait_ready(compose,image)
    require(mount(info)==target and any(m["Source"]==str(REPORT) and m["Destination"]==target
                                        and not m["RW"] for m in info["Mounts"]))
    evidence(run(*compose,"exec","-T","backend","node","-",data=CHECK+PROBE))
    stage("OK: backend health, image, sg_runtime, RU_STRICT, SMTP/MAX settings, report mount")

def deploy(args):
    sha=args.sha
    require(os.geteuid()==0 and re.fullmatch("[a-f0-9]{40}",sha))
    git=lambda *cmd:run("git",*cmd,cwd=ROOT)
    require(git("rev-parse","HEAD")==sha and git("rev-parse","HEAD^")==BASE)
    require(not git("status","--porcelain","--untracked-files=no"))
    r=UPDATES/("final-"+sha)
    new="slotguard-backend:"+sha
    old="slotguard-backend:before-"+sha
    c=["docker","compose","-p","slotguard"]
    lock=os.open(UPDATES/".slotguard-final.lock",os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600)
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    stage("Checking existing project and eight overlays")
    cid=current()
    info=inspect(cid) if cid else None
    state=r/"state.json"
    if state.exists():
        require(not r.is_symlink() and r.stat().st_uid==0 and stat.S_IMODE(r.stat().st_mode)==0o700)
        st=json.loads(state.read_text())
    else:
        require(args.action in ("install","preflight") and info)
        labels=info["Config"]["Labels"]
        require(labels["com.docker.compose.project.working_dir"]==str(LIVE))
        files=labels["com.docker.compose.project.config_files"].split(",")
        envs=args.env_file or list(filter(None,labels.get("com.docker.compose.project.environment_file","").split(",")))
        require(info["Config"]["Image"]=="slotguard-backend:"+BASE)
        st=dict(files=files,envs=envs,previous=info["Image"],cid=cid,target=mount(info))
    paths=list(map(Path,st["files"]))
    validate_paths(paths)
    if args.env_file:
        require(args.env_file==st["envs"])
    for f in st["envs"]:
        require(Path(f).is_absolute() and Path(f).is_file() and "\n" not in f)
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
    if args.action=="rollback":
        require((r/"started").is_file() and image(old)==st["previous"])
        require(not info or info["Image"] in (st["previous"],st["image"]))
        run(*o,"config","--quiet")
        stage("Returning to saved backend image")
        up(o)
        wait_ready(o,st["previous"])
        run(*o,"exec","-T","backend","node","-",data=CHECK)
        st["cid"]=current()
        (r/"state.tmp").write_text(json.dumps(st))
        (r/"state.tmp").replace(state)
        (r/"started").unlink()
        stage("Rollback OK")
        return
    if args.action in ("diagnose","backup") or (info and info["Image"]==st.get("image")):
        stage("Checking installed release")
        require(info and info["Image"]==st["image"])
        check_live(n,st["image"],target)
        if args.action=="diagnose":
            out=run(*n,"exec","-T","backend","node","-",data=(ROOT/"scripts/diagnose-final.cjs").read_text())
            summary=next(line for line in out.splitlines() if line.startswith("summary "))
            require(re.fullmatch(r"summary (?:[a-z-]+=(?:ok|unknown|unverified|unconfigured|stale|issue) ){10}incidents=\d+ pending=\d+",summary))
            stage(summary)
        if args.action=="backup":
            stage("Creating separate encrypted snapshot")
            run("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",r,timeout=3900)
            stage("Snapshot verified by checksum only")
        return
    require(info and cid==st["cid"] and info["Image"]==st["previous"])
    require(canonical(run(*c,"ps","-q","backend"))==cid)
    cfg=json.loads(run(*c,"config","--format","json"))["services"]["backend"]
    env=dict(item.split("=",1) for item in info["Config"]["Env"])
    require(all(env.get(k)==v for k,v in cfg["environment"].items()))
    require(all(env.get(k)==cfg["environment"].get(k) for k in env if k.startswith(
        ("SHIELD_","MAX_","VK_","RU_","SMTP_","SMARTCAPTCHA_","TELEGRAM_","DATABASE_","NODE_EXTRA_CA_CERTS"))))
    require(info["Config"]["Cmd"]==["node","dist/index.js"] and not cfg.get("privileged"))
    wait_ready(c,st["previous"])
    stage("Checking evidence writer and inheritance")
    reports()
    if not state.exists():
        r.mkdir(mode=0o700,exist_ok=True)
        require(not r.is_symlink() and r.stat().st_uid==0 and stat.S_IMODE(r.stat().st_mode)==0o700)
        stage("Saving current image and building once from git archive")
        run("docker","image","tag",st["previous"],old)
        with tempfile.TemporaryDirectory(dir=r) as d:
            with tempfile.TemporaryFile(dir=r) as archive:
                subprocess.run(["git","archive",sha,"backend"],cwd=ROOT,stdout=archive,check=True)
                archive.seek(0)
                subprocess.run(["tar","-xf","-","-C",d],stdin=archive,check=True)
            run("docker","build","--label","org.opencontainers.image.revision="+sha,"-t",new,Path(d)/"backend",timeout=1800)
        st["image"]=image(new)
        overlay={"image":new,"environment":{"SHIELD_BACKUP_STATUS_FILE":target+"/backup.json"},
                 "volumes":[{"type":"bind","source":str(REPORT),"target":target,"read_only":True,
                             "bind":{"create_host_path":False}}]}
        for name,service in [("final",overlay),("rollback",{"image":old})]:
            (r/(name+".yml")).write_text(json.dumps({"services":{"backend":service}}))
        (r/"compose-paths").write_text("\n".join(st["files"]+[str(r/"final.yml")])+"\n")
        # Store paths only. Never persist rendered configuration.
        raw=json.loads(run(*c,"config","--no-env-resolution","--format","json"))
        extra=set(st["envs"]+st["files"]+[str(r/"final.yml")])
        for service in raw["services"].values():
            for e in service.get("env_file",[]):
                path=Path(e["path"] if isinstance(e,dict) else e)
                if path.is_file():
                    require(path.is_absolute() and "\n" not in str(path))
                    extra.add(str(path))
        (r/"env-paths").write_text("".join(f+"\n" for f in st["envs"]))
        (r/"snapshot-paths").write_text("".join(f[1:]+"\n" for f in sorted(extra)))
        (r/"state.tmp").write_text(json.dumps(st))
        (r/"state.tmp").replace(state)
    require(image(old)==st["previous"] and image(new)==st["image"])
    stage("Testing candidate without starting bots or workers")
    run(*o,"config","--quiet")
    merged=json.loads(run(*n,"config","--format","json"))["services"]["backend"]
    require(merged["image"]==new and merged["environment"]==dict(cfg["environment"],SHIELD_BACKUP_STATUS_FILE=target+"/backup.json"))
    require(any(m.get("source")==str(REPORT) and m["target"]==target and m.get("read_only") for m in merged["volumes"]))
    evidence(run(*n,"run","-T","--rm","--no-deps","--pull","never","--entrypoint","node","backend","-",data=CHECK+PROBE))
    if args.action=="preflight":
        stage("Preflight OK")
        return
    require(current()==cid)
    (r/"started").touch()
    stage("Switching backend only. On failure run rollback.")
    up(n)
    check_live(n,st["image"],target)

if __name__=="__main__":
    os.umask(0o077)
    parser=argparse.ArgumentParser()
    parser.add_argument("action",choices=["install","preflight","rollback","diagnose","backup"])
    parser.add_argument("sha")
    parser.add_argument("--env-file",action="append")
    try:
        require_local = os.environ.get("DOCKER_HOST","unix:///var/run/docker.sock")
        require(require_local=="unix:///var/run/docker.sock" and not os.getenv("DOCKER_CONTEXT"))
        os.environ["DOCKER_HOST"]=require_local
        deploy(parser.parse_args())
    except Exception:
        sys.exit("STOP: final release check failed at the last printed step. No database rollback.")
