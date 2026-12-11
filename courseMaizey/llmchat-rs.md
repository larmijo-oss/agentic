---
layout: spec
---
# <tt>Rust</tt> with <tt>axum</tt>

### [Cover Page](llmchat)
### [Back-end Page](llmchat-backend)

## <tt>Cargo.toml</tt>: add dependencies

Change to your `harnessd` folder and edit the file `Cargo.toml` 
to add the 3rd-party libraries we will be using.
```bash
server$ cd ~/agentic/harnessd
server$ vi Cargo.toml
```

In `Cargo.toml`, add the following lines below the existing `[dependencies]` tag:
```toml
async-stream = "0.3.6"
futures = "0.3.34"
sqlx = { version = "0.9.0", features = ["runtime-tokio", "sqlite"] }
tokio-util = { version = "0.7.19", features = ["io"] }
```
and **add** "stream" feature to the `reqwest` line:
```toml
reqwest = { version = "0.13.3", features = ["json", "stream"] }
```

## <tt>main.rs</tt> package

Edit `src/main.rs`:
```bash
server$ vi src/main.rs
```

First replace `use axum_server` line with:
```rs
use axum_server::{ Handle, tls_rustls::RustlsConfig };
```
then add the following imports:
```rs
use sqlx::{
    ConnectOptions, Row,
    sqlite::{SqliteConnectOptions, SqlitePool, SqlitePoolOptions, SqliteSynchronous},
    query,
};
use tokio::{
    signal::unix::{signal, SignalKind}, 
    spawn,
    time::{interval, Duration, MissedTickBehavior},
};
```
and add to the `use std::{}` block:
```rs
    str::FromStr,
```

### SQLite database setup

Add a write- and a read-pool fields to the `AppState` struct definition to make them available
to all handlers:
```rs
    wdb: SqlitePool, // write pool (max 1 conn)
    rdb: SqlitePool, // read pool
```
and, outside the struct, add the path to the `harnessd.db` SQLite database file:
```rs
const HARNESS_DB_PATH: &str = "/home/ubuntu/agentic/harnessd/harnessd.db";
```

We configure the SQLite database to deliver the performance profile of in-memory database while
respecting the hardware constraints of a 1GB-RAM `*-micro` AWS/GCP instance. Then we set up a
write-pool with at most 1 connection, to avoid contention on SQLite's file-global write lock, and a
read-pool allowing up to 4 connections.
> :point_right:**We assume that the persistent configurations of SQLite
database (`page_size = 16384`, `journal_mode = WAL`, `auto_vacuum=INCREMENTAL`) have been previously
set up using the `sqlite3` CLI tool.**:warning:

Add before your `main()` function:
```rs
async fn initDB() -> (SqlitePool, SqlitePool) { 
    // for a 1GB GCP/AWS micro instance running on bare-metal Ubuntu, no containerization.
    let config = SqliteConnectOptions::from_str(&format!("sqlite://{}", HARNESS_DB_PATH))
        .unwrap_or_else(|err| { eprintln!("bad sqlite URL: {err}"); process::exit(1) })
        .create_if_missing(false) // SQLite errors out instead of creating a db if it doesn't exist
        .busy_timeout(Duration::from_secs(5))
        .pragma("cache_size", "-32000") // 32 MB
        .pragma("mmap_size", "0")
        .pragma("temp_store", "MEMORY")
        .disable_statement_logging();

    // Open WAL-tuned write (1 conn) and read (4 conns) SQLite pools. 
    let wdb = SqlitePoolOptions::new()
        .min_connections(1)
        .max_connections(1)
        .connect_with(
            config.clone()
                .synchronous(SqliteSynchronous::Normal)
                .pragma("journal_size_limit", "104857600") // 100 MB                
                .pragma("wal_autocheckpoint", "0")
        )
        .await
        .unwrap_or_else(|err| { eprintln!("sqlite write pool failed: {err}"); process::exit(1) });

    // a dedicated maintenance connection
    let waldb = SqlitePoolOptions::new()
        .min_connections(1)
        .max_connections(1)
        .connect_with(
            config.clone()
                .synchronous(SqliteSynchronous::Normal)
                .pragma("journal_size_limit", "104857600") // 100 MB                
                .pragma("wal_autocheckpoint", "0")            
        )
        .await
        .unwrap_or_else(|err| { eprintln!("sqlite wal pool failed: {err}"); process::exit(1) });

    spawn(waloop(waldb.clone()));

    let rdb = SqlitePoolOptions::new()
        .max_connections(4)
        .connect_with(config.read_only(true))
        .await
        .unwrap_or_else(|err| { eprintln!("sqlite read pool failed: {err}"); process::exit(1) });

    (wdb, rdb)
}
```

With `wal_autocheckpoint=0` above, we need a background loop to flush the write-ahead log, which we set to run every minute. Add after `initDB()` above:
```rs
async fn waloop(waldb: SqlitePool) {
    let mut ticker = interval(Duration::from_secs(60));
    ticker.set_missed_tick_behavior(MissedTickBehavior::Skip);
    ticker.tick().await; // consume the immediate first tick
    
    loop {
        ticker.tick().await;
        
        // query plan analyzer optimization
        if let Err(err) = query("PRAGMA optimize=0x10002").execute(&waldb).await {
            eprintln!("PRAGMA optimize failed: {err}");
        }

        if let Err(err) = query("PRAGMA wal_checkpoint(PASSIVE)").execute(&waldb).await {
            // PASSIVE reuses flushed WAL blocks, file grows to high-water mark 
            // PRAGMA journal_size_limit handles automatic OS file truncation
            eprintln!("WAL PASSIVE checkpoint failed: {err}");
        }

        // gate incremental vacuum by actual db freelist
        match query("PRAGMA freelist_count").fetch_one(&waldb).await {
            Ok(row) => {
                let freePages: i32 = row.get(0);
                if freePages > 6400 {
                    // 100 MB for HDD, can lower to 20 MB for SDD
                    // reclaim unused pages in batches (of 64) so as not to freeze the db
                    if let Err(err) = query("PRAGMA incremental_vacuum(64)").execute(&waldb).await {
                        eprintln!("PRAGMA incremental_vacuum failed: {err}");
                    }
                }
            }
            Err(err) => eprintln!("Failed to read freelist_count: {err}"),
        }
    }
}
```

In `main()`, before the assignment to `app`, we initialize SQLite:
```rs
    let (wdb, rdb) = initDB().await;
```
and assign the SQLite write- and read-pool created above to `app` as part of its construction.
Add these lines after `runners: Arc::new(LlmRunners::new()),`:
```rs
        wdb: wdb.clone(),
        rdb: rdb.clone(),
```

After the assignment to `app`, add the following signal handling code to close the database automatically:
```rs
    let signalHandler = Handle::new();
    let signalNotify = signalHandler.clone();
    spawn(async move {
        let mut sigterm = signal(SignalKind::terminate()).expect("Failed to bind SIGTERM listener");
        tokio::select! {
            // wait for SIGTERM or SIGINT
            _ = tokio::signal::ctrl_c() => {}
            _ = sigterm.recv() => {}
        }
        signalNotify.graceful_shutdown(None);
    });
    
```
and assign the `signalHandler` to the server. Search for `axum_server::bind_rustls(addr, certkey)` 
and add the handle registration right after it:
```rs
    axum_server::bind_rustls(addr, certkey)
        .handle(signalHandler)
        // the rest of the code block remains the same
```
All the `signalHandler` does is to break out of the `serve` function and returns operation to `main()`. At which point, Rust automatically cancels `waloop()` and drops and closes the databases before exiting the process.

We've set up SQLite, now find the `router = Router::new()` instantiation in `main()` and add the
`/llmchat` route right after the route for `/llmprompt`: 
```rs
        .route("/llmchat", post(handlers::llmchat))
```

We're done with `main.rs`.  Save and exit the file.

### <tt>handlers.rs</tt>

Edit `src/handlers.rs`:
```bash
server$ vi src/handlers.rs
```

First modify the `use` imports at the top of the file:
- add this line **inside** the `use axum` block:
```rs
    response::sse::{Event, Sse},
```
- add these new `use` lines:
```rs
use async_stream::stream;
use futures::{ Stream, StreamExt, TryStreamExt };
use mem::take;
use sqlx::{FromRow, query, query_as};
use tokio::{
    io::{AsyncBufReadExt, BufReader},
    pin,
};
use tokio_util::io::StreamReader;
``` 
- then update the `use serde_json` and `use std` blocks to:
```rs
use serde_json::{from_slice, from_str, value::{RawValue, to_raw_value}};
use std::{convert::Infallible, io, mem, net::SocketAddr, str::from_utf8, sync::{Arc, Mutex}};
```

Next add the following field to the `OpenAIRequest` struct:
```rs
    #[serde(skip_serializing)]
    pub appID: String,
```

And add the following structures `llmchat()` will use to handle OpenAI's JSON messages.
Also add the `SseEvent` enum to help us keep track of SSE events:
```rs
#[derive(Deserialize, Default)]
pub struct OpenAIDelta {
    pub content: Option<String>,
    pub reasoning:         Option<String>,
    pub reasoning_content: Option<String>,    
}

#[derive(Deserialize, Default)]
pub struct OpenAIChoice {
    pub delta: OpenAIDelta,
}

#[derive(Deserialize, Default)]
pub struct OpenAIResponse {
    #[serde(default)]   // so as to automatically skips control messages
    pub choices: Vec<OpenAIChoice>,
}

#[derive(Debug, PartialEq, Eq)]
enum SseEvent { Message, Unknown }
```

To store the client's conversation context/history in the SQLite database, `llmchat()` first
confirms that the client has sent an `appID` to be used to tag its entries. In Rust, the `Json`
deserialization automatically checks for existence of `appID` and returns an HTTP error if it is
absent or null. With the `appID` confirmed, we insert the new prompt into our SQLite 
database, adding to the user's conversation history with the LLM. The prompt is inserted as plain-text
JSON string to facilitate keyword search in later tutorials. It is stored as type BLOB in the
SQLite database. Here's `llmchat()`. Add it to the end of file:
```rs
pub async fn llmchat(
    State(app): State<AppState>,
    ConnectInfo(clientIP): ConnectInfo<SocketAddr>,
    Json(mut openAIRequest): Json<OpenAIRequest>, // will check for appID
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, String)> {

    // save prompt as JSON string to db (type BLOB) in an atomic transaction
    //let sqlNull: Option<String> = None; // use &sqlNull in place of &appID to test SSE error event
    let turnID = query("INSERT INTO turns (appID, prompt) VALUES (?, ?)")
        .bind(&openAIRequest.appID)
        .bind(&openAIRequest.messages.get().as_bytes())
        .execute(&app.wdb).await
        .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .last_insert_rowid();

    // reconstruct openAIRequest to be sent to LLM runner--add context:
    // retrieve all messages belonging to appID and 
    // insert them as one Messages array of openAIRequest.messages
    let history = retrieveHistory(&app, &openAIRequest.appID)
        .await
        .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    openAIRequest.messages = to_raw_value(&history)    
        .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to serialize history: {}", e)))?;

    // forward prompt to LLM runner
    let response = routePrompt(&app, &clientIP, &openAIRequest).await?;

    Ok(Sse::new(stream! {

        // accumulate completion (and reasoning) tokens and forward token stream to front-end agent
        
        // after the stream ends, save the accumulated completion

    }))
}
```

We use `retrieveHistory()` to retrieve the client's conversation history chronologically, 
including the prompt just inserted, to be sent to the LLM. Recall that at the start of 
`llmchat()` we inserted each prompt as its own BLOB of JSON string. The LLM, on the other 
hand, expects to receive the full conversation history as a single, continuous JSON array.
Simply appending the raw strings of each prompt together creates back-to-back arrays,
like `[...] [...]`, which is not valid JSON. Instead, we must first deserialize
each database row into an array of `Message` objects in memory, merge (*flatten*) them into one unified
array, and then serialize that combined array back into JSON for the LLM. This is why 
the expensive deserialize/serialize round-trip is strictly necessary. Put this function
and its helper `Turn` struct **outside** `llmchat()`:
```rs
#[derive(FromRow)]
#[allow(dead_code)] // LLMTOOLS will use turnID
struct Turn {
    turnID:     i64,
    prompt:     Vec<u8>,
    reasoning:  Option<String>,
    completion: Option<String>,
}
async fn retrieveHistory(
    app: &AppState,
    appID: &str,
) -> Result<Vec<Message>, sqlx::Error> {
    // retrieve full message history by appID, ordered by insertion, 
    // push them all into one Message array and return it
    let turns = query_as::<_, Turn>(
        "SELECT turnID, prompt, reasoning, completion FROM turns WHERE appID = ? ORDER BY turnID ASC",
    )
    .bind(appID)
    .fetch_all(&app.rdb)
    .await?;

   // create Messages array from prompt messages and reasoning and completion if present
   let mut history: Vec<Message> = Vec::with_capacity(turns.len());
   for turn in turns {
       if !turn.prompt.is_empty() {
           // deserialize per-turn prompt(s) into Message array and pushed to history
           if let Ok(prompts) = from_slice::<Vec<Message>>(&turn.prompt) {
               history.extend(prompts);
           }
       }

    if let Some(completion) = turn.completion.filter(|completion| !completion.is_empty()) {
        // no tool call, push completion (and reasoning) to history
        let content = match turn.reasoning.filter(|reason| !reason.is_empty()) {
            Some(mut reasoning) => {
                // if reasoning present, prepend it to completion
                reasoning.reserve(2 + completion.len());
                reasoning.push_str("\n\n");
                reasoning.push_str(&completion);
                reasoning
            }
            None => completion,
        };
        history.push(Message {
            role: "assistant".to_string(),
            content: Some(content),                  
        });
    } // else, current turn, no assistant reply yet, not an error
    }
    Ok(history)
}
```

In `llmchat()`, after reconstructing the conversation history, we re-use `routePrompt()` from the [`llmPrompt` tutorial](llmmprompt-rs#routeprompt) to send the reconstructed prompt to the LLM. Recall
that when we added the `appID` field to the `OpenAIRequest` struct above, we attached the serde attribute, `skip_serializing`. When `routePrompt()` sends our reconstructed `OpenAIRequest`
to the LLM, serde will automatically strip away `appID` from the resulting JSON string (otherwise
the LLM will reject the request as being invalid).

Now we accumulate the completion tokens received from the LLM, while also streaming them to the front-end agent. Back in `llmchat()`, add after `// accumulate completion (and reasoning) tokens and forward token stream to front-end agent`:
```rs
        let sseAcc = Arc::new(Mutex::new(SseAccumulator::new()));
        let sseStream = yieldSse(response, Arc::clone(&sseAcc));
        pin!(sseStream);
        while let Some(event) = sseStream.next().await {
            yield Ok(event); // convey LLM completion stream to client
        }
```

Once the stream is completed, we save the accumulated completion into the database. We will retrieve this completion from the database as part of subsequent prompt's context to be sent to the LLM. Following `// after the stream ends, save the accumulated completion` comment in `llmchat()` add:
```rs
        let (completion, reasoning) = {
            let mut acc = sseAcc.lock().unwrap();
            (take(&mut acc.completion), take(&mut acc.reasoning))
        };
        if !completion.is_empty() || !reasoning.is_empty() {
            if let Err(err) = query(
                "UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?")
                .bind(&completion).bind(&reasoning).bind(&reasoning).bind(turnID)
                .execute(&app.wdb)
                .await
            {
                yield Ok(Event::default().event("error").data(err.to_string()));
            }
        }
```
If we encountered any error in the insertion above, we send an SSE error event to the client.

The function `yieldSse()` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. First we define the `SseAccumulator` helper struct and its associated factory function. Put both **outside** `llmchat()`:
```rs
struct SseAccumulator {
    completion:    String,
    reasoning:     String,
}

impl SseAccumulator {
    fn new() -> Self {
        Self {
            completion:    String::with_capacity(8192),
            reasoning:     String::with_capacity(8192),
        }
    }
}

fn yieldSse(
    response: reqwest::Response,
    sseAcc: Arc<Mutex<SseAccumulator>>,
) -> impl Stream<Item = Event> + Send {
    stream! {
        let mut line      = Vec::with_capacity(4096);
        let mut sseEvent  = SseEvent::Message;
        let mut eventName = String::new();

        let bytes_stream = response.bytes_stream()
            .map_err(|err| io::Error::new(io::ErrorKind::Other, err));
        let mut reader = BufReader::new(StreamReader::new(bytes_stream));

        while { line.clear(); reader.read_until(b'\n', &mut line).await.unwrap_or_default() != 0 } {
            // trim trailing \n\r in-place
            let len_nonl = line.iter().rposition(|&b| b != b'\n' && b != b'\r').map_or(0, |i| i + 1);
            line.truncate(len_nonl);

            // SSE events are delimited by "\n\n"
            // new SSE event, default to Message
            if line.is_empty() { sseEvent = SseEvent::Message; eventName.clear(); continue; }

            // parse SSE line
            
        }
    }
}
```
In the SSE spec, an empty line signals transition to a new SSE event. If the next line starts with
the text `event`, we're starting a new named event block, otherwise, it's a `data` line, and we
handle (save) it depending on the event it's associated with. OpenAI's `/v1/chat/completions` API
does not utilize this feature of the spec and never sends any `"event"` line. By the SSE spec, when
unspecified, `Message` is the default event name. When we detect an empty line, we reset the event
to the default `Message` event.

Each SSE line is a string; no quotation marks are used to further indicate that it is a string.
OpenAI's `/v1/chat/completions` API further requires that either `[DONE]` or a serialized JSON
object follows a `data:` tag. Replace the comment `// parse SSE line` above with:
```rs
            // parse SSE line
            let str = match from_utf8(&line) { Ok(s) => s, Err(_) => continue };
            let Some(splitAt) = str.find(':') else { continue };
            // separate out `tag: tagline` from the SSE line
            let tag = &str[..splitAt];
            let mut tagline = &str[splitAt + 1..];
            // drop the first leading space (per SSE spec)
            if tagline.starts_with(' ') { tagline = &tagline[1..]; }

            // "tag" can only be "data" or "event"
            if tag == "data" {

                // handle data line
                
            } else if tag == "event" {
                eventName.push_str(tagline);
                sseEvent = match &eventName as &str {
                    "message" | "Message" | "MESSAGE" => SseEvent::Message,
                    _ => SseEvent::Unknown,
                };
            }

```

If the line carries OpenAI's `[DONE]` notification, we simply drop it. The front-end correctly handles SSE stream as specified, without the `[DONE]` notification.
Line carrying non-`Message` SSE event is forwarded verbatim to user and also stored in the database.
Replace `// handle data line` with: 
```rs
                // OpenAI's `/v1/chat/completions` uses "data: [DONE]"
                // to indicate end of stream                
                if tagline == "[DONE]" { continue; }
                
                // multiple data lines can belong to the same event
                if sseEvent == SseEvent::Message {

                    // handle Message (default) data line
                    
                } else {
                    // silent passthrough non-Message events, should not happen with 
                    // /v1/chat/completions API; support for other APIs will likely 
                    // require more extensive support for non-Message events.
                    yield Event::default().event(&eventName).data(tagline);
                }
                 
```

If the data line belongs to a `Message` (default) event, we convert it into an `OpenAIResponse`
type, accumulate the token carried by the message into a `completion` variable and yield clean SSE
(key:value) line to the front-end agent. Replace the comment, `// handle Message (default) data line` with:
```rs
                    // OpenAI's `/v1/chat/completions` API requires that
                    // a serialized JSON object follows a `data:` tag.
                    match from_str::<OpenAIResponse>(tagline) {
                        Ok(openAIResponse) => {
                            // OpenAI defaults to generating only one completion choice 
                            // when the 'n' parameter is not included in OpenAIRequest
                            if let Some(choice) = openAIResponse.choices.first() {
                                let mut acc = sseAcc.lock().unwrap();
                                // the following three fields usage should be mutually exclusive     
                                if let Some(token) = choice.delta.content.as_deref() {
                                    // assemble response tokens into full completion
                                    acc.completion.push_str(&token);
                                } else if let Some(reason) = choice.delta.reasoning_content.as_deref() {
                                    // some models (e.g., Qwen, Deepseek) stream their reasoning
                                    acc.reasoning.push_str(&reason);
                                } else if let Some(reason) = choice.delta.reasoning.as_deref() {
                                    acc.reasoning.push_str(&reason);
                                }
                            }
                            // convey LLM completion stream to client:
                            // yield clean SSE event (key:value line)
                            yield Event::default().data(tagline);
                        }
                        Err(err) => {
                            yield Event::default().event("error").data(err.to_string());
                        }
                    }
                    
```                    

<details markdown="1">
  <summary>Generator in Rust</summary>

The `yield` used in this solution is customized to the `async-stream` crate and works only within this crate.
Fully functional `generator`, and its ``yield` operator, is still unstable in Rust. There's a new `AsyncIterator` trait being worked on for the standard library to replace the `Stream` trait in the `futures` crate.

References:
- [async_iterator](https://rust-lang.github.io/rfcs/2996-async-iterator.html)
- [gen_blocks](https://rust-lang.github.io/rfcs/3513-gen-blocks.html)
- [The AsyncIterator interface](https://without.boats/blog/async-iterator/)
- [Generators](https://without.boats/blog/generators/)
</details>

We're done with `handlers.rs`.  Save and exit the file.

## Build and test run

To build your server:
```bash
server$ cargo build --release
```

As before, it will take some time to download and build all the 3rd-party crates. Be patient.

<details markdown="1">
  <summary>Linking error with <tt>cargo build</tt>?</summary>

  When running `cargo build --release`, if you see:
  ```bash
  error: linking with cc failed: exit status: 1
  note: collect2: fatal error: ld terminated with signal 9 [Killed]
  ```
  below a long list of object files, try running `cargo build --release` **again**. It usually works the second time around, when it will have less remaining linking to do. If the error persisted, please talk to the teaching staff.
</details><br/>

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python, which is an interpreted language.  This means you **must** run `cargo build` **each and every time** you made changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover back-end spec provides instructions on [Testing `llmChat` API and SSE error handling](llmchat-backend#testing-llmchat-api-and-sse-error-handling).

## References
- [Streaming in Rust](https://blog.stackademic.com/streaming-in-rust-4155c7063eb6)
- [async-stream](https://github.com/tokio-rs/async-stream)
    -[try_stream! example](https://github.com/tokio-rs/axum/discussions/1670#discussioncomment-4941471)
- [axum sse example](https://github.com/tokio-rs/axum/blob/main/examples/sse/src/main.rs)
- [axum stream reqwest response example](https://github.com/tokio-rs/axum/blob/main/examples/reqwest-response/src/main.rs)
    - [Optimal way to proxy large files through axum using reqwest](https://github.com/tokio-rs/axum/discussions/1821#discussioncomment-5224560)
- [Using Regex with Rust language](https://medium.com/coderhack-com/an-in-depth-guide-to-regex-in-rust-2158220607f2)

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, and Sugih Jamin | Last updated August 29th, 2026
