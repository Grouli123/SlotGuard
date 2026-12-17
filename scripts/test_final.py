"""Rehearse release in a temporary project. No Docker or network access."""
import json
import os
import shutil
import tarfile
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

    def test_exact_ca_exception(self):
        def test_mount(**changes):
            m=dict(Source=str(rel.CERT),Destination=str(rel.CERT),RW=False,Type="bind")
            m.update(changes)
            return rel.mount({"Mounts":[m]})
        with patch.object(Path,"is_file",return_value=True):
            self.assertEqual(test_mount(),"/run/slotguard")
            for changes in [dict(RW=True),dict(Type="volume"),dict(Destination="/tmp/cert.crt"),
                            dict(Source="/etc/slotguard/certs/other.crt"),
                            dict(Source="/etc/slotguard/certs/key.pem",Destination="/tmp/key.pem")]:
                with self.assertRaises(rel.Stop):
                    test_mount(**changes)
        with patch.object(Path,"is_file",return_value=False),self.assertRaises(rel.Stop):
            test_mount()

    def test_safe_failure(self):
        for key in rel.NODE_ERRORS:
            error=subprocess.CalledProcessError(1,[],output="private\nFAIL "+key+"\n")
            with patch.object(rel,"runtime_url",return_value="private"),patch.object(subprocess,"run",side_effect=error):
                with self.assertRaises(rel.Stop) as result:
                    rel.run("docker","compose","run",data="probe")
                self.assertIn(rel.NODE_ERRORS[key],str(result.exception))
                self.assertNotIn("private",str(result.exception))

    def test_nine_overlays_build_once_delayed_health_reuse_and_rollback(self):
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
                return (proc.stdout if ok else proc.stderr).strip()
            def save():
                execute("git","add",".")
                execute("git","-c","user.name=test","-c","user.email=test@example.invalid","commit","-qm","fixture")
                return execute("git","rev-parse","HEAD")
            execute("git","init","-q")
            admin=tmp/"var/www/lavie/admin"
            (admin/"assets").mkdir(parents=True)
            (admin/"index.html").write_text("original")
            (admin/"assets/old.js").write_text("original js")
            for item in ["admin/index.html","site/fonts.css","site/fonts/example.woff2","site/images/brand/logo-gold-160.png"]:
                (work/item).parent.mkdir(exist_ok=True,parents=True)
                (work/item).touch()
            (work/"backend/test").touch()
            base=save()
            (work/"backend/test").write_text("first release")
            previous=save()
            etc=tmp/"etc/slotguard"
            cert=etc/"certs/russian-root.crt"
            cert.parent.mkdir(parents=True)
            cert.write_text("test-only")
            extra=etc/"extra-paths"
            extra.write_text("etc/slotguard/certs/russian-root.crt")
            extra.chmod(0o600)
            backups=tmp/"var/backups/slotguard"
            backups.mkdir(parents=True,mode=0o700)
            release=updates/("release-"+rel.OLD)
            release.mkdir()
            runtime=release/"runtime.url"
            runtime.write_text("postgresql://sg_runtime:not-for-output@postgres:5432/slotguard?schema=public")
            runtime.chmod(0o600)
            daily=work/"scripts/one-host-backup.sh"
            writer=Path(__file__).with_name("backup-evidence.py").resolve()
            (report/"backup.json").write_text('{"backupAt":"synthetic"}')
            source=Path(rel.__file__).read_text()
            for a,b in [(rel.ADMIN,admin),(rel.BASE,base),(rel.PREVIOUS,previous),(rel.DAILY,daily),(rel.BACKUPS,backups),
                        ("/etc/slotguard",etc),(rel.LIVE,live),(rel.UPDATES,updates),(rel.REPORT,report),(rel.WRITER,writer),
                        ("st_uid==0","st_uid=="+str(os.getuid())),("os.geteuid()==0","True"),
                        ("1000",str(os.getgid())),(",0,"+str(os.getgid())+")",","+str(os.getuid())+","+str(os.getgid())+")"),
                        ("time.sleep(2)","pass")]:
                source=source.replace(str(a),str(b))
            source=source.replace('relative_to("/")','relative_to("'+str(tmp)+'")').replace('f[1:]+"','f[len("'+str(tmp)+'/"):]+"')
            (work/"scripts/release.py").write_text(source)
            for name in ("check-runtime.cjs","diagnose-final.cjs"):
                (work/"scripts"/name).touch()
            # Run the real backup shell in a disposable filesystem with a synthetic dump.
            script=Path(__file__).with_name("one-host-backup.sh").read_text()
            for a,b in [(rel.LIVE,live),(rel.UPDATES,updates),(rel.WRITER,writer),(rel.REPORT,report),
                        (rel.BACKUPS,backups),("/etc/slotguard",etc)]:
                script=script.replace(str(a),str(b))
            script=script.replace("$EUID = 0","$EUID = "+str(os.getuid())).replace("0:700",str(os.getuid())+":700")
            script=script.replace("^0:(", "^"+str(os.getuid())+":(").replace(')" = 0',')" = '+str(os.getuid()))
            script=script.replace("export PATH=/usr","export PATH=$PATH:/usr").replace("tar -C / ","tar -C "+str(tmp)+" ")
            script=script.replace("#/}","#"+str(tmp)+"/}").replace("opt/SlotGuard-recovery/","live/")
            daily.write_text(script)
            (etc/"release-path").write_text(str(release))
            (release/"shield.env").touch()
            for d in ("etc/nginx","etc/letsencrypt","var/www/lavie/site","var/www/lavie/admin","live/backend"):
                (tmp/d).mkdir(parents=True,exist_ok=True)
            for f in (".env","backend/.env"):
                (live/f).touch()
            age=shutil.which("age") and shutil.which("age-keygen")
            if age:
                execute("age-keygen","-o",str(tmp/"key"))
                (etc/"recipients.txt").write_text(execute("age-keygen","-y",str(tmp/"key"))+"\n")
            else:
                (etc/"recipients.txt").touch()
                (tmp/"bin/age").write_text('#!/bin/bash\ncat > "$4"\n')
                (tmp/"bin/age").chmod(0o700)
            env["MIN_FREE_MIB"]="10"
            sha=save()
            files=[(updates if "/" in f else live)/f.replace(rel.BASE,base).replace(rel.PREVIOUS,previous) for f in rel.FILES]
            for f in files:
                f.parent.mkdir(exist_ok=True)
                f.touch()
            files[5].write_text('services: {backend: {environment: {DATABASE_URL: "${SG_RUNTIME_URL:?required}"}}}')
            env["FILES"]=",".join(map(str,files))
            files[-1].write_text(json.dumps({"services":{"backend":{"image":"slotguard-backend:"+previous,
                "environment":{"SHIELD_BACKUP_STATUS_FILE":"/run/slotguard/backup.json"},
                "volumes":[{"type":"bind","source":str(report),"target":"/run/slotguard","read_only":True}]}}}))
            env["BASE"]=previous
            (tmp/"image").write_text("old")
            (tmp/"bin/docker").write_text('''#!/usr/bin/env python3
import sys,os,json
from pathlib import Path
a=sys.argv[1:]
t=Path(os.environ["FIX"])
image=(t/"image").read_text()
cert=str(t/"etc/slotguard/certs/russian-root.crt")
url="postgresql://sg_runtime:not-for-output@postgres:5432/slotguard?schema=public"
if a[0]=="compose" and str(t/"live/runtime.yml") in a:
 assert os.environ.get("SG_RUNTIME_URL")==url
elif a[0]!="compose":
 assert "SG_RUNTIME_URL" not in os.environ
cfg={"environment":{"DATABASE_URL":url},"volumes":[dict(source=cert,target=cert,read_only=True,type="bind")]}
if a[0]=="ps":print("a"*12)
elif a[:2]==["inspect","-f"] or "ps" in a:print("a"*64)
elif a[0]=="inspect":
 labels={"com.docker.compose.project.working_dir":str(t/"live"),"com.docker.compose.project.config_files":os.environ["FILES"]}
 mounts=[dict(Type="bind",Source=cert,Destination=cert,RW=False)]
 mounts.append(dict(Type="bind",Source=str(t/"reports"),Destination="/run/slotguard",RW=False))
 print(json.dumps([dict(Image=image,State=dict(Running=True),Mounts=mounts,Config=dict(Image="slotguard-backend:"+os.environ["BASE"],Labels=labels,Env=["DATABASE_URL="+url,"SHIELD_BACKUP_STATUS_FILE=/run/slotguard/backup.json"],Cmd=["node","dist/index.js"]))]))
elif a[0]=="build" and "--output" in a:
 d=Path(a[a.index("--output")+1].split("dest=")[1])
 (d/"assets").mkdir(parents=True)
 (d/"index.html").write_text("new admin")
 for ext in ("css","js","woff2","png"):(d/"assets"/("new."+ext)).write_text("asset")
elif a[0]=="build":(t/"built").touch(exist_ok=False)
elif a[:2]==["image","inspect"]:print("old" if "before-" in a[-1] else "new")
elif a[:2]==["image","tag"]:pass
elif "config" in a:
 for x in a:
  if x.endswith("/final.yml"):
   overlay=json.loads(Path(x).read_text())["services"]["backend"]
   cfg["volumes"]+=overlay["volumes"]
   cfg["environment"].update(overlay["environment"])
   cfg["image"]=overlay["image"]

 print(json.dumps(dict(services=dict(backend=cfg))))
elif "up" in a:
 assert a[-1]=="backend" and "--no-deps" in a and a.count("-f")==10
 (t/"image").write_text("old" if any(x.endswith("/rollback.yml") for x in a) else "new")
 with (t/"calls").open("a") as out:out.write("1")
elif "postgres" in a:
 assert "exec" in a and a.count("-f") in (4,10)
 print("synthetic-dump")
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
                return execute("python3","-I","scripts/release.py",action,sha,ok=ok)
            files[5].unlink()
            self.assertIn("runtime.yml",release("preflight",False))
            files[5].touch()
            env["SG_RUNTIME_URL"]="stale-not-for-output"
            runtime.chmod(0o644)
            self.assertIn("runtime.url",release("preflight",False))
            runtime.chmod(0o600)
            runtime_value=runtime.read_text()
            runtime.write_text(runtime_value+"\nnot-for-output")
            self.assertIn("one URL",release("preflight",False))
            runtime.write_text(runtime_value+"\n")
            import fcntl
            with open(backups/".lock","w") as lock:
                fcntl.flock(lock,fcntl.LOCK_EX)
                self.assertIn("daily backup is running",release("preflight",False))
                self.assertFalse((tmp/"built").exists())
            for action in ("preflight","install","diagnose","install"):
                release(action)
            self.assertEqual((tmp/"calls").read_text(),"1")
            self.assertEqual((tmp/"image").read_text(),"new")
            self.assertEqual((admin/"index.html").read_text(),"new admin")
            self.assertEqual((report/"backup.json").read_text(),'{"backupAt":"synthetic"}')
            r=updates/("final-"+sha)
            for file in r.iterdir():
                if file.is_file(): self.assertNotIn("not-for-output",file.read_text())
            self.assertEqual(extra.read_text().count("final.yml"),1)
            release("backup")
            env.pop("SG_RUNTIME_URL")
            execute("bash",str(daily),"--run")
            sets=list(backups.glob("*/config.age"))
            self.assertEqual(len(sets),2)
            for i,archive in enumerate(sets):
                if age:
                    unpack=tmp/("archive"+str(i))
                    execute("age","-d","-i",str(tmp/"key"),"-o",str(unpack),str(archive))
                else:
                    unpack=archive
                with tarfile.open(unpack) as tar:
                    name=(r/"final.yml").relative_to(tmp).as_posix()
                    self.assertEqual(tar.extractfile(name).read(),(r/"final.yml").read_bytes())
            self.assertEqual(len([s for s in sets if "-post-" in s.parent.name]),1)
            release("rollback")
            self.assertEqual(extra.read_text(),"etc/slotguard/certs/russian-root.crt")
            self.assertEqual((tmp/"image").read_text(),"old")
            self.assertEqual((admin/"index.html").read_text(),"original")
            self.assertEqual((admin/"assets/old.js").read_text(),"original js")
