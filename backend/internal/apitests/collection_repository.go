package apitests

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
)

var ErrCollectionNotFound = errors.New("collection not found")
var ErrCollectionItemNotFound = errors.New("collection item not found")

const collectionColumns = `id, user_id, name, description, org_id, visibility, created_at, updated_at`

func (r *Repository) CreateCollection(ctx context.Context, c *APICollection) error {
	if err := r.available(); err != nil {
		return err
	}
	_, err := r.db.Exec(ctx, `INSERT INTO api_collections (`+collectionColumns+`) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		c.ID, c.UserID, c.Name, c.Description, c.OrgID, c.Visibility, c.CreatedAt, c.UpdatedAt)
	return err
}

func (r *Repository) ListCollections(ctx context.Context, userID string) ([]APICollection, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	rows, err := r.db.Query(ctx, `SELECT `+collectionColumns+` FROM api_collections WHERE user_id = $1 ORDER BY updated_at DESC`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APICollection, 0)
	for rows.Next() {
		var c APICollection
		if err := rows.Scan(&c.ID, &c.UserID, &c.Name, &c.Description, &c.OrgID, &c.Visibility, &c.CreatedAt, &c.UpdatedAt); err != nil {
			return nil, err
		}
		out = append(out, c)
	}
	return out, rows.Err()
}

func (r *Repository) GetCollection(ctx context.Context, id, userID string) (*APICollection, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	row := r.db.QueryRow(ctx, `SELECT `+collectionColumns+` FROM api_collections WHERE id = $1 AND user_id = $2`, id, userID)
	var c APICollection
	if err := row.Scan(&c.ID, &c.UserID, &c.Name, &c.Description, &c.OrgID, &c.Visibility, &c.CreatedAt, &c.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrCollectionNotFound
		}
		return nil, err
	}
	return &c, nil
}

func (r *Repository) UpdateCollection(ctx context.Context, c *APICollection) error {
	if err := r.available(); err != nil {
		return err
	}
	res, err := r.db.Exec(ctx, `UPDATE api_collections SET name=$3, description=$4, updated_at=now() WHERE id=$1 AND user_id=$2`,
		c.ID, c.UserID, c.Name, c.Description)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrCollectionNotFound
	}
	return nil
}

func (r *Repository) DeleteCollection(ctx context.Context, id, userID string) error {
	if err := r.available(); err != nil {
		return err
	}
	res, err := r.db.Exec(ctx, `DELETE FROM api_collections WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrCollectionNotFound
	}
	return nil
}

const itemColumns = `id, collection_id, user_id, name, method, url, headers, body, save_payload, save_responses, created_at, updated_at`

func (r *Repository) CreateItem(ctx context.Context, item *APICollectionItem) error {
	if err := r.available(); err != nil {
		return err
	}
	_, err := r.db.Exec(ctx, `INSERT INTO api_collection_items (`+itemColumns+`) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
		item.ID, item.CollectionID, item.UserID, item.Name, item.Method, item.URL, item.Headers, item.Body,
		item.SavePayload, item.SaveResponses, item.CreatedAt, item.UpdatedAt)
	if err == nil {
		_, _ = r.db.Exec(ctx, `UPDATE api_collections SET updated_at=now() WHERE id=$1`, item.CollectionID)
	}
	return err
}

func (r *Repository) ListItems(ctx context.Context, collectionID, userID string) ([]APICollectionItem, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	if _, err := r.GetCollection(ctx, collectionID, userID); err != nil {
		return nil, err
	}
	rows, err := r.db.Query(ctx, `SELECT `+itemColumns+` FROM api_collection_items WHERE collection_id = $1 AND user_id = $2 ORDER BY updated_at DESC`,
		collectionID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APICollectionItem, 0)
	for rows.Next() {
		item, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *item)
	}
	return out, rows.Err()
}

func (r *Repository) GetItem(ctx context.Context, id, userID string) (*APICollectionItem, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	row := r.db.QueryRow(ctx, `SELECT `+itemColumns+` FROM api_collection_items WHERE id = $1 AND user_id = $2`, id, userID)
	return scanItem(row)
}

func (r *Repository) UpdateItem(ctx context.Context, item *APICollectionItem) error {
	if err := r.available(); err != nil {
		return err
	}
	res, err := r.db.Exec(ctx, `UPDATE api_collection_items
		SET name=$2, method=$3, url=$4, headers=$5, body=$6, save_payload=$7, save_responses=$8, updated_at=now()
		WHERE id=$1`,
		item.ID, item.Name, item.Method, item.URL, item.Headers, item.Body, item.SavePayload, item.SaveResponses)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrCollectionItemNotFound
	}
	return nil
}

func (r *Repository) DeleteItem(ctx context.Context, id, userID string) error {
	if err := r.available(); err != nil {
		return err
	}
	res, err := r.db.Exec(ctx, `DELETE FROM api_collection_items WHERE id = $1 AND user_id = $2`, id, userID)
	if err != nil {
		return err
	}
	if res.RowsAffected() == 0 {
		return ErrCollectionItemNotFound
	}
	return nil
}

func (r *Repository) CreateRun(ctx context.Context, run *APICollectionRun) error {
	if err := r.available(); err != nil {
		return err
	}
	_, err := r.db.Exec(ctx, `INSERT INTO api_collection_runs
		(id, item_id, collection_id, user_id, method, url, response_status, response_body, response_time_ms, executed_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
		run.ID, run.ItemID, run.CollectionID, run.UserID, run.Method, run.URL, run.ResponseStatus, run.ResponseBody, run.ResponseTimeMS, run.ExecutedAt)
	return err
}

func (r *Repository) ListRuns(ctx context.Context, itemID, userID string, limit int) ([]APICollectionRun, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := r.db.Query(ctx, `SELECT id, item_id, collection_id, user_id, method, url, response_status, response_body, response_time_ms, executed_at
		FROM api_collection_runs WHERE item_id = $1 AND user_id = $2 ORDER BY executed_at DESC LIMIT $3`,
		itemID, userID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APICollectionRun, 0)
	for rows.Next() {
		var run APICollectionRun
		if err := rows.Scan(&run.ID, &run.ItemID, &run.CollectionID, &run.UserID, &run.Method, &run.URL,
			&run.ResponseStatus, &run.ResponseBody, &run.ResponseTimeMS, &run.ExecutedAt); err != nil {
			return nil, err
		}
		out = append(out, run)
	}
	return out, rows.Err()
}

func scanItem(row pgx.Row) (*APICollectionItem, error) {
	var item APICollectionItem
	var headers []byte
	if err := row.Scan(&item.ID, &item.CollectionID, &item.UserID, &item.Name, &item.Method, &item.URL,
		&headers, &item.Body, &item.SavePayload, &item.SaveResponses, &item.CreatedAt, &item.UpdatedAt); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, ErrCollectionItemNotFound
		}
		return nil, err
	}
	item.Headers = headers
	return &item, nil
}

func (r *Repository) GetItemAnyUser(ctx context.Context, id string) (*APICollectionItem, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	row := r.db.QueryRow(ctx, `SELECT `+itemColumns+` FROM api_collection_items WHERE id = $1`, id)
	return scanItem(row)
}

func (r *Repository) ListItemsAnyUser(ctx context.Context, collectionID string) ([]APICollectionItem, error) {
	if err := r.available(); err != nil {
		return nil, err
	}
	rows, err := r.db.Query(ctx, `SELECT `+itemColumns+` FROM api_collection_items WHERE collection_id = $1 ORDER BY updated_at DESC`, collectionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APICollectionItem, 0)
	for rows.Next() {
		item, err := scanItem(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, *item)
	}
	return out, rows.Err()
}
