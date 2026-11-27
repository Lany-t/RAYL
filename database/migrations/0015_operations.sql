ALTER TABLE checks ADD COLUMN released_at timestamptz;
ALTER TABLE checks ADD CONSTRAINT checks_released_open CHECK (released_at IS NULL OR closed_at IS NULL);
CREATE TABLE review_notes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), revision_id uuid NOT NULL REFERENCES listing_revisions,
 author_id uuid NOT NULL REFERENCES users, previous_expert uuid REFERENCES users, next_expert uuid REFERENCES users,
 kind text NOT NULL CHECK(kind IN ('comment','transfer','second','release')), note text NOT NULL CHECK(length(note) BETWEEN 1 AND 1000),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX review_notes_revision ON review_notes(revision_id,created_at);
CREATE TRIGGER review_notes_append_only BEFORE UPDATE OR DELETE ON review_notes FOR EACH ROW EXECUTE FUNCTION reject_history_change();
CREATE TABLE expert_reference (
 id uuid PRIMARY KEY, brand text NOT NULL, topic text NOT NULL, body text NOT NULL, author_id uuid NOT NULL REFERENCES users,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE seller_contacts (
 user_id uuid PRIMARY KEY REFERENCES users, status text NOT NULL CHECK(status IN ('prospect','onboarding','active','inactive','ended')),
 note text NOT NULL DEFAULT '', manager_id uuid REFERENCES users, version integer NOT NULL DEFAULT 1
);
CREATE TABLE finance_entries (
 id uuid PRIMARY KEY, kind text NOT NULL CHECK(kind IN ('investment','income','expense')), category text NOT NULL,
 amount_kopecks bigint NOT NULL CHECK(amount_kopecks BETWEEN 1 AND 100000000000), day date NOT NULL,
 comment text NOT NULL, author_id uuid NOT NULL REFERENCES users, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX finance_entries_date ON finance_entries(day,id);
CREATE TRIGGER finance_entries_append_only BEFORE UPDATE OR DELETE ON finance_entries FOR EACH ROW EXECUTE FUNCTION reject_history_change();
CREATE TABLE backup_status (singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), succeeded_at timestamptz NOT NULL, restored_at timestamptz);
