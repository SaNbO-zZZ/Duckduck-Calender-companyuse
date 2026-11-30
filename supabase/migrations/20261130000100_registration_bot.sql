BEGIN;
ALTER TABLE feishu_users ADD COLUMN default_mentor_open_id text REFERENCES feishu_users(open_id);
ALTER TABLE calendar_submission
  ADD COLUMN supabase_primary boolean NOT NULL DEFAULT false,
  ADD COLUMN status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  ADD COLUMN cancelled_ms bigint, ADD COLUMN cancel_reason text,
  ADD COLUMN base_sync_state text NOT NULL DEFAULT 'pending' CHECK (base_sync_state IN ('pending','synced','failed')),
  ADD COLUMN base_sync_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN base_sync_error text, ADD COLUMN base_synced_at timestamptz,
  ADD COLUMN base_lease_until timestamptz NOT NULL DEFAULT '-infinity';

-- The previous Production version can still finish requests during the rollout.
-- New writers explicitly set supabase_primary=true. Legacy writers own their IM delivery.
CREATE FUNCTION registration_legacy_mirror() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NOT NEW.supabase_primary AND NEW.revision=1 THEN
    NEW.base_sync_state := CASE
      WHEN NEW.record_state <> 'created' OR NEW.record_id IS NULL THEN 'failed'
      WHEN NEW.base_status_synced IS FALSE THEN 'pending' ELSE 'synced' END;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER legacy_mirror BEFORE INSERT OR UPDATE OF record_state,base_status_synced ON calendar_submission
FOR EACH ROW EXECUTE FUNCTION registration_legacy_mirror();

-- Unconfirmed historical attempts must never be promoted into successful registrations.
UPDATE calendar_submission SET base_sync_state = CASE
  WHEN record_state <> 'created' OR record_id IS NULL THEN 'failed'
  WHEN base_status_synced IS FALSE THEN 'pending' ELSE 'synced' END;
UPDATE feishu_users u SET default_mentor_open_id = latest.mentor FROM (
  SELECT DISTINCT ON (s.applicant) s.applicant,s.mentor FROM calendar_submission s
  JOIN feishu_users m ON m.open_id=s.mentor AND m.is_active
  WHERE s.record_state='created' AND s.record_id IS NOT NULL
  ORDER BY s.applicant,s.submitted_ms DESC,s.id DESC
) latest WHERE u.open_id=latest.applicant;

CREATE TABLE calendar_runtime_cache (
  key text PRIMARY KEY, value jsonb NOT NULL, expires_at timestamptz NOT NULL
);
-- Initial HR is the latest verified active recipient. Operators verify before cutover.
INSERT INTO calendar_runtime_cache
SELECT 'hr_open_id',to_jsonb(s.hr),TIMESTAMPTZ '9999-12-31' FROM calendar_submission s
JOIN feishu_users u ON u.open_id=s.hr AND u.is_active
WHERE s.record_state='created' AND s.record_id IS NOT NULL ORDER BY submitted_ms DESC LIMIT 1;

CREATE TABLE feishu_bot_event (
  event_id text PRIMARY KEY, event_type text NOT NULL, actor_open_id text NOT NULL,
  payload jsonb, received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz,
  available_at timestamptz NOT NULL DEFAULT now(), response jsonb
);
CREATE INDEX bot_retry ON feishu_bot_event(available_at) WHERE processed_at IS NULL;
CREATE INDEX registration_month ON calendar_submission(start_ms,end_ms) WHERE status='active' AND record_state='created';
CREATE INDEX registration_sync ON calendar_submission(base_lease_until) WHERE base_sync_state='pending';
CREATE TABLE registration_notice (
  submission_id uuid NOT NULL REFERENCES calendar_submission(id), revision integer NOT NULL,
  recipient text NOT NULL REFERENCES feishu_users(open_id), snapshot jsonb NOT NULL,
  available_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
  PRIMARY KEY(submission_id,revision,recipient)
);
CREATE INDEX notice_retry ON registration_notice(available_at) WHERE sent_at IS NULL;
CREATE FUNCTION registration_changed() RETURNS trigger LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
BEGIN
  IF NEW.record_state <> 'created' OR (NOT NEW.supabase_primary AND NEW.record_id IS NULL) THEN RETURN NEW; END IF;
  IF NEW.status='active' THEN
    UPDATE feishu_users SET default_mentor_open_id=NEW.mentor WHERE open_id=NEW.applicant;
  END IF;
  IF NOT NEW.supabase_primary AND NEW.revision=1 THEN RETURN NEW; END IF;
  INSERT INTO registration_notice(submission_id,revision,recipient,snapshot)
    SELECT DISTINCT NEW.id,NEW.revision,r,to_jsonb(NEW) FROM unnest(ARRAY[NEW.mentor,NEW.hr]) r;
  RETURN NEW;
END $$;
CREATE TRIGGER registration_after_change AFTER INSERT OR UPDATE OF revision,record_state ON calendar_submission
FOR EACH ROW EXECUTE FUNCTION registration_changed();

CREATE FUNCTION claim_registration_sync(p_id uuid) RETURNS SETOF calendar_submission
LANGUAGE sql SET search_path=public,pg_temp AS $$
 UPDATE calendar_submission SET base_sync_attempts=base_sync_attempts+1,base_lease_until=now()+interval '2 minutes'
 WHERE id=p_id AND record_state='created' AND (supabase_primary OR record_id IS NOT NULL) AND base_sync_state='pending' AND base_lease_until<=now() RETURNING *
$$;
ALTER TABLE calendar_runtime_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE feishu_bot_event ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_notice ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON calendar_runtime_cache,feishu_bot_event,registration_notice FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON calendar_runtime_cache,feishu_bot_event,registration_notice TO service_role;
REVOKE ALL ON FUNCTION claim_registration_sync(uuid),registration_changed(),registration_legacy_mirror() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION claim_registration_sync(uuid) TO service_role;
COMMIT;
