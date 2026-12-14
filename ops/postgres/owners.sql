-- Optional second step after rehearsal; no cluster-wide REASSIGN OWNED.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL lock_timeout='2s';
SELECT format('ALTER TABLE public.%I OWNER TO sg_migrate',tablename)
FROM pg_tables WHERE schemaname='public' AND tablename IN
('services','masters','time_slots','bookings','referrals','course_subscriptions','blocked_contacts',
'admin_backup_codes','notifications_log','schedule_rules','schedule_closures','clients','admins',
'audit_log','ShieldWindow','ShieldEvent','ShieldReading','ShieldMaxTask','ShieldIncident','ShieldDelivery','_prisma_migrations')
\gexec
SELECT format('ALTER TYPE public.%I OWNER TO sg_migrate',typname)
FROM pg_type WHERE typnamespace='public'::regnamespace AND typtype='e'
AND typname IN ('BookingStatus','SlotStatus','Channel','ServiceCategory','ServiceKind','CourseStatus','ReferralStatus')
\gexec
\if :{?apply_reviewed}
\if :apply_reviewed
COMMIT;
\else
ROLLBACK;
\endif
\else
ROLLBACK;
\endif
