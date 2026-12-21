#!/usr/bin/env bash
# Synthetic tests only. Never accept a supplied server, URL or password.
set -euo pipefail
umask 077
if [[ ${1:-} != --clean-environment ]]; then
  exec env -i PATH="$PATH" LD_LIBRARY_PATH="${LD_LIBRARY_PATH:-}" TMPDIR="${TMPDIR:-/tmp}" bash "$0" --clean-environment "${1:-}"
fi
cd "$(dirname "$0")/../backend"
[[ $(id -u) != 0 && $(postgres --version) == *" 16."* && ! -e .env && ! -e prisma/.env ]]
unset PGHOSTADDR PGOPTIONS PGSERVICE PGSERVICEFILE DATABASE_URL
work=$(mktemp -d)
export HOME="$work"
trap 'pg_ctl -D "$work/db" stop -m fast >/dev/null 2>&1 || true; rm -rf -- "$work"' EXIT
openssl rand -hex 32 >"$work/key"
export PGUSER=fixture_owner PGHOST=127.0.0.1 PGPORT=$((30000+RANDOM%20000)) TZ=Europe/Moscow
export PGPASSWORD=$(cat "$work/key")
initdb --locale=C -E UTF8 -D "$work/db" -U "$PGUSER" --auth=scram-sha-256 --pwfile="$work/key" >/dev/null
pg_ctl -D "$work/db" -l "$work/log" -o "-h 127.0.0.1 -p $PGPORT -c unix_socket_directories='' -c timezone=Europe/Moscow -c jit=off" start
if [[ ${2:-} == --privacy-upgrade ]]; then
  createdb shield_upgrade
  export PGDATABASE=shield_upgrade
  for migration in prisma/migrations/*/migration.sql; do
    if [[ $migration == *20261218000100_privacy/* ]]; then
      psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO clients(name,phone,policy_accepted_at) VALUES ('fixture','synthetic',TIMESTAMP '2026-01-01'),('no consent','fixture',NULL);
INSERT INTO referrals(referrer_phone,referee_phone,status) VALUES ('fixture','synthetic','pending');
SQL
    fi
    if [[ $migration == *20261219000100_invites/* ]]; then
      psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
UPDATE clients SET "inviteCode"='LAVI-0011223344556677' WHERE phone='fixture';
UPDATE referrals SET status='granted', first_visit_at=NOW() WHERE referrer_phone='fixture';
SQL
    fi
    if [[ $migration == *20261221000100_referral_consent/* ]]; then
      psql -Xq -v ON_ERROR_STOP=1 -f ../scripts/referral-report.sql
      sed 's/^COMMIT;$/ROLLBACK;/' "$migration" | psql -Xq -v ON_ERROR_STOP=1
      [[ $(psql -XAtqc "SELECT count(*) FROM information_schema.columns WHERE table_name='referrals' AND column_name='programEventId'") == 0 ]]
      [[ $(psql -XAtqc 'SELECT count(*) FROM "LegalVersion"') == 8 ]]
    fi
    psql -Xq -v ON_ERROR_STOP=1 -f "$migration" >/dev/null
  done
  psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
DO $$
BEGIN
 IF EXISTS (SELECT FROM "ConsentEvent" WHERE kind='referral_program') OR NOT EXISTS (SELECT FROM clients WHERE "inviteCode"='LAVI-0011223344556677') OR
    NOT EXISTS (SELECT FROM referrals WHERE status='granted' AND bonus_used_at IS NULL) OR
    (SELECT count(*) FROM clients)<>2 OR (SELECT count(*) FROM referrals)<>1 OR
    (SELECT count(*) FROM "ConsentEvent")<>1 OR NOT EXISTS
    (SELECT FROM "ConsentEvent" WHERE status='legacy' AND version IS NULL AND hash IS NULL AND at=TIMESTAMP '2026-01-01')
 THEN RAISE EXCEPTION 'Legacy transition failed'; END IF;
END $$;
SQL
  psql -Xq -v ON_ERROR_STOP=1 -f ../scripts/referral-report.sql
  echo 'OK legacy consent and referral retained'
  exit 0
fi
createdb shield_test
export PGDATABASE=shield_test
DATABASE_URL="postgresql://$PGUSER:$PGPASSWORD@$PGHOST:$PGPORT/$PGDATABASE" ./node_modules/.bin/prisma migrate deploy >/dev/null
psql -Xq -v ON_ERROR_STOP=1 -v apply_reviewed=1 -f ../ops/postgres/roles.sql
if [[ ${2:-} == --privacy-restore ]]; then
  python3 -B - <<'PYTHON'
import runpy,subprocess
g=runpy.run_path("../scripts/referral-release.py")["migrations"].__globals__
g["sql"]=lambda q:subprocess.check_output(["psql","-XqAt","-v","ON_ERROR_STOP=1"],input=q.encode()).decode().strip()
g["migrations"](True)
PYTHON
  psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
INSERT INTO "PrivacyConfig"(id,reminders) VALUES (1,false) ON CONFLICT DO NOTHING;
DO $$
BEGIN
 IF (SELECT count(*) FROM "LegalVersion") <> 12
    OR (SELECT reminders FROM "PrivacyConfig" WHERE id=1) IS DISTINCT FROM false
    OR NOT has_table_privilege('sg_runtime','"ConsentEvent"','INSERT')
    OR has_table_privilege('sg_runtime','"ConsentEvent"','DELETE')
 THEN RAISE EXCEPTION 'Preflight failed'; END IF;
END $$;
INSERT INTO clients(name,phone,"inviteCode") VALUES ('Demo','demo','LAVI-AABBCCDDEEFF0011');
INSERT INTO "ReferralAccess"("ownerId","clientId") SELECT id,id FROM clients WHERE phone='demo';
INSERT INTO referrals(referrer_phone,referee_phone,status,first_visit_at) VALUES ('demo','second','granted',NOW());
INSERT INTO "ConsentEvent" ("clientId",kind,status,version,hash,channel,action)
SELECT c.id,'referral_program','given',v.id,v.sha256,'site','fixture' FROM clients c CROSS JOIN "LegalVersion" v WHERE c.phone='demo' AND v.id='referral-consent-1';
UPDATE referrals SET "programEventId"=(SELECT id FROM "ConsentEvent" WHERE kind='referral_program') WHERE referrer_phone='demo';
INSERT INTO "LegalVersion" (id,kind,revision,content,sha256,previous)
VALUES ('test-2','consent','999','fixture',encode(sha256(convert_to('fixture','UTF8')),'hex'),'consent-1');
SQL
  pg_dump -Fc -f "$work/privacy.dump"
  bash ../scripts/restore-check.sh "$work/privacy.dump"
  createdb restored
  pg_restore --no-owner --no-acl --exit-on-error --single-transaction -d restored "$work/privacy.dump"
  psql -Xq -v ON_ERROR_STOP=1 -d restored <<'SQL'
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM "ReferralAccess" a JOIN clients c ON c.id=a."ownerId" JOIN referrals r ON r.referrer_phone=c.phone
   JOIN "ConsentEvent" e ON e.id=r."programEventId" JOIN "LegalVersion" doc ON doc.id=e.version AND e.hash=doc.sha256
   WHERE e."clientId"=c.id AND e.kind='referral_program' AND c."inviteCode"='LAVI-AABBCCDDEEFF0011'  AND r.status='granted' AND r.bonus_used_at IS NULL)
 OR NOT EXISTS (SELECT FROM "LegalVersion" v JOIN "LegalVersion" old ON old.id=v.previous
   WHERE v.id='test-2' AND old.id='consent-1' AND old.sha256=encode(sha256(convert_to(old.content,'UTF8')),'hex'))
   OR (SELECT reminders FROM "PrivacyConfig" WHERE id=1) IS DISTINCT FROM false
 THEN RAISE EXCEPTION 'Restored history mismatch'; END IF;
END $$;
SQL
  echo 'OK rollout pause and restored linked editions'
  exit 0
fi
if [[ ${2:-} == --cleanup-only ]]; then
  python3 -B ../scripts/verify_cleanup.py
  exit 0
fi
runtime_pass=$(openssl rand -hex 32)
psql -Xq -v ON_ERROR_STOP=1 <<SQL
ALTER ROLE sg_runtime LOGIN PASSWORD '$runtime_pass';
INSERT INTO admins(login,password_hash)
VALUES ('synthetic','unused'),('test-admin','unused'),('browser-only','unused'),('shield-owner','unused'),('factor-test','unused');
SQL
unset PGUSER PGPASSWORD
export DATABASE_URL="postgresql://sg_runtime:$runtime_pass@$PGHOST:$PGPORT/$PGDATABASE"
export NODE_ENV=development JWT_SECRET=synthetic
# Only locally generated dummy credentials. This check never contacts a provider.
(
  export NODE_ENV=production DATA_POLICY=RU_STRICT TELEGRAM_ENABLED=false RU_APPROVED=captcha,max,vk,smtp
  export ALLOWED_HOSTS=studio.invalid CORS_ORIGINS=https://studio.invalid TRUST_PROXY=1 SITE_PUBLIC_URL=https://studio.invalid
  export SMARTCAPTCHA_SERVER_KEY=ysc2_synthetic SHIELD_INBOX_KEY=$(openssl rand -hex 32) JWT_SECRET=$(openssl rand -hex 32)
  export CHANNEL_API_KEYS="site:$(openssl rand -hex 16),vk:$(openssl rand -hex 16),max:$(openssl rand -hex 16)"
  export VK_GROUP_TOKEN=synthetic VK_GROUP_ID=42 VK_SECRET_KEY=synthetic MAX_BOT_TOKEN=synthetic MAX_WEBHOOK_SECRET=synthetic
  export SHIELD_SMTP_HOST=smtp.invalid SHIELD_SMTP_APPROVED_HOST=smtp.invalid SHIELD_SMTP_SECURE=true SHIELD_SMTP_ENABLED=true
  export SHIELD_SMTP_FROM=a@example.invalid SHIELD_SMTP_TO=b@example.invalid SHIELD_SMTP_APPROVED_DOMAINS=example.invalid
  export SHIELD_SMTP_USER=synthetic SHIELD_SMTP_PASSWORD=synthetic
  node - <../scripts/check-runtime.cjs
  if TELEGRAM_ENABLED=true node - <../scripts/check-runtime.cjs 2>/dev/null; then exit 1; fi
)
node --import tsx --test test/postgres.integration.ts
node --import tsx --test test/shield-max.integration.ts
