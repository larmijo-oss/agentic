---
layout: spec
---

# Tutorial: llmVec
### See [Course Schedule](https://reactive.eecs.umich.edu#schedule) (click the "DUE" button) for due date.

**Semantic memory**: in the [`llmChat` tutorial](llmchat), the harness replayed a conversation's
entire history into the context of every prompt. As a conversation grows, replaying history that may
no longer be relevant wastes the LLM's context window. In this tutorial, we give `harnessd`
*semantic recall*: an allusive remembrance of things past. Context thus consists of consecutive, verbatim turns in the conversation, what we call *history*, and snippets of the conversation, turns matching in *meaning* to the current prompt, retrieved from the realm of *recall*.

<a id="unified-context"><span style="display:block;text-align:center">
    <img
        src="https://reactive.eecs.umich.edu/img/llmVec/UnifiedContext.webp?v=2"
        width="100%"
        alt="Image showing"
        loading="lazy"
        decoding="async"
    />
    <br />
    Figure 1: <i>Context</i> of a prompt: <i>recall</i> and <i>history</i>.
</span></a>

## About the tutorials

This tutorial can be completed individually or in teams of up to two students. You
are free to partner differently for each assignment.

Treat messages you send to `harnessd` and the LLM runners as public utterances with
**no reasonable expectation of privacy** and know that these are recorded for grading
purposes and provided to LLM runners for contextual interactions.

# Objectives

## Front end and API

Other than the API endpoint, `/llmsearch`, we use the same request-response API handshake and data format for `/llmchat` from the `llmChat` tutorial. Consequently, we can reuse the frontends from the `llmChat` tutorial without any modifications beyond changing `api` to
`"/llmsearch"` in `Rein.kit` or `Rein.swift`. And remember to call `llmPrompt()` in your `SubmitButton()`, not `llmTools()`.

## Back end:
- Have the LLM return a one-sentence, deanaphorized `summary` distillation of each prompt-completion turn
- Use of *structured output* as the LLM's `response_format`
- Use of embedding model
- SQLite as vector database: generate fixed-length vectors as *semantic memory*
- Use of `sqlite-vector` to turboquant-compress vector embeddings and perform SIMD brute-force search
- Create `context` comprising recent verbatim turn *history* and retrieved associative *recall*

# Deanaphorized Summary

What constitutes the long-term memory of a conversation? User's prompt can be inconsequential ("howdy?"), lack context ("and Paris?"), or rambling, repetitive, and imprecise. Model's reasoning can also be rambling and repetitive. Model's completion may be hallucinatory or contain too much information. We opted to keep one-sentence summary of each prompt-completion
turn as a unit of long-term memory. We ask the LLM to generate this summary and send it back with each completion. So that the summary will make sense, and to reduce hallucination, we ask for the summary to be *deanaphorized*: no pronouns, nor referring to things not included in the summary. Each summary must be grounded in what was actually said during the turn.

# Structured output

To reduce token usage and network round-trip overhead and latency, we ask
the LLM to return the summary of a turn along with its completion of that turn. We specify a structure the LLM response must fit into: a JSON Schema
that we send to the LLM along with the prompt. In the OpenAI Chat Completion API, this schema is sent in the request JSON's `response_format` field. A request with `response_format` specified **strictly** *forces* the LLM to fit its response in a *structured output*.

The structured output we want comprises two fields:
```json
{
    "completion": "...", 
    "summary": "..."
}
```
The `completion` field will be streamed live to the user as if the LLM is not constrained to
generate structured outputs. The `summary` field is what we will embed into a fixed-length vector
and store in long-term memory (in the `turns` table of our SQLite db). We will handroll a *lexer*
and *demultiplexer* to stream-forward *completion* tokens as they arrive and accumulate *summary*
tokens for later embedding.

# Semantic recall

Our `harnessd` can generate feature vectors using a cloud-based embedding model, but it defaults to the [ONNX](https://github.com/microsoft/onnxruntime)-based [FastEmbed](https://github.com/qdrant/fastembed/) local embedding linked into `harnessd`. The resulting vectors are embedded in model-specific vector space. :warning:While you can use various embedding models to generate the vectors,
you can only use **one** model per database storing your long-term memory.
If you switched model, you'd have to re-generate the vectors of all existing
entries in your database, or wipe the database and start clean.:warning:

We store only L2-normalized, unit vectors. We use the SQL extension [`sqlite-vector`](https://github.com/sqliteai/sqlite-vector) to periodically compress the vectors using the [turboquant algorithm](https://research.google/blog/turboquant-redefining-ai-efficiency-with-extreme-compression/) (to ~13% of the original size). The turboquant-compressed vectors are stored in `sqlite-vector`'s internal SQLite table. To do a semantic search, we perform a brute-force linear scan of the turboquant-compressed vectors, evaluating a dot-product score of the prompt against each entry as they are read, the output of which gives us the cosine similarity (distances) ranking of the rows. The dot-product calculation can be done blazingly fast by using the CPU's SIMD register, as implemented in  `sqlite-vector`.

# Context Assembly

The *context* accompanying each prompt is then assembled from recent, chronologically consecutive,
verbatim turns, *history*, and the results of the semantic search, *recall*, up to a max threshold.
Only vectors that have been turboquant-compressed are searched for semantic recall. The periodic
vector compression process is run frequently enough that by the time a turn passes from *history* into
*recall*, it would have been turboquant-compressed. If recall returns no result, we include more
verbatim turns, going further back in time.

# llmVec Back End

To complete the tutorial, you will need the back-end `harnessd` server from the [`llmChat`](llmchat-backend) 
tutorial, with your self-signed certificate on your front-end
[Android](llmprompt-compose#installing-your-self-signed-certificate) or
[iOS](llmprompt-swiftUI#installing-your-self-signed-certificate) platform.

## Install updates

Remember to install updates available to your Ubuntu back end. If `N` in the following notice you
see when you ssh to your back-end server is not 0,
```bash
N updates can be applied immediately.
```
run the following:
```bash
server$ sudo apt update
server$ sudo apt upgrade
```

<div class="primer-spec-callout danger" markdown="1">
**Failure to update your packages could lead to your solution not performing at all,
with no warning that it is because you haven't updated**, and also makes you
vulnerable to security hacks.

Any time you see `*** System restart required ***` when you ssh to your server, **immediately** run:
```bash
server$ sync
server$ sudo reboot
```
Your ssh session will be ended at the server. Wait a few minutes for the system to reboot before
you ssh to your server again.
</div>

## SQLite

`llmVec` builds on `llmChat`'s to add *semantic memory*.  We first add two columns to the `turns` table.

Launch an interactive SQLite session to set up your database:
```bash
server$ cd ~/agentic/harnessd
server$ sqlite3 harnessd.db
```
and add these two new columns to the existing table:
```sql
sqlite> ALTER TABLE turns ADD COLUMN summary TEXT;
sqlite> ALTER TABLE turns ADD COLUMN embedding BLOB;
```
The `summary` column carries both sides of a turn (what was asked, what was answered), which we
embed for recall. So as not to block the next turn, the embedding is handled by a
background task fired off at the end of each turn. When the embedding is done, it is stored in the `embedding`
column by the background task. The `prompt` column remains the only place the single source of truth for the
verbatim turn is stored. Both `summary` and `embedding` are derivable projections of the turn--losing either
is never a data loss. The column `completed` is used to
distinguish turns whose stream ended normally (`finish_reason: stop`) from degraded turns. Only
completed turns are used to form recall memory.

If you want to include the `summary` column to your `turns_tz` view, you'd need to
drop and recreate the view. You cannot add a new column to an existing view:
```sql
sqlite> DROP VIEW turns_tz;
sqlite> CREATE VIEW turns_tz AS SELECT appID, datetime(prompt_ts, 'unixepoch', 'localtime') AS prompt_ts, prompt, reasoning, completion, summary, datetime(completion_ts, 'unixepoch', 'localtime') AS completion_ts FROM turns;
```

Due to its size, you don't want to display the `embedding` column. Instead, you
could inspect the length of each embedding (it should be 4x the embedding model's
dimension):
```sql
sqlite> SELECT turnID, summary, length(embedding) FROM turns WHERE embedding IS NOT NULL;
```

### The <code>sqlite-vector</code> extension

With the [`sqlite-vector`](https://github.com/sqliteai/sqlite-vector) extension, we are using SQLite as a vector database, with SIMD brute-force search. Three of the extension's functions do all the vector-related work:
- `vector_init('turns', 'embedding', opts)` tells `sqlite-vector` that the `embedding` column of the
  `turns` table is where the background embedding task above stored the resulting full-precision vectors. The registered
  column is only ever read by `sqlite-vector` during its vector operations, never written to. Every SQLite connection must be so
  configured for `sqlite-vector` use at *each* connection creation time.
```sql
  SELECT vector_init('turns','embedding', 'type=FLOAT32,dimension=1024,distance=COSINE,normalized=1');
  ```
  The `normalized=1` option tells `sqlite-vector` that every stored vector is already unit-length; it doesn't need to do vector normalization on them during similarity search.

- `vector_quantize('turns', 'embedding', 'qtype=TURBO,qbits=4')` compresses the
  `embedding` column using `sqlite-vector`'s implementation of the TurboQuant
  algorithm. The resulting compressed vectors are then stored in a separate SQLite
  table internal to `sqlite-vector`. The next function, `vector_quantize_scan()`
  reads this internal table and returns the results sorted by similarity. 

  The `vector_quantize()` function compresses only what is currently stored in the
  `embedding` column. Entries added after a `vector_quantize()` run will thus not be
  visible to `vector_quantize_scan()` and not participate in its similarity ranking.
  We run `vector_quantize_scan()` at `harnessd` launch and then periodically as part
  of the SQLite WAL maintenance process. 

  When `vector_init()` compresses the `embedding` column, it compresses the whole
  column; it cannot be set up to do incremental compression of new entries only. To
  prevent unnecessary recompression, when a new entry is added to the `embedding`
  column, we also set a 'dirty flag'. During the periodic WAL maintenance process,
  `vector_quantize()` is run only if the 'dirty flag' is set. 

  The WAL process is run frequently enough that by the time a turn transitions from
  being verbatim history to recalled memory, its vector would have long been
  compressed and added to `sqlite-vector`'s internal table. A turn young enough to be
  included in context assembly is served verbatim from history, not recalled from
  semantic memory.

  As with the `summary` and indeed the `embedding` column itself, the snapshot is a
  rebuildable projection--losing it is not a data loss.

- `vector_quantize_scan('turns', 'embedding', probe)` returns the `sqlite-vector`'s
  compressed vector table, sorted by similarity (distance order) between the provided
  `probe`, i.e., user's current prompt, and each vector. The function has a `k`
  argument to return the top-k results. Unfortunately we cannot ask for the top-k
  results of any particular `appID`. Instead, we ask for the full result and filter
  for `appID` ourselves.

## The `[embed]` runner

Semantic recall needs a model to generate vector embeddings. Vectors embedded in the vector space of a model cannot be used by a model with
a different vector space. We specify the model to use and its runner in the 
`[embed]` section of [`runners.toml`](runners.toml). There can be only **one** model and runner
listed in this section. :warning:Once a model **and its specified dimension** are used to generate the vectors stored
in a database, changing **either** requires re-generating new embeddings for
all existing entries or wiping your database clean.:warning: The `[embed]` runner is 
not part of the `LlmRunners` of reasoning model.

**Append** the following `[embed]` section to your [`runners.toml`](runners.toml). The local model is shown uncommented. If you want to use one of
the cloud-based models, provide your own API key for the runner, uncomment its whole block,
**and comment out the "local" block**. To use a cloud-based model, you may need to modify your code to introduce a gap between embedding calls.
```toml
[embed]
# Local variant: an ONNX model built into harnessd. 
#`local` wins whenever it is set; api and model fields ignored if specified
local = "BAAI/bge-small-en-v1.5"
dim = 384           # must match the model's embedding dimension

# Cloud based: the embedding API is OpenAI-compatible 
# /v1/embeddings POST to the same url used by LlmRunner

# api = "mistral"   # a key for [apis] listing its url and api key env var
# model = "mistral-embed"
# dim = 1024        # the model's embedding dimension
# Free tier: 1B tokens/month, but 1 req/sec (RPS) vs our 
# default usage of up to 4 concurrent requests

# api = "nvidia"
# model = "baai/bge-m3"
# dim = 1024
# Free tier: ~40 RPM; tighter than mistral's 1 RPS, but maybe suitable
# if you expect back-to-back embeddings, but not more than 40 embeddings per minute.
# Don't use the nv-embedqa-e5-v5 model. It requires "input_type" to specify
# "passage", to generate embedding, or "query"; which our code is not set up to do.

# api = "gemini"
# model = "gemini-embedding-001"
# dim = 3072
# Free tier: tightest daily quota (RPD). Our code is not set up 
# to choose output_dimensionality and the full 3072 dimensions will
# result in large (4xdim) vectors to be stored in your db.
```

If your `runners.toml` has no `[embed]` section, or if your specified embedding runner
failed to load, you'll see `Embed runner INACTIVE` on `harnessd` launch.
Without an embedding runner, context assembly will include more verbatim turns as *history*, but there will be no *recall*.

<!-- If the `api` is missing in `[apis]` or has no api key, `dim` is 0, or the local model 
fails to initialize (a failed weight download, an invalid model name, a failed ONNX load). -->

The local embedder downloads the model weights from Hugging Face into
`/home/ubuntu/agentic/harnessd/fastembed-cache`. This is done only once, 
on first startup, and every later startup
loads it from there. No Hugging Face token is needed, but having an `HF_TOKEN`, 
even a free one, insures against rate limits.

<!-- There is no manual pre-download step: the check-if-absent fetch at startup is the only
supported path (the fastembed libraries behind three of the ports own their on-disk cache
layouts, so hand-placed weights are not portable across them). If a download fails, try again.

One more provisioning note: `fastembed`
links `ort`, whose default features download the ONNX Runtime binary at build time---the first
`cargo build` fetches it, nothing is installed by hand. That same first build generates a
`Cargo.lock`: commit it, so a rebuild cannot drift the resolved dependency set (fastembed is a
range requirement, `"7"`, and the catalog order is not a stability guarantee).

**Which model?** The default `BAAI/bge-small-en-v1.5` (384-d, quantized ONNX, ~67 MB on disk) is
sized for the 1-vCPU \*-micro instances---about 150-250 MB of RAM and ~50-200 ms per embed. The Go and Python ports load the above quantized variant; the Rust
and TypeScript libraries fetch the full-precision variant of the same weights,
requiring about twice the disk and RAM resources. The two variants are of the
same vector space, but the quantized version will be less precise. 

On a bigger machine (such as `mada`) `BAAI/bge-base-en-v1.5` (768-dim) buys meaningfully stronger
retrieval for free. (The `snowflake/arctic-embed-m` model, also 768 dim, requires a query prefix
prepended to all queries, a query/passage asymmetry previously seen in the `nvidia/nv-embedqa-e5-v5`
model, and is thus not compatible with `harnessd`).  `sentence-transformers/all-MiniLM-L6-v2` is also 384-d.

Gemini said bge-v1.5 is also asymmetric, though it doesn't fail badly without the query prefix. bge-m3 (also available from fastembed/onnx is symmetric, 1024-dim, 2.27 GB HD, 2.12 GB RAM but 1 GB for flaot16 and 541 MB for int8).

The fine print: only the Rust and Python ports
accept any model from fastembed's catalog; the TypeScript port accepts only the names its code maps
(today, `bge-small-en-v1.5`), and the Go port runs `bge-small-en-v1.5` only---any other name leaves
the runner INACTIVE.
-->

## Constructing the semantic memory 

**Structured output**: when everything works as expected, the semantic memory of `llmVec` is fed by
the summary of each prompt-completion turn we get from the LLM. To get the LLM to return a summary
along with a turn's completion, the harness specifies a `response_format` in the outgoing
`OpenAIRequest`. The `response_format` constrain the LLM to reply only in the specified format,
which we set to: `{"completion": "...", "summary": "..."}`. 

**Streaming lexer**: When the LLM response arrives, our `yieldSse()` (or `parseSse()`) function must now be able to parse this `response_format` and handle the `completion` and `summary` tokens differently. Since the frontends expect its response stream to be compatible with OpenAI Chat Completion API, we wrap each completion token in an `OpenAIResponse` JSON packet and stream them back to the frontend as SSE default `Message` event. The frontend is thus completely oblivious that the LLM response stream has been forced into a structured output format. Summary tokens, on the other hand, are siphoned off to a different path, to be accumulated and then handled as described below. If a model ignores the specified `response_format` or the *streaming lexer* otherwise notices anything unexpected in the response stream, `harnessd` reverts back to `llmChat` behavior and passes through the response stream to the front end as OpenAI Chat Completion API response.

**Turn embedding**: if all goes well and a turn completed successfully, `harnessd` will have a summary of a turn in addition to the usual completion. After storing each to the `completion` and `summary` columns of the `turns` table, `harnessd` fires off a backend task to send the summary to the embedding runner and stores the resulting vector
in the `embedding` column. If the turns completed but a summary is missing, for whatever
reason, the completion (capped at 4K characters) to be embedded and stored in the `embedding` column instead. So a completed turn *always* generates an `embedding`, either of its summary or, if summary is missing, its completion (capped). Conversely, a turn that fails to complete (e.g., stream got cut off, the `"finish_reason"` of the last chunk doesn't say, `"stop"`) has nothing embedded, is not added to the semantic memory, and is lost to recall.

## Reconstructing context

As shown in Figure 1, we partition the context of a prompt into two parts: `recall` and `history`.
The `recall` section contains long-term memory retrieved by semantic search from the `turns` table,
whereas the `history` section contains recent turns verbatim. A `verbatim turn` comprises the user's
prompt and the model's reasoning and completion for that turn. A recalled entry (`bullet`), on the
other hand, contains only the user's prompt of the turn returned by semantic search, capped at `MAX_RECALL_ITEM_CHARS` (4000). 

To perform semantic search, we first generate a vector embedding of the user's current prompt. With the current prompt's vector in hand, we can then perform cosine similarity search between the vector against those stored in the database.

We restrict
recalled content to user's utterances to reduce the effect of model hallucination. For the same reason, 
we never include the summary generated by the model in either part of the context. 

We limit the
number of verbatim turns included in the history section to `MAX_RECENT_TURNS`, presently set at 20.
Only if a user (or rather, an `appID`) has more than `MAX_RECENT_TURNS`, would semantic search be
run to construct the recall section. This is called the `gate` of recall.
The recall section is also limited to at most `MAX_RECALL_ITEMS` (24) bullets or `MAX_RECALL_CHARS` (16K), whichever is hit first.

The oldest turn held in the history section is called the `floor`. Hence chronology flows from recall, passing through the `floor`, and forward to the current prompt, shown left to right in Figure 1.

If an `appID` has less than or equal to `MAX_RECENT_TURNS` number of verbatim turns in the database (the `gate` failed), its `history` section contains only those verbatim turns. If the `appID` has more than `MAX_RECENT_TURNS` of verbatim turns, but for one reason or another recall does not return any bullet, we include up to `MAX_FALLBACK_TURNS` (200) number of most recent verbatim turns of that `appID` in its `history` section.

In both cases, we also cap the history section to `MAX_HISTORY_BYTES` (64K), except the newest turn always survive, even if it's longer than `MAX_HISTORY_BYTES`. When the gate failed, the context length of a prompt can be at most `MAX_HISTORY_BYTES` long (modulo the newest turn). If the gate succeed, however, the max context length of a prompt can be `MAX_RECALL_CHARS` plus `MAX_HISTORY_BYTES`. `BYTES`, `CHARS`, `ITEMS`, and `TURNS` are different units with different sizes, as will be self evident when you read the code 😊.

When sent as context to a prompt, all the bullet items in a `recall` section are sent in one list in the first element of the `OpenAIRequest.messages` array, with `"role"` set to `"system"`, then follow the verbatim `history` turns, starting from the `floor`, each a separate element in the `messages` array, and finally the current prompt.

## Preparing git repo

Since we only need to work on the back end, we'll
follow the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend)
instructions of the Git repo branching guide to set up your `llmVec` (`<NEW_ASSIGNMENT_BRANCH>`)
tutorial off the `llmChat` (`<BASELINE_TAG>`) tutorial.

Once you have your git repo set up, please click the relevant link for the web framework 
of your choice, and return here afterwards to test your server:

<span style="display:block;text-align:center"> 
[Go](llmVec-go) | [Python](llmVec-py) | [Rust](llmVec-rs) | [TypeScript](llmVec-ts) 
</span>

and return here to resume the server setup once you have your web framework set up.

<details markdown="1">
  <summary>Switching back-end stack</summary>

To switch back-end stack, you do **not** need to set up a new AWS/GCP server, you can re-use the
same server. You can also **re-use** your public key certificate and private key, your
`runners.toml`, and your `harnessd.db` SQLite database---all of the back-end alternatives assume
the same file locations and the same SQLite schema. But you would need to set up the alternate
Go/Python/Rust/TypeScript back-end stack you want to switch to from scratch, following the
`llmPrompt`, `llmChat`, and `llmVec` back-end specs.

If you're switching between Go and Rust back ends, you don't need to edit the
`harnessd.service` file, just restart `harnessd`. :warning:However, to switch from a
Go/Rust back end to a Python or TypeScript back end, or vice versa, you'd need to
update your `/etc/systemd/system/harnessd.service` file to point to the new back-end
server
([instructions](https://reactive.eecs.umich.edu/asns/llmprompt-backend#automatic-harnessd-restart))
and do: 
```console
server$ sudo systemctl daemon-reload
server$ sudo systemctl restart harnessd
```
</details>

# Testing `/llmsearch` and semantic recall

As usual, you can test your `/llmsearch` API using either graphical tools such as
APIdog or Postman or CLI tools such as `curl`. In Apidog and Postman, point your
`POST` request to `https://YOUR_SERVER_IP/llmsearch`, provide the `Body > raw` JSON
content. 

<details markdown="1">
  <summary>Apidog Auto-Merge</summary>

To let Apidog auto merge our synthetic `OpenAIResponse` packet, in Apidog's `Timeline > Auto-Merge`, choose
and click on `Customize JSONPath Extraction` in the drop down menu to the right of the `Auto-Merge` button.
With `Customize JSONPath Extraction` selected, in the text box enter, ` $.choices[0].delta.content` and Apidog
should resume auto-merging and displaying arriving tokens.
</details>

Or you can use `curl`:
```console
laptop$ curl -X POST -H "Content-Type: application/json" -H "Accept: text/event-stream" -d '{ "appID": "edu.umich.reactive.YOUR_UNIQNAME", "model": "gemma4:e4b", "messages": [ { "role": "user", "content": "Where is Tokyo?" } ], "stream": true }' -kL https://YOUR_SERVER_IP/llmsearch
```

To test *semantic recall*, carry a conversation long enough to push a topic out of the recent
window (more than `MAX_RECENT_TURNS` turns, you can also make `MAX_RECENT_TURNS` smaller, but not so small that `vector_quantize()` doesn't get a chance to run), then ask a question that refers back to it by meaning
rather than by keyword. If you told the LLM, many turns ago, "My favorite color is chartreuse,"
asking much later "what's my favorite color?" should recall that turn. 

Watch it work from the
server side:
```console
server$ sudo journalctl -u harnessd -f
```
or inspect the database:
```sql
sqlite> SELECT turnID, substr(summary, 1, 60), length(embedding) FROM turns WHERE appID = 'edu.umich.reactive.YOUR_UNIQNAME' ORDER BY turnID;
```
Every completed turn should eventually show a non-NULL summary and a `length(embedding)` of
`dim` × 4 bytes. (If `embedding` stays NULL, check that the `[embed]` runner is active in your
`runners.toml` and that your provider's API key is set.)

<!-- 
## Testing structured-output fallback

Not every provider honors `response_format`. To see the fallback latch, point your `[apis]`
entry at a runner whose provider ignores structured output and submit a prompt: the harness should
log the latch and your front end should still
receive the full completion as raw text---degraded, but never stalled.
-->

<div class="primer-spec-callout info" markdown="1">

:point_right:**TIPS**:

Every time you rebuild your Go or Rust server or make changes to either of your JavaScript or
Python files, you need to restart `harnessd`:
```bash
server$ sudo systemctl restart harnessd
```
If you get an HTTP error code `500 Internal Server Error` or if you just don't know whether your
HTTP request has made it to the server, first thing you do is run `sudo systemctl status harnessd`
on your server and study its output, including any error messages and debug printouts from your
server.
```bash
server$ sudo systemctl status harnessd
```
is your **BEST FRIEND** in debugging your server.
</div>

That's all we need to do to prepare the back end. Wrap up your work here by submitting your files
to GitHub.
</div>

# Submitting your back end

Follow Step 4 of the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend) instructions above to commit and push your backend.

:warning:Go to the GitHub website to confirm that your back-end files have been uploaded to your GitHub repo. 

:warning:**IMPORTANT:** If you work in a team, put the names and uniqnames of all members in your
repo's `README.md` so that we'd know (click the pencil icon in the upper right corner of the
`README.md` box on your git repo to edit). Otherwise, we could mistakenly think that you were
cheating and accidentally report you to the Honor Council, which would be a hassle to undo.

Leave your `harnessd` running until you have received your tutorial grade.

Review your information on the [Tutorial and Project Links sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing). If you've changed your teaming arrangement from previous tutorial's, please update your entry. If you're using a different GitHub repo from previous tutorial's, invite `eecsreactive@umich.edu` to your new GitHub repo and update your entry.

# References

- [sqlite-vector](https://github.com/sqliteai/sqlite-vector) the SQLite vector extension
- [OpenAI: Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI: Create embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [JSON Schema](https://json-schema.org/overview/what-is-jsonschema)
- [TurboQuant: vector quantization](https://research.google/blog/turboquant-redefining-ai-efficiency-with-extreme-compression/)
- [schemars: JSON Schema generation from Rust types](https://graham.cool/schemars/)
  ([Go](https://github.com/invopop/jsonschema) ·
  [TypeScript/zod](https://zod.dev/json-schema) ·
  [Python/msgspec](https://github.com/msgspec/msgspec))

<hr>
Prepared by Sugih Jamin | Last updated November 5th, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
