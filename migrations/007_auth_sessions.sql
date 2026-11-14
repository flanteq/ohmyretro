CREATE TABLE auth_session_transition (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  cutover_at timestamptz NOT NULL,
  adopt_until timestamptz NOT NULL
);
INSERT INTO auth_session_transition(singleton,cutover_at,adopt_until) VALUES(true,statement_timestamp(),statement_timestamp()+interval '30 days');
CREATE TABLE auth_sessions (
  id text PRIMARY KEY CHECK(length(id)<=128),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  CHECK(expires_at>issued_at)
);
CREATE INDEX auth_sessions_expiry ON auth_sessions(expires_at);
CREATE TABLE oauth_login_attempts (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  provider text NOT NULL CHECK(provider IN ('google','github')),
  redirect_path text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz
);
CREATE INDEX oauth_login_attempts_expiry ON oauth_login_attempts(expires_at);
