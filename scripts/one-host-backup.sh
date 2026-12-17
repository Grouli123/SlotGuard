#!/usr/bin/env bash
# No automatic deletion. Move expired sets to the review list only.
set -euo pipefail
set +x
umask 077
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
dest=/var/backups/slotguard
cfg=/etc/slotguard
live=/opt/SlotGuard-recovery
report=/var/lib/slotguard-report/backup.json
tool=/usr/local/lib/slotguard/backup-evidence.py
days=${KEEP_DAYS:-30}
min=${MIN_FREE_MIB:-2048}
[[ $days =~ ^[1-9][0-9]{0,3}$ && $min =~ ^[1-9][0-9]{1,8}$ ]]
if [[ ${1:-} == --dry-run ]]; then
  echo "Preview: encrypted PostgreSQL + config + static assets; retention review after $days days; minimum free $min MiB"
  exit 0
fi
[[ ( ${1:-} == --run || ${1:-} == --snapshot ) && $EUID = 0 && ! -L "$dest" && $(stat -c '%u:%a' "$dest") == 0:700 ]]
exec 9>"$dest/.lock"
flock -n 9 || { [[ $1 == --run ]] && exit 0; exit 1; }
trap 'python3 "$tool" "$report" backup-failed || true' ERR
test "$(df -Pm "$dest" | awk 'END{print $4}')" -ge "$min"
test "$(stat -c %u "$cfg/recipients.txt")" = 0
test -s "$cfg/release-path"
release=$(cat "$cfg/release-path")
[[ "$release" =~ ^/opt/slotguard-updates/release-[0-9a-f]{40}$ ]] || false
cd "$live"
C=(docker compose -p slotguard -f docker-compose.yml -f docker-compose.telegram.yml -f docker-compose.schedule.yml -f docker-compose.timezone.yml)
day=$(TZ=Europe/Moscow date +%F)
extras=()
if [[ $1 == --snapshot ]]; then
  dir=${2:?}
  [[ $dir =~ ^/opt/slotguard-updates/final-[0-9a-f]{40}$ && ! -L "$dir" && $(stat -c '%u:%a' "$dir") == 0:700 ]]
  test -f "$dir/snapshot-paths"
  C=(docker compose -p slotguard)
  while IFS= read -r f; do C+=(--env-file "$f"); done < "$dir/env-paths"
  while IFS= read -r f; do C+=(-f "$f"); done < "$dir/compose-paths"
  extras=(-T "$dir/snapshot-paths")
  runtime=/opt/slotguard-updates/release-d26fe523c7ce1d6c2fe5a60cc674b09635343b43/runtime.url
  [[ -f $runtime && ! -L $runtime && $(stat -c '%u:%a' "$runtime") =~ ^0:(400|600)$ ]]
  mapfile -t lines < "$runtime"
  [[ ${#lines[@]} == 1 && ${lines[0]} =~ ^postgres(ql)?://sg_runtime[:@] ]]
  runtime_value=${lines[0]%$'\r'}
  day="$day-post-$(date -u +%H%M%SZ)-$(openssl rand -hex 6)"
elif [[ -f "$dest/$day/SHA256SUMS" ]]; then
  (cd "$dest/$day"; sha256sum --status -c SHA256SUMS)
  exit 0
fi
tmp=$(mktemp -d "$dest/.pending-XXXXXXXX")
encrypt() {
  age -R "$cfg/recipients.txt" -o "$1"
}
dump_database() {
  if [[ $1 == --snapshot ]]; then
    export SG_RUNTIME_URL="$runtime_value"
  fi
  "${C[@]}" exec -T postgres sh -ec 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"'
}
dump_database "$1" | encrypt "$tmp/db.age"
tar -C / -czf - etc/nginx etc/letsencrypt etc/slotguard/recipients.txt etc/slotguard/release-path etc/slotguard/extra-paths \
 var/www/lavie/site var/www/lavie/admin opt/SlotGuard-recovery/{.env,backend/.env,docker-compose.yml,docker-compose.telegram.yml,docker-compose.schedule.yml,docker-compose.timezone.yml} \
 "${release#/}/shield.env" "${release#/}/new.yml" --verbatim-files-from -T "$cfg/extra-paths" "${extras[@]}" | encrypt "$tmp/config.age"
(cd "$tmp"; test -s db.age && test -s config.age; sha256sum db.age config.age >SHA256SUMS; sha256sum --status -c SHA256SUMS; chmod 400 ./*)
test ! -e "$dest/$day"
mv -T -n "$tmp" "$dest/$day"
test ! -e "$tmp"
find "$dest" -mindepth 1 -maxdepth 1 -type d -name '20??-??-??' -mtime "+$days" -printf '%f\n' >"$dest/retention-review"
python3 "$tool" "$report" backup-ok
