---
layout: spec
---
# <code>Rust</code> with <code>axum</code>

### [Cover Page](llmVec)

We assume that your `harnessd` code base has all the code from the [`llmChat`](llmchat-rs)
tutorial.

## <tt>Cargo.toml</code>: add dependencies

Change to your `harnessd` folder and edit the file `Cargo.toml`:
```bash
server$ cd ~/agentic/harnessd
server$ vi Cargo.toml
```

In `Cargo.toml`, add the following lines below the existing `[dependencies]` tag:
```toml
fastembed = "7"
libsqlite3-sys = ">=0.30.1, <0.38.0" # sqlite-vector: sqlite3_auto_extension on the same libsqlite3 sqlx links
memchr = "2"
rustls = "0.23"
schemars = "1"
```
add `"rt"` feature to `tokio-util`:
```toml
tokio-util = { version = "0.7.19", features = ["io", "rt"] }
```
and **add** the `[build-dependencies]` block at the bottom of the file:
```toml
[build-dependencies]
cc = "1"
```
> `schemars` generates the JSON schema from our Rust type, so the wire schema and the parser
> cannot drift. `libsqlite3-sys` allows us to register `sqlite-vector` to `sqlx`'s existing SQLite
> instance through the `sqlite3_auto_extension` symbol `sqlx` links to. The version range pins us to
> the major versions sqlx 0.9 is compatible with.
>
> `fastembed` powers the `[embed]` runner's *local* variant: it downloads a Hugging Face
> embedding model (ONNX) on first startup and serves embeddings from an in-process ONNX Runtime
> session---no PyTorch, no API key, no external service. Its default features link `ort`, which downloads
> the ONNX Runtime binary at build time; there is nothing to install by hand.

## Compiling in the <code>sqlite-vector</code> extension

A SQLite extension is normally a shared library loaded with `loadExtension()`. That adds a run-time
search path, a deployment artifact, and a failure mode (the `.so` isn't where you think it is) to
a single-binary server. Compiling the extension into `harnessd` removes all three.

Download the
[`sqliteai/sqlite-vector`](https://github.com/sqliteai/sqlite-vector) repository and place its `src/`
and `libs/` directories under a new `sqlite-vector/` folder in your `harnessd` crate root:
```console
harnessd
    |-- build.rs
    |-- Cargo.toml
    |-- sqlite-vector
        |-- libs
        |-- src
    |-- src
```

Create the file `build.rs` in the crate root:
```bash
server$ vi build.rs
```
and put the following in the file to compile
`sqliteai/sqlite-vector` extension statically into `harnessd`.
```rs
use std::{fs, path::Path};

fn main() {
    let src = Path::new("sqlite-vector/src");
    let libs = Path::new("sqlite-vector/libs");

    let mut base = cc::Build::new();
    base.include(src).include(libs).warnings(false).flag_if_supported("-fPIC");
    for entry in fs::read_dir(src).unwrap() {
        let path = entry.unwrap().path();
        let name = path.file_name().unwrap().to_str().unwrap();
        if name.ends_with(".c") && name != "distance-avx2.c" && name != "distance-avx512.c" {
            base.file(path);
        }
    }
    base.compile("vector_base");

    for (file, isaFlags, lib) in [
        ("distance-avx2.c", &["-mavx2", "-mfma"][..], "vector_avx2"),
        (
            "distance-avx512.c",
            &["-mavx512f", "-mavx512bw", "-mavx512vl", "-mavx512dq"][..],
            "vector_avx512",
        ),
    ] {
        let mut build = cc::Build::new();
        build.include(src).include(libs).warnings(false).flag_if_supported("-fPIC").file(src.join(file));
        for flag in isaFlags {
            build.flag_if_supported(flag);
        }
        build.compile(lib);
    }

    println!("cargo:rerun-if-changed=sqlite-vector/");
}
```

## <code>main.rs</code>

Edit `src/main.rs`:
```bash
server$ vi src/main.rs
```

### Registering the sqlite-vector extension

The extern declaration of the extension's entry point sits at the top of the file, right below
the `MiMalloc` global allocator lines:
```rs
unsafe extern "C" {
    fn sqlite3_vector_init(
        db: *mut core::ffi::c_void,
        err: *mut *mut core::ffi::c_char,
        api: *const core::ffi::c_void,
    ) -> core::ffi::c_int;
}
```

Add to existing `use` blocks:
- `sqlx`: `sqlite::SqliteConnection`,
- `std`: `AtomicBool` and `Ordering`,
- `tokio`: `sync::Semaphore, time::timeout`,

Then add these lines:
```rs
use tokio_util::task::TaskTracker;
use serde_json::value::RawValue;

use runners::{EMBED_CONCURRENCY, LlmRunners};
use structured::structuredResponseFormat;

mod pensieve;
mod structured;
```

Below `HARNESS_DB_PATH` add:
```rs
// sqlite-vector TurboQuant quantization options:
const VECTOR_QUANTIZE_OPTS: &str = "qtype=TURBO,qbits=4";
```

### <code>AppState</code>

`AppState` gains the structured output JSON schema to be used as `response_format`, the `snapshotDirty` flag, and two states to keep track of embedding concurrency: 
```rs
    structured: Arc<RawValue>,
    snapshotDirty: Arc<AtomicBool>, // whether to rerun vector_quantize()
    embedPermits: Arc<Semaphore>,   // bounds the number of outstanding embeddings
    embedTasks: Arc<TaskTracker>,   // for shutdown use
```

### <code>openPool()</code> and <code>initDB()</code>: one recipe, register on connect

The use of `sqlite-vector` requires each database connection that performs vector
operations to register with `sqlite-vector` by calling `vector_init()`. We consolidate
the three *ad hoc* SQLite connection configurations in `llmChat` into a single
`openPool()` function; each pool passes its own connection options. Add it before
`initDB()`:
```rs
async fn openPool(
    options: SqliteConnectOptions,
    vectorOptions: &Option<String>,
    poolName: &'static str,
    maxConnections: u32,
    minConnections: u32,
) -> SqlitePool {
    let vectorOptions = vectorOptions.clone();
    SqlitePoolOptions::new()
        .min_connections(minConnections)
        .max_connections(maxConnections)
        .after_connect(move |conn, _meta| Box::pin(vectorInit(conn, vectorOptions.clone())))
        .idle_timeout(None) // to prevent SQL statements being evicted from cache
        .max_lifetime(None)
        .connect_with(options)
        .await
        .unwrap_or_else(|err| { eprintln!("sqlite {poolName} pool failed: {err}"); process::exit(1)})
}
```
The operator `min_connections` opens 1 connection for the write pool up front while the read pool opens on demand. The operator `after_connect` runs the per-connection sqlite-vector registration.
Running `vectorInit()` after a connection is made registers it with `sqlite-vector`.

<!-- options are present and is a no-op otherwise. That is what lets the same pools serve a deployment with the `[embed]` runner disabled. -->

Add the `vectorInit()` function `openPool()` calls to register an opened database connection
with `sqlite-vector`. Registration must be done per-connection, so every pooled connection must
successfully register before it can perform any vector operations.
```rs
async fn vectorInit(conn: &mut SqliteConnection, options: Option<String>) -> Result<(), sqlx::Error> {
    if let Some(options) = options {
        // a connection that cannot be registered must not be used:
        // recall would fail later at query time, silently
        query("SELECT vector_init('turns','embedding', ?)")
            .bind(options)
            .execute(conn).await?;
    }
    Ok(())
}
```

Then change the signature of `initDB()` to return a tuple of three `SqlitePool` and
replace the first two lines of the `SqliteConnectionOptions` configuration with:
```rs
async fn initDB(vectorOptions: Option<String>) -> (SqlitePool, SqlitePool, SqlitePool) {
    let config = SqliteConnectOptions::new()
        .filename(HARNESS_DB_PATH)
```
while keeping the rest of the configurations in the statement, starting from `.create_if_missing(false)`.

Replace the remainder of the function with the following and return all
three db pools (hence the need to change the function signature):
```rs
    // Open WAL-tuned write (1 conn), a dedicated maintenance connection,
    //  and read (4 conns) SQLite pools.
    let wdb = openPool(config.clone()
        .synchronous(SqliteSynchronous::Normal)
        .pragma("journal_size_limit", "104857600")
        .pragma("wal_autocheckpoint", "0"),
        &vectorOptions, "write", 1, 1).await;
    let waldb = openPool(config.clone()
        .synchronous(SqliteSynchronous::Normal)
        .pragma("journal_size_limit", "104857600")
        .pragma("wal_autocheckpoint", "0"),
        &vectorOptions, "wal", 1, 1).await;
    let rdb = openPool(config.read_only(true),
        &vectorOptions, "read", 4, 0).await;

    (wdb, waldb, rdb)
```
We have removed the spawning of `waloop()` in the above. We will spawn it in `main()` instead.

### <code>waloop()</code>: rebuild the TurboQuant snapshot

In addition to its tasks specified in `llmChat`, the `waloop()` function is now tasked to
run `vector_quantize()` if any entries have been added to the `embedding` column
of the `turns` table since it last ran. For this new functionality, change `waloop()`s
signature to:
```rs
async fn waloop(waldb: SqlitePool, snapshotDirty: Arc<AtomicBool>, vectorsEnabled: bool) {
```

Inside the function, immediately below the **first** `ticker.tick().await`, **before**
the `loop`, add:
```rs
    // startup rebuild is unconditional: embeddings that landed after the
    // previous process exited must enter the first snapshot; later rebuilds
    // only fire if new embedding has been added since the last run
    if vectorsEnabled {
        snapshotDirty.store(true, Ordering::Relaxed);
        rebuildVectorSnapshot(&waldb, &snapshotDirty).await;
    }
```

Followed by a nested function, `swept()`, just  before `loop`:
```rs
    // Runs one maintenance job for this tick. Jobs are best-effort: a failed
    // statement logs under its label and the loop carries on.
    async fn swept(waldb: &SqlitePool, label: &str, sql: &'static str) {
        if let Err(err) = query(sql).execute(waldb).await {
            eprintln!("{label} failed: {err}");
        }
    }
```

Inside the `loop`, immediately below the **second** `ticker.tick().await`, add:
```rs
        if vectorsEnabled {
            rebuildVectorSnapshot(&waldb, &snapshotDirty).await;
        }

        // stream-end janitor: past the grace window, completed = NULL can only
        // mean an abandoned turn, set it to completed = 0 (incomplete, not to be
        // included in semantic memory)
        swept(&waldb, "turn janitor sweep",
            "UPDATE turns SET completed = 0 WHERE completed IS NULL AND prompt_ts < unixepoch() - 600").await;
```

Replace `llmChat`'s first two `if let Err(err) = ...` blocks with the new `swept()` functions:
```rs
        // query plan analyzer optimization
        swept(&waldb, "PRAGMA optimize", "PRAGMA optimize=0x10002").await;

        // PASSIVE reuses flushed WAL blocks, file grows to high-water mark
        // PRAGMA journal_size_limit handles automatic OS file truncation
        swept(&waldb, "WAL PASSIVE checkpoint", "PRAGMA wal_checkpoint(PASSIVE)").await;
```
then replace the block inside:
```rs
        // gate incremental vacuum by actual db freelist
        match query("PRAGMA freelist_count").fetch_one(&waldb).await {
            Ok(row) => {
```
with:
```rs
                let freePages: i64 = row.get(0);
                if freePages > 6400 {
                    // 100 MB for HDD, can lower to 20 MB for SDD
                    // reclaim unused pages in batches (of 64) so as not to freeze the db
                    swept(&waldb, "PRAGMA incremental_vacuum", "PRAGMA incremental_vacuum(64)").await;
                }
```

Below `waloop()`, add the snapshot rebuild it calls. Calculating cosine distances to perform semantic search relies on reading the turboquant-compressed vectors in `sqlite-vector`'s internal
table, not the `embedding` column, so every embedding inserted to the `turns` table
must eventually be folded into `sqlite-vector`'s table. The `snapshotDirty` flag set when an embedding is written to the `turns` table. When `waloop()` sees that `snapshotDirty` is set, it calls
`vector_quantize()` to rebuild `sqlite-vector`'s internal table. Unfortunately, `vector_quantize()`
does not perform incremental updates. Instead, whenever it runs, it recompresses the whole
`embedding` column:
```rs
async fn rebuildVectorSnapshot(waldb: &SqlitePool, snapshotDirty: &AtomicBool) {
    if !snapshotDirty.swap(false, Ordering::Relaxed) {
        return;
    }
    if let Err(err) = query("SELECT vector_quantize('turns','embedding', ?)")
        .bind(VECTOR_QUANTIZE_OPTS)
        .execute(waldb).await
    {
        snapshotDirty.store(true, Ordering::Relaxed);
        eprintln!("vector_quantize failed: {err}");
    }
}
```
If `vector_quantize()` fails, the `snapshotDirty` flag is restored so that it can be
tried again the next time `waloop()` runs.

### <code>main()</code>

In `main()`, we first pin the Crypto provider and register the sqlite-vector extension with `sqlx` to make the `vector_*`  functions available for our use. 
```rs
    rustls::crypto::ring::default_provider()
        .install_default()
        .expect("rustls ring CryptoProvider");

    unsafe {
        libsqlite3_sys::sqlite3_auto_extension(Some(std::mem::transmute(
            sqlite3_vector_init as *const (),
        )));
    }
```

Then we need to instantiate and prepare the embedding runner to pass to `initDB()`.
```rs
    let runners = Arc::new(LlmRunners::new().await);
    // set the embedding runner's options:
    let vectorOptions = runners
        .embed
        .as_ref()
        .map(|embed| format!("type=FLOAT32,dimension={},distance=COSINE,normalized=1,{}",
            embed.dim(), VECTOR_QUANTIZE_OPTS));
    let vectorsEnabled = vectorOptions.is_some();
```
The embedding model was loaded into `LlmRunners` as part of its instantiation.

When `AppState` is instantiated, we set its runners to the one already constructed above.
Replace your call to `initDB()` and `AppState` instatiation with the following, which also instantiates the structured output format and the other new `AppState` fields.
```rs    
    let (wdb, waldb, rdb) = initDB(vectorOptions).await;
    
    let app = AppState {
        client: Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .read_timeout(Duration::from_secs(300)) // time out a stalled provider
            .build().unwrap(),
        runners,
        structured: Arc::from(structuredResponseFormat()),
        snapshotDirty: Arc::new(AtomicBool::new(false)),
        embedPermits: Arc::new(Semaphore::new(EMBED_CONCURRENCY)),
        embedTasks: Arc::new(TaskTracker::new()),
        wdb,
        rdb,
    };
    
    let embedTasks = app.embedTasks.clone();
```
We made a clone of the `embedTasks` tracker for use at shutdown later.

So that we can spawn `waloop()` with its two new arguments, we move its spawn point
from inside `initDB()` here:
```rs
    spawn(waloop(waldb, app.snapshotDirty.clone(), vectorsEnabled));
```

Change the `graceful_shutdown()` window to 15 seconds so that a stalled connection
won't block the process for longer (up to five minutes):
```rs
        signalNotify.graceful_shutdown(Some(Duration::from_secs(15)));
```

Now add this route to the `Router::new()` instantiation **replacing**
`/llmchat`. The `llmchat()` handler is incompatible with the new SSE stream
handling functions in this tutorial.
```rs
        .route("/llmsearch", post(handlers::llmsearch))
```

The `graceful_shutdown()` closes connections, but not pending database writes and embedding
generations currently in `embedTasks`. We close these now, with a 5-second grade period. 
Add to the end of `main()`, right before the closing brace:
```rs
    embedTasks.close();
    let _ = timeout(Duration::from_secs(5), embedTasks.wait()).await;
```

We're done with `main.rs`. Save and exit the file.

## <code>runners.rs</code>: the <code>[embed]</code> runner

Edit `src/runners.rs`:
```bash
server$ vi src/runners.rs
```

Two imports join the file's existing `use` lines:
```rs
use fastembed::{EmbeddingModel, TextEmbedding, TextInitOptions};
```
and `sync::{Arc, Mutex}` joins the `std` use.

Below `RUNNERS_CONFIG`, add the path to where `fastembed` caches its model and the number of concurrent embedding requests allowed, as not to be rejected by the model. 
```rs
const FASTEMBED_CACHE: &str = "/home/ubuntu/agentic/harnessd/fastembed-cache";
pub const EMBED_CONCURRENCY: usize = 4;
```

Once an embedding model is selected to be used with a database, it cannot be changed.
To change the embedding model would require re-embedding all existing vectors 
to the new model's vector space. The same is true for the dimensionality of a model.
It must be set at the same time the model is chosen. The choice of embedding model,
its dimensionality, and its runner must be made even before `harnessd` is run, by
uncommenting the chosen entry in the [`runners.toml`](runners.toml) configuration file. 

In `runners.rs`, to `struct RawRunners` add a new field:
```rs
    embed: Option<RawEmbed>,
```
and to `struct LlmRunners` remove `Deserialize` from its `derive` because
`EmbedRunner` cannot derive `Deserialize`, then add:
```rs
    pub embed: Option<EmbedRunner>
```

Then add the following new types:
```rs
#[derive(Deserialize)]
struct RawEmbed {
    // defaulted, local embedder doesn't set these
    #[serde(default)]
    api: String,
    #[serde(default)]
    model: String,
    local: Option<String>,
    #[serde(default)] // to tolerate bare [embed] table 
    dim: usize,
}

// to hold options for cloud or local runners
pub enum EmbedRunner {
    Cloud { api: LlmRunnerAPI, model: String, dim: usize },
    Local { dim: usize, handle: Arc<Mutex<TextEmbedding>> },
}

impl EmbedRunner {
    pub fn dim(&self) -> usize {
        match self {
            EmbedRunner::Cloud { dim, .. } | EmbedRunner::Local { dim, .. } => *dim,
        }
    }
}
```

In `impl LlmRunners`, one quick update to `iter()`, before we get to the embed machinery. `llmChat` scores each
runner with `-ln(u)`, where `u` is a uniform draw in `[0, 1)`. `random_range` can return
exactly `0.0`, and `-ln(0.0)` is `+inf`, which would pin the runner last instead of demoting
it by weight. Map the draw through `1.0 - u`, which sends `[0, 1)` onto `(0, 1]` and keeps
the score finite. In `iter()`, replace the score tuple in the `map()` with:
```rs
                (-(1.0 - randgen.random_range::<f32,_>(0.0..1.0)).ln() /
                    if runner.weight > 0.0 { runner.weight } else { 1e-9 },
                 runner)
```

Change `new()` to a `pub async fn`, because the local embedding runner loads its ONNX session 
eagerly. Add the local embedding runner **before** returning `LlmRunners` from the function:
```rs
        let embed = match rawRunners.embed.filter(|embed| embed.dim > 0) {
            Some(embed) => match embed.local.clone().filter(|local| !local.is_empty()) {
                Some(local) => {
                    if !embed.api.is_empty() || !embed.model.is_empty() {
                        println!("Embed runner local overrides api/model: both ignored");
                    }
                    loadLocalEmbed(&local, embed.dim).await
                }
                None if !embed.model.is_empty() => match apis.get(&embed.api) {
                    Some(api) => {
                        println!("Embed runner ACTIVE: {} (dim {})", embed.model, embed.dim);
                        Some(EmbedRunner::Cloud {
                            api: api.clone(),
                            model: embed.model,
                            dim: embed.dim,
                        })
                    }
                    None => {
                        println!("Embed runner INACTIVE: unknown or inactive api '{}'", embed.api);
                        None
                    }
                },
                None => None,
            },
            None => None,
        };
        if embed.is_none() {
            println!("Embed runner INACTIVE: semantic recall disabled");
        }
```
Then insert the above `embed` into the instantiation of `LlmRunners` to be returned from the function:
```rs
        LlmRunners {
            embed,
            // existing content
        }
```

The loader, `loadLocalEmbed()`, checks the configured model code against the catalog's,
mapping aliases as necessary (e.g., `Xenova/bge-small-en-v1.5`
for the canonical `BAAI/bge-small-en-v1.5`). The configured model dimension must also
match the published catalog entry. A mismatch of any of these or any dowload or load 
failure results in `"Embed runner INACTIVE"` during `harnessd` launch. Add these two
functions to your `runners.rs`, top level:
```rs
fn fastembedCatalog(modelCode: &str) -> Result<(EmbeddingModel, usize), String> {
    match modelCode {
        "BAAI/bge-small-en-v1.5" => {
            let info = TextEmbedding::get_model_info(&EmbeddingModel::BGESmallENV15)
                .map_err(|err| err.to_string())?;
            Ok((EmbeddingModel::BGESmallENV15, info.dim))
        }
        _ => Err(format!("unknown fastembed model '{modelCode}'")),
    }
}

async fn loadLocalEmbed(modelCode: &str, dim: usize) -> Option<EmbedRunner> {
    let modelCode = modelCode.to_string();
    let load = tokio::task::spawn_blocking(move || {
        fastembedCatalog(&modelCode).and_then(|(model, catalogDim)| {
            if catalogDim != dim {
                return Err(format!(
                    "dim mismatch: '{modelCode}' embeds to {catalogDim}, config declares {dim}"
                ));
            }
            TextEmbedding::try_new(
                TextInitOptions::new(model)
                    .with_cache_dir(FASTEMBED_CACHE.into())
                    .with_intra_threads(EMBED_CONCURRENCY),
            )
            .map_err(|err| err.to_string())
            .inspect(|_| println!("Embed runner ACTIVE: {modelCode} (dim {catalogDim})"))
        })
    });
    match tokio::time::timeout(std::time::Duration::from_secs(120), load).await
    {
        Ok(Ok(Ok(handle))) => Some(EmbedRunner::Local { dim, handle: Arc::new(Mutex::new(handle)) }),
        Ok(Ok(Err(err))) => {
            eprintln!("Embed runner INACTIVE: {err}");
            None
        }
        // JoinError: the blocking task itself panicked or was cancelled
        Ok(Err(err)) => {
            eprintln!("Embed runner INACTIVE: {err}");
            None
        }
        // Elapsed: the 120 s deadline fired; the blocking task is abandoned,
        // not cancelled
        Err(_) => {
            eprintln!("Embed runner INACTIVE: local embed init timed out");
            None
        }
    }
}
```

If you have not configured your [`runners.toml`](runners.toml) with the new `[embed]` section, you
can [do so now](llmVec#the-embed-runner).

## <code>pensieve.rs</code>

The retrieval subsystem lives in its own module, `pensieve.rs`. 
Create the file:
```bash
server$ vi src/pensieve.rs
```

Put the following imports at the top of the file:
```rs
use axum::http::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::{from_str, to_vec, value::{RawValue, to_raw_value}};
use sqlx::{query_as, query_scalar};
use std::{
    borrow::Cow,
    collections::HashMap,
    fmt::Write,
    net::SocketAddr,
    str::from_utf8,
    sync::atomic::{AtomicBool, Ordering},
    time::Duration,
};
use tracing::warn;

use crate::AppState;
use crate::handlers::{Message, logClientErr, logInfo};
use crate::runners::EmbedRunner;
```

The recall gate, the history floor and window size all derive from `MAX_RECENT_TURNS` alone,
so this is the only constant to change when scaling for a demo.
```rs
const MAX_RECENT_TURNS: i64 = 20;             // newest turns served verbatim from retrieveHistory,
                                              // lower it for smaller demo conversations
const MAX_FALLBACK_TURNS: i64 = 200;          // newest turns served when recall is unavailable
const MAX_VECTOR_LEG_CANDIDATES: i64 = 48;    // vector leg candidate depth before selection
const MAX_RECALL_ITEMS: usize = 24;           // hard ceiling on recall bullets
const MAX_RECALL_CHARS: usize = 16_000;       // recall block budget in display chars (~4K tokens)
pub(crate) const MAX_RECALL_ITEM_CHARS: usize = 4000;      // recalled user-utterance chars per turn
```
`MAX_VECTOR_LEG_CANDIDATES`, `MAX_RECALL_ITEMS`, and `MAX_RECALL_CHARS` are used
in hybrid-search (`llmRAG`) to fuse a keyword leg with this vector leg without
re-tuning the plumbing.

Next add the embedding response types, matching the OpenAI embeddings wire shape for
(de)serialization:
```rs
// OpenAI embeddings response: {"data": [{"embedding": [...], ...}, ...]}
#[derive(Deserialize)]
struct EmbeddingResponse {
    data: Vec<EmbeddingData>,
}

#[derive(Deserialize)]
struct EmbeddingData {
    embedding: Vec<f32>,
}
```

### <code>promptPlaintext()</code>

The user's messages of one turn are unwrapped from the prompt, stored as a BLOB in the `turns`
table, on demand. The plaintext of the messages will be derived, never stored, and included in
the recalled turn's `bullet`. The extraction is **per-message**: the messages array in the BLOB
is decoded as a list of opaque values, each message then further decoded individually. A message whose content
is a multimodal array contributes its text parts. So a malformed message skips
itself instead of erasing the whole extraction (which the all-or-nothing `Vec<Message>` decode
would do, silently):
```rs
#[derive(Deserialize)]
struct PromptMessage<'a> {
    role: Option<&'a str>,
    #[serde(borrow)]
    content: Option<&'a RawValue>,
}

#[derive(Deserialize)]
struct ContentPart {
    text: Option<String>,
}

// separator-guarded fold of "\n".join(utterances)
fn pushUtterance(out: &mut String, text: &str) {
    if text.is_empty() { return; }
    if !out.is_empty() { out.push('\n'); }
    out.push_str(text);
}

pub(crate) fn promptPlaintext(json: &str) -> String {
    let mut out = String::new();
    for message in from_str::<Vec<Box<RawValue>>>(json).unwrap_or_default() {
        let Ok(message) = from_str::<PromptMessage<'_>>(message.get()) else { continue };
        if message.role != Some("user") { continue; }
        let Some(content) = message.content else { continue };
        match content.get().as_bytes().first() {
            // string content decodes directly
            Some(b'"') => {
                if let Ok(text) = from_str::<String>(content.get()) {
                    pushUtterance(&mut out, &text);
                }
            }
            // array content (multimodal) yields its text parts
            Some(b'[') => {
                if let Ok(parts) = from_str::<Vec<ContentPart>>(content.get()) {
                    for part in parts {
                        if let Some(text) = part.text {
                            pushUtterance(&mut out, &text);
                        }
                    }
                }
            }
            _ => {}
        }
    }
    out
}
```

### <code>embedText()</code> and <code>blobFromUnit()</code>

The `embedText()` function is where the embed pipeline lives. First add the
struct and constant it uses:
```rs
#[derive(Serialize)]
struct EmbedBody<'a> {
    model: &'a str,
    input: [&'a str; 1],
}

static EMBED_LONG_INPUT_WARNED: AtomicBool = AtomicBool::new(false);

pub(crate) async fn embedText(app: &AppState, text: &str) -> Result<Vec<f32>, String> {
    let Some(embed) = app.runners.embed.as_ref() else {
        return Err("no embedding runner configured".to_string());
    };

    // handle warn-once

    let mut embedding = match embed {
        EmbedRunner::Cloud { api, model, .. } => {
            // handle cloud embed
        }
        EmbedRunner::Local { handle, .. } => {
            // handle local embed
        }
    };
    // handle accept
}
```

The warn-once latch logs a warning once if the input to be embedded is longer than what the model would accept. The local model truncates internally at ~512 tokens (approx. ~2K chars), so
the embedding and vector search still works, but only on the first 512 tokens of the text.
A cloud provider may also truncate (at ~24K chars) but could also send an HTTP 4xx error instead. Given such a
truncation warning, the only remediation is to switch to a different model that accepts longer
input for embedding. Replace `// handle warn-once` comment with:
```rs
    let input_cap = if matches!(embed, EmbedRunner::Local { .. }) { 2_000 } else { 24_000 };
    if text.chars().count() > input_cap && !EMBED_LONG_INPUT_WARNED.swap(true, Ordering::Relaxed) {
        warn!("embed input exceeds the ~{input_cap}-char embedder context; the tail is truncated or rejected by the embedder, not by this check");
    }
```
Sending input for cloud embedding:
```rs
            let mut request = app.client
                .post(&format!("{}/v1/embeddings", api.url))
                .timeout(Duration::from_secs(15))
                .json(&EmbedBody { model, input: [text] });
            if !api.key.is_empty() {
                request = request.bearer_auth(&api.key);
            }

            let response = request.send().await.map_err(|err| err.to_string())?;
            if response.status() != StatusCode::OK {
                return Err(format!("embedding runner returned {}", response.status()));
            }
            let parsed: EmbeddingResponse = response.json().await.map_err(|err| err.to_string())?;
            parsed.data.into_iter().next().ok_or("empty embedding response")?.embedding
```
or for local embedding:
```rs
            let text = text.to_string();
            let handle = handle.clone();
            tokio::time::timeout(
                Duration::from_secs(15),
                tokio::task::spawn_blocking(move || -> Result<Vec<Vec<f32>>, String> {
                    handle.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
                        .embed(vec![text], None)
                        .map_err(|err| err.to_string())
                }),
            )
            .await
            .map_err(|_| "local embed timed out".to_string())?
            .map_err(|err| err.to_string())?
            .map_err(|err| err.to_string())?
            .into_iter()
            .next()
            .ok_or("empty embedding response")?
```
Embedding fails if there's a dimension mismatch. A zero or non-finite norm (a degenerate provider
response) would rank as garbage everywhere it is used, so it is rejected and should also be treated
as failed embedding. Otherwise a unit-normalized vector is returned. Replace `// handle accept`
with: 
```rs
    if embedding.len() != embed.dim() {
        return Err(format!("embedding dim {}, expected {}", embedding.len(), embed.dim()));
    }
    let norm = embedding.iter().map(|v| *v * *v).sum::<f32>().sqrt();
    if !norm.is_finite() || norm <= 0.0 {
        return Err(format!("degenerate embedding norm {norm}"));
    }
    for v in &mut embedding { *v /= norm; }
    Ok(embedding)
```

Here's the helper function to convert unit-normalized vector to BLOB. We lose a bit of precision but the loss is immaterial for our use case (ranking under `1 - dot`):
```rs
pub(crate) fn blobFromUnit(embedding: &[f32]) -> Vec<u8> {
    let mut blob = Vec::with_capacity(embedding.len() * 4);
    for v in embedding {
        blob.extend_from_slice(&v.to_le_bytes());
    }
    blob
}
```

### <code>recallGate()</code>, <code>recallBlock()</code>, and <code>recallTurns()</code>

Have we accumulated enough turns to instigate a semantic search (*the gate*), and
if so what's the oldest turn (*the floor*) to mark the boundary between *history* and *recall*? To answer this question, we do an SQL query for at least `MAX_RECENT_TURNS`
completed turns, and determine the oldest `turnID` of them. The same query template is used to retrieve `MAX_FALLBACK_TURNS` when recall has
no result. The query retrieves only completed turn. In-flight turn and incomplete turns (e.g., cut
off due to token limit) are not counted. Staying inside `pensieve.rs`, add:
```rs
async fn recallGate(app: &AppState, appID: &str, limit: i64) -> Result<(i64, i64), sqlx::Error> {
    query_as::<_, (i64, i64)>(
        "WITH last AS (SELECT turnID, ROW_NUMBER() OVER (ORDER BY turnID DESC) AS rn \
         FROM turns WHERE appID = ? AND completed = 1 ORDER BY turnID DESC LIMIT ?) \
         SELECT COUNT(*), COALESCE(MIN(CASE WHEN rn <= ? THEN turnID END), 0) FROM last",
    )
    .bind(appID)
    .bind(limit + 1)
    .bind(limit)
    .fetch_one(&app.rdb)
    .await
}
```

The [mechanism for recall](llmVec#reconstructing-context) is embodied in the
`recallBlock()` function. It returns the recalled result and the `turnID` the furthest back in (`floor` of) history before recall. The `floor` is stored in `scanFloor` in the code.
```rs
pub(crate) async fn recallBlock(
    app: &AppState,
    clientIP: &SocketAddr,
    appID: &str,
    prompt: &str,
) -> Result<(Vec<(i64, String)>, i64), (StatusCode, String)> {
    let gate = recallGate(app, appID, MAX_RECENT_TURNS).await;

    let fallback = match gate {
        
        // handle gate failure
        
        Ok((turnCount, scanFloor)) if turnCount > MAX_RECENT_TURNS => {
            match recallTurns(app, clientIP, appID, prompt, scanFloor).await {
                // handle recall outcome
            }
        }
        // handle below-window
    };
    if !fallback { 
        // returns the empty recall with floor 0
        return Ok((Vec::new(), 0)); 
    }
    
    // no recall: return the turnID where the fallback window starts
}
```
A failed gate probe is indistinguishable from a failed SQL floor read, we simply log
the failure and serve the bounded fallback window:
```rs
        // a failed gate probe must not degrade to an unbounded window
        Err(err) => {
            logInfo(clientIP, "recall", "vector", StatusCode::INTERNAL_SERVER_ERROR,
                &format!("gate probe failed; serving the fallback window: {err}"));
            true
        }
```
A non-empty recall narrows the floor to the scan boundary. Every other miss---failed recall,
empty scan pool---keeps the bounded fallback window: an empty pool means candidates were filtered
out, not that nothing older exists:
```rs
                Ok(recall) if !recall.is_empty() => return Ok((recall, scanFloor)),
                _ => true
```
With `MAX_RECENT_TURNS` or fewer completed turns the window serves everything and the floor
stays 0:
```rs
        // 0..=MAX_RECENT_TURNS turns: the window serves everything, floor stays 0
        Ok(_) => false,
```
Every degradation serves the bounded `MAX_FALLBACK_TURNS` window and the
function determines and return the `turnID` that `retrieveHistory()` should start to retrieve the fallback turns, for a `MAX_FALLBACK_TURNS` number of them.
```rs
    recallGate(app, appID, MAX_FALLBACK_TURNS).await
        .map(|(_, floor)| (Vec::new(), floor))
        .map_err(|e| logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
```

`recallBlock()`'s positive path reduces recall to a similarity question: which completed turns
does the current prompt most resemble? `recallTurns()` is where that question is
answered---`recallBlock()` calls it to construct the list of recalled result. To do
its work, `recallTurns()` first calls `embedText()` to turn the prompt into a query vector. 
Then it calls `vectorLeg()` to perform a semantic search of the query vector.
The result of which is used to construct the `recall` list `recallBlock()` returns.
```rs
async fn recallTurns(
    app: &AppState,
    clientIP: &SocketAddr,
    appID: &str,
    prompt: &str,
    scanFloor: i64,
) -> Result<Vec<(i64, String)>, (StatusCode, String)> {
    let embedding = if app.runners.embed.is_none() {
        Vec::new()
    } else {
        match embedText(app, prompt).await {
            Ok(embedding) => embedding,
            Err(err) => {
                logInfo(clientIP, "recall", "vector", StatusCode::BAD_GATEWAY, &err);
                Vec::new()
            }
        }
    };
    if embedding.is_empty() { return Ok(Vec::new()); }

    let ids = vectorLeg(app, appID, &embedding, scanFloor).await
        .map_err(|e| logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e))?;
    if ids.is_empty() { return Ok(Vec::new()); }

    // handle hydrate and budget walk
    
    Ok(recall)
}
```

The function `vectorLeg()` scans `sqlite-vector`'s internal table of the turboquant-compressed
`embedding` column and ranks the entries by cosine distance to the prompt's query vector.
SQLite/sqlite-vector doesn't allow us to apply any filter during the semantic scan. Instead, we
filter for entries as they stream out from sqlite-vector's `vector_quantize_scan()` for those
belonging to the prompt's `appID` and older than `scanFloor` (in a lazy manner similar to Swift's
`LazySequence` or Kotlin's `Sequence` or the `map()`/`filter()` helper functions of Python or
JavaScript ES2025's `Iterator`). We return the list once we have accumulated `MAX_VECTOR_LEG_CANDIDATES`
entries. (In contrast, a list of `MAX_VECTOR_LEG_CANDIDATES` globally top ranked entries 
may not contain any belonging to `appID`.) The list returned contains only the `turnID`'s of the winning entries.
```rs
async fn vectorLeg(
    app: &AppState,
    appID: &str,
    query: &[f32],
    scanFloor: i64,
) -> Result<Vec<i64>, String> {
    let blob = blobFromUnit(query);
    query_scalar(
        "SELECT v.rowid
         FROM vector_quantize_scan('turns','embedding', ?) AS v
         JOIN turns t ON t.turnID = v.rowid
         WHERE t.appID = ? AND t.turnID < ?
         ORDER BY v.distance
         LIMIT ?",
    )
    .bind(blob)
    .bind(appID)
    .bind(scanFloor)
    .bind(MAX_VECTOR_LEG_CANDIDATES)
    .fetch_all(&app.rdb)
    .await
    .map_err(|e| e.to_string())
}
```

The list of winners returned by `vectorLeg()` is ranked by their cosine distance to the query
vector. With this list in hand, we retrieve the winners' prompts from the `turns` table by their
`turnID`s. Up to `MAX_RECALL_ITEM_CHARS` characters of each winner's prompt messages may be put into
the winner's `bullet` in the recalled list. The recall list itself has a budget of
`MAX_RECALL_CHARS` characters. Bullets fill this list in distance rank order. A bullet too large to
fit in the remaining space is skipped but smaller, lower ranking bullets can continue to fill the
remaining space. Replace the `// handle hydrate and budget walk` comment in `recallTurn()` with:
```rs
    let take = ids.len().min(MAX_RECALL_ITEMS);
    let pool = &ids[..take];
    let Ok(poolJson) = to_vec(pool) else {
        return Ok(Vec::new());
    };
    let rows = query_as::<_, (i64, Vec<u8>)>(
        "SELECT turnID, prompt FROM turns WHERE turnID IN (SELECT value FROM json_each(?))")
        .bind(poolJson)
        .fetch_all(&app.rdb)
        .await
        .map_err(|e| logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut byID: HashMap<i64, Vec<u8>> =
        rows.into_iter().map(|(turnID, snapshot)| (turnID, snapshot)).collect();
    let mut recall = Vec::new();
    let mut remaining = MAX_RECALL_CHARS;
    for id in pool {
        let Some(snapshot) = byID.remove(id) else { continue };
        let mut prompt = promptPlaintext(from_utf8(&snapshot).unwrap_or_default());
        if prompt.is_empty() { continue; }
        // cap the per-turn display text in place: one pass, no second payload
        let cost = match prompt.char_indices().nth(MAX_RECALL_ITEM_CHARS) {
            Some((cut, _)) => { prompt.truncate(cut); MAX_RECALL_ITEM_CHARS }
            None => prompt.chars().count(),
        };
        if cost > remaining { continue; }
        remaining -= cost;
        recall.push((*id, prompt));
    }
```

When `recall` comes back non-empty, `recallMessage()` injects it as a single system message ahead of the
`history`:
```rs
pub(crate) fn recallMessage(recall: &[(i64, String)]) -> Box<RawValue> {
    let mut content = String::from("Semantic search results from earlier turns in this conversation matching current prompt:\n");
    for (turnID, text) in recall {
        let _ = write!(content, "- [turn {turnID}] {text}\n");
    }
    to_raw_value(&Message {
        role: Cow::Borrowed("system"),
        content: Some(content),
    })
    .expect("recall message must serialize")
}
```

We're done with `pensieve.rs`. Save and exit the file.

## <code>structured.rs</code>

Create a new source file:
```bash
server$ vi src/structured.rs
```

As usual, add the imports first:
```rs
use memchr::{memchr, memchr2};
use schemars::{generate::SchemaSettings, JsonSchema, SchemaGenerator};
use serde_json::{json, value::{RawValue, to_raw_value}};
```

We use `schemars` to derive the JSON Schema from Rust's `CompletionSummary` type. Doing so ensures
that the two representations of the format will always stay in sync.

A JSON object is only well-formed once complete, so `serde_json` can hand you the `completion`
string only after the *whole* document has arrived---which would defeat streaming. Instead we
take advantage of OpenAI's predictable byte stream to build a lexer that honors only the simple
grammar that a `"` terminates a string only when not preceded by an unpaired backslash. This
allows us to easily recognize the transition between `completion` and `summary`, forwarding
completion tokens to the front-end immediately and accumulating summary tokens for embedding at
the end of stream.

### <code>CompletionSummary</code> and <code>structuredResponseFormat()</code>

The type the structured output `response_format` wire schema is derived from:
```rs
// schemars copies the `///` (**three** '/'s) 
// doc comment into the schema's description.
#[derive(JsonSchema)]
#[serde(deny_unknown_fields)]
#[allow(dead_code)]
pub struct CompletionSummary {
    /// The complete response text for the user.
    pub completion: String,
    /// A concise, deanaphorized summary for semantic retrieval: restate what
    /// the user asked and what was concluded, using the explicit entity and
    /// topic names that appear in the conversation. No pronouns (it, they,
    /// this, that) and no back-references — every sentence must make sense
    /// alone, as a standalone record in a vector store. Only names actually
    /// present in the conversation; no invented entities, no boilerplate
    /// framing ("The user asked about... and the assistant explained...").
    pub summary: String,
}
```
Struct declaration order already guarantees that `completion` will be generated before `summary`.
The doc comments (**three** '/'s) on the fields are emitted as the `description` fields of the
generated schema; the LLM reads them as its instructions for what belongs in each field.
`deny_unknown_fields` turns into `additionalProperties: false` field required by OpenAI. Further,
neither field is an `Option`, causing them to be converted to be `required`, as required.

The following code puts the JSON Schema `schemars` generated from `CompletionSummary` into a JSON
packet that can be sent to the LLM. The JSON packet is built once at startup and re-used with each
request. 
```rs
pub fn structuredResponseFormat() -> Box<RawValue> {
    let mut settings = SchemaSettings::default();
    settings.meta_schema = None;
    let mut schema = SchemaGenerator::new(settings).into_root_schema_for::<CompletionSummary>();
    schema.remove("title");
    to_raw_value(&json!({
        "type": "json_schema",
        "json_schema": {
            "name": "completion_summary",
            "strict": true,
            "schema": schema
        }
    }))
    .expect("completion_summary schema must serialize")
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

Add the following to `structured.rs`, below `structuredResponseFormat()`:
```rs
const LEXER_KEY_CAP: usize = 16;

#[derive(Clone, Copy, PartialEq)]
enum LexPhase {
    ObjectStart,  // expect '{'
    Key,          // expect opening '"' of a property name
    KeyName,      // capturing property-name bytes
    Colon,        // expect ':' after a property name
    Value,        // expect the value's opening '"'
    InString,     // inside a string value; target classifies spans
    AfterValue,   // expect ',' (next property) or '}' (end)
    Done,
}

#[derive(Clone, Copy, PartialEq)]
enum LexTarget {
    Completion,
    Summary,
}

pub enum LexSpan<'a> {
    Completion(&'a str),
    Summary(&'a str),
}

// Shared-transition table: each simple phase maps its accepted byte to the
// next phase; Key and Value carry a pre-assignment effect the caller runs
// before the phase assignment, everything else is None.
#[derive(Clone, Copy)]
enum Effect {
    None,        // all good, move on
    ClearKey,    // Key: empty the key buffer for the next property name
    ResetEscape, // Value: the opening quote of a fresh string is unescaped
}

// transition() returning None indicates an unmapped character, 
// a JSON syntax or schema violation.
fn transition(phase: LexPhase, b: u8) -> Option<(LexPhase, Effect)> {
    use LexPhase::*;
    Some(match (phase, b) {
        (ObjectStart, b'{') => (Key,      Effect::None),
        (Key,         b'"') => (KeyName,  Effect::ClearKey),
        (Colon,       b':') => (Value,     Effect::None),
        (Value,       b'"') => (InString,  Effect::ResetEscape),
        (AfterValue,  b',') => (Key,      Effect::None),
        (AfterValue,  b'}') => (Done,     Effect::None),
        _ => return None,
    })
}
```

Here's the finite state machine representation of the lexer:
```rs
pub struct CompletionLexer {
    phase:          LexPhase,
    target:         LexTarget,
    inEscape:       bool,
    key:            [u8; LEXER_KEY_CAP],
    keyLen:         usize,
    completionSeen: bool,
    summarySeen:    bool,
    pub fallback:   bool,
}

impl CompletionLexer {
    pub fn new() -> Self {
        Self {
            phase:          LexPhase::ObjectStart,
            target:         LexTarget::Completion,
            inEscape:       false,
            key:            [0; LEXER_KEY_CAP],
            keyLen:         0,
            completionSeen: false,
            summarySeen:    false,
            fallback:       false,
        }
    }

    // fallback triggered/latched on violation:
    fn latch<'a>(&mut self, fragment: &'a str, from: usize) -> &'a str {
        self.fallback = true;
        &fragment[from..]
    }

    // Closing quote seen, determine if it closes a "completion" or "summary"
    // key name of CompletionSummary; unknown or duplicate keys are forbidden by strict mode.
    fn classifyKey(&self) -> Option<LexTarget> {
        match &self.key[..self.keyLen] {
            b"completion" if !self.completionSeen => Some(LexTarget::Completion),
            b"summary"    if !self.summarySeen    => Some(LexTarget::Summary),
            _ => None,
        }
    }

    // process the stream feed
}
```

Now process the stream:
```rs
    pub fn feed<'a>(&mut self, fragment: &'a str, sink: &mut dyn FnMut(LexSpan<'a>)) -> Option<&'a str> {
        let bytes = fragment.as_bytes();
        if bytes.is_empty() { return None; }

        let mut i = 0usize;
        while i < bytes.len() {
            match self.phase {
                LexPhase::ObjectStart
                | LexPhase::Key
                | LexPhase::Colon
                | LexPhase::Value
                | LexPhase::AfterValue => {
                    // handle the shared transitions
                }
                
                LexPhase::KeyName => {
                    // handle KeyName
                }
                
                LexPhase::InString => {
                    // handle InString
                }
                LexPhase::Done => i = bytes.len(),
            }
        }
        None
    }

```

Five of the phases---`ObjectStart`, `Key`, `Colon`, `Value`, and `AfterValue`---share one arm:
whitespace advances in place; the transitions themselves are tabulated---`transition()` resolves
each phase's accepted byte to the next state, with the two side effects applied as pre-assignment
effects before the phase changes; any other byte means the stream is not the envelope we promised
and latches fallback from the current position:
```rs
                    match bytes[i] {
                        b' ' | b'\t' | b'\n' | b'\r' => i += 1,
                        _ => match transition(self.phase, bytes[i]) {
                            Some((next, effect)) => {
                                match effect {
                                    Effect::ClearKey    => self.keyLen = 0,
                                    Effect::ResetEscape => self.inEscape = false,
                                    Effect::None        => {}
                                }
                                self.phase = next;
                                i += 1;
                            }
                            None => return Some(self.latch(fragment, i)),
                        },
                    }
```

`KeyName` binds the capture target when the property name closes---an unknown or duplicate
property is a schema violation and latches fallback from the key's opening quote (best effort: a
key that began in an earlier fragment, or overran the cap, clamps to the fragment start):
```rs
                    // residue must start at the key's opening quote; a key that
                    // began in an earlier fragment (or overran the cap) clamps
                    // to the fragment start — best effort
                    let from = i.saturating_sub(self.keyLen + 1);
                    if bytes[i] == b'"' {
                        match self.classifyKey() {
                            Some(LexTarget::Completion) => {
                                self.completionSeen = true;
                                self.target = LexTarget::Completion;
                                self.phase = LexPhase::Colon;
                            }
                            Some(LexTarget::Summary) => {
                                self.summarySeen = true;
                                self.target = LexTarget::Summary;
                                self.phase = LexPhase::Colon;
                            }
                            None => return Some(self.latch(fragment, from)),
                        }
                    } else {
                        if self.keyLen == LEXER_KEY_CAP {
                            return Some(self.latch(fragment, from)); // oversized key
                        }
                        self.key[self.keyLen] = bytes[i];
                        self.keyLen += 1;
                    }
                    i += 1;
```

`InString` is the hot path---a string still open at the end of a fragment is simply unfinished;
the next fragment continues it. A document truncated mid-string does not latch: an incomplete
document is a stalled provider, and the guard's terminal write still lands `completed = 0`.
```rs
                    let spanStart = i;
                    let mut closed = false;
                    while i < bytes.len() {
                        if self.inEscape {
                            self.inEscape = false;
                            i += 1;
                            continue;
                        }
                        let Some(at) = memchr2(b'\\', b'"', &bytes[i..]) else { i = bytes.len(); break; };
                        let at = at + i;
                        if bytes[at] == b'\\' {
                            self.inEscape = true;
                            i = at + 1;
                        } else {
                            self.emit(spanStart, at, fragment, sink);
                            self.phase = LexPhase::AfterValue;
                            i = at + 1;
                            closed = true;
                            break;
                        }
                    }
                    if !closed {
                        self.emit(spanStart, i, fragment, sink);
                    }
```

`Done` discards the rest of the fragment---strict providers emit nothing after the closing
brace (its arm is already in the skeleton).

One helper closes the class:
```rs
    fn emit<'a>(&self, start: usize, end: usize, fragment: &'a str, sink: &mut dyn FnMut(LexSpan<'a>)) {
        if start >= end { return; }
        match self.target {
            LexTarget::Completion => sink(LexSpan::Completion(&fragment[start..end])),
            LexTarget::Summary    => sink(LexSpan::Summary(&fragment[start..end])),
        }
    }
```
The lexer hands its spans to the decode machinery, which we'll build in the next section.

### Incremental decoding: <code>pushEscaped()</code>

Two functions and a type finish the file. The function `pushEscape()` maps one escaped character to its
decoded form.  The spans the lexer emits are raw JSON
*string bodies*: the simple escapes (`\n`, `\t`, `\"`, ...) are decoded once, here. So the database
can store decoded text directly, without any end-of-stream unescape. `\uXXXX` passes through
verbatim into the client stream and the database capture---a known limitation. Full support
would mean carrying a partial `\u` prefix across chunk boundaries for all three sinks. That is
too complicated to be worth the *rare* occurrence:
```rs
fn pushEscape(b: char, out: &mut String) {
    match b {
        'n'  => out.push('\n'),
        'r'  => out.push('\r'),
        't'  => out.push('\t'),
        '"'  => out.push('"'),
        '\\' => out.push('\\'),
        '/'  => out.push('/'),
        'b'  => out.push('\u{0008}'),
        'f'  => out.push('\u{000C}'),
        'u'  => out.push_str("\\u"),
        _    => { out.push('\\'); out.push(b); }
    }
}
```

The function `pushEscaped()` is the incremental decoder shared by all three sinks---the client
stream and the completion and summary accumulators. It decodes the simple JSON escapes,
passes `\uXXXX` through verbatim, and withholds a trailing backslash across
span/chunk boundaries via `pending` — an empty span must not consume it. The decoder
consumes the escaped partner as a whole character. A malformed provider escape
followed by a multi-byte character must degrade to raw pass-through and not panic 
on a non-char-boundary slice.:
```rs
fn pushEscaped(span: &str, out: &mut String, pending: &mut bool) {
    let bytes = span.as_bytes();
    let mut i = 0usize;
    
    // handle pending
    
    // handle backslash loop
    
    // handle tail
    
}
```

The pending arm: a backslash withheld by the previous call pairs with this span's first
character:
```rs
    if *pending {
        // an empty span must not consume the withheld backslash
        if let Some(c) = span.chars().next() {
            *pending = false;
            pushEscape(c, out);
            i = c.len_utf8();
        }
    }
```

The backslash loop: `memchr` finds each backslash, so whole runs of ordinary text copy with a
single extend. Only the escape bytes are handled individually. A backslash at the very end of the
span withholds itself:
```rs
    while let Some(rel) = memchr(b'\\', &bytes[i..]) {
        let at = i + rel;
        out.push_str(&span[i..at]);
        match span[at + 1..].chars().next() {
            Some(c) => { pushEscape(c, out); i = at + 1 + c.len_utf8(); }
            None => { *pending = true; return; }
        }
    }
```

The tail appends the rest verbatim:
```rs
    out.push_str(&span[i..]);
```

Each accumulator holds its sink as one `Capture`---the captured text and its withheld trailing
backslash are one concept---a lone '\\' waits for its partner, and an empty span must not consume
it. Every end-of-stream path calls `flushPending()`, which returns `true` only when it actually
flushed a withheld backslash. The client's stream gets a `\\` packet only if `flushPending()`
returns `true`. If the return value were ignored, the relay would have no way to know whether to
emit the trailing `\\`. The database captures the `\\` either way, but the client's stream must not
receive a phantom backslash on streams that never split an escape. The flush bookkeeping must run
identically on every end-of-stream path: normal end, disconnect, latch. So it is written once, in
`flushPending()`, instead of hand-rolled per field pair. 
```rs
pub struct Capture {
    pub text: String,
    pending: bool,
}

impl Capture {
    pub fn new(capacity: usize) -> Self {
        Self { text: String::with_capacity(capacity), pending: false }
    }

    pub fn push(&mut self, span: &str) {
        pushEscaped(span, &mut self.text, &mut self.pending);
    }

    pub fn flushPending(&mut self) -> bool {
        if !self.pending { return false; }
        self.text.push('\\');
        self.pending = false;
        true
    }
}
```

We're done with `structured.rs`. Save and exit the file.

## <code>handlers.rs</code>

Edit `src/handlers.rs`:
```bash
server$ vi src/handlers.rs
```

Update the imports at the top of the file: 
- remove `use mem::take;`
- add `sqlite::SqlitePool` to `sqlx`,
- remove `sync::{Arc, Mutex}` from the `std` block and add:
```rs
use std::{
    borrow::Cow,
    mem::take,  // replace mem,
    ops::{Deref, DerefMut},
    sync::atomic::Ordering,
    // ...
};
```
- add `use serde`:
```rs
use serde::{Deserialize, Serialize};
```
- add `warn` to `tracing`.
- and add two crate after `AppState`:
```rs
use crate::pensieve::{recallBlock, recallMessage, promptPlaintext, embedText, blobFromUnit, MAX_RECALL_ITEM_CHARS};
use crate::structured::{Capture, CompletionLexer, LexSpan};
```

Two of the `recall` global constants are kept in `handlers.rs` because their only consumers are here: 
```rs
const MAX_HISTORY_BYTES: usize = 64_000;  // replayed-window budget in JSON bytes (~16K tokens)
const MAX_EMBED_ITEM_CHARS: usize = 4000; // caps the completion fallback in end-of-stream
                                          // outcome triage
```

Replace your definition of `Message`. Its `role` becomes a borrowed static string---the synthesized
roles are static literals, no allocation: 
```rs
#[derive(Serialize)]
pub struct Message {
    pub role: Cow<'static, str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
}
```

Add two new fields to `OpenAIRequest` struct, with their `serde` attributes:
```rs
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<i64>,    // was f32
    #[serde(skip_serializing_if = "Option::is_none")]
    pub response_format: Option<Box<RawValue>>,
```
The `serde` attribute allows a request that already carries a client-supplied
`response_format` to be forwarded verbatim instead of silently dropped.

Next, the delta types gain lifetimes so `serde` can borrow plain-text tokens from the SSE line buffer
instead of allocating a `String` per event; escaped fragments still allocate, via `Cow`.
**Replace** your definition of `OpenAIDelta` with:
```rs
// Borrowed delta tokens: serde_json hands plain-text fragments back as slices
// of the SSE line buffer; escaped fragments still allocate an owned Cow.
#[derive(Deserialize, Default)]
pub struct OpenAIDelta<'a> {
    #[serde(borrow)]
    pub content: Option<Cow<'a, str>>,
    #[serde(borrow)]
    pub reasoning: Option<Cow<'a, str>>,
    #[serde(borrow)]
    pub reasoning_content: Option<Cow<'a, str>>,
}
```

`OpenAIChoice` gains the lifetime and `#[serde(default)]` on `delta`. Providers may omit `delta`` on the
last chunk. Since `delta` is a required field, this would cause the whole chunk to fail deserialization,
causing us to lose the `finish_reason` field with it. We need the `finish_reason` field as truncation signal that must reach the accumulator, hence `delta` gets a default value. Replace your definition of `OpenAIChoice` with:
```rs
#[derive(Deserialize, Default)]
pub struct OpenAIChoice<'a> {
    #[serde(default)]
    pub delta: OpenAIDelta<'a>,
    #[serde(borrow)]
    pub finish_reason: Option<Cow<'a, str>>,
}
```

Replace your `OpenAIResponse` definition with:
```rs
#[derive(Deserialize, Default)]
pub struct OpenAIResponse<'a> {
    #[serde(default, borrow)]   // so as to automatically skips control messages
    pub choices: Vec<OpenAIChoice<'a>>,
    #[serde(default)]
    pub model: Option<String>,  // echoed to front-end when creating synthetic OpenAIResponse
                                // wrapper for structured output completion
}
```

`ModdedRequest` gains the borrowed default envelope, which is serialized as `response_format` only
when the client supplied none: 
```rs
#[derive(Serialize)]
pub struct ModdedRequest<'a> {
    #[serde(flatten)]
    pub openAIRequest: &'a OpenAIRequest,
    pub model: &'a str,
    #[serde(rename = "response_format", skip_serializing_if = "Option::is_none")]
    pub defaultResponseFormat: Option<&'a RawValue>,
}
```

`logInfo` and `logClientErr` become `pub(crate)`: `pensieve.rs` uses them.

`routePrompt()` takes the `response_format` envelope as a fourth parameter:
```rs
async fn routePrompt(
    app: &AppState,
    clientIP: &SocketAddr,
    openAIRequest: &OpenAIRequest,
    defaultResponseFormat: Option<&RawValue>,
) -> Result<reqwest::Response, (StatusCode, String)> {
```

Use the `defaultResponseFormat` passed in as
argument to `routePrompt()` when instantiating `ModdedRequest` as `requestBody`.
> `llmprompt()` passes `None` for the new parameter: `routePrompt(&app, &clientIP, &openAIRequest, None)`.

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
by the one below. First, add the `TurnSize` struct to help
with history sizing:
```rs
#[derive(FromRow)]
struct TurnSize {
    turnID: i64,
    bytes:  i64,
}

async fn retrieveHistory(
    app: &AppState,
    appID: &str,
    minTurnID: i64,
    currentTurnID: i64,
) -> Result<Vec<Box<RawValue>>, sqlx::Error> {

    // estimate sum total of qualified turns of appID
    
    // select qualified turns and fit buffer budget
    
    // retrieve qualified turns, ordered by insertion

    let mut history: Vec<Box<RawValue>> = Vec::with_capacity(turns.len() * 2 + 1);
    for turn in turns {    
        // append turn's messages array to history
        
        // re-construct assistant's completion and append to history
    }
    Ok(history)
}
```

To construct the history to return, the function first estimates the sum total of the
sizes of all qualified turns. The size of a turn is computed as the sum of its `prompt`,
`reasoning`, and `completion` column sizes. Add to the top of the function:
```rs
    let sizes = query_as::<_, TurnSize>(
        "SELECT turnID, length(prompt) + COALESCE(length(reasoning), 0) + COALESCE(length(completion), 0) AS bytes \
         FROM turns \
         WHERE appID = ? AND turnID >= ? AND (turnID = ? OR completed = 1) ORDER BY turnID ASC",
    )
    .bind(appID)
    .bind(minTurnID)
    .bind(currentTurnID)
    .fetch_all(&app.rdb)
    .await?;
```

To fit the history within the `MAX_HISTORY_BYTES` budget, the function drops the oldest of the
qualified turns in turn until the what remains fits the budget or only the newest turn is left.
The newest turn will always be included even if it alone breaks the budget. When computing
*recall* above, we also set the `scanFloor` to give us history of either `MAX_RECENT_TURNS`
or `MAX_FALLBACK_TURNS` number of turns. Here we further impose that history cannot be larger
than `MAX_HISTORY_BYTES` even if that means dropping some turns within the allowed
number of turns.
```rs
    let mut total: i64 = sizes.iter().map(|size| size.bytes).sum();
    let mut drop = 0usize;
    while drop + 1 < sizes.len() && total > MAX_HISTORY_BYTES as i64 {
        total -= sizes[drop].bytes;
        drop += 1;
    }
```

Once the turns to be included in history is settled, we retrieve them from the `turns` table:
```rs
    let survivors: Vec<i64> = sizes[drop..].iter().map(|size| size.turnID).collect();
    let turns = query_as::<_, Turn>(
        "SELECT turnID, prompt, reasoning, completion FROM turns \
         WHERE turnID IN (SELECT value FROM json_each(?)) ORDER BY turnID ASC",
    )
    .bind(to_string(&survivors).unwrap_or_default())
    .fetch_all(&app.rdb)
    .await?;
```

As in the earlier version, we next create a messages array from the prompt of each turn. However, here we keep each message in `RawValue` instead of 
deserialized into a `Message` type. Replace `// append turn's messages array to history` with:
```rs
        if !turn.prompt.is_empty() {
            if let Ok(prompts) = from_slice::<Vec<Box<RawValue>>>(&turn.prompt) {
                history.extend(prompts);
            }
        }
```

In the `llmChat` version, we assumed a completed turn must always have a non-empty `completion`.
It turns out some misbehaving models or misconfigured runner could have the completion sent
as `reasoning`, with empty `completion` but `finish_reason: stop`, resulting in the turn
being marked `completed = 1` in the `turns` table. The following "rescues" the alleged completion 
from reasoning. Then append to history the re-constructed `content` as `"assistant"`'s completion:
```rs
        let reasoning = turn.reasoning.filter(|reason| !reason.is_empty());
        let completion = turn.completion.filter(|completion| !completion.is_empty());
        if completion.is_some() || reasoning.is_some() {
            let content = match (reasoning, completion) {
                (Some(mut reasoning), Some(completion)) => {
                    reasoning.reserve(2 + completion.len());
                    reasoning.push_str("\n\n");
                    reasoning.push_str(&completion);
                    reasoning
                }
                (Some(text), None) | (None, Some(text)) => text,
                (None, None) => unreachable!("gated above"),
            };
            if let Ok(assistant) = to_raw_value(&Message {
                role: Cow::Borrowed("assistant"),
                content: Some(content),
            }) {
                history.push(assistant);
            }
        }
```

### <code>yieldSse()</code> and the <code>SseAccumulator</code>

In addition to streaming completion tokens and accumulating them for insertion into the database,
`yieldSse()` must now handle summary tokens. The completion tokens themselves now sit nested inside
a structured output JSON schema, along with the summary. The function must identify and
segregate the `completion` tokens from the `summary` tokens and handle them separately. Summary
tokens are accumulated and used to generate embedding for semantic search at the end of the stream.
Completion tokens's handling mirror how they were handle in in `llmChat`: each token is yielded 
to the front-end agent as they arrive, to preserve the streaming nature of LLM completion,
and also accumulated for insertion into the database at the end of stream.

The frontends expect its LLM completion stream to be compatible with OpenAI Chat Completion API. To
satisfy that expectation, `yieldSse()` wraps each completion token extracted from its
structured-output JSON nest in a synthesized `OpenAIResponse` JSON object (`TextPacket` struct below).
The function then yields these synthesized `OpenAIResponse` packets to the frontend in an SSE
stream, as default `Message` events.

Further, LLM reasoning tokens are still arriving in the original `OpenAIResponse` form. The
function simply forward these to the frontend alongside the synthesized ones carrying completion
tokens, all the while accumulating them for insertion to the database as per the `llmChat` version.
To inform the frontends of the LLM model used, `yieldSse()` also records this information from
the LLM completion and forwards it in the synthesized `TextPacket`.

First, replace your `SseAccumulator` definition and associated methods with the ones below that
have been adapted to `yieldSse()`'s new needs. Both `Capture` and `CompletionLexer` are imported
from `structured.rs`:
```rs
struct SseAccumulator {
    completion:   Capture,
    summary:      Capture,
    reasoning:    String,
    finishReason: Option<String>,
    model:        Option<String>,
    lexer:        CompletionLexer,
}

impl SseAccumulator {
    fn new() -> Self {
        Self {
            completion:   Capture::new(8192),
            summary:      Capture::new(1024),
            reasoning:    String::with_capacity(8192),
            finishReason: None,
            model:        None,
            lexer:        CompletionLexer::new(),
        }
    }
}
```

Add the definition of `TextPacket`, the *synthetic* (a.k.a., fake) `OpenAIResponse`:
```rs
#[derive(Serialize)]
struct TextPacket<'a> {
    choices: [TextPacketChoice<'a>; 1],
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<&'a str>,
}

#[derive(Serialize)]
struct TextPacketChoice<'a> {
    delta: TextPacketDelta<'a>,
}

#[derive(Serialize)]
struct TextPacketDelta<'a> {
    content: &'a str,
}

fn text_packet(text: &str, model: Option<&str>) -> Event {
    Event::default().data(
        serde_json::to_string(&TextPacket {
            choices: [TextPacketChoice { delta: TextPacketDelta { content: text } }],
            model,
        })
        .expect("str fields serialize"),
    )
}
```

With its new responsbilities, `yieldSse()` now has a new signature:
```rs
fn yieldSse(
    response: reqwest::Response,
    sseAcc: &mut SseAccumulator,
    isStructured: bool,
) -> impl Stream<Item = Event> + Send + '_ {
```

Replace the line:
```rs
        while { line.clear(); reader.read_until(b'\n', &mut line).await.unwrap_or_default() != 0 } {
```
with the following lines (1 for 14) so that any withheld escape backslash in the nested structured output completion
string is flushed first before any error is reported to the frontend:
```rs
        loop {
            line.clear();
            match reader.read_until(b'\n', &mut line).await {
                Ok(0) => break,
                Err(err) => {
                    // flush any withheld escape backslah first before the error
                    if sseAcc.completion.flushPending() {
                        yield text_packet("\\", sseAcc.model.as_deref());
                    }
                    sseAcc.summary.flushPending();
                    // yield upstream read fail as SSE error event
                    yield Event::default().event("error").data(serde_json::to_string(&format!("upstream read failed: {err}")).expect("static string serializes"));
                    break;
                }
                Ok(_) => {}
            }
            
```

The rest of the original `while` loop follows. When you get to `match from_str::<OpenAIResponse>(tagline) {`, 
replace the content of its block with the following. Be careful to retain the two `else` blocks after the `match` block.
```rs
                        Ok(openAIResponse) => {
                            if let Some(model) = openAIResponse.model.as_deref().filter(|m| !m.is_empty()) {
                                sseAcc.model = Some(model.to_string());
                            }
                            let mut rawRest: Option<&str> = None;
                            let mut latchBackslash = false;
                            let mut frame: Option<(usize, usize)> = None;

                            if let Some(choice) = openAIResponse.choices.first() {
                                let accRef = &mut *sseAcc;
                                if let Some(reason) = choice.finish_reason.as_deref() {
                                    // end-of-stream signal: providers send it on the final
                                    // content chunk or a trailing empty-delta chunk
                                    accRef.finishReason = Some(reason.to_string());
                                }

                                let deltaContent = choice.delta.content.as_deref().filter(|t| !t.is_empty());
                                if isStructured && deltaContent.is_some() {
                        
                                    // parse structured output

                                } else {

                                    // parse non-structured output
                                }
                            }
                            
                            // convey LLM completion stream to client:
                            // yield clean SSE event (key:value line)       
                                                 
                        }

                        Err(err) => {
                            yield Event::default().event("error").data(to_string(&err.to_string()).expect("static string serializes"));
                        }                            
```

We parse the structured output response using the new `SseAccumulator`, under `// parse structured output`:
```rs
                                    let token = deltaContent.unwrap();
                                    let frameStart = accRef.completion.text.len();
                                    let frameEnd;
                                    if accRef.lexer.fallback {
                                        // latched earlier: raw document residue — raw DB
                                        // capture, verbatim text packets
                                        accRef.completion.text.push_str(token);
                                        frameEnd = accRef.completion.text.len();
                                    } else {
                                        let fell = accRef.lexer.feed(token, &mut |span| match span {
                                            LexSpan::Completion(span) => accRef.completion.push(span),
                                            LexSpan::Summary(span) => accRef.summary.push(span),
                                        });
                                        frameEnd = accRef.completion.text.len();
                                        if let Some(rest) = fell {
                                            latchBackslash = accRef.completion.flushPending();
                                            accRef.summary.flushPending();
                                            accRef.completion.text.push_str(rest);
                                            rawRest = Some(rest);
                                        }
                                    }
                                    frame = Some((frameStart, frameEnd));
```

Non-structured output is parsed as in `llmChat`, adapted to the new `SseAccumulator`, 
under `// parse non-structured output`:
```rs
                                    // the following three fields usage should be mutually exclusive
                                    if let Some(token) = deltaContent {
                                        // assemble response tokens into full completion
                                        accRef.completion.text.push_str(token);
                                    } else if let Some(reason) = choice.delta.reasoning_content.as_deref() {
                                        // some models (e.g., Qwen, Deepseek) stream their reasoning
                                        accRef.reasoning.push_str(reason);
                                    } else if let Some(reason) = choice.delta.reasoning.as_deref() {
                                        accRef.reasoning.push_str(reason);
                                    }
```

Finally we yield the completion `frame` if we're handling structured output, or raw text if
the structured output was malformed. If the stream is not structured output, we yield the 
`tagline` as in `llmChat`. Add under `// yield clean SSE event (key:value line)`:
```rs
                            if let Some((start, end)) = frame {
                                let decoded = &sseAcc.completion.text[start..end];
                                if !decoded.is_empty() {
                                    yield text_packet(decoded, sseAcc.model.as_deref());
                                }
                                if let Some(rest) = rawRest {
                                    if latchBackslash {
                                        yield text_packet("\\", sseAcc.model.as_deref());
                                    }
                                    yield Event::default().event("error")
                                        .data(serde_json::to_string("structured output schema violation; passing raw text through").expect("static string serializes"));
                                    yield text_packet(rest, sseAcc.model.as_deref());
                                }
                            } else {
                                yield Event::default().data(tagline);
                            }
```

After the `loop`, still within the `stream!` block, add before the end brace of the block:
```rs
        // withheld backslash from any split escape flushes when the stream ends
        if sseAcc.completion.flushPending() {
            yield text_packet("\\", sseAcc.model.as_deref());
        }
```

### <code>llmsearch()</code>

Finally, the handler itself. The handler `llmsearch()` has the same
signature as `llmchat()`. Delete the existing `llmchat()` handler. It is no longer compatible with the new SSE stream handling functions.
```rs
pub async fn llmsearch(
    State(app): State<AppState>,
    ConnectInfo(clientIP): ConnectInfo<SocketAddr>,
    Json(mut openAIRequest): Json<OpenAIRequest>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, String)> {

    // handler only works with SSE stream
    if !openAIRequest.stream {
        return Err(logClientErr(&clientIP, StatusCode::UNPROCESSABLE_ENTITY, "stream must be true".to_string()));
    }
    
    // insert prompt

    // convert prompt to plaintext

    let isStructured = openAIRequest.response_format.is_none();
    let turn: Result<reqwest::Response, (StatusCode, String)> = async {
        
        // context assembly
        
        // retrieve JSON schema to be used with response_format
        let defaultResponseFormat = if isStructured { Some(&*app.structured) } else { None };

        // forward prompt to LLM runner with response_format specified
        routePrompt(&app, &clientIP, &openAIRequest, defaultResponseFormat).await
    }
    .await;

    // check if connection was succesful
    let response = match turn {
        Ok(response) => response,
        Err(err) => {
            // a turn that ends without a stream is not in progress, completed set from NULL to 0
            if let Err(err) = query("UPDATE turns SET completed = 0 WHERE turnID = ?")
                .bind(turnID)
                .execute(&app.wdb)
                .await
            {
                info!("turn {turnID} degrade write failed: {err}");
            }
            return Err(err);
        }
    };

    // handle SSE stream
}
```

Insert the arriving prompt to the `turns` table as we did in `llmChat`, no changes:
```rs
    // insert prompt as JSON string to db (type BLOB) in an atomic transaction
    let turnID =
        query("INSERT INTO turns (appID, prompt) VALUES (?, ?)")
            .bind(&openAIRequest.appID)
            .bind(&openAIRequest.messages.get().as_bytes())
            .execute(&app.wdb).await
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .last_insert_rowid();
```

The context we reconstruct to accompany the prompt on its way to the LLM, however, is no longer just all
the database entries belonging to the same `appID`, in chronological order. Instead, the context now
consists of a `recall` block and a `history` block as shown in [Figure 1 in the cover
page](llmVec#unified-context). The HTTP request itself will now carry a strict `response_format`.

Whereas previously we only insert the arriving prompt as a `RawValue` as an SQL BLOB, we now need
to extract the user's *utterance*, converted into plain text, which we will store in the local 
variable, `prompt` (a *totum pro parte*). The extraction is capped at `MAX_RECALL_ITEM_CHARS` as required
by its users.
```rs
    let prompt: String = promptPlaintext(openAIRequest.messages.get())
        .chars()
        .take(MAX_RECALL_ITEM_CHARS)
        .collect::<String>();
```

The plaintext `prompt` is used by `recallBlock()` to perform semantic search, and
in `StreamEndGuard` in deciding whether to create embedding for this turn for semantic search at all. Add the following code under `// context assembly`:
```rs
        // create recall block with the prompt for semantic search
        let (recall, historyFloor) = recallBlock(&app, &clientIP, &openAIRequest.appID, &prompt).await?;

        // reconstruct history, with the current prompt appended
        let mut history = retrieveHistory(&app, &openAIRequest.appID, historyFloor, turnID)
            .await
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        // add recall block to the front of history, recallMessage() will set "role: system" on the message
        if !recall.is_empty() {
            history.insert(0, recallMessage(&recall)); // one memmove of N pointers
        }
        
        // attach recall+history as context+prompt to openAIRequest
        openAIRequest.messages = to_raw_value(&history)
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to serialize history: {}", e)))?;
```

Once prompt has been successfully sent to the LLM runner and a response SSE stream returns,
we set up end-of-stream handling of database writes, which must succeed whether the stream
stops cleanly or the client disconnects. We then handle the stream, taking into account whether
the stream uses structured output, is malformed, or does not use structured output at all.
```rs
    Ok(Sse::new(stream! {
        // the guard owns the stream-end state; its Drop is the sole
        // terminal-write path for both a normal end and a mid-stream disconnect
        let mut streamEnd = StreamEndGuard::new(app, turnID, prompt);

        let sseStream = yieldSse(response, &mut streamEnd, isStructured);
        pin!(sseStream);
        while let Some(event) = sseStream.next().await {
            yield Ok(event);
        }
    }))    
```

### <code>StreamEndGuard</code>: the write survives every way the stream ends

When an LLM stream ends, we write to the `turns` table five things of the turn it belongs to: the
turn's reasoning, completion, summary, completed flag, and, if all went well, an embedding generated
for the turn so that it can be recalled when semantic search is performed. If the frontend's
connection dropped, e.g., due to network error, after the LLM has fully delivered its response, but
before the write has completed, we don't want to lose the exchange. Furthermore, the user may have
seen the LLM response due to streaming and thus expects to see the results when they reconnect.

To ensure that the same write happens whether the stream ends cleanly or the user drops the
connection, in which case the write must happen after the connection is dropped, we force the write
into the type destructor (akin to Swift's deinit or C++'s destructor, counterpart of the
constructor) code of a struct, which we name `StreamEndGuard`. The `drop()` function of the `Drop`
trait implemented by `StreamEndGuard` is exactly the code run when the type is destroyed. Since
`drop()` runs after the connection is dropped, it must own the `SseAccumulator` where the turn's
tokens are stored, necessitating the use of the optional tuple and also resulting in the idiomatic
adoption of the `DerefMut`-`Deref` pair in `StreamEndGuard`.

<details markdown=1>
  <summary>Why `Option<(…)>`?</summary>

  Why `Option<(…)>` rather than bare fields or per-field `Option`s? `drop(&mut self)` can mutate
  fields freely; but cannot take ownership of them — but the spawned task's 'static bound demands
  ownership, i.e., the payload must move by value into the spawned task. take() writes `None` into
  `self.inner` (a mutation — perfectly legal through `&mut`) and returns the old value by value.
  Ownership changes hands through the return, not through a move of the place. But `take()` needs a
  natural "empty" state to leave behind, and there's no `Default` for the tuple that `mem::replace`
  could substitute with. That leaves `Option::take()` the only option since it enables `mem::replace`
  to use `None` as the `Default`. One `Option` over the tuple keeps the guard two-phase --- intact or
  spent --- while per-field `Option`s would admit partial takes that mean nothing. The four members
  are one payload with one consumer, destructured together in `drop`.
</details>

Add `StreamEndGuard` to your `handlers.rs`:
```rs
struct StreamEndGuard {
    inner: Option<(AppState, i64, String, SseAccumulator)>,
}

impl StreamEndGuard {
    fn new(app: AppState, turnID: i64, prompt: String) -> Self {
        Self { inner: Some((app, turnID, prompt, SseAccumulator::new())) }
    }
}

impl Deref for StreamEndGuard {
    type Target = SseAccumulator;
    fn deref(&self) -> &SseAccumulator { &self.inner.as_ref().unwrap().3 }
}

impl DerefMut for StreamEndGuard {
    fn deref_mut(&mut self) -> &mut SseAccumulator { &mut self.inner.as_mut().unwrap().3 }
}

impl Drop for StreamEndGuard {
    fn drop(&mut self) {
        let Some((app, turnID, prompt, mut acc)) = self.inner.take() else { return };
        // flushes any withheld split-escape backslashes
        acc.completion.flushPending();
        acc.summary.flushPending();
        let (completion, summary, reasoning, finishReason) = (
            take(&mut acc.completion.text),
            take(&mut acc.summary.text),
            take(&mut acc.reasoning),
            acc.finishReason.take(),
        );
        let completed = i64::from(finishReason.as_deref() == Some("stop"));

        let tracker = app.embedTasks.clone();
        tracker.spawn(async move {
            if let Err(err) = writeTurnResult(&app, turnID, &completion, &summary, &reasoning, completed).await {
                info!("turn {turnID} result write failed: {err}");
            }

            if completed == 1 && app.runners.embed.is_some() {
                let text = if summary.trim().is_empty() {
                    let runes = completion.chars().count();
                    if runes > MAX_EMBED_ITEM_CHARS {
                        warn!("turn {turnID}: no summary; embedding the first {MAX_EMBED_ITEM_CHARS} of {runes} chars");
                    }
                    completion.chars().take(MAX_EMBED_ITEM_CHARS).collect()
                } else {
                    summary.trim().to_string()
                };
                if !text.is_empty() && !prompt.is_empty() {
                    embedTurnText(app, turnID, text).await;
                }
            }
        });
    }
}
```
The `drop()` function calls two functions, `writeTurnResult()` and `embedTurnText()`. 
The first writes four of the five things of the turn a stream belongs to: the
turn's reasoning, completion, summary, and completed flag. The second handles
embedding generation.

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
turn by design, whereas a completion can be loose and wide ranging. 

If the turn has an empty prompt, or has a multi-modal prompt with no plaintext, we do not bother to
generate an embedding for the turn at all, even if it has a summary because it will be discarded
during history reconstruction--even if it were returned by semantic search. And of course, we wouldn't have
bothered embedding at all if we don't have access to an embedding model.

### <code>writeTurnResult()</code>

Each SQLite database has only one write lock. When `waloop()` runs `vector_quantize()`, it can
hold the write lock for the whole *O*(*N*) transaction, *N* being the length of the `embedding`
column. If `writeTurnResult()` experiences a write lock, it retries five times, each after
waiting SQLite `busy_timeout` (we configured to 5 secs). `isBusy()` returns `true`, causing
a retry, only if the SQLite error message contains "database is locked", otherwise it's an error.
```rs
async fn writeTurnResult(
    app: &AppState,
    turnID: i64,
    completion: &str,
    summary: &str,
    reasoning: &str,
    completed: i64,
) -> Result<(), String> {
    for _attempt in 0..5 {
        match query(
            "UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?")
            .bind(completion).bind(summary).bind(reasoning).bind(completed).bind(turnID)
            .execute(&app.wdb)
            .await
        {
            Ok(_) => return Ok(()),
            Err(err) if isBusy(&err) => continue,
            Err(err) => return Err(err.to_string()),
        }
    }
    Err("turn result write busy after retries".into())
}

fn isBusy(err: &sqlx::Error) -> bool {
    matches!(err.as_database_error(), Some(db) if db.message().contains("database is locked"))
}
```

### <code>embedTurnText()</code> and embedding concurrency

Of the five things of the turn a stream belongs to, `embedTurnText()` handles embedding generation.
If `embedTurnText()` successfully generates and inserts an embedding into the `turns` table, it will
then set the `snapshotDirty` flag. The next time the `waloop()` background task runs, if the
`snapshotDirty` flag is set, it will initiate `sqlite-vector`'s `vector_quantize()`, to
turboquant-compress the whole `embedding` column of the `turns` table for semantic search. The
`embedTurnText()` function itself runs as a background task. When a stream completed, the
front-end's HTTP request can be closed without waiting for the turn's embedding to finish. 
```rs
async fn embedTurnText(app: AppState, turnID: i64, text: String) {
    let _permit = app
        .embedPermits
        .clone()
        .acquire_owned()
        .await
        .expect("embed semaphore is never closed");
    match embedText(&app, &text).await {
        Ok(embedding) => {
            let blob = blobFromUnit(&embedding);
            match query("UPDATE turns SET embedding = ? WHERE turnID = ?")
                .bind(blob)
                .bind(turnID)
                .execute(&app.wdb)
                .await
            {
                Ok(_) => app.snapshotDirty.store(true, Ordering::Relaxed),
                Err(err) => info!("turn embedding persist failed for turn {turnID}: {err}"),
            }
        }
        Err(err) => info!("turn embedding failed for turn {turnID}: {err}"),
    }
}
```
Embedding models, including the local one linked into `harnessd`, can only tolerate so many
concurrent requests due to resource capacity. We use the `embedPermits` semaphore to
cap and pace out our outstanding embedding requests if they come in
a burst. If embedding fails, the turn will not be included in semantic search, but will stay in the `turns`
table and still participate in `history`, not `recall`, reconstruction, until they age out.

We're done with `handlers.rs`. Save and exit the file.

## Build and test run

To build your server:
```bash
server$ cargo build --release
```

The first build now also compiles the sqlite-vector C extension. Be patient; subsequent builds are
incremental.

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python, which is an
interpreted language. This means you **must** run `cargo build` **each and every time** you made
changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

With `[embed]` configured you should see the runner marked ACTIVE and no
`vector_init failed` lines. With the local `fastembed` variant configured, the first time `harnessd` launches, it will download the model into the cache directory before the server starts serving---be patient; later
startups load it from the cache. The cover spec provides instructions on [Testing
`/llmsearch` and semantic recall](llmVec#testing-llmsearch-and-semantic-recall).

## References
- [schemars: JSON Schema generation from Rust types](https://grill-rs.github.io/schemars/)
- [sqliteai/sqlite-vector](https://github.com/sqliteai/sqlite-vector)
- [OpenAI: Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI: Create embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [fastembed-rs: fast local embeddings](https://github.com/Anush008/fastembed-rs)
- [memchr: SIMD string search](https://docs.rs/memchr/latest/memchr/)
- [TurboQuant: vector quantization](https://arxiv.org/abs/2504.19874)
- [async-stream](https://github.com/tokio-rs/async-stream)
- [axum sse example](https://github.com/tokio-rs/axum/blob/main/examples/sse/src/main.rs)

<hr>
Prepared by Sugih Jamin | Last updated November 11th, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
