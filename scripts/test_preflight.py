import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class Policy(unittest.TestCase):
    def test_locked_copy_and_effective_policy(self):
        with tempfile.TemporaryDirectory(dir=".") as root:
            a, b = [Path(root) / name for name in ("before", "after")]
            value = "bc" * 32
            a.write_text("SHIELD_INBOX_KEY=" + value + "\nOTHER=marker\n")
            a.chmod(0o600)
            client = {"DATA_POLICY": "RU_STRICT", "TELEGRAM_ENABLED": "false"}
            core = dict(client, RU_APPROVED="captcha", SHIELD_INBOX_KEY=value)
            doc = {"services": {"backend": {"environment": core}, "client-bot": {"environment": client}}}

            def run(mode):
                proc = subprocess.run([sys.executable, Path(__file__).with_name("ru-preflight.py"), mode, a, b],
                                      input=json.dumps(doc), capture_output=True, text=True)
                self.assertNotIn(value, proc.stdout + proc.stderr)
                return proc.returncode

            self.assertEqual(run("prepare"), 0)
            self.assertNotIn("marker", b.read_text())
            self.assertNotEqual(run("prepare"), 0)
            self.assertEqual(run("verify"), 0)
            client["SHIELD_SMTP_PASSWORD"] = "marker"
            self.assertNotEqual(run("verify"), 0)
            del client["SHIELD_SMTP_PASSWORD"]
            core["SHIELD_INBOX_KEY"] = "00" * 32
            self.assertNotEqual(run("verify"), 0)
