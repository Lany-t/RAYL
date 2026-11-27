CREATE FUNCTION reject_history_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER listing_status_events_append_only
BEFORE UPDATE OR DELETE ON listing_status_events
FOR EACH ROW EXECUTE FUNCTION reject_history_change();
--> statement-breakpoint
CREATE TRIGGER listing_status_events_no_truncate
BEFORE TRUNCATE ON listing_status_events
FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_append_only
BEFORE UPDATE OR DELETE ON audit_events
FOR EACH ROW EXECUTE FUNCTION reject_history_change();
--> statement-breakpoint
CREATE TRIGGER audit_events_no_truncate
BEFORE TRUNCATE ON audit_events
FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
--> statement-breakpoint
CREATE FUNCTION reject_closed_check_change() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'Closed check is immutable' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER checks_closed_immutable
BEFORE UPDATE OR DELETE ON checks
FOR EACH ROW EXECUTE FUNCTION reject_closed_check_change();
--> statement-breakpoint
CREATE FUNCTION reject_closed_check_media_change() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  parent_id uuid;
  parent_closed_at timestamptz;
BEGIN
  FOR parent_id IN
    SELECT DISTINCT id FROM unnest(ARRAY[
      CASE WHEN TG_OP <> 'INSERT' THEN OLD.check_id END,
      CASE WHEN TG_OP <> 'DELETE' THEN NEW.check_id END
    ]) AS id WHERE id IS NOT NULL ORDER BY id
  LOOP
    SELECT closed_at INTO parent_closed_at FROM checks WHERE id = parent_id FOR SHARE;
    IF parent_closed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Closed check media is immutable' USING ERRCODE = '23514';
    END IF;
  END LOOP;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER check_media_closed_immutable
BEFORE INSERT OR UPDATE OR DELETE ON check_media
FOR EACH ROW EXECUTE FUNCTION reject_closed_check_media_change();
--> statement-breakpoint
CREATE TRIGGER check_media_no_truncate
BEFORE TRUNCATE ON check_media
FOR EACH STATEMENT EXECUTE FUNCTION reject_history_change();
