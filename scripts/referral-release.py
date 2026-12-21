"""Offline release kit. Reuse the installed project's manifests and deployment checks."""
import fcntl
import json
import os
from pathlib import Path
import re
import runpy
import sys
from urllib.parse import urlsplit

INSTALL_PARENT = Path("/root")
ROOT = Path(__file__).resolve().parents[1]
common = runpy.run_path(str(ROOT/"scripts/slotguard-menu11.py"))
common["ready"].__globals__["ROOT"] = ROOT
call, compose, inspect, require, file, digest, replace, image, ready, owned = (
    common[k] for k in "call compose inspect require file digest replace image ready owned".split())
UP, WEB, EXTRA = (common[k] for k in ("UP","WEB","EXTRA"))
stage_name = "параметры"
PG = "slotguard-postgres-1"
MIG = "20261221000100_referral_consent"
DOCS = ("consent","privacy","rules","referral-consent")
PAGES = ("friends.js","widget/slotguard-widget.js","styles.css",*(d+".html" for d in DOCS),"index.html")


def stage(text):
    global stage_name
    stage_name=text
    print(text, flush=True)


def sql(query):
    return call("docker","exec","-i",PG,"sh","-ec",
                'exec psql -X -qAt -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB"',
                data=query.encode(),timeout=120).decode().strip()


def pages(root, web):
    result={}
    for name in PAGES:
        dst=web/"site"/name
        new=file(root/"site"/name).read_bytes()
        if name=="referral-consent.html":
            require(not dst.is_symlink() and not dst.exists())
        else:
            old=file(dst).read_bytes()
            base=file(root/"base"/name).read_bytes()
            if name=="index.html":
                # Preserve production CSP, captcha origins, gallery and unrelated cache tags.
                for asset in (b"widget/slotguard-widget.js",b"friends.js",b"styles.css"):
                    old=re.sub(rb'((?:src|href)="'+re.escape(asset)+rb')(?:\?v=[a-zA-Z0-9._-]+)?"',
                               rb'\1"',old)
                base=base.replace(b"styles.css?v=studio-1",b"styles.css")
                new=new.replace(b"?v=consent21",b"")
                for start,end in [("<h3>«Приведи друга".encode(),b'</section>'),
                                  ("Как получить код приглашения?".encode(),b'</div>')]:
                    require(base.count(start)==new.count(start)==1)
                    a=base[base.index(start):base.index(end,base.index(start))]
                    b=new[new.index(start):new.index(end,new.index(start))]
                    require(old.count(a)==1)
                    old=old.replace(a,b)
                start=b'<dialog id="inviteChoice"'
                dialog=new[new.index(start):new.index(b'</dialog>')+9]
                anchor=b'<script src="config.js'
                require(old.count(anchor)==1 and start not in old)
                new=old.replace(anchor,dialog+b'\n  '+anchor)
                for asset in (b"widget/slotguard-widget.js",b"friends.js",b"styles.css"):
                    require(new.count(b'"'+asset+b'"')==1)
                    new=new.replace(b'"'+asset+b'"',b'"'+asset+b'?v=consent21"')
            else:
                require(old==base)
        result[dst]=new
    assets=list((root/"admin/dist/assets").iterdir())
    require(assets and (web/"admin/assets").resolve()==web/"admin/assets")
    for a in assets:
        dst=web/"admin/assets"/a.name
        require(not dst.is_symlink() and (not dst.exists() or digest(a)==digest(dst)))
        if not dst.exists():
            result[dst]=file(a).read_bytes()
    result[web/"admin/index.html"]=file(root/"admin/dist/index.html").read_bytes()
    return result


def migrations(post):
    rows=sql('SELECT migration_name,checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY 1;')
    expected=[p.parent.name+"|"+digest(p) for p in sorted((ROOT/"backend/prisma/migrations").glob("*/migration.sql")) if post or p.parent.name!=MIG]
    require(len(expected)==(20 if post else 19) and rows.splitlines()==expected)
    require(sql('SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL;')=="0")
    if post:
        for doc,revision in zip(DOCS,(2,3,3,1)):
            require(sql(f"""SELECT sha256 FROM "LegalVersion" WHERE kind='{doc}' AND id='{doc}-{revision}' AND status='published';""")==digest(ROOT/"site"/(doc+".html")))
        require(sql("""SELECT has_column_privilege('sg_runtime','referrals','programEventId','SELECT') AND has_column_privilege('sg_runtime','referrals','programEventId','INSERT') AND NOT has_table_privilege('sg_runtime','"ConsentEvent"','DELETE');""")=="t")


def report():
    print("Коды | с основанием | отозвано | ожидают | ждут визита | бонусы | использовано")
    result=sql(file(ROOT/"scripts/referral-report.sql").read_text())
    require(re.fullmatch(r'\d+(\|\d+){6}',result))
    print(result)
    return result


def main(action):
    require(action in ("check","apply","status","rollback") and os.geteuid()==0)
    require(owned(ROOT) and ROOT.parent==INSTALL_PARENT and ROOT.stat().st_mode&0o777==0o700)
    sha=file(ROOT/"RELEASE").read_text().strip()
    require(re.fullmatch("[0-9a-f]{40}",sha))
    n=UP/("final-"+sha)
    stage("PostgreSQL проекта slotguard")
    require(call("docker","inspect","-f",'{{index .Config.Labels "com.docker.compose.project"}}/{{index .Config.Labels "com.docker.compose.service"}}',PG).strip()==b"slotguard/postgres")
    if action=="rollback":
        stage("Откат файлов в режиме обслуживания")
        state=json.loads(file(n/"before.json").read_text())
        old=state["old"]
        require(re.fullmatch('[0-9a-f]{40}',old))
        prev=UP/("final-"+old)
        require(inspect()["Config"]["Image"] in (image(sha),image(old)))
        for item in state["files"]:
            dst=Path(item["path"])
            require(dst.is_relative_to(WEB) and dst.resolve()==dst and not dst.is_symlink())
            require((digest(dst) if dst.exists() else None) in (item["was"],item["new"]))
        require(digest(EXTRA) in (state["extra"],digest(n/"extra.before")))
        if inspect()["State"]["Running"]:
            compose(n,"stop","backend")
        for i,item in enumerate(state["files"]):
            dst=Path(item["path"])
            if item["was"]:
                require(digest(n/str(i))==item["was"])
                replace(dst,file(n/str(i)).read_bytes(),item["mode"])
            elif dst.exists() and dst.name=="referral-consent.html":
                dst.unlink()
        replace(EXTRA,file(n/"extra.before").read_bytes(),EXTRA.stat().st_mode&0o777)
        if sql("SELECT count(*) FROM \"_prisma_migrations\" WHERE migration_name='"+MIG+"'")=="0":
            migrations(False)
            compose(prev,"up","-d","--no-deps","--no-build","--pull","never","backend")
            ready(old,prev)
            print("Возвращена прежняя версия с автоматической выдачей. Не открывайте доступ клиентам.")
        else:
            print("Миграция начата. Backend остановлен. База и доказательства сохранены. Старую автовыдачу не запускать.")
        return
    if action=="status":
        stage("Проверка готовности и редакций")
        ready(sha,n)
        migrations(True)
        report()
        require(all(digest(WEB/"site"/(d+".html"))==digest(ROOT/"site"/(d+".html")) for d in DOCS))
        require(all(digest(Path(i["path"]))==i["new"] for i in json.loads(file(n/"before.json").read_text())["files"]))
        return
    stage("Манифесты, образ и ограниченная роль")
    now=inspect()
    old=now["Config"]["Image"].removeprefix("slotguard-backend:")
    require(re.fullmatch('[0-9a-f]{40}',old) and old!=sha)
    prev=UP/("final-"+old)
    require(not n.exists() and not n.is_symlink() and owned(prev) and prev.resolve()==prev)
    files=file(prev/"compose-paths").read_text().splitlines()
    require(len(files)>=8 and now["Config"]["Labels"]["com.docker.compose.project.config_files"]==",".join(files))
    cfg=json.loads(compose(prev,"config","--format","json"))
    require(cfg["services"]["backend"]["image"]==image(old))
    env=dict(item.split("=",1) for item in now["Config"]["Env"])
    require(all(env.get(k)==v for k,v in cfg["services"]["backend"].get("environment",{}).items() if v is not None))
    ready(old,prev)
    stage("19 исходных миграций и локальный файл владельца БД")
    migrations(False)
    report()
    owner=file(Path("/root/slotguard-migrate.env"))
    require(owned(owner) and owner.stat().st_mode&0o777==0o600)
    url=owner.read_text().strip()
    require(url.startswith("DATABASE_URL=") and "\n" not in url)
    target=urlsplit(url.split("=",1)[1])
    require(target.scheme in ("postgres","postgresql") and target.hostname=="127.0.0.1" and target.port in (None,5432)
            and target.path=="/"+sql("SELECT current_database()") and target.query in ("","schema=public")
            and not target.fragment and target.username and target.username!="sg_runtime")
    stage("Сайт и панель. Сохранение локальных настроек")
    changes=pages(ROOT,WEB)
    require(owned(file(EXTRA)))
    oldextra=EXTRA.read_bytes()
    original={dst:digest(dst) if dst.exists() else None for dst in changes}
    if action=="check":
        return
    stage("Сборка образа до отключения backend")
    call("docker","build","-t",image(sha),ROOT/"backend",timeout=2400)
    stage("Подготовка слоя Compose без изменения настроек")
    n.mkdir(mode=0o700)
    (n/"env-paths").write_bytes(file(prev/"env-paths").read_bytes())
    (n/"final.yml").write_text("services:\n  backend:\n    image: "+image(sha)+"\n")
    (n/"compose-paths").write_text("\n".join(files+[str(n/"final.yml")])+"\n")
    paths=[str((n/x).relative_to("/")) for x in ("final.yml","compose-paths","env-paths")]
    (n/"snapshot-paths").write_text(file(prev/"snapshot-paths").read_text().rstrip()+"\n"+"\n".join(paths)+"\n")
    cfg["services"]["backend"]["image"]=image(sha)
    require(json.loads(compose(n,"config","--format","json"))==cfg)
    (n/"extra.before").write_bytes(oldextra)
    extra=oldextra.rstrip()+b"\n"+("\n".join(paths+[str((n/"snapshot-paths").relative_to("/"))])+"\n").encode()
    records=[]
    for i,(dst,data) in enumerate(changes.items()):
        require((digest(dst) if dst.exists() else None)==original[dst])
        if dst.exists():
            (n/str(i)).write_bytes(dst.read_bytes())
        records.append(dict(path=str(dst),was=original[dst],new=common["sha256"](data).hexdigest(),
                            mode=dst.stat().st_mode&0o777 if dst.exists() else 0o644))
    require(EXTRA.read_bytes()==oldextra and inspect()["Id"]==now["Id"])
    stage("Остановка backend и отдельная зашифрованная копия")
    (n/"before.json").write_text(json.dumps(dict(old=old,files=records,extra=common["sha256"](extra).hexdigest())))
    compose(prev,"stop","backend")
    call("bash",ROOT/"scripts/one-host-backup.sh","--snapshot",prev,timeout=3900)
    before=report()
    stage("Применение только миграции согласия")
    migrations(False)
    call("docker","run","--rm","--network","container:"+PG,"--env-file",owner,"--entrypoint","./node_modules/.bin/prisma",
         image(sha),"migrate","deploy",timeout=300)
    migrations(True)
    require(report()==before)
    stage("Публикация сайта, панели и слоя для ежедневного резервирования")
    replace(EXTRA,extra,EXTRA.stat().st_mode&0o777)
    for i,(dst,data) in enumerate(changes.items()):
        require((digest(dst) if dst.exists() else None)==original[dst])
        replace(dst,data,records[i]["mode"])
    stage("Запуск только backend")
    compose(n,"up","-d","--no-deps","--no-build","--pull","never","backend")
    main("status")


if __name__=="__main__":
    try:
        os.umask(0o077)
        os.environ.clear()
        os.environ.update(PATH="/usr/sbin:/usr/bin:/sbin:/bin",HOME="/root",DOCKER_HOST="unix:///var/run/docker.sock")
        lock=open("/run/slotguard-captcha.lock","a")
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        main(sys.argv[1])
        print("OK",sys.argv[1])
    except Exception as error:
        print("STOP",stage_name,type(error).__name__,file=sys.stderr)
        sys.exit(1)
