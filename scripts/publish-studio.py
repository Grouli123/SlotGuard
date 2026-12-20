"""Publish only the cabinet photos, gallery markup and CSS on the La Vie host."""
from pathlib import Path
import fcntl
import os
import subprocess
import sys
import tempfile

BASE = "44b805ed52e14e62d2f90c1bdec9484466ca55d4"
SITE = Path("/var/www/lavie/site")
SAVE = Path("/root/lavie-studio-backup")
REPO = Path("/root/slotguard-cap20")
PAGES = ("styles.css", "index.html")
IMAGES = tuple(f"images/cabinet/{name}.webp" for name in ("studio","table","headrest","shower"))

def check(ok, message):
    if not ok:
        raise SystemExit("STOP: " + message)

def put(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        os.fchmod(tmp.fileno(), 0o644)
    os.replace(tmp.name, path)

def publish(mode, rev):
    check(mode in ("check", "apply", "rollback"), "check / apply / rollback")
    check(len(rev)==40 and all(c in "0123456789abcdef" for c in rev), "SHA")
    def git(*args):
        return subprocess.check_output(["git","-C",REPO,*args])
    check(git("rev-parse",rev+"^").decode().strip()==BASE, "Неверная версия")
    for name in (*PAGES,*IMAGES):
        path=SITE/name
        check(path.parent.is_dir() and path.resolve()==path, str(path))
    if mode=="rollback":
        for name in PAGES:
            check((SITE/name).read_bytes() in [(SAVE/name).read_bytes(),(SAVE/(name+".new")).read_bytes()], "Файл изменён: "+name)
        for name in PAGES:
            put(SITE/name,(SAVE/name).read_bytes())
        return
    original={name:(SITE/name).read_bytes() for name in PAGES}
    photos={name:git("show",rev+":site/"+name) for name in IMAGES}
    for name,data in photos.items():
        check(data[8:12]==b"WEBP" and (not (SITE/name).exists() or (SITE/name).read_bytes()==data),name)
    patch=git("diff","--no-ext-diff","--no-color",BASE,rev,"--","site/index.html","site/styles.css")
    with tempfile.TemporaryDirectory(dir=SAVE.parent) as tmp:
        for name,data in original.items():
            (Path(tmp)/name).write_bytes(data)
        subprocess.run(["git","apply","--no-index","-p2","-"],input=patch,cwd=tmp,check=True)
        changed={name:(Path(tmp)/name).read_bytes() for name in PAGES}
    check(all(name.encode() in changed["index.html"] for name in IMAGES), "Фото")
    check(b"tour.mp4" not in changed["index.html"],"Видео")
    check(not SAVE.exists(), "Уже существует "+str(SAVE))
    if mode=="check":
        return
    SAVE.mkdir(mode=0o700)
    for name in PAGES:
        (SAVE/name).write_bytes(original[name])
        (SAVE/(name+".new")).write_bytes(changed[name])
    for name,data in photos.items():
        if not (SITE/name).exists():
            put(SITE/name,data)
    check(all((SITE/name).read_bytes()==original[name] for name in PAGES),"Страница изменилась во время установки")
    for name in PAGES:
        put(SITE/name,changed[name])
    check(all((SITE/name).read_bytes()==data for name,data in {**changed,**photos}.items()),"Проверка публикации")

if __name__=="__main__":
    check(len(sys.argv)==3,"check|apply|rollback SHA")
    with open("/run/slotguard-captcha.lock","a") as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        publish(*sys.argv[1:])
        print("OK",sys.argv[1])
