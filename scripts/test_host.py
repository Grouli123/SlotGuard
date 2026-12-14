import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import host_monitor as monitor


class Host(unittest.TestCase):
    def test_inventory(self):
        with tempfile.TemporaryDirectory(dir=".") as root:
            directory=Path(root)
            path=directory/"authorized_keys"
            path.write_text("test-only")
            (directory/"link").symlink_to("authorized_keys")
            base=monitor.inventory([directory])
            self.assertNotIn("test-only",json.dumps(base))
            self.assertEqual(base,monitor.inventory([directory]))
            path.write_text("changed")
            self.assertNotEqual(base,monitor.inventory([directory]))
            path.unlink()
            self.assertNotEqual(base,monitor.inventory([directory]))

    def test_atomic_disk_failure(self):
        with tempfile.TemporaryDirectory(dir=".") as root:
            path=Path(root)/"report"
            monitor.atomic(path,{"previous":1},True)
            with patch("os.fsync",side_effect=OSError(28,"synthetic full disk")):
                with self.assertRaises(OSError):
                    monitor.atomic(path,{"broken":1},True)
            self.assertEqual(path.read_text(),'{"previous":1}')
            self.assertEqual(path.stat().st_mode & 0o777,0o640)
            self.assertEqual(monitor.grade(96),"failed")

    def test_signals(self):
        import hashlib
        from local_signals import rules, upgrades
        sample="hook input hook forward hook output sg_denied drop"
        digest=hashlib.sha256(sample.encode()).hexdigest()
        self.assertEqual(rules(sample,None),"unknown")
        self.assertEqual(rules(sample,digest),"ok")
        self.assertEqual(rules(sample+" drift",digest),"failed")
        text="Reading package lists...\n0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n"
        self.assertEqual(upgrades(text,1),"ok")
        self.assertEqual(upgrades(text,90000),"unknown")
        self.assertEqual(upgrades(text.replace("0 upgraded","1 upgraded"),1),"warning")
