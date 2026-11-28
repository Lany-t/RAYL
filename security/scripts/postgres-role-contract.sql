-- Run with psql -X as postgres on the disposable migrated and provisioned rayl database.
\set ON_ERROR_STOP on

DO $$
DECLARE
  service_role name;
BEGIN
  IF current_database() <> 'rayl' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Run the PostgreSQL role contract as postgres in rayl';
  END IF;

  FOREACH service_role IN ARRAY ARRAY['rayl_runtime'::name, 'rayl_backup'::name] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_roles r WHERE r.rolname = service_role AND r.rolcanlogin
      AND NOT (r.rolinherit OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
    ) OR EXISTS (
      SELECT 1 FROM pg_roles r JOIN pg_auth_members m ON m.member = r.oid WHERE r.rolname = service_role
    ) OR NOT has_database_privilege(service_role, 'rayl', 'CONNECT')
      OR has_database_privilege(service_role, 'rayl', 'CREATE,TEMPORARY')
      OR NOT has_schema_privilege(service_role, 'public', 'USAGE')
      OR has_schema_privilege(service_role, 'public', 'CREATE')
      OR has_schema_privilege(service_role, 'drizzle', 'CREATE') THEN
      RAISE EXCEPTION 'Unexpected elevated or missing connection rights for %', service_role;
    END IF;
  END LOOP;

  IF NOT has_schema_privilege('rayl', 'public', 'CREATE')
    OR has_schema_privilege('rayl_runtime', 'drizzle', 'USAGE')
    OR has_table_privilege('rayl_runtime', 'drizzle.__drizzle_migrations', 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') THEN
    RAISE EXCEPTION 'Runtime and migration rights were not separated';
  END IF;

  IF NOT has_table_privilege('rayl_runtime', 'public.publications', 'SELECT')
    OR NOT has_table_privilege('rayl_runtime', 'public.application_media', 'INSERT')
    OR NOT has_table_privilege('rayl_runtime', 'public.listing_daily_metrics', 'UPDATE')
    OR NOT has_column_privilege('rayl_runtime', 'public.user_roles', 'assigned_at', 'UPDATE')
    OR has_column_privilege('rayl_runtime', 'public.user_roles', 'role', 'UPDATE')
    OR NOT has_function_privilege('rayl_runtime', 'public.rayl_search_text(text)', 'EXECUTE')
    OR NOT has_sequence_privilege('rayl_runtime', 'public.analytics_events_id_seq', 'USAGE') THEN
    RAISE EXCEPTION 'Runtime catalog, media, metrics, roles or search permissions are not as expected';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (has_table_privilege('rayl_runtime', c.oid, 'TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR has_any_column_privilege('rayl_runtime', c.oid, 'REFERENCES'))
  ) OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
    AND c.relname IN ('audit_events', 'listing_status_events', 'review_notes', 'finance_entries', 'backup_status')
    AND (has_table_privilege('rayl_runtime', c.oid, 'UPDATE,DELETE')
      OR has_any_column_privilege('rayl_runtime', c.oid, 'UPDATE'))
  ) OR has_any_column_privilege('rayl_runtime', 'public.backup_status', 'INSERT') THEN
    RAISE EXCEPTION 'Runtime must preserve history, backup receipts and schema objects';
  END IF;

  IF NOT has_schema_privilege('rayl_backup', 'drizzle', 'USAGE') OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle') AND c.relkind IN ('r', 'p', 'v', 'm', 'f')
    AND (NOT has_table_privilege('rayl_backup', c.oid, 'SELECT')
      OR has_table_privilege('rayl_backup', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER,MAINTAIN')
      OR has_any_column_privilege('rayl_backup', c.oid, 'INSERT,UPDATE,REFERENCES'))
  ) OR EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'drizzle') AND c.relkind = 'S'
    AND (NOT has_sequence_privilege('rayl_backup', c.oid, 'SELECT')
      OR has_sequence_privilege('rayl_backup', c.oid, 'USAGE,UPDATE'))
  ) THEN
    RAISE EXCEPTION 'Logical backup access must be complete and read-only';
  END IF;
END
$$;

SELECT 'PostgreSQL migration, runtime and backup role contract passed';
