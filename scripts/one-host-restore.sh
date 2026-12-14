#!/usr/bin/env bash
# Never connect to the live cluster. Run as a separate user with a temporary offline identity.
set -euo pipefail
umask 077
if [[ ${1:-} == --dry-run ]]; then echo "Preview: verify hashes, decrypt, test isolated PostgreSQL 16"; exit 0; fi
[[ $EUID != 0 && ${1:-} == --test ]]
: "${IDENTITY:?}" "${TMPDIR:?}"
scripts=$(cd "$(dirname "$0")" && pwd)
cd "${2:?trusted backup directory}"
for f in SHA256SUMS db.age config.age; do test -f "$f" && test ! -L "$f"; done
diff -q SHA256SUMS <(sha256sum db.age config.age) >/dev/null
work=$(mktemp -d)
trap 'rm -f -- "$work/db.dump"; rmdir "$work"' EXIT
age -d -i "$IDENTITY" config.age | tar -tzf - >/dev/null
age -d -i "$IDENTITY" -o "$work/db.dump" db.age
bash "$scripts/restore-check.sh" "$work/db.dump"
