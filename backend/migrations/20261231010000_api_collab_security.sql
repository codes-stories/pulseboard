-- +goose Up
CREATE TABLE IF NOT EXISTS api_collection_members (
    collection_id text NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    role text NOT NULL DEFAULT 'viewer' CHECK (role IN ('owner', 'admin', 'editor', 'viewer')),
    granted_by text REFERENCES auth_users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (collection_id, user_id)
);

CREATE INDEX IF NOT EXISTS api_collection_members_user_idx ON api_collection_members (user_id);

CREATE TABLE IF NOT EXISTS api_audit_events (
    id text PRIMARY KEY,
    collection_id text REFERENCES api_collections(id) ON DELETE SET NULL,
    item_id text NULL,
    actor_user_id text NULL,
    actor_label text NOT NULL DEFAULT '',
    action text NOT NULL,
    method text NOT NULL DEFAULT '',
    target_url text NOT NULL DEFAULT '',
    target_domain text NOT NULL DEFAULT '',
    source_ip text NOT NULL DEFAULT '',
    status_code integer NULL,
    duration_ms integer NULL,
    metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_audit_events_collection_time_idx ON api_audit_events (collection_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_audit_events_actor_idx ON api_audit_events (actor_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS api_shares (
    token text PRIMARY KEY,
    collection_id text REFERENCES api_collections(id) ON DELETE SET NULL,
    item_id text NULL,
    created_by text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    include_credentials boolean NOT NULL DEFAULT false,
    include_response boolean NOT NULL DEFAULT true,
    expires_at timestamptz NULL,
    revoked_at timestamptz NULL,
    view_count integer NOT NULL DEFAULT 0,
    max_views integer NULL,
    snapshot jsonb NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_shares_creator_idx ON api_shares (created_by, created_at DESC);

-- +goose Down
DROP TABLE IF EXISTS api_shares;
DROP TABLE IF EXISTS api_audit_events;
DROP TABLE IF EXISTS api_collection_members;
