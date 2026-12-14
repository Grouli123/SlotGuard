-- Dedicated verified local operator only. Defaults to preview without personal output.
\set ON_ERROR_STOP 1
BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='15s';
SELECT count(*)=1 AS present FROM clients WHERE id=:'id'::int \gset
\if :present
\if :{?verified}
\if :verified
SELECT :'operation'='withdraw' AS withdraw, :'operation'='export' AS release \gset
\if :withdraw
WITH changed AS (
 UPDATE clients SET policy_accepted_at=NULL WHERE id=:'id'::int AND policy_accepted_at IS NOT NULL RETURNING id
)
INSERT INTO audit_log (entity_type,entity_id,action,actor)
SELECT 'consent',id,'withdraw','local-operator' FROM changed;
COMMIT;
\elif :release
INSERT INTO audit_log (entity_type,entity_id,action,actor)
VALUES ('consent',:'id'::int,'export_requested','local-operator');
SELECT json_build_object('name',name,'phone',phone,'accepted',policy_accepted_at,
 'visits',(SELECT json_agg(json_build_object('from',start_at,'to',end_at,'service',service_id,'status',status))
 FROM bookings WHERE client_id=c.id)) FROM clients c WHERE id=:'id'::int;
COMMIT;
\else
SELECT 1/0;
\endif
\else
ROLLBACK;
\endif
\else
ROLLBACK;
\endif
\else
SELECT 1/0;
\endif
