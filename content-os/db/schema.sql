-- Content OS schema (SQLite). All timestamps are UTC ISO-8601 text; the UI converts to the
-- creator's time zone. Connections must run: PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;

-- ───────────── 1. Ingestion and trend radar ─────────────
CREATE TABLE sources (
  id            INTEGER PRIMARY KEY,
  name          TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('rss','api','page','manual')),
  url           TEXT UNIQUE,
  poll_minutes  INTEGER CHECK (poll_minutes >= 15),
  trust         INTEGER NOT NULL DEFAULT 3 CHECK (trust BETWEEN 1 AND 5),
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  etag          TEXT,
  last_ok_at    TEXT,
  fail_count    INTEGER NOT NULL DEFAULT 0
) STRICT;

-- Several items covering one story share a cluster: cross-source coverage is a trend signal.
CREATE TABLE trend_clusters (
  id            INTEGER PRIMARY KEY,
  label         TEXT NOT NULL,
  first_seen_at TEXT NOT NULL,
  score         REAL,
  score_parts   TEXT CHECK (score_parts IS NULL OR json_valid(score_parts)),
  state         TEXT NOT NULL DEFAULT 'new' CHECK (state IN ('new','promoted','dismissed','expired'))
) STRICT;

-- Link, title and a short excerpt only. Never store full third-party articles.
CREATE TABLE source_items (
  id            INTEGER PRIMARY KEY,
  source_id     INTEGER NOT NULL REFERENCES sources(id),
  cluster_id    INTEGER REFERENCES trend_clusters(id),
  canonical_url TEXT NOT NULL UNIQUE,
  title         TEXT NOT NULL,
  excerpt       TEXT CHECK (length(excerpt) <= 1000),
  published_at  TEXT,
  fetched_at    TEXT NOT NULL,
  engagement    TEXT CHECK (engagement IS NULL OR json_valid(engagement))
) STRICT;
CREATE INDEX source_items_cluster ON source_items(cluster_id);

-- ───────────── 2. Topic bank and deduplication ─────────────
CREATE TABLE topics (
  id            INTEGER PRIMARY KEY,
  title         TEXT NOT NULL,
  angle         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'future_idea'
                CHECK (status IN ('future_idea','in_production','filmed','published')),
  origin        TEXT NOT NULL CHECK (origin IN ('manual','trend','audience','winner','sheet')),
  cluster_id    INTEGER REFERENCES trend_clusters(id),
  parent_topic_id INTEGER REFERENCES topics(id),
  sheet_row_key TEXT UNIQUE,
  archived_at   TEXT,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
) STRICT;
CREATE INDEX topics_status ON topics(status) WHERE archived_at IS NULL;

-- Vectors from different models are not comparable, so the model is part of the key.
CREATE TABLE topic_embeddings (
  topic_id      INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  model         TEXT NOT NULL,
  dims          INTEGER NOT NULL,
  vector        BLOB NOT NULL,
  PRIMARY KEY (topic_id, model),
  CHECK (length(vector) = dims * 4)
) STRICT;

-- title/angle are snapshotted so that editing the topic makes an earlier check stale.
CREATE TABLE similarity_checks (
  id            INTEGER PRIMARY KEY,
  topic_id      INTEGER NOT NULL REFERENCES topics(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  angle         TEXT NOT NULL,
  nearest_topic_id INTEGER REFERENCES topics(id),
  similarity    REAL,
  verdict       TEXT NOT NULL CHECK (verdict IN ('clear','overlap','duplicate')),
  suggested_angles TEXT CHECK (suggested_angles IS NULL OR json_valid(suggested_angles)),
  override_reason TEXT,
  checked_at    TEXT NOT NULL
) STRICT;

CREATE TRIGGER topics_need_similarity_check
BEFORE UPDATE OF status ON topics
WHEN OLD.status = 'future_idea' AND NEW.status <> 'future_idea'
 AND NOT EXISTS (
   SELECT 1 FROM similarity_checks c
   WHERE c.id = (SELECT max(id) FROM similarity_checks WHERE topic_id = NEW.id)
     AND c.title = NEW.title AND c.angle = NEW.angle
     AND (c.verdict = 'clear' OR length(trim(coalesce(c.override_reason,''))) > 0))
BEGIN SELECT RAISE(ABORT, 'similarity check missing, stale or not cleared'); END;

-- ───────────── 7a. Prompts, workflows, runs ─────────────
CREATE TABLE prompts (
  id            INTEGER PRIMARY KEY,
  key           TEXT NOT NULL UNIQUE,
  active_version_id INTEGER REFERENCES prompt_versions(id)
) STRICT;

CREATE TABLE prompt_versions (
  id            INTEGER PRIMARY KEY,
  prompt_id     INTEGER NOT NULL REFERENCES prompts(id),
  version       INTEGER NOT NULL,
  body          TEXT NOT NULL,
  output_schema TEXT CHECK (output_schema IS NULL OR json_valid(output_schema)),
  model         TEXT NOT NULL,
  params        TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(params)),
  note          TEXT,
  created_at    TEXT NOT NULL,
  UNIQUE (prompt_id, version)
) STRICT;
CREATE TRIGGER prompt_versions_immutable BEFORE UPDATE ON prompt_versions
BEGIN SELECT RAISE(ABORT, 'prompt versions are immutable; add a new version'); END;
CREATE TRIGGER prompts_active_belongs BEFORE UPDATE OF active_version_id ON prompts
WHEN NEW.active_version_id IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM prompt_versions WHERE id = NEW.active_version_id AND prompt_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'version belongs to another prompt'); END;

-- Workflow JSON lives in git; the row records which commit is deployed.
CREATE TABLE workflow_versions (
  id            INTEGER PRIMARY KEY,
  workflow_key  TEXT NOT NULL,
  git_commit    TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  is_active     INTEGER NOT NULL DEFAULT 0 CHECK (is_active IN (0,1)),
  created_at    TEXT NOT NULL,
  UNIQUE (workflow_key, content_sha256)
) STRICT;
CREATE UNIQUE INDEX one_active_workflow ON workflow_versions(workflow_key) WHERE is_active = 1;

CREATE TABLE runs (
  id            INTEGER PRIMARY KEY,
  kind          TEXT NOT NULL CHECK (kind IN ('model','workflow')),
  mode          TEXT NOT NULL CHECK (mode IN ('dry_run','live')),
  prompt_version_id   INTEGER REFERENCES prompt_versions(id),
  workflow_version_id INTEGER REFERENCES workflow_versions(id),
  status        TEXT NOT NULL CHECK (status IN ('running','ok','failed')),
  input         TEXT CHECK (input IS NULL OR json_valid(input)),
  output        TEXT CHECK (output IS NULL OR json_valid(output)),
  tokens_in     INTEGER,
  tokens_out    INTEGER,
  cost_usd      REAL,
  error         TEXT,
  started_at    TEXT NOT NULL,
  finished_at   TEXT
) STRICT;

-- ───────────── 3. Hook, script and visual studio ─────────────
CREATE TABLE scripts (
  id            INTEGER PRIMARY KEY,
  topic_id      INTEGER NOT NULL REFERENCES topics(id),
  title         TEXT NOT NULL,
  target_seconds INTEGER,
  created_at    TEXT NOT NULL
) STRICT;

CREATE TABLE cards (
  id            INTEGER PRIMARY KEY,
  script_id     INTEGER NOT NULL REFERENCES scripts(id) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('hook','section','cta')),
  position      REAL NOT NULL,            -- fractional: reordering touches one row
  selected      INTEGER NOT NULL DEFAULT 1 CHECK (selected IN (0,1)),
  locked        INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0,1)),
  current_revision_id INTEGER REFERENCES card_revisions(id)
) STRICT;
CREATE UNIQUE INDEX one_selected_hook ON cards(script_id) WHERE kind = 'hook' AND selected = 1;

CREATE TABLE card_revisions (
  id            INTEGER PRIMARY KEY,
  card_id       INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  spoken        TEXT NOT NULL,
  on_screen     TEXT,
  visuals       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(visuals)), -- [{type:broll|screen|motion|talking_head, cue, seconds}]
  author        TEXT NOT NULL CHECK (author IN ('human','ai')),
  run_id        INTEGER REFERENCES runs(id),
  created_at    TEXT NOT NULL
) STRICT;
CREATE TRIGGER card_revisions_immutable BEFORE UPDATE ON card_revisions
BEGIN SELECT RAISE(ABORT, 'card revisions are immutable'); END;
CREATE TRIGGER cards_locked_against_ai BEFORE UPDATE OF current_revision_id ON cards
WHEN OLD.locked = 1 AND
     (SELECT author FROM card_revisions WHERE id = NEW.current_revision_id) = 'ai'
BEGIN SELECT RAISE(ABORT, 'card is locked against AI edits'); END;

-- "dependent was written from this revision of source". If source has since moved on, dependent is stale.
CREATE TABLE card_dependencies (
  dependent_card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  source_card_id    INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  source_revision_id INTEGER NOT NULL REFERENCES card_revisions(id),
  PRIMARY KEY (dependent_card_id, source_card_id),
  CHECK (dependent_card_id <> source_card_id)
) STRICT;
CREATE VIEW stale_cards AS
  SELECT d.dependent_card_id AS card_id, d.source_card_id, c.locked
  FROM card_dependencies d
  JOIN cards s ON s.id = d.source_card_id
  JOIN cards c ON c.id = d.dependent_card_id
  WHERE s.current_revision_id IS NOT d.source_revision_id;

CREATE TABLE assets (
  id            INTEGER PRIMARY KEY,
  topic_id      INTEGER REFERENCES topics(id),
  path          TEXT NOT NULL UNIQUE,
  sha256        TEXT NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('final_video','srt','image','broll','audio','other')),
  license       TEXT NOT NULL CHECK (license IN ('own','licensed','cc','press_kit','fair_use_review','unknown')),
  credit        TEXT,
  created_at    TEXT NOT NULL
) STRICT;

-- ───────────── 4. Lexicon guardrail ─────────────
CREATE TABLE lexicon_rules (
  id            INTEGER PRIMARY KEY,
  pattern       TEXT NOT NULL,
  match_mode    TEXT NOT NULL DEFAULT 'word' CHECK (match_mode IN ('word','word_with_prefixes','phrase','regex')),
  action        TEXT NOT NULL CHECK (action IN ('replace','block','warn')),
  replacement   TEXT,
  platform      TEXT,                     -- NULL = every platform
  note          TEXT,
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  CHECK ((action = 'replace') = (replacement IS NOT NULL))
) STRICT;
CREATE TABLE lexicon_state (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL) STRICT;
INSERT INTO lexicon_state VALUES (1, 1);
CREATE TRIGGER lexicon_bump_i AFTER INSERT ON lexicon_rules BEGIN UPDATE lexicon_state SET version = version + 1; END;
CREATE TRIGGER lexicon_bump_u AFTER UPDATE ON lexicon_rules BEGIN UPDATE lexicon_state SET version = version + 1; END;
CREATE TRIGGER lexicon_bump_d AFTER DELETE ON lexicon_rules BEGIN UPDATE lexicon_state SET version = version + 1; END;

-- ───────────── 5. Approval, scheduling, publishing ─────────────
CREATE TABLE channels (
  id            INTEGER PRIMARY KEY,
  platform      TEXT NOT NULL CHECK (platform IN ('instagram','threads','tiktok','x','pinterest','youtube')),
  handle        TEXT NOT NULL,
  provider      TEXT NOT NULL CHECK (provider IN ('manual','postiz','direct')),
  provider_ref  TEXT,                     -- integration id. Never a token.
  enabled       INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  UNIQUE (platform, handle)
) STRICT;

CREATE TABLE posting_slots (
  id            INTEGER PRIMARY KEY,
  channel_id    INTEGER NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  weekday       INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  local_time    TEXT NOT NULL CHECK (local_time GLOB '[0-2][0-9]:[0-5][0-9]'),
  UNIQUE (channel_id, weekday, local_time)
) STRICT;

-- UI tabs: All = no filter, In Review = in_review + approved + failed + needs_check,
-- Scheduled = scheduled + publishing, Published = published. draft shows only in the Studio.
CREATE TABLE posts (
  id            INTEGER PRIMARY KEY,
  topic_id      INTEGER NOT NULL REFERENCES topics(id),
  script_id     INTEGER REFERENCES scripts(id),
  channel_id    INTEGER NOT NULL REFERENCES channels(id),
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
                ('draft','in_review','approved','scheduled','publishing','published','failed','needs_check')),
  current_revision_id INTEGER REFERENCES post_revisions(id),
  schedule_mode TEXT CHECK (schedule_mode IN ('now','next_slot','best_window','fixed')),
  scheduled_at  TEXT,
  published_at  TEXT,
  external_id   TEXT,
  permalink     TEXT,
  created_at    TEXT NOT NULL,
  CHECK (status NOT IN ('scheduled','publishing') OR scheduled_at IS NOT NULL),
  CHECK (status <> 'published' OR published_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX one_post_per_slot ON posts(channel_id, scheduled_at)
  WHERE status IN ('scheduled','publishing');
CREATE UNIQUE INDEX posts_external ON posts(channel_id, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE post_revisions (
  id            INTEGER PRIMARY KEY,
  post_id       INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  title         TEXT,
  body          TEXT NOT NULL,
  settings      TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(settings)),
  media         TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(media)),   -- [asset ids]
  source_revisions TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(source_revisions)), -- card revision ids it was derived from
  author        TEXT NOT NULL CHECK (author IN ('human','ai','lexicon')),
  run_id        INTEGER REFERENCES runs(id),
  created_at    TEXT NOT NULL
) STRICT;
CREATE TRIGGER post_revisions_immutable BEFORE UPDATE ON post_revisions
BEGIN SELECT RAISE(ABORT, 'post revisions are immutable'); END;

CREATE TABLE lexicon_checks (
  id            INTEGER PRIMARY KEY,
  post_revision_id INTEGER NOT NULL REFERENCES post_revisions(id) ON DELETE CASCADE,
  lexicon_version  INTEGER NOT NULL,
  passed        INTEGER NOT NULL CHECK (passed IN (0,1)),
  hits          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(hits)),
  checked_at    TEXT NOT NULL,
  UNIQUE (post_revision_id, lexicon_version)
) STRICT;

CREATE TABLE approvals (
  post_revision_id INTEGER PRIMARY KEY REFERENCES post_revisions(id) ON DELETE CASCADE,
  approved_at   TEXT NOT NULL
) STRICT;

-- The publishing gate. It holds whoever writes the row: UI, n8n or a script.
CREATE TRIGGER posts_gate BEFORE UPDATE OF status ON posts
WHEN NEW.status IN ('approved','scheduled','publishing')
 AND (NOT EXISTS (SELECT 1 FROM approvals WHERE post_revision_id = NEW.current_revision_id)
   OR NOT EXISTS (SELECT 1 FROM lexicon_checks k JOIN lexicon_state s ON s.version = k.lexicon_version
                  WHERE k.post_revision_id = NEW.current_revision_id AND k.passed = 1))
BEGIN SELECT RAISE(ABORT, 'gate: current revision needs approval and a passing check on the current lexicon'); END;
CREATE TRIGGER posts_no_skipping BEFORE UPDATE OF status ON posts
WHEN (NEW.status = 'publishing' AND OLD.status <> 'scheduled')
  OR (NEW.status = 'published' AND OLD.status NOT IN ('publishing','needs_check'))
BEGIN SELECT RAISE(ABORT, 'posts publish only by way of scheduled and publishing'); END;
CREATE TRIGGER posts_own_revision BEFORE UPDATE OF current_revision_id ON posts
WHEN NOT EXISTS (SELECT 1 FROM post_revisions WHERE id = NEW.current_revision_id AND post_id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'revision belongs to another post'); END;
CREATE TRIGGER posts_start_as_draft BEFORE INSERT ON posts WHEN NEW.status <> 'draft'
BEGIN SELECT RAISE(ABORT, 'posts start as draft'); END;
CREATE TRIGGER posts_no_edit_in_flight BEFORE UPDATE OF current_revision_id ON posts
WHEN OLD.status IN ('publishing','published','needs_check') AND NEW.current_revision_id IS NOT OLD.current_revision_id
BEGIN SELECT RAISE(ABORT, 'post is in flight or live'); END;
CREATE TRIGGER posts_edit_revokes AFTER UPDATE OF current_revision_id ON posts
WHEN OLD.status IN ('approved','scheduled') AND NEW.current_revision_id IS NOT OLD.current_revision_id
BEGIN UPDATE posts SET status = 'in_review', scheduled_at = NULL WHERE id = NEW.id; END;

-- 'unknown' = request sent, no answer. It blocks another live attempt until someone reconciles it.
CREATE TABLE publish_attempts (
  id            INTEGER PRIMARY KEY,
  post_id       INTEGER NOT NULL REFERENCES posts(id),
  post_revision_id INTEGER NOT NULL REFERENCES post_revisions(id),
  mode          TEXT NOT NULL CHECK (mode IN ('dry_run','live')),
  state         TEXT NOT NULL CHECK (state IN ('sent','accepted','published','failed','cancelled','unknown')),
  provider_job_id TEXT,
  request       TEXT NOT NULL CHECK (json_valid(request)),
  response      TEXT CHECK (response IS NULL OR json_valid(response)),
  created_at    TEXT NOT NULL
) STRICT;
CREATE UNIQUE INDEX one_live_attempt ON publish_attempts(post_id)
  WHERE mode = 'live' AND state IN ('sent','accepted','published','unknown');

-- ───────────── 6. Analytics and audience ─────────────
-- Append-only snapshots of cumulative values; deltas are computed, never stored.
CREATE TABLE channel_metrics (
  channel_id    INTEGER NOT NULL REFERENCES channels(id),
  day           TEXT NOT NULL,            -- creator-local date
  followers     INTEGER,
  reach         INTEGER,
  origin        TEXT NOT NULL CHECK (origin IN ('windsor','platform_api','manual_csv')),
  captured_at   TEXT NOT NULL,
  PRIMARY KEY (channel_id, day)
) STRICT;

-- NULL means "this platform does not report it", which is not zero.
CREATE TABLE post_metrics (
  post_id       INTEGER NOT NULL REFERENCES posts(id),
  captured_at   TEXT NOT NULL,
  age_hours     REAL NOT NULL,
  reach INTEGER, views INTEGER, likes INTEGER, comments INTEGER,
  saves INTEGER, shares INTEGER, follows INTEGER, avg_watch_seconds REAL,
  origin        TEXT NOT NULL CHECK (origin IN ('windsor','platform_api','manual_csv')),
  PRIMARY KEY (post_id, captured_at)
) STRICT;

CREATE VIEW channel_growth AS
  SELECT channel_id, day, followers,
         followers - lag(followers) OVER w AS net,
         julianday(day) - julianday(lag(day) OVER w) AS days_covered
  FROM channel_metrics WHERE followers IS NOT NULL
  WINDOW w AS (PARTITION BY channel_id ORDER BY day);

CREATE TABLE post_features (              -- what the attribution matrix groups by
  post_id INTEGER PRIMARY KEY REFERENCES posts(id),
  pillar TEXT, hook_type TEXT, format TEXT, duration_seconds REAL
) STRICT;

CREATE TABLE alerts (
  id INTEGER PRIMARY KEY, kind TEXT NOT NULL, channel_id INTEGER REFERENCES channels(id),
  evidence TEXT NOT NULL CHECK (json_valid(evidence)),
  created_at TEXT NOT NULL, dismissed_at TEXT
) STRICT;

-- No usernames: the author is a keyed hash, used only to count distinct askers.
CREATE TABLE audience_questions (
  id            INTEGER PRIMARY KEY,
  channel_id    INTEGER REFERENCES channels(id),
  post_id       INTEGER REFERENCES posts(id),
  kind          TEXT NOT NULL CHECK (kind IN ('comment','dm','manual')),
  external_id   TEXT UNIQUE,
  author_hash   TEXT,
  text          TEXT NOT NULL,
  topic_id      INTEGER REFERENCES topics(id),
  received_at   TEXT NOT NULL
) STRICT;

CREATE TABLE audit_log (
  id INTEGER PRIMARY KEY, at TEXT NOT NULL,
  actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, entity_id INTEGER,
  detail TEXT CHECK (detail IS NULL OR json_valid(detail))
) STRICT;
