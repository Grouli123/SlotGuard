#!/usr/bin/env bash
# Run as an unprivileged user on an isolated host, with a trusted PG16 custom archive.
set -euo pipefail
umask 077
archive=$(realpath "${1:?archive required}")
test -r "$archive"
[[ $(id -u) != 0 && $(pg_restore --version) == *" 16."* && $(postgres --version) == *" 16."* ]]
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS PGSSLMODE PGDATABASE DATABASE_URL
work=$(mktemp -d)
trap 'pg_ctl -D "$work/db" stop -m fast >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT
openssl rand -hex 32 >"$work/key"
export PGPASSWORD=$(cat "$work/key") PGUSER=restore_check PGHOST=127.0.0.1 PGPORT=$((30000+RANDOM%20000))
pg_restore --list "$archive" >"$work/list"
initdb --locale=C -E UTF8 -D "$work/db" -U "$PGUSER" --auth=scram-sha-256 --pwfile="$work/key" >/dev/null
pg_ctl -D "$work/db" -l "$work/log" -o "-h 127.0.0.1 -p $PGPORT -c unix_socket_directories='' -c timezone=Europe/Moscow -c jit=off" start >/dev/null
createdb -T template0 validation
pg_restore --exit-on-error --no-owner --no-acl --single-transaction -d validation "$archive" 2>"$work/restore.log" || { echo "Restore failed"; exit 1; }
psql -X -v ON_ERROR_STOP=1 -d validation -At <<'SQL'
DO $$
BEGIN
 IF current_setting('TimeZone') <> 'Europe/Moscow'
 OR EXISTS (SELECT FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL)
 OR EXISTS (SELECT FROM time_slots WHERE end_at<=start_at)
 OR EXISTS (SELECT FROM bookings WHERE end_at<=start_at)
 OR EXISTS (SELECT FROM pg_constraint WHERE contype='f' AND NOT convalidated)
 THEN RAISE EXCEPTION 'Restore invariant failed'; END IF;
END $$;
SELECT 'migrations',count(*) FROM _prisma_migrations WHERE finished_at IS NOT NULL;
SELECT 'bookings',count(*) FROM bookings;
SELECT 'services',count(*) FROM services;
SELECT 'time_slots',count(*) FROM time_slots;
SELECT 'rules',count(*) FROM schedule_rules;
SELECT 'closures',count(*) FROM schedule_closures;
SQL
