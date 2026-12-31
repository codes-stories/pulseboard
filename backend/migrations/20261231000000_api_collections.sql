-- +goose Up
CREATE TABLE IF NOT EXISTS api_collections (
    id text PRIMARY KEY,
    user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    name text NOT NULL,
    description text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_collections_user_id_idx ON api_collections (user_id);

CREATE TABLE IF NOT EXISTS api_collection_items (
    id text PRIMARY KEY,
    collection_id text NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    name text NOT NULL,
    method text NOT NULL DEFAULT 'GET',
    url text NOT NULL,
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    body text NOT NULL DEFAULT '',
    save_payload boolean NOT NULL DEFAULT true,
    save_responses boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_collection_items_collection_idx ON api_collection_items (collection_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS api_collection_runs (
    id text PRIMARY KEY,
    item_id text NOT NULL REFERENCES api_collection_items(id) ON DELETE CASCADE,
    collection_id text NOT NULL REFERENCES api_collections(id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE,
    method text NOT NULL,
    url text NOT NULL,
    response_status integer NULL,
    response_body text NOT NULL DEFAULT '',
    response_time_ms integer NULL,
    executed_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_collection_runs_item_idx ON api_collection_runs (item_id, executed_at DESC);

-- Migrate legacy standalone saved tests into a "Saved Tests" collection per user.
-- +goose StatementBegin
INSERT INTO api_collections (id, user_id, name, description)
SELECT 'legacy-' || u.id, u.id, 'Saved Tests', 'Imported from your saved API tests'
FROM (SELECT DISTINCT user_id AS id FROM api_tests) u
ON CONFLICT (id) DO NOTHING;

INSERT INTO api_collection_items (id, collection_id, user_id, name, method, url, headers, body, created_at, updated_at)
SELECT t.id, 'legacy-' || t.user_id, t.user_id, t.name, t.method, t.url, t.headers, t.body, t.created_at, t.updated_at
FROM api_tests t
ON CONFLICT (id) DO NOTHING;
-- +goose StatementEnd

-- +goose Down
DROP TABLE IF EXISTS api_collection_runs;
DROP TABLE IF EXISTS api_collection_items;
DROP TABLE IF EXISTS api_collections;
