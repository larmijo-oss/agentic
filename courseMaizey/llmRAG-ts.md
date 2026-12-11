---
layout: spec
---
# <code>TypeScript</code> with <code>Fastify</code>

### [Cover Page](llmRAG)

We assume that your `harnessd` code base has all the code from the [`llmVec`](llmVec-ts)
tutorial. We make changes only to the `main.ts`, `handlers.ts`, and `pensieve.ts` files.

## <code>main.ts</code>: provisioning, not creating, the index

Change to your `harnessd` folder and edit the file `main.ts`:
```bash
server$ cd ~/agentic/harnessd
server$ vi main.ts
```

### <code>SQLStatements</code> and <code>initDB()</code>

The `better-sqlite3` database driver requires SQL statements to be pre-validated and
byte-compiled. In `initDB()`, add the `insertFtsPrompt` and `selectKeywordLeg`
statements to the declaration of your `const sqlStatements`. Then update the
`hydrateRecall` statement to also fetch the turn's `embedding` column. In addition to
updating the `turns` table at the end of a turn's stream, we must now also update the
keyword index if the turn completed. We want to do both of these operations in one
database `transaction()` such that if one cannot be completed both will be rolled back.
For that, the `llmsearch()` API handler needs to access `rwdb`, which we make
available here. 
```ts
        insertFtsPrompt: rwdb.prepare(
            `INSERT INTO turns_kw_idx(rowid, prompt_text, summary_text) VALUES (?, ?, ?)`
        ),
        selectKeywordLeg: rwdb.prepare(
            `SELECT rowid FROM turns_kw_idx
             WHERE turns_kw_idx MATCH ? AND rowid IN (
                 SELECT turnID FROM turns WHERE appID = ? AND turnID < ?
                 ORDER BY turnID DESC LIMIT ?)
             ORDER BY rank`
        ),
        hydrateRecall: rwdb.prepare(    // now also fetch turn's `embedding`
            `SELECT turnID, prompt, embedding FROM turns WHERE turnID IN (SELECT value FROM json_each(?))`
        ),
        rwdb,   // make `rwdb` available to handler functions, to initiate SQL transaction
```

**`insertFtsPrompt`**. We saw in [*The keyword index*](llmRAG#the-keyword-index) section of
the cover page how FTS5 builds the keyword index from *both* the `prompt` and
`summary` of a completed turn. We pass both to SQLite's FTS5 in this `INSERT` statement.

**`selectKeywordLeg`**. When we perform a keyword search, the `selectKeywordLeg` SQL
statement scans the FTS5's keyword index. Whereas matching turns are ranked by cosine
distance in the vector leg, in the keyword leg matching turns are ranked by FTS5's
built-in BM25 relevance measure, as described in [*The keyword
index*](llmRAG#the-keyword-index) section. Whereas retrieval by relevance is done by
the `vector_quantize_scan()` in the vector leg, the equivalent role is done by the
`MATCH` operator in the keyword leg. `MATCH` is a standard SQL operator keyword, but
it has been appropriated by SQLite to serve FTS5's keyword matching and ranking
algorithm, the way `vector_quantize_scan()` is `sqlite-vector`'s vector matching and
ranking algorithm.

As with `vector_quantize_scan()` in the vector leg, FTS5 also does not allow us to
apply any filtering during the keyword scan. In the vector leg, if we had selected
the top-ranked `MAX_VECTOR_LEG_CANDIDATES` globally we may not have netted any
belonging to our `appID`. Similarly here if we selected the top-ranked
`MAX_KEYWORD_LEG_CANDIDATES` globally, we may not net any belonging to our `appID`.
In the vector leg, we work around this problem by doing lazy accumulation, by
collecting up to `MAX_VECTOR_LEG_CANDIDATES` of turns returned by
`vector_quantize_scan()`. Unfortunately we are not able to do lazy accumulation with
FTS5. Instead, we simply pre-select up to `LIMIT` number of turns belonging to
`appID`, and older than `scanFloor`, and *then* rank *only these turns* using FTS5's
BM25 algorithm. We will set `LIMIT` to `MAX_KEYWORD_LEG_CANDIDATES` when using the
prepared `selectKeywordLeg` statement. A turn not pre-selected with a better BM25
score would thus be completely missed by the keyword leg. As with the vector leg, the
list returned contains only the `turnID`'s of the winning entries.

### The keyword index backfill *(optional)*

If you don't need to keep the content of your SQLite database, you can delete all of its contents
before running the `harnessd` of this tutorial:
```bash
server$ sudo systemctl stop harnessd
server$ sqlite3 harnessd.db
sqlite> delete from turns; vacuum;
```
and skip this subsection.

However, if your SQLite database already stores a large number of turns, giving you a long
context to work with, it may be useful to keep your existing SQLite database content. In that
case, you need to create a keyword index of the existing turns.

In `initDB()`, below the `sqlStatements` object, right before the `return` statement, backfill
the keyword index:
```ts
    try {
       	// keyword-index backfill: run synchronously, not spawned — else would race a live turn's FTS feed
        handlers.backfillFtsIndex(rwdb, sqlStatements.insertFtsPrompt)
    } catch (error) {
        console.error("turns_kw_idx backfill failed:", error)
    }
```
The `better-sqlite3` driver is synchronous, so the backfill scan cannot interleave with a live turn
anyway; running it before binding fastify to a listening port further makes this ordering explicit.

We're done with `main.ts`. Save and exit the file.

## <code>pensieve.ts</code>

To `pensieve.ts` we add the keyword-search infrastructure to give hybrid-search
capability to our long-term memory: construction of the keyword leg, RRF with
conviction gate merging, and MMR selection.

Edit the file `pensieve.ts`:
```bash
server$ vi pensieve.ts
```

Add the following constants below the definition of `MAX_RECALL_ITEM_CHARS`:
```ts
const MAX_MATCH_TERMS = 32                  // initial prompt words, incl. stop words, to match against
const RRF_K = 60                            // rrf formula's damping constant
const UNRANKED = Number.MAX_SAFE_INTEGER    // if a turn appears in one leg but not the other
const MAX_CONVICTION_RANK = 8               // conviction gate: single-leg always pass
const MAX_CONVICTION_ITEMS = 24             // max number of turns the gate may pass
const MAX_KEYWORD_LEG_CANDIDATES = 512      // max turns in keyword leg
const MMR_LAMBDA = 0.5                      // relevance/diversity weight in MMR selection
```

### <code>recallTurns()</code>: orchestration

The job of `recallTurns()` comprises the *retrieval* and *hydration* of turns older
than `scanFloor` to be included in the recall block. In `llmVec` *retrieval* is by
semantic search: how close is an old turn to the prompt in terms of meaning (cosine
distance)? From the vector scan we budgeted a list of at most
`MAX_VECTOR_LEG_CANDIDATES` number of `turnID`s, sorted by the turns' closeness in
meaning to the prompt. To populate the recall block, we *hydrate* each `turnID`:
retrieve its `prompt` from the `turns` table, convert it to plaintext and add the
plaintext to the recall block. The recall block is allowed at most `MAX_RECALL_ITEMS`
or `MAX_RECALL_CHARS`, whichever comes first.

In `llmRAG`, the job of `recallTurns()` remains the same. However, both the *retrieval*
and the *hydration* processes have changed. While we keep the semantic search of the vector
scan to retrieve turns older than `scanFloor`, we introduce a second, keyword search to
retrieve such turns, using the `selectKeywordLeg` SQL statement. Semantic search may rank a turn
matching the prompt exactly in words very low if the meaning of the words are subsumed by
the meaning of the surrounding text. "A walk along the beach, in the orange glow of sunset"
ranks high for a semantic search on "a romantic stroll" but ranks lower for a semantic
search on "beach walk orange". Keyword search counterbalances semantic search's emphasis on
meaning to give weight to literal word matches. Given the expanded process involved, we
rewrite `recallTurns()` completely. Replace the `recallTurns()` in your code with the
following, which has the same signature as the previous version and also starts by
embedding the current prompt to be used as a search term. We take this opportunity to
introduce the `RecallCandidate` type and a `dotProduct()` helper function which `recallTurns()` 
and the MMR selection function will use later:
```ts
// one hydrated recall candidate for use by MMR
type RecallCandidate = { turnID: number; prompt: string; cost: number; embedding: number[] | null }

function dotProduct(a: number[] | null, b: number[] | null): number {
    if (a === null || b === null) return 0
    let sum = 0
    for (let i = 0; i < Math.min(a.length, b.length); i++) sum += a[i]! * b[i]!
    return sum
}

async function recallTurns(app: FastifyHttp2Instance, appID: string, prompt: string, scanFloor: number): Promise<Recall[]> {
    const embedding = app.runners.embed === null || app.sql.recall === null
        ? []
        : await embedText(app, prompt).catch((err: any) => {
            console.error(`vector leg failed: ${err.message} (keyword-only recall)`)
            return [] as number[]
        })

    // run the two legs

    // fuse and gate

    // retrieve prompt and embedding and prepare recall candidates

    return mmrSelect(candidates, embedding.length > 0 ? embedding : null) // remove redundancy, widen diversity
}
```

We now construct the vector and keyword legs. Replace `// run the two legs` comment with: 
```ts
    const matchQuery = buildMatchQuery(prompt)
    let vecIDs: number[] = []
    let kwIDs: number[] = []
    const legFailures: string[] = []

    // vector leg
    try {
        if (embedding.length > 0 && app.sql.recall !== null) {
            vecIDs = (app.sql.recall!.selectVectorLeg.all(blobFromUnit(embedding), appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES) as { rowid: number }[]).map(row => row.rowid)
        }
    } catch (err: any) { legFailures.push(`vector: ${err.message}`) }

    // keyword leg
    if (matchQuery) {
        try {
            kwIDs = (app.sql.selectKeywordLeg.all(matchQuery, appID, scanFloor, MAX_KEYWORD_LEG_CANDIDATES) as { rowid: number }[]).map(row => row.rowid)
        } catch (err: any) { legFailures.push(`keyword: ${err.message}`) }
    }
    
    if (legFailures.length === 2) throw new Error(legFailures.join('; '))
    if (legFailures.length) console.error(legFailures.join('; '))
    if (vecIDs.length === 0 && kwIDs.length === 0) return []
```
If either the vector or keyword leg fails or does not return any results, hybrid
search simply returns results from the successful leg. It returns an error only if
both legs fail---and `recallBlock()` then serves the `MAX_FALLBACK_TURNS` window,
i.e. bounded history.

The `MATCH` operator of FTS5 used in the `selectKeywordLeg` SQLite statement expects
to be given the keywords to be matched in its specialized query format: quoted
phrases joined by `OR`. The current prompt that we want to perform keyword search on
is of course in plaintext, not yet formatted in that specialized format. The function
`buildMatchQuery()` below takes our plaintext prompt, transforms it, and returns it
in the specialized query format. Add `buildMatchQuery()` **outside** `recallTurns()`:
```ts
function buildMatchQuery(prompt: string): string {
    return prompt.split(/\s+/).filter(Boolean).slice(0, MAX_MATCH_TERMS)
        .map(token => '"' + token.replaceAll('"', '""') + '"').join(' OR ')
}
```

Given two turns, one from each of these two lists, how do we adjudicate which of them
is "closer" to the current prompt? This task is made especially difficult since the
distance metrics used by two legs are basically incomparable. Further, the range of the
distance metric in the vector leg is bounded to [0, 2]. The range of the metric used
in the keyword leg is unbounded, (-∞, 0). We use `rrfFuse()` to create a fused leg from
these two incomparable legs.

**<code>rrfFuse()</code>**: How do turns in the list returned by the vector leg rank
against those returned by the keyword leg? How to decide which ones are more relevant
to a given prompt given that the vector and keyword legs use different metrics
(cosine distance vs. BM25) to score the turns? Reciprocal-rank fusion first assigns a
new score to each turn based solely on its ranking within its leg, completely
ignoring the scoring metric used. Then it merges the two lists, sorting the turns by
their new scores, breaking ties by their `turnID`. If a turn appears in both legs, it
is inserted only once in the fused list, with its score being the sum of its scores
from both legs. Add below `buildMatchQuery()`: 
```ts
// RRF: sum 1/(k+rank) per leg
function rrfFuse(vecLeg: number[], kwLeg: number[]): Array<{ turnID: number; ranks: [number, number] }> {
    const fused = new Map<number, { score: number; ranks: [number, number] }>()
    for (const [legIdx, leg] of [vecLeg, kwLeg].entries()) {
        for (const [rank, turnID] of leg.entries()) {
            const entry: { score: number; ranks: [number, number] } =
                fused.get(turnID) ?? { score: 0, ranks: [UNRANKED, UNRANKED] }
            entry.score += 1 / (RRF_K + rank)
            entry.ranks[legIdx] = Math.min(entry.ranks[legIdx] ?? UNRANKED, rank)
            fused.set(turnID, entry)
        }
    }
    return [...fused.entries()]
        .sort((a, b) => (b[1].score - a[1].score) || (a[0] - b[0]))
        .map(([turnID, entry]) => ({ turnID, ranks: entry.ranks }))
}
```
In addition to the fused placement, each turn retains its original rank in the leg(s)
it is listed. If an entry is not listed in a leg, it is assigned the `UNRANKED`
sentinel for that leg.

To retrieve a budgeted list of at most `MAX_CONVICTION_ITEMS` number of `turnID`s,
`recallTurns()` further subjects each turn to a *conviction gate* selection process. To
pass the *conviction gate*, a turn must either appear in the top
`MAX_CONVICTION_RANK` (8) of its leg, or appear in both legs. Replace `// fuse and
gate` in `recallTurns()` with: 
```ts
    // conviction gate: top of either leg, or found on both legs
    const fusedList = rrfFuse(vecIDs, kwIDs)
        .filter(({ ranks }) => ranks[0] < MAX_CONVICTION_RANK || ranks[1] < MAX_CONVICTION_RANK
            || (ranks[0] !== UNRANKED && ranks[1] !== UNRANKED))
        .slice(0, MAX_CONVICTION_ITEMS)
        .map(({ turnID }) => turnID)
    if (fusedList.length === 0) return []
```

**Hydration**. Only turns that pass through the *conviction gate* are then *hydrated*.
Compared to `llmVec`, the hydration process itself now adds a second selection pass. To
support this second selection pass, we retrieve the turn's summary embedding while
retrieving the turn's prompt. Then we prepare each candidate turn for MMR selection.
Replace `// retrieve prompt and embedding and prepare recall candidates` with:
```ts
    const rows = app.sql.hydrateRecall.all(JSON.stringify(fusedList)) as { turnID: number; prompt: Buffer; embedding: Buffer | null }[]

    const dim = app.runners.embed?.dim ?? 0

    // hydrated turn, plus embedding for use by MMR
    const fusedTurns = new Map(rows.map(row => [row.turnID, row]))

    // prepare RecallCandidate
    const candidates: RecallCandidate[] = []
    for (const turnID of fusedList) {
        const row = fusedTurns.get(turnID)
        if (row === undefined) continue

        // cap the per-turn display text
        const [prompt, cost] = capRunes(promptPlaintext(row.prompt), MAX_RECALL_ITEM_CHARS)
        if (cost === 0) continue

        // convert SQLite BLOB to number[] for MMR
        const embedding = row.embedding
        const embeddingVec = embedding !== null && embedding.length === dim * 4
            ? Array.from({ length: dim }, (_, i) => embedding.readFloatLE(i * 4))
            : null
        
        candidates.push({ turnID, prompt, cost, embedding: embeddingVec })
    }
```

The function now hands the candidates and the current prompt embedding to
`mmrSelect()` below. The current prompt embedding may be empty, in which case MMR
only widens the diversity of the selected pool.

**<code>mmrSelect()</code>**: relevance minus redundancy:
```ts
function mmrSelect(candidates: RecallCandidate[], prompt: number[] | null): Recall[] {
    const recall: Recall[] = []
    const selected: Array<number[] | null> = []    // selected embeddings, in selection order
    let remaining = MAX_RECALL_CHARS
    const taken = new Array<boolean>(candidates.length).fill(false)

    // relevance against the current prompt is loop-invariant; compute once per candidate
    const similarity = candidates.map(candidate => ({ candidate, relevance: dotProduct(candidate.embedding, prompt) }))

    // can do selection only if current prompt can be embedded and
    // some candidates have summary embeddings
    const canSelect = prompt !== null && candidates.some(candidate => candidate.embedding !== null)

    for (;;) { // worst-case time complexity: O(N^3)
        // pick the next best candidate
        // do the MMR selection
    }
    return recall
}
```

Here is the crux of the MMR algorithm: at each step pick the candidate maximizing
`λ·relevance − (1−λ)·redundancy`, where redundancy is the candidate's similarity to
the *already-selected* bullets. All vectors are unit-length (written normalized in
`llmVec`), so "similarity" is just a dot product (a negative dot product is clamped
to 0, per standard MMR). A candidate too big for the remaining budget is skipped and
never to be considered again for the current prompt. Replace `// pick the next best candidate` with: 
```ts
        let nextBestTurn: RecallCandidate | null = null
        let nextBestIndex = -1
        let nextBestScore = -Infinity
        
        for (const [idx, { candidate, relevance }] of similarity.entries()) {
            if (taken[idx]) continue
            
            // check budget fit
            if (candidate.cost > remaining) { taken[idx] = true; continue } // skip-if-unfit
            
            // determine redundancy
            let diversity = 0
            for (const embedding of selected) {
                diversity = Math.max(diversity, dotProduct(candidate.embedding, embedding))
            }

            // compute MMR score
            const score = MMR_LAMBDA * relevance - (1 - MMR_LAMBDA) * diversity

            // make MMR selection
            if (score > nextBestScore) { nextBestTurn = candidate; nextBestIndex = idx; nextBestScore = score }
        }
```

Now we pick up to `MAX_RECALL_ITEMS` MMR selected turns to return. If `canSelect` is
false, we simply return that many turns from the `candidates` list, by RRF ordering.
Replace `// do the MMR selection` with:
```ts
        if (nextBestTurn === null) break
        if (canSelect && nextBestScore <= 0.0 && recall.length > 0) break
        taken[nextBestIndex] = true

        // update budget
        remaining -= nextBestTurn.cost

        // hydrate selected
        recall.push({ turnID: nextBestTurn.turnID, prompt: nextBestTurn.prompt })

        // keep the selected
        selected.push(nextBestTurn.embedding)

        // stop when we have MAX_RECALL_ITEMS
        if (recall.length >= MAX_RECALL_ITEMS) break
```

We're done with `pensieve.ts`. Save and exit the file.

## <code>handlers.ts</code>

Edit `handlers.ts`:
```bash
server$ vi handlers.ts
```

Add:
```ts
import type BetterSqlite3 from 'better-sqlite3'
```

### <code>llmsearch()</code>

We previously converted the `messages` user sent into plain text, capped at
`MAX_RECALL_ITEM_CHARS`. Now we need to convert the full prompt to plain text, to be
used in constructing the keyword index. Replace: 
```ts
    const [prompt] = capRunes(promptPlaintext(snapshotJson), MAX_RECALL_ITEM_CHARS)
```
with:
```ts
    const fullPrompt = promptPlaintext(snapshotJson)
    const prompt = capRunes(fullPrompt, MAX_RECALL_ITEM_CHARS)[0]
```

In addition to updating the `turns` table at the end of a turn's stream, we must now
also update the keyword index if the turn completed. We want to do both of these
operations in one database transaction such that if one cannot be completed both will
be rolled back. Replace:
```ts
        this.sql.updateTurn.run(completion, summary, acc.reasoning, completed, turnID)
```
with:
```ts
        this.sql.rwdb.transaction(() => {
            this.sql.updateTurn.run(completion, summary, acc.reasoning, completed, turnID)
            if (completed === 1) {
                feedFtsIndex(this.sql.insertFtsPrompt, turnID, fullPrompt, summary)
            }
        })()
```

Add the `feedFtsIndex()` helper function:
```ts
function feedFtsIndex(insertFtsPrompt: BetterSqlite3.Statement, turnID: number, prompt: string, summary: string): boolean {
    // only turn with prompt may be recalled
    if (!prompt) return false
    
    insertFtsPrompt.run(turnID, prompt, summary)
    return true
}
```

### <code>backfillFtsIndex()</code> (optional)

If you decided to keep your SQLite database content from `llmVec` in the `main.ts`
section above, you'd need to create a keyword index of the old content. Your `initDB()`
function will run the following `backfillFtsIndex()` function every time `harnessd`
launches before listening for incoming requests.
```ts
export function backfillFtsIndex(rwdb: BetterSqlite3.Database, insertFtsPrompt: BetterSqlite3.Statement) {
    // set the high-water mark, the latest turn already added into the keyword index,
    // which should be 0 if building the keyword index for the first time from old db content
    let highWaterMark = (rwdb.prepare(
        `SELECT COALESCE(MAX(rowid), 0) AS hi FROM turns_kw_idx`
    ).get() as { hi: number }).hi
    
    let fed = 0
    // build the keyword index

    if (fed > 0) console.info(`turns_kw_idx backfilled ${fed} turns`)
}
```

In case the existing database has a very long history with a large number of turns, we don't
want to read it in all at once. Instead we ingest it in batches of 256 turns and feed each individually to `feedFtsIndex()` above. Replace `// build the keyword index` with:
```ts
    const selectBatch = rwdb.prepare(
        `SELECT turnID, prompt, summary FROM turns
            WHERE completed = 1 AND turnID > ?
            ORDER BY turnID LIMIT 256`
    )
        
    for (;;) {
        // better-sqlite3 refuses any write while an `iterate()` cursor is open, 
        // `.all()` drains the statement and closes it
        const rows = selectBatch.all(highWaterMark) as { turnID: number; prompt: Buffer; summary: string | null }[]
        if (rows.length === 0) break
        
        try {
            rwdb.transaction(() => {
                for (const { turnID, prompt, summary } of rows) {
                    if (feedFtsIndex(insertFtsPrompt, turnID, promptPlaintext(prompt), summary ?? '')) fed++
                }
            })()
        } catch (err: any) {
            console.error(`fts backfill page failed after turn ${highWaterMark}: ${err.message}`)
            return
        }
        highWaterMark = rows[rows.length - 1]!.turnID
    }
```
We're done with `handlers.ts`. Save and exit the file.

## Build and test run

:point_right:`TypeScript` is a compiled language, like C/C++ and **unlike** JavaScript and Python,
which are interpreted languages. This means you **must** run `pnpm build` **each and every
time** you made changes to your code, for the changes to show up when you run `node`.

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

The cover spec provides instructions on [Testing `/llmsearch` and hybrid
recall](llmRAG#testing-llmsearch-and-hybrid-recall).

<hr>
Prepared by Sugih Jamin | Last updated: November 22nd, 2026
