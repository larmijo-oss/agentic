---
layout: spec
render_with_liquid: false
---

<!-- requires Jekyll 4.0, GitHub Pages is using 3.10.0 https://pages.github.com/versions.json
protect double curly braces from Liquid, whole document {% raw %} {% endraw %} -->

# <code>Python</code> with <code>Starlette</code>

### [Cover Page](llmVec)

We assume that your `harnessd` code base has all the code from the [`llmChat`](llmchat-py)
tutorial.

## Add dependencies

Change to your `harnessd` folder and add new package dependencies:
```bash
server$ cd ~/agentic/harnessd
server$ uv add fastembed sqliteai-vector
```
> `fastembed` powers the `[embed]` runner's *local* variant: it downloads a Hugging Face
> embedding model (ONNX) on first startup and serves embeddings from an in-process ONNX Runtime
> session---no PyTorch, no API key, no external service.

## <code>main.py</code>

Edit `main.py`:
```bash
server$ vi main.py
```

Add the following import lines:
```py
import contextlib
from fastembed import TextEmbedding
import importlib.resources
from structured import structuredResponseFormat
```

Below `HARNESS_DB_PATH` add:
```py
FASTEMBED_CACHE = "/home/ubuntu/agentic/harnessd/fastembed-cache"

CONNECTION_PRAGMAS = """
        PRAGMA busy_timeout = 5000;     -- 5 secs, raise to 20 if multiple workers
        PRAGMA cache_size = -32000;     -- 32 MB
        PRAGMA mmap_size = 0;           -- DISABLED: Prevents the OS from evicting TurboQuant buffers
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 104857600; -- 100 MB
        PRAGMA temp_store = MEMORY;
        PRAGMA wal_autocheckpoint = 0;
"""
```

### <code>lifespan()</code>: open, register, and arm the state

We are replacing your `lifespan()` function.
Recall that the `lifespan()` function provided to Starlette instance contains the application's startup and
shutdown routines (separated by a `yield` statement). In the startup routine, we first create a read-write  connection (`rwdb`) and a dedicated maintenance connection (`waldb`) to the SQLite database.
```py
@asynccontextmanager
async def lifespan(app: Starlette):
    # mode=rw ensures SQLite errors out instead of creating a db if it doesn't exist.
    rwdb = await aiosqlite.connect(f"file:{HARNESS_DB_PATH}?mode=rw", uri=True, autocommit=True)
    waldb = await aiosqlite.connect(f"file:{HARNESS_DB_PATH}?mode=rw", uri=True, autocommit=True)
```

Next if we're doing vector embedding using a local model, we call `fastembed`'s `TextEmbedding`
to download and cache model. Since the ONXX Runtime does not have an async version, we run it 
in a worker thread so as not to block this main thread. If download fails, `runners.embed` is
set to `None` and `"Embed runner INACTIVE"` is shown during `harnessd` launch. `LlmRunners` 
must be loaded on `app.state` **before** the `lifespan()` function runs. Once a model is loaded,
we set the vector embedding options in `vectorOptions`, including the dimensionality to be used
(usually that of the model).
```py
    embed = app.state.runners.embed
    app.state.embedModel = None
    if embed is not None and embed.local is not None:
        try:
            app.state.embedModel = await asyncio.wait_for(
                asyncio.to_thread(
                    TextEmbedding,
                    model_name=embed.local,
                    cache_dir=FASTEMBED_CACHE,
                    threads=handlers.EMBED_CONCURRENCY,
                ),
                120.0,
            )
        except Exception as e:
            print(f"Embed runner INACTIVE: {e}", file=sys.stderr)
            embed = app.state.runners.embed = None
            
    # set the embedding runner's options:
    vectorOptions = (f"type=FLOAT32,dimension={embed.dim},distance=COSINE,normalized=1,"
                        f"qtype=TURBO,qbits=4"
                        if embed is not None else None)            
```

The use of sqlite-vector requires each database connection that performs vector operations to
register with `sqlite-vector` by calling `vector_init()`. Registration must be done per-connection,
so every connection must successfully register before it can perform any vector operations. 
```py
    if vectorOptions is not None:
        try:
            extPath = str(importlib.resources.files("sqlite_vector.binaries") / "vector")
            for db in (rwdb, waldb):
                await db.enable_load_extension(True)
                await db.load_extension(extPath)
                await db.enable_load_extension(False)
                # a connection that cannot be registered must not be used:
                # recall would fail later at query time, silently
                await db.execute("SELECT vector_init('turns','embedding', ?)", (vectorOptions,))
        except Exception as e:
            print(f"sqlite-vector unavailable, semantic recall disabled: {e}", file=sys.stderr)
            vectorOptions = None
```

In addition to storing the downloaded model with the app's state above (`app.state.embedModel`), 
we also store the vector embedding options and a `snapshotDirty` flag with the app's state:
```py
    app.state.vectorOptions = vectorOptions
    app.state.snapshotDirty = False  # whether to rerun vector_quantize()
```

Next we initiliaze the database handles and store them in the app's state and start the `waloop()`
backend maintenance task:
```py
    await asyncio.gather(
        rwdb.executescript(CONNECTION_PRAGMAS),
        waldb.executescript(CONNECTION_PRAGMAS)
    )
    app.state.rwdb = rwdb
    app.state.waldb = waldb

    walTask = asyncio.create_task(waloop(app.state))
```

Then comes the shutdown routine after `yield`, where we wait for everything to drain
and close:
```py
    try:
        yield
    finally:
        # graceful shutdown
        walTask.cancel()
        with contextlib.suppress(asyncio.CancelledError, Exception):
            await walTask
        if handlers._embedTasks:
            await asyncio.wait(handlers._embedTasks, timeout=2.0) # < granian's workers_kill_timeout
        for embedTask in handlers._embedTasks:
            embedTask.cancel()
        await asyncio.gather(*handlers._embedTasks, return_exceptions=True)
        await rwdb.close()
        await waldb.close()
```

### <code>waloop()</code>: rebuild the TurboQuant snapshot

First add the snapshot rebuild function `waloop()` calls. Calculating cosine distances to perform
semantic search relies on reading the turboquant-compressed vectors in sqlite-vector's internal
table, not the `embedding` column, so every embedding inserted to the `turns` table must eventually
be folded into sqlite-vector's table. The `snapshotDirty` flag is set when an embedding is written
to the `turns` table. When `waloop()` sees that `snapshotDirty` is set, it calls `vector_quantize()`
to rebuild sqlite-vector's internal table. Unfortunately, `vector_quantize()` does not perform
incremental updates. Instead, whenever it runs, it recompresses the whole `embedding` column. 
```py
async def rebuildVectorSnapshot(waldb: aiosqlite.Connection, state):
    if not state.snapshotDirty:
        return
    state.snapshotDirty = False
    try:
        await waldb.execute("SELECT vector_quantize('turns','embedding', ?)", ("qtype=TURBO,qbits=4",))
    except Exception as e:
        print(f"vector_quantize failed: {e}", file=sys.stderr)
        state.snapshotDirty = True
```
If `vector_quantize()` fails, the `snapshotDirty` flag is restored so that it can be
tried again the next time `waloop()` runs.

In addition to its tasks specified in `llmChat`, the `waloop()` function is now tasked to
run `vector_quantize()` if any entries have been added to the `embedding` column of the
`turns` table since it last ran. For this new functionality, we're replacing the
`waloop()` function also:
```py
async def waloop(state):
    waldb = state.waldb
    # startup rebuild is unconditional: embeddings that landed after the
    # previous process exited must enter the first snapshot; later rebuilds
    # only fire when a new turn embedding persists
    if state.vectorOptions is not None:
        state.snapshotDirty = True
        await rebuildVectorSnapshot(waldb, state)
```

Followed by a nested helper function, `swept()` to perform each maintenance task under `try/except` guard, just before the `while` loop:
```py
    # Runs one maintenance job for this tick. Jobs are best-effort: a failed
    # statement logs under its label and the loop carries on.
    async def swept(label: str, sql: str, params: tuple = ()):
        try:
            await waldb.execute(sql, params)
        except Exception as e:
            print(f"{label} failed: {e}", file=sys.stderr)
```

Put the `while` loop inside the `try` block of a `try/except` and replace 
`llmChat`'s maintenance statements inside the `try/except` block with 
calls to `swept()`, each with its own `try/except` block:
```py
    while True:
        await asyncio.sleep(60)            
        
        if state.vectorOptions is not None:
            await rebuildVectorSnapshot(waldb, state)

        # stream-end janitor: past the grace window, completed = NULL can only
        # mean an abandoned turn, set it to completed = 0 (incomplete, not to be
        # included in semantic memory)
        await swept("turn janitor sweep",
            "UPDATE turns SET completed = 0 WHERE completed IS NULL AND prompt_ts < unixepoch() - 600")

        # query plan analyzer optimization
        await swept("SQLite optimization", "PRAGMA optimize=0x10002")

        # PASSIVE reuses flushed WAL blocks, file grows to high-water mark 
        # PRAGMA journal_size_limit handles automatic OS file truncation
        await swept("SQLite checkpointing", "PRAGMA wal_checkpoint(PASSIVE)")
```

Except the last maintanence task, put it yet in another `try/except` block:
```py
        try:
            # gate incremental vacuum by actual db freelist
            row = await (await waldb.execute("PRAGMA freelist_count")).fetchone()

            if row is not None and row[0] > 6400:
                # 100 MB for HDD, can lower to 20 MB for SSD
                # reclaim unused pages in batches (of 64) so as not to freeze the db
                await swept("SQLite vacuuming", "PRAGMA incremental_vacuum(64)")
        except Exception as e:
            print(f"SQLite vacuuming failed: {e}", file=sys.stderr)
```

### The app object

Below `app.state.runners = LlmRunners()` add for structured output support:
```py
app.state.structured = structuredResponseFormat
```
and set the `read` timeout of `AsyncClient` from `None` to `300.0` to time out any stalled provider.

In the `routes` array, **replace** `/llmchat` with `/llmsearch`. The `llmchat()` handler
is incompatible with the new SSE stream handling functions in this tutorial:
```py
routes = [
    Route('/llmsearch', handlers.llmsearch, methods=['POST']),
]
```

We're done with `main.py`. Save and exit the file.

## <code>runners.py</code>: the <code>[embed]</code> runner

Edit `runners.py`:
```bash
server$ vi runners.py
```

Once an embedding model is selected to be used with a database, it cannot be changed.
To change the embedding model would require re-embedding all existing vectors
to the new model's vector space. The same is true for the dimensionality of a model.
It must be set at the same time the model is chosen. The choice of embedding model,
its dimensionality, and its runner must be made even before `harnessd` is run, by
uncommenting the chosen entry in the [`runners.toml`](runners.toml) configuration file. 

In `runners.py`, add the following new types:
```py
class RawEmbed(Struct):
    dim: int = 0 # to tolerate bare [embed] table 
    api: str | None = None
    model: str | None = None
    local: str | None = None

# to hold options for cloud or local runners
class EmbedRunner(Struct):
    api: LlmRunnerAPI | None
    model: str
    dim: int
    local: str | None = None
```

Then to `RawRunners` add a new field at the end:
```py
    embed: RawEmbed | None = None
```

In `LlmRunners`, one quick update to `__iter__()`, before we get to the embed machinery.
`llmChat` scores each runner with `-ln(u)`, where `u` is a uniform draw in `[0, 1)`.
`random.random()` can return exactly `0.0`, and `-ln(0.0)` is `ValueError`, which would kill the request mid-failover instead of demoting the drawn runner. `1.0 - u` maps `[0, 1)` onto `(0, 1]` and keeps the score finite. Replace the `key=` of the `sorted()`
call with:
```py
            key=lambda r: -math.log(1.0 - random.random()) / (r.weight if r.weight > 0.0 else 1e-9)
```

Add the local embedding runner to the bottom of `__init__()`, after `self.local` is set.
```py
        self.embed: EmbedRunner | None = None
        rawEmbed = rawRunners.embed
        if rawEmbed is not None and rawEmbed.dim > 0:
            if rawEmbed.local:
                if rawEmbed.api or rawEmbed.model:
                    print("Embed runner local model: ignoring api/model", file=sys.stderr)
                self.embed = EmbedRunner(
                    api=None,
                    model="",
                    dim=rawEmbed.dim,
                    local=rawEmbed.local
                )
                print(f"Embed runner ACTIVE: {rawEmbed.local} (dim {rawEmbed.dim})", file=sys.stderr)
            elif rawEmbed.model:
                embedApi = apis.get(rawEmbed.api)
                if embedApi is None:
                    print(f"Embed runner INACTIVE: unknown or inactive api '{rawEmbed.api}'", file=sys.stderr)
                else:
                    self.embed = EmbedRunner(
                        api=embedApi,
                        model=rawEmbed.model,
                        dim=rawEmbed.dim
                    )
                    print(f"Embed runner ACTIVE: {rawEmbed.model} (dim {rawEmbed.dim})", file=sys.stderr)
        if self.embed is None:
            print("Embed runner INACTIVE: semantic recall disabled", file=sys.stderr)          
```
The configured `dim` is the dimension the vector column will be registered with, and it is
checked every time an embedding is accepted---each embedding's length is compared against
`embed.dim` before it is used (see `pensieve.py` below).

If you have not configured your [`runners.toml`](runners.toml) with the new `[embed]` section, you
can [do so now](llmVec#the-embed-runner).

## <code>pensieve.py</code>

The retrieval subsystem lives in its own module, `pensieve.py`.
Create the file:
```bash
server$ vi pensieve.py
```

Put the following imports at the top of the file:
```py
from __future__ import annotations
import aiosqlite
import asyncio
from collections.abc import Iterator
from http import HTTPStatus
import math
from msgspec import DecodeError, Raw, Struct, UNSET, UnsetType, json
import struct
import sys
import threading
```

The recall gate, the history floor and window size all derive from `MAX_RECENT_TURNS` alone,
so this is the only constant to change when scaling for a demo.
```py
MAX_RECENT_TURNS = 20            # newest turns served verbatim from _retrieveHistory,
                                 # lower it for smaller demo conversations
MAX_FALLBACK_TURNS = 200         # newest turns served when recall is unavailable
MAX_VECTOR_LEG_CANDIDATES = 48   # vector leg candidate depth before selection
MAX_RECALL_ITEMS = 24            # hard ceiling on recall bullets
MAX_RECALL_CHARS = 16_000        # recall block budget in display chars (~4K tokens)
MAX_RECALL_ITEM_CHARS = 4000     # recalled user-utterance chars per turn
```
`MAX_VECTOR_LEG_CANDIDATES`, `MAX_RECALL_ITEMS`, and `MAX_RECALL_CHARS` are used
in hybrid-search (`llmRAG`) to fuse a keyword leg with this vector leg without
re-tuning the plumbing.

Next add the embedding response types, matching the OpenAI embeddings wire shape for
(de)serialization:
```py
# OpenAI embeddings response: {"data": [{"embedding": [...], ...}, ...]}
class EmbeddingData(Struct):
    embedding: list[float] = []

class EmbeddingResponse(Struct):
    data: list[EmbeddingData] = []
```

### <code>_promptPlaintext()</code>

The user's messages of one turn are unwrapped from the prompt, stored as a BLOB in the `turns`
table, on demand. The plaintext of the messages will be derived, never stored, and included in
the recalled turn's bullet. The extraction is **per-message**: the messages array in the BLOB
is decoded as a list of opaque values, each message then further decoded individually. A message whose content
is a multimodal array contributes its text parts. So a malformed message skips
itself instead of erasing the whole extraction (which the all-or-nothing `list[Message]` decode
would do, silently):
```py
class PromptMessage(Struct):
    role: str | None = None
    content: Raw | UnsetType = UNSET

class ContentPart(Struct):
    text: str | None = None

def _contentText(content: Raw) -> Iterator[str]:
    body = bytes(content)
    match body[:1]:
        # string content decodes directly
        case b'"':
            try:
                yield json.decode(content, type=str)
            except DecodeError:
                return
        # array content (multimodal) yields its text parts
        case b'[':
            try:
                parts = json.decode(content, type=list[ContentPart])
            except DecodeError:
                return
            yield from (part.text for part in parts if part.text)

def _messageText(raw: Raw) -> Iterator[str]:
    try:
        message = json.decode(raw, type=PromptMessage)
    except DecodeError:
        return
    if message.role == "user" and message.content is not UNSET:
        yield from _contentText(message.content)

def _promptPlaintext(promptJson: bytes | Raw) -> str:
    try:
        messages = json.decode(promptJson, type=list[Raw])
    except DecodeError:
        return ""
    return "\n".join(text for raw in messages for text in _messageText(raw))
```

### <code>_embedText()</code> and <code>_blobFromUnit()</code>

The `_embedText()` function is where the embed pipeline lives. First add the module state it
uses. The `localEmbedLock` serializes local embeds one at a time: we don't know whether 
`fastembed-py` is thread safe. The lock both caps concurrent inferences and makes the concurrency
contract explicit.
```py
localEmbedLock = threading.Lock()
_embedLongInputWarned = False

async def _embedText(state, text: str) -> list[float]:
    global _embedLongInputWarned
    embed = state.runners.embed
    if embed is None:
        raise RuntimeError("no embedding runner configured")

    # handle warn-once

    if embed.local is not None:
        # handle local embed
    else:
        # handle cloud embed
    # handle accept
```
The warn-once latch logs a warning once if the input to be embedded is longer than what the model would accept. The local model truncates internally at ~512 tokens (approx. ~2K chars), so
the embedding and vector search still works, but only on the first 512 tokens of the text.
A cloud provider may also truncate (at ~24K chars) but could also send an HTTP 4xx error instead. Given such a
truncation warning, the only remediation is to switch to a different model that accepts longer
input for embedding. Replace `# handle warn-once` with:
```py
    inputCap = 2_000 if embed.local is not None else 24_000
    if not _embedLongInputWarned and len(text) > inputCap:
        _embedLongInputWarned = True
        print(f"embed input exceeds the ~{inputCap}-char embedder context; the "
              f"tail is truncated or rejected by the embedder, not by this check",
              file=sys.stderr)
```
Sending input for local embedding:
```py
        def embedLocal() -> list[float]:
            with localEmbedLock:
                return next(state.embedModel.embed([text])).tolist()
        vec = await asyncio.wait_for(asyncio.to_thread(embedLocal), 15.0)
        got = len(vec)
```
or for cloud embedding:
```py
        headers = {"Authorization": f"Bearer {embed.api.key}"} if embed.api.key else {}
        response = await state.client.post(
            f"{embed.api.url}/v1/embeddings",
            json={"model": embed.model, "input": [text]},
            headers=headers,
            timeout=15.0,
        )
        if response.status_code != HTTPStatus.OK:
            raise RuntimeError(f"embedding runner returned {response.status_code}")

        parsed = json.decode(response.content, type=EmbeddingResponse)
        vec = parsed.data[0].embedding if parsed.data else []
        got = len(vec)
```
Embedding fails if there's a dimension mismatch. A zero or non-finite norm (a degenerate provider
response) would rank as garbage everywhere it is used, so it is rejected and should also be treated
as failed embedding. Otherwise a unit-normalized vector is returned. Replace `# handle accept` with:
```py
    if got != embed.dim:
        raise RuntimeError(f"embedding dim {got}, expected {embed.dim}")
    norm = math.sqrt(sum(value * value for value in vec))
    if not math.isfinite(norm) or norm <= 0.0:
        raise ValueError(f"degenerate embedding norm {norm}")
    for i, v in enumerate(vec):
        vec[i] = v / norm
    return vec
```

Here's the helper function to convert unit-normalized vector to BLOB. We lose a bit of precision but the loss is immaterial for our use case (ranking under `1 - dot`):
```py
def _blobFromUnit(embedding: list[float]) -> bytes:
    return struct.pack(f"<{len(embedding)}f", *embedding)
```

### <code>_recallGate()</code>, <code>_recallBlock()</code>, and <code>_recallTurns()</code>

Have we accumulated enough turns to instigate a semantic search (*the gate*), and
if so what's the oldest turn (*the floor*) to mark the boundary between *history* and *recall*? To answer this question, we do an SQL query for at least `MAX_RECENT_TURNS`
completed turns, and determine the oldest `turnID` of them. The same query template is used to retrieve `MAX_FALLBACK_TURNS` when recall has
no result. The query retrieves only completed turn. In-flight turn and incomplete turns (e.g., cut
off due to token limit) are not counted. Staying inside `pensieve.py`, add:
```py
async def _recallGate(rwdb: aiosqlite.Connection, appID: str, limit: int) -> tuple[int, int]:
    row = await (await rwdb.execute(
        "WITH last AS ("
        " SELECT turnID, ROW_NUMBER() OVER (ORDER BY turnID DESC) AS rn"
        " FROM turns WHERE appID = ? AND completed = 1"
        " ORDER BY turnID DESC LIMIT ?)"
        " SELECT COUNT(*), COALESCE(MIN(CASE WHEN rn <= ? THEN turnID END), 0) FROM last",
        (appID, limit + 1, limit),
    )).fetchone()
    assert row is not None  # aggregate without GROUP BY always returns exactly one row
    return row[0], row[1]
```

The [mechanism for recall](llmVec#reconstructing-context) is embodied in the
`_recallBlock()` function. It returns the recalled result and the `turnID` the furthest back in (`floor` of) history before recall. The recalled result is returned as a list of `Recall` *bullets*:
```py
class Recall(Struct):
    turnID:    int
    prompt: str

async def _recallBlock(state, rwdb: aiosqlite.Connection, appID: str, prompt: str) -> tuple[list[Recall], int]:
    try:
        turnCount, scanFloor = await _recallGate(rwdb, appID, MAX_RECENT_TURNS)
        if turnCount <= MAX_RECENT_TURNS:
            # 0..=MAX_RECENT_TURNS turns: the window serves everything, floor stays 0
            return [], 0
            
        recall = await _recallTurns(state, rwdb, appID, prompt, scanFloor)
        if recall:
            return recall, scanFloor
            
    except Exception as e:
        print(f"recall failed (serving the fallback window): {e}", file=sys.stderr)
        
    _, floor = await _recallGate(rwdb, appID, MAX_FALLBACK_TURNS)
    return [], floor
```
With `MAX_RECENT_TURNS` or fewer completed turns the window serves everything and the floor
stays 0. A non-empty recall narrows the floor to the scan boundary. Every other miss---failed recall,
empty scan pool---keeps the bounded fallback window: an empty pool means candidates were filtered
out, not that nothing older exists. Every degradation serves the bounded `MAX_FALLBACK_TURNS` window and the
function determines and return the `turnID` that `retrieveHistory()` should start to retrieve the fallback turns, for a `MAX_FALLBACK_TURNS` number of them.

`_recallBlock()`'s positive path reduces recall to a similarity question: which completed turns
does the current prompt most resemble? `_recallTurns()` is where that question is
answered---`_recallBlock()` calls it to construct the list of recalled result. To do
its work, `_recallTurns()` first calls `_embedText()` to turn the prompt into a query vector.
Then it performs the vector scan. The function guards up front: with no embed runner or no
extension registered, the scan is skipped silently and the ladder degrades to the fallback
window:
```py
async def _recallTurns(state, rwdb: aiosqlite.Connection, appID: str, prompt: str, scanFloor: int) -> list[Recall]:
    if state.runners.embed is None or state.vectorOptions is None:
        return []
    embedding = await _embedText(state, prompt)
    blob = _blobFromUnit(embedding)

    # handle vector scan and hydrate

    return recall
```
The vector scan reads `sqlite-vector`'s internal table of the turboquant-compressed
`embedding` column and ranks the entries by cosine distance to the prompt's query vector.
SQLite/sqlite-vector doesn't allow us to apply any filter during the semantic scan. Instead, we
filter for entries as they stream out from sqlite-vector's `vector_quantize_scan()` for those
belonging to the prompt's `appID` and older than `scanFloor` (in a lazy manner similar to Swift's
`LazySequence` or Kotlin's `Sequence` or the `map()`/`filter()` helper functions of Python or
JavaScript ES2025's `Iterator`). We return the list once we have accumulated `MAX_VECTOR_LEG_CANDIDATES`
entries. (In contrast, a list of `MAX_VECTOR_LEG_CANDIDATES` globally top ranked entries 
may not contain any belonging to `appID`.) The list returned contains only the `turnID`'s of the winning entries. Replace `# handle vector scan and hydrate` with:
```py
    async with rwdb.execute(
        "SELECT v.rowid"
        " FROM vector_quantize_scan('turns','embedding', ?) AS v"
        " JOIN turns t ON t.turnID = v.rowid"
        " WHERE t.appID = ? AND t.turnID < ?"
        " ORDER BY v.distance LIMIT ?",
        (blob, appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES),
    ) as cur:
        ids = [row[0] for row in await cur.fetchall()]
    if not ids:
        return []

    pool = ids[:MAX_RECALL_ITEMS]
    async with rwdb.execute(
        "SELECT turnID, prompt FROM turns WHERE turnID IN (SELECT value FROM json_each(?))",
        (json.encode(pool).decode(),),
    ) as cur:
        byID = {row[0]: row[1] for row in await cur.fetchall()}
```

The list of winners is ranked by their cosine distance to the query vector. With this list in hand,
we retrieve the winners' prompts from the `turns` table by their `turnID`s. Up to
`MAX_RECALL_ITEM_CHARS` characters of each winner's prompt messages may be put into the winner's
`bullet` in the recalled list. The recall list itself has a budget of `MAX_RECALL_CHARS` characters.
Bullets fill this list in distance rank order. A bullet too large to fit in the remaining space is
skipped but smaller, lower ranking bullets can continue to fill the remaining space. Add to the above: 
```py
    recall: list[Recall] = []
    remaining = MAX_RECALL_CHARS
    for turnID in pool:
        if turnID not in byID:
            continue
        # cap the per-turn display text in place: one pass, no second payload
        prompt = _promptPlaintext(byID[turnID])[:MAX_RECALL_ITEM_CHARS]
        if not prompt:
            continue
        cost = len(prompt)
        if cost > remaining:
            continue
        remaining -= cost
        recall.append(Recall(turnID, prompt))
```

When `recall` comes back non-empty, `_recallMessage()` injects it as a single system message ahead of the
`history`:
```py
def _recallMessage(recall: list[Recall]) -> Raw:
    from handlers import Message  # call-time: handlers imports pensieve at startup
    return Raw(json.encode(Message(
        role="system",
        content="Semantic search results from earlier turns in this conversation matching current prompt:\n"
            + "".join(f"- [turn {item.turnID}] {item.prompt}\n" for item in recall),
    )))
```
The import sits inside the function because `handlers.py` imports `pensieve.py` at startup;
a top-level import would be circular.

We're done with `pensieve.py`. Save and exit the file.

## <code>structured.py</code>

Create a new source file:
```bash
server$ vi structured.py
```

As usual, add the imports first:
```py
from __future__ import annotations

from collections.abc import Callable
from enum import IntEnum, auto
from typing import Annotated

from msgspec import Meta, Struct, json
```

We use `msgspec` to derive the JSON Schema from Python's `CompletionSummary` class. Doing so ensures
that the two representations of the format will always stay in sync.

A JSON object is only well-formed once complete, so `msgspec.json.decode` can hand you the `completion`
string only after the *whole* document has arrived---which would defeat streaming. Instead we
take advantage of OpenAI's predictable byte stream to build a lexer that honors only the simple
grammar that a `"` terminates a string only when not preceded by an unpaired backslash. This
allows us to easily recognize the transition between `completion` and `summary`, forwarding
completion tokens to the front-end immediately and accumulating summary tokens for embedding at
the end of stream.

### <code>CompletionSummary</code> and <code>structuredResponseFormat</code>

The type the structured output `response_format` wire schema is derived from:
```py
# msgspec copies Meta's description verbatim into the schema's description.
class CompletionSummary(Struct, forbid_unknown_fields=True):
    completion: Annotated[str, Meta(description="The complete response text for the user.")]
    summary: Annotated[
        str,
        Meta(
            description=(
                'A concise, deanaphorized summary for semantic retrieval: restate '
                'what the user asked and what was concluded, using the explicit '
                'entity and topic names that appear in the conversation. No '
                'pronouns (it, they, this, that) and no back-references — every '
                'sentence must make sense alone, as a standalone record in a '
                'vector store. Only names actually present in the conversation; '
                'no invented entities, no boilerplate framing ("The user asked '
                'about... and the assistant explained...").'
            )
        ),
    ]
```
Struct declaration order already guarantees that `completion` will be generated before `summary`.
The `Meta` descriptions are emitted as the `description` fields of the
generated schema; the LLM reads them as its instructions for what belongs in each field.
`forbid_unknown_fields` turns into `additionalProperties: false` field required by OpenAI. Further,
neither field is optional, causing them to be converted to be `required`, as required.

The following code puts the JSON Schema `msgspec` generated from `CompletionSummary` into a JSON
packet that can be sent to the LLM. The JSON packet is built once at import time and re-used with each
request:
```py
def _completionSummaryResponseFormat() -> bytes:
    schema = json.schema(CompletionSummary)
    schema.pop("$schema", None)
    schema.pop("title", None)
    envelope = {
        "type": "json_schema",
        "json_schema": {"name": "completion_summary", "strict": True, "schema": schema},
    }
    return json.encode(envelope)

structuredResponseFormat = _completionSummaryResponseFormat()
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

Add the following to `structured.py`, below `structuredResponseFormat`:
```py
class LexPhase(IntEnum):
    ObjectStart = auto()  # expect '{'
    Key = auto()          # expect opening '"' of a property name
    KeyName = auto()      # capturing property-name bytes
    Colon = auto()        # expect ':' after a property name
    Value = auto()        # expect the value's opening '"'
    InString = auto()     # inside a string value; target classifies spans
    AfterValue = auto()   # expect ',' (next property) or '}' (end)
    Done = auto()

class LexTarget(IntEnum):
    Completion = auto()
    Summary = auto()

type LexSink = Callable[[LexTarget, str], None]

_LEXER_KEY_CAP = 16
```

Here's the finite state machine representation of the lexer. 
```py
class CompletionLexer:
    __slots__ = ("phase", "target", "inEscape", "key", "completionSeen",
                 "summarySeen", "fallback")

    def __init__(self):
        self.phase = LexPhase.ObjectStart
        self.target = LexTarget.Completion
        self.inEscape = False
        self.key: list[str] = []
        self.completionSeen = False
        self.summarySeen = False
        self.fallback = False

    # Shared-transition table: accepted character(s) → next phase, plus an
    # optional pre-transition hook run before the phase assignment. Stored
    # unbound — hooks are called as hook(self).
    _TRANSITIONS = {
        LexPhase.ObjectStart: ({'{': LexPhase.Key}, None),
        LexPhase.Key:         ({'"': LexPhase.KeyName}, lambda self: self.key.clear()),
        LexPhase.Colon:       ({':': LexPhase.Value}, None),
        LexPhase.Value:       ({'"': LexPhase.InString}, lambda self: setattr(self, "inEscape", False)),
        LexPhase.AfterValue:  ({',': LexPhase.Key, '}': LexPhase.Done}, None),
    }

    # process the stream feed

```

Now process the stream:
```py
    def feed(self, fragment: str, sink: LexSink) -> str | None:
        i = 0
        while i < len(fragment):
            match self.phase:
                case (
                    LexPhase.ObjectStart
                    | LexPhase.Key
                    | LexPhase.Colon
                    | LexPhase.Value
                    | LexPhase.AfterValue
                ):
                    # handle the shared transition

                case LexPhase.KeyName:
                    # handle KeyName

                case LexPhase.InString:
                    # handle InString

                case LexPhase.Done:
                    i = len(fragment)
        return None
```

Five of the phases---`ObjectStart`, `Key`, `Colon`, `Value`, and `AfterValue`---share one arm:
whitespace advances in place; the transitions themselves are tabulated---`_TRANSITIONS` resolves
each phase's accepted character to the next state, with the two side effects applied as
pre-assignment hooks before the phase changes; any other character
means the stream is not the envelope we promised and latches fallback from the current position:
```py
                    ch = fragment[i]
                    if ch in ' \t\n\r':
                        i += 1
                    else:
                        targets, hook = self._TRANSITIONS[self.phase]
                        nxt = targets.get(ch)
                        if nxt is None:
                            return self._latch(fragment, i)
                        if hook: hook(self)
                        self.phase = nxt
                        i += 1
```

`KeyName` binds the capture target when the property name closes---an unknown or duplicate
property is a schema violation and latches fallback from the key's opening quote (best
effort: a key that began in an earlier fragment, or overran the cap, clamps to the fragment
start):
```py
                    # residue must start at the key's opening quote; a key that
                    # began in an earlier fragment (or overran the cap) clamps
                    # to the fragment start — best effort
                    from_ = max(i - len(self.key) - 1, 0)
                    if fragment[i] == '"':
                        if not self._resolveTarget():
                            return self._latch(fragment, from_)
                        self.phase = LexPhase.Colon
                        i += 1
                    else:
                        if len(self.key) >= _LEXER_KEY_CAP:
                            return self._latch(fragment, from_)   # oversized key
                        self.key.append(fragment[i])
                        i += 1
```

`InString` is the hot path---a string still open at the end of a fragment is simply unfinished;
the next fragment continues it. A document truncated mid-string does not latch: an incomplete
document is a stalled provider, and the stream-end write still lands `completed = 0`.
```py
                    spanStart = i
                    closed = False
                    while i < len(fragment):
                        if self.inEscape:
                            self.inEscape = False
                            i += 1
                            continue
                        atBackslash = fragment.find('\\', i)
                        atQuote = fragment.find('"', i)
                        at = atBackslash if atQuote == -1 else atQuote if atBackslash == -1 else min(atBackslash, atQuote)
                        if at == -1:
                            i = len(fragment)
                            break
                        if fragment[at] == '\\':
                            self.inEscape = True
                            i = at + 1
                        else:
                            self._emit(spanStart, at, fragment, sink)
                            self.phase = LexPhase.AfterValue
                            i = at + 1
                            closed = True
                            break
                    if not closed:
                        self._emit(spanStart, i, fragment, sink)
```

`Done` discards the rest of the fragment---strict providers emit nothing after the closing
brace (its arm is already in the skeleton).

Three helpers close the class. `_resolveTarget()` classifies the captured key; unknown or
duplicate keys are forbidden by strict mode:
```py
    # Closing quote seen, determine if it closes a "completion" or "summary"
    def _resolveTarget(self) -> bool:
        match "".join(self.key):
            case "completion" if not self.completionSeen:
                self.target = LexTarget.Completion
                self.completionSeen = True
                return True
            case "summary" if not self.summarySeen:
                self.target = LexTarget.Summary
                self.summarySeen = True
                return True
            case _:
                return False

    # fallback triggered/latched on violation:
    def _latch(self, fragment: str, start: int) -> str:
        self.fallback = True
        return fragment[start:]

    def _emit(self, start: int, end: int, fragment: str, sink: LexSink) -> None:
        if start >= end: return
        sink(self.target, fragment[start:end])
```
The lexer hands its spans to the decode machinery, which we'll build in the next
section.

### Incremental decoding: <code>escapeFrame()</code>

Two functions and a type finish the file. The function `_pushEscape()` maps one escaped
character to its decoded form. The spans the lexer emits are raw JSON
*string bodies*: the simple escapes (`\n`, `\t`, `\"`, ...) are decoded once, here. So the database
can store decoded text directly, without any end-of-stream unescape. `\uXXXX` passes through
verbatim into the client stream and the database capture---a known limitation. Full support
would mean carrying a partial `\u` prefix across chunk boundaries for all three sinks. That is
too complicated to be worth the *rare* occurrence:
```py
def _pushEscape(ch: str, frame: list[str]) -> None:
    match ch:
        case 'n': frame.append('\n')
        case 'r': frame.append('\r')
        case 't': frame.append('\t')
        case '"': frame.append('"')
        case '\\': frame.append('\\')
        case '/': frame.append('/')
        case 'b': frame.append('\b')
        case 'f': frame.append('\f')
        case 'u': frame.append('\\u')
        case _: frame.append('\\'); frame.append(ch)
```

The function `escapeFrame()` is the incremental decoder shared by all three sinks---the client
stream and the completion and summary accumulators. It decodes the simple JSON escapes,
passes `\uXXXX` through verbatim, and withholds a trailing backslash across
span/chunk boundaries via `pending` — an empty span must not consume it. The decoder
consumes the escaped partner as a whole character. A malformed provider escape
followed by a multi-byte character must degrade to raw pass-through and not raise:
```py
def escapeFrame(span: str, frame: list[str], pending: bool) -> bool:
    rest = span

    # handle pending

    # handle backslash loop

    # handle tail
```

The pending arm: a backslash withheld by the previous call pairs with this span's first
character:
```py
    if pending:
        # an empty span must not consume the withheld backslash
        if rest:
            _pushEscape(rest[0], frame)
            rest = rest[1:]
            pending = False
```

The backslash loop: `find` locates each backslash, so whole runs of ordinary text copy with
a single append. Only the escape bytes are handled individually. A backslash at the very end
of the span withholds itself by returning `True`:
```py
    while (at := rest.find('\\')) != -1:
        frame.append(rest[:at])
        if at + 1 < len(rest):
            _pushEscape(rest[at + 1], frame)
            rest = rest[at + 2:]
        else:
            return True
```

The tail appends the rest verbatim:
```py
    frame.append(rest)
    return pending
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
```py
class Capture:
    def __init__(self) -> None:
        self.text: list[str] = []
        self.pending = False

    def push(self, span: str) -> None:
        self.pending = escapeFrame(span, self.text, self.pending)

    def flushPending(self) -> bool:
        if not self.pending:
            return False
        self.text.append("\\")
        self.pending = False
        return True
```

We're done with `structured.py`. Save and exit the file.

## <code>handlers.py</code>

Edit `handlers.py`:
```bash
server$ vi handlers.py
```

Update the imports at the top of the file:
- add `import asyncio`
- add `import sqlite3`
- add to `from msgspec`: `DecodeError, ValidationError` 
- remove `import msgspec`
- and add the following two lines:
```py
from structured import Capture, CompletionLexer, LexTarget
from pensieve import _recallBlock, _recallMessage, _promptPlaintext, _embedText, _blobFromUnit, MAX_RECALL_ITEM_CHARS
```

Two of the `recall` global constants are kept in `handlers.py` because their only consumers are here. We also add three constants to pace the end-of-stream summary embedding process.
```py
MAX_HISTORY_BYTES = 64_000  # replayed-window budget in JSON bytes (~16K tokens)
MAX_EMBED_ITEM_CHARS = 4000 # caps the completion fallback in end-of-stream outcome triage

EMBED_CONCURRENCY = 4                   # max number of outstanding embeddings
_embedGate = asyncio.Semaphore(EMBED_CONCURRENCY)
_embedTasks: set[asyncio.Task] = set()  # for shutdown cleanup
```

Make the `OpenAIRequest` struct `kw_only` and add `response_format` field:
```py
class OpenAIRequest(Struct, omit_defaults=True, kw_only=True):
    # ...
    max_tokens: int | None = None
    response_format: Raw = Raw()
```
A request that already carries a client-supplied `response_format` is forwarded verbatim
instead of silently dropped.

Providers may omit `delta` on the
last chunk. Since `delta` is a required field, this would cause the whole chunk to fail deserialization,
causing us to lose the `finish_reason` field with it. We need the `finish_reason` field as truncation signal that must reach the accumulator, hence `delta` gets a default value. Replace your definition of `OpenAIChoice` with:
```py
class OpenAIChoice(Struct):
    delta:         OpenAIDelta = field(default_factory=OpenAIDelta)
    finish_reason: str | None = None
```

Replace your `OpenAIResponse` definition with:
```py
class OpenAIResponse(Struct):
    choices: list[OpenAIChoice] = []  # so as to automatically skip control messages
    model: str | None = None          # echoed to front-end when creating the synthetic OpenAIResponse
                                      # wrapper for structured output completion
```

Add `_logServerErr`:
```py
def _logServerErr(clientIP: str, errmsg: str) -> PlainTextResponse:
    logger.warning(f"{HTTPStatus.INTERNAL_SERVER_ERROR} | {clientIP} |")
    return PlainTextResponse(status_code=HTTPStatus.INTERNAL_SERVER_ERROR, content=errmsg)
```

### <code>_retrieveHistory()</code> with a floor and a budget

Compared to the `llmChat` version, the job of `_retrieveHistory()` here changes in two ways:
1. retrieve only completed turns for inclusion in history, starting from the `floor` of history 
   (`scanFloor` above, which holds the oldest/smallest `turnID` to be included), and
2. bound the size of returned history by `MAX_HISTORY_BYTES`.

The function relies on the `completed` column of the `turns` table to determine if a turn
is completed. Only turns with `completed = 1` shall be included. A failed turn has `prompt`
but no `completion` in its turn. Including failed turns in history would stack consecutive 
unanswered user prompts into every payload. As with the earlier version, however, 
`_retrieveHistory()` must still append the current, incomplete turn to history. To do
this the function needs to know the current turn's `turnID`. The return type of `_retrieveHistory()`
also becomes a list of raw JSON values, not typed `Message`s.

We are rewriting `_retrieveHistory()` completely. Remove your existing one to be replaced
by the one below:
```py
async def _retrieveHistory(rwdb: aiosqlite.Connection, appID: str, minTurnID: int, currentTurnID: int) -> list[Raw]:

    # estimate sum total of qualified turns of appID

    # select qualified turns and fit history budget

    # retrieve qualified turns, ordered by insertion

    history: list[Raw] = []
    for turn in turns:
        
        # append turn's messages array to history

        # re-construct assistant's completion and append to history

    return history
```

To construct the history to return, the function first estimates the sum total of the
sizes of all qualified turns. The size of a turn is computed as the sum of its `prompt`,
`reasoning`, and `completion` column sizes. Add to the top of the function:
```py
    async with rwdb.execute(
        "SELECT turnID, length(prompt) + COALESCE(length(reasoning), 0) + COALESCE(length(completion), 0)"
        " FROM turns"
        " WHERE appID = ? AND turnID >= ? AND (turnID = ? OR completed = 1)"
        " ORDER BY turnID ASC",
        (appID, minTurnID, currentTurnID)
    ) as cur:
        sizes = list(await cur.fetchall())
```

To fit the history within the `MAX_HISTORY_BYTES` budget, the function drops the oldest of the
qualified turns in turn until the what remains fits the budget or only the newest turn is left.
The newest turn will always be included even if it alone breaks the budget. When computing
*recall* above, we also set the `scanFloor` to give us history of either `MAX_RECENT_TURNS`
or `MAX_FALLBACK_TURNS` number of turns. Here we further impose that history cannot be larger
than `MAX_HISTORY_BYTES` even if that means dropping some turns within the allowed
number of turns.
```py
    total = sum(size for _, size in sizes)
    drop = 0
    while drop + 1 < len(sizes) and total > MAX_HISTORY_BYTES:
        total -= sizes[drop][1]
        drop += 1
```

Once the turns to be included in history is settled, we retrieve them from the `turns` table:
```py
    survivors = [row[0] for row in sizes[drop:]]
    async with rwdb.execute(
        "SELECT turnID, prompt, reasoning, completion FROM turns"
        " WHERE turnID IN (SELECT value FROM json_each(?))"
        " ORDER BY turnID ASC",
        (json.encode(survivors).decode(),)
    ) as cur:
        turns = [Turn(*row) for row in await cur.fetchall()]
```

As in the earlier version, we next create a messages array from the prompt of each turn. However, here we keep each message in `Raw` instead of 
deserialized into a `Message` type. Replace `# append turn's messages array to history` with:
```py
        if turn.prompt:
            try:
                history.extend(json.decode(turn.prompt, type=list[Raw]))
            except DecodeError:
                pass
```
In the `llmChat` version, we assumed a completed turn must always have a non-empty `completion`.
It turns out some misbehaving models or misconfigured runner could have the completion sent
as `reasoning`, with empty `completion` but `finish_reason: stop`, resulting in the turn
being marked `completed = 1` in the `turns` table. The following "rescues" the alleged completion 
from reasoning. Then append to history the re-constructed `content` as `"assistant"`'s completion:
```py
        if turn.completion or turn.reasoning:
            content = (turn.reasoning + "\n\n" + turn.completion) if turn.reasoning and turn.completion else (turn.completion or turn.reasoning)
            history.append(Raw(json.encode(Message(role="assistant", content=content))))
```

### <code>_yieldSse()</code> and the <code>SseAccumulator</code>

In addition to streaming completion tokens and accumulating them for insertion into the database,
`_yieldSse()` must now handle summary tokens. The completion tokens themselves now sit nested inside
a structured output JSON schema, along with the summary. The function must identify and
segregate the `completion` tokens from the `summary` tokens and handle them separately. Summary
tokens are accumulated and used to generate embedding for semantic search at the end of the stream.
Completion tokens's handling mirror how they were handle in in `llmChat`: each token is yielded 
to the front-end agent as they arrive, to preserve the streaming nature of LLM completion,
and also accumulated for insertion into the database at the end of stream.

The frontends expect its LLM completion stream to be compatible with OpenAI Chat Completion API. To
satisfy that expectation, `_yieldSse()` wraps each completion token extracted from its
structured-output JSON nest in a synthesized `OpenAIResponse` JSON object (`_textPacket()` below).
The function then yields these synthesized `OpenAIResponse` packets to the frontend in an SSE
stream, as default `Message` events.

Further, LLM reasoning tokens are still arriving in the original `OpenAIResponse` form. The
function simply forward these to the frontend alongside the synthesized ones carrying completion
tokens, all the while accumulating them for insertion to the database as per the `llmChat` version.
To inform the frontends of the LLM model used, `_yieldSse()` also records this information from
the LLM completion and forwards it in the synthesized `TextPacket`.

First, replace your `SseAccumulator` definition with the one below that
has been adapted to `_yieldSse()`'s new needs. `Capture` and `CompletionLexer` are imported
from `structured.py`:
```py
class SseAccumulator(Struct):
    reasoning:     list[str] = field(default_factory=list)
    completion:    Capture    = field(default_factory=Capture)
    summary:       Capture    = field(default_factory=Capture)
    finishReason:  str | None = None
    model:         str | None = None
    lexer:         CompletionLexer = field(default_factory=CompletionLexer)
```

Add the definition of `_textPacket()` to create *synthetic* (a.k.a., fake) `OpenAIResponse`:
```py
def _textPacket(text: str, model: str | None) -> str:
    packet: dict[str, object] = {"choices": [{"delta": {"content": text}}]}
    if model:
        packet["model"] = model
    return json.encode(packet).decode()
```

With its new responsbilities, `_yieldSse()` now has a new signature and
a helper function for incremental structured output decoding:
```py
async def _yieldSse(
    response: Response,
    acc: SseAccumulator,
    isStructured: bool,
) -> AsyncGenerator[dict[str, str]]:
    sseEvent = SseEvent.Message
    eventName = ''
    accCompletion = acc.completion.text.append
    accReasoning = acc.reasoning.append    

    # incremental structured output decoding
    def sink(target: LexTarget, data: str) -> None:
        if target is LexTarget.Completion:
            acc.completion.push(data)
        else:
            acc.summary.push(data)
```

The rest of the original code follow. When you get to `if sseEvent == SseEvent.Message:`,
replace the block inside the `if` statement up to the matching `else` with:
```py
                    try:
                        openAIResponse = json.decode(tagline, type=OpenAIResponse)
                        suppressTagline = False
                        if openAIResponse.model:
                            acc.model = openAIResponse.model
                        if openAIResponse.choices:
                            choice = openAIResponse.choices[0]
                            if choice.finish_reason:
                                # terminal signal: providers send it on the final content
                                # chunk or a trailing empty-delta chunk; last write wins
                                acc.finishReason = choice.finish_reason
                            delta = choice.delta
                            if isStructured and delta.content:

                                # parse structured output

                            else:

                                # parse non-structured output

                        # convey LLM completion stream to client:
                        # yield clean SSE event (key:value line)  
                        if not suppressTagline:
                            yield {"data": tagline}
                    except Exception as e:
                        yield {"event": "error", "data": json.encode(str(e)).decode()}
```
The `suppressTagline` flag prevents double-yielding of structured chunks.

We parse the structured output response using the new `SseAccumulator`, under `# parse structured output`:
```py
                                suppressTagline = True
                                if acc.lexer.fallback:
                                    accCompletion(delta.content)
                                    yield {"data": _textPacket(delta.content, acc.model)}
                                else:
                                    mark = len(acc.completion.text)
                                    fell = acc.lexer.feed(delta.content, sink)
                                    spansEnd = len(acc.completion.text)

                                    if fell is not None:
                                        flushedBackslash = acc.completion.flushPending()
                                        acc.summary.flushPending()
                                        accCompletion(fell)

                                    if spansEnd > mark:
                                        yield {"data": _textPacket("".join(acc.completion.text[mark:spansEnd]), acc.model)}
                                    if fell is not None:
                                        if flushedBackslash:
                                            yield {"data": _textPacket("\\", acc.model)}
                                        yield {"event": "error", "data": json.encode("structured output schema violation; passing raw text through").decode()}
                                        yield {"data": _textPacket(fell, acc.model)}
```

Non-structured output is parsed as in `llmChat`, adapted to the new `SseAccumulator`, 
under `# parse non-structured output`:
```py
                                # the following three fields usage should be mutually exclusive
                                if delta.content:
                                    # assemble response tokens into full completion
                                    accCompletion(delta.content)
                                elif delta.reasoning_content:
                                    # some models (e.g., Qwen, Deepseek) stream their reasoning
                                    accReasoning(delta.reasoning_content)
                                elif delta.reasoning:
                                    accReasoning(delta.reasoning)
```

Still inside the `try` after the `async for`, right before the `finally`, we handle stream
end flush:
```py
        # withheld backslash from any split escape flushes when the stream ends
        if acc.completion.flushPending():
            yield {"data": _textPacket("\\", acc.model)}
        acc.summary.flushPending()
```

Then add an `except` block for the `try` **before** the `finally` to handle mid-stream error
(so you end up with a `try/except/finally`):
```py
    except httpx.HTTPError as e:
        # flush any withheld escape backslash first before the error
        if acc.completion.flushPending():
            yield {"data": _textPacket("\\", acc.model)}
        acc.summary.flushPending()
        # yield upstream read fail as SSE error event
        yield {"event": "error", "data": json.encode(f"upstream read failed: {e}").decode()}
```
A mid-stream read failure must flush a withheld split-escape backslash exactly like a normal 
stream end---before the error event. Otherwise, the front-end will see the error first and
a stray text packet containing `\` after.

### <code>llmsearch()</code>

Finally, the handler itself. The handler `llmsearch()` has the same
signature as `llmchat()`. Delete your existing `llmchat()` handler. It is no longer
compatible with the new SSE stream handling functions.
```py
async def llmsearch(request: Request):
    clientIP = request.client.host if request.client else "Unknown"
    try:
        openAIRequest = json.decode(await request.body(), type=OpenAIRequest)
    except ValidationError as err:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, f"Invalid request body: {err}")
    except DecodeError as err:
        return _logClientErr(clientIP, HTTPStatus.BAD_REQUEST, f"Malformed JSON body: {err}")

    if openAIRequest.stream is not True:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, "stream must be true")

    rwdb: aiosqlite.Connection = request.app.state.rwdb

    # insert prompt

    # convert prompt to plaintext

    isStructured = not openAIRequest.response_format or bytes(openAIRequest.response_format) == b"null"
    try:
        
        # context assembly

        if isStructured:
            # retrieve JSON schema to be used with response_format
            openAIRequest.response_format = Raw(request.app.state.structured)
        # forward prompt to LLM runner (with response_format specified)
        response = await _routePrompt(request, openAIRequest)
        
    except Exception as e:
        try:
            await rwdb.execute("UPDATE turns SET completed = 0 WHERE turnID = ?", (turnID,))
        except Exception as degradeErr:
            print(f"turn {turnID} degrade write failed: {degradeErr}", file=sys.stderr)
        return _logServerErr(clientIP, str(e))

    # No available runner
    if response is None:
        try:
            await rwdb.execute("UPDATE turns SET completed = 0 WHERE turnID = ?", (turnID,))
        except Exception as degradeErr:
            print(f"turn {turnID} degrade write failed: {degradeErr}", file=sys.stderr)
        return _logClientErr(clientIP, HTTPStatus.SERVICE_UNAVAILABLE,
            "All available LLM providers are rate limited or offline.")

    # handle the SSE stream
```

Insert the arriving prompt to the `turns` table as we did in `llmChat`, no changes:
```py
    try:
        # save prompt to db in an atomic transaction
        turnID = (await rwdb.execute(
            "INSERT INTO turns (appID, prompt) VALUES (?, ?)",
            (openAIRequest.appID,
                openAIRequest.messages),
        )).lastrowid
    except Exception as e:
        return _logServerErr(clientIP, str(e))
```

The context we reconstruct to accompany the prompt on its way to the LLM, however, is no longer just
all the database entries belonging to the same `appID`, in chronological order. Instead, the context
now consists of a `recall` block and a `history` block as shown in [Figure 1 in the cover
page](llmVec#unified-context). The HTTP request itself will now carry a strict `response_format`.

Whereas previously we only insert the arriving prompt as a `Raw` as an SQL BLOB, we now need
to extract the user's *utterance*, converted into plain text, which we will store in the local
variable, `prompt` (a *totum pro parte*). The extraction is capped at `MAX_RECALL_ITEM_CHARS` as required
by its users.
```py
    prompt = _promptPlaintext(openAIRequest.messages)[:MAX_RECALL_ITEM_CHARS]
```

The plaintext `prompt` is used by `_recallBlock()` to perform semantic search, and
in the stream-end write in deciding whether to create embedding for this turn for semantic search at all.
Add the following code under `# context assembly`:
```py
        # create recall block with the prompt for semantic search
        recall, historyFloor = await _recallBlock(request.app.state, rwdb,
            openAIRequest.appID, prompt)

        # reconstruct history, with the current prompt appended
        history = await _retrieveHistory(rwdb, openAIRequest.appID, historyFloor, turnID)

        # add recall block to the front of history, _recallMessage() will set "role: system" on the message
        if recall:
            history.insert(0, _recallMessage(recall)) # one memmove of N pointers

        # attach recall+history as context+prompt to openAIRequest
        openAIRequest.messages = Raw(json.encode(history))
```

At the end of the `llmsearch()` function, we handle the stream, taking into account whether
the stream uses structured output, is malformed, or does not use structured output at all.
```py
    acc = SseAccumulator()

    return EventSourceResponse(_yieldSse(response, acc, isStructured),
        headers= { "Content-Type": "text/event-stream" },
        background=BackgroundTask(_writeTurnResult, request.app.state, rwdb, turnID, acc, prompt))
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
run as a separate `EventSourceResponse`'s `BackgroundTask`,
which the server executes after the response stream ends, including being disconnected.

`_writeTurnResult()` writes four of the five things of the turn a stream belongs to: the turn's
reasoning, completion, summary, and completed flag. Each SQLite database has only one write lock.
When `waloop()` runs `vector_quantize()`, it can hold the write lock for the whole *O*(*N*) transaction, *N*
being the length of the `embedding` column. If `_writeTurnResult()` experiences a write lock, it
retries five times, each after waiting SQLite `busy_timeout` (we configured to 5 secs). `_isBusy()`
returns `true`, causing a retry, only if the SQLite error message contains "database is locked",
otherwise it's an error. Put the following functions at the top level of your `handlers.py`.
```py
def _isBusy(err: Exception) -> bool:
    return isinstance(err, sqlite3.OperationalError) and "database is locked" in str(err)

async def _writeTurnResult(state, rwdb: aiosqlite.Connection, turnID: int, acc: SseAccumulator, prompt: str) -> None:
    acc.completion.flushPending()
    acc.summary.flushPending()
    completion = "".join(acc.completion.text)
    summary = "".join(acc.summary.text)
    reasoning = "".join(acc.reasoning)
    completed = 1 if acc.finishReason == "stop" else 0
    for attempt in range(5):
        try:
            await rwdb.execute(
                "UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?",
                (completion, summary, reasoning, completed, turnID),
            )
            break
        except Exception as e:
            if not _isBusy(e) or attempt == 4:
                print(f"turn {turnID} stream-end write failed: {e}", file=sys.stderr)
                return
                
    # end-of-stream summary embedding

```

With `response_format` set to a strict two-channel structured output, we expect to receive a summary
with every turn. Unfortunately not all models supports structured output or generates a summary
reliably for every stream. Or there could be a glitch in the returning stream. Either way, we end up
not having a summary at the end of the stream. When an expected summary does not materialize, even
though the stream has completed cleanly (`finish_reason: stop`), instead of excluding the stream
from semantic search forever, we generate a vector embedding of the turn's `completion` to be used
in semantic search. One happy consequence of this **outcome-based triage**, to decide whether
to embed the summary or the completion based on availability, is that it allows `harnessd`
to continue to work with requests that do not specify `response_format`! Add under `# end-of-stream summary embedding`:
```py
    if completed == 1 and state.runners.embed is not None and state.vectorOptions is not None:
        text = summary.strip()
        if not text:
            if len(completion) > MAX_EMBED_ITEM_CHARS:
                print(f"turn {turnID}: no summary; embedding the first "
                      f"{MAX_EMBED_ITEM_CHARS} of {len(completion)} chars", file=sys.stderr)
            text = completion[:MAX_EMBED_ITEM_CHARS]

        # do the embedding
```
Since completions can be long, especially when concatenated with reasoning from reasoning model, we
cap the text selected for embedding to `MAX_EMBED_ITEM_CHARS` (4K) characters. If a summary is
present, we prefer it for embedding over capped completion because summaries are dense record of the
turn by design, whereas a completion can be loose and wide ranging. 

If the turn has an empty prompt, or has a multi-modal prompt with no plaintext, we do not bother to
generate an embedding for the turn at all, even if it has a summary because it will be discarded
during history reconstruction--even if it were returned by semantic search. And of course, we wouldn't have
bothered embedding at all if we don't have access to an embedding model. Add under `# do the embedding`:
```py
        if text and prompt:
            embedTask = asyncio.get_running_loop().create_task(
                _embedTurnText(state, turnID, text))
            _embedTasks.add(embedTask)
            embedTask.add_done_callback(_embedTasks.discard)
```

### <code>embedTurnText()</code> and embedding concurrency

Of the five things of the turn a stream belongs to, `_embedTurnText()` handles embedding generation.
If `_embedTurnText()` successfully generates and inserts an embedding into the `turns` table,
it will then set the `snapshotDirty` flag. The next time the `waloop()` background task
runs, if the `snapshotDirty` flag is set, it will initiate `sqlite-vector`'s `vector_quantize()`, 
to turboquant-compress the whole `embedding` column of the `turns` table for semantic search.
The `_embedTurnText()` function itself runs as a background task. When a stream completed,
the front-end's HTTP request can be closed without waiting for the turn's embedding to finish.
```py
async def _embedTurnText(state, turnID: int, text: str) -> None:
    try:
        async with _embedGate:
            embedding = await _embedText(state, text)
        await state.rwdb.execute(
            "UPDATE turns SET embedding = ? WHERE turnID = ?",
            (_blobFromUnit(embedding), turnID),
        )
        state.snapshotDirty = True
    except Exception as e:
        print(f"turn embedding failed for turn {turnID}: {e}", file=sys.stderr)
```
Embedding models, including the local one linked into `harnessd`, can only tolerate so many
concurrent requests due to resource capacity. We use the `_embedGate` semaphore to
cap and pace out our outstanding embedding requests if they come in
a burst. If embedding fails, the turn will not be included in semantic search, but will stay in the `turns`
table and still participate in `history`, not `recall`, reconstruction, until they age out.

We're done with `handlers.py`. Save and exit the file.

## Test run

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo su
# You are now root, note the command-line prompt changed from '$' or '%' to '#'.
# You can do a lot of harm with all of root's privileges, so be very careful what you do.
server# source .venv/bin/activate
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# python3 harnessd.py
# Hit ^C to end the test
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# exit
# So that you're no longer root.
server$
```

With the local `fastembed` variant configured, the first time `harnessd` launches, it will
download the model into the cache directory before the server starts serving---be patient;
later startups load it from the cache. Watch the startup log: with `[embed]` configured you
should see the runner marked ACTIVE and no `sqlite-vector unavailable` lines. The cover
spec provides instructions on [Testing `/llmsearch` and semantic
recall](llmVec#testing-llmsearch-and-semantic-recall).

## References
- [sqliteai/sqlite-vector](https://github.com/sqliteai/sqlite-vector) (pip: `sqliteai-vector`)
- [msgspec: JSON Schema](https://jcristharif.com/msgspec/json-schema.html)
- [OpenAI: Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI: Create embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [fastembed: fast local embeddings](https://github.com/Anush008/fastembed-rs)
- [Python sqlite3: extension loading](https://docs.python.org/3/library/sqlite3.html#sqlite3.Connection.load_extension)
- [TurboQuant: vector quantization](https://arxiv.org/abs/2504.19874)

<hr>
Prepared by Sugih Jamin | Last updated November 11th, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
