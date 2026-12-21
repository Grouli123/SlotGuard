import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

SCRIPT=Path(__file__).resolve().with_name("referral-release.py")


class ReferralRelease(unittest.TestCase):
    def setUp(self):
        self.tool=runpy.run_path(str(SCRIPT))["main"].__globals__
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root=Path(tmp.name).resolve()
        self.web=self.root/"web"
        for path in ["base/widget","site/widget","web/site/widget","admin/dist/assets","web/admin/assets"]:
            (self.root/path).mkdir(parents=True)
        for name in self.tool["PAGES"]:
            old="v1"
            new="v2"
            if name=="index.html":
                old=('<link href="styles.css?v=studio-1"><h3>«Приведи друга»</h3></section>'
                     'Как получить код приглашения?</div><script src="config.js"></script>'
                     '<script src="widget/slotguard-widget.js"></script><script src="friends.js"></script>')
                new=old.replace('»','» согласие').replace('<script src="config','<dialog id="inviteChoice"></dialog><script src="config')
            (self.root/"site"/name).write_text(new)
            if name!="referral-consent.html":
                (self.root/"base"/name).write_text(old)
                (self.web/"site"/name).write_text(old.replace('widget.js"','widget.js?v=auto4"'))
        (self.root/"admin/dist/assets/demo.js").write_text("demo")
        (self.root/"admin/dist/index.html").write_text("new admin")

    def test_patch_preserves_local_header_and_widget_tag(self):
        dst=self.web/"site/index.html"
        dst.write_text("local-config"+dst.read_text())
        result=self.tool["pages"](self.root,self.web)
        self.assertTrue(result[dst].startswith(b"local-config"))
        self.assertEqual(result[dst].count(b"?v=consent21"),3)
        self.assertIn(b"inviteChoice",result[dst])
        self.assertNotIn("inviteChoice",dst.read_text())
        (self.web/"site/consent.html").write_text("different")
        with self.assertRaises(ValueError):
            self.tool["pages"](self.root,self.web)

    def test_no_old_backend_after_migration(self):
        sha="a"*40
        old="b"*40
        n=self.root/("final-"+sha)
        n.mkdir()
        (self.root/"RELEASE").write_text(sha)
        (self.root/"extra").write_text("old")
        (n/"extra.before").write_text("old")
        (n/"before.json").write_text('{"files":[],"old":"'+old+'","extra":"changed"}')
        ops=[]
        g=self.tool
        g.update(ROOT=self.root,UP=self.root,EXTRA=self.root/"extra",WEB=self.web,owned=lambda _:True,
                 call=lambda *args:b"slotguard/postgres",sql=lambda _: "1",
                 inspect=lambda:{"Config":{"Image":g["image"](sha)},"State":{"Running":True}},
                 compose=lambda *args:ops.append(args[1]),ready=lambda *_:None,migrations=lambda *_:None)
        g["INSTALL_PARENT"]=self.root.parent
        with patch.object(os,"geteuid",return_value=0):
            g["main"]("rollback")
            self.assertEqual(ops,["stop"])
            g["sql"]=lambda _: "0"
            g["main"]("rollback")
            self.assertEqual(ops,["stop","stop","up"])
