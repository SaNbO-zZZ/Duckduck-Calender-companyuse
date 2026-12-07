BEGIN;

-- M3 Internal Agent HMAC Anti-Replay Nonces
-- Additive migration for /api/internal/agent/calendar/* controlled machine APIs (R07).
CREATE TABLE IF NOT EXISTS internal_agent_hmac_nonces (
  nonce_key text PRIMARY KEY,
  caller_service_id text NOT NULL CHECK (char_length(trim(caller_service_id)) > 0),
  nonce text NOT NULL CHECK (char_length(trim(nonce)) > 0),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS internal_agent_hmac_nonces_expires_idx
  ON internal_agent_hmac_nonces (expires_at);

CREATE OR REPLACE FUNCTION consume_internal_agent_hmac_nonce(
  p_caller_service_id text,
  p_nonce text,
  p_ttl_ms integer DEFAULT 600000,
  p_now timestamptz DEFAULT now()
)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
DECLARE
  v_nonce_key text;
  v_expires_at timestamptz;
BEGIN
  IF char_length(trim(COALESCE(p_caller_service_id, ''))) = 0 THEN
    RAISE EXCEPTION 'p_caller_service_id must be non-empty';
  END IF;
  IF char_length(trim(COALESCE(p_nonce, ''))) = 0 THEN
    RAISE EXCEPTION 'p_nonce must be non-empty';
  END IF;
  IF p_ttl_ms <= 0 THEN
    RAISE EXCEPTION 'p_ttl_ms must be positive';
  END IF;

  v_nonce_key := p_caller_service_id || ':' || p_nonce;
  v_expires_at := p_now + (p_ttl_ms * INTERVAL '1 millisecond');

  INSERT INTO internal_agent_hmac_nonces (nonce_key, caller_service_id, nonce, expires_at, created_at)
  VALUES (v_nonce_key, p_caller_service_id, p_nonce, v_expires_at, p_now)
  ON CONFLICT (nonce_key) DO NOTHING;

  IF FOUND THEN
    RETURN true;
  END IF;

  UPDATE internal_agent_hmac_nonces
  SET expires_at = v_expires_at,
      created_at = p_now
  WHERE nonce_key = v_nonce_key
    AND expires_at <= p_now;

  RETURN FOUND;
END $$;

ALTER TABLE internal_agent_hmac_nonces ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON internal_agent_hmac_nonces FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON internal_agent_hmac_nonces TO service_role;
REVOKE ALL ON FUNCTION consume_internal_agent_hmac_nonce(text, text, integer, timestamptz)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION consume_internal_agent_hmac_nonce(text, text, integer, timestamptz)
  TO service_role;

COMMIT;
