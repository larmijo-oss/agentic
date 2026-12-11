---
layout: spec
render_with_liquid: false
---
# <code>Go</code> with <code>Echo</code>

### [Cover Page](llmVec)

We assume that your `harnessd` code base has all the code from the [`llmChat`](llmchat-go)
tutorial.

## Compiling in the <code>sqlite-vector</code> extension

A SQLite extension is normally a shared library loaded with `load_extension()`. That
adds a run-time search path, a deployment artifact, and a failure mode (the `.so`
isn't where you think it is) to a single-binary server. Compiling the extension into `harnessd` removes all three.

Download the [`sqliteai/sqlite-vector`](https://github.com/sqliteai/sqlite-vector)
repository and place its `src/` and `libs/` directories under a new `sqlite-vector/`
folder in your `harnessd` module root: 
```console
harnessd
    |-- go.mod
    |-- sqlite-vector
        |-- libs
        |-- src
    |-- handlers.go
    |-- main.go
    |-- runners.go
```

Then create the `avx2` and `avx512` subdirectories:
```bash
server$ mkdir sqlite-vector/avx2
server$ mkdir sqlite-vector/avx512
```

We will create three files in this section: `sqlite-vector/vector.go`,
`sqlite-vector/avx2/avx2.go` and `sqlite-vector/avx512/avx512.go`, after
which your `harnessd` folder should look like:
```console
harnessd
    |-- go.mod
    |-- sqlite-vector
        |-- avx2
        |   |-- avx2.go
        |-- avx512
        |   |-- avx512.go
        |-- libs
        |-- src
        |-- vector.go
    |-- handlers.go
    |-- main.go
    |-- runners.go    
```

Now create the three Go wrapper files. First `sqlite-vector/vector.go`:
```go
package sqlitevector

/* 
// DO NOT REMOVE THE FOLLOWING hashed lines, CGO depends on them
#cgo CFLAGS: -I${SRCDIR} -I${SRCDIR}/src -I${SRCDIR}/libs -O3 -fPIC -DSQLITE_CORE
#include "sqlite-vector.h"
#include "src/sqlite-vector.c"
#include "src/distance-cpu.c"
#include "src/distance-sse2.c"
#include "src/distance-neon.c"
#include "src/distance-rvv.c"

// MUST always compile with -DSQLITE_CORE or the binary segfaults at startup
static void registerVectorAutoExtension(void) {
	sqlite3_auto_extension((void (*)(void))sqlite3_vector_init);
}
*/
import "C"

func init() {
	C.registerVectorAutoExtension()
}
```

Next, `sqlite-vector/avx2/avx2.go`:
```go
package avx2

/*
#cgo amd64 CFLAGS: -I${SRCDIR}/../src -I${SRCDIR}/../libs -O3 -fPIC -march=x86-64-v3
#include "distance-avx2.c"
*/
import "C"
```

Finally, `sqlite-vector/avx512/avx512.go`:
```go
package avx512

/*
#cgo amd64 CFLAGS: -I${SRCDIR}/../src -I${SRCDIR}/../libs -O3 -fPIC -mavx512f -mavx512bw -mavx512vl -mavx512dq
#include "distance-avx512.c"
*/
import "C"
```

## <code>main.go</code>

Edit `main.go`:
```bash
server$ vi main.go
```

First add to the imports:
```go
	"sync"
	"sync/atomic"

	"github.com/goccy/go-json"
```

### Registering the sqlite-vector extension

Add three blank (`_`) imports to pull the `sqlite-vector` extension and its kernels:
```go
	_ "harnessd/sqlite-vector"        // registers sqlite-vector with every sqlite connection
	_ "harnessd/sqlite-vector/avx2"
	_ "harnessd/sqlite-vector/avx512"
```

Below `HARNESS_DB_PATH`, add the path where the local embed runner caches its model
and the sqlite-vector TurboQuant quantization:
```go
const LOCALEMBED_CACHE = "/home/ubuntu/agentic/harnessd/localembed-cache"
const VECTOR_QUANTIZE_OPTS = "qtype=TURBO,qbits=4"
```

### <code>AppState</code>

`AppState` gains the structured output JSON schema to be used as `response_format`, the `snapshotDirty` flag, and a state to keep track of outstanding embedding generation:
```go
    structured json.RawMessage
    snapshotDirty atomic.Bool       // whether to rerun vector_quantize()
    embedWG       sync.WaitGroup    // for shutdown use
```

The use of `sqlite-vector` requires each database connection that performs vector
operations to register with `sqlite-vector` by calling `vector_init()`. We keep
`llmChat`'s two connection establishment hooks, one for the read-write pools, one for
the read pool, though each now ends with a shared `vector_init()` call, executed only
when `vectorInitOptions` is configured. Registration with sqlite-vector must be done
per-connection, so every pooled connection must successfully register before it can
perform any vector operations. **Replace** your `init()`
function with the following three constants and three functions:
```go
var vectorInitOptions string

const readPragmas = `
	PRAGMA busy_timeout = 5000;
	PRAGMA cache_size = -32000;   -- 32 MB
	PRAGMA mmap_size = 0;         -- DISABLED: prevents the OS from evicting TurboQuant buffers
	PRAGMA temp_store = MEMORY;`

const writePragmas = readPragmas + `
	PRAGMA synchronous = NORMAL;
	PRAGMA journal_size_limit = 104857600; -- 100 MB
	PRAGMA wal_autocheckpoint = 0;`

func vectorInitHook(conn *sqlite3.SQLiteConn) error {
    // a connection that cannot be registered must not be used:
    // recall would fail later at query time, silently
	if vectorInitOptions == "" { return nil }
	_, err := conn.Exec("SELECT vector_init('turns','embedding', ?)", []driver.Value{vectorInitOptions})
	return err
}

func pragmaDriver(pragmas string) *sqlite3.SQLiteDriver {
	return &sqlite3.SQLiteDriver{ConnectHook: func(conn *sqlite3.SQLiteConn) error {
		if _, err := conn.Exec(pragmas, []driver.Value{}); err != nil { return err }
		return vectorInitHook(conn)
	}}
}

func init() {
	sql.Register("harnessd_rw", pragmaDriver(writePragmas))
	sql.Register("harnessd_ro", pragmaDriver(readPragmas))
}
```

### <code>openPool()</code> and <code>initDB()</code>: one recipe, register on connect

We consolidate the three *ad hoc* SQLite pool setups in `llmChat` into a single
`openPool()` function; each pool passes its driver, its data source name (DSN, file address and mode),
and its connection cap. Add it before `initDB()`: 
```go
func openPool(driver string, dsn string, maxOpen int) *sql.DB {
	db, err := sql.Open(driver, dsn)
	if err != nil {
		log.Fatalf("sqlite open failed (%s): %v", dsn, err)
	}
	db.SetMaxOpenConns(maxOpen)
	db.SetMaxIdleConns(maxOpen)
	if err := db.Ping(); err != nil {
		log.Fatalf("sqlite ping failed (%s): %v", dsn, err)
	}
	return db
}
```

Update the prepared `SQLStatements` struct by removing `selectTurns` and
adding the following:
```go
    selectTurnSizes *sql.Stmt
    selectTurnsByID *sql.Stmt
    recallGate *sql.Stmt
    updateEmbedding *sql.Stmt
    selectVectorLeg *sql.Stmt
    hydrateRecall *sql.Stmt
    updateDegrade *sql.Stmt
```

We're rewriting the whole `initDB()` function:
```go
func initDB() (*sql.DB, *sql.DB, *sql.DB, *SQLStatements) {
	wdb := openPool("harnessd_rw", "file:"+HARNESS_DB_PATH+"?mode=rw", 1)
	waldb := openPool("harnessd_rw", "file:"+HARNESS_DB_PATH+"?mode=rw", 1)
	rdb := openPool("harnessd_ro", "file:"+HARNESS_DB_PATH+"?mode=ro", 4)

	insertTurn, err := wdb.Prepare(
	    `INSERT INTO turns (appID, prompt) VALUES (?, ?)`)
	if err != nil { log.Fatalf("prepare insertTurn failed: %v", err) }

	selectTurnSizes, err := rdb.Prepare(
		`SELECT turnID, length(prompt) + COALESCE(length(reasoning), 0) + COALESCE(length(completion), 0) FROM turns WHERE appID = ? AND turnID >= ? AND (turnID = ? OR completed = 1) ORDER BY turnID ASC`)
	if err != nil { log.Fatalf("prepare selectTurnSizes failed: %v", err)}

	selectTurnsByID, err := rdb.Prepare(
		`SELECT turnID, prompt, reasoning, completion FROM turns WHERE turnID IN (SELECT value FROM json_each(?)) ORDER BY turnID ASC`)
	if err != nil { log.Fatalf("prepare selectTurnsByID failed: %v", err)}

	recallGate, err := rdb.Prepare(
		`WITH last AS (
		     SELECT turnID, ROW_NUMBER() OVER (ORDER BY turnID DESC) AS rn
		     FROM turns WHERE appID = ? AND completed = 1
		     ORDER BY turnID DESC LIMIT ?
		 )
		 SELECT COUNT(*), COALESCE(MIN(CASE WHEN rn <= ? THEN turnID END), 0) FROM last`)
	if err != nil { log.Fatalf("prepare recallGate failed: %v", err) }

    // updated updateTurn to include summary
	updateTurn, err := wdb.Prepare(
		`UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?`)
	if err != nil { log.Fatalf("prepare updateTurn failed: %v", err) }

	updateDegrade, err := wdb.Prepare(
		`UPDATE turns SET completed = 0 WHERE turnID = ?`)
	if err != nil { log.Fatalf("prepare updateDegrade failed: %v", err) }

	deleteTurns, err := wdb.Prepare(
		`DELETE FROM turns WHERE appID = ?`)
	if err != nil { log.Fatalf("prepare deleteTurns failed: %v", err) }

	updateEmbedding, err := wdb.Prepare(
	    `UPDATE turns SET embedding = ? WHERE turnID = ?`)
	if err != nil {	log.Fatalf("prepare updateEmbedding failed: %v", err) }

	selectVectorLeg, err := rdb.Prepare(
		`SELECT v.rowid
		 FROM vector_quantize_scan('turns','embedding', ?) AS v
		 JOIN turns t ON t.turnID = v.rowid
		 WHERE t.appID = ? AND t.turnID < ?
		 ORDER BY v.distance
		 LIMIT ?`)
	if err != nil {	log.Fatalf("prepare selectVectorLeg failed: %v", err) }

	hydrateRecall, err := rdb.Prepare(
		`SELECT turnID, prompt FROM turns WHERE turnID IN (SELECT value FROM json_each(?))`)
	if err != nil {	log.Fatalf("prepare hydrateRecall failed: %v", err) }

	sqlStatements := SQLStatements {
	    insertTurn: insertTurn,
		selectTurnSizes: selectTurnSizes,
		selectTurnsByID: selectTurnsByID,
		recallGate: recallGate,
		updateTurn: updateTurn,
		updateEmbedding: updateEmbedding,
		selectVectorLeg: selectVectorLeg,
		hydrateRecall: hydrateRecall,
		updateDegrade: updateDegrade,
		deleteTurns: deleteTurns,
	}

	return wdb, rdb, waldb, &sqlStatements
}
```

We have removed the spawning of `waloop()` in the above. We will spawn it in `main()` instead.

### <code>waloop()</code>: rebuild the TurboQuant snapshot

In addition to its tasks specified in `llmChat`, the `waloop()` function is now tasked to
run `vector_quantize()` if any entries have been added to the `embedding` column of the
`turns` table since it last ran. For this new functionality, change `waloop()`s signature to:
```go
func waloop(waldb *sql.DB, app *AppState, vectorEnabled bool) {
```

Immediately upon entering the function, **before** the `ticker` instantiation, add:
```go
	// startup rebuild is unconditional: embeddings that landed after the
	// previous process exited must enter the first snapshot; later rebuilds
	// only fire if new embedding has been added since the last run
	if vectorEnabled {
		app.snapshotDirty.Store(true)
		rebuildVectorSnapshot(waldb, app)
	}
```

Next we prepare the stream-end sweep to mark abandoned turns incomplete (`completed = 0`). The prepared SQL statement also must be declared **before** the `ticker` instantiation:
```go
    // prepared stream-end janitor SQL statement: past the grace window, completed = NULL can only
    // mean an abandoned turn, set it to completed = 0 (incomplete, not to be
    // included in semantic memory)
	janitor, err := waldb.Prepare(
		`UPDATE turns SET completed = 0 WHERE completed IS NULL AND prompt_ts < unixepoch() - 600`)
	if err != nil { log.Fatalf("prepare turn janitor failed: %v", err) }
```

Inside the `loop`, immediately below the tick, add:
```go
		if vectorEnabled {
			rebuildVectorSnapshot(waldb, app)
		}

		if _, err := janitor.Exec(); err != nil {
			log.Printf("turn janitor sweep failed: %v", err)
		}
```
The rest of `waloop()` stays, except the last `freelist_count` and `incremental_vacuum` block needs to be updated to account for our use
of larger page size (16KB). **Replace** the last block of code with:
```go
        // gate incremental vacuum by actual db freelist
		var freePages int64
		if err := waldb.QueryRow(`PRAGMA freelist_count`).Scan(&freePages); err != nil {
			log.Printf("Failed to read freelist_count: %v", err)
		} else if freePages > 6400 {
			// 100 MB for HDD, can lower to 20 MB for SSD
			// reclaim unused pages in batches (of 64) so as not to freeze the db
			if _, err := waldb.Exec(`PRAGMA incremental_vacuum(64)`); err != nil {
				log.Printf("PRAGMA incremental_vacuum failed: %v", err)
			}
		}
```

Below `waloop()`, add the snapshot rebuild it calls. Calculating cosine distances to
perform semantic search relies on reading the turboquant-compressed vectors in
sqlite-vector's internal table, not the `embedding` column, so every embedding inserted to
the `turns` table must eventually be folded into sqlite-vector's table. The `snapshotDirty`
flag is set when an embedding is written to the `turns` table. When `waloop()` sees that
`snapshotDirty` is set, it calls `vector_quantize()` to rebuild sqlite-vector's internal
table. Unfortunately, `vector_quantize()` does not perform incremental updates. Instead,
whenever it runs, it recompresses the whole `embedding` column:
```go
func rebuildVectorSnapshot(waldb *sql.DB, app *AppState) {
	if !app.snapshotDirty.Swap(false) {
		return
	}
	if _, err := waldb.Exec(`SELECT vector_quantize('turns','embedding', ?)`, VECTOR_QUANTIZE_OPTS); err != nil {
		app.snapshotDirty.Store(true)
		log.Printf("vector_quantize failed: %v", err)
	}
}
```
If `vector_quantize()` fails, the `snapshotDirty` flag is restored so that it can be
tried again the next time `waloop()` runs.

### <code>main()</code>

Before `main()`, we add a function to time out stalled provider, for which
Go's `http.Client` doesn't have built-in support:
```go
type stalledConn struct {
	net.Conn
	readTimeout time.Duration
}

func (c stalledConn) Read(p []byte) (int, error) {
	if err := c.Conn.SetReadDeadline(time.Now().Add(c.readTimeout)); err != nil {
		return 0, err
	}
	return c.Conn.Read(p)
}
```

In `main()`, we first instantiate and prepare the embedding runner so that
the `vectorInitOptions` is set before `initDB()` opens the database pools,
to ensure that database connections are registered with sqlite-vector:
```go
	runners := NewLlmRunners()
	if embed := runners.Embed; embed != nil && embed.Local != "" {
		if err := initLocalEmbed(embed.Local, LOCALEMBED_CACHE); err != nil {
			log.Printf("Embed runner INACTIVE: %v", err)
			runners.Embed = nil
		} else {
			log.Printf("Embed runner ACTIVE: %s (dim %d)", embed.Local, embed.Dim)
		}
	}
	if embed := runners.Embed; embed != nil {
	    // set the embedding runner's options:
		vectorInitOptions = fmt.Sprintf("type=FLOAT32,dimension=%d,distance=COSINE,normalized=1,%s", embed.Dim, VECTOR_QUANTIZE_OPTS)
	}
```
The embedding model was loaded into `LlmRunners` as part of its instantiation.

Keep the original code in `main()` until you get to `DialContext`. 
Update the `DialContext` of your `http.Transport` instantiation with:
```go
			DialContext: func(ctx context.Context, network string, address string) (net.Conn, error) {
				conn, err := (&net.Dialer{
    				Timeout: 5 * time.Second,   // connect time
    				KeepAlive: 30 * time.Second, // TCP keepalive during connect time
				}).DialContext(ctx, network, address)
				if err != nil {
					return nil, err
				}
				return stalledConn{conn, 300 * time.Second}, nil
			},
```			

When `AppState` is instantiated, 
set its runners to the one already constructed above and assign it an 
instantiation of the structured output format. The structured output format is built once and re-used with each request.
```go
	    runners: runners,
		structured: completionSummaryResponseFormat(),
```

So that we can spawn `waloop()` with its two new arguments, we move its spawn point from
inside `initDB()` here:
```go
	go waloop(waldb, app, runners.Embed != nil)
```

Now add this route to `[]Route` **replacing** `/llmchat`. The `llmchat()` handler is incompatible with the new SSE stream handling functions in this tutorial.
```go
	{"POST", "/llmsearch/", app.llmsearch},
```

We're rewriting the graceful shutdown process to also clean up still pending embedding processes. Replace
everything below `<-stop` till the closing brace of the `main()` functon:
```go
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	if err := server.Shutdown(shutdownCtx); err != nil {
		server.Close()
	}
	cancel()
	
	embedDone := make(chan struct{})
	go func() { app.embedWG.Wait(); close(embedDone) }()
	select {
    	case <-embedDone:
    	case <-time.After(5 * time.Second):
	}
	log.Println("Server main loop exited; draining pools before process exit")
	
	if err := wdb.Close(); err != nil {
		log.Printf("writer pool drain failed: %v", err)
		os.Exit(1)
	}
	if err := rdb.Close(); err != nil {
		log.Printf("reader pool drain failed: %v", err)
		os.Exit(1)
	}
	if err := waldb.Close(); err != nil {
		log.Printf("wal pool drain failed: %v", err)
		os.Exit(1)
	}
	
	log.Println("Server shut down cleanly")
```

We're done with `main.go`. Save and exit the file.

## <code>runners.go</code>: the <code>[embed]</code> runner

Edit `runners.go`:
```bash
server$ vi runners.go
```

Download [localembed.go](localembed.go) into your `harnessd` directory for local
embedding. It builds together with the rest of the project. The `initLocalEmbed()`
and `embedLocal()` functions are its only two externally visible functions. On first
boot it downloads the ONNX Runtime shared library and the model into
`LOCALEMBED_CACHE`. Only `bge-small-en-v1.5` is wired into the local variant.

The tokenizer binding `localembed` uses links `libtokenizers`, a small Rust-built
static library distributed with the binding's releases. Download the prebuilt copy
matching the pinned binding version and install it where the linker finds it:
```console
server$ wget https://github.com/daulet/tokenizers/releases/download/v1.27.0/libtokenizers.linux-x86_64.tar.gz
server$ tar -xzf libtokenizers.linux-x86_64.tar.gz
server$ sudo cp libtokenizers.a /usr/local/lib/
server$ sudo ldconfig
```

<details markdown=1>
  <summary>fastembed?</summary>

  We use Qdrant's `fastembed` package for local embedding in the other backend
  stacks of the project. Unfortunately the Go version of `fastembed` has been
  abandoned by the author and we're not able to find a working alternative at the
  time of writing. Our `localembed` mimics `fastembed` to power the `[embed]` runner's *local*
  variant: it downloads a Hugging Face embedding model (ONNX) on first startup and
  serves embeddings from an in-process ONNX Runtime session---no PyTorch, no API key,
  no external service. Its `ort` bindings load the ONNX Runtime shared library
  from `LOCALEMBED_CACHE`, downloaded on first boot alongside the model---pinned
  to the version the `yalue/onnxruntime_go` binding was built against (1.31.0).
</details>

<!--
Maintainer note — the ONNX Runtime pin in localembed.go. The pinned download
must match the ORT API version that the yalue/onnxruntime_go binding was
compiled against. A mismatch fails at boot ("Error setting ORT API base"), and
semantic recall silently disables. To find the version the current binding
requires:

    cd "$(go env GOMODCACHE)/github.com/yalue"
    grep ORT_API_VERSION onnxruntime_go@*/onnxruntime_c_api.h

The API version tracks the ORT minor release (API 31 = 1.31.0). When the
binding updates and this version changes, update ONNXRUNTIME_URL (the release
tag and the tarball name) and the libonnxruntime.so.X.Y.Z member name in
fetchLibrary(). Delete the stale $LOCALEMBED_CACHE/libonnxruntime.so so that
fetchLibrary() re-downloads. Then rebuild and relaunch.
-->

Once an embedding model is selected to be used with a database, it cannot be changed.
To change the embedding model would require re-embedding all existing vectors 
to the new model's vector space. The same is true for the dimensionality of a model.
It must be set at the same time the model is chosen. The choice of embedding model,
its dimensionality, and its runner must be made even before `harnessd` is run, by
uncommenting the chosen entry in the [`runners.toml`](runners.toml) configuration file. 

In `runners.go`, add the following new types:
```go
 type RawEmbed struct {
    Api   string `toml:"api"`
    Model string `toml:"model"`
    Local string `toml:"local"`
    Dim   int    `toml:"dim"`
}

// to hold options for cloud or local runners
type EmbedRunner struct {
    Api   LlmRunnerAPI
    Model string
    Local string
    Dim   int
}
```

Then to `struct RawRunners` add a new field:
```go
    Embed   *RawEmbed               `toml:"embed"`
```
and to `struct LlmRunners` add:
```go
    Embed   *EmbedRunner
```

One quick update to `RoundRanked()` before we get to the embed machinery.
`llmChat` scores each runner with `-ln(u)`, where `u` is a uniform draw in `[0, 1)`. `rand.Float64()`
can return exactly `0.0`, and `-ln(0.0)` is `+inf`, which would pin the runner last instead
of demoting it by weight. Map the draw through `1.0 - u`, which sends `[0, 1)` onto `(0, 1]`
and keeps the score finite. Replace the score assignment in the decorate loop with:
```go
		scored[i] = decorated{
			score: -math.Log(1.0 - rand.Float64()) / weight,
			runner: &llmRunners.Runners[i],
		}
```

Add the local embedding runner to the bottom of `NewLlmRunners()`, right before `return runners`.
```go
	if embed := rawRunners.Embed; embed != nil && embed.Dim > 0 {
		if embed.Local != "" {
			if embed.Api != "" || embed.Model != "" {
				log.Printf("Embed runner: local selected; api/model ignored")
			}
			runners.Embed = &EmbedRunner{Local: embed.Local, Dim: embed.Dim}
		} else if embed.Model != "" {
			if api, ok := apis[embed.Api]; ok {
				runners.Embed = &EmbedRunner{Api: api, Model: embed.Model, Dim: embed.Dim}
				log.Printf("Embed runner ACTIVE: %s (dim %d)", embed.Model, embed.Dim)
			} else {
				log.Printf("Embed runner INACTIVE: unknown or inactive api '%s'", embed.Api)
			}
		}
	}
	if runners.Embed == nil {
		log.Printf("Embed runner INACTIVE: semantic recall disabled")
	}
```
The configured `Dim` is the dimension the vector column will be registered with, and it is
checked every time an embedding is accepted---each embedding's length is compared against
`embed.Dim` before it is used (see `pensieve.go` below).

If you have not configured your [`runners.toml`](runners.toml) with the new `[embed]` section, you
can [do so now](llmVec#the-embed-runner).

## <code>pensieve.go</code>

The retrieval subsystem lives in its own module, `pensieve.go`.
Create the file:
```bash
server$ vi pensieve.go
```

Put the following imports at the top of the file:
```go
package main

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/binary"
	"fmt"
	"log"
	"math"
	"net/http"
	"strings"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/goccy/go-json"
)
```

The recall gate, the history floor and window size all derive from `MAX_RECENT_TURNS` alone,
so this is the only constant to change when scaling for a demo.
```go
const (
	MAX_RECENT_TURNS       = 20    // newest turns served verbatim from retrieveHistory,
	                               // lower it for smaller demo conversations
	MAX_FALLBACK_TURNS     = 200   // newest turns served when recall is unavailable
	MAX_VECTOR_LEG_CANDIDATES = 48 // vector leg candidate depth before selection
	MAX_RECALL_ITEMS          = 24 // hard ceiling on recall bullets
	MAX_RECALL_CHARS = 16000       // recall block budget in display chars (~4K tokens)
	EMBED_CONCURRENCY  = 4         // in-flight summary embeds before queueing
	MAX_RECALL_ITEM_CHARS    = 4000 // recalled user-utterance chars per turn
)
```
`MAX_VECTOR_LEG_CANDIDATES`, `MAX_RECALL_ITEMS`, and `MAX_RECALL_CHARS` are used
in hybrid-search (`llmRAG`) to fuse a keyword leg with this vector leg without
re-tuning the plumbing.

Next add the embedding response types, matching the OpenAI embeddings wire shape for
(de)serialization:
```go
type EmbeddingResponse struct {
	Data []struct {
		Embedding []float32 `json:"embedding"`
	} `json:"data"`
}
```

### <code>promptPlaintext()</code>

The user's messages of one turn are unwrapped from the prompt, stored as a BLOB in the `turns`
table, on demand. The plaintext of the messages will be derived, never stored, and included in
the recalled turn's `bullet`. The extraction is **per-message**: the messages array in the BLOB
is decoded as a list of opaque values, each message then further decoded individually. A message whose content
is a multimodal array contributes its text parts. So a malformed message skips
itself instead of erasing the whole extraction (which the all-or-nothing `[]Message` decode
would do, silently):
```go
type PromptMessage struct {
	Role    string          `json:"role"`
	Content json.RawMessage `json:"content"`
}

type ContentPart struct {
	Text string `json:"text"`
}

// separator-guarded fold of "\n".join(utterances)
func pushUtterance(builder *strings.Builder, text string) {
	if text == "" { return }
	if builder.Len() > 0 { builder.WriteString("\n") }
	builder.WriteString(text)
}

func promptPlaintext(snapshot []byte) string {
	if len(snapshot) == 0 { return "" }
	var messages []json.RawMessage
	if json.Unmarshal(snapshot, &messages) != nil { return "" }
	var builder strings.Builder
	for _, raw := range messages {
		var message PromptMessage
		if json.Unmarshal(raw, &message) != nil { continue }
		if message.Role != "user" { continue }
		// string content decodes directly
		var text string
		if err := json.Unmarshal(message.Content, &text); err == nil {
			pushUtterance(&builder, text)
			continue
		}
		// array content (multimodal) yields its text parts
		var parts []ContentPart
		if json.Unmarshal(message.Content, &parts) == nil {
			for _, part := range parts {
				pushUtterance(&builder, part.Text)
			}
		}
	}
	return builder.String()
}
```

### <code>embedText()</code> and <code>blobFromUnit()</code>

The `embedText()` function is where the embed pipeline lives. First add the module state it
uses:
```go
var embedLongInputWarned atomic.Bool

func embedText(ctx context.Context, app *AppState, text string) ([]float32, error) {
	embed := app.runners.Embed
	if embed == nil { return nil, fmt.Errorf("no embedding runner configured") }

	// handle warn-once

	var embedding []float32
	if embed.Local != "" {
		// handle local embed
	} else {
		// handle cloud embed
	}
	// handle accept
}
```

The warn-once latch logs a warning once if the input to be embedded is longer than what the
model would accept. The local model truncates internally at ~512 tokens (approx. ~2K chars), so
the embedding and vector search still works, but only on the first 512 tokens of the text.
A cloud provider may also truncate (at ~24K chars) but could also send an HTTP 4xx error instead. Given such a
truncation warning, the only remediation is to switch to a different model that accepts longer
input for embedding. Replace `// handle warn-once` with:
```go
	inputCap := 24000
	if embed.Local != "" { inputCap = 2000 }
	if runes := utf8.RuneCountInString(text); runes > inputCap && !embedLongInputWarned.Swap(true) {
		log.Printf("embed input %d runes exceeds the ~%d-char embedder context; the tail is truncated or rejected by the embedder, not by this check", runes, inputCap)
	}
```
Sending input for local embedding:
```go
		done := make(chan struct{})
		var local []float32
		var localErr error

		go func() {
			defer close(done)
			defer func() {
				if r := recover(); r != nil {
					localErr = fmt.Errorf("local embed panicked: %v", r)
				}
			}()
			local, localErr = embedLocal(text)
		}()
		select {
		case <-done:
		case <-time.After(15 * time.Second):
			return nil, fmt.Errorf("local embed timed out")
		}
		if localErr != nil { return nil, localErr }
		embedding = local
```
or for cloud embedding:
```go
		ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
		defer cancel()

		body, err := json.Marshal(map[string]any{"model": embed.Model, "input": []string{text}})
		if err != nil { return nil, err }
		request, err := http.NewRequestWithContext(ctx, http.MethodPost, embed.Api.Url+"/v1/embeddings", bytes.NewReader(body))
		if err != nil { return nil, err }
		request.Header.Set("Content-Type", "application/json")
		if embed.Api.Key != "" { request.Header.Set("Authorization", "Bearer "+embed.Api.Key) }

		response, err := app.client.Do(request)
		if err != nil { return nil, err }
		defer response.Body.Close()
		if response.StatusCode != http.StatusOK { return nil, fmt.Errorf("embedding runner returned %d", response.StatusCode) }

		var parsed EmbeddingResponse
		if err := json.NewDecoder(response.Body).Decode(&parsed); err != nil { return nil, err }
		if len(parsed.Data) == 0 { return nil, fmt.Errorf("empty embedding response") }
		embedding = parsed.Data[0].Embedding
```

Embedding fails if there's a dimension mismatch.
A zero or non-finite norm (a degenerate provider response) would rank as garbage everywhere it is used, so it is rejected and should also be treated as failed embedding.
Otherwise a unit-normalized vector is returned. Replace `// handle accept` with:
```go
	if len(embedding) != embed.Dim { return nil, fmt.Errorf("embedding dim %d, expected %d", len(embedding), embed.Dim) }
	norm := float32(0)
	for _, v := range embedding { norm += v * v }
	norm = float32(math.Sqrt(float64(norm)))
	if math.IsNaN(float64(norm)) || math.IsInf(float64(norm), 0) || norm <= 0 {
		return nil, fmt.Errorf("degenerate embedding norm %g", norm)
	}
	for i, v := range embedding { embedding[i] = v / norm }
	return embedding, nil
```

Here's the helper function to convert unit-normalized vector to BLOB. We lose a bit of precision but the loss is immaterial for our use case (ranking under `1 - dot`):
```go
func blobFromUnit(embedding []float32) []byte {
	blob := make([]byte, 0, len(embedding)*4)
	var buf [4]byte
	for _, v := range embedding {
		binary.LittleEndian.PutUint32(buf[:], math.Float32bits(v))
		blob = append(blob, buf[:]...)
	}
	return blob
}
```

The rune-truncation helper caps the recall display text in place, single walk, zero-copy
subslice:
```go
func truncateRunes(s string, limit int) (string, int) {
	count := 0
	for index := range s {
		if count == limit { return s[:index], count }
		count++
	}
	return s, count
}
```

### <code>recallBlock()</code> and <code>recallTurns()</code>

Have we accumulated enough turns to instigate a semantic search (*the gate*), and
if so what's the oldest turn (*the floor*) to mark the boundary between *history* and *recall*? To answer this question, the prepared SQL query,
`recallGate` tries to retrieve at least `MAX_RECENT_TURNS`
completed turns, and determine the oldest `turnID` of them. The same prepared
SQL query is used to retrieve `MAX_FALLBACK_TURNS` when recall has
no result. The query retrieves only completed turn. In-flight turn and incomplete turns (e.g., cut
off due to token limit) are not counted.

The [mechanism for recall](llmVec#reconstructing-context) is embodied in the
`recallBlock()` function. It returns the recalled result and the `turnID` the furthest back in (`floor` of) history before recall.  The recalled result is returned as a list of `Recall` *bullets*::
```go
type Recall struct {
	TurnID    int64
	Prompt string
}

func recallBlock(ctx context.Context, app *AppState, appID string, prompt string) ([]Recall, int64, error) {
	var turnCount int
	var scanFloor int64
	err := app.sql.recallGate.QueryRowContext(ctx, appID, MAX_RECENT_TURNS+1, MAX_RECENT_TURNS).Scan(&turnCount, &scanFloor)
	switch {
	case err == nil && turnCount <= MAX_RECENT_TURNS:
		// 0..=MAX_RECENT_TURNS turns: the window serves everything, floor stays 0
		return nil, 0, nil
	case err == nil:
		items, err := recallTurns(ctx, app, appID, prompt, scanFloor)
		if err != nil {
			log.Printf("recall failed (falling back to the fallback window): %v", err)
		}
		if err == nil && len(items) > 0 {
			return items, scanFloor, nil
		}
	default:
		log.Printf("gate probe failed (serving the fallback window): %v", err)
	}
	if err := app.sql.recallGate.QueryRowContext(ctx, appID, MAX_FALLBACK_TURNS+1, MAX_FALLBACK_TURNS).Scan(&turnCount, &scanFloor); err != nil {
		return nil, 0, err
	}
	return nil, scanFloor, nil
}
```
With `MAX_RECENT_TURNS` or fewer completed turns the window serves everything and the floor
stays 0. A non-empty recall narrows the floor to the scan boundary. Every other miss---failed recall,
empty scan pool---keeps the bounded fallback window: an empty pool means candidates were filtered
out, not that nothing older exists.  Every degradation serves the bounded `MAX_FALLBACK_TURNS` window and the
function determines and return the `turnID` that `retrieveHistory()` should start to retrieve the fallback turns, for a `MAX_FALLBACK_TURNS` number of them.

`recallBlock()`'s positive path reduces recall to a similarity question: which completed turns
does the current prompt most resemble? `recallTurns()` is where that question is
answered---`recallBlock()` calls it to construct the list of recalled result. To do
its work, `recallTurns()` first calls `embedText()` to turn the prompt into a query vector.
Then it calls `vectorLeg()` to perform a semantic search of the query vector.
The result of which is used to construct the `recall` list `recallBlock()` returns.
```go
func recallTurns(ctx context.Context, app *AppState, appID string, prompt string, scanFloor int64) ([]Recall, error) {
	var embedding []float32
	if app.runners.Embed != nil {
		var err error
		embedding, err = embedText(ctx, app, prompt)
		if err != nil {
			embedding = nil
			log.Printf("vector scan failed: %v", err)
		}
	}
	if len(embedding) == 0 { return []Recall{}, nil }

	ids, err := vectorLeg(ctx, app, appID, embedding, scanFloor)
	if err != nil { return nil, err }
	if len(ids) == 0 { return []Recall{}, nil }

	// handle hydrate and budget walk

	return recall, nil
}
```

The function `vectorLeg()` scans sqlite-vector's internal table of the turboquant-compressed
`embedding` column and ranks the entries by cosine distance to the prompt's query vector.
SQLite/sqlite-vector doesn't allow us to apply any filter during the semantic scan. Instead, we
filter for entries as they stream out from sqlite-vector's `vector_quantize_scan()` for those
belonging to the prompt's `appID` and older than `scanFloor` (in a lazy manner similar to Swift's
`LazySequence` or Kotlin's `Sequence` or the `map()`/`filter()` helper functions of Python or
JavaScript ES2025's `Iterator`). We return the list once we have accumulated
`MAX_VECTOR_LEG_CANDIDATES` entries. (In contrast, a list of `MAX_VECTOR_LEG_CANDIDATES` globally top ranked entries 
may not contain any belonging to `appID`.) The list returned contains only the `turnID`'s of the winning entries.
```go
func vectorLeg(ctx context.Context, app *AppState, appID string, query []float32, scanFloor int64) ([]int64, error) {
	blob := blobFromUnit(query)
	rows, err := app.sql.selectVectorLeg.QueryContext(ctx, blob, appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES)
	if err != nil { return nil, err }
	defer rows.Close()

	return rowIDs(rows, MAX_VECTOR_LEG_CANDIDATES)
}

func rowIDs(rows *sql.Rows, capacity int) ([]int64, error) {
	ids := make([]int64, 0, capacity)
	for rows.Next() {
		var rowid int64
		if err := rows.Scan(&rowid); err != nil { return nil, err }
		ids = append(ids, rowid)
	}
	return ids, rows.Err()
}
```

The list of winners returned  by `vectorLeg()` is ranked by their cosine distance to the query vector. With this list
in hand, we retrieve the winners' prompts from the `turns` table by their `turnID`s. Up to
`MAX_RECALL_ITEM_CHARS` characters of each winner's prompt messages may be put into the winner's
`bullet` in the recalled list. The recall list itself has a budget of `MAX_RECALL_CHARS` characters.
Bullets fill this list in distance rank order. A bullet too large to fit in the remaining space is
skipped but smaller, lower ranking bullets can continue to fill the remaining space. Replace the
`// handle hydrate and budget walk` comment in `recallTurns()` with:
```go
	take := len(ids)
	if take > MAX_RECALL_ITEMS { take = MAX_RECALL_ITEMS }
	pool := ids[:take]
	poolJson, err := json.Marshal(pool)
	if err != nil { return nil, err }
	rows, err := app.sql.hydrateRecall.QueryContext(ctx, poolJson)
	if err != nil { return nil, err }
	defer rows.Close()

	byID := make(map[int64][]byte, MAX_RECALL_ITEMS)
	for rows.Next() {
		var turnID int64
		var snapshot []byte
		if err := rows.Scan(&turnID, &snapshot); err != nil { return nil, err }
		byID[turnID] = snapshot
	}
	if err := rows.Err(); err != nil { return nil, err }

	recall := make([]Recall, 0, take)
	remaining := MAX_RECALL_CHARS
	for _, id := range pool {
		snapshot, ok := byID[id]
		if !ok { continue }
		prompt, cost := truncateRunes(promptPlaintext(snapshot), MAX_RECALL_ITEM_CHARS)
		if cost == 0 || cost > remaining { continue }
		remaining -= cost
		recall = append(recall, Recall{TurnID: id, Prompt: prompt})
	}
```

When `recall` comes back non-empty, `recallMessage()` injects it as a single system message ahead of the
`history`:
```go
func recallMessage(recall []Recall) Message {
	var builder strings.Builder
	builder.WriteString("Semantic search results from earlier turns in this conversation matching current prompt:\n")
	for _, item := range recall {
		builder.WriteString(fmt.Sprintf("- [turn %d] %s\n", item.TurnID, item.Prompt))
	}
	content := builder.String()
	return Message{Role: "system", Content: &content}
}
```

We're done with `pensieve.go`. Save and exit the file.

## <code>structured.go</code>

Create a new source file:
```bash
server$ vi structured.go
```

As usual, add the imports first:
```go
package main

import (
	"bytes"
	"fmt"

	"github.com/goccy/go-json"
	"github.com/invopop/jsonschema"
)
```

We use `invopop/jsonschema` to derive the JSON Schema from Go's `CompletionSummary` struct. Doing so ensures
that the two representations of the format will always stay in sync.

A JSON object is only well-formed once complete, so `json.Unmarshal` can hand you the `completion`
string only after the *whole* document has arrived---which would defeat streaming. Instead we
take advantage of OpenAI's predictable byte stream to build a lexer that honors only the simple
grammar that a `"` terminates a string only when not preceded by an unpaired backslash. This
allows us to easily recognize the transition between `completion` and `summary`, forwarding
completion tokens to the front-end immediately and accumulating summary tokens for embedding at
the end of stream.

### <code>CompletionSummary</code> and <code>completionSummaryResponseFormat()</code>

The type the structured output `response_format` wire schema is derived from:
```go
// String format: the jsonschema_description tag is copied verbatim into
// the schema's description with no comma-splitting — only \" needs
// escaping inside the tag literal. The jsonschema DSL tag splits its
// options on unescaped commas, silently truncating the value.
type CompletionSummary struct {
	Completion string `json:"completion" jsonschema:"description=The complete response text for the user."`
	Summary    string `json:"summary" jsonschema_description:"A concise, deanaphorized summary for semantic retrieval: restate what the user asked and what was concluded, using the explicit entity and topic names that appear in the conversation. No pronouns (it, they, this, that) and no back-references — every sentence must make sense alone, as a standalone record in a vector store. Only names actually present in the conversation; no invented entities, no boilerplate framing (\"The user asked about... and the assistant explained...\")."`
}
```
Struct declaration order already guarantees that `completion` will be generated before `summary`.
The `jsonschema_description` tags are emitted as the `description` fields of the
generated schema; the LLM reads them as its instructions for what belongs in each field.
Reflection marks non-`omitempty` fields as required and sets
`additionalProperties: false`, satisfying strict mode with no manual patching.

The following code puts the JSON Schema the reflector generated from `CompletionSummary` into a JSON
packet that can be sent to the LLM. The JSON packet is built once at startup and re-used with each
request. 
```go
func completionSummaryResponseFormat() json.RawMessage {
	schema := (&jsonschema.Reflector{DoNotReference: true, Anonymous: true}).Reflect(&CompletionSummary{})
	schema.Version = ""
	envelope := map[string]any{
		"type": "json_schema",
		"json_schema": map[string]any{
			"name":   "completion_summary",
			"strict": true,
			"schema": schema,
		},
	}
	envelopeJson, err := json.Marshal(envelope)
	if err != nil {
		panic(fmt.Sprintf("completion_summary schema must serialize: %v", err))
	}
	return json.RawMessage(envelopeJson)
}
```

The summary description asks for a *deanaphorized* summary. At stream end the summary is embedded
into a vector and later recalled purely by similarity. An anaphoric summary like "the user asked about
certificate rotation and it broke the deploy" embeds well enough *inside* the turn, but as a
standalone vector the "it" carries no subject, so the sentence matches queries about nothing in
particular; naming the actual subject puts the query-relevant nouns where the embedding can see
them. The two negative clauses guard the rewrite's failure modes: when an antecedent is ambiguous, a
model pressed to de-anaphorize may guess a name---and a confidently wrong proper noun misdirects
retrieval worse than an honest pronoun. Template framing like "The user asked about... and the assistant explained..." added to all summaries makes good matches similar to mediocre matches.

### The <code>CompletionLexer</code>

The lexer is the piece that lets a structured reply stream like a plain `OpenAIResponse` stream.
Strict structured-output mode means the lexer can simply pass through any stream that violates the
`CompletionSummary` schema. A misbehaving provider means its stream cannot be embedded for semantic
search, but the stream can still be forwarded to the frontend for display to the user.

Add the following to `structured.go`, below `completionSummaryResponseFormat()`:
```go
type LexPhase uint8

const (
	LexObjectStart LexPhase = iota // expect '{'
	LexKey                         // expect opening '"' of a property name
	LexKeyName                     // capturing property-name bytes
	LexColon                       // expect ':' after a property name
	LexValue                       // expect the value's opening '"'
	LexInString                    // inside a string value; target classifies spans
	LexAfterValue                  // expect ',' (next property) or '}' (end)
	LexDone
)

type LexTarget uint8

const (
	LexCompletion LexTarget = iota
	LexSummary
)

type LexSpan struct {
	Target LexTarget
	Data   []byte
}

// Shared-transition table: each simple phase maps its accepted byte to the
// next phase; any other character latches. The Key and Value side effects
// (emptying the key buffer, resetting the escape flag) are applied inline
// before the phase assignment.
var lexTransitions = map[LexPhase]map[byte]LexPhase{
	LexObjectStart: {'{': LexKey},
	LexKey:         {'"': LexKeyName},
	LexColon:       {':': LexValue},
	LexValue:       {'"': LexInString}, // non-string value latches
	LexAfterValue:  {',': LexKey, '}': LexDone},
}
```

Here's the finite state machine representation of the lexer:
```go
type CompletionLexer struct {
	phase          LexPhase
	target         LexTarget
	inEscape       bool
	key            [16]byte
	keyLen         int
	completionSeen bool
	summarySeen    bool
	fallback       bool
}

func newCompletionLexer() CompletionLexer {
	return CompletionLexer{phase: LexObjectStart}
}
```

Now process the stream:
```go
func (l *CompletionLexer) feed(fragment []byte, sink func(LexSpan)) []byte {
	if len(fragment) == 0 {
		return nil
	}

	for i := 0; i < len(fragment); {
		switch l.phase {
		case LexObjectStart, LexKey, LexColon, LexValue, LexAfterValue:
			// handle the shared transitions

		case LexKeyName:
			// handle KeyName

		case LexInString:
			// handle InString

		case LexDone:
			i = len(fragment)
		}
	}
	return nil
}
```

Five of the phases---`LexObjectStart`, `LexKey`, `LexColon`, `LexValue`, and
`LexAfterValue`---share one arm: whitespace advances in place; the transitions themselves are
tabulated---`lexTransitions` resolves each phase's accepted byte to the next state, with the
two side effects applied before the phase changes; any other byte means the stream is not the
envelope we promised and latches fallback from the current position:
```go
			b := fragment[i]
			if b == ' ' || b == '\t' || b == '\n' || b == '\r' {
				i++
			} else {
				next, ok := lexTransitions[l.phase][b]
				if !ok {
					return l.latch(fragment, i)
				}
				switch l.phase {
				case LexKey:
					l.keyLen = 0
				case LexValue:
					l.inEscape = false
				}
				l.phase = next
				i++
			}
```

`LexKeyName` binds the capture target when the property name closes---an unknown or duplicate
property is a schema violation and latches fallback from the key's opening quote (best
effort: a key that began in an earlier fragment, or overran the cap, clamps to the fragment
start):
```go
			// residue must start at the key's opening quote; a key that began
			// in an earlier fragment (or overran the 16-byte buffer) clamps to
			// the fragment start — best effort
			from := max(i-l.keyLen-1, 0)
			if fragment[i] == '"' {
				switch string(l.key[:l.keyLen]) {
				case "completion":
					if l.completionSeen {
						return l.latch(fragment, from) // duplicate key
					}
					l.completionSeen = true
					l.target = LexCompletion
				case "summary":
					if l.summarySeen {
						return l.latch(fragment, from) // duplicate key
					}
					l.summarySeen = true
					l.target = LexSummary
				default:
					return l.latch(fragment, from) // unknown key
				}
				l.phase = LexColon
			} else if l.keyLen == len(l.key) {
				return l.latch(fragment, from) // key byte beyond the 16-byte buffer
			} else {
				l.key[l.keyLen] = fragment[i]
				l.keyLen++
			}
			i++
```

`LexInString` is the hot path---a string still open at the end of a fragment is simply unfinished;
the next fragment continues it. A document truncated mid-string does not latch: an incomplete
document is a stalled provider, and the stream-end write still lands `completed = 0`.
```go
			spanStart := i
			closed := false
			for i < len(fragment) {
				if l.inEscape {
					l.inEscape = false
					i++
					continue
				}
				at := bytes.IndexAny(fragment[i:], "\\\"")
				if at < 0 {
					i = len(fragment)
					break
				}
				at += i
				if fragment[at] == '\\' {
					l.inEscape = true
					i = at + 1
				} else {
					sink(LexSpan{l.target, fragment[spanStart:at]})
					l.phase = LexAfterValue
					i = at + 1
					closed = true
					break
				}
			}
			if !closed && spanStart < i {
				sink(LexSpan{l.target, fragment[spanStart:i]})
			}
```

`LexDone` discards the rest of the fragment---strict providers emit nothing after the closing
brace (its arm is already in the skeleton).

One more receiver method for the type:
```go
// Latches fallback: the caller streams the returned raw remainder to the
// client, from the violating byte.
func (l *CompletionLexer) latch(fragment []byte, from int) []byte {
	l.fallback = true
	return fragment[from:]
}
```

The lexer hands its spans to the decode machinery, which we'll build in the next section.

### Incremental decoding: <code>escapeFrame()</code>

Two functions and a type finish the file. The function `pushEscape()` maps one escaped
character to its decoded form. The spans the lexer emits are raw JSON
*string bodies*: the simple escapes (`\n`, `\t`, `\"`, ...) are decoded once, here. So the database
can store decoded text directly, without any end-of-stream unescape. `\uXXXX` passes through
verbatim into the client stream and the database capture---a known limitation. Full support
would mean carrying a partial `\u` prefix across chunk boundaries for all three sinks. That is
too complicated to be worth the *rare* occurrence:
```go
func pushEscape(b byte, frame *[]byte) {
	switch b {
	case 'n':
		*frame = append(*frame, '\n')
	case 'r':
		*frame = append(*frame, '\r')
	case 't':
		*frame = append(*frame, '\t')
	case '"':
		*frame = append(*frame, '"')
	case '\\':
		*frame = append(*frame, '\\')
	case '/':
		*frame = append(*frame, '/')
	case 'b':
		*frame = append(*frame, 0x08)
	case 'f':
		*frame = append(*frame, 0x0C)
	case 'u':
		*frame = append(*frame, '\\', 'u')
	default:
		*frame = append(*frame, '\\', b)
	}
}
```

The function `escapeFrame()` is the incremental decoder shared by all three sinks---the client
stream and the completion and summary accumulators. It decodes the simple JSON escapes,
passes `\uXXXX` through verbatim, and withholds a trailing backslash across
span/chunk boundaries via `pending` — an empty span must not consume it. The decoder
consumes the escaped partner as a whole byte:
```go
func escapeFrame(span []byte, frame *[]byte, pending *bool) {
	rest := span

    // pending arm: a backslash withheld by the previous 
    // call pairs with this span's first character
	if *pending {
		// an empty span must not consume the withheld backslash
		if len(rest) > 0 {
			*pending = false
			pushEscape(rest[0], frame)
			rest = rest[1:]
		}
	}
	// handle backslash loop
}
```

The backslash loop: `bytes.IndexByte` locates each backslash, so whole runs of ordinary text
copy with a single append. Only the escape bytes are handled individually. A backslash at
the very end of the span withholds itself by setting `pending`; when no backslash is left,
the tail appends the rest verbatim and the decoder returns:
```go
	for {
		at := bytes.IndexByte(rest, '\\')
		if at < 0 {
			*frame = append(*frame, rest...)
			return
		}
		*frame = append(*frame, rest[:at]...)
		if at+1 < len(rest) {
			pushEscape(rest[at+1], frame)
			rest = rest[at+2:]
		} else {
			*pending = true
			return
		}
	}
```

Each accumulator holds its sink as one `capture`---the captured text and its withheld trailing
backslash are one concept---a lone '\\' waits for its partner, and an empty span must not consume
it. Every end-of-stream path calls `flush()`, which returns `true` only when it actually
flushed a withheld backslash. The client's stream gets a `\\` packet only if `flush()`
returns `true`. If the return value were ignored, the relay would have no way to know whether to
emit the trailing `\\`. The database captures the `\\` either way, but the client's stream must not
receive a phantom backslash on streams that never split an escape. The flush bookkeeping must run
identically on every end-of-stream path: normal end, disconnect, latch. So it is written once, in
`flush()`, instead of hand-rolled per field pair. 
```go
type capture struct {
	text    []byte
	pending bool
}

func (c *capture) push(span []byte) {
	escapeFrame(span, &c.text, &c.pending)
}

func (c *capture) flush() bool {
	if !c.pending {
		return false
	}
	c.text = append(c.text, '\\')
	c.pending = false
	return true
}
```

We're done with `structured.go`. Save and exit the file.

## <code>handlers.go</code>

Edit `handlers.go`:
```bash
server$ vi handlers.go
```

Update the imports at the top of the file and add:
```go
	"errors"
	"strings"
	"unicode/utf8"
	"unsafe"

	"github.com/mattn/go-sqlite3"
```

Two of the `recall` global constants are kept in `handlers.go` because their only consumers are here: 
```go
const (
	MAX_HISTORY_BYTES = 64_000  // replayed-window budget in JSON bytes (~16K tokens)
	MAX_EMBED_ITEM_CHARS = 4000 // caps the completion fallback in end-of-stream
                                // outcome triage
)
```

Add two new fields to `OpenAIRequest`, with their `omitempty` attributes:
```go
	MaxTokens *int     `json:"max_tokens,omitempty"`
	ResponseFormat json.RawMessage `json:"response_format,omitempty"`
```
The fields are optional (`omitempty`) allowing a request that already carries a client-supplied
`response_format` to be forwarded verbatim instead of silently dropped.

We need the `finish_reason` field in `OpenAIChoice` as
truncation signal that must reach the accumulator:
```go
	FinishReason string      `json:"finish_reason,omitempty"`
```

`OpenAIResponse` gains `model`, to be echoed to front-end when creating the
synthetic `OpenAIResponse` wrapper for structured output completion:
```go
	Model   string           `json:"model,omitempty"`
```

### <code>retrieveHistory()</code> with a floor and a budget

Compared to the `llmChat` version, the job of `retrieveHistory()` here changes in two ways:
1. retrieve only completed turns for inclusion in history, starting from the `floor` of history 
   (`scanFloor` above, which holds the oldest/smallest `turnID` to be included), and
2. bound the size of returned history by `MAX_HISTORY_BYTES`.

The function relies on the `completed` column of the `turns` table to determine if a turn
is completed. Only turns with `completed = 1` shall be included. A failed turn has `prompt`
but no `completion` in its turn. Including failed turns in history would stack consecutive 
unanswered user prompts into every payload. As with the earlier version, however, 
`retrieveHistory()` must still append the current, incomplete turn to history. To do
this the function needs to know the current turn's `turnID`. The return type of `retrieveHistory()`
also becomes a list of raw JSON values, not typed `Message`s.
We are rewriting `retrieveHistory()` completely. Remove your existing one to be replaced
by the one below.
```go
func retrieveHistory(ctx context.Context, sqlPrep *SQLStatements, appID string, minTurnID int64, currentTurnID int64) ([]json.RawMessage, error) {
	type turnSize struct {
		turnID int64
		bytes  int
	}

	// estimate sum total of qualified turns of appID

	// select qualified turns and fit buffer budget

	// retrieve qualified turns, ordered by insertion

	history := make([]json.RawMessage, 0, len(turns)*2+1)
	for _, turn := range turns {
		// append turn's messages array to history

		// re-construct assistant's completion and append to history
	}
	return history, nil
}
```

To construct the history to return, the function first estimates the sum total of the
sizes of all qualified turns. The size of a turn is computed as the sum of its `prompt`,
`reasoning`, and `completion` column sizes. Add to the top of the function:
```go
	sizeRows, err := sqlPrep.selectTurnSizes.QueryContext(ctx, appID, minTurnID, currentTurnID)
	if err != nil {
		return nil, err
	}
	defer sizeRows.Close()
	var sizes []turnSize
	for sizeRows.Next() {
		var size turnSize
		if err := sizeRows.Scan(&size.turnID, &size.bytes); err != nil {
			return nil, err
		}
		sizes = append(sizes, size)
	}
	if err := sizeRows.Err(); err != nil {
		return nil, err
	}
```

To fit the history within the `MAX_HISTORY_BYTES` budget, the function drops the oldest of the
qualified turns in turn until the what remains fits the budget or only the newest turn is left.
The newest turn will always be included even if it alone breaks the budget. When computing
*recall* above, we also set the `scanFloor` to give us history of either `MAX_RECENT_TURNS`
or `MAX_FALLBACK_TURNS` number of turns. Here we further impose that history cannot be larger
than `MAX_HISTORY_BYTES` even if that means dropping some turns within the allowed
number of turns.
```go
	total := 0
	for _, size := range sizes { total += size.bytes }
	drop := 0
	for drop+1 < len(sizes) && total > MAX_HISTORY_BYTES {
		total -= sizes[drop].bytes
		drop++
	}
```

Once the turns to be included in history is settled, we retrieve them from the `turns` table:
```go
	survivors := make([]int64, 0, len(sizes)-drop)
	for _, size := range sizes[drop:] { survivors = append(survivors, size.turnID) }
	idsJSON, err := json.Marshal(survivors)
	if err != nil {
		return nil, err
	}
	turnRows, err := sqlPrep.selectTurnsByID.QueryContext(ctx, string(idsJSON))
	if err != nil {
		return nil, err
	}
	defer turnRows.Close()
	var turns []Turn
	for turnRows.Next() {
		var turn Turn
		if err := turn.fromRow(turnRows); err != nil {
			return nil, err
		}
		turns = append(turns, turn)
	}
	if err := turnRows.Err(); err != nil {
		return nil, err
	}
```

As in the earlier version, we next create a messages array from the prompt of each turn. However, here we keep each message in `json.RawMessage` instead of 
deserialized into a `Message` type. Replace the `// append turn's messages array to history` with:
```go
		if len(turn.prompt) > 0 {
			var prompts []json.RawMessage
			if err := json.Unmarshal(turn.prompt, &prompts); err == nil {
				history = append(history, prompts...)
			}
		}
```

In the `llmChat` version, we assumed a completed turn must always have a non-empty `completion`.
It turns out some misbehaving models or misconfigured runner could have the completion sent
as `reasoning`, with empty `completion` but `finish_reason: stop`, resulting in the turn
being marked `completed = 1` in the `turns` table. The following "rescues" the alleged completion 
from reasoning. Then append to history the re-constructed `content` as `"assistant"`'s completion:
```go
		hasCompletion := turn.completion.Valid && turn.completion.String != ""
		hasReasoning := turn.reasoning.Valid && turn.reasoning.String != ""
		if hasCompletion || hasReasoning {
			content := turn.completion.String
			if hasReasoning {
				if hasCompletion {
					content = turn.reasoning.String + "\n\n" + content
				} else {
					content = turn.reasoning.String
				}
			}
			if assistant, err := json.Marshal(Message{Role: "assistant", Content: &content}); err == nil {
				history = append(history, assistant)
			}
		}
```

### <code>relaySse()</code> and the <code>SseAccumulator</code>

In addition to streaming completion tokens and accumulating them for insertion into the database,
`relaySse()` must now handle summary tokens. The completion tokens themselves now sit nested inside
a structured output JSON schema, along with the summary. The function must identify and
segregate the `completion` tokens from the `summary` tokens and handle them separately. Summary
tokens are accumulated and used to generate embedding for semantic search at the end of the stream.
Completion tokens's handling mirror how they were handle in in `llmChat`: each token is yielded 
to the front-end agent as they arrive, to preserve the streaming nature of LLM completion,
and also accumulated for insertion into the database at the end of stream.

The frontends expect its LLM completion stream to be compatible with OpenAI Chat Completion API. To
satisfy that expectation, `relaySse()` wraps each completion token extracted from its
structed-output JSON nest in a synthesized `OpenAIResponse` JSON object (`textPacket()`). The function then yields these synthesized `OpenAIResponse` packets to the frontend in an SSE
stream, as default `Message` events.

Further, LLM reasoning tokens are still arriving in the original `OpenAIResponse` form. The
function simply forward these to the frontend alongside the synthesized ones carrying completion
tokens, all the while accumulating them for insertion to the database as per the `llmChat` version.
To inform the frontends of the LLM model used, `relaySse()` also records this information from
the LLM completion and forwards it in the synthesized packets generated with `textPacket()`.

First, replace your `SseAccumulator` definition and its constructor with the ones below that
have been adapted to `relaySse()`'s new needs. `capture` and `CompletionLexer` come from
`structured.go`:
```go
type SseAccumulator struct {
	completion    capture
	summary       capture
	reasoning     []byte
	finishReason  string
	model         string
	lexer         CompletionLexer
}

func newSseAccumulator() *SseAccumulator {
    return &SseAccumulator{
        completion:    capture{text: make([]byte, 0, 8192)},
        summary:       capture{text: make([]byte, 0, 1024)},
        reasoning:     make([]byte, 0, 8192),
        lexer:         newCompletionLexer(),
    }
}
```

Add the definition of `textPacket()` to create *synthetic* (a.k.a., fake) `OpenAIResponse`:
```go
func textPacket(res *echo.Response, frame []byte, model string) {
	if len(frame) == 0 {
		return
	}
	packet := OpenAIResponse{
		Choices: []OpenAIChoice{{Delta: OpenAIDelta{Content: bytesToString(frame)}}},
		Model:   model,
	}
	b, _ := json.Marshal(packet)
	fmt.Fprintf(res, "data: %s\n\n", b)
}
```

We rewrite `relaySse()` due to handling of structured response format:
```go
func relaySse(
	response io.Reader,
	res *echo.Response,
	acc *SseAccumulator,
	isStructured bool,
) {
	reader := bufio.NewReader(response)
	var sseEvent SseEvent = SseEventMessage
	var eventName string

	lexSpan := func(span LexSpan) {
		switch span.Target {
		case LexCompletion:
			acc.completion.push(span.Data)
		case LexSummary:
			acc.summary.push(span.Data)
		}
	}

	for {
		line, readErr := reader.ReadBytes('\n')
		if readErr != nil && readErr != io.EOF {
    		if acc.completion.flush() {
    			textPacket(res, []byte("\\"), acc.model)
    			res.Flush()
    		}
    		acc.summary.flush()
    		errMsg, _ := json.Marshal(readErr.Error())
    		fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
    		res.Flush()
    		return
		}
		// a terminal chunk without a trailing newline is still a chunk: EOF
		// with a partial line processes the line, then stops below
		if readErr != nil && len(line) == 0 {
    		if acc.completion.flush() {
    			textPacket(res, []byte("\\"), acc.model)
    			res.Flush() // no data-case flush follows on the EOF path
    		}
    		acc.summary.flush()
    		return
		}

		for len(line) > 0 && (line[len(line)-1] == '\n' || line[len(line)-1] == '\r') {
			line = line[:len(line)-1]
		}

		if len(line) == 0 {
			sseEvent = SseEventMessage
			eventName = ""
			continue
		}

		splitAt := bytes.IndexByte(line, ':')
		if splitAt < 0 { continue }
		tagline := line[splitAt+1:]
		if len(tagline) > 0 && tagline[0] == ' ' { tagline = tagline[1:] }

		switch string(line[:splitAt]) {
		case "data":
			if bytes.Equal(tagline, []byte("[DONE]")) { continue }

			if sseEvent == SseEventMessage {
				// handle Message data lines
			} else {
				fmt.Fprintf(res, "event: %s\ndata: %s\n\n", eventName, tagline)
			}
			res.Flush()
		case "event":
			eventName = string(tagline)
			switch eventName {
			case "message", "Message", "MESSAGE":
				sseEvent = SseEventMessage
			default:
				sseEvent = SseEventUnknown
			}
		}
	}
}
```

Here's how we handle `Message` data lines:
```go
				var openAIResponse OpenAIResponse
				if err := json.Unmarshal(tagline, &openAIResponse); err != nil {
				    errMsg, _ := json.Marshal(err.Error())
				    fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
				} else {
					suppressTagline := false
					if openAIResponse.Model != "" {
						acc.model = openAIResponse.Model
					}
					if len(openAIResponse.Choices) > 0 {
						choice := openAIResponse.Choices[0]
						if choice.FinishReason != "" {
							// end-of-stream signal: providers send it on the final content
							// chunk or a trailing empty-delta chunk
							acc.finishReason = choice.FinishReason
						}
						delta := choice.Delta

						if isStructured && delta.Content != "" {

							// parse structured output

						} else {

							// parse non-structured output
						}
					}
					if !suppressTagline {
					    fmt.Fprintf(res, "data: %s\n\n", tagline)
					}
				}
```
The `suppressTagline` flag prevents double-forwarding of structured chunks.

We parse the structed output response using the new `SseAccumulator`, under `// parse structured output`:
```go
							suppressTagline = true
							if acc.lexer.fallback {
								// latched earlier: raw document residue — raw DB
								// capture, verbatim text packets
								acc.completion.text = append(acc.completion.text, delta.Content...)
								textPacket(res, []byte(delta.Content), acc.model)
							} else {
								mark := len(acc.completion.text)
								rest := acc.lexer.feed(stringToBytes(delta.Content), lexSpan)
								textPacket(res, acc.completion.text[mark:], acc.model)
								if rest != nil {
									if acc.completion.flush() {
										textPacket(res, []byte("\\"), acc.model)
									}
									acc.summary.flush()
									errMsg, _ := json.Marshal("structured output schema violation; passing raw text through")
									fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
									textPacket(res, rest, acc.model)
									acc.completion.text = append(acc.completion.text, rest...)
								}
							}
```

Non-structured output is parsed as in `llmChat`, adapted to the new `SseAccumulator`, 
under `// parse non-structured output`:
```go
							// the following three fields usage should be mutually exclusive
							if delta.Content != "" {
								// assemble response tokens into full completion
								acc.completion.text = append(acc.completion.text, delta.Content...)
							} else if delta.ReasoningContent != "" {
								// some models (e.g., Qwen, Deepseek) stream their reasoning
								acc.reasoning = append(acc.reasoning, delta.ReasoningContent...)
							} else if delta.Reasoning != "" {
								acc.reasoning = append(acc.reasoning, delta.Reasoning...)
							}
```
Finally we forward the completion frame if we're handling structured output, or raw text if
the structured output was malformed.

In addition to `bytesToString()`, we add another zero-copy conversion helper:
```go
func stringToBytes(s string) []byte {
	return unsafe.Slice(unsafe.StringData(s), len(s))
}
```

### <code>llmsearch()</code>

Finally, the handler itself. The handler `llmsearch()` replaces `llmchat()`. Delete the
existing `llmchat()` handler. It is no longer compatible with the new SSE stream
handling functions.
```go
func (app *AppState) llmsearch(c echo.Context) error {
	var openAIRequest OpenAIRequest
	req := c.Request()
	ctx := req.Context()

	if err := json.NewDecoder(req.Body).Decode(&openAIRequest); err != nil {
		return logClientErr(c, http.StatusBadRequest, err)
	}
	if len(openAIRequest.AppID) == 0 {
		return logClientErr(c, http.StatusUnprocessableEntity,
			fmt.Errorf("invalid appID"))
	}

	// handler only works with SSE stream
	if !openAIRequest.Stream {
		return logClientErr(c, http.StatusUnprocessableEntity,
			fmt.Errorf("stream must be true"))
	}

	// insert prompt

	// convert prompt to plaintext

	isStructured := len(openAIRequest.ResponseFormat) == 0 || bytes.Equal(openAIRequest.ResponseFormat, []byte("null"))

	response, turnErrCode, turnErr := func() (_ *http.Response, errcode int, _ error) {	
	
	    // context assembly

        // retrieve JSON schema to be used with response_format
    	if isStructured {
    		openAIRequest.ResponseFormat = app.structured
    	}

        // forward prompt to LLM runner with response_format specified
		response, err := routePrompt(c, app, &openAIRequest)
		if err != nil { return nil, http.StatusServiceUnavailable, err }
		return response, 0, nil
	}()
	
	// degrade a turn that never reached a stream
	if turnErr != nil {
		if _, err := app.sql.updateDegrade.Exec(turnID); err != nil {
			log.Printf("turn %d degrade write failed: %v", turnID, err)
		}
		return logClientErr(c, turnErrCode, turnErr)
	}
	
	// handle SSE stream

    // stream-end write

	return nil
}
```

We insert the arriving prompt to the `turns` table as we did in `llmChat`, no changes.
```go
    // save prompt to db in an atomic transaction
	cur, err := app.sql.insertTurn.ExecContext(ctx, openAIRequest.AppID, openAIRequest.Messages)
	if err != nil { return logServerErr(c, err) }
	turnID, err := cur.LastInsertId()
	if err != nil { return logServerErr(c, err)	}
```

The context we reconstruct to accompany the prompt on its way to the LLM, however, is no longer just all
the database entries belonging to the same `appID`, in chronological order. Instead, the context now
consists of a `recall` block and a `history` block as shown in [Figure 1 in the cover
page](llmVec#unified-context). The HTTP request itself will now carry a strict `response_format`.

Whereas previously we only insert the arriving prompt as a `json.RawMessage` as an SQL BLOB, we now need
to extract the user's *utterance*, converted into plain text, which we will store in the local 
variable, `prompt` (a *totum pro parte*). The extraction is capped at `MAX_RECALL_ITEM_CHARS` as required
by its users.
```go
	prompt, _ := truncateRunes(promptPlaintext(openAIRequest.Messages), MAX_RECALL_ITEM_CHARS)
```

The plaintext `prompt` is used by `recallBlock()` to perform semantic search, and
in the stream-end write in deciding whether to create embedding for this turn for semantic search at all. Add the following code under `// context assembly`:
```go
	    // create recall block with the prompt for semantic search
		recall, historyFloor, err := recallBlock(ctx, app, openAIRequest.AppID, prompt)
		if err != nil { return nil, http.StatusInternalServerError, err }

        // reconstruct history, with the current prompt appended
		history, err := retrieveHistory(ctx, app.sql, openAIRequest.AppID, historyFloor, turnID)
		if err != nil { return nil, http.StatusInternalServerError, err }

        // add recall block to the front of history, recallMessage() will set "role: system" on the message
    	if len(recall) > 0 {
    		recallJson, err := json.Marshal(recallMessage(recall))
    		if err != nil { return nil, http.StatusInternalServerError, err }
    		history = append([]json.RawMessage{recallJson}, history...)
    	}

        // attach recall+history as context+prompt to openAIRequest
    	historyJson, err := json.Marshal(history)
    	if err != nil { return nil, http.StatusInternalServerError, err }
    	openAIRequest.Messages = json.RawMessage(historyJson)
```

Once the prompt has been successfully sent to the LLM runner and a response SSE stream
returns, we set up the stream relay. Replace the `// handle SSE stream` comment with:
```go
	defer response.Body.Close()

	res := c.Response()
	res.Header().Set(echo.HeaderContentType, "text/event-stream")
	
	acc := newSseAccumulator()
	relaySse(response.Body, res, acc, isStructured)
```

### The stream-end write

When an LLM stream ends, we write to the `turns` table five things of the turn it belongs to: the
turn's reasoning, completion, summary, completed flag, and, if all went well, an embedding generated
for the turn so that it can be recalled when semantic search is performed. If the frontend's
connection dropped, e.g., due to network error, after the LLM has fully delivered its response, but
before the write has completed, we don't want to lose the exchange. Furthermore, the user may have
seen the LLM response due to streaming and thus expects to see the results when they reconnect.

To ensure that the same write happens whether the stream ends cleanly or the user drops the
connection, in which case the write must still complete, it is
run after `relaySse()` returns. `relaySse()` has
already flushed everything to the socket and the accumulator still holds the final text, albeit potentially a partial capture on a disconnect. Add to
`llmsearch()`, under `// stream-end write`, right before the `return nil` of `llmsearch()`:
```go
	completion := bytesToString(acc.completion.text)
	summary := bytesToString(acc.summary.text)
	reasoning := bytesToString(acc.reasoning)
	completed := 0
	if acc.finishReason == "stop" { completed = 1 }
	
	if err := writeTurnResult(app, turnID, completion, summary, reasoning, completed); err != nil {
	
		log.Printf("turn %d result write failed: %v", turnID, err)
		errMsg, _ := json.Marshal(err.Error())
		fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
		res.Flush()
		
	} else if completed == 1 && app.runners.Embed != nil {
	
	    // end-of-stream summary embedding

	}
```

With `response_format` set to a strict two-channel structured output, we expect to receive a summary
with every turn. Unfortunately not all models supports structured output or generates a summary
reliably for every stream. Or there could be a glitch in the returning stream. Either way, we end up
not having a summary at the end of the stream. When an expected summary does not materialize, even
though the stream has completed cleanly (`finish_reason: stop`), instead of excluding the stream
from semantic search forever, we generate a vector embedding of the turn's `completion` to be used
in semantic search. One happy consequence of this **outcome-based triage**, to decide whether
to embed the summary or the completion based on availability, is that it allows `harnessd`
to continue to work with requests that do not specify `response_format`!

Since completions can be long, especially when concatenated with reasoning from reasoning model, we
cap the text selected for embedding to `MAX_EMBED_ITEM_CHARS` (4K) characters. If a summary is
present, we prefer it for embedding over capped completion because summaries are dense record of the
turn by design, whereas a completion can be loose and wide ranging. Put the following under the `// end-of-stream summary embedding` comment above:
```go
		text := strings.TrimSpace(summary)
		if text == "" {
			if runes := utf8.RuneCountInString(completion); runes > MAX_EMBED_ITEM_CHARS {
				log.Printf("turn %d: no summary; embedding the first %d of %d runes", turnID, MAX_EMBED_ITEM_CHARS, runes)
			}
			text, _ = truncateRunes(completion, MAX_EMBED_ITEM_CHARS)
		}
		if text != "" && prompt != "" {
			app.embedWG.Add(1)
			go func() {
				defer app.embedWG.Done()
				// do the embedding
				embedTurnText(app, turnID, text)
			}()
		}
```		
If the turn has an empty prompt, or has a multi-modal prompt with no plaintext, we do not bother to
generate an embedding for the turn at all, even if it has a summary because it will be discarded
during history reconstruction--even if it were returned by semantic search. And of course, we won't
bother with embedding if we don't have access to an embedding model.

Embedding tasks still in `embedWG` will be cleaned up during graceful shutdown in `main()`.

### <code>writeTurnResult()</code> and <code>embedTurnText()</code>

`writeTurnResult()` writes four of the five things of the turn a stream belongs to: the turn's
reasoning, completion, summary, and completed flag. Each SQLite database has only one write lock. When `waloop()` runs `vector_quantize()`, it can
hold the write lock for the whole *O*(*N*) transaction, *N* being the length of the `embedding`
column. If `writeTurnResult()` experiences a write lock, it retries five times, each after
waiting SQLite `busy_timeout` (we configured to 5 secs). The write by `writeTurnResult()` itself is done on a background task (`context.Backgroun()`) so when a client's connection closes mid-write, its context will not be cancelled.
```go
func writeTurnResult(app *AppState, turnID int64, completion, summary, reasoning string, completed int) error {
	var err error
	for i := 0; i < 5; i++ {
		if _, err = app.sql.updateTurn.ExecContext(context.Background(), completion, summary, reasoning, completed, turnID); !isBusy(err) {
			return err
		}
	}
	return err
}

func isBusy(err error) bool {
	var sqliteErr sqlite3.Error
	return errors.As(err, &sqliteErr) && sqliteErr.Code == sqlite3.ErrBusy
}
```

### <code>embedTurnText()</code> and embedding concurrency

Of the five things of the turn a stream belongs to, `embedTurnText()` handles embedding generation.
If `embedTurnText()` successfully generates and inserts an embedding into the `turns` table, it will
then set the `snapshotDirty` flag. The next time the `waloop()` background task runs, if the
`snapshotDirty` flag is set, it will initiate `sqlite-vector`'s `vector_quantize()`, to
turboquant-compress the whole `embedding` column of the `turns` table for semantic search. The
`embedTurnText()` function itself runs as a background task (`context.Background()`). When a stream completed, the
front-end's HTTP request can be closed without waiting for the turn's embedding to finish. 

Embedding models, including the local one linked into `harnessd`, can only tolerate so many
concurrent requests due to resource capacity. We thus space out our requests if they come in
a burst. Queued goroutines wait on `embedSlots`.
```go
var embedSlots = make(chan struct{}, EMBED_CONCURRENCY)

func embedTurnText(app *AppState, turnID int64, text string) {
	embedSlots <- struct{}{}
	defer func() { <-embedSlots }()

	embedding, err := embedText(context.Background(), app, text)
	if err != nil {
		log.Printf("turn embedding failed for turn %d: %v", turnID, err)
		return
	}
	blob := blobFromUnit(embedding)
	if _, err := app.sql.updateEmbedding.Exec(blob, turnID); err != nil {
		log.Printf("turn embedding persist failed for turn %d: %v", turnID, err)
	} else {
		// only an embedding write dirties the TurboQuant snapshot
		app.snapshotDirty.Store(true)
	}
}
```
`blobFromUnit()` packs the unit vector little-endian, matching the extension's
own byte order. If `embedTurnText()` successfully generates and inserts an embedding into
the `turns` table, it will then set the `snapshotDirty` flag. The next time the `waloop()`
background task runs, if the `snapshotDirty` flag is set, it will initiate sqlite-vector's
`vector_quantize()`, to turboquant-compress the whole `embedding` column of the `turns`
table for semantic search. The `embedTurnText()` function itself runs as a background
goroutine. When a stream completed, the front-end's HTTP request can be closed without
waiting for the turn's embedding to finish.

If embedding fails, the turn will not be included in semantic search, but will stay in the `turns`
table and still participate in `history`, not `recall`, reconstruction, until they age out.

We're done with `handlers.go`. Save and exit the file.

## Build and test run

To build your server:
```bash
server$ go get
server$ gobuild
```
The first build now also compiles the sqlite-vector C extension. Be patient; subsequent
builds are incremental.

:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an
interpreted language. This means you **must** run `go build` **each and every time** you
made changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

Watch the startup log: with `[embed]` configured you should see the runner marked ACTIVE
and no `vector_init` failures. With the local variant configured, the first time
`harnessd` launches, it will download the model and tokenizer into the cache directory
before the server starts serving---be patient; later startups load them from the cache.
The cover spec provides instructions on [Testing `/llmsearch` and semantic
recall](llmVec#testing-llmsearch-and-semantic-recall).

## References
- [sqliteai/sqlite-vector](https://github.com/sqliteai/sqlite-vector)
- [invopop/jsonschema](https://github.com/invopop/jsonschema)
- [OpenAI: Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI: Create embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [daulet/tokenizers](https://github.com/daulet/tokenizers)
- [yalue/onnxruntime_go](https://github.com/yalue/onnxruntime_go)
- [TurboQuant: vector quantization](https://arxiv.org/abs/2504.19874)
- [Echo: high performance, extensible, minimalist Go web framework](https://echo.labstack.com/)

<hr>
Prepared by Sugih Jamin | Last updated November 12th, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
