package hub

import (
	"context"
	"errors"
	"sync"

	"github.com/coder/websocket"

	"github.com/jpesonen81/alt/ws-service/internal/observe"
)

const writeQueueSize = 16

var errWriteQueueFull = errors.New("write queue full")

type writeJob struct {
	payload []byte
	pingCtx context.Context
	result  chan error
}

type connWriter struct {
	conn      *websocket.Conn
	jobs      chan writeJob
	done      chan struct{}
	closeOnce sync.Once
}

func newConnWriter(conn *websocket.Conn) *connWriter {
	return &connWriter{
		conn: conn,
		jobs: make(chan writeJob, writeQueueSize),
		done: make(chan struct{}),
	}
}

func (w *connWriter) start() {
	if w == nil {
		return
	}
	go w.run()
}

func (w *connWriter) enqueue(payload []byte) {
	if w == nil {
		return
	}
	job := writeJob{payload: append([]byte(nil), payload...)}
	select {
	case w.jobs <- job:
	case <-w.done:
	default:
		w.close("write queue full", true)
	}
}

func (w *connWriter) ping(ctx context.Context) error {
	if w == nil {
		return errWriteQueueFull
	}
	errCh := make(chan error, 1)
	job := writeJob{pingCtx: ctx, result: errCh}
	select {
	case w.jobs <- job:
	case <-w.done:
		return errWriteQueueFull
	case <-ctx.Done():
		return ctx.Err()
	default:
		w.close("write queue full", true)
		return errWriteQueueFull
	}
	select {
	case err := <-errCh:
		return err
	case <-w.done:
		return errWriteQueueFull
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (w *connWriter) stop() {
	w.close("", false)
}

func (w *connWriter) close(reason string, closeConn bool) {
	if w == nil {
		return
	}
	w.closeOnce.Do(func() {
		close(w.done)
		if closeConn {
			_ = w.conn.Close(websocket.StatusGoingAway, reason)
		}
	})
}

func (w *connWriter) run() {
	for {
		select {
		case <-w.done:
			return
		case job := <-w.jobs:
			select {
			case <-w.done:
				return
			default:
			}
			if err := w.handle(job); err != nil {
				observe.LogWarn(context.Background(), "hub_write_failed")
				w.close("write failed", true)
				return
			}
		}
	}
}

func (w *connWriter) handle(job writeJob) error {
	if job.pingCtx != nil {
		err := w.conn.Ping(job.pingCtx)
		if job.result != nil {
			job.result <- err
		}
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	return w.conn.Write(ctx, websocket.MessageText, job.payload)
}
