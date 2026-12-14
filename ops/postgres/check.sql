SELECT current_user='sg_runtime' AS runtime,
 NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolbypassrls AS limited,
 NOT has_schema_privilege(current_user,'public','CREATE') AS no_ddl,
 NOT has_table_privilege(current_user,'audit_log','DELETE') AS audit_protected
 FROM pg_roles WHERE rolname=current_user;
SELECT pg_database_size(current_database()) AS bytes,
 count(*) AS sessions,count(*) FILTER (WHERE wait_event_type='Lock') AS waiting
 FROM pg_stat_activity WHERE datname=current_database();
