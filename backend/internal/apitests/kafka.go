package apitests

import (
	"context"
	"encoding/json"
	"os"
	"strings"
	"sync"
	"time"

	kafkago "github.com/segmentio/kafka-go"
)

const defaultKafkaTopic = "pulseboard-api-events"

type APIKafkaEvent struct {
	ID           string          `json:"id"`
	CollectionID *string         `json:"collection_id,omitempty"`
	OrgID        *string         `json:"org_id,omitempty"`
	Topic        string          `json:"topic"`
	EventType    string          `json:"event_type"`
	Key          string          `json:"key"`
	Payload      json.RawMessage `json:"payload"`
	Source       string          `json:"source"`
	Status       string          `json:"status"`
	Attempts     int             `json:"attempts"`
	LastError    string          `json:"last_error"`
	CreatedAt    time.Time       `json:"created_at"`
	PublishedAt  *time.Time      `json:"published_at,omitempty"`
}

var (
	kafkaWriterMu sync.Mutex
	kafkaWriters  = map[string]*kafkago.Writer{}
)

func brokersFromEnv() []string {
	raw := os.Getenv("KAFKA_BROKERS")
	if raw == "" {
		raw = os.Getenv("KAFKA_BROKER")
	}
	if raw == "" {
		return nil
	}
	var out []string
	for _, b := range strings.Split(raw, ",") {
		if t := strings.TrimSpace(b); t != "" {
			out = append(out, t)
		}
	}
	return out
}

func writerFor(brokers []string, topic string) *kafkago.Writer {
	key := strings.Join(brokers, ",") + "|" + topic
	kafkaWriterMu.Lock()
	defer kafkaWriterMu.Unlock()
	if w, ok := kafkaWriters[key]; ok {
		return w
	}
	w := &kafkago.Writer{
		Addr:         kafkago.TCP(brokers...),
		Topic:        topic,
		Balancer:     &kafkago.Hash{},
		RequiredAcks: kafkago.RequireOne,
		Async:        false,
		WriteTimeout: 5 * time.Second,
	}
	kafkaWriters[key] = w
	return w
}

// EnqueueEvent stores an event in the transactional outbox table and attempts
// immediate publishing to Kafka. Events stay pending and get retried by the
// background relay if Kafka is offline, so testing never blocks on Kafka.
func (s *Service) EnqueueEvent(ctx context.Context, collectionID, orgID, topic, eventType, key string, payload any, source string) *APIKafkaEvent {
	raw, _ := json.Marshal(payload)
	if topic == "" {
		topic = defaultKafkaTopic
	}
	if source == "" {
		source = "system"
	}
	ev := &APIKafkaEvent{
		ID: newID(), CollectionID: nullIfEmpty(collectionID), OrgID: nullIfEmpty(orgID),
		Topic: topic, EventType: eventType, Key: key, Payload: raw, Source: source, Status: "pending",
		CreatedAt: time.Now().UTC(),
	}
	if s.repository.db == nil {
		return ev
	}
	_, _ = s.repository.db.Exec(ctx, `
		INSERT INTO api_kafka_events (id, collection_id, org_id, topic, event_type, key, payload, source, status, created_at)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pending',$9)`,
		ev.ID, ev.CollectionID, ev.OrgID, ev.Topic, ev.EventType, ev.Key, ev.Payload, ev.Source, ev.CreatedAt)
	// Best-effort synchronous attempt (short timeout) so small tests get instant Kafka delivery.
	pubCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := s.deliverToKafka(pubCtx, ev); err == nil {
		ev.Status = "published"
	}
	return ev
}

func (s *Service) deliverToKafka(ctx context.Context, ev *APIKafkaEvent) error {
	brokers := brokersFromEnv()
	if len(brokers) == 0 {
		return errKafkaNotConfigured
	}
	msg := kafkago.Message{
		Key:   []byte(ev.Key),
		Value: ev.Payload,
		Headers: []kafkago.Header{
			{Key: "x-event-type", Value: []byte(ev.EventType)},
			{Key: "x-source", Value: []byte(ev.Source)},
			{Key: "x-event-id", Value: []byte(ev.ID)},
		},
	}
	if err := writerFor(brokers, ev.Topic).WriteMessages(ctx, msg); err != nil {
		return err
	}
	now := time.Now().UTC()
	_, dbErr := s.repository.db.Exec(context.Background(), `
		UPDATE api_kafka_events SET status='published', published_at=$2, last_error='', attempts=attempts+1 WHERE id=$1`,
		ev.ID, now)
	return dbErr
}

func (s *Service) recordKafkaFailure(evID string, err error) {
	if s.repository.db == nil {
		return
	}
	msg := ""
	if err != nil {
		msg = err.Error()
		if len(msg) > 500 {
			msg = msg[:500]
		}
	}
	_, _ = s.repository.db.Exec(context.Background(), `
		UPDATE api_kafka_events SET last_error=$2, attempts=attempts+1 WHERE id=$1`, evID, msg)
}

var errKafkaNotConfigured = &kafkaConfigError{}

type kafkaConfigError struct{}

func (*kafkaConfigError) Error() string {
	return "KAFKA_BROKERS is not configured — events queued in outbox until Kafka is set"
}

// PublishEventManual publishes an explicit Kafka message requested by a tester (e.g. to trigger their backend consumer).
func (s *Service) PublishEventManual(ctx context.Context, userID, collectionID, topic, key string, payload json.RawMessage) (*APIKafkaEvent, error) {
	if topic == "" {
		return nil, ErrInvalidInput
	}
	if !json.Valid(payload) {
		return nil, ErrInvalidInput
	}
	var colPtr *string
	if collectionID != "" {
		colPtr = &collectionID
	}
	ev := s.EnqueueEvent(ctx, collectionID, "", topic, "custom.publish", key, json.RawMessage(payload), "manual")
	if ev.Status != "published" {
		// Re-try once more and record reason clearly.
		err := s.deliverToKafka(ctx, ev)
		if err != nil {
			s.recordKafkaFailure(ev.ID, err)
			return ev, err
		}
		_ = colPtr
	}
	s.LogAudit(ctx, collectionID, "", userID, "kafka.publish", "POST", topic, "", nil, nil, map[string]any{"topic": topic, "event_id": ev.ID})
	return ev, nil
}

func (s *Service) ListKafkaEvents(ctx context.Context, userID, collectionID string, limit int) ([]APIKafkaEvent, error) {
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	query := `SELECT id, collection_id, org_id, topic, event_type, key, payload, source, status, attempts, last_error, created_at, published_at FROM api_kafka_events`
	var args []any
	if collectionID != "" {
		query += ` WHERE collection_id=$1 ORDER BY created_at DESC LIMIT $2`
		args = []any{collectionID, limit}
	} else {
		query += ` ORDER BY created_at DESC LIMIT $1`
		args = []any{limit}
	}
	rows, err := s.repository.db.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]APIKafkaEvent, 0)
	for rows.Next() {
		var ev APIKafkaEvent
		if err := rows.Scan(&ev.ID, &ev.CollectionID, &ev.OrgID, &ev.Topic, &ev.EventType, &ev.Key, &ev.Payload, &ev.Source, &ev.Status, &ev.Attempts, &ev.LastError, &ev.CreatedAt, &ev.PublishedAt); err != nil {
			return nil, err
		}
		out = append(out, ev)
	}
	return out, rows.Err()
}

// StartKafkaRelay runs a background worker draining pending outbox events to Kafka.
func (s *Service) StartKafkaRelay(ctx context.Context) {
	go func() {
		ticker := time.NewTicker(10 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				if len(brokersFromEnv()) == 0 || s.repository.db == nil {
					continue
				}
				rows, err := s.repository.db.Query(ctx, `SELECT id, collection_id, org_id, topic, event_type, key, payload, source, status, attempts, last_error, created_at, published_at FROM api_kafka_events WHERE status='pending' AND attempts < 20 ORDER BY created_at ASC LIMIT 25`)
				if err != nil {
					continue
				}
				var batch []APIKafkaEvent
				for rows.Next() {
					var ev APIKafkaEvent
					if scanErr := rows.Scan(&ev.ID, &ev.CollectionID, &ev.OrgID, &ev.Topic, &ev.EventType, &ev.Key, &ev.Payload, &ev.Source, &ev.Status, &ev.Attempts, &ev.LastError, &ev.CreatedAt, &ev.PublishedAt); scanErr == nil {
						batch = append(batch, ev)
					}
				}
				rows.Close()
				for _, item := range batch {
					ev := item
					delCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
					if err := s.deliverToKafka(delCtx, &ev); err != nil {
						s.recordKafkaFailure(ev.ID, err)
					}
					cancel()
				}
			}
		}
	}()
}
