#!/usr/bin/env bash
set -euo pipefail
: "${EXPECTED_VOLUME:?Set the verified database volume name}"
export EXPECTED_VOLUME
files=(-p slotguard)
for file in docker-compose{,.telegram,.schedule,.timezone}.yml; do
  test -r "$file" || { echo "Missing $file"; exit 1; }
  files+=(-f "$file")
done
docker compose "${files[@]}" config --format json 2>/dev/null | python3 "$(dirname "$0")/check-compose.py"
docker compose "${files[@]}" ps --services --status running
df -h .
for file in .env backend/.env; do
  stat -c '%a %U %n' "$file"
done
