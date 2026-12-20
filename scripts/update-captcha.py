"""Owner-run update from the checked release bundle. No DDL, secrets or customer data in output."""
import fcntl
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
from hashlib import sha256
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UP = Path("/opt/slotguard-updates")
LIVE = Path("/opt/SlotGuard-recovery")
WEB = Path("/var/www/lavie")
CAP = Path("/var/www/lavie-captcha")
EXTRA = Path("/etc/slotguard/extra-paths")
RUNTIME = UP/"release-d26fe523c7ce1d6c2fe5a60cc674b09635343b43/runtime.url"
OLD_WIDGET = "155ed49fcb2330e7746577dcad1f5df7a222ae2e1e61ab61058a768e005a93b2"
NGINX = Path("/etc/nginx")
DOMAIN = "captcha.lavie-massage.ru"
step = "параметры запуска"


def stage(msg):
    global step
    step = msg
    print(msg, flush=True)


def require(ok):
    if not ok:
        raise ValueError(step)


def owned(path):
    return path.stat().st_uid == 0 and not path.stat().st_mode & 0o022


def site_policy(inc):
    # Preserve the live vhost. Never broaden script-src, connect-src or the metrics sandbox.
    raw=file(inc).read_bytes()
    policies=re.findall(rb'(?m)^\s*add_header\s+Content-Security-Policy\s+"[^"\n]+"(?:\s+always)?;',raw)
    match=[p for p in policies if b"frame-src 'self';" in p]
    require(len(match)==1 and b"script-src 'self';" in match[0] and b"frame-ancestors 'none'" in match[0])
    require(b'measure' in raw and b'sandbox allow-scripts' in raw and b'captcha-frame' in raw)
    return raw.replace(match[0],match[0].replace(b"frame-src 'self';",b"frame-src 'self' https://captcha.lavie-massage.ru;"),1)


def file(path):
    require(path.is_file() and not path.is_symlink() and path.resolve() == path)
    return path


def digest(path):
    return sha256(file(path).read_bytes()).hexdigest()


def replace(dst, data, mode=0o644):
    require(dst.parent.resolve() == dst.parent and not dst.is_symlink())
    if dst.exists():
        require(file(dst).stat().st_nlink == 1)
    with tempfile.NamedTemporaryFile(dir=dst.parent, delete=False) as t:
        temp = Path(t.name)
        t.write(data)
        t.flush()
        os.fsync(t.fileno())
        if dst.exists():
            st=dst.stat()
            if os.geteuid()==0:
                os.fchown(t.fileno(),st.st_uid,st.st_gid)
        os.fchmod(t.fileno(), mode)
    os.replace(temp, dst)


def call(*args, env=None, data=None, timeout=90):
    return subprocess.run(args, cwd=LIVE, input=data, env=env, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, timeout=timeout, check=True).stdout


def compose(directory, *args, data=None):
    cmd = ["docker", "compose", "-p", "slotguard"]
    for name, flag in (("env-paths", "--env-file"), ("compose-paths", "-f")):
        for path in file(directory/name).read_text().splitlines():
            cmd.extend((flag, file(Path(path))))
    runtime = file(RUNTIME)
    require(runtime.stat().st_uid == 0 and runtime.stat().st_mode & 0o777 in (0o400,0o600))
    url = runtime.read_text().strip()
    require(re.fullmatch(r"postgres(?:ql)?://sg_runtime[:@][^\s]+",url))
    return call(*cmd,*args,env={**os.environ,"SG_RUNTIME_URL":url},data=data,timeout=300)


def image(sha):
    return "slotguard-backend:"+sha


def inspect():
    ids = call("docker","ps","-aq","--filter","label=com.docker.compose.project=slotguard",
               "--filter","label=com.docker.compose.service=backend",
               "--filter","label=com.docker.compose.oneoff=False").split()
    require(len(ids)==1)
    return json.loads(call("docker","inspect",ids[0]))[0]


def check_runtime(directory):
    compose(directory,"exec","-T","backend","node","-",data=file(ROOT/"scripts/check-runtime.cjs").read_bytes())
    compose(directory,"exec","-T","backend","node","-",data=b"""
const {prisma:p}=require('./dist/db');
(async()=>{await p.referralAccess.findFirst({select:{verifiedAt:true},where:{clientId:-1}});
await p.booking.findFirst({select:{inviteResult:true},where:{id:-1}})})()
.catch(()=>process.exitCode=1).finally(()=>p.$disconnect());
""")


def ready(sha, directory):
    expected=call("docker","image","inspect","-f","{{.Id}}",image(sha)).decode().strip()
    for _ in range(60):
        try:
            now=inspect()
            if now["Image"]==expected and now["State"]["Running"] and now["State"].get("Health",{}).get("Status","healthy")=="healthy":
                require(json.loads(call("curl","-fsS","--max-time","3","http://127.0.0.1:3000/health")).get("status")=="ok")
                check_runtime(directory)
                return
        except subprocess.CalledProcessError:
            pass
        time.sleep(2)
    raise RuntimeError()


def homepage(html):
    old=b"frame-src 'self' https://yandex.ru;"
    require(html.count(old)==1 and html.count(b'src="widget/slotguard-widget.js"')==1)
    return html.replace(old,b"frame-src 'self' https://yandex.ru https://captcha.lavie-massage.ru;").replace(
        b'src="widget/slotguard-widget.js"',b'src="widget/slotguard-widget.js?v=cap20"')


def local_https(host,path):
    return call("curl","--noproxy","*","--resolve",host+":443:127.0.0.1","-fsS","--max-time","10","https://"+host+path)


def verify_captcha():
    for name in ("captcha-frame.html","captcha-frame.js"):
        data=file(ROOT/"site"/name).read_bytes()
        require(file(CAP/name).read_bytes()==data and local_https(DOMAIN,"/"+name)==data)


def update(action,sha,inc):
    n=UP/("final-"+sha)
    targets=[WEB/"site/index.html",WEB/"site/widget/slotguard-widget.js",WEB/"admin/index.html",inc]
    if action in ("rollback","status","snapshot"):
        stage("Проверка сохранённой точки возврата")
        state=json.loads(file(n/"before.json").read_bytes())
        require(str(inc)==state["include"] and re.fullmatch("[a-f0-9]{40}",state["old"]))
        old=state["old"]
        p=UP/("final-"+old)
        if action=="rollback":
            stage("Проверка прежнего образа и неизменности файлов")
            ids=call("docker","ps","-aq","--filter","label=com.docker.compose.project=slotguard",
                     "--filter","label=com.docker.compose.service=backend").split()
            if ids:
                require(inspect()["Config"]["Image"] in (image(sha),image(old)))
            require(call("docker","image","inspect","-f","{{.Id}}",image(old)).decode().strip()==state["image"])
            compose(p,"config","-q")
            for i,path in enumerate(targets):
                require(digest(path) in (digest(n/f"old{i}"),digest(n/f"new{i}")))
            stage("Возврат старого образа, сайта и панели без изменения БД")
            compose(p,"up","-d","--no-deps","--no-build","--pull","never","backend")
            ready(old,p)
            for i,path in enumerate(targets):
                replace(path,(n/f"old{i}").read_bytes(),state["modes"][i])
            call("nginx","-t")
            call("systemctl","reload","nginx")
            return
        stage("Проверка установленного приложения")
        require(inspect()["Config"]["Image"]==image(sha))
        ready(sha,n)
        verify_captcha()
        for i,path in enumerate(targets):
            require(digest(path)==digest(n/f"new{i}"))
        require(json.loads(local_https("lavie-massage.ru","/api/browser-policy")).get("captcha") is True)
        require(local_https("lavie-massage.ru","/widget/slotguard-widget.js?v=cap20")==targets[1].read_bytes())
        if action=="snapshot":
            stage("Отдельная зашифрованная копия после обновления")
            call("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",n,timeout=3900)
        return

    stage("Проверка старого backend, каталога проекта и версии")
    info=inspect()
    old=info["Config"]["Image"].removeprefix("slotguard-backend:")
    require(old in ("eb638dd119f65489416968d0f74f62b23e954340","9c117af8f073a4bd45abdfa8ff0c6aab381bb6d5","cd6a3d91ae2069d5e54d70db2a621387432fa5e6"))
    p=UP/("final-"+old)
    require(not n.exists() and not n.is_symlink() and p.resolve()==p and owned(p) and p.stat().st_mode&0o777==0o700)
    require(info["State"]["Running"] and info["Image"]==call("docker","image","inspect","-f","{{.Id}}",image(old)).decode().strip())
    stage("Сверка слоёв Compose, runtime.url, sg_runtime и ReferralAccess")
    labels=info["Config"]["Labels"]
    files=file(p/"compose-paths").read_text().splitlines()
    require(labels["com.docker.compose.project.config_files"]==",".join(files) and len(files)>=8)
    require(files[0]==str(LIVE/"docker-compose.yml"))
    cfg=json.loads(compose(p,"config","--format","json"))
    service=cfg["services"]["backend"]
    require(service["image"]==image(old))
    env=dict(item.split("=",1) for item in info["Config"]["Env"])
    require(all(env.get(k)==v for k,v in service.get("environment",{}).items() if v is not None))
    check_runtime(p)
    stage("Оригинальный include сайта и HTTPS поддомена капчи")
    require(inc.is_relative_to(NGINX) and owned(file(inc)))
    require(("# configuration file "+str(inc)+":").encode() in call("nginx","-T"))
    verify_captcha()
    stage("Файлы сайта, статическая сборка, свободное место и резервирование")
    require(digest(targets[1])==OLD_WIDGET)
    require(b'ysc1_' in file(WEB/"site/config.js").read_bytes())
    require(owned(file(EXTRA)) and not EXTRA.stat().st_mode&0o022)
    require(shutil.disk_usage(UP).free>3*1024**3)
    assets=list((ROOT/"admin/dist/assets").iterdir())
    require(assets and (WEB/"admin/assets").is_dir() and (WEB/"admin/assets").resolve()==WEB/"admin/assets")
    for a in assets:
        dest=WEB/"admin/assets"/a.name
        require(not dest.is_symlink() and (not dest.exists() or digest(dest)==digest(a)))
    new=[homepage(file(targets[0]).read_bytes()),file(ROOT/"site/widget/slotguard-widget.js").read_bytes(),
         file(ROOT/"admin/dist/index.html").read_bytes(),site_policy(inc)]
    for path in targets:
        require(file(path).stat().st_nlink==1)
    file(p/"snapshot-paths")
    if action=="check":
        return
    stage("Сборка нового образа только из чистого комплекта backend")
    call("docker","build","-t",image(sha),ROOT/"backend",timeout=2400)
    stage("Свежая зашифрованная копия с контрольными суммами")
    call("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",p,timeout=3900)
    require(inspect()["Image"]==info["Image"] and file(targets[0]).read_bytes().count(b"cap20")==0)
    require(homepage(targets[0].read_bytes())==new[0] and digest(targets[1])==OLD_WIDGET and site_policy(inc)==new[3])
    stage("Подготовка нового слоя и проверка, что меняется только образ")
    n.mkdir(mode=0o700)
    (n/"env-paths").write_bytes((p/"env-paths").read_bytes())
    (n/"final.yml").write_text("services:\n  backend:\n    image: "+image(sha)+"\n")
    (n/"compose-paths").write_text("\n".join(files+[str(n/"final.yml")])+"\n")
    paths=[str((n/x).relative_to("/")) for x in ("final.yml","compose-paths","env-paths")]
    (n/"snapshot-paths").write_text((p/"snapshot-paths").read_text().rstrip()+"\n"+"\n".join(paths)+"\n")
    service["image"]=image(sha)
    try:
        require(json.loads(compose(n,"config","--format","json"))==cfg)
    except Exception:
        n.rename(UP/("unapplied-"+sha+"-"+str(time.time_ns())))
        raise
    for i,path in enumerate(targets):
        (n/f"old{i}").write_bytes(path.read_bytes())
        (n/f"new{i}").write_bytes(new[i])
    (n/"before.json").write_text(json.dumps(dict(old=old,image=info["Image"],include=str(inc),
                                                   modes=[f.stat().st_mode&0o777 for f in targets])))
    for a in assets:
        dest=WEB/"admin/assets"/a.name
        if not dest.exists():
            replace(dest,file(a).read_bytes())
    with EXTRA.open("a") as out:
        for name in paths+["var/www/lavie-captcha",str((n/"snapshot-paths").relative_to("/"))]:
            if name not in EXTRA.read_text().splitlines():
                out.write("\n"+name+"\n")
    stage("Переключение backend и ожидание готовности")
    compose(n,"up","-d","--no-deps","--no-build","--pull","never","backend")
    ready(sha,n)
    stage("Переключение Nginx и статики")
    replace(inc,new[3],inc.stat().st_mode&0o777)
    call("nginx","-t")
    call("systemctl","reload","nginx")
    for i in (1,0,2):
        replace(targets[i],new[i],targets[i].stat().st_mode&0o777)
    update("status",sha,inc)


if __name__=="__main__":
    try:
        os.umask(0o077)
        require(os.geteuid()==0 and len(sys.argv)==3 and sys.argv[1] in ("check","apply","status","rollback","snapshot"))
        os.environ.clear()
        os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin",HOME="/root",DOCKER_HOST="unix:///var/run/docker.sock")
        lock=open("/run/slotguard-captcha.lock","a")
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        stage("Версия и контрольные суммы комплекта")
        sha=file(ROOT/"RELEASE").read_text().strip()
        require(re.fullmatch("[0-9a-f]{40}",sha))
        subprocess.run(["sha256sum","--status","-c","SHA256SUMS"],cwd=ROOT,check=True)
        update(sys.argv[1],sha,Path(sys.argv[2]))
        print("OK",sys.argv[1])
    except Exception:
        sys.exit("STOP: "+step+". БД не откатывалась. При сбое переключения используйте rollback.")
