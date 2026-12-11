---
layout: spec
---
# <tt>Rust</tt> with <tt>axum</tt>

### [Cover Page](llmprompt)
### [Back-end Page](llmprompt-backend)

## Install <tt>Rust</tt>

`ssh` to your server and install Rust:
```bash
server$ sudo apt install gcc -U       # cargo depends on gcc's linker
server$ curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
server$ hash -r
server$ rustup update
```
If you see:
```bash
rustup: Command not found.
```
and you need help updating your `PATH` shell environment variable, please see a teaching staff.

The command `rustup update` is also how you can subsequently update your installation of Rust to a
new version.

## <tt>Cargo.toml</tt>: add dependencies

First create and change into a directory where you want to keep your `harnessd` package:
```bash
server$ cd ~/agentic
server$ cargo new harnessd
# output:
     Created binary (application) `harnessd` package   
```

This will create the `~/agentic/harnessd/` directory for you. Change to this directory and edit the
file `Cargo.toml` to list all the 3rd-party libraries (`crates` in Rust-speak) we will be using.
```bash
server$ cd harnessd
server$ vi Cargo.toml
```

In `Cargo.toml`, add the following below the `[dependencies]` tag:
```toml
axum = { version = "0.8.9", features = ["macros"] }
axum-server = { version = "0.8.0", features = ["tls-rustls"] }
mimalloc = { version = "0.1.52" }
rand = "0.10.1"
reqwest = { version = "0.13.4", features = ["json"] }
serde = { version = "1.0.229", features = ["derive"] }
serde_json = "1.0.145"
tokio = { version = "1.51.3", features = ["full"] }
toml = "0.8"
tower-http = { version = "0.7.0", features = ["normalize-path", "trace"] }
tower-layer = "0.3.3"
tracing = "0.1.43"
tracing-subscriber = { version = "0.3.23", features = ["env-filter"] }

[profile.release]
strip = true
```

<details markdown="1">
  <summary>update</summary>

  To see outdated crates and update all crates to the latest compatible version:
  ```bash
  server$ cargo outdated --root-deps-only
  server$ cargo update
  ```
</details>

## <tt>main.rs</tt>

In `~/agentic/harnessd/src/` the file `main.rs` has also been created for you. Edit the file:
```bash
server$ vi src/main.rs
```
and **replace** all existing lines in `main.rs` with the server and URL routing code below,
starting with the following `use` lines::
```rs
#![allow(non_snake_case)]

use mimalloc::MiMalloc;
#[global_allocator]
static GLOBAL: MiMalloc = MiMalloc;
// `Mimalloc` uses memory more efficiently and supports higher concurrency than 
// either the Linux malloc or jemalloc, especially for harness architecture workloads. 

use axum::{
    Router, ServiceExt,
    extract::Request,
    routing::post,
};
use axum_server::tls_rustls::RustlsConfig;
use reqwest::Client;
use std::{ net::SocketAddr, process, sync::Arc };
use tower_http::{
    normalize_path::NormalizePathLayer,
    trace::{ DefaultMakeSpan, DefaultOnFailure, TraceLayer },
};
use tower_layer::Layer;
use tracing::Level;

use runners::LlmRunners;

mod handlers;
mod runners;

```
After listing all our imports, we export our modules `handlers` and `runners`, which we will define
later.

We create a `struct` to hold state(s) that we want to pass to each API handler. For 
`llmprompt`, we pass to its handler an instantiation of the `reqwest` 
client, with which we will initiate a connection to the LLM runner, and the list of LLM runners.
```rs
#[derive(Clone)]
pub struct AppState {
    client: Client,
    runners: Arc<LlmRunners>,
}

```
<!-- The `FromRef` macro creates a &ldquo;getter&rdquo; for each of the structure's field that
allows the field to be passed as axum's `State`. -->

Create the following `main()` function and enable logging (`tracing`):
```rs
#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_level(false)
        .with_target(false)
        .compact()
        .init();

    // global states
}
```
We create an `AppState` struct to hold states all API handlers need to access. For this tutorial,
the handlers only need to access our list of potential LLM runners, and the HTTP client to use to communicate with the LLMs. We instantiate a single `reqwest::Client` to connect to the LLM runner.
Replace the `// global states` comment with the following lines:
```rs
    // Create HTTP client to connect to LLM runner and LLM runner selector
    let app = AppState {
        client: Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .build().unwrap(),
        runners: Arc::new(LlmRunners::new()),
    };

    // API end-point router
    
```
Continuing **inside** the `main()` function, we next create a *routing table*, in the form of a
`Router` structure, to hold the URL routing information needed by <tt>axum_server</tt>. We define
the route to serve the HTTP POST request with URL endpoint `/llmprompt`. We route the endpoint to
the `llmprompt()` function. Since we only allow HTTP POST requests for the `/llmprompt` endpoint, we
pass the `llmprompt()` handler to `post()`. We enable the tracing middleware and pass the `app`
instantiated above to each API handler. Replace `// API end-point router`:
```rs
    let router = Router::new()
        .route("/llmprompt", post(handlers::llmprompt))
        .layer(
            // must be after all handlers to be traced
            TraceLayer::new_for_http()
                .make_span_with(DefaultMakeSpan::new().level(Level::INFO))
                .on_failure(DefaultOnFailure::new().level(Level::INFO)),
        )
        .with_state(app);       

    // launch HTTPS server with cert and key
    
```
The function `llmprompt()` will be implemented in `handlers.rs` later.

For now, staying in `main.rs`, in the `main()` function, set up the `axum_server`:
- assign it the `harnessd` certificate and key you created earlier,
- bind it to the wildcard IP address (`0.0.0.0`, equivalent to `any`) and 
  the default HTTPS port (443), and
- wrap the `router` instance above with a layer to automatically reroute any URL
  specified with a trailing '/' to one without a trailing '/'; for example 
  `https://YOUR_SERVER_IP/lllmprompt/` will be rerouted to `https://YOUR_SERVER_IP/llmprompt`,
- launch (`serve()`) with the so-wrapped `router`.
Replace `// launch HTTPS server with cert and key`:
```rs
    // certificate and private key used with HTTPS
    let certkey = RustlsConfig::from_pem_file(
        "/home/ubuntu/agentic/harnessd.crt",
        "/home/ubuntu/agentic/harnessd.key",
    )
    .await
    .map_err(|err| { eprintln!("{:?}", err); process::exit(1) })
    .unwrap();

    // bind HTTPS server to wildcard IP address and default port number:
    let addr = SocketAddr::from(([0, 0, 0, 0], 443));
    tracing::info!("harnessd on https://{}", addr);
    // run the HTTPS server
    axum_server::bind_rustls(addr, certkey)
        .serve(
            ServiceExt::<Request>::into_make_service_with_connect_info::<SocketAddr>(
                NormalizePathLayer::trim_trailing_slash().layer(router),
            ),
        )
        .await
        .map_err(|err| { eprintln!("{:?}", err); process::exit(1) })
        .unwrap();

```

We're done with `main.rs`.  Save and exit the file.

### <tt>handlers.rs</tt>

We implement URL path API handlers in `src/handlers.rs`:
```bash
server$ vi src/handlers.rs
```
Start the file with the following `use` imports:
```rs
#![allow(non_snake_case)]
use axum::{
    extract::{ ConnectInfo, Json, State },
    http::{ Response, StatusCode },
};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use std::net::SocketAddr;
use tracing::info;

use crate::AppState;

```
Next define the following structures `llmprompt()` will use to handle client's OpenAI request messages. Add these
lines right below the `use` block: 
```rs
#[derive(Clone, Serialize, Deserialize)]
#[allow(dead_code)] // silent "not used" warning, use by serde not recognized
pub struct Message {
    pub role: String,
    pub content: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct OpenAIRequest {
    #[serde(skip_serializing)]      // skip only on serialization, to allow shadowing (see ModdedRequest)
    pub model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_tokens: Option<i64>,    // don't cut off reasoning stream
    pub messages: Box<RawValue>,
    pub stream: bool,
}
```

We add a couple of logging functions to print to console results of handling 
each HTTP request and, in the case of error, return a tuple of HTTP status code
and error message to the client:
```rs
fn logOk(clientIP: &SocketAddr, runner: &str, model: &str) {
    info!("{} | {} | {}:{} |", StatusCode::OK, clientIP, runner, model);
}
fn logInfo(clientIP: &SocketAddr, runner: &str, model: &str, errcode: StatusCode, msg: &str) {
    info!("{} | {} | {}:{} {} |", errcode, clientIP, runner, model, msg);
}
fn logClientErr(clientIP: &SocketAddr, errcode: StatusCode, errmsg: String) -> (StatusCode, String) {
    info!("{} | {} |", errcode, clientIP);
    (errcode, errmsg)
}

```

We next define the handler `llmprompt()`, which calls `routePrompt()` to pick an LLM runner from a
ranked list, sends the message from the client to the LLM runner, and returns the LLM
runner's response to the client.
```rs
pub async fn llmprompt(
    State(app): State<AppState>,
    ConnectInfo(clientIP): ConnectInfo<SocketAddr>,
    Json(openAIRequest): Json<OpenAIRequest>,
) -> Result<Response<reqwest::Body>, (StatusCode, String)> {
    Ok(routePrompt(&app, &clientIP, &openAIRequest).await?.into())
}

```

### <tt>routePrompt()</tt>

In `routePrompt()`, since different runners provide different models, we patch the `model` property
of the incoming `openAIRequest`, carrying the user's prompt, to the model available at the runner.
We have passed `openAIRequest` object by reference so as to avoid deep copying. Yet in
`routePrompt()` we don't want to mutate the incoming `OpenAIRequest` instance, for two reasons:
first, if we fail to receive completion from all hosted LLMs and need to fall back on our local
runner, we will need to restore the `model` to the one from the user. We need the original `model`
immutable while looping through the runners. Second, in later tutorials, we may call `routePrompt()`
multiple times in a loop to process a single user prompt. For the same reason above, we need the
original model in subsequent passes through the loop. To achieve the immutability of `openAIRequest`
while providing a different `model` *when sending the request to an LLM runner*, we take advantage of
`serde` serialization mechanism. First we define a `ModdedRequest` struct that nests `OpenAIRequest`
by reference and creates a shadow of the `model` field. Add the following lines: 
```rs
#[derive(Serialize)]
pub struct ModdedRequest<'a> {
    #[serde(flatten)]
    pub openAIRequest: &'a OpenAIRequest,   // nest OpenAIRequest    
    pub model: &'a str,                     // shadow OpenAIRequest.model
}

```
During serialization, the `flatten` attribute directs `serde` to merge the fields of the nested
struct (`OpenAIRequest` in this case) into the parent struct (`ModdedRequest`) in the resulting
JSON string. By itself `serde` doesn't do shadowing, the `model` field in both the nested and parent
structs will be serialized into the JSON string, resulting in two fields with the same name. We 
achieve shadowing by giving the `model` field in the nested struct the `skip_serializing` attribute--
which skips the field only on serialization, whereas the `skip` attribute also skips deserialization.

With an instance of `ModdedRequest` created, we retrieve our list of potential LLM runners from the
`AppState` passed to `routePrompt()` (`app`). Then for the runner we're communicating, we assemble
together a request addressed to the runner's OpenAI-compatible API end point, along with the
preloaded API key for that runner, and send it to the LLM runner. We also retrieve the `client` to
communicate with the LLM runner from the `AppState`. 
```rs
// performs the LlmRunners round-robin; returns the LLM response on success,
// or Err if all runners are exhausted.
async fn routePrompt(
    app: &AppState,
    clientIP: &SocketAddr,
    openAIRequest: &OpenAIRequest, // passed by reference, no copy
) -> Result<reqwest::Response, (StatusCode, String)> {
    
    for runner in app.runners.iter() {
        // create a ModdedRequest with a "model" field patched with the 
        // model available for this runner, if specified, else retain
        // original model that came with request.
        let requestBody = ModdedRequest {
            model: if runner.model.is_empty() { &openAIRequest.model } else { &runner.model },
            openAIRequest 
        };
        
        let mut req = app
            .client
            .post(&format!("{}/v1/chat/completions", runner.api.url))
            .json(&requestBody);

        if !runner.api.key.is_empty() {
            req = req.bearer_auth(runner.api.key.clone());
        }

        match req.send().await {
            Ok(response) => {
                // If rate limited or server error, 'continue' advances the iterator
                if response.status() != StatusCode::OK {
                    logInfo(clientIP, &runner.api.url, &runner.model, response.status(), "Server error. Trying another one.");
                    continue;
                }

                // Success! Return upstream response to caller.
                logOk(clientIP, &runner.api.url, &runner.model);
                return Ok(response);
            }
            Err(err) => {
                // failover if network/connection error
                logInfo(clientIP, &runner.api.url, &runner.model, StatusCode::PROCESSING,
                    &format!("Connection error: {}. Trying another one.", err));
                continue;
            }
        }
    }

    // If the for-loop naturally finishes without returning, we are exhausted.
    Err(logClientErr(clientIP, StatusCode::TOO_MANY_REQUESTS,
        "All available LLM providers are rate limited or offline.".to_string(),
    ))
} 
```
If we fail to connect to the LLM runner, we log the error and try the next runner on our list. If
connection is successful but the runner returns any kind of error, including being rate limited, we
again log the error and try the next runner on our list. If the runner completes the prompt, we log
the success and return the completion to be forwarded to the user. If we've exhausted all the
runners on our list but couldn't find any to complete the prompt, we log the error and inform the
client.

We're done with `handlers.rs`.  Save and exit the file.

## <tt>runners.rs</tt>

Your harness needs to connect to an LLM to perform prompt completion. This part of the tutorial
connects the harness to an LLM runner of your choice. If you have a list of available LLM runners,
we do a weighted-random round-robin selection to pick a runner to complete each incoming
HTTP-request. You can also provide a locally provisioned LLM runner to fall back to in case no
cloud-based runners are available. Once set up, we will be using the runner selector for the rest of
the term.

We list the available LLM runners, its base URL, the environment variable name holding its API key,
and models you want to use at each runner in a configuration file. The code will expects to find
this file at the path stored in the global constant `RUNNERS_CONFIG`. You can download and install a
sample [`runners.toml`](runners.toml) in your `RUNNERS_CONFIG`. The sample configuration file lists
LLM runners with a free tier. You have to provide your own API key for each runner in an environment
variable, listed in the configuration file. If you have a subscription to other LLM runners (such as
Claude or ChatGPT), you can add them to the list. If you have provisioned for a local LLM, as shown
in [llmprompt-backend](llmprompt-backend#appendix-a), as your ultimate fallback server, set the
`url` of the `"local"` entry in the `runners` array to `https://localhost:11433`. 

Create `src/runners.rs`:
```bash
server$ vi src/runners.rs
```
Start the file with the following `use` imports:
```rs
#![allow(non_snake_case)]

use rand::{RngExt, rng};
use serde::Deserialize;
use std::{cmp::Ordering, collections::HashMap, env, fs::read_to_string};
use toml::from_str;

```

Specify where you want the runner configuration file to be stored:
```rs
const RUNNERS_CONFIG: &str = "/home/ubuntu/agentic/runners.toml";

```

We use `serde` to deserialize and validate TOML content from a string. We put in the Rust struct `LlmRunnerAPI` a deserialized and validated runner's `api` entry from the list of `apis`.
```rs
#[derive(Clone, Debug, Deserialize)]
pub struct LlmRunnerAPI {
    pub url: String,
    pub key: String,
}

```

Next we define a struct, `LlmRunner`, to hold an entry in the list of `runners`. Each LLM runner
hosts a different set of models. Put the string that identifies the model you want to use on the LLM
runner in the `model` field of a `runners` array entry in the configuration file. We will patch
the `"model"` field of user's prompt with this string before sending it to this runner. If you want
the option to run multiple models from the same runner, create a separate entry for each model. The
`weight` field records the priority you want to give to this model. The value of the `weight` should
be in the range \[0.0, 1.0\], with 1.0 being the highest priority. If a model hosted by `Runner A`
has a weight of `0.8` and two models hosted by `Runner B` each has a weight of `0.5`, you may see
`Runner B` selected more frequently in your trace. The weights don't have to add up to 1.0. Add the
following code to your file: 
```rs
#[derive(Clone, Debug, Deserialize)]
pub struct LlmRunner {
    pub api: LlmRunnerAPI,
    pub model: String,
    pub weight: f32,
}

```
Unlike the `LlmRunnerAPI` case, however, the Rust struct to hold the `runners` entries have a
different structure than what's in the TOML configuration file. In the configuration file, the `api`
field simply names the runner's entry in the `apis` list, whereas in the Rust struct, the `api`
entry so named is copied from the `apis` list to the `runners` list. Since the two structures are
different, we need to specify another structure to describe what's in the configuration file: 
```rs
#[derive(Default, Deserialize)]
pub struct RawRunner {
    pub api: String,    // provider name, used to lookup [apis]
    pub model: String,
    pub weight: f32,
}

```

Next, we define another struct to specify the two arrays expected in the whole configuration TOML file:
```rs
#[derive(Default, Deserialize)]
struct RawRunners {
    apis: HashMap<String, LlmRunnerAPI>,
    runners: Vec<RawRunner>,
}

```

The data ingested into `RawRunners` will be *dehydrated* into fields `runners` and `local` of the
Rust struct, `LlmRunners`. Note that `LlmRunners` also has a different structure than `RawRunners`: we
don't need to keep the `apis` list around once we have copied its contents into the `runners` list. And
we also designate a `local` LLM as the fallback router, if one is provisioned.
```rs
#[derive(Default, Deserialize)]
pub struct LlmRunners {
    //apis: HashMap<String, LlmRunnerAPI>,
    pub runners: Vec<LlmRunner>,
    pub local: Option<LlmRunner>,
}

```

The weighted-random round-robin selection is implemented as the `iter()` method of an `Iterator`
trait. If the selected runner cannot complete the prompt, we move on to the next one on the list.
Failover runners are also selected in a weighted-random round-robin manner. Add the following
code to create an iterable list of `LlmRunner`s:
```rs
impl LlmRunners {
    // The iterator that powers the `for (const runner of runners)` loop:
    // to iterate through the runner array randomized per HTTP-request to load balance  
    // Implemented using the Schwartzian Transform (Decorate-Sort-Undecorate).
    pub fn iter(&self) -> impl Iterator<Item = &LlmRunner> {
        let mut randgen = rng();

        // Calculate the Efraimidis and Spirakis Algorithm-Refined Sampling (A-Res) 
        // scores based on weights.
        // Each runner gets a randomized score that, when sorted, determines
        // the fallback order for each HTTP-request.
        // Each HTTP-request gets a different ordered list, effecting the
        // round-robin selection of runners across HTTP-requests.
        let mut scored: Vec<(f32, &LlmRunner)> = self.runners
            .iter()
            .map(|runner| { // decorate
                // f32:EPSILON: safeguard against 0.0 weight to prevent divide-by-zero panics
                (-(randgen.random_range::<f32,_>(0.0..1.0)).ln() / 
                    if runner.weight > 0.0 { runner.weight } else { f32::EPSILON },
                    runner)
            })
            .collect();

        scored.sort_unstable_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(Ordering::Equal));

        // undecorate: drop the tuples, extract just the ordered references &LlmRunner
        scored
            .into_iter()
            .map(|(_, runner)| runner)
            .chain(self.local.as_ref()) // append the local fallback if it exists
    }

    // new()
}
```

Finally, `new()` reads in the configuratoin file and initializes the list of runners. Replace `// new()` comment with: 
```rs
    // Call new() from main() BEFORE starting the axum server.
    pub fn new() -> Self {
        println!("Reading {RUNNERS_CONFIG}");

        // ingest runners config file
        let toml_str = read_to_string(RUNNERS_CONFIG).unwrap_or_else(|_| {
            panic!("Config file not found at {RUNNERS_CONFIG}");
        });
        let rawRunners: RawRunners = from_str(&toml_str).unwrap_or_default();

        // build each runner's base url and API key (fetched from the environment)
        // consume rawRunners.apis and build a new map of only the ACTIVE ones
        let mut apis: HashMap<String, LlmRunnerAPI> = HashMap::new();

        for (runner, mut api) in rawRunners.apis {
            match env::var(&api.key) {
                Ok(key) if !key.is_empty() => {
                    println!("Runner {} ACTIVE", runner);
                    api.key = key;
                    apis.insert(runner, api);
                }
                _ => {  // both `Err` and `Ok("")` (an empty string)
                    if runner == "local" {
                       if !api.url.is_empty() {
                            println!("Local runner {} ACTIVE with API key: '{}'", api.url, api.key);
                            apis.insert(runner, api);
                       } else {
                           println!("Local runner INACTIVE. No URL");                        
                       }
                    } else {
                        println!("Runner {} INACTIVE: NO '{}'", runner, api.key);
                    }
                }
            }
        }

        if apis.is_empty() {
            eprintln!(
                "CRITICAL: No API keys found and no local LLM configured. Terminating process."
            );
            std::process::exit(1);
        }

        // construct the full list of potential runners
         LlmRunners {
            runners: rawRunners.runners
                .into_iter()
                .filter_map(|runner| {
                    // a "local" entry in runners would cause local to be 
                    // tried twice in iter() -- instead, the local field below 
                    // is the sole, always-last fallback representation
                    // (entry model/weight ignored).
                    if runner.api == "local" { return None; }                    
                    // `?` skips this runner if its API isn't in the (ACTIVE) apis
                    let api = apis.get(&runner.api)?;

                    Some(LlmRunner {
                        api: api.clone(),
                        model: runner.model,
                        weight: runner.weight,
                    })
                })
                .collect(),
            local: apis.get("local")
                .filter(|local| !local.url.is_empty())
                .map(|local| {
                    LlmRunner {
                        api: local.clone(),
                        model: String::new(), // let agent set
                        weight: 1.0,
                    }
                })
        }
    }
    
```
We're done with `runners.rs`.  Save and exit the file.

## Build and test run

For faster subsequent builds:
```bash
server$ sudo apt install pkg-cache
server$ cargo install sccache
``
then edit your `~/.bashrc` or `~/.zshrc` and add:
```bash
export RUSTC_WRAPPER=sccache
```

To build your server:
```bash
server$ cargo build --release
server$ ln -s target/release/harnessd harnessd
```

The first time around `cargo build` runs, it will take some time to download
and build all the 3rd-party crates. Be patient.

<details markdown="1">
  <summary>Build release version?</summary>

  We would normally build for development without the `--release` flag, but due to the limited disk
  space on AWS virtual hosts, `cargo build` for debug version often runs out of space. The release
  version at least doesn't keep debug symbols around. 
</details>

<details markdown="1">
  <summary>Linking error with <tt>cargo build</tt>?</summary>

  When running `cargo build --release`, if you see:
  ```bash
  error: linking with cc failed: exit status: 1
  note: collect2: fatal error: ld terminated with signal 9 [Killed]
  ```
  below a long list of object files, try running `cargo build --release` **again**.
  It usually works the second time around, when it will have less remaining
  linking to do. If the error persisted, please talk to the teaching staff.
</details>

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python,
which is an interpreted language. This means you **must** run `cargo build`
**each and every time** you make changes to your code, for the changes to
show up in your executable.

### Storing API keys

When we have only one or two environment variables to set, we can set them on the
command-line interface (CLI) right before running `harnessd`, e.g., 
```bash
server$ sudo LLM_RUNNER_API_KEY=YOUR_API_KEY ./harnessd
```

When you have multiple API keys, however, this becomes impractical. A not very secure option is
to store your API keys in `/root/.bashrc` or `/root/.zshrc` (:warning: make sure you don't push
this file to your git repo!):  
```bash
server$ sudo su
# You are now root, note the command-line prompt changed from '$' to '#'.
# You can do a lot of harm with root privileges, so be very careful what you do here.
server# vi /root/.bashrc
```
Add these to the end of the file and provide your available API keys:
```bash
export CEREBRAS_API_KEY=""
export GEMINI_API_KEY=""
export GROQ_API_KEY=""
export MISTRAL_API_KEY=""
export NVIDIA_API_KEY=""
export OPENROUTER_API_KEY=""
```
After you add these environment variables to your `/root/.bashrc`, you'd have
to do:
```bash
server# source /root/.bashrc
```
to load them into your current shell. Subsequent `sudo su` will load them automatically.

Then you can just run your `harnessd`:
```bash
server# ./harnessd
# Hit ^C to end the test
server# exit
# So that you're no longer root.
server$
```
  
<details markdown="1">
  <summary><tt>dotenv</tt></summary>

The `dotenv` library is often used to read a `.env` file. However, common container, serverless, and
managed runtime platforms (such as AWS ECS/Fargate and Lambda, Cloudflare Workers, Heroku,
Kubernetes, Vercel, etc.), inject configurations directly into process memory, bypassing physical
files. We thus import environment variables directly from the parent (shell) process when you run
`harnessd` from the CLI or access them indirectly through a [`systemd` service configuration
file](llmprompt-backend#automatic-harnessd-restart).
  
</details>

:warning:**Now return to the back-end cover page to complete a [TODO item](llmprompt-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmprompt` API"
section. **You must complete the TODO to get full credit for this tutorial.**

## References
- [The Rust Programming Language](https://doc.rust-lang.org/book/)
    the standard and best intro to Rust.
- [axum](https://docs.rs/axum/latest/axum/index.html)
- [axum_server](https://docs.rs/axum-server/0.4.0/axum_server/)
- [axum_server::tls_rustls](https://docs.rs/axum-server/0.4.0/axum_server/tls_rustls/index.html)
<!-- [David Pedersen on Axum](https://www.youtube.com/watch?v=ETdmhh7OQpA) -->
- [axum examples](https://github.com/tokio-rs/axum/tree/main/examples)
- [http::StatusCode](https://docs.rs/http/0.2.8/http/status/struct.StatusCode.html)
    see the list of `Associated Constants` on the left menu.
- [axum::extract](https://docs.rs/axum/0.5.11/axum/extract/index.html)
- [axum::Extension](https://docs.rs/axum/0.5.11/axum/struct.Extension.html)
- [Derive Marco FromRef](https://docs.rs/axum/latest/axum/extract/derive.FromRef.html)
- [Serde JSON](https://docs.rs/serde_json/1.0.82/serde_json/)
- [Loggin in Rust - How to Get Started](https://www.shuttle.dev/blog/2023/09/20/logging-in-rust)
  - [Adding logging and tracing to an Axum App](https://carlosmv.hashnode.dev/adding-logging-and-tracing-to-an-axum-app-rust)
  - [Tracing .. a deep dive](https://www.shuttle.dev/blog/2024/01/09/getting-started-tracing-rust)
- [Error Handling in Rust](https://blog.burntsushi.net/rust-error-handling/)
  - [Recoverable Erros with Result](https://doc.rust-lang.org/book/ch09-02-recoverable-errors-with-result.html)
  - [std::option::Option](https://doc.rust-lang.org/std/option/enum.Option.html)
  - [std::result::Result](https://doc.rust-lang.org/std/result/enum.Result.html#method.unwrap_or)
- [Supercharging Rust Web Applications Compilation and Binary Sizes](https://leapcell.io/blog/supercharging-rust-web-applications-compilation-and-binary-sizes) Errata: the `dependencies` in `Cargo.toml` has different feature set and it's missing adding `global_allocator` to `main.rs`.

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, Sugih Jamin | Last updated October 27th, 2026
