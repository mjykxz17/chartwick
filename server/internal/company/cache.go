package company

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"
	"time"

	"chartwick/internal/fsutil"
)

// ages say after what time to ask again: when all was got, a part, nothing.
type ages struct{ whole, part, none time.Duration }

const (
	askFor   = 90 * time.Second
	maxFiles = 2000 // in one directory; the oldest go
)

type record[T any] struct {
	Reply[T]
	Until int64 `json:"until"` // Unix seconds
}

// cache holds the answers of one kind, in memory and, with a dir, on disk.
type cache[T any] struct {
	name, dir string
	most      int
	files     int   // on disk
	bytes     int64 // of all of them, 0 for any
	now       func() time.Time
	ages      ages

	mu   sync.Mutex
	m    map[string]record[T]
	busy map[string]*question[T]
}

// question is one that the source has not answered yet; rec is there once done is closed.
type question[T any] struct {
	done chan struct{}
	rec  record[T]
}

func newCache[T any](name, dir string, most int, now func() time.Time, a ages) (*cache[T], error) {
	if dir != "" {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return nil, err
		}
	}
	return &cache[T]{name: name, dir: dir, most: most, files: maxFiles, now: now, ages: a, m: map[string]record[T]{}, busy: map[string]*question[T]{}}, nil
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9-]`)

func (c *cache[T]) path(key string) string {
	return filepath.Join(c.dir, unsafeName.ReplaceAllString(key, "_")+".json")
}

// get waits for the source only while there is nothing to show.
func (c *cache[T]) get(ctx context.Context, key string, ask func(context.Context) (T, error)) Reply[T] {
	return c.want(ctx, key, false, ask)
}

// want waits for the source also while there is something old, if fresh.
func (c *cache[T]) want(ctx context.Context, key string, fresh bool, ask func(context.Context) (T, error)) Reply[T] {
	c.mu.Lock()
	rec, ok := c.m[key]
	if !ok {
		if rec, ok = c.read(key); ok {
			c.put(key, rec)
		}
	}
	if ok && c.now().Unix() < rec.Until {
		c.mu.Unlock()
		return rec.Reply
	}
	q := c.busy[key]
	if q == nil {
		q = &question[T]{done: make(chan struct{})}
		c.busy[key] = q
		go c.refresh(key, rec, q, ask)
	}
	c.mu.Unlock()
	if ok && rec.Data != nil && !fresh {
		return rec.Reply
	}
	select {
	case <-q.done:
		return q.rec.Reply // c.m may have been emptied again for the answers to others
	case <-ctx.Done():
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if rec, ok = c.m[key]; ok {
		return rec.Reply
	}
	return Reply[T]{Symbol: key, Status: "unavailable"}
}

func (c *cache[T]) refresh(key string, old record[T], q *question[T], ask func(context.Context) (T, error)) {
	ctx, cancel := context.WithTimeout(context.Background(), askFor)
	defer cancel()
	got, err := ask(ctx)
	now := c.now()
	rec := record[T]{Reply: Reply[T]{Symbol: key, Status: "ok", AsOf: now.Unix(), Data: &got}}
	var part partError
	switch {
	case err == nil:
		rec.Until = now.Add(c.ages.whole).Unix()
	case errors.Is(err, ErrNone):
		rec.Status, rec.Data, rec.Until = "none", nil, now.Add(max(c.ages.whole, day)).Unix()
	case errors.As(err, &part) && old.Data == nil:
		rec.Until = now.Add(c.ages.part).Unix()
	default: // what was known stays, with its date
		rec.Reply, rec.Until = old.Reply, now.Add(c.ages.none).Unix()
		if rec.Data == nil {
			rec.Reply = Reply[T]{Symbol: key, Status: "unavailable"}
		}
	}
	if err != nil && !errors.Is(err, ErrNone) {
		log.Printf("company %s of=%s err=%.200v", c.name, key, err)
	}
	if err := c.write(key, rec); err != nil && !errors.Is(err, os.ErrNotExist) {
		log.Printf("warn write company %s err=%v", c.name, err)
	}
	c.mu.Lock()
	c.put(key, rec)
	delete(c.busy, key)
	c.mu.Unlock()
	q.rec = rec
	close(q.done)
}

func (c *cache[T]) put(key string, rec record[T]) {
	if len(c.m) >= c.most {
		clear(c.m)
	}
	c.m[key] = rec
}

func (c *cache[T]) read(key string) (record[T], bool) {
	var rec record[T]
	if c.dir == "" {
		return rec, false
	}
	data, err := os.ReadFile(c.path(key))
	if err != nil || json.Unmarshal(data, &rec) != nil || rec.Symbol != key {
		return record[T]{}, false
	}
	return rec, true
}

func (c *cache[T]) write(key string, rec record[T]) error {
	if c.dir == "" {
		return nil
	}
	data, err := json.Marshal(rec)
	if err == nil {
		err = fsutil.WriteFileAtomic(c.path(key), data)
	}
	if err == nil {
		c.sweep()
	}
	return err
}

// sweep removes the oldest files above the limits.
func (c *cache[T]) sweep() {
	list, err := os.ReadDir(c.dir)
	if err != nil || len(list) <= c.files && c.bytes == 0 {
		return
	}
	var files []os.FileInfo
	for _, e := range list {
		if in, err := e.Info(); err == nil {
			files = append(files, in)
		}
	}
	slices.SortFunc(files, func(a, b os.FileInfo) int { return b.ModTime().Compare(a.ModTime()) })
	all := int64(0)
	for i, f := range files {
		if all += f.Size(); i >= c.files || c.bytes > 0 && all > c.bytes {
			_ = os.Remove(filepath.Join(c.dir, f.Name()))
		}
	}
}

// partError comes with a value that lacks something.
type partError struct{ error }

func (e partError) Unwrap() error { return e.error }
