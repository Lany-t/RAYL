CREATE TABLE analytics_installation (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  environment text NOT NULL DEFAULT 'test' CHECK (environment IN ('test','production')),
  started_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO analytics_installation DEFAULT VALUES;
ALTER TABLE users ADD COLUMN analytics_test boolean NOT NULL DEFAULT false;
ALTER TABLE listings ADD COLUMN analytics_demo boolean NOT NULL DEFAULT false;
UPDATE listings l SET analytics_demo = true WHERE EXISTS (
  SELECT 1 FROM listing_revisions r WHERE r.listing_id = l.id
  AND ('DEMO' = ANY(r.tags) OR r.model ~* '\mDEMO\M')
);
--> statement-breakpoint
CREATE TABLE marketing_sources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100)
);
CREATE UNIQUE INDEX marketing_source_name ON marketing_sources(lower(name));
CREATE TABLE marketing_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), source_id uuid NOT NULL REFERENCES marketing_sources,
  token text NOT NULL UNIQUE CHECK (token ~ '^m_[a-zA-Z0-9_-]{16}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  placement text NOT NULL CHECK (length(placement) BETWEEN 1 AND 120),
  launched_on date NOT NULL, spend_kopecks bigint NOT NULL DEFAULT 0 CHECK (spend_kopecks BETWEEN 0 AND 1000000000000),
  comment text NOT NULL DEFAULT '' CHECK (length(comment) <= 2000)
);
CREATE TABLE marketing_acquisitions (
  user_id uuid PRIMARY KEY REFERENCES users ON DELETE CASCADE, campaign_id uuid NOT NULL REFERENCES marketing_campaigns
);
CREATE INDEX marketing_acquisition_campaign ON marketing_acquisitions(campaign_id);
--> statement-breakpoint
CREATE VIEW analytics_business_users AS
  SELECT u.id, u.created_at FROM users u WHERE NOT u.analytics_test
    AND NOT EXISTS (SELECT 1 FROM user_roles r WHERE r.user_id = u.id AND r.role::text NOT IN ('buyer','seller'));
CREATE VIEW analytics_business_listings AS
  SELECT l.* FROM listings l JOIN users u ON u.id=l.owner_id WHERE NOT l.analytics_demo AND NOT u.analytics_test;
CREATE TABLE analytics_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('open','catalog','view','favorite','outbound')),
  listing_id uuid REFERENCES listings ON DELETE CASCADE,
  publication_id uuid, campaign_id uuid REFERENCES marketing_campaigns,
  details jsonb NOT NULL DEFAULT '{}', occurred_at timestamptz NOT NULL DEFAULT now(),
  event_key uuid,
  FOREIGN KEY (listing_id, publication_id) REFERENCES publications(listing_id,id) ON DELETE CASCADE,
  CHECK ((kind IN ('view','favorite','outbound')) = (listing_id IS NOT NULL)),
  CHECK (kind = 'open' OR campaign_id IS NULL)
);
CREATE UNIQUE INDEX analytics_event_retry ON analytics_events(user_id,event_key) WHERE event_key IS NOT NULL;
CREATE UNIQUE INDEX analytics_event_window ON analytics_events
  (user_id,kind,coalesce(listing_id::text,''),coalesce(campaign_id::text,''),md5((details - 'empty')::text),
   date_bin('5 minutes',occurred_at,'2000-01-01 00:00:00+00'::timestamptz));
CREATE INDEX analytics_events_time ON analytics_events(occurred_at);
CREATE INDEX analytics_events_user_time ON analytics_events(user_id,occurred_at);
CREATE INDEX analytics_events_listing ON analytics_events(listing_id) WHERE listing_id IS NOT NULL;
CREATE VIEW analytics_business_events AS
  SELECT e.* FROM analytics_events e JOIN analytics_business_users u ON u.id=e.user_id
  WHERE e.occurred_at >= now()-interval '180 days'
    AND (e.listing_id IS NULL OR EXISTS (SELECT 1 FROM analytics_business_listings l WHERE l.id=e.listing_id));
--> statement-breakpoint
CREATE FUNCTION analytics_environment_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.environment IS DISTINCT FROM OLD.environment AND
     (EXISTS(SELECT 1 FROM analytics_events) OR EXISTS(SELECT 1 FROM marketing_campaigns)) THEN
    RAISE EXCEPTION 'Provision a separate database for the new analytics environment';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER analytics_environment_guard BEFORE UPDATE OF environment ON analytics_installation
  FOR EACH ROW EXECUTE FUNCTION analytics_environment_guard();
