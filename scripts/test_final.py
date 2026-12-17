"""Rehearse release in a temporary project. No Docker or network access."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import final_release as rel


class Final(unittest.TestCase):
    def test_wait_and_id(self):
        full="a"*64
        values=["",full[:12],full,json.dumps([{"Image":"new","State":{"Running":True}}]),'{"status":"ok"}']
        with patch.object(rel,"run",side_effect=values), patch.object(rel.time,"sleep") as pause:
            self.assertEqual(rel.wait_ready(["compose"],"new",2)["Image"],"new")
            pause.assert_called_once()
        with patch.object(rel,"run",return_value="b"*64),self.assertRaises(ValueError):
            rel.canonical(full[:12])

    def test_no_sensitive_mount(self):
        for src in ["/var/backups/slotguard","/var/run/docker.sock","/","/etc/slotguard","/var/lib/slotguard-report"]:
            with self.assertRaises(ValueError):
                rel.mount({"Mounts":[dict(Source=src,Destination="/run/slotguard",RW=True)]})

    def test_eight_overlays_build_once_delayed_health_reuse_and_rollback(self):
        with tempfile.TemporaryDirectory(dir=".") as scratch:
            tmp=Path(scratch).resolve()
            work,live,updates,report=[tmp/n for n in ("work","live","updates","reports")]
            for d in (work,live,updates,report,work/"scripts",work/"backend",tmp/"bin"):
                d.mkdir()
            env=dict(HOME=str(tmp),PATH=str(tmp/"bin")+":"+os.environ["PATH"],GIT_CONFIG_NOSYSTEM="1",FIX=str(tmp))
            def execute(*args,ok=True):
                proc=subprocess.run(args,cwd=work,env=env,capture_output=True,text=True,timeout=20)
                self.assertEqual(proc.returncode==0,ok,proc.stdout+proc.stderr)
                self.assertNotIn("not-for-output",proc.stdout+proc.stderr)
                return proc.stdout.strip()
            def save():
                execute("git","add",".")
                execute("git","-c","user.name=test","-c","user.email=test@example.invalid","commit","-qm","fixture")
                return execute("git","rev-parse","HEAD")
            execute("git","init","-q")
            (work/"backend/test").touch()
            base=save()
            writer=Path(__file__).with_name("backup-evidence.py").resolve()
            (report/"backup.json").write_text('{"backupAt":"synthetic"}')
            source=Path(rel.__file__).read_text()
            for a,b in [(rel.BASE,base),(rel.LIVE,live),(rel.UPDATES,updates),(rel.REPORT,report),(rel.WRITER,writer),
                        ("st_uid==0","st_uid=="+str(os.getuid())),("os.geteuid()==0","True"),
                        ("1000",str(os.getgid())),(",0,"+str(os.getgid())+")",","+str(os.getuid())+","+str(os.getgid())+")"),
                        ("time.sleep(2)","pass")]:
                source=source.replace(str(a),str(b))
            (work/"scripts/release.py").write_text(source)
            for name in ("check-runtime.cjs","diagnose-final.cjs"):
                (work/"scripts"/name).touch()
            sha=save()
            files=[live/f.replace(rel.BASE,base) for f in rel.FILES]
            for f in files:
                f.parent.mkdir(exist_ok=True)
                f.touch()
            env["FILES"]=",".join(map(str,files))
            env["BASE"]=base
            (tmp/"image").write_text("old")
            (tmp/"bin/docker").write_text('''#!/usr/bin/env python3
import sys,os,json
from pathlib import Path
a=sys.argv[1:]
t=Path(os.environ["FIX"])
image=(t/"image").read_text()
cfg={"environment":{"DUMMY":"not-for-output"}}
if a[0]=="ps":print("a"*12)
elif a[:2]==["inspect","-f"] or "ps" in a:print("a"*64)
elif a[0]=="inspect":
 labels={"com.docker.compose.project.working_dir":str(t/"live"),"com.docker.compose.project.config_files":os.environ["FILES"]}
 mounts=[] if image=="old" else [dict(Source=str(t/"reports"),Destination="/run/slotguard",RW=False)]
 print(json.dumps([dict(Image=image,State=dict(Running=True),Mounts=mounts,Config=dict(Image="slotguard-backend:"+os.environ["BASE"],Labels=labels,Env=["DUMMY=not-for-output"],Cmd=["node","dist/index.js"]))]))
elif a[0]=="build":(t/"built").touch(exist_ok=False)
elif a[:2]==["image","inspect"]:print("old" if "before-" in a[-1] else "new")
elif a[:2]==["image","tag"]:pass
elif "config" in a:
 for x in a:
  if x.endswith("/final.yml"):cfg.update(json.loads(Path(x).read_text())["services"]["backend"]);cfg["environment"]["DUMMY"]="not-for-output"
 if "image" in cfg:cfg["image"]="slotguard-backend:"+os.environ["SHA"]
 print(json.dumps(dict(services=dict(backend=cfg))))
elif "up" in a:
 assert a[-1]=="backend" and "--no-deps" in a and a.count("-f")==9
 (t/"image").write_text("old" if any(x.endswith("/rollback.yml") for x in a) else "new")
 with (t/"calls").open("a") as out:out.write("1")
elif "run" in a or "exec" in a:
 print('evidence ["missing",true,false,"не проверено"]')
 print("summary "+"api=ok "*10+"incidents=0 pending=0")
else:sys.exit(1)
''')
            (tmp/"bin/curl").write_text("""#!/bin/sh
echo '{"status":"ok"}'
""")
            for cmd in ("curl","docker"):
                (tmp/"bin"/cmd).chmod(0o700)
            env["SHA"]=sha
            def release(action,ok=True):
                execute("python3","-I","scripts/release.py",action,sha,ok=ok)
            files[5].unlink()
            release("preflight",False)
            files[5].touch()
            for action in ("preflight","install","diagnose","install"):
                release(action)
            self.assertEqual((tmp/"calls").read_text(),"1")
            self.assertEqual((tmp/"image").read_text(),"new")
            self.assertEqual((report/"backup.json").read_text(),'{"backupAt":"synthetic"}')
            release("rollback")
            self.assertEqual((tmp/"image").read_text(),"old")
