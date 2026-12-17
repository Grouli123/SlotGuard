"""Rehearse release state transitions with synthetic Git, static files and a Docker double."""
import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class RuntimeRelease(unittest.TestCase):
    def test_patch_and_return(self):
        with tempfile.TemporaryDirectory(dir=".") as scratch:
            root = Path(scratch).resolve()
            work, live, site = root/"checkout", root/"live", root/"site"
            for d in (work, live, site, root/"updates", root/"bin", work/"site", work/"scripts",
                      site/"widget", work/"site/widget", work/"backend"):
                d.mkdir()
            env = dict(PATH=str(root/"bin")+":"+os.environ["PATH"], HOME=str(root), FIXTURE=str(root),
                       GIT_CONFIG_NOSYSTEM="1")
            def run(*cmd, success=True):
                proc = subprocess.run(cmd, cwd=work, env=env, text=True, capture_output=True, timeout=15)
                self.assertEqual(proc.returncode == 0, success, proc.stderr)
                return proc.stdout.strip()

            def save():
                run("git", "add", ".")
                run("git", "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid",
                    "commit", "-qm", "test")
                return run("git", "rev-parse", "HEAD")

            run("git", "init", "-q")
            assets = ("site.js", "policy.js", "widget/slotguard-widget.js")
            for f in assets:
                (work/"site"/f).write_text("before")
                (site/f).write_text("before")
            (site/"config.js").write_text("keep")
            base = save()
            for f in assets:
                (work/"site"/f).write_text("after")
            script = Path(__file__).with_name("runtime-release.sh").read_text()
            for old, new in (("/opt/SlotGuard-recovery", live), ("/var/www/lavie/site", site),
                             ("/opt/slotguard-updates", root/"updates"),
                             ("d26fe523c7ce1d6c2fe5a60cc674b09635343b43", base)):
                script = script.replace(old, str(new))
            self.assertNotIn("/opt/",script)
            self.assertNotIn("/var/www",script)
            (work/"release.sh").write_text(script)
            (work/"scripts/check-runtime.cjs").write_text("fixture")
            (work/"backend/test").touch()
            env["SHA"] = save()
            files = [live/name for name in ("docker-compose.yml","docker-compose.telegram.yml",
                    "docker-compose.schedule.yml","docker-compose.timezone.yml","runtime.yml")]
            for f in files:
                f.touch()
            env["FILES"] = ",".join(map(str, files[:-1]))
            (root/"current").write_text("old")
            (root/"bin/docker").write_text('''#!/bin/bash
set -eu
case "$*" in
  "ps "*|*" ps -q backend") echo abc123 ;;
  *working_dir*) echo "$FIXTURE/live";;
  *config_files*) echo "$FILES";;
  *"{{.Image}}"*) cat "$FIXTURE/current";;
  "image inspect "*before-*) echo old;;
  "image inspect "*) echo new;;
  "compose "*"config --quiet"|"compose "*"run -T "*|"compose "*"exec -T "*|"image tag "*|"build "*) ;;
  "compose "*" up -d --no-deps --no-build --pull never backend")
    [[ "$*" == *runtime.yml* ]]
    if [[ "$*" == *rollback.yml* ]]; then echo old; else echo new; fi >"$FIXTURE/current";;
  *) exit 44;;
esac
''')
            (root/"bin/curl").write_text("#!/bin/sh\nexit 0\n")
            for cmd in ("docker","curl"):
                (root/"bin"/cmd).chmod(0o700)
            run("bash","release.sh","prepare",success=False)
            env["FILES"] = ",".join(map(str, files))
            run("bash","release.sh","prepare")
            self.assertEqual((root/"current").read_text().strip(),"old")
            (site/"site.js").write_text("owner change")
            run("bash","release.sh","switch",success=False)
            (site/"site.js").write_text("before")
            for action, version, image in (("switch","after","new"), ("rollback","before","old")):
                run("bash","release.sh",action)
                self.assertEqual((root/"current").read_text().strip(), image)
                self.assertEqual((site/"config.js").read_text(),"keep")
                for f in assets:
                    self.assertEqual((site/f).read_text(), version)
