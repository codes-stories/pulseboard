-- +goose Up
CREATE TABLE IF NOT EXISTS api_snapshots (
    id text PRIMARY KEY,
    digest text NOT NULL,
    collection_id text REFERENCES api_collections(id) ON DELETE SET NULL,
    item_id text NULL,
    user_id text REFERENCES auth_users(id) ON DELETE SET NULL,
    user_label text NOT NULL DEFAULT '',
    method text NOT NULL,
    url text NOT NULL,
    query_params jsonb NOT NULL DEFAULT '{}'::jsonb,
    headers jsonb NOT NULL DEFAULT '{}'::jsonb,
    request_body text NOT NULL DEFAULT '',
    response_status integer NULL,
    response_time_ms integer NULL,
    response_body_preview text NOT NULL DEFAULT '',
    response_saved boolean NOT NULL DEFAULT false,
    origin_ip text NOT NULL DEFAULT '',
    client_ip text NOT NULL DEFAULT '',
    environment text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS api_snapshots_collection_time_idx ON api_snapshots (collection_id, created_at DESC);
CREATE INDEX IF NOT EXISTS api_snapshots_item_time_idx ON api_snapshots (item_id, created_at DESC);

-- +goose Down
DROP TABLE IF EXISTS api_snapshots;
