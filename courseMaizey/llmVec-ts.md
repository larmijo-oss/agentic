---
layout: spec
render_with_liquid: false
---
# <code>TypeScript</code> with <code>Fastify</code>

### [Cover Page](llmVec)

We assume that your `harnessd` code base has all the code from the [`llmChat`](llmchat-ts)
tutorial.

## Add dependencies

Change to your `harnessd` folder and add new package dependencies:
```bash
server$ cd ~/agentic/harnessd
server$ pnpm install fastembed @sqliteai/sqlite-vector
server$ pnpm approve-builds onnxruntime-node
```
> `fastembed` powers the `[embed]` runner's *local* variant: it downloads a Hugging Face
> embedding model (ONNX) on first startup and serves embeddings from an in-process ONNX Runtime
> session---no PyTorch, no API key, no external service.

Edit `package.json`:
```bash
server$ vi package.json
```

An add `--external:fastembed --external:@sqliteai/sqlite-vector` to your `"build"` script

## <code>main.ts</code>

Edit `main.ts`:
```bash
server$ vi main.ts
```

Add the following to to the end of your import block to import `sqlite-vector`, 
but from their CJS package, for compatibility:
```ts
import { createRequire as createNodeRequire } from 'node:module'

const requireCJS = createNodeRequire(import.meta.url)
const { getExtensionPath } = requireCJS('@sqliteai/sqlite-vector') as {
    getExtensionPath: () => string
}
```

### <code>FastifyInstance</code>

In your `FastifyInstance` interface augmentation, add the following property after `runners: LlmRunners`:
```ts
        snapshotDirty: { value: boolean } // whether to rerun vector_quantize()
```

### <code>initDB()</code>: one connection, register on connect

The most performant SQLite library for Node.js is the synchronous `better-sqlite3`. Given the synchronous nature of `better-sqlite3`, a second dedicated database
connection for maintenance operations adds locking complexity when there is no
opportunity for concurrent access. Remove the following two lines from
`initDB()`:
```ts
    const waldb = new Database(HARNESS_DB_PATH, { fileMustExist: true, })
    waldb.exec(`PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;`)
    waloop(waldb)
```
We will call `waloop()` from the top level instead later. Also remove `waldb` from the
return statement of `initDB()`.

Update the `rwdb.exec()` operations to remove:
```ts
        PRAGMA read_uncommitted = TRUE;
```
The lack of concurrent read-write operations means reads do not see uncommitted writes.

The use of `sqlite-vector` requires each database connection that performs vector operations to register with `sqlite-vector` 
by calling `vector_init()`.  So that `initDB()` can perform the registration, we
need to passs it the dimensionality of the vector space. Change `initDB()`'s signature
to:
```ts
function initDB(vectorDim: number) {
```

We perform the registration of `rwdb` with `sqlite-vector` after setting the SQLite pragmas above.
Registration must be done per-connection, so every pooled connection must successfully register
before it can perform any vector operations. Put the following right before your prepared `sqlStatements`:
```ts
    let vectorOptions: string | null = null
    if (vectorDim > 0) {
        vectorOptions = `type=FLOAT32,dimension=${vectorDim},distance=COSINE,normalized=1,qtype=TURBO,qbits=4`
        try {
            const extensionPath = getExtensionPath()
            rwdb.loadExtension(extensionPath)
            rwdb.prepare(`SELECT vector_init('turns','embedding', ?)`).get(vectorOptions)
        } catch (error) {
            // a connection that cannot be registered must not be used:
            // recall would fail later at query time, silently
            console.error("sqlite-vector unavailable, semantic recall disabled:", error)
            vectorOptions = null
        }
    }
```

Finally, update the prepared SQL statements stored in `sqlStatements`. Remove
`selectTurns` and `updateTurn` and add the following:
```ts
        selectTurnSizes: rwdb.prepare(
            `SELECT turnID, length(prompt) + COALESCE(length(reasoning), 0) + COALESCE(length(completion), 0) AS bytes FROM turns WHERE appID = ? AND turnID >= ? AND (turnID = ? OR completed = 1) ORDER BY turnID ASC`
        ),
        selectTurnsByID: rwdb.prepare(
            `SELECT turnID, prompt, reasoning, completion FROM turns WHERE turnID IN (SELECT value FROM json_each(?)) ORDER BY turnID ASC`
        ),
        // updated updateTurn to include summary
        updateTurn: rwdb.prepare(
            `UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?`
        ),
        updateDegrade: rwdb.prepare(
            `UPDATE turns SET completed = 0 WHERE turnID = ?`
        ),
        recallGate: rwdb.prepare(
            `WITH last AS (
                 SELECT turnID, ROW_NUMBER() OVER (ORDER BY turnID DESC) AS rn
                 FROM turns WHERE appID = ? AND completed = 1 ORDER BY turnID DESC LIMIT ?
             )
             SELECT COUNT(*) AS count, COALESCE(MIN(CASE WHEN rn <= ? THEN turnID END), 0) AS scanFloor FROM last`
        ),
        hydrateRecall: rwdb.prepare(
            `SELECT turnID, prompt FROM turns WHERE turnID IN (SELECT value FROM json_each(?))`
        ),
        updateEmbedding: rwdb.prepare(
            `UPDATE turns SET embedding = ? WHERE turnID = ?`
        ),
        // selectVectorLeg is prepared only when vector_init succeeded
        recall: vectorOptions === null ? null : {
            selectVectorLeg: rwdb.prepare(
                `SELECT v.rowid AS rowid
                 FROM vector_quantize_scan('turns','embedding', ?) AS v
                 JOIN turns t ON t.turnID = v.rowid
                 WHERE t.appID = ? AND t.turnID < ?
                 ORDER BY v.distance
                 LIMIT ?`
            ),
        },
```

### <code>waloop()</code> and <code>rebuildVectorSnapshot()</code>: rebuild the TurboQuant snapshot

In addition to its tasks specified in `llmChat`, the `waloop()` function is now tasked to
run `vector_quantize()` if any entries have been added to the `embedding` column of the
`turns` table since it last ran. For this new functionality, change `waloop()`'s signature to:
```ts
function waloop(db: BetterSqlite3.Database, vectorEnabled: boolean, snapshotDirty: { value: boolean }) {
```

Inside `waloop()`, add a nested helper function, `swept()` to perform each maintenance task under `try/catch` guard. Add it before `setInterval()`:
```ts
    // one maintenance job per call; best-effort: a failed statement logs under
    // its label and the tick carries on — every job retries next tick
    function swept(label: string, run: () => unknown) {
        try { run() } catch (error) { console.error(`${label} failed:`, error) }
    }
```

Next we prepare the SQL statement to call `vector_quantize()` to rebuild `sqlite-vector`'s internal table of turboquant-compressed vectors. The SQL statement is prepared once
and is immediately used at `harnessd` startup and re-used every time `waloop()` runs.
We similarly prepare the stream-end sweep to mark abandoned turns incomplete (`completed = 0`). Both prepared SQL statements must be declared **before** calling `setInterval()`:
```ts
    // prepared SQL statement to rebuild sqlite-vector's internal table
    const quantize = vectorEnabled
        ? db.prepare(`SELECT vector_quantize('turns','embedding', ?)`)
        : null
    // startup rebuild is unconditional: embeddings that landed after the
    // previous process exited must enter the first snapshot; later rebuilds
    // only fire if new embedding has been added since the last run
    if (quantize) rebuildVectorSnapshot(quantize, snapshotDirty)

    // prepared stream-end janitor SQL statement: past the grace window, completed = NULL can only
    // mean an abandoned turn, set it to completed = 0 (incomplete, not to be
    // included in semantic memory)
    const janitor = db.prepare(
        `UPDATE turns SET completed = 0 WHERE completed IS NULL AND prompt_ts < unixepoch() - 600`
    )
```

Then replace the body of the `setInterval()` callback to rebuild the `sqlite-vector`
internal table when necessary (see `rebuildVectorSnapshot()` below) and to use 
the `swept()` helper function to run each maintenance job within its own `try/catch` block:
```ts
        if (quantize) rebuildVectorSnapshot(quantize, snapshotDirty)

        // abandoned turns check
        swept('turn janitor sweep', () => janitor.run())

        // query plan analyzer optimization
        swept('PRAGMA optimize', () => db.pragma('optimize=0x10002'))

        // PASSIVE reuses flushed WAL blocks, file grows to high-water mark 
        // PRAGMA journal_size_limit handles automatic OS file truncation
        swept('WAL PASSIVE checkpoint', () => db.pragma('wal_checkpoint(PASSIVE)'))

        swept('PRAGMA freelist_count', () => {
            // gate incremental vacuum by actual db freelist
            const freePages = db.pragma('freelist_count', { simple: true }) as number

            if (freePages > 6400) {
                // 100 MB for HDD, can lower to 20 MB for SSD
                // reclaim unused pages in batches (of 64) so as not to freeze the db
                db.pragma('incremental_vacuum(64)')
            }
        })
```

Below `waloop()`, add the snapshot rebuild it calls. Calculating cosine distances to perform semantic search relies on reading the
turboquant-compressed vectors in `sqlite-vector`'s internal table, not the `embedding` column,
so every embedding inserted to the `turns` table must eventually be folded into
`sqlite-vector`'s table. The `snapshotDirty` flag is set when an embedding is written to the
`turns` table. When `waloop()` sees that `snapshotDirty` is set, it calls
`vector_quantize()` to rebuild `sqlite-vector`'s internal table. Unfortunately,
`vector_quantize()` does not perform incremental updates. Instead, whenever it runs, it
recompresses the whole `embedding` column:
```ts
function rebuildVectorSnapshot(quantize: BetterSqlite3.Statement, dirty: { value: boolean }) {
    if (!dirty.value) return
    dirty.value = false
    try {
        quantize.get('qtype=TURBO,qbits=4')
    } catch (error) {
        dirty.value = true
        console.error("vector_quantize failed:", error)
    }
}
```
If `vector_quantize()` fails, the `snapshotDirty` flag is restored so that it can be
tried again the next time `waloop()` runs.

### <code>Top level</code>

At the top level, we first prepare the embedding runner, which is part of the `LlmRunners`,
to obtain the vector space dimension to pass to `initDB()`. We also initiate the `waloop()`
background maintenance task and triggering the startup call to `vector_quantize()`. 
We call `onShutDown()` so that it can shut down the server gracefully.
```ts
    const runners = new LlmRunners()
    await runners.loadEmbed()
    const { rwdb, sqlStatements } = initDB(runners.embed?.dim ?? 0)

    const snapshotDirty = { value: true }
    waloop(rwdb, sqlStatements.recall !== null, snapshotDirty)
    onShutdown(rwdb)
```

Update the `'runner'` attachment to `Fastify` to use the `runners` instantiated
above and attach the `snapshotDirty` flag:
```ts
        .decorate('runners', runners)
        .decorate('snapshotDirty', snapshotDirty)
```

Find and **replace** the `/llmchat` route with routing for `/llmsearch`. The `llmchat()` handler is
incompatible with the new SSE stream handling functions in this tutorial: 
```ts
        .post("/llmsearch", handlers.llmsearch)
```

The function `onShutdown()` now also has a new signature, with an `async` signal handler:
```ts
async function onShutdown(rwdb: BetterSqlite3.Database) {
    const signalHandler = async (signal: string | Error, exitCode: number = 0) => {
```

Remove `waldb` from `onShutdown()` and close any pending embedding generations, with a 5-second grace period, before closing `rwdb`:
```ts
        await handlers.drainEmbeds(5_000)
        try {
            rwdb.close()
```

We're done with `main.ts`. Save and exit the file.

## <code>runners.ts</code>: the <code>[embed]</code> runner

Edit `runners.ts`:
```bash
server$ vi runners.ts
```

Add the following import to the top of the file:
```ts
import { EmbeddingModel, FlagEmbedding } from 'fastembed'
```

Below `RUNNERS_CONFIG`, add the directory where you want downloaded
embedding model to be cached and the model catalog:
```ts
const FASTEMBED_CACHE = '/home/ubuntu/agentic/harnessd/fastembed-cache'
const FASTEMBED_MODELS: Record<string, { model: Exclude<EmbeddingModel, EmbeddingModel.CUSTOM>; dim: number }> = {
    'BAAI/bge-small-en-v1.5': { model: EmbeddingModel.BGESmallENV15, dim: 384 },
}
```
Once an embedding model is selected to be used with a database, it cannot be changed.
To change the embedding model would require re-embedding all existing vectors 
to the new model's vector space. The same is true for the dimensionality of a model.
It must be set at the same time the model is chosen. The choice of embedding model,
its dimensionality, and its runner must be made even before `harnessd` is run, by
uncommenting the chosen entry in the [`runners.toml`](runners.toml) configuration file.

Add the following new types:
```ts
const RawEmbed = zod.object({
    // defaulted so the local variant is selected by commenting these out
    api: zod.string().default(''),
    model: zod.string().default(''),
    local: zod.string().nullish(),
    dim: zod.number().default(0) // to tolerate bare [embed] table 
})

// to hold options for cloud or local runners
type EmbedRunner =
    | { api: LlmRunnerAPI; model: string; dim: number }
    | { api: null; dim: number; session: FlagEmbedding }
```

Then add a new `embed` property to `RawRunners`:
```ts
    embed: RawEmbed.nullish()
```
and to the `LlmRunners` class:
```ts
    embed: EmbedRunner | null = null;
    private readonly pendingLocalEmbed: { model: string; dim: number } | null = null;    
```

In `LlmRunners`, one quick update of the `[Symbol.iterator]()`, before we get to the
embed machinery. `llmChat` scores each runner with `-ln(u)`, where `u` is a uniform draw in
`[0, 1)`. `Math.random()` can return exactly `0.0`, and `-ln(0.0)` is `+Infinity`, which would pin the
runner last instead of demoting it by weight. Map the draw through `1.0 - u`, which sends
`[0, 1)` onto `(0, 1]` and keeps the score finite. Replace the score computation in the
`map()` with:
```ts
            const score = -Math.log(1.0 - Math.random()) / (runner.weight > 0.0 ? runner.weight : 1e-9)
```

Add the local embedding runner to the bottom of the constructor, right before the closing brace, after `const local` is set.
```ts
        const rawEmbed = rawRunners.embed
        if (rawEmbed && rawEmbed.dim > 0 && rawEmbed.local) {
            if (rawEmbed.api || rawEmbed.model) {
                console.log(`Embed runner: local model '${rawEmbed.local}' set, ignoring api/model`)
            }
            this.pendingLocalEmbed = { model: rawEmbed.local, dim: rawEmbed.dim }
        } else {
            const embedNamed = rawEmbed && rawEmbed.dim > 0 && rawEmbed.api && rawEmbed.model
            if (embedNamed) {
                const embedApi = apis.get(rawEmbed.api)
                if (embedApi) {
                    this.embed = { api: embedApi, model: rawEmbed.model, dim: rawEmbed.dim }
                    console.log(`Embed runner ACTIVE: ${rawEmbed.model} (dim ${rawEmbed.dim})`)
                } else {
                    console.log(`Embed runner INACTIVE: unknown or inactive api '${rawEmbed.api}'`)
                }
            } else {
                console.log(`Embed runner INACTIVE: semantic recall disabled`)
            }
        }      
```
The configured `dim` is the dimension the vector column will be registered with, and it is
checked every time an embedding is accepted---each embedding's length is compared against
`embed.dim` before it is used (see `pensieve.py` below).

Add the following method to your `LlmRunners` class, outside its constructor,
to `await` the local-embed load---the constructor cannot `await`:
```ts
    async loadEmbed(): Promise<void> {
        if (!this.pendingLocalEmbed) return
        this.embed = await loadLocalEmbed(this.pendingLocalEmbed)
    }
```

The loader, `loadLocalEmbed()`, checks the configured model code against the catalog's,
mapping aliases as necessary. The configured model dimension must also match the published
catalog entry. A mismatch of any of these or any download or load failure results in
`"Embed runner INACTIVE"` during `harnessd` launch. Put the function at the top level
of `runners.ts`:
```ts
async function loadLocalEmbed(local: { model: string; dim: number }): Promise<EmbedRunner | null> {
    const mapped = FASTEMBED_MODELS[local.model]
    if (!mapped) {
        console.log(`Embed runner INACTIVE: unknown local model '${local.model}'`)
        return null
    }
    if (mapped.dim !== local.dim) {
        console.log(`Embed runner INACTIVE: dim mismatch: '${local.model}' embeds to ${mapped.dim}, config declares ${local.dim}`)
        return null
    }
    try {
        const session = await Promise.race([
            FlagEmbedding.init({ model: mapped.model, cacheDir: FASTEMBED_CACHE }),
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('local embed init timed out')), 120_000).unref()),
        ])
        console.log(`Embed runner ACTIVE: ${local.model} (dim ${local.dim})`)
        return { api: null, dim: local.dim, session }
    } catch (err) {
        console.log(`Embed runner INACTIVE: ${err}`)
        return null
    }
}
```

If you have not configured your [`runners.toml`](runners.toml) with the new `[embed]` section, you
can [do so now](llmVec#the-embed-runner).

## <code>pensieve.ts</code>

The retrieval subsystem lives in its own module, `pensieve.ts`.
Create the file:
```bash
server$ vi pensieve.ts
```

Put the following imports at the top of the file:
```ts
import HttpStatus from 'http-status-codes'

import type { FastifyHttp2Instance } from './main.js'
import type { Message } from './handlers.js'
```

The recall gate, the history floor and window size all derive from `MAX_RECENT_TURNS` alone,
so this is the only constant to change when scaling for a demo.
```ts
const MAX_RECENT_TURNS = 20             // newest turns served verbatim from retrieveHistory,
                                        // lower it for smaller demo conversations
const MAX_FALLBACK_TURNS = 200          // newest turns served when recall is unavailable
const MAX_VECTOR_LEG_CANDIDATES = 48    // vector leg candidate depth before selection
const MAX_RECALL_ITEMS = 24             // hydration cap; hard ceiling on recall bullets
const MAX_RECALL_CHARS = 16_000         // recall block budget in display chars (~4K tokens)
export const MAX_RECALL_ITEM_CHARS = 4000         // recalled user-utterance chars per turn
```
`MAX_VECTOR_LEG_CANDIDATES`, `MAX_RECALL_ITEMS`, and `MAX_RECALL_CHARS` are used
in hybrid-search (`llmRAG`) to fuse a keyword leg with this vector leg without
re-tuning the plumbing.

Next add the embedding response types, matching the OpenAI embeddings wire shape for
(de)serialization:
```ts
// OpenAI embeddings response: {"data": [{"embedding": [...], ...}, ...]}
type EmbeddingResponse = { data?: { embedding?: number[] }[] }
```

### <code>promptPlaintext()</code>

The user's messages of one turn are unwrapped from the prompt, stored as a BLOB in the `turns`
table, on demand. The plaintext of the messages will be derived, never stored, and included in
the recalled turn's `bullet`. The extraction is **per-message**: the messages array in the BLOB
is decoded as a list of opaque values, each message then further decoded individually. A message whose content
is a multimodal array contributes its text parts. So a malformed message skips
itself instead of erasing the whole extraction (which the all-or-nothing zod array decode
would do, silently):
```ts
export function promptPlaintext(promptJson: string | Buffer): string {
    let parsed: unknown
    try { parsed = JSON.parse(promptJson.toString()) } catch { return '' }
    if (!Array.isArray(parsed)) return ''

    const utterances: string[] = []
    for (const raw of parsed) {
        if (raw === null || typeof raw !== 'object') continue
        const message = raw as { role?: unknown; content?: unknown }
        if (message.role !== 'user') continue
        const content = message.content
        if (typeof content === 'string') {
            if (content) utterances.push(content)
        } else if (Array.isArray(content)) {
            // array content (multimodal) yields its text parts
            for (const part of content) {
                if (part === null || typeof part !== 'object') continue
                const text = (part as { text?: unknown }).text
                if (typeof text === 'string' && text) utterances.push(text)
            }
        }
    }
    return utterances.join('\n')
}
```

### <code>embedText()</code> and <code>blobFromUnit()</code>

The `embedText()` function is where the embed pipeline lives. First add the module state it
uses.  The `localEmbedChain` serializes local embeds one at a time: we don't know whether 
`fastembed-py` is thread safe. The chain both caps concurrent inferences and makes the concurrency
contract explicit.
```ts
let localEmbedChain: Promise<void> = Promise.resolve()
let embedLongInputWarned = false

export async function embedText(app: FastifyHttp2Instance, text: string): Promise<number[]> {
    const embed = app.runners.embed
    if (!embed) throw new Error('no embedding runner configured')

    // handle warn-once

    // handle local embed

    // handle cloud embed
}
```
The warn-once latch logs a warning once if the input to be embedded is longer than what the model would accept. The local model truncates internally at ~512 tokens (approx. ~2K chars), so
the embedding and vector search still works, but only on the first 512 tokens of the text.
A cloud provider may also truncate (at ~24K chars) but could also send an HTTP 4xx error instead. Given such a
truncation warning, the only remediation is to switch to a different model that accepts longer
input for embedding. Replace `// handle warn-once` with:
```ts
    const inputCap = embed.api === null ? 2_000 : 24_000
    if (!embedLongInputWarned && text.length > inputCap) {
        embedLongInputWarned = true
        console.warn(`embed input exceeds the ~${inputCap}-char embedder context; the tail is truncated or rejected by the embedder, not by this check`)
    }
```
Sending input for local embedding:
```ts
    if (embed.api === null) {
        const run = localEmbedChain.then(async () =>
            ((await embed.session.embed([text]).next()).value ?? [])[0])
        localEmbedChain = run.then(() => undefined, () => undefined)
        const embedding = await Promise.race([
            run,
            new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('local embed timed out')), 15_000).unref()),
        ])
        return acceptEmbedding(embed.dim, embedding)
    }
```
or for cloud embedding:
```ts
    const fullUrl = new URL(`${embed.api.url}/v1/embeddings`)
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    if (embed.api.key) headers['Authorization'] = `Bearer ${embed.api.key}`

    const response = await app.client.request({
        origin: fullUrl.origin,
        path: fullUrl.pathname + fullUrl.search,
        method: 'POST',
        headers,
        body: JSON.stringify({ model: embed.model, input: [text] }),
        headersTimeout: 15_000,
        bodyTimeout: 15_000,
    })
    if (response.statusCode !== HttpStatus.OK) {
        response.body?.destroy()
        throw new Error(`embedding runner returned ${response.statusCode}`)
    }

    const parsed = await response.body.json() as EmbeddingResponse
    return acceptEmbedding(embed.dim, parsed.data?.[0]?.embedding)
```

Embedding fails if there's a dimension mismatch.
A zero or non-finite norm (a degenerate provider response) would rank as garbage everywhere it is used, so it is rejected and should also be treated as failed embedding.
Otherwise a unit-normalized vector is returned. Both variants converge on one accept tail:
```ts
function acceptEmbedding(dim: number, embedding: number[] | undefined): number[] {
    if (!embedding || embedding.length !== dim) {
        throw new Error(`embedding dim ${embedding?.length ?? 0}, expected ${dim}`)
    }

    const norm = Math.sqrt(embedding.reduce((sum, v) => sum + v * v, 0))
    if (!Number.isFinite(norm) || norm <= 0) throw new Error(`degenerate embedding norm ${norm}`)
    for (let i = 0; i < embedding.length; i++) embedding[i] = embedding[i]! / norm
    return embedding
}
```

Here's the helper function to convert unit-normalized vector to BLOB. We lose a bit of precision but the loss is immaterial for our use case (ranking under `1 - dot`):
```ts
export function blobFromUnit(embedding: number[]): Buffer {
    const blob = Buffer.alloc(embedding.length * 4)
    embedding.forEach((value, idx) => blob.writeFloatLE(value, idx * 4))
    return blob
}
```

The rune-truncation helper caps the number of code point:
```ts
export function capRunes(text: string, cap: number): [string, number] {
    let builder = ''
    let count = 0
    for (const ch of text) {
        if (count === cap) break
        builder += ch
        count++
    }
    return [builder, count]
}
```

### <code>recallTurns()</code> and <code>recallBlock()</code>

Have we accumulated enough turns to instigate a semantic search (*the gate*), and
if so what's the oldest turn (*the floor*) to mark the boundary between *history* and *recall*? To answer this question, the prepared SQL query,
`recallGate` tries to retrieve at least `MAX_RECENT_TURNS`
completed turns, and determine the oldest `turnID` of them. The same prepared
SQL query is used to retrieve `MAX_FALLBACK_TURNS` when recall has
no result. The query retrieves only completed turn. In-flight turn and incomplete turns (e.g., cut
off due to token limit) are not counted.

The [mechanism for recall](llmVec#reconstructing-context) is embodied in the
`recallBlock()` function. It returns the recalled result and the `turnID` the furthest back in (`floor` of) history before recall. The recalled result is returned as a list of `Recall` *bullets*:
```ts
type Recall = { turnID: number; prompt: string }

export async function recallBlock(app: FastifyHttp2Instance, appID: string, prompt: string): Promise<{ recall: Recall[]; historyFloor: number }> {
    let recall: Recall[] = []
    try {
        const gate = app.sql.recallGate.get(appID, MAX_RECENT_TURNS + 1, MAX_RECENT_TURNS) as { count: number; scanFloor: number }
        if (gate.count <= MAX_RECENT_TURNS) {
            // 0..=MAX_RECENT_TURNS turns: the window serves everything, floor stays 0
            return { recall, historyFloor: 0 }
        }
        recall = await recallTurns(app, appID, prompt, gate.scanFloor)
        if (recall.length > 0) {
            return { recall, historyFloor: gate.scanFloor }
        }
    } catch (err: any) {
        console.error(`recall failed (serving the fallback window): ${err.message}`)
    }
    
    return { recall, historyFloor: (app.sql.recallGate.get(appID, MAX_FALLBACK_TURNS + 1, MAX_FALLBACK_TURNS) as { scanFloor: number }).scanFloor }
}
```
With `MAX_RECENT_TURNS` or fewer completed turns the window serves everything and the floor
stays 0. A non-empty recall narrows the floor to the scan boundary. Every other miss---failed recall,
empty scan pool---keeps the bounded fallback window: an empty pool means candidates were filtered
out, not that nothing older exists. Every degradation serves the bounded `MAX_FALLBACK_TURNS` window and the
function determines and return the `turnID` that `retrieveHistory()` should start to retrieve the fallback turns, for a `MAX_FALLBACK_TURNS` number of them.

`recallBlock()`'s positive path reduces recall to a similarity question: which completed turns
does the current prompt most resemble? `recallTurns()` is where that question is
answered---`recallBlock()` calls it to construct the list of recalled result. To do
its work, `recallTurns()` first calls `embedText()` to turn the prompt into a query vector.
Then it performs the vector scan. The function guards up front: with no embed runner or no
extension registered, the scan is skipped silently and the ladder degrades to the fallback
window:
```ts
async function recallTurns(app: FastifyHttp2Instance, appID: string, prompt: string, scanFloor: number): Promise<Recall[]> {
    const embedding = app.runners.embed === null || app.sql.recall === null
        ? []
        : await embedText(app, prompt).catch((err: any) => {
            console.error(`vector scan unavailable (bounded fallback window will serve): ${err.message}`)
            return [] as number[]
        })

    if (embedding.length === 0) return []

    // handle vector scan and hydrate

    return recall
}
```
The vector scan reads sqlite-vector's internal table of the turboquant-compressed
`embedding` column and ranks the entries by cosine distance to the prompt's query vector.
SQLite/sqlite-vector doesn't allow us to apply any filter during the semantic scan. Instead, we
filter for entries as they stream out from sqlite-vector's `vector_quantize_scan()` for those
belonging to the prompt's `appID` and older than `scanFloor` (in a lazy manner similar to Swift's
`LazySequence` or Kotlin's `Sequence` or the `map()`/`filter()` helper functions of Python or
JavaScript ES2025's `Iterator`). We return the list once we have accumulated `MAX_VECTOR_LEG_CANDIDATES`
entries. (In contrast, a list of `MAX_VECTOR_LEG_CANDIDATES` globally top ranked entries 
may not contain any belonging to `appID`.) The list returned contains only the `turnID`'s of the winning entries. Replace `// handle vector scan and hydrate` with:
```ts
    const vecIDs = (app.sql.recall!.selectVectorLeg.all(blobFromUnit(embedding), appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES) as { rowid: number }[]).map(row => row.rowid)
    if (vecIDs.length === 0) return []

    const ids = vecIDs.slice(0, MAX_RECALL_ITEMS)
    const rows = app.sql.hydrateRecall.all(JSON.stringify(ids)) as { turnID: number; prompt: Buffer }[]
    const byID = new Map(rows.map(row => [row.turnID, row]))
```

The list of winners is ranked by their cosine distance to the query vector. With this list
in hand, we retrieve the winners' prompts from the `turns` table by their `turnID`s. Up to
`MAX_RECALL_ITEM_CHARS` characters of each winner's prompt messages may be put into the winner's
`bullet` in the recalled list. The recall list itself has a budget of `MAX_RECALL_CHARS` characters.
Bullets fill this list in distance rank order. A bullet too large to fit in the remaining space is
skipped but smaller, lower ranking bullets can continue to fill the remaining space. Add to the above:
```ts
    const recall: Recall[] = []
    let remaining = MAX_RECALL_CHARS
    for (const turnID of ids) {
        const row = byID.get(turnID)
        if (row === undefined) continue
        const [prompt, cost] = capRunes(promptPlaintext(row.prompt), MAX_RECALL_ITEM_CHARS)
        if (cost === 0 || cost > remaining) continue
        remaining -= cost
        recall.push({ turnID, prompt })
    }
```

When `recall` comes back non-empty, `recallMessage()` injects it as a single system message ahead of the
`history`:
```ts
export function recallMessage(recall: Recall[]): Message {
    return {
        role: 'system',
        content: 'Semantic search results from earlier turns in this conversation matching current prompt:\n'
            + recall.map(item => `- [turn ${item.turnID}] ${item.prompt}\n`).join(''),
    }
}
```

We're done with `pensieve.ts`. Save and exit the file.

## <code>structured.ts</code>

Create a new source file:
```bash
server$ vi structured.ts
```

As usual, add the import first:
```ts
import { z as zod } from 'zod'
```

We use `zod` to derive the JSON Schema from the `CompletionSummary` schema object. Doing so ensures
that the two representations of the format will always stay in sync.

A JSON object is only well-formed once complete, so `JSON.parse` can hand you the `completion`
string only after the *whole* document has arrived---which would defeat streaming. Instead we
take advantage of OpenAI's predictable byte stream to build a lexer that honors only the simple
grammar that a `"` terminates a string only when not preceded by an unpaired backslash. This
allows us to easily recognize the transition between `completion` and `summary`, forwarding
completion tokens to the front-end immediately and accumulating summary tokens for embedding at
the end of stream.

### <code>CompletionSummary</code> and <code>structuredResponseFormat()</code>

The type the structured output `response_format` wire schema is derived from:
```ts
// zod copies .describe's text verbatim into the schema's description
// a `'` must be escaped. JS has no implicit concatenation, so it stays one line.
const CompletionSummary = zod.strictObject({
    completion: zod.string().describe('The complete response text for the user.'),
    summary: zod.string().describe(
        'A concise, deanaphorized summary for semantic retrieval: restate what the user asked and what was concluded, using the explicit entity and topic names that appear in the conversation. No pronouns (it, they, this, that) and no back-references — every sentence must make sense alone, as a standalone record in a vector store. Only names actually present in the conversation; no invented entities, no boilerplate framing ("The user asked about... and the assistant explained...").'
    )
})
```
Property declaration order already guarantees that `completion` will be generated before `summary`.
The `.describe()` texts are emitted as the `description` fields of the
generated schema; the LLM reads them as its instructions for what belongs in each field.
`strictObject` turns into `additionalProperties: false` field required by OpenAI. Further,
neither property is optional, causing them to be converted to be `required`, as required.

The following code puts the JSON Schema zod generated from `CompletionSummary` into a JSON
packet that can be sent to the LLM. The JSON packet is built once at import time and re-used with each
request:
```ts
function completionSummaryResponseFormat(): unknown {
    const schema: Record<string, unknown> = { ...zod.toJSONSchema(CompletionSummary) }
    delete schema.$schema
    return {
        type: 'json_schema',
        json_schema: { name: 'completion_summary', strict: true, schema }
    }
}

export const structuredResponseFormat = completionSummaryResponseFormat()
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

Add the following to `structured.ts`, below `structuredResponseFormat()`:
```ts
const LexPhase = {
    ObjectStart: 0,  // expect '{'
    Key: 1,          // expect the opening '"' of a property name
    KeyName: 2,      // capturing property-name chars
    Colon: 3,        // expect ':' after a property name
    Value: 4,        // expect the value's opening '"'
    InString: 5,     // inside a string value; target classifies spans
    AfterValue: 6,   // expect ',' (next property) or '}' (end)
    Done: 7          // swallow the rest
} as const
type LexPhase = (typeof LexPhase)[keyof typeof LexPhase]

export const LexTarget = { Completion: 0, Summary: 1 } as const
export type LexTarget = (typeof LexTarget)[keyof typeof LexTarget]

type LexSink = (target: LexTarget, data: string) => void

const LEXER_KEY_CAP = 16
```

Here's the finite state machine representation of the lexer. 
```ts
// shared-transition table: phase → accepted char(s) → next phase
const TRANSITIONS: Partial<Record<LexPhase, Record<string, LexPhase>>> = {
    [LexPhase.ObjectStart]: { '{': LexPhase.Key },
    [LexPhase.Key]: { '"': LexPhase.KeyName },
    [LexPhase.Colon]: { ':': LexPhase.Value },
    [LexPhase.Value]: { '"': LexPhase.InString },
    [LexPhase.AfterValue]: { ',': LexPhase.Key, '}': LexPhase.Done },
}

export class CompletionLexer {
    private phase: LexPhase = LexPhase.ObjectStart
    private target: LexTarget = LexTarget.Completion // set by KeyName before any span can emit
    private inEscape = false
    private key = ''
    private completionSeen = false
    private summarySeen = false
    fallback = false

    // process the stream feed
}
```

Now process the stream:
```ts
    feed(fragment: string, sink: LexSink): string | null {
        let i = 0
        while (i < fragment.length) {
            switch (this.phase) {
                case LexPhase.ObjectStart:
                case LexPhase.Key:
                case LexPhase.Colon:
                case LexPhase.Value:
                case LexPhase.AfterValue: {
                    // handle the shared transitions
                }
                
                case LexPhase.KeyName: {
                    // handle KeyName
                }

                case LexPhase.InString: {
                    // handle InString
                }

                case LexPhase.Done:
                    i = fragment.length
                    break
            }
        }
        return null
    }
```

Five of the phases---`ObjectStart`, `Key`, `Colon`, `Value`, and `AfterValue`---share one
arm: whitespace advances in place; the transitions themselves are tabulated---`TRANSITIONS`
resolves each phase's accepted character to the next state, with the two side effects applied
before the phase changes; any other character means the stream is not the envelope we
promised and latches fallback from the current position:
```ts
                    switch (fragment[i]) {
                        case ' ': case '\t': case '\n': case '\r': // whitespace
                            i++
                            break
                        default: {
                            const next: LexPhase | undefined = TRANSITIONS[this.phase]?.[fragment[i]!]
                            if (next === undefined) return this.latch(fragment, i)
                            switch (this.phase) { // pre-transition hooks, before the phase assignment
                                case LexPhase.Key: this.key = ''; break
                                case LexPhase.Value: this.inEscape = false; break
                            }
                            this.phase = next
                            i++
                        }
                    }
                    break
```

`KeyName` binds the capture target when the property name closes---an unknown or duplicate
property is a schema violation and latches fallback from the key's opening quote (best
effort: a key that began in an earlier fragment, or overran the cap, clamps to the fragment
start):
```ts
                    const from = Math.max(i - this.key.length - 1, 0)
                    if (fragment[i] === '"') {
                        if (this.completionSeen && this.key === 'completion') return this.latch(fragment, from)
                        if (this.summarySeen && this.key === 'summary') return this.latch(fragment, from)
                        if (this.key === 'completion') {
                            this.completionSeen = true
                            this.target = LexTarget.Completion
                        } else if (this.key === 'summary') {
                            this.summarySeen = true
                            this.target = LexTarget.Summary
                        } else {
                            return this.latch(fragment, from) // unknown property
                        }
                        this.phase = LexPhase.Colon
                        i++
                        break
                    }
                    if (this.key.length === LEXER_KEY_CAP) return this.latch(fragment, from) // 17th key char
                    this.key += fragment.charAt(i)
                    i++
                    break
```

`InString` is the hot path---a string still open at the end of a fragment is simply unfinished;
the next fragment continues it. A document truncated mid-string does not latch: an incomplete
document is a stalled provider, and the stream-end write still lands `completed = 0`.
```ts
                    const spanStart = i
                    let closed = false
                    while (i < fragment.length) {
                        if (this.inEscape) { this.inEscape = false; i++; continue }
                        const at1 = fragment.indexOf('\\', i)
                        const at2 = fragment.indexOf('"', i)
                        const at = at1 === -1 ? at2 : at2 === -1 ? at1 : Math.min(at1, at2)
                        if (at === -1) { i = fragment.length; break }
                        if (fragment[at] === '\\') {
                            this.inEscape = true
                            i = at + 1
                        } else {
                            this.emit(spanStart, at, fragment, sink)
                            this.phase = LexPhase.AfterValue
                            i = at + 1
                            closed = true
                            break
                        }
                    }
                    if (!closed) this.emit(spanStart, i, fragment, sink)
                    break
```

`Done` discards the rest of the fragment---strict providers emit nothing after the closing
brace (its arm is already in the skeleton).

Two helpers close the class:
```ts
    // fallback triggered/latched on violation:
    private latch(fragment: string, from: number): string {
        this.fallback = true
        return fragment.substring(from)
    }

    private emit(start: number, end: number, fragment: string, sink: LexSink) {
        if (start < end) sink(this.target, fragment.substring(start, end))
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
```ts
function pushEscape(ch: string, frame: string[]) {
    switch (ch) {
        case 'n': frame.push('\n'); break
        case 'r': frame.push('\r'); break
        case 't': frame.push('\t'); break
        case '"': frame.push('"'); break
        case '\\': frame.push('\\'); break
        case '/': frame.push('/'); break
        case 'b': frame.push('\b'); break
        case 'f': frame.push('\f'); break
        case 'u': frame.push('\\u'); break   // \uXXXX passes through verbatim into the client stream and the DB capture — never decoded
        default: frame.push('\\', ch)
    }
}
```

The function `escapeFrame()` is the incremental decoder shared by all three sinks---the client
stream and the completion and summary accumulators. It decodes the simple JSON escapes,
passes `\uXXXX` through verbatim, and withholds a trailing backslash across
span/chunk boundaries via `pending` — an empty span must not consume it:
```ts
function escapeFrame(span: string, frame: string[], pending: boolean): boolean {
    let rest = span

    // handle pending

    // handle backslash loop
}
```
The pending arm: a backslash withheld by the previous call pairs with this span's first
character:
```ts
    if (pending) {
        // an empty span must not consume the withheld backslash
        if (rest.length > 0) {
            pending = false
            pushEscape(rest.charAt(0), frame)
            rest = rest.substring(1)
        }
    }
```
The backslash loop: `indexOf` locates each backslash, so whole runs of ordinary text copy with
a single push. Only the escape bytes are handled individually. A backslash at the very end of
the span withholds itself by returning `true`; when no backslash is left, the tail appends
the rest verbatim and the decoder returns:
```ts
    for (;;) {
        const at = rest.indexOf('\\')
        if (at === -1) {
            frame.push(rest)
            return pending
        }
        frame.push(rest.substring(0, at))
        if (at + 1 < rest.length) {
            pushEscape(rest.charAt(at + 1), frame)
            rest = rest.substring(at + 2)
        } else {
            return true
        }
    }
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
```ts
export class Capture {
    text: string[] = []
    pending = false

    push(span: string): void {
        this.pending = escapeFrame(span, this.text, this.pending)
    }

    flushPending(): boolean {
        if (!this.pending) return false
        this.text.push('\\')
        this.pending = false
        return true
    }
}
```

We're done with `structured.ts`. Save and exit the file.

## <code>handlers.ts</code>

Edit `handlers.ts`:
```bash
server$ vi handlers.ts
```

Update the imports at the top of the file:
```ts
import { Capture, CompletionLexer, LexTarget, structuredResponseFormat } from './structured.js'
import { recallBlock, recallMessage, promptPlaintext, capRunes, MAX_RECALL_ITEM_CHARS, embedText, blobFromUnit } from './pensieve.js'
```

Two of the `recall` global constants are kept in `handlers.ts` because their only consumers are here. We also add three constants to pace the end-of-stream summary embedding process.
```ts
const MAX_HISTORY_BYTES = 64_000    // replayed-window budget in JSON bytes (~16K tokens); recall rides on top
const MAX_EMBED_ITEM_CHARS = 4000   // caps the completion fallback in end-of-stream outcome triage

const EMBED_CONCURRENCY = 4                 // max number of outstanding embeddings
let freeEmbedSlots = EMBED_CONCURRENCY
const embedWaiters: Array<() => void> = []  // for shutdown cleanup
```

Add to `RawRequest`: 
```ts
    max_tokens: zod.number().optional(),
    messages: zod.unknown(), // UPDATE to allow for raw body
    response_format: zod.unknown().nullish(),
```
Note the `messages` field becomes opaque to allow for raw body.
A request that already carries a client-supplied `response_format` is forwarded verbatim
instead of silently dropped.

Next update `OpenAIRequest` with the following type that infers from `RawRequest`
as in `llmChat` but replaces the `messages` field with an object list:
```ts
// the messages array is validated by RawRequest, then replaced 
// wholesale (by retrieveHistory) before routing, so only the 
// server-assembled replacement is ever an object list
export type OpenAIRequest = Omit<zod.infer<typeof RawRequest>, 'messages'> & { messages: object[] }
```

Replace your `OpenAIResponse` definition with the following. Providers may omit `delta` on the
last chunk. Since `delta` is a required field, this would cause the whole chunk to fail deserialization,
causing us to lose the `finish_reason` field with it. We need the `finish_reason` field as truncation signal that must reach the accumulator, hence `delta` optional `delta`.
```ts
type OpenAIResponse = {
    model?: string      // echoed to front-end when creating the synthetic OpenAIResponse
                        // wrapper for structured output completion
    choices?: {         // optional so as to automatically skip control messages
        delta: {
            content?: string | null
            reasoning?: string | null
            reasoning_content?: string | null
        }
        finish_reason?: string | null
    }[]
}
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
by the one below. Here's the new `retrieveHistory()`:
```ts
function retrieveHistory(sql: FastifyHttp2Instance['sql'], appID: string, minTurnID: number, currentTurnID: number): object[] {

    // estimate sum total of qualified turns of appID

    // select qualified turns and fit history budget

    // retrieve qualified turns, ordered by insertion

    const history: object[] = []
    for (const turn of turns) {

        // append turn's messages array to history

        // re-construct assistant's completion and append to history
    }
    return history
}
```

To construct the history to return, the function first estimates the sum total of the
sizes of all qualified turns. The size of a turn is computed as the sum of its `prompt`,
`reasoning`, and `completion` column sizes. Add to the top of the function:
```ts
    const sizes = sql.selectTurnSizes.all(appID, minTurnID, currentTurnID) as { turnID: number, bytes: number }[]
```

To fit the history within the `MAX_HISTORY_BYTES` budget, the function drops the oldest of the
qualified turns in turn until the what remains fits the budget or only the newest turn is left.
The newest turn will always be included even if it alone breaks the budget. When computing
*recall* above, we also set the `scanFloor` to give us history of either `MAX_RECENT_TURNS`
or `MAX_FALLBACK_TURNS` number of turns. Here we further impose that history cannot be larger
than `MAX_HISTORY_BYTES` even if that means dropping some turns within the allowed
number of turns.
```ts
    let total = sizes.reduce((sum, { bytes }) => sum + bytes, 0)
    let drop = 0
    while (drop + 1 < sizes.length && total > MAX_HISTORY_BYTES) {
        total -= sizes[drop]!.bytes
        drop++
    }
```

Once the turns to be included in history is settled, now we retrieve them from the
`turns` table:
```ts
    const survivors = sizes.slice(drop).map(({ turnID }) => turnID)
    const turns = sql.selectTurnsByID.all(JSON.stringify(survivors)) as Turn[]
```

As in the earlier version, we next create a messages array from the prompt of each turn.
However, here we keep each message as a plain parsed value instead of 
deserialized into a `Message` type. Appended to `history`:
```ts
        if (turn.prompt) {
            try {
                // no spread: a prompt with >~100k messages would overflow V8's
                // spread-argument limit
                const parsed = JSON.parse(turn.prompt.toString())
                if (!Array.isArray(parsed)) throw new Error('snapshot is not a message list')
                for (const message of parsed) history.push(message)
            } catch { }
        }
```

In the `llmChat` version, we assumed a completed turn must always have a non-empty `completion`.
It turns out some misbehaving models or misconfigured runner could have the completion sent
as `reasoning`, with empty `completion` but `finish_reason: stop`, resulting in the turn
being marked `completed = 1` in the `turns` table. The following "rescues" the alleged completion 
from reasoning. Then append the re-constructed `content` as `"assistant"`'s completion:
```ts
        if (turn.completion || turn.reasoning) {
            const content = turn.completion && turn.reasoning
                ? turn.reasoning + '\n\n' + turn.completion
                : (turn.completion ?? turn.reasoning)
            history.push({ role: 'assistant', content: content })
        }
```

### <code>yieldSse()</code> and the <code>SseAccumulator</code>

In addition to streaming completion tokens and accumulating them for insertion into the database,
`yieldSse()` must now handle summary tokens. The completion tokens themselves now sit nested inside
a structured output JSON schema, along with the summary. The function must identify and
segregate the `completion` tokens from the `summary` tokens and handle them separately. Summary
tokens are accumulated and used to generate embedding for semantic search at the end of the stream.
Completion tokens's handling mirror how they were handled in `llmChat`: each token is yielded 
to the front-end agent as they arrive, to preserve the streaming nature of LLM completion,
and also accumulated for insertion into the database at the end of stream.

The frontends expect its LLM completion stream to be compatible with OpenAI Chat Completion API. To
satisfy that expectation, `yieldSse()` wraps each completion token extracted from its
structured-output JSON nest in a synthesized `OpenAIResponse` JSON object (`textPacket()`). The function then yields these synthesized `OpenAIResponse` packets to the frontend in an SSE
stream, as default `Message` events.

Further, LLM reasoning tokens are still arriving in the original `OpenAIResponse` form. The
function simply forward these to the frontend alongside the synthesized ones carrying completion
tokens, all the while accumulating them for insertion to the database as per the `llmChat` version.
To inform the frontends of the LLM model used, `yieldSse()` also records this information from
the LLM completion and forwards it in the synthesized packets generated with `textPacket()`.

First, replace your `SseAccumulator` type with the one below that
has been adapted to `yieldSse()`'s new needs. `Capture` and `CompletionLexer` are imported from
`structured.ts`:
```ts
type SseAccumulator = {
    completion: Capture
    summary: Capture
    reasoning: string
    finishReason: string | null
    model: string | null
    lexer: CompletionLexer
}
```

Add the definition of `textPacket()` to create *synthetic* (a.k.a., fake) `OpenAIResponse`:
```ts
function textPacket(frame: string, model: string | null): string | null {
    if (!frame) return null
    const packet = JSON.stringify({
        choices: [{ delta: { content: frame } }],
        ...(model ? { model } : {}),
    })
    return `data: ${packet}\n\n`
}
```

With its new responsibilities, `yieldSse()` now has a new signature and
a helper function for incremental structured output decoding:
```ts
async function* yieldSse(
    response: Dispatcher.ResponseData,
    acc: SseAccumulator,
    isStructured: boolean,
): AsyncGenerator<string> {
    // so that we can emit upstream read fail as an SSE error event
    let upstreamReadFailure: string | null = null

    const sink = (target: LexTarget, data: string) => {
        if (target === LexTarget.Completion) acc.completion.push(data)
        else acc.summary.push(data)
    }
```

The rest of the original code follow. When you get to `if (sseEvent == 'Message') {`,
replace the block inside the `if` statement up to the matching `else` with:
```ts
                    try {
                        const openAIResponse: OpenAIResponse = JSON.parse(tagline)
                        if (openAIResponse.model) acc.model = openAIResponse.model
                        const choice = openAIResponse.choices?.[0]
                        if (choice?.finish_reason) {
                            // terminal signal: providers send it on the final content
                            // chunk or a trailing empty-delta chunk; last write wins
                            acc.finishReason = choice.finish_reason
                        }
                        const delta = choice?.delta
                        let suppressTagline = false
                        if (isStructured && delta?.content) {

                            // parse structured output

                        } else {

                            // parse non-structured output
                        }
                        if (!suppressTagline) yield `data: ${tagline}\n\n`
                    } catch (err: any) {
                        yield `event: error\ndata: ${JSON.stringify(err.message)}\n\n`
                    }
```
The `suppressTagline` flag prevents double-yielding of structured chunks.

We parse the structured output response using the new `SseAccumulator`, under `// parse structured output`:
```ts
                            suppressTagline = true
                            if (acc.lexer.fallback) {
                                acc.completion.text.push(delta.content)
                                const rawEvent = textPacket(delta.content, acc.model)
                                if (rawEvent !== null) yield rawEvent
                            } else {
                                const mark = acc.completion.text.length
                                const fell = acc.lexer.feed(delta.content, sink)

                                const mainEvent = textPacket(acc.completion.text.slice(mark).join(''), acc.model)
                                if (mainEvent !== null) yield mainEvent

                                if (fell !== null) {
                                    if (acc.completion.flushPending()) yield textPacket('\\', acc.model)!
                                    acc.summary.flushPending()
                                    acc.completion.text.push(fell)
                                    yield `event: error\ndata: ${JSON.stringify('structured output schema violation; passing raw text through')}\n\n`
                                    const restEvent = textPacket(fell, acc.model)
                                    if (restEvent !== null) yield restEvent
                                }
                            }
```

Non-structured output is parsed as in `llmChat`, adapted to the new `SseAccumulator`, 
under `// parse non-structured output`:
```ts
                            // the following three fields usage should be mutually exclusive
                            // assemble response tokens into full completion
                            if (delta?.content) acc.completion.text.push(delta.content)
                            // some models (e.g., Qwen, Deepseek) stream their reasoning
                            else if (delta?.reasoning_content) acc.reasoning += delta.reasoning_content
                            else if (delta?.reasoning) acc.reasoning += delta.reasoning
```

Before the `finally()` block, add a `catch()` block such that the `try/finally`
becomes a triplet `try/catch/finally`:
```ts
    } catch (err: any) {
        if (err.code === 'ERR_STREAM_PREMATURE_CLOSE') throw err
        // only upstream failure becomes an error frame
        upstreamReadFailure = err.message
        response.body.destroy()
```

After the `try/catch/finally` block, add before the end brace of `yieldSse()`:
```ts
    // withheld backslash from any split escape flushes when the stream ends
    if (acc.completion.flushPending()) {
        const flushEvent = textPacket('\\', acc.model)
        if (flushEvent !== null) yield flushEvent
    }

    // yield upstream read fail as SSE error event
    if (upstreamReadFailure !== null) {
        yield `event: error\ndata: ${JSON.stringify(`upstream read failed: ${upstreamReadFailure}`)}\n\n`
    }
```

### <code>llmsearch()</code>

Finally, the handler itself. The handler `llmsearch()` has the same
signature as `llmchat()`. Delete the existing `llmchat()` handler. It is no longer compatible with the new SSE stream handling functions.
```ts
export const llmsearch: Http2RouteHandler = async function (request, reply) {

    // llmChat's request validation
    const rawRequest = RawRequest.safeParse(request.body)
    if (!rawRequest.success) {
        // failed zod validation
        return logErr(request, reply, HttpStatus.UNPROCESSABLE_ENTITY, rawRequest.error.message)
    }
    const openAIRequest = rawRequest.data as OpenAIRequest
    if (openAIRequest.messages === undefined) {
        // raw messages must be present
        return logErr(request, reply, HttpStatus.UNPROCESSABLE_ENTITY, 'messages must be set')
    }

    // handler only works with SSE stream
    if (openAIRequest.stream !== true) {
        return logErr(request, reply, HttpStatus.UNPROCESSABLE_ENTITY, 'stream must be true')
    }

    // insert prompt

    // convet prompt to plaintext

    const isStructured = openAIRequest.response_format == null
    try {
        
        // context assembly
        
    } catch (err: any) {
        this.sql.updateDegrade.run(turnID)
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, err.message)
    }

    // retrieve JSON schema to be used with response_format
    if (isStructured) openAIRequest.response_format = structuredResponseFormat
    // forward prompt to LLM runner (with response_format specified)
    const response = await routePrompt(this, request, reply, openAIRequest)
    if (response === null) {
        this.sql.updateDegrade.run(turnID)
        return
    }

    // handle SSE stream

    // stream-end write
}
```

Insert the arriving prompt to the `turns` table as we did in `llmChat`, no changes:
```ts
    let turnID = 0
    try {
        // save prompt to db    
        // use null for appID to test SSE error event  
        turnID = Number(this.sql.insertTurn.run(openAIRequest.appID, Buffer.from(JSON.stringify(openAIRequest.messages))).lastInsertRowid)
    } catch (err: any) {
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, err.message)
    }
```

The
context we reconstruct to accompany the prompt on its way to the LLM, however, is no longer just all
the database entries belonging to the same `appID`, in chronological order. Instead, the context now
consists of a `recall` block and a `history` block as shown in [Figure 1 in the cover
page](llmVec#unified-context). The HTTP request itself will now carry a strict `response_format`.

Whereas previously we only insert the arriving prompt as a JSON string as an SQL BLOB, we now need
to extract the user's *utterance*, converted into plain text, which we will store in the local 
variable, `prompt` (a *totum pro parte*). The extraction is capped at `MAX_RECALL_ITEM_CHARS` as required
by its users.
```ts
    // the snapshot is captured pre-zod (raw request.body, not the parsed
    // openAIRequest)
    const snapshotJson = JSON.stringify((request.body as { messages: unknown }).messages)
    const [prompt] = capRunes(promptPlaintext(snapshotJson), MAX_RECALL_ITEM_CHARS)
```

The plaintext `prompt` is used by `recallBlock()` to perform semantic search, and
in the stream-end write in deciding whether to create embedding for this turn for semantic search at all.
Add the following code under `// context assembly`:
```ts
        // create recall block with the prompt for semantic search
        const { recall, historyFloor } = await recallBlock(this, openAIRequest.appID, prompt)

        // attach recall+history as context+prompt to openAIRequest
        // reconstruct history, with the current prompt appended
        openAIRequest.messages = retrieveHistory(this.sql, openAIRequest.appID, historyFloor, turnID)
        
        // add recall block to the front of history, recallMessage() will set "role: system" on the message
        if (recall.length > 0) openAIRequest.messages.unshift(recallMessage(recall))
        // one memmove of N pointers for dense (not holey) array, not dictionary
```

At the end of the `llmsearch()` function, we handle the SSE stream, taking into account whether
the stream uses structured output, is malformed, or does not use structured output at all.
```ts
    // prepare reply to send to client
    reply.hijack()  // tell Fastify to hand over payload serialization, 
                    // connection lifecycle, timer management, and connection termination
    reply.raw.setHeader('Content-Type', 'text/event-stream')

    const acc: SseAccumulator = {
        completion: new Capture(), summary: new Capture(), reasoning: '', finishReason: null, model: null, lexer: new CompletionLexer(),
    }
    let streamError: unknown = null
    try {
        await pipeline(
            Readable.from(yieldSse(response, acc, isStructured)),
            reply.raw,
            // end: false keeps the socket open through the stream-end write, so
            // a failed write can still yield a final SSE error event
            { end: false },
        )
    } catch (err: any) {
        response.body.destroy()
        streamError = err
        // if client disconnects early, pipeline automatically throws an AbortError
        // and correctly destroys the underlying fetch body and readline interface.        
        if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE' && !reply.raw.writableEnded) {
            // may not be able to send to client anymore
            console.error(`Pipeline Error: ${err.message}`)
            // forcibly destroy the raw response stream to stop it hanging.
            reply.raw.destroy(err)
        }
    }
```

### The stream-end write

When an LLM stream ends, we write to the `turns` table five things of the turn it belongs to: the
turn's reasoning, completion, summary, completed flag, and, if all went well, an embedding generated
for the turn so that it can be recalled when semantic search is performed. If the frontend's
connection dropped, e.g., due to network error, after the LLM has fully delivered its response, but
before the write has completed, we don't want to lose the exchange. Furthermore, the user may have
seen the LLM response due to streaming and thus expects to see the results when they reconnect.

We now write four of the five things of the turn a stream belongs to: the turn's
reasoning, completion, summary, and completed flag. Since `better-sqlite3` runs
synchronously on Node.js's event loop, we don't have to worry about concurrent
read-write to SQLite and its attending lock and retry management.
To ensure that the same write happens whether the stream ends cleanly or the user drops the
connection, in which case the write must still complete, it is
run after the pipeline returns. After the pipeline returns, `yieldSse()` has
already flushed everything it could to the socket and the accumulator still holds 
the final text, albeit potentially a partial capture on a disconnect. Add to
`llmsearch()`, under `// stream-end write`, right before the `llmsearch()` closing brace:
```ts
    acc.completion.flushPending()
    acc.summary.flushPending()
    const completion = acc.completion.text.join('')
    const summary = acc.summary.text.join('')
    const completed = acc.finishReason === 'stop' ? 1 : 0
    try {
        this.sql.updateTurn.run(completion, summary, acc.reasoning, completed, turnID)

        // end-of-stream summary embedding
        
    } catch (err: any) {
        console.error(`SQLite turn result update error: ${err.message}`)
        // the write is detached from the relay pipeline, so only a client
        // still connected can be told
        if (streamError === null && !reply.raw.writableEnded) {
            reply.raw.write(`event: error\ndata: ${JSON.stringify(err.message)}\n\n`)
        }
    }
    if (streamError === null && !reply.raw.writableEnded) reply.raw.end()
    
    return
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
```ts
        if (completed === 1 && this.runners.embed) {
            const trimmed = summary.trim()
            if (!trimmed) {
                const completionRunes = [...completion].length
                if (completionRunes > MAX_EMBED_ITEM_CHARS)
                    console.warn(`turn ${turnID}: no summary; embedding the first ${MAX_EMBED_ITEM_CHARS} of ${completionRunes} chars`)
            }
            const text = trimmed || capRunes(completion, MAX_EMBED_ITEM_CHARS)[0]
            // do the embedding
            if (text && prompt) void embedTurnText(this, turnID, text)
        }
```
If the turn has an empty prompt, or has a multi-modal prompt with no plaintext, we do not bother to
generate an embedding for the turn at all, even if it has a summary because it will be discarded
during history reconstruction--even if it were returned by semantic search. And of course, we won't
bother with embedding if we don't have access to an embedding model.

### <code>embedTurnText()</code> and embedding concurrency

Of the five things of the turn a stream belongs to, `embedTurnText()` handles embedding generation.
If `embedTurnText()` successfully generates and inserts an embedding into the `turns` table,
it will then set the `snapshotDirty` flag. The next time the `waloop()` background task
runs, if the `snapshotDirty` flag is set, it will initiate `sqlite-vector`'s `vector_quantize()`, 
to turboquant-compress the whole `embedding` column of the `turns` table for semantic search.
The embedding function itself (`embedText()`) is run as a background task, paced out by `embedSlot()`. When a stream completed,
the front-end's HTTP request can be closed without waiting for the turn's embedding to finish.
Add the following constant and three functions to the your `handlers.ts`, at the top level:
```ts
const pendingEmbeds = new Set<Promise<void>>() // for shutdown cleanup

function embedTurnText(app: FastifyHttp2Instance, turnID: number, text: string): void {
    // fire off async embedText(), paced out by embedSlot()
    const task = embedSlot(async () => {
        try {
            const embedding = await embedText(app, text)
            app.sql.updateEmbedding.run(blobFromUnit(embedding), turnID)
            app.snapshotDirty.value = true
        } catch (err: any) {
            console.error(`turn embedding failed for turn ${turnID}: ${err.message}`)
        }
    })
    pendingEmbeds.add(task)
    // must handle task rejection, else Node's default kills the process
    task.finally(() => { pendingEmbeds.delete(task) }).catch(() => { })
}
```
If embedding fails, the turn will not be included in semantic search, but will stay in the `turns`
table and still participate in `history`, not `recall`, reconstruction, until they age out.

Embedding tasks still pending and queued in `pendingEmbeds` will be cleaned up by `onShutdown()`, though we have to provide a helper function:
```ts
export async function drainEmbeds(timeoutMs: number): Promise<void> {
    await Promise.race([
        Promise.allSettled([...pendingEmbeds]),
        new Promise<void>(done => setTimeout(done, timeoutMs).unref()),
    ])
}
```

Embedding models, including the local one linked into `harnessd`, can only tolerate so many
concurrent requests due to resource capacity. We use `embedSlot()` to cap and pace out our outstanding embedding requests if they come in
a burst. 
```ts
async function embedSlot(run: () => Promise<void>): Promise<void> {
    while (freeEmbedSlots === 0) await new Promise<void>(wakeup => embedWaiters.push(wakeup))
    freeEmbedSlots--
    try { await run() } finally {
        freeEmbedSlots++
        embedWaiters.shift()?.()
    }
}
```

We're done with `handlers.ts`. Save and exit the file.

## Build and test run

:point_right:`TypeScript` is a compiled language, like C/C++ and **unlike** JavaScript and
Python, which are interpreted languages. This means you **must** run `pnpm build` **each and
every time** you made changes to your code, for the changes to show up when you run `node`.

To build your server, transpile TypeScript into JavaScript:
```bash
server$ pnpm build
```

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo node harnessd.js
# Hit ^C to end the test
```

With the local `fastembed` variant configured, the first time `harnessd` launches, it
will download the model into the cache directory before the server starts
serving---be patient; later startups load it from the cache. Watch the startup log:
with `[embed]` configured you should see the runner marked ACTIVE and no
`sqlite-vector unavailable` lines. The cover spec provides instructions on [Testing
`/llmsearch` and semantic recall](llmVec#testing-llmsearch-and-semantic-recall).

## References
- [sqliteai/sqlite-vector](https://github.com/sqliteai/sqlite-vector) (npm: `@sqliteai/sqlite-vector`)
- [zod: Schema Declaration & Validation](https://zod.dev/)
- [OpenAI: Structured outputs](https://developers.openai.com/api/docs/guides/structured-outputs)
- [OpenAI: Create embeddings](https://developers.openai.com/api/docs/guides/embeddings)
- [fastembed-js](https://github.com/qdrant-labs/fastembed-js) (npm: `fastembed`)
- [TurboQuant: vector quantization](https://arxiv.org/abs/2504.19874)

<hr>
Prepared by Sugih Jamin | Last updated November 11th, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
