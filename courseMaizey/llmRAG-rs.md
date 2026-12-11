---
layout: spec
---
# <code>Rust</code> with <code>axum</code>

### [Cover Page](llmRAG)

We assume that your `harnessd` code base has all the code from the [`llmVec`](llmVec-rs)
tutorial. We make changes only to the `main.rs`, `handlers.rs`, and `pensieve.rs` files.

## <code>pensieve.rs</code>

To `pensieve.rs` we add the keyword-search infrastructure to give hybrid-search
capability to our long-term memory: construction of the keyword leg, RRF with
conviction gate merging, and MMR selection.

Change to your `harnessd` folder and edit the file `src/pensieve.rs`:
```bash
server$ cd ~/agentic/harnessd
server$ vi src/pensieve.rs
```

Add to the `use std` import, `mem::take`. And add to the `use serde_json` import, `to_vec`.

Then add the following constants below the definition of `MAX_RECALL_ITEM_CHARS`:
```rs
const MAX_MATCH_TERMS: usize = 32;        // initial prompt words, incl. stop words, to match against
const RRF_K: f64 = 60.0;                  // rrf formula's damping constant
const UNRANKED: usize = usize::MAX;       // if a turn appears in one leg but not the other
const MAX_CONVICTION_RANK: usize = 8;     // conviction gate: single-leg always pass
const MAX_CONVICTION_ITEMS: usize = 24;   // max number of turns the gate may pass
const MAX_KEYWORD_LEG_CANDIDATES: i64 = 512;   // max turns in keyword leg
const MMR_LAMBDA: f32 = 0.5;              // relevance/diversity weight in MMR selection
```

### <code>recallTurns()</code>: orchestration

The job of `recallTurns()` comprises the *retrieval* and *hydration* of turns older
than `scanFloor` to be included in the recall block. In `llmVec` *retrieval* is by
semantic search: how close is an old term to the prompt in terms of meaning (cosine
distance)? From `vectorLeg()` retrieval we budgeted a list of at most
`MAX_VECTOR_LEG_CANDIDATES` number of `turnID`s, sorted by the turns' closeness in
meaning to the prompt. To populate the recall block, we *hydrate* each `turnID`:
retrieve its `prompt` from the `turns` table, convert it to plaintext and add the
plaintext to the recall block. The recall block is allowed at most `MAX_RECALL_ITEMS`
or `MAX_RECALL_CHARS`, whichever comes first.

In `llmRAG`, the job of `recallTurns()` remains the same. However, both the *retrieval*
and the *hydration* processes have changed. While we keep the semantic search of `vectorLeg()`
to retrieve turns older than `scanFloor`, we introduce a second, keyword search to retrieve
such turns, in the function `keywordLeg()`. Semantic search may rank a turn matching the
prompt exactly in words very low if the meaning of the words are subsumed by the meaning
of the surrounding text. "A walk along the beach, in the orange glow of sunset" ranks
high for a semantic search on "a romantic stroll" but ranks lower for a semantic search 
on "beach walk orange". Keyword search counterbalances semantic search's emphasis on meaning
to give weight to literal word matches. Given the expanded process involved, we rewrite
`recallTurns()` completely. Replace the `recallTurns()` in your code with the following,
which has the same signature as the previous version and also starts by generating an
embedding of the current prompt to be used as a search term. We take this opportunity
to introduce the `RecallCandidate` type and a dot-product helper function which `recallTurns()` 
and the MMR selection function will use later:
```rs
// one hydrated recall candidate for use by MMR
struct RecallCandidate {
    turnID:    i64,
    prompt: String,
    cost:      usize,       // display chars, computed once at hydrate
    embedding: Vec<f32>,    // the turn's summary embedding
}

fn dotProduct(a: &[f32], b: &[f32]) -> f32 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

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
    
    // run the two legs
    
    // fuse and gate

    // retrieve prompt and embedding
    
    // prepare recall candidates
    
    Ok(mmrSelect(candidates, &embedding)) // remove redundancy, widen diversity
}
```

**The keyword leg**. In [*The keyword index*](llmRAG#the-keyword-index) section of
the cover page, we saw how FTS5 builds the keyword index from *both* the `prompt` and
`summary` of a completed turn. When we perform a keyword search, the function
`keywordLeg()` below scans the FTS5's keyword index. Whereas matching turns are
ranked by cosine distance in the vector leg, in the keyword leg, matching turns are
ranked by FTS5's built-in BM25 relevance measure, as described in [*The keyword
index*](llmRAG#the-keyword-index) section. Whereas retrieval by relevance is done by
the `vector_quantize_scan()` in the vector leg, the equivalent role is done by the
`MATCH` operator in the keyword leg. `MATCH` is a standard SQL operator keyword, but
it has been appropriated by SQLite to serve FTS5's keyword matching and ranking
algorithm, the way `vector_quantize_scan()` is `sqlite-vector`'s vector matching and
ranking algorithm.

As with `vector_quantize_scan()` in the vector leg, FTS5 also does not allow us to apply any
filtering during the keyword scan. In the vector leg, if we had selected the top-ranked `MAX_VECTOR_LEG_CANDIDATES` globally we may not have netted any belonging to our `appID`.
Similarly here if we selected the top-ranked `MAX_KEYWORD_LEG_CANDIDATES` globally, we may
not net any belonging to our `appID`. In the vector leg, we work around this problem by
doing lazy accumulation, by collecting up to `MAX_VECTOR_LEG_CANDIDATES` of turns returned by `vector_quantize_scan()`. Unfortunately we are not able to do lazy accumulation with FTS5.
Instead, we simply pre-select `MAX_KEYWORD_LEG_CANDIDATES` belonging to `appID`, and older
than `scanFloor`, and *then* rank *only these turns* using FTS5's BM25 algorithm. A turn
not pre-selected with a better BM25 score would thus be completely missed by the keyword leg.
As with the vector leg, the list returned contains only the `turnID`'s of the winning entries. 

Add the `keywordLeg()` function below right after the `vectorLeg()` in your code:
```rs
async fn keywordLeg(
    app: &AppState,
    appID: &str,
    matchQuery: &str,
    scanFloor: i64,
) -> Result<Vec<i64>, sqlx::Error> {
    query_scalar(
        "SELECT rowid FROM turns_kw_idx
         WHERE turns_kw_idx MATCH ? AND rowid IN (
             SELECT turnID FROM turns WHERE appID = ? AND turnID < ?
             ORDER BY turnID DESC LIMIT ?)
         ORDER BY rank",
    )
    .bind(matchQuery)
    .bind(appID)
    .bind(scanFloor)
    .bind(MAX_KEYWORD_LEG_CANDIDATES)
    .fetch_all(&app.rdb)
    .await
}
```

The `MATCH` operator of FTS5 expects to be given the keywords to be matched in its
specialized query format: quoted phrases joined by `OR`. The current prompt that we
want to perform keyword search on is of course in plaintext, not yet formatted in that
specialized format. The function `buildMatchQuery()` below takes our plaintext
prompt, transforms it, and returns it in the specialized query format. Add
`buildMatchQuery()` after your `keywordLeg()`: 
```rs
fn buildMatchQuery(prompt: &str) -> String {
    prompt
        .split_whitespace()
        .take(MAX_MATCH_TERMS)
        .map(|token| format!("\"{}\"", token.replace('"', "\"\"")))
        .collect::<Vec<_>>()
        .join(" OR ")
}
```

We now construct the vector and keyword legs concurrently. Replace `// run the two
legs` comment in your `recallTurns()` with: 
```rs
    let matchQuery = buildMatchQuery(prompt);
    let (vecRes, kwRes) = tokio::join!(
        async {
            if embedding.is_empty() { Ok(Vec::new()) }
            else { vectorLeg(app, appID, &embedding, scanFloor).await }
        },
        async {
            if matchQuery.is_empty() { Ok(Vec::new()) }
            else { keywordLeg(app, appID, &matchQuery, scanFloor).await }
        }
    );
    let (vecIDs, kwIDs) = match (vecRes, kwRes) {
        (Ok(v), Ok(k)) => (v, k),
        (Err(e), Err(_)) => {
            return Err(logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e))
        }
        (Err(e), Ok(k)) => {
            logInfo(clientIP, "recall", "vector", StatusCode::INTERNAL_SERVER_ERROR, &e);
            (Vec::new(), k)
        }
        (Ok(v), Err(e)) => {
            logInfo(clientIP, "recall", "keyword", StatusCode::INTERNAL_SERVER_ERROR, &e.to_string());
            (v, Vec::new())
        }
    };
```
If either the vector or keyword leg fails or does not return any results, hybrid
search simply returns results from the successful leg. It returns an error only if
both legs fail---and `recallBlock()` then serves the `MAX_FALLBACK_TURNS` window,
i.e. bounded history.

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
```rs
// RRF: sum 1/(k+rank) per leg
fn rrfFuse(vecLeg: &[i64], kwLeg: &[i64]) -> Vec<(i64, [usize; 2])> {
    
    let mut fused: HashMap<i64, (f64, [usize; 2])> = HashMap::new();
    for (legIdx, leg) in [vecLeg, kwLeg].into_iter().enumerate() {
        for (rank, id) in leg.iter().enumerate() {
            let entry = fused.entry(*id).or_insert((0.0, [UNRANKED; 2]));
            entry.0 += 1.0 / (RRF_K + rank as f64);
            entry.1[legIdx] = entry.1[legIdx].min(rank);
        }
    }
    
    let mut ranked: Vec<(i64, (f64, [usize; 2]))> = fused.into_iter().collect();
    ranked.sort_unstable_by(|a, b| b.1 .0.total_cmp(&a.1 .0).then_with(|| a.0.cmp(&b.0)));
    ranked.into_iter().map(|(id, (_, ranks))| (id, ranks)).collect()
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
```rs
    // conviction gate: top of either leg, or found on both legs
    let fusedList: Vec<i64> = rrfFuse(&vecIDs, &kwIDs)
        .into_iter()
        .filter(|(_, ranks)| {
            ranks[0] < MAX_CONVICTION_RANK || ranks[1] < MAX_CONVICTION_RANK
                || (ranks[0] != UNRANKED && ranks[1] != UNRANKED)
        })
        .map(|(id, _)| id)
        .take(MAX_CONVICTION_ITEMS)
        .collect();
    if fusedList.is_empty() { return Ok(Vec::new()); }
```

**Hydration**. Only turns that pass through the *conviction gate* is then *hydrated*.
Compared to `llmVec`, the hydration process itself now adds a second selection pass. To
support this second selection pass, we retrieve the turn's summary embedding while
retrieving the turn's prompt. Replace `// retrieve prompt and embedding` with: 
```rs
    let fusedJson = to_vec(&fusedList)
        .map_err(|e| logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    let rows = query_as::<_, (i64, Vec<u8>, Option<Vec<u8>>)>(
        "SELECT turnID, prompt, embedding FROM turns WHERE turnID IN (SELECT value FROM json_each(?))")
        .bind(fusedJson)
        .fetch_all(&app.rdb)
        .await
        .map_err(|e| logClientErr(clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
```

Now we prepare each candidate turn for MMR selection. Replace `// prepare recall candidates` with:
```rs
    let dim = app.runners.embed.as_ref().map_or(0, |embed| embed.dim());

    // hydrated turn, plus embedding for use by MMR
    let mut fusedTurns: HashMap<i64, (Vec<u8>, Option<Vec<u8>>)> =
        rows.into_iter().map(|(turnID, prompt, embedding)| (turnID, (prompt, embedding))).collect();

    // prepare RecallCandidate
    let candidates: Vec<RecallCandidate> = fusedList.iter().filter_map(|turnID| {
        let Some((prompt, embedding)) = fusedTurns.remove(turnID) else { return None };
        let mut prompt = promptPlaintext(from_utf8(&prompt).unwrap_or_default());
        if prompt.is_empty() { return None; }
        
        // cap the per-turn display text
        let cost = match prompt.char_indices().nth(MAX_RECALL_ITEM_CHARS) {
            Some((cut, _)) => { prompt.truncate(cut); MAX_RECALL_ITEM_CHARS }
            None => prompt.chars().count(),
        };

        // convert SQLite BLOB to Vec<f32> for MMR
        let embeddingVec: Vec<f32> = embedding
            .filter(|embedding| embedding.len() == dim * 4)
            .map(|embedding| embedding.chunks_exact(4).map(|word| f32::from_le_bytes(word.try_into().unwrap())).collect())
            .unwrap_or_default();
        
        Some(RecallCandidate { turnID: *turnID, prompt, cost, embedding: embeddingVec })
    }).collect();
```

The function now hands the candidates and the current prompt embedding to
`mmrSelect()` below. The current prompt embedding may be empty, in which case MMR
only widens the diversity of the selected pool.

**<code>mmrSelect()</code>**: relevance minus redundancy:
```rs
fn mmrSelect(mut candidates: Vec<RecallCandidate>, prompt: &[f32]) -> Vec<(i64, String)> {
    let mut recall: Vec<(i64, String)> = Vec::new();
    let mut selected: Vec<usize> = Vec::new();
    let mut remaining = MAX_RECALL_CHARS;
    let mut taken = vec![false; candidates.len()];
    
    // relevance against the current prompt is loop-invariant; compute once per candidate
    let relevance: Vec<f32> = candidates
        .iter()
        .map(|candidate| dotProduct(&candidate.embedding, prompt))
        .collect();

    // can do selection only if current prompt can be embedded and 
    // some candidates have summary embeddings
    let canSelect = !prompt.is_empty() && candidates.iter().any(|candidate| !candidate.embedding.is_empty());
    
    loop { // worst-case time complexity: O(N^3)
        // pick the next best candidate
        // do the MMR selection
    }
    recall
}
```

Here is the crux of the MMR algorithm: at each step pick the candidate maximizing
`λ·relevance − (1−λ)·redundancy`, where redundancy is the candidate's similarity to
the *already-selected* bullets. All vectors are unit-length (stored normalized in
`llmVec`), so "similarity" is just a dot product (a negative dot product is clamped
to 0, per standard MMR). A candidate too big for the remaining budget is skipped and
never to be considered again for the current prompt. Replace `// pick the next best candidate`
with: 
```rs
        let mut nextBestTurn: Option<usize> = None;
        let mut nextBestScore = f32::NEG_INFINITY;
        
        for (idx, candidate) in candidates.iter().enumerate() {
            if taken[idx] { continue; }

            // check budget fit
            let cost = candidate.cost;
            if cost > remaining { taken[idx] = true; continue; } // skip-if-unfit

            // determine redundancy
            let diversity = selected.iter().map(|&sel| dotProduct(&candidates[sel].embedding, &candidate.embedding)).fold(0.0f32, f32::max);

            // compute MMR score
            let score = MMR_LAMBDA * relevance[idx] - (1.0 - MMR_LAMBDA) * diversity;

            // make MMR selection
            if score > nextBestScore { nextBestTurn = Some(idx); nextBestScore = score; }
        }
```

Now we pick up to `MAX_RECALL_ITEMS` MMR selected turns to return. If `canSelect` is
false, we simply return that many turns from the `candidates` list, by RRF ordering.
Replace `// do the MMR selection` with: 
```rs
        let Some(idx) = nextBestTurn else { break };
        if canSelect && nextBestScore <= 0.0 && !recall.is_empty() { break; }
        taken[idx] = true;

        // update budget
        remaining -= candidates[idx].cost;

        // hydrate selected
        let prompt = take(&mut candidates[idx].prompt);
        recall.push((candidates[idx].turnID, prompt));

        // keep the selected
        selected.push(idx);

        // stop when we have MAX_RECALL_ITEMS
        if recall.len() >= MAX_RECALL_ITEMS { break; }
```

We're done with `pensieve.rs`. Save and exit the file.

## <code>main.rs</code>: migrating the SQLite database

If you don't need to keep the content of your SQLite database, you can delete all of its contents
before running the `harnessd` of this tutorial:
```bash
server$ sudo systemctl stop harnessd
server$ sqlite3 harnessd.db
sqlite> delete from turns; vacuum;
```
and skip the remainder of this section.

However, if your SQLite database already stores a large number of turns, giving you a
long context to work with, it may be useful to keep your existing content, in which
case, you need to create a keyword index of the existing turns.

Edit the file `src/main.rs`:
```bash
server$ vi src/main.rs
```

**Before** the line `spawn(waloop(...))`, add:
```rs
    // keyword-index backfill: awaited, not spawned — else would race a live turn's FTS feed
    handlers::backfillFtsIndex(app.wdb.clone(), app.rdb.clone()).await;
```

We're done with `main.rs`. Save and exit the file.

## <code>handlers.rs</code>

Edit `src/handlers.rs`:
```bash
server$ vi handlers.rs
```

Add `process` to the `use std` import.
Add `query_scalar` to the `use sqlx` import. 
And add `to_vec` to the `use serde_json` import.

### <code>llmsearch()</code>

We previously converted the `messages` user sent into plain text, capped at
`MAX_RECALL_ITEM_CHARS`. Now we need to convert the full prompt to plain text, to be
used in constructing the keyword index. Replace: 
```rs
    let prompt: String = promptPlaintext(openAIRequest.messages.get())
        .chars()
        .take(MAX_RECALL_ITEM_CHARS)
        .collect::<String>();
```
with:
```rs
    let fullPrompt = promptPlaintext(openAIRequest.messages.get());
    let prompt: String = fullPrompt.chars().take(MAX_RECALL_ITEM_CHARS).collect();
```

Then give the `fullPrompt`, instead of just the `prompt`, to `StreamEndGuard`:
```rs
        let mut streamEnd = StreamEndGuard::new(app, turnID, fullPrompt);
```
and in `impl Drop for StreamEndGuard`, add `prompt` as the seventh argument to 
`writeTurnResult()`:
```rs
            if let Err(err) = writeTurnResult(&app, turnID, &completion, &summary, &reasoning, completed, &prompt).await {
```

### <code>writeTurnResult()</code>

In addition to updating the `turns` table at the end of a turn's stream, we must now
also update the keyword index if the turn completed. We want to do both of these
operations in one database transaction such that if one cannot be completed both will
be rolled back. Replace `writeTurnResult()` with: 
```rs
async fn writeTurnResult(
    app: &AppState,
    turnID: i64,
    completion: &str,
    summary: &str,
    reasoning: &str,
    completed: i64,
    fullPrompt: &str,
) -> Result<(), String> {
    for _ in 0..5 {
        match async {
            let mut tx = app.wdb.begin().await?;
            query(
                "UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?")
                .bind(completion).bind(summary).bind(reasoning).bind(completed).bind(turnID)
                .execute(&mut *tx)
                .await?;
        
            if completed == 1 {
                feedFtsIndex(&mut *tx, turnID, fullPrompt, summary).await?;
            }
        
            tx.commit().await            
        }
        .await
        {
            Ok(()) => return Ok(()),
            Err(err) if isBusy(&err) => continue,
            Err(err) => return Err(err.to_string()),
        }
    }
    Err("turn result write busy after retries".into())
}
```

Add the `feedFtsIndex()` helper function:
```rs
async fn feedFtsIndex<'e, E>(executor: E, turnID: i64, prompt: &str, summary: &str) -> Result<bool, sqlx::Error>
where E: sqlx::Executor<'e, Database = sqlx::Sqlite> {
    // only turn with prompt may be recalled
    if prompt.is_empty() { return Ok(false); }
    
    query("INSERT INTO turns_kw_idx(rowid, prompt_text, summary_text) VALUES (?, ?, ?)")
        .bind(turnID).bind(prompt).bind(summary).execute(executor).await?;
    
    Ok(true)
}
```

### <code>backfillFtsIndex()</code> (optional)

If you decided to keep your SQLite database content from `llmVec` in the `main.rs`
section above, you'd need to create a keyword index of the old content. Your `main()`
function will run the following `backfillFtsIndex()` function every time `harnessd`
launches before spawning `waloop()`.
```rs
pub async fn backfillFtsIndex(wdb: sqlx::SqlitePool, rdb: sqlx::SqlitePool) {
    // set the high-water mark, the latest turn already added into the keyword index,
    // which should be 0 if building the keyword index for the first time from old db content
    let mut highWaterMark: i64 = match query_scalar("SELECT COALESCE(MAX(rowid), 0) FROM turns_kw_idx")
        .fetch_one(&rdb)
        .await
    {
        Ok(hi) => hi,
        Err(err) => {
            info!("fts backfill query failed: {err}");
            process::exit(1);
        }
    };
    
    let mut fed = 0usize;
    // build the keyword index
    
    if fed > 0 { info!("turns_kw_idx backfilled {fed} turns"); }
}
```

In case the existing database has a very long history with a large number of turns, we don't
want to read it in all at once. Instead we ingest it in batches of 256 turns and feed each
individually to `feedFtsIndex()` above. Replace `// build the keyword index` with:
```rs
    loop {
        let rows = match query_as::<_, (i64, Vec<u8>, Option<String>)>(
            "SELECT turnID, prompt, summary FROM turns \
             WHERE completed = 1 AND turnID > ? ORDER BY turnID LIMIT 256",
        )
        .bind(highWaterMark)
        .fetch_all(&rdb)
        .await
        {
            Ok(rows) => rows,
            Err(err) => {
                info!("fts backfill query failed: {err}");
                return;
            }
        };
        if rows.is_empty() { break; }
        
        let mut tx = match wdb.begin().await {
            Ok(tx) => tx,
            Err(err) => {
                info!("fts backfill begin failed: {err}");
                return;
            }
        };
        let mut pageFed = 0usize;
        let lastTurnID = rows.last().map(|row| row.0).unwrap_or(highWaterMark);
        for (turnID, prompt, summary) in rows {
            let summary = summary.unwrap_or_default();
            match feedFtsIndex(&mut *tx, turnID, &promptPlaintext(from_utf8(&prompt).unwrap_or_default()), &summary).await {
                Err(err) => {
                    info!("fts backfill insert failed for turn {turnID}: {err}");
                    return; // tx drop rolls the page back
                }
                // skipped rows (empty prompt, not recallable) are not indexed
                Ok(false) => {}
                Ok(true) => pageFed += 1,
            }
        }
        if let Err(err) = tx.commit().await {
            info!("fts backfill commit failed: {err}");
            return;
        }
        fed += pageFed;
        highWaterMark = lastTurnID;
    }
```

We're done with `handlers.rs`. Save and exit the file.

## Build and test run

To build your server:
```bash
server$ cargo build --release
```

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python, which is an
interpreted language. This means you **must** run `cargo build` **each and every time** you made
changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover spec provides instructions on [Testing `/llmsearch` and hybrid
recall](llmRAG#testing-llmsearch-and-hybrid-recall).

## References
- [tokio::join](https://docs.rs/tokio/latest/tokio/macro.join.html)
- [sqlx transactions](https://docs.rs/sqlx/latest/sqlx/transaction/index.html)

<hr>
Prepared by Sugih Jamin | Last updated: November 22nd, 2026
