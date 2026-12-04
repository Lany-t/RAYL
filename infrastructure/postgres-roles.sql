-- Apply explicitly with psql -X as postgres in a dedicated RAYL database.
-- Run migrations as the existing owner rayl before applying this contract.
\set ON_ERROR_STOP on
\set ECHO none
\set VERBOSITY terse
\set runtime_password ''
\set backup_password ''
\getenv runtime_password RAYL_RUNTIME_DB_PASSWORD
\getenv backup_password RAYL_BACKUP_DB_PASSWORD

BEGIN;
SET LOCAL search_path = pg_catalog;

DO $$
BEGIN
  IF current_database() <> 'rayl' OR current_user <> 'postgres' THEN
    RAISE EXCEPTION 'Run role provisioning as postgres in the dedicated rayl database';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_database d JOIN pg_roles r ON r.oid = d.datdba
    WHERE d.datname = current_database() AND r.rolname = 'rayl'
      AND r.rolcanlogin AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)
  ) OR to_regclass('drizzle.__drizzle_migrations') IS NULL THEN
    RAISE EXCEPTION 'Initialize rayl with its dedicated migration owner and run migrations first';
  END IF;
END
$$;

-- Serialize repeated provisioning in this database.
DO $$ BEGIN PERFORM pg_advisory_xact_lock(hashtextextended('rayl-postgres-roles', 0)); END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_roles r JOIN pg_auth_members m ON m.member = r.oid
    WHERE r.rolname IN ('rayl_runtime', 'rayl_backup')
  ) OR EXISTS (
    SELECT 1 FROM pg_roles r JOIN pg_shdepend d ON d.refclassid = 'pg_authid'::regclass AND d.refobjid = r.oid
    WHERE r.rolname IN ('rayl_runtime', 'rayl_backup') AND d.deptype = 'o'
  ) THEN
    RAISE EXCEPTION 'Dedicated service roles already have memberships or own objects';
  END IF;
END
$$;

-- Keep credential-bearing statements out of this session's PostgreSQL logs.
SET LOCAL log_statement = 'none';
SET LOCAL log_min_error_statement = 'panic';
SET LOCAL log_min_duration_statement = -1;
SET LOCAL log_min_duration_sample = -1;
SET LOCAL log_transaction_sample_rate = 0;
SET LOCAL password_encryption = 'scram-sha-256';

SELECT length(:'runtime_password') > 0 AND length(:'backup_password') > 0
  AND :'runtime_password' <> :'backup_password' AS have_distinct_passwords
\gset
\if :have_distinct_passwords
\else
DO $$ BEGIN RAISE EXCEPTION 'Set distinct runtime and backup passwords in the environment'; END $$;
\endif

SELECT format('CREATE ROLE %I', candidate.name)
FROM (VALUES ('rayl_runtime'), ('rayl_backup')) AS candidate(name)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = candidate.name)
\gexec

ALTER ROLE rayl_runtime LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'runtime_password';
ALTER ROLE rayl_backup LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD :'backup_password';
\unset runtime_password
\unset backup_password

ALTER ROLE rayl_runtime IN DATABASE rayl SET search_path = pg_catalog, public;
ALTER ROLE rayl_backup IN DATABASE rayl SET search_path = pg_catalog, public;

REVOKE ALL ON DATABASE rayl FROM PUBLIC, rayl_runtime, rayl_backup;
GRANT CONNECT ON DATABASE rayl TO rayl_runtime, rayl_backup;

REVOKE ALL ON SCHEMA public, drizzle FROM PUBLIC, rayl_runtime, rayl_backup;
GRANT USAGE ON SCHEMA public TO rayl_runtime, rayl_backup;
GRANT USAGE ON SCHEMA drizzle TO rayl_backup;

REVOKE ALL ON ALL TABLES IN SCHEMA public, drizzle FROM PUBLIC, rayl_runtime, rayl_backup;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public, drizzle FROM PUBLIC, rayl_runtime, rayl_backup;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public, drizzle FROM PUBLIC, rayl_runtime, rayl_backup;

GRANT SELECT ON
  public.users, public.user_roles, public.buyer_preferences, public.buyer_notifications,
  public.buyer_notification_deliveries, public.sessions, public.telegram_exchanges,
  public.listings, public.listing_daily_metrics, public.listing_revisions, public.media_assets,
  public.application_media, public.revision_media, public.checks, public.check_media,
  public.listing_status_events, public.publications, public.favorites, public.wishlists,
  public.wishlist_items, public.wishlist_votes, public.wanted_requests, public.wanted_offers,
  public.reports, public.audit_events, public.analytics_installation, public.analytics_events,
  public.analytics_business_users, public.analytics_business_listings, public.analytics_business_events,
  public.marketing_sources, public.marketing_campaigns, public.marketing_acquisitions,
  public.review_notes, public.expert_reference, public.seller_contacts, public.finance_entries,
  public.backup_status
TO rayl_runtime;

GRANT INSERT ON
  public.users, public.user_roles, public.buyer_preferences, public.buyer_notifications,
  public.buyer_notification_deliveries, public.sessions, public.telegram_exchanges,
  public.listings, public.listing_daily_metrics, public.listing_revisions, public.media_assets,
  public.application_media, public.revision_media, public.checks, public.check_media,
  public.listing_status_events, public.publications, public.favorites, public.wishlists,
  public.wishlist_items, public.wishlist_votes, public.wanted_requests, public.wanted_offers,
  public.reports, public.audit_events, public.analytics_events, public.marketing_sources,
  public.marketing_campaigns, public.marketing_acquisitions, public.review_notes,
  public.expert_reference, public.seller_contacts, public.finance_entries
TO rayl_runtime;

GRANT UPDATE ON
  public.users, public.buyer_preferences, public.buyer_notifications, public.sessions,
  public.listings, public.listing_daily_metrics, public.listing_revisions, public.checks,
  public.publications, public.wishlists, public.wishlist_votes, public.wanted_requests,
  public.reports, public.marketing_campaigns, public.seller_contacts
TO rayl_runtime;

-- PostgreSQL requires UPDATE on a column for SELECT ... FOR SHARE on user_roles.
GRANT UPDATE (assigned_at) ON public.user_roles TO rayl_runtime;

GRANT DELETE ON
  public.user_roles, public.buyer_notification_deliveries, public.sessions,
  public.telegram_exchanges, public.media_assets, public.revision_media, public.favorites,
  public.wishlists, public.wishlist_items, public.wishlist_votes, public.analytics_events
TO rayl_runtime;

GRANT USAGE ON SEQUENCE public.analytics_events_id_seq TO rayl_runtime;
GRANT EXECUTE ON FUNCTION public.rayl_search_text(text),
  public.rayl_user_search(uuid, bigint, text, text, text, text, text, text),
  public.rayl_trigrams(text) TO rayl_runtime;

GRANT SELECT ON ALL TABLES IN SCHEMA public, drizzle TO rayl_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public, drizzle TO rayl_backup;

-- Future migrations retain dump access. New runtime access needs an explicit grant.
ALTER DEFAULT PRIVILEGES FOR ROLE rayl IN SCHEMA public, drizzle GRANT SELECT ON TABLES TO rayl_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE rayl IN SCHEMA public, drizzle GRANT SELECT ON SEQUENCES TO rayl_backup;

COMMIT;
