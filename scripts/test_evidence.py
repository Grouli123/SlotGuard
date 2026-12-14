import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

class Evidence(unittest.TestCase):
    def test_separate_outcomes(self):
        with tempfile.TemporaryDirectory(dir=".") as root:
            file = Path(root) / "evidence.json"
            def report(result):
                subprocess.run([sys.executable, Path(__file__).with_name("backup-evidence.py"), file, result], check=True)
                return json.loads(file.read_text())
            backup = report("backup-ok")
            self.assertEqual(list(backup), ["backupAt"])
            self.assertTrue(report("backup-failed")["backupFailed"])
            backup=report("backup-ok")
            self.assertNotIn("backupFailed",backup)
            failed = report("restore-failed")
            self.assertFalse(failed["restoreOK"])
            restored = report("restore-ok")
            self.assertTrue(restored["restoreOK"])
            self.assertEqual(restored["backupAt"],backup["backupAt"])
            self.assertEqual(report("restore-failed")["lastRestoreOKAt"],restored["restoreAt"])
            self.assertEqual(file.stat().st_mode & 0o777, 0o640)
