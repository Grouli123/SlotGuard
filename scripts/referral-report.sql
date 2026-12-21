-- Aggregate output only. Safe on both sides of the migration.
BEGIN READ ONLY;
WITH codes AS (
 SELECT id FROM clients WHERE "inviteCode" IS NOT NULL AND "erasedAt" IS NULL
), latest AS (
 SELECT DISTINCT ON ("clientId") "clientId",status,version,hash
 FROM "ConsentEvent" WHERE kind='referral_program' ORDER BY "clientId",id DESC
)
SELECT count(*) AS codes,
 count(*) FILTER (WHERE v.id IS NOT NULL AND l.status='given') AS evidenced,
 count(*) FILTER (WHERE l.status='withdrawn') AS withdrawn,
 count(*) FILTER (WHERE l.status IS DISTINCT FROM 'withdrawn' AND (v.id IS NULL OR l.status IS DISTINCT FROM 'given')) AS awaiting,
 (SELECT count(*) FROM referrals WHERE status='pending') AS pending,
 (SELECT count(*) FROM referrals WHERE status='granted' AND bonus_used_at IS NULL) AS earned_unused,
 (SELECT count(*) FROM referrals WHERE status='granted' AND bonus_used_at IS NOT NULL) AS used
FROM codes c LEFT JOIN latest l ON l."clientId"=c.id
LEFT JOIN "LegalVersion" v ON v.id=l.version AND v.id IN ('referral-consent-1','referral-consent-2') AND v.sha256=l.hash AND v.status='published';
COMMIT;
