"""Card upgrade without automatic data removal. apply-manual explicitly enables supervised redaction."""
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

OLD = "59fbc6f410d251e31c163b2d185a004a1ad8ecdb"
PR4 = "f89a0ce7fac887dca33de46f178a8ad2c4892c87"
PR5 = "bf560357498cd8b9674b730b18a173b9b2c03480"
PR6 = "4c86ffde91f8a51250e18c82ae57182e36f91010"
PR7 = "6044cdc43f8c284b88604236b6a81741a0a212ae"
PR8 = "3d4be3806449f7b22db44e1580e18947045790fd"
PR9 = "c8dd68ca52333d7966ef64c03d9ed803e8d853a6"
PR10 = "539dfcc1fc44868720b85b7dbda036ecbc9af805"
NEW = "73f0accc55ca22901dd84e3acdcf2ba3d7ceb7a8"
ROOT = Path("/root/slotguard-menu11")
REPO = Path("/root/slotguard-cap20")
UP = Path("/opt/slotguard-updates")
LIVE = Path("/opt/SlotGuard-recovery")
WEB = Path("/var/www/lavie")
CAP = Path("/var/www/lavie-captcha")
EXTRA = Path("/etc/slotguard/extra-paths")
RUNTIME = UP/"release-d26fe523c7ce1d6c2fe5a60cc674b09635343b43/runtime.url"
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
    old=b'src="widget/slotguard-widget.js?v=cap20"'
    if html.count(b'src="widget/slotguard-widget.js?v=auto4"')==1 and old not in html:
        return html
    require(html.count(old)==1)
    return html.replace(old,b'src="widget/slotguard-widget.js?v=auto4"')


def local_https(host,path):
    return call("curl","--noproxy","*","--resolve",host+":443:127.0.0.1","-fsS","--max-time","10","https://"+host+path)


def verify_captcha():
    for name in ("captcha-frame.html","captcha-frame.js"):
        data=file(ROOT/"site"/name).read_bytes()
        require(file(CAP/name).read_bytes()==data and local_https(DOMAIN,"/"+name)==data)


def update(action,sha,inc):
    n=UP/("final-"+sha)
    targets=[WEB/"site/index.html",WEB/"site/widget/slotguard-widget.js",WEB/"admin/index.html"]
    if action in ("rollback","status","snapshot"):
        stage("Проверка сохранённой точки возврата")
        state=json.loads(file(n/"before.json").read_bytes())
        require(str(inc)==state["include"] and state["old"] in (PR9,PR10) and sha==NEW)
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

            return
        stage("Проверка установленного приложения")
        require(inspect()["Config"]["Image"]==image(sha))
        ready(sha,n)
        compose(n,"exec","-T","backend","node","-",data=b"""
const {readFileSync}=require("node:fs");
const read=name=>readFileSync("./dist/services/"+name+".js","utf8");
if (!read("privacy").includes("referrerPhone: anonymous") || !read("bookingConversation").includes("nav:dates")) process.exit(1);
console.log("OK");
""")
        print("Проверены исправления меню и обезличивания приглашений")
        enabled="PRIVACY_REDACT=manual" in inspect()["Config"]["Env"]
        if state.get("manual"): require(enabled)
        print("Ручное удаление персональных данных:", "включено" if enabled else "выключено")
        verify_captcha()
        for i,path in enumerate(targets):
            require(digest(path)==digest(n/f"new{i}"))
        require(json.loads(local_https("lavie-massage.ru","/api/browser-policy")).get("captcha") is True)
        require(local_https("lavie-massage.ru","/widget/slotguard-widget.js?v=auto4")==targets[1].read_bytes())
        if action=="snapshot":
            stage("Отдельная зашифрованная копия после обновления")
            call("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",n,timeout=3900)
        return

    stage("Проверка старого backend, каталога проекта и версии")
    info=inspect()
    old=info["Config"]["Image"].removeprefix("slotguard-backend:")
    require(old in (PR9,PR10) and sha == NEW)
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
    previous=[digest(p/f"new{i}") for i in range(3)]
    previous.append(digest(UP/("final-"+OLD)/"new3"))
    require([digest(f) for f in targets+[inc]]==previous)
    require(b'ysc1_' in file(WEB/"site/config.js").read_bytes())
    require(owned(file(EXTRA)) and not EXTRA.stat().st_mode&0o022)
    require(shutil.disk_usage(UP).free>3*1024**3)
    assets=list((ROOT/"admin/dist/assets").iterdir())
    require(assets and (WEB/"admin/assets").is_dir() and (WEB/"admin/assets").resolve()==WEB/"admin/assets")
    for a in assets:
        dest=WEB/"admin/assets"/a.name
        require(not dest.is_symlink() and (not dest.exists() or digest(dest)==digest(a)))
    new=[homepage(file(targets[0]).read_bytes()),file(ROOT/"site/widget/slotguard-widget.js").read_bytes(),
         file(ROOT/"admin/dist/index.html").read_bytes()]
    for path in targets:
        require(file(path).stat().st_nlink==1)
    file(p/"snapshot-paths")
    if action=="check":
        return
    stage("Сборка нового образа только из чистого комплекта backend")
    subprocess.run(["docker","build","-t",image(sha),ROOT/"backend"],check=True,timeout=2400)
    stage("Свежая зашифрованная копия с контрольными суммами")
    call("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",p,timeout=3900)
    require(inspect()["Image"]==info["Image"])
    require([digest(f) for f in targets+[inc]]==previous)
    stage("Подготовка нового слоя и проверка, что меняется только образ")
    n.mkdir(mode=0o700)
    (n/"env-paths").write_bytes((p/"env-paths").read_bytes())
    manual = action == "apply-manual"
    extra = '    environment:\n      PRIVACY_REDACT: "manual"\n' if manual else ""
    (n/"final.yml").write_text("services:\n  backend:\n    image: "+image(sha)+"\n"+extra)
    (n/"compose-paths").write_text("\n".join(files+[str(n/"final.yml")])+"\n")
    paths=[str((n/x).relative_to("/")) for x in ("final.yml","compose-paths","env-paths")]
    (n/"snapshot-paths").write_text((p/"snapshot-paths").read_text().rstrip()+"\n"+"\n".join(paths)+"\n")
    service["image"]=image(sha)
    if manual:
        service.setdefault("environment",{})["PRIVACY_REDACT"]="manual"
    try:
        require(json.loads(compose(n,"config","--format","json"))==cfg)
    except Exception:
        n.rename(UP/("unapplied-"+sha+"-"+str(time.time_ns())))
        raise
    for i,path in enumerate(targets):
        (n/f"old{i}").write_bytes(path.read_bytes())
        (n/f"new{i}").write_bytes(new[i])
    (n/"before.json").write_text(json.dumps(dict(old=old,manual=manual,image=info["Image"],include=str(inc),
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
    stage("Публикация виджета и панели")
    for i in (1,0,2):
        replace(targets[i],new[i],targets[i].stat().st_mode&0o777)
    update("status",sha,inc)


def prepare():
    stage("Проверка коммита обновления карточек")
    require(not ROOT.exists() and not ROOT.is_symlink())
    require(inspect()["Config"]["Image"] in (image(PR9),image(PR10)))
    require(shutil.disk_usage(UP).free>3*1024**3)
    git=["git","-C",REPO]
    subprocess.run(git+["cat-file","-e",NEW+"^{commit}"],check=True)
    subprocess.run(git+["merge-base","--is-ancestor","40f00705d711a4f3873404f4722b843d9df9dd45",NEW],check=True)
    with tempfile.TemporaryDirectory(dir="/root") as tmp:
        bundle=Path(tmp)/"source"
        bundle.mkdir(mode=0o700)
        with tempfile.TemporaryFile(dir=tmp) as archive:
            subprocess.run(git+["archive",NEW,"backend","admin","scripts","site"],stdout=archive,check=True)
            archive.seek(0)
            subprocess.run(["tar","-xf","-","-C",bundle,"--no-same-owner"],stdin=archive,check=True)
        stage("Сборка панели в Docker")
        dockerfile=b"""FROM node:24-bookworm-slim AS build
WORKDIR /work/admin
COPY admin/package*.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY admin/ ./
COPY site/ /work/site/
RUN npm run build
FROM scratch
COPY --from=build /work/admin/dist/ /
"""
        subprocess.run(["docker","build","-f","-","--output","type=local,dest="+str(bundle/"admin/dist"),"."],
                       cwd=bundle,input=dockerfile,check=True,timeout=2400)
        file(bundle/"admin/dist/index.html")
        (bundle/"RELEASE").write_text(NEW+"\n")
        (bundle/"manifest.json").write_text(json.dumps(manifest(bundle),sort_keys=True))
        bundle.rename(ROOT)


def manifest(root):
    result={}
    for path in root.rglob("*"):
        require(not path.is_symlink())
        if path.is_file() and path!=root/"manifest.json":
            result[str(path.relative_to(root))]=digest(path)
    return result


# Keep legal evidence, audit, opt-outs, security settings and schedule.
PLAN=Path("/root/slotguard-menu11-test-data.json")
TABLES=['bookings','clients','referrals','course_subscriptions','"ReferralAccess"',
        '"VisitNotice"','notifications_log','"ConsentEvent"','"PrivacyRequest"']
def sql_run(sql):
    stage("PostgreSQL: проверка набора данных или выполнение транзакции")
    data=call("docker","exec","-i","slotguard-postgres-1","sh","-ec",
              'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
              data=sql.encode(),timeout=120)
    return data.decode().strip()

def fingerprint():
    parts=[]
    for table in TABLES:
        key='"clientId"' if table=='"ReferralAccess"' else 'id'
        where=' WHERE booking_id IS NOT NULL' if table=='notifications_log' else ''
        parts.append(f"""(SELECT md5(coalesce(string_agg({key}::text || ':' || xmin::text, ',' ORDER BY {key}), '')) FROM public.{table}{where})""")
    return "md5("+" || ".join(parts)+")"

def overview():
    return json.loads(sql_run("""BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT json_build_object(
 'signature', """+fingerprint()+""",
 'База',current_database(),
 'Записей',(SELECT count(*) FROM public.bookings),
 'Номера записей',(SELECT coalesce(json_agg(id ORDER BY id),'[]') FROM public.bookings),
 'Номера карточек',(SELECT coalesce(json_agg(id ORDER BY id),'[]') FROM public.clients),
 'Карточек',(SELECT count(*) FROM public.clients),
 'Кодов',(SELECT count("inviteCode") FROM public.clients),
 'Телефонов с несколькими кодами',(SELECT count(*) FROM (SELECT phone FROM public.clients WHERE "erasedAt" IS NULL AND "inviteCode" IS NOT NULL GROUP BY phone HAVING count(*)>1) d),
 'Курсов',(SELECT count(*) FROM public.course_subscriptions),
 'Приглашений',(SELECT count(*) FROM public.referrals),
 'Привязок',(SELECT count(*) FROM public."ReferralAccess"),
 'Уведомлений',(SELECT count(*) FROM public.notifications_log WHERE booking_id IS NOT NULL),
 'Напоминаний',(SELECT count(*) FROM public."VisitNotice"),
 'Незавершённых обращений',(SELECT count(*) FROM public."PrivacyRequest" WHERE "completed" IS NULL));
COMMIT;"""))

def display(v):
    for key,value in v.items():
        if key!="signature": print(key,value)

def cleanup_sql(signature):
    require(re.fullmatch("[a-f0-9]{32}",signature))
    return """BEGIN;
SET LOCAL lock_timeout='4s';
SET LOCAL statement_timeout='30s';
LOCK TABLE """+", ".join("public."+t for t in TABLES)+""" IN SHARE ROW EXCLUSIVE MODE;
DO $guard$
BEGIN
 IF current_database()<>'slotguard' OR ("""+fingerprint()+""") IS DISTINCT FROM '"""+signature+"""' THEN
   RAISE EXCEPTION 'Data changed';
 END IF;
END $guard$;
DELETE FROM public."VisitNotice";
DELETE FROM public.notifications_log WHERE booking_id IS NOT NULL;
DELETE FROM public."ReferralAccess";
DELETE FROM public.referrals;
DELETE FROM public.bookings;
DELETE FROM public.course_subscriptions;
DELETE FROM public.clients;
CREATE UNIQUE INDEX IF NOT EXISTS sg_single_active_invite_per_phone
 ON public.clients(phone) WHERE "inviteCode" IS NOT NULL AND "erasedAt" IS NULL;
DO $verify$
BEGIN
 IF EXISTS (SELECT FROM public.clients) OR EXISTS (SELECT FROM public.bookings)
    OR EXISTS (SELECT FROM public.referrals) OR EXISTS (SELECT FROM public.course_subscriptions)
    OR EXISTS (SELECT FROM public."ReferralAccess") OR EXISTS (SELECT FROM public."VisitNotice")
    OR EXISTS (SELECT FROM public.notifications_log WHERE booking_id IS NOT NULL) THEN
   RAISE EXCEPTION 'Incomplete cleanup';
 END IF;
END $verify$;
COMMIT;
"""

def cleanup(action):
    v=overview()
    display(v)
    require(v["База"]=="slotguard")
    if action=="plan":
        print("План включает все карточки и записи, даже новые. Проверьте каждый номер в панели.")
        replace(PLAN,json.dumps(v).encode(),0o600)
        return
    stage("Нужен свежий plan за последние 15 минут. Если данные изменились, сверьте номера заново")
    require(0 <= time.time()-file(PLAN).stat().st_mtime <= 900)
    require(v==json.loads(file(PLAN).read_text()))
    stage("Проверка базы и незавершённых обращений")
    require(v["База"]=="slotguard" and v["Незавершённых обращений"]==0 and v["Карточек"]>0)
    print("Будут удалены ВСЕ перечисленные записи, карточки, коды, курсы, привязки, бонусы и связанные уведомления.")
    require(input("Только если все они тестовые, введите DELETE TESTS: ").strip()=="DELETE TESTS")
    update("snapshot",NEW,NGINX/"slotguard/site.conf")
    stage("Проверка снимка завершена. Очистка и защита от дублей")
    sql_run(cleanup_sql(v["signature"]))
    PLAN.unlink()
    print("Транзакция завершена. Данные после очистки:")
    display(overview())


if __name__=="__main__":
    try:
        os.umask(0o077)
        require(os.geteuid()==0 and len(sys.argv)==2 and sys.argv[1] in ("check","apply","status","rollback","snapshot","apply-manual","plan","clean-tests"))
        os.environ.clear()
        os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin",HOME="/root",DOCKER_HOST="unix:///var/run/docker.sock")
        lock=open("/run/slotguard-captcha.lock","a")
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        action=sys.argv[1]
        if action=="check" and not ROOT.exists():
            prepare()
        stage("Проверка комплекта обновления карточек")
        require(owned(ROOT) and not ROOT.is_symlink())
        require(file(ROOT/"RELEASE").read_text().strip()==NEW)
        require(manifest(ROOT)==json.loads(file(ROOT/"manifest.json").read_text()))
        inc=NGINX/"slotguard/site.conf"
        if action in ("plan","clean-tests"):
            update("status",NEW,inc)
            require(call("docker","inspect","-f",'{{index .Config.Labels "com.docker.compose.project"}}',"slotguard-postgres-1").strip()==b"slotguard")
            cleanup(action)
        else:
            update(action,NEW,inc)
        print("OK",action)
    except Exception as error:
        print("STOP:",step,type(error).__name__,file=sys.stderr)
        if (UP/("final-"+NEW)/"before.json").is_file():
            print("Есть точка возврата. Проверьте status перед откатом.",file=sys.stderr)
        sys.exit(1)
