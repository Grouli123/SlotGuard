"""Consume Compose JSON on stdin. Only emit fixed labels and review items."""
import json
import os
import sys

def checks(doc):
    services = doc["services"]
    required = ("postgres", "backend", "client-bot")
    for name in required:
        if name not in services:
            yield name + ": missing"
    if not set(services.get("postgres", {}).get("networks") or ["default"]).intersection(
        services.get("backend", {}).get("networks") or ["default"]):
        yield "backend: database network"
    for service_name, service in services.items():
        name = service_name if service_name in required else "additional service"
        if service.get("privileged") or service.get("network_mode") == "host" or service.get("pid") == "host":
            yield name + ": isolation"
        for port in service.get("ports", []):
            if port.get("host_ip") not in ("127.0.0.1", "::1"):
                yield name + ": port binding"
        for volume in service.get("volumes", []):
            if any(str(volume.get(k, "")).endswith("docker.sock") for k in ("source","target")):
                yield name + ": docker socket"
            if volume.get("type") == "bind" and not volume.get("read_only"):
                yield name + ": writable bind"
        user = str(service.get("user","")).split(":")[0]
        if user in ("root","0"):
            yield name + ": root"
        if service.get("cap_add"):
            yield name + ": extra capabilities"
        if name != "postgres" and "ALL" not in service.get("cap_drop",[]):
            yield name + ": check capabilities"
        if not {"no-new-privileges:true","no-new-privileges=true"}.intersection(service.get("security_opt",[])):
            yield name + ": no-new-privileges"
        if service.get("restart","no") == "no":
            yield name + ": restart policy"
        health = service.get("healthcheck",{})
        if not health.get("test") or health.get("disable") or health.get("test") == ["NONE"]:
            yield name + ": healthcheck"
        limits = service.get("deploy",{}).get("resources",{}).get("limits",{})
        if not (service.get("mem_limit") or limits.get("memory")) or not (service.get("cpus") or limits.get("cpus")):
            yield name + ": resource limits"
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
