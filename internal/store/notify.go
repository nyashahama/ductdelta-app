package store

import (
	"context"
	"encoding/hex"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/nyashahama/ductdelta-app/internal/domain"
)

// Notice carries a thin PG notification. Resync asks the reader to replay
// durable events from its last sequence before consuming further notices.
type Notice struct {
	Payload string
	Resync  bool
}

type subscription struct {
	ctx   context.Context
	name  string
	out   chan Notice
	ready chan error
	stop  func() bool
}

// NotifyHub owns one dedicated PostgreSQL session, independent of the data pool.
type NotifyHub struct {
	add, remove chan *subscription
	done        chan struct{}
	cancel      context.CancelFunc
}

func OpenNotifyHub(ctx context.Context, dsn string) (*NotifyHub, error) {
	cfg, err := pgx.ParseConfig(dsn)
	if err != nil {
		return nil, errors.New("invalid listener database settings")
	}
	cfg.RuntimeParams["application_name"] = "ductdelta-listen"
	cfg.ConnectTimeout = 5 * time.Second
	conn, err := pgx.ConnectConfig(ctx, cfg)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithCancel(ctx)
	h := &NotifyHub{add: make(chan *subscription), remove: make(chan *subscription), done: make(chan struct{}), cancel: cancel}
	go h.run(ctx, cfg, conn)
	return h, nil
}

// Subscribe returns after LISTEN succeeds. The caller can immediately replay
// rows, then consume notices. Cancelling ctx unsubscribes and closes the channel.
func (h *NotifyHub) Subscribe(ctx context.Context, id domain.SessionID) (<-chan Notice, error) {
	if id.IsZero() {
		return nil, domain.ErrValidation
	}
	sub := &subscription{ctx: ctx, name: "session_" + hex.EncodeToString(id[:]), out: make(chan Notice, 32), ready: make(chan error, 1)}
	select {
	case h.add <- sub:
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-h.done:
		return nil, context.Canceled
	}
	select {
	case err := <-sub.ready:
		if err != nil {
			return nil, err
		}
		return sub.out, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-h.done:
		return nil, context.Canceled
	}
}

func (h *NotifyHub) Close() { h.cancel(); <-h.done }

type listeners map[string]map[*subscription]bool

func (l listeners) send(name string, n Notice) {
	for s := range l[name] {
		select {
		case s.out <- n:
		default:
			// Only this goroutine writes the queue. Replace stale hints with
			// one mandatory replay, even if no further events are published.
			for len(s.out) > 0 {
				select {
				case <-s.out:
				default:
				}
			}
			s.out <- Notice{Resync: true}
		}
	}
}

type pgNotice struct {
	value *pgconn.Notification
	err   error
}

func (h *NotifyHub) run(ctx context.Context, cfg *pgx.ConnConfig, conn *pgx.Conn) {
	active := listeners{}
	defer func() {
		if conn != nil {
			_ = conn.Close(context.Background())
		}
		close(h.done)
		for _, group := range active {
			for s := range group {
				s.stop()
				close(s.out)
			}
		}
	}()
	for ctx.Err() == nil {
		if conn == nil {
			conn = h.reconnect(ctx, cfg, active)
			if conn == nil {
				return
			}
		}
		// A control operation interrupts only the waiting read. Always join
		// the reader before issuing SQL; pgx.Conn is single-owner.
		wait, cancel := context.WithCancel(ctx)
		result := make(chan pgNotice, 1)
		go func(c *pgx.Conn) { n, err := c.WaitForNotification(wait); result <- pgNotice{n, err} }(conn)
		var add, remove *subscription
		var got pgNotice
		select {
		case got = <-result:
		case add = <-h.add:
			cancel()
			got = <-result
		case remove = <-h.remove:
			cancel()
			got = <-result
		case <-ctx.Done():
			cancel()
			<-result
			return
		}
		cancel()
		if got.value != nil {
			active.send(got.value.Channel, Notice{Payload: got.value.Payload})
		}
		failed := got.err != nil && !errors.Is(got.err, context.Canceled)
		if add != nil {
			if failed {
				add.ready <- domain.ErrDegraded
			} else {
				failed = h.listen(ctx, conn, active, add)
			}
		}
		if remove != nil {
			delete(active[remove.name], remove)
			close(remove.out)
			if len(active[remove.name]) == 0 {
				delete(active, remove.name)
				if !failed {
					_, err := conn.Exec(ctx, "UNLISTEN "+pgx.Identifier{remove.name}.Sanitize())
					failed = err != nil
				}
			}
		}
		if failed {
			_ = conn.Close(context.Background())
			conn = nil
		}
	}
}

func (h *NotifyHub) listen(ctx context.Context, c *pgx.Conn, active listeners, s *subscription) bool {
	if err := s.ctx.Err(); err != nil {
		s.ready <- err
		return false
	}
	if len(active[s.name]) == 0 {
		if _, err := c.Exec(ctx, "LISTEN "+pgx.Identifier{s.name}.Sanitize()); err != nil {
			s.ready <- err
			return true
		}
		active[s.name] = map[*subscription]bool{}
	}
	active[s.name][s] = true
	s.stop = context.AfterFunc(s.ctx, func() {
		select {
		case h.remove <- s:
		case <-h.done:
		}
	})
	s.ready <- nil
	return false
}

func (h *NotifyHub) reconnect(ctx context.Context, cfg *pgx.ConnConfig, active listeners) *pgx.Conn {
	for delay := 500 * time.Millisecond; ctx.Err() == nil; delay = min(2*delay, 5*time.Second) {
		select {
		case <-time.After(delay):
		case <-ctx.Done():
			return nil
		}
		c, err := pgx.ConnectConfig(ctx, cfg)
		if err != nil {
			continue
		}
		for name := range active {
			if _, err = c.Exec(ctx, "LISTEN "+pgx.Identifier{name}.Sanitize()); err != nil {
				break
			}
		}
		if err != nil {
			_ = c.Close(context.Background())
			continue
		}
		for name := range active {
			active.send(name, Notice{Resync: true})
		}
		return c
	}
	return nil
}
