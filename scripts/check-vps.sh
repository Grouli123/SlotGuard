#!/usr/bin/env bash
# No sudo, configuration writes or raw environment output.
set -euo pipefail
export EXPECTED_VOLUME="${EXPECTED_VOLUME:?Set the verified database volume name}"
dir=$(cd "$(dirname "$0")" && pwd)
files=(-p slotguard)
for file in docker-compose{,.telegram,.schedule,.timezone}.yml; do
  test -r "$file" || { echo "Missing $file"; exit 1; }
  files+=(-f "$file")
done
review=0
check() {
  local name=$1
  shift
  if "$@" >/dev/null 2>&1; then echo "$name OK"; else echo "$name REVIEW"; review=1; fi
}
compose() { docker compose "${files[@]}" "$@" 2>/dev/null; }
compose config --format json | python3 "$dir/check-compose.py" || review=1
for name in postgres backend client-bot; do
  # Read numeric effective UID and capability masks of PID 1 only.
  if ! compose exec -T "$name" awk '/^Uid:/{print "Effective UID",$3} /^CapEff:|^NoNewPrivs:/{print $1,$2}' /proc/1/status; then
    echo "$name runtime REVIEW"; review=1
  else echo "$name runtime checked"; fi
done
for file in .env backend/.env; do
  mode=$(stat -Lc '%a' "$file" 2>/dev/null || echo 777)
  if [[ "$mode" != 600 && "$mode" != 400 ]]; then echo "$file permissions REVIEW"; review=1; fi
done
check Nginx nginx -t
ssh_policy() { sshd -T | awk '$1=="passwordauthentication" && $2=="no"{a=1} $1=="permitrootlogin" && $2=="no"{b=1} END{exit !(a&&b)}'; }
check SSH ssh_policy
firewall() { LC_ALL=C ufw status | grep '^Status: active'; }
check UFW firewall
check Docker-forwarding iptables -S DOCKER-USER
db_policy() {
  compose exec -T postgres sh -c 'PGOPTIONS="-c default_transaction_read_only=on" psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT NOT (rolsuper OR rolcreaterole OR rolcreatedb) FROM pg_roles WHERE rolname=current_user"' | grep -x t
}
check PostgreSQL-container-role db_policy
if [[ -n ${SHIELD_CERT_FILE:-} ]]; then check TLS openssl x509 -in "$SHIELD_CERT_FILE" -checkend 1209600 -noout; else echo "TLS REVIEW"; review=1; fi
check Backup python3 "$dir/backup-age.py" "${BACKUP_MARKER:-}"
exit "$review"
