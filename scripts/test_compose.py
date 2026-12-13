import subprocess, json, os, unittest
from pathlib import Path

class Configuration(unittest.TestCase):
    def test_redaction(self):
        data={"services":{"backend":{"privileged":True,"environment":{"X":"hidden-marker"},
              "ports":[{"host_ip":"0.0.0.0"}],"volumes":[{"source":"/var/run/docker.sock"}]}}}
        p=subprocess.run(["python3",Path(__file__).with_name("check-compose.py")],
            env={**os.environ,"EXPECTED_VOLUME":"test"},input=json.dumps(data),capture_output=True,text=True)
        self.assertEqual(p.returncode,1)
        self.assertNotIn("hidden-marker",p.stdout+p.stderr)
        for label in ["port binding","docker socket","verify data volume","isolation"]:
            self.assertIn(label,p.stdout)
