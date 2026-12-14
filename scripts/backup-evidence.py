"""Record only the outcome reported by a trusted backup/restore job. Never open a dump."""
import argparse
import datetime
import json
import os
import pathlib
import tempfile

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("file", type=pathlib.Path)
    parser.add_argument("result", choices=["backup-failed","backup-ok", "restore-ok", "restore-failed"])
    args = parser.parse_args()
    file = args.file
    current = json.loads(file.read_text()) if file.exists() else {}
    record = {k: current[k] for k in ("backupAt","backupFailed","restoreAt","restoreOK","lastRestoreOKAt") if k in current}
    if record.get("restoreOK") is True and "restoreAt" in record:
        record["lastRestoreOKAt"] = record["restoreAt"]
    now = datetime.datetime.now(datetime.timezone.utc).isoformat()
    if args.result == "backup-ok":
        record["backupAt"] = now
        record.pop("backupFailed",None)
    elif args.result=="backup-failed":
        record["backupFailed"]=True
    else:
        if args.result == "restore-ok":
            record["lastRestoreOKAt"] = now
        record.update(restoreAt=now, restoreOK=args.result == "restore-ok")
    with tempfile.NamedTemporaryFile("w", dir=file.parent, delete=False) as out:
        json.dump(record, out)
        out.flush()
        os.fsync(out.fileno())
        os.fchmod(out.fileno(),0o640)
    os.replace(out.name,file)

if __name__ == "__main__":
    main()
