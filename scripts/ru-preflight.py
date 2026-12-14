"""Extract only the existing inbox key, or compare merged Compose JSON without printing values."""
import hmac
import json
import os
from pathlib import Path
import re
import stat
import sys


def key(path):
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_mode & 0o077:
        raise ValueError()
    matches = [line.strip() for line in path.read_text().splitlines()
               if re.match(r'^\s*(?:export\s+)?SHIELD_INBOX_KEY\s*=', line)]
    if len(matches) != 1:
        raise ValueError()
    value = matches[0].split("=", 1)[1].strip()
    if value[:1] in ("'", '"') and value[-1:] == value[:1]:
        value = value[1:-1]
    if not re.fullmatch(r"[a-fA-F0-9]{64}", value):
        raise ValueError()
    return value


def main():
    mode, original, target = sys.argv[1:]
    value = key(Path(original))
    if mode == "prepare":
        fd = os.open(target, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        with os.fdopen(fd, "w") as out:
            out.write("SHIELD_INBOX_KEY=" + value + "\nRU_APPROVED=\nSHIELD_SMTP_ENABLED=false\n")
    elif mode == "verify":
        services = json.load(sys.stdin)["services"]
        core = services["backend"]["environment"]
        client = services["client-bot"]["environment"]
        if not hmac.compare_digest(key(Path(target)), value) or not hmac.compare_digest(
                core.get("SHIELD_INBOX_KEY", ""), value):
            raise ValueError()
        for env in (core, client):
            if env.get("DATA_POLICY") != "RU_STRICT" or env.get("TELEGRAM_ENABLED") != "false":
                raise ValueError()
            if env.get("NODE_TLS_REJECT_UNAUTHORIZED") == "0":
                raise ValueError()
        if any(v and k.startswith(("SHIELD_SMTP_", "SHIELD_MAX_ADMIN_", "SHIELD_INBOX_KEY"))
               for k, v in client.items()):
            raise ValueError()
        if "captcha" not in core.get("RU_APPROVED", "").split(","):
            raise ValueError()
    else:
        raise ValueError()
    print("OK")


if __name__ == "__main__":
    try:
        main()
    except Exception:
        sys.exit("STOP: check file permissions, key continuity, policy, channel isolation and captcha approval")
