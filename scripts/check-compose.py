"""Read composed JSON from stdin. Never print environment values."""
import json
import os
import sys

def checks(doc):
    services = doc["services"]
    for name in ("postgres", "backend", "client-bot"):
        if name not in services:
            yield f"{name}: missing"
            continue
        service = services[name]
        if service.get("privileged") or service.get("network_mode") == "host":
            yield f"{name}: isolation"
        for port in service.get("ports", []):
            if port.get("host_ip") not in ("127.0.0.1", "::1"):
                yield f"{name}: port binding"
        for volume in service.get("volumes", []):
            if str(volume.get("source","")).endswith("docker.sock"):
                yield f"{name}: docker socket"
    volumes = doc.get("volumes", {})
    if not any(volumes.get(v.get("source"), {}).get("name") == os.environ["EXPECTED_VOLUME"]
               and v.get("target") == "/var/lib/postgresql/data"
               for v in services.get("postgres", {}).get("volumes", [])):
        yield "postgres: verify data volume"

if __name__ == "__main__":
    try:
        problems = list(checks(json.load(sys.stdin)))
    except (ValueError, KeyError, TypeError, AttributeError):
        sys.exit("Invalid compose JSON")
    print("\n".join(problems) or "Selected Compose checks passed")
    sys.exit(bool(problems))
