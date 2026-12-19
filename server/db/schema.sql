-- Counterfoil schema. Postgres only: the embedded engine used for local development is Postgres too,
-- so there is one dialect to maintain. Money is BIGINT minor units; times are BIGINT epoch milliseconds.

CREATE TABLE IF NOT EXISTS users (
  id                  TEXT PRIMARY KEY,
  email               TEXT NOT NULL UNIQUE,
  pass_hash           TEXT NOT NULL,
  display_name        TEXT NOT NULL,
  dob                 TEXT NOT NULL,
  country             TEXT NOT NULL,
  role                TEXT NOT NULL DEFAULT 'player',      -- player | admin
  kyc_status          TEXT NOT NULL DEFAULT 'unverified',  -- unverified | verified | rejected
  status              TEXT NOT NULL DEFAULT 'active',      -- active | closed
  timeout_until       BIGINT,
  excluded_until      BIGINT,
  return_requested_at BIGINT,
  limit_prompt_done   INTEGER NOT NULL DEFAULT 0,
  reminder_minutes    INTEGER,                             -- the reminder interval the player chose; NULL until they choose, and the profile's default applies
  marketing           TEXT NOT NULL DEFAULT '{}',
  flags               TEXT NOT NULL DEFAULT '[]',
  balance             BIGINT NOT NULL DEFAULT 0 CHECK (balance >= 0),
  last_cycle_at       BIGINT NOT NULL DEFAULT 0,
  created_at          BIGINT NOT NULL
);
-- A database made before 19 Dec 2026 kept the interval in reality_minutes, filled in for every player
-- with the default of the day (60), so a choice could not be told from a default. Nobody's old interval
-- is carried over: each player is on the profile's default, the shortest on offer, until they choose.
ALTER TABLE users ADD COLUMN IF NOT EXISTS reminder_minutes INTEGER;
ALTER TABLE users DROP COLUMN IF EXISTS reality_minutes;

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,           -- SHA-256 of the cookie token; the token itself is never stored
  user_id     TEXT NOT NULL REFERENCES users(id),
  created_at  BIGINT NOT NULL,
  expires_at  BIGINT NOT NULL,
  last_seen   BIGINT NOT NULL,
  staked      BIGINT NOT NULL DEFAULT 0,  -- running totals behind the on-screen session net position
  returned    BIGINT NOT NULL DEFAULT 0,
  reality_at  BIGINT NOT NULL,            -- when the last reality check was acknowledged
  ip          TEXT,
  agent       TEXT
);
CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);

-- Every movement on a player's balance. `contra` names the house account on the other side,
-- so summing by contra gives the house position for each product.
CREATE TABLE IF NOT EXISTS ledger (
  id            TEXT PRIMARY KEY,
  at            BIGINT NOT NULL,
  user_id       TEXT NOT NULL REFERENCES users(id),
  type          TEXT NOT NULL,   -- deposit | withdrawal | stake | return | refund | adjustment
  amount        BIGINT NOT NULL, -- signed: effect on the player's balance
  balance_after BIGINT NOT NULL,
  contra        TEXT NOT NULL,   -- house:cashier | house:casino | house:crash | house:sports | house:adjustments
  ref           TEXT,
  memo          TEXT
);
CREATE INDEX IF NOT EXISTS ledger_user_at ON ledger(user_id, at);
CREATE INDEX IF NOT EXISTS ledger_at ON ledger(at);

CREATE TABLE IF NOT EXISTS seeds (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  server_seed TEXT NOT NULL,
  server_hash TEXT NOT NULL,
  client_seed TEXT NOT NULL,
  nonce       INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1,
  created_at  BIGINT NOT NULL,
  revealed_at BIGINT
);
CREATE INDEX IF NOT EXISTS seeds_user ON seeds(user_id, active);

CREATE TABLE IF NOT EXISTS bets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  session_id  TEXT,
  game        TEXT NOT NULL,
  base_stake  BIGINT NOT NULL,
  stake       BIGINT NOT NULL,           -- total staked, including a blackjack double
  payout      BIGINT NOT NULL DEFAULT 0,
  mult_e4     BIGINT NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,             -- open | settled
  params      TEXT NOT NULL,
  state       TEXT,                      -- round games only; includes the hidden part until settled
  result      TEXT,
  seed_id     TEXT NOT NULL,
  nonce       INTEGER NOT NULL,
  created_at  BIGINT NOT NULL,
  settled_at  BIGINT
);
CREATE INDEX IF NOT EXISTS bets_user_at ON bets(user_id, created_at);
CREATE INDEX IF NOT EXISTS bets_open ON bets(user_id, status);

CREATE TABLE IF NOT EXISTS crash_rounds (
  id          BIGINT PRIMARY KEY,
  hash        TEXT NOT NULL,   -- published before the round: SHA-256 of the round seed
  seed        TEXT,            -- revealed when the round ends
  crash_e2    INTEGER,
  status      TEXT NOT NULL,   -- betting | running | ended
  betting_at  BIGINT NOT NULL,
  started_at  BIGINT,
  ended_at    BIGINT
);

CREATE TABLE IF NOT EXISTS crash_bets (
  id          TEXT PRIMARY KEY,
  round_id    BIGINT NOT NULL,
  user_id     TEXT NOT NULL REFERENCES users(id),
  session_id  TEXT,
  stake       BIGINT NOT NULL,
  auto_e2     INTEGER,
  cashed_e2   INTEGER,
  payout      BIGINT NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,   -- open | won | lost | void
  created_at  BIGINT NOT NULL,
  UNIQUE (round_id, user_id)
);
CREATE INDEX IF NOT EXISTS crash_bets_user ON crash_bets(user_id, created_at);
CREATE INDEX IF NOT EXISTS crash_bets_open ON crash_bets(status);

CREATE TABLE IF NOT EXISTS sb_bets (
  id          TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users(id),
  session_id  TEXT,
  kind        TEXT NOT NULL,   -- single | acca
  stake       BIGINT NOT NULL,
  price_e3    BIGINT NOT NULL,
  potential   BIGINT NOT NULL,
  payout      BIGINT NOT NULL DEFAULT 0,
  status      TEXT NOT NULL,   -- open | won | lost | void
  legs        TEXT NOT NULL,   -- JSON: each leg with the price and line it was struck at
  created_at  BIGINT NOT NULL,
  settled_at  BIGINT
);
CREATE INDEX IF NOT EXISTS sb_bets_user ON sb_bets(user_id, created_at);

CREATE TABLE IF NOT EXISTS sb_legs (
  bet_id    TEXT NOT NULL REFERENCES sb_bets(id),
  event_id  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS sb_legs_event ON sb_legs(event_id);

CREATE TABLE IF NOT EXISTS limits (
  user_id        TEXT NOT NULL REFERENCES users(id),
  kind           TEXT NOT NULL,   -- deposit | loss
  period         TEXT NOT NULL,   -- day | week | month
  amount         BIGINT,
  pending_amount BIGINT,          -- -1 means "remove the limit"
  pending_at     BIGINT,
  updated_at     BIGINT NOT NULL,
  PRIMARY KEY (user_id, kind, period)
);

CREATE TABLE IF NOT EXISTS payments (
  id           TEXT PRIMARY KEY,
  user_id      TEXT NOT NULL REFERENCES users(id),
  kind         TEXT NOT NULL,     -- deposit | withdrawal
  amount       BIGINT NOT NULL,
  status       TEXT NOT NULL,
  provider     TEXT NOT NULL,
  provider_ref TEXT,
  created_at   BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS payments_user ON payments(user_id, created_at);

CREATE TABLE IF NOT EXISTS identity_checks (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id),
  provider   TEXT NOT NULL,
  outcome    TEXT NOT NULL,
  detail     TEXT,
  created_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit (
  id      TEXT PRIMARY KEY,
  at      BIGINT NOT NULL,
  actor   TEXT NOT NULL,
  action  TEXT NOT NULL,
  target  TEXT,
  detail  TEXT,
  ip      TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);

CREATE TABLE IF NOT EXISTS kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
