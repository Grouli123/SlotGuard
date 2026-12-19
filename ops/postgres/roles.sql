-- Run as database owner on a dedicated DB only. Default rolls back the preview.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL lock_timeout='3s';
DO $$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='sg_runtime') THEN CREATE ROLE sg_runtime NOLOGIN; END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='sg_migrate') THEN CREATE ROLE sg_migrate NOLOGIN; END IF;
 IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='sg_backup') THEN CREATE ROLE sg_backup NOLOGIN; END IF;
 IF EXISTS (SELECT FROM pg_roles WHERE rolname IN ('sg_runtime','sg_migrate','sg_backup')
  AND (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls OR
  EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid))) THEN RAISE EXCEPTION 'Unexpected privileges'; END IF;
END $$;
ALTER ROLE sg_runtime CONNECTION LIMIT 12;
ALTER ROLE sg_runtime SET statement_timeout='15s';
ALTER ROLE sg_runtime SET lock_timeout='4s';
ALTER ROLE sg_runtime SET idle_in_transaction_session_timeout='30s';
ALTER ROLE sg_backup CONNECTION LIMIT 2;
ALTER ROLE sg_migrate CONNECTION LIMIT 2;
GRANT CONNECT ON DATABASE :"DBNAME" TO sg_runtime,sg_backup,sg_migrate;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO sg_runtime,sg_backup;
GRANT USAGE,CREATE ON SCHEMA public TO sg_migrate;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO sg_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO sg_backup;
GRANT SELECT,INSERT,UPDATE,DELETE ON services,masters,time_slots,bookings,referrals,
course_subscriptions,blocked_contacts,admin_backup_codes,notifications_log,schedule_rules,
schedule_closures,"ShieldWindow","ShieldEvent","ShieldReading","ShieldMaxTask","ShieldIncident","ShieldDelivery" TO sg_runtime;
GRANT SELECT,INSERT,UPDATE,DELETE ON "ReferralAccess" TO sg_runtime;
GRANT SELECT ON "LegalVersion" TO sg_runtime;
GRANT SELECT,INSERT ON "ConsentEvent","PrivacyLog" TO sg_runtime;
GRANT SELECT,INSERT,UPDATE ON "StudioReview","PrivacyRequest","VisitNotice","PrivacyConfig" TO sg_runtime;
GRANT SELECT,INSERT,DELETE ON "ReminderStop" TO sg_runtime;
GRANT SELECT,INSERT,UPDATE ON clients TO sg_runtime;
GRANT SELECT,UPDATE ON admins TO sg_runtime;
GRANT SELECT,INSERT ON audit_log TO sg_runtime;
GRANT USAGE,SELECT ON ALL SEQUENCES IN SCHEMA public TO sg_runtime;
DO $$
BEGIN
 IF has_table_privilege('sg_runtime','audit_log','DELETE') OR has_table_privilege('sg_runtime','clients','DELETE')
 OR has_schema_privilege('sg_runtime','public','CREATE') OR has_table_privilege('sg_backup','bookings','UPDATE') THEN
 RAISE EXCEPTION 'Unexpected grants'; END IF;
END $$;
\if :{?apply_reviewed}
\if :apply_reviewed
COMMIT;
\else
ROLLBACK;
\endif
\else
ROLLBACK;
\endif
