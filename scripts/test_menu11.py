"""No Docker, credentials, internet or privileged paths in this rehearsal."""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("update",Path(__file__).with_name("slotguard-menu11.py"))
u = importlib.util.module_from_spec(spec)
spec.loader.exec_module(u)


class CaptchaRelease(unittest.TestCase):
    def test_patch_rejects_ambiguous_html(self):
        for html in (b"",b"frame-src 'self';"*2+b'src="widget/slotguard-widget.js"'):
            with self.assertRaises(ValueError):
                u.homepage(html)

    def test_rehearsal(self):
        with tempfile.TemporaryDirectory() as work:
            root=Path(work).resolve()
            old=u.PR10
            sha=u.NEW
            p=root/("final-"+old)
            p.mkdir(mode=0o700)
            paths=["/example/docker-compose.yml"]+[f"/example/{i}" for i in range(7)]
            (p/"compose-paths").write_text("\n".join(paths))
            for name in ("env-paths","snapshot-paths"):
                (p/name).write_text("")
            extra=root/"extra"
            extra.write_text("old\n")
            inc=root/"site.conf"
            inc.write_text("""add_header Content-Security-Policy "script-src 'self'; frame-src 'self'; frame-ancestors 'none';" always;
# local settings
location ~ ^/(captcha-frame|measure) { add_header Content-Security-Policy "sandbox allow-scripts allow-forms"; }
""")
            home=root/"site/index.html"
            home.parent.mkdir()
            home.write_bytes(b"""frame-src 'self' https://yandex.ru; src="widget/slotguard-widget.js?v=auto4" """)
            config=root/"site/config.js"
            config.write_text("ysc1_test")
            widget=root/"site/widget/slotguard-widget.js"
            widget.parent.mkdir()
            widget.write_text("old-widget")
            panel=root/"admin/index.html"
            panel.parent.mkdir()
            panel.write_text("old-admin")
            (root/"admin/assets").mkdir()
            (root/"admin/dist/assets").mkdir(parents=True)
            (root/"admin/dist/assets/test.js").write_text("new")
            (root/"admin/dist/index.html").write_text("new-admin")
            (root/"scripts").mkdir()
            (root/"scripts/check-runtime.cjs").write_text("")
            for i,path in enumerate([home,widget,panel,inc]):
                (p/f"new{i}").write_bytes(path.read_bytes())
            cap=root/("final-"+u.OLD)
            cap.mkdir()
            (cap/"new3").write_bytes(inc.read_bytes())
            (p/"new3").unlink()
            before=[f.read_bytes() for f in (inc,home,panel,widget,config)]
            state={"release":old,"backup":0}
            def inspect():
                return {"Config":{"Image":u.image(state["release"]),"Labels":{"com.docker.compose.project.config_files":",".join(paths)},"Env":["PRIVACY_REDACT=manual"] if state["release"]==sha else []},
                        "Image":state["release"],"State":{"Running":True}}
            def call(*args,**kwargs):
                if args[:2]==("docker","image"):return args[-1].split(":")[1].encode()
                if args[:2]==("nginx","-T"):return f"# configuration file {inc}:".encode()
                if args[0]=="bash":state["backup"]+=1
                if args[0]=="curl":return b'{"status":"ok"}'
                return b"ok"
            def compose(d,*args,**kwargs):
                version=d.name.removeprefix("final-")
                if args[0]=="up":
                    self.assertIn("--no-deps",args)
                    self.assertEqual(args[-1],"backend")
                    state["release"]=version
                data={"image":u.image(version)}
                if version==sha:
                    self.assertIn('PRIVACY_REDACT: "manual"',(d/"final.yml").read_text())
                    data["environment"]={"PRIVACY_REDACT":"manual"}
                return json.dumps({"services":{"backend":data}})
            def get(host,path):
                return b'{"captcha":true}' if path.startswith("/api") else widget.read_bytes()
            with patch.multiple(u,UP=root,WEB=root,LIVE=Path("/example"),ROOT=root,EXTRA=extra,NGINX=root,
                    owned=lambda _:True,inspect=inspect,compose=compose,
                    call=call,verify_captcha=lambda:None,local_https=get),patch.object(u.shutil,"disk_usage",return_value=type("Disk",(),{"free":10**10})):
                widget.write_text("edited")
                with self.assertRaises(ValueError):u.update("check",sha,inc)
                widget.write_text("old-widget")
                u.update("check",sha,inc)
                self.assertEqual([f.read_bytes() for f in (inc,home,panel,widget,config)],before)
                widget.write_text("new-widget")
                # Separate release and web roots for the widget copy.
                bundle=root/"bundle"
                (bundle/"site/widget").mkdir(parents=True)
                (bundle/"site/widget/slotguard-widget.js").write_text("new-widget")
                u.shutil.copytree(root/"admin/dist",bundle/"admin/dist")
                u.shutil.copytree(root/"scripts",bundle/"scripts")
                widget.write_text("old-widget")
                with patch.object(u,"ROOT",bundle),patch.object(u.subprocess,"run") as docker_build:
                    u.update("apply-manual",sha,inc)
                    self.assertIn("local settings",inc.read_text())
                    self.assertEqual(widget.read_text(),"new-widget")
                    self.assertIn("auto4",home.read_text())
                    self.assertEqual(inc.read_bytes(),before[0])
                    self.assertIn("var/www/lavie-captcha",extra.read_text())
                    u.update("snapshot",sha,inc)
                    self.assertEqual(state["backup"],2)
                    u.update("rollback",sha,inc)
                    self.assertEqual(state["release"],old)
                    self.assertEqual([f.read_bytes() for f in (inc,home,panel,widget,config)],before)


class Safety(unittest.TestCase):
 def setUp(self):
    d=tempfile.TemporaryDirectory()
    self.addCleanup(d.cleanup)
    self.f=Path(d.name)/'plan'
    self.v={'База':'slotguard','Незавершённых обращений':0,'Карточек':11,'signature':'b'*32}
    self.f.write_text(json.dumps(self.v))
 def test_changed(self):
    with patch.object(u,'PLAN',self.f),patch.object(u,'overview',return_value={**self.v,'Карточек':12}),patch.object(u,'sql_run') as sql:
        with self.assertRaises(ValueError):u.cleanup("clean-tests")
        sql.assert_not_called()
 def test_plan(self):
    with patch.object(u,'PLAN',self.f),patch.object(u,'overview',return_value=self.v),patch.object(u,'sql_run') as sql:
        u.cleanup('plan')
        sql.assert_not_called()
 def test_no_backup(self):
    with patch.object(u,'PLAN',self.f),patch.object(u,'overview',return_value=self.v),patch.object(u,'sql_run') as sql,patch('builtins.input',return_value="DELETE TESTS"),patch.object(u,"update",side_effect=RuntimeError):
        with self.assertRaises(RuntimeError):u.cleanup('clean-tests')
        sql.assert_not_called()
 def test_abort(self):
    with patch.object(u,'PLAN',self.f),patch.object(u,'overview',return_value=self.v),patch.object(u,'sql_run') as sql,patch('builtins.input',return_value="no"):
        with self.assertRaises(ValueError):u.cleanup('clean-tests')
        sql.assert_not_called()
 def test_ddl(self):
    s=u.cleanup_sql('a'*32)
    self.assertLess(s.index('LOCK TABLE'),s.index('DELETE FROM'))
    self.assertIn('CREATE UNIQUE INDEX',s)
    self.assertTrue(s.strip().endswith("COMMIT;"))
    for table in ('admins','time_slots','services','"ConsentEvent"','"PrivacyLog"'):
        self.assertNotIn('DELETE FROM public.'+table,s)
