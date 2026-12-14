#!/usr/bin/env bash
# Read-only aggregates. Deliberately no host, URL, command or query arguments.
set -euo pipefail
count=${SAMPLES:-12}
[[ $count =~ ^[1-9][0-9]?$ ]]
for ((i=0;i<count;i++)); do
 date -u +%FT%TZ
 awk '/MemAvailable:/{print "available_kib",$2}' /proc/meminfo
 df -P / | awk 'END{print "disk",$5}'
 df -Pi / | awk 'END{print "inodes",$5}'
 curl -q --noproxy '*' -s --max-time 4 -o /dev/null -w 'health %{http_code} %{time_total}\n' http://127.0.0.1:3000/health || echo unavailable
 docker stats --no-stream --format '{{.CPUPerc}} {{.MemUsage}} {{.PIDs}}' $(docker ps --filter label=com.docker.compose.project=slotguard -q)
 if ((i+1<count)); then sleep 10; fi
done
