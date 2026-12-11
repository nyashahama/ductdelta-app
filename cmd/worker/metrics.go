package main

import (
	"context"
	"log/slog"
	"time"

	"github.com/nyashahama/ductdelta-app/internal/observe"
	"github.com/nyashahama/ductdelta-app/internal/store"
	"github.com/riverqueue/river"
)

func observeJobs(ctx context.Context, log *slog.Logger, events <-chan *river.Event, queueAge func(context.Context) (map[string]float64, error),
	storage func(context.Context) (store.StorageReading, bool, error)) {
	refresh := func() {
		read, cancel := context.WithTimeout(ctx, 2*time.Second)
		defer cancel()
		ages, err := queueAge(read)
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("read queue age", "error", err)
			}
		}
		for queue, seconds := range ages {
			observe.QueueAge(queue, seconds)
		}
		reading, ok, err := storage(read)
		if err != nil {
			if ctx.Err() == nil {
				log.Warn("read storage observation", "error", err)
			}
			return
		}
		if ok {
			observe.StorageReading(reading.UsedPercent, reading.Age)
		}
	}
	refresh()
	timer := time.NewTicker(15 * time.Second)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case ev, ok := <-events:
			if !ok {
				return
			}
			if ev.Job != nil {
				observe.RiverJob(ev.Job.Kind, string(ev.Job.State))
			}
		case <-timer.C:
			refresh()
		}
	}
}
