-- +goose Up
CREATE TABLE IF NOT EXISTS api_organizations (
    id text PRIMARY KEY,
    name text NOT NULL,
    slug text NOT NULL UNIQUE,
    created_by text REFERENCES auth_users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS api_organization_members (
    org_id text NOT NULL REFERENCES api_organizations(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'member' CHECK (role IN ('owner', 'admin', 'member', 'viewer')),
    team_name text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (org_id, user_id)
);

CREATE INDEX IF NOT EXISTS api_org_members_user_idx ON api_organization_members (user_id);

ALTER TABLE api_collections
    ADD COLUMN IF NOT EXISTS org_id text REFERENCES api_organizations(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'org_public', 'public'));

CREATE INDEX IF NOT EXISTS api_collections_org_idx ON api_collections (org_id);

-- Live payload overrides for demo rooms: edits during a demo do NOT overwrite
-- canonical item bodies until explicitly committed.
CREATE TABLE IF NOT EXISTS api_live_overrides (
    collection_id text NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
    item_id text NOT NULL,
    body text NOT NULL DEFAULT '',
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    method text NOT NULL DEFAULT '',
    url text NOT NULL DEFAULT '',
    updated_by text NOT NULL DEFAULT '',
    updated_by_name text NOT NULL DEFAULT '',
    version bigint NOT NULL DEFAULT 1,
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (collection_id, item_id)
);

-- Transactional outbox + Kafka delivery log
CREATE TABLE IF NOT EXISTS api_kafka_events (
    id text PRIMARY KEY,
    collection_id text NULL,
    org_id text NULL,
    topic text NOT NULL,
    event_type text NOT NULL,
    key text NOT NULL DEFAULT '',
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    source text NOT NULL DEFAULT 'system',
    created_by text NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'publishing', 'published', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    last_error text NOT NULL DEFAULT '',
    partition integer NULL,
    kafka_offset bigint NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    published_at timestamptz NULL
);

CREATE INDEX IF NOT EXISTS api_kafka_events_pending_idx ON api_kafka_events (status, created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS api_kafka_events_collection_idx ON api_kafka_events (collection_id, created_at DESC);

-- +goose Down
DROP TABLE IF EXISTS api_kafka_events;
DROP TABLE IF EXISTS api_live_overrides;
DROP INDEX IF EXISTS api_collections_org_idx;
ALTER TABLE api_collections DROP COLUMN IF EXISTS visibility, DROP COLUMN IF EXISTS org_id;
DROP TABLE IF EXISTS api_organization_members;
DROP TABLE IF EXISTS api_organizations;
