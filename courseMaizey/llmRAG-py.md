---
layout: spec
---
# <code>Python</code> with <code>Starlette</code>

### [Cover Page](llmRAG)

We assume that your `harnessd` code base has all the code from the [`llmVec`](llmVec-py)
tutorial. We make changes only to the `main.py`, `handlers.py`, and `pensieve.py` files.

## Add dependency

Change to your `harnessd` folder and add the `numpy` dependency:
```bash
server$ cd ~/agentic/harnessd
server$ uv add numpy
```

## <code>pensieve.py</code>

Edit the file `pensieve.py`:
```bash
server$ vi pensieve.py
```

To `pensieve.py` we add the keyword-search infrastructure to give hybrid-search
capability to our long-term memory: construction of the keyword leg, RRF with
conviction gate merging, and MMR selection. Due to the use of `numpy`, we need to
make a few updates to the vector leg code before introducing the keyword leg
infrastructure, 

Remove the `import struct` line and add:
```py
import numpy as np
```

Then add the following constants below the definition of `MAX_RECALL_ITEM_CHARS`:
```py
MAX_MATCH_TERMS = 32               # initial prompt words, incl. stop words, to match against
RRF_K = 60                         # rrf formula's damping constant
UNRANKED = float("inf")            # if a turn appears in one leg but not the other
MAX_CONVICTION_RANK = 8            # conviction gate: single-leg always pass
MAX_CONVICTION_ITEMS = 24          # max number of turns the gate may pass
MAX_KEYWORD_LEG_CANDIDATES = 512   # max turns in keyword leg
MMR_LAMBDA = 0.5                   # relevance/diversity weight in MMR selection
```

Make the following modifications to your `_embedText()` to use `numpy`'s `np.ndarray` instead
of `list[float]`. First change the function signature to return `np.ndarray`:
```py
async def _embedText(state, text: str) -> np.ndarray:
```

Then replace handling of local embedding with:
```py
        # handle local embed
        def embedLocal() -> np.ndarray:
            with localEmbedLock:
                return next(state.embedModel.embed([text]))
        vec = np.asarray(
            await asyncio.wait_for(asyncio.to_thread(embedLocal), 15.0), dtype="<f4")
        got = len(vec)
```

Cloud embedding handling stays the same, but replace the code to unit-normalize the vector
after confirming that the dimension of the vector agrees with that of the embedding model,
before `return vec`:
```py
    # unit-normalize vector
    vec = np.asarray(vec, dtype="<f4")
    norm = math.sqrt(float(vec @ vec))
    if not math.isfinite(norm) or norm <= 0.0:
        raise ValueError(f"degenerate embedding norm {norm}")
    vec /= norm
```

Similarly, replace `_blobFromUnit()` with:
```py
def _blobFromUnit(embedding: np.ndarray) -> bytes:
    return np.asarray(embedding, dtype="<f4").tobytes()
```

### <code>_recallTurns()</code>: orchestration

The job of `_recallTurns()` comprises the *retrieval* and *hydration* of turns older
than `scanFloor` to be included in the recall block. In `llmVec` *retrieval* is by
semantic search: how close is an old turn to the prompt in terms of meaning (cosine
distance)? From `_vectorLeg()` retrieval we budgeted a list of at most
`MAX_VECTOR_LEG_CANDIDATES` number of `turnID`s, sorted by the turns' closeness in
meaning to the prompt. To populate the recall block, we *hydrate* each `turnID`:
retrieve its `prompt` from the `turns` table, convert it to plaintext and add the
plaintext to the recall block. The recall block is allowed at most `MAX_RECALL_ITEMS`
or `MAX_RECALL_CHARS`, whichever comes first.

In `llmRAG`, the job of `_recallTurns()` remains the same. However, both the
*retrieval* and the *hydration* process has changed. While we keep the semantic
search of `_vectorLeg()` to retrieve turns older than `scanFloor`, we introduce a
second, keyword search to retrieve such turns, in the function `_keywordLeg()`.
Semantic search may rank a turn matching the prompt exactly in words very low if the
meaning of the words are subsumed by the meaning of the surrounding text. "A walk
along the beach, in the orange glow of sunset" ranks high for a semantic search on "a
romantic stroll" but ranks lower for a semantic search on "beach walk orange".
Keyword search counterbalances semantic search's emphasis on meaning to give weight
to literal word matches. Given the expanded process involved, we rewrite
`_recallTurns()` completely. Replace the `_recallTurns()` in your code with the
following, which has the same signature as the previous version and also starts by
embedding the current prompt to be used as a search term. We take this opportunity to
introduce the `RecallCandidate` type that `_recallTurns()` and the MMR selection
function will use later: 
```py
# one hydrated recall candidate for use by MMR
class RecallCandidate(Struct):
    turnID:    int
    prompt: str
    embedding: bytes | None

async def _recallTurns(state, rwdb: aiosqlite.Connection, appID: str, prompt: str, scanFloor: int) -> list[Recall]:
    if state.runners.embed is None or state.vectorOptions is None:
        embedding = None
    else:
        try:
            embedding = await _embedText(state, prompt)
        except Exception as e:
            print(f"vector leg failed: {e} (keyword-only recall)", file=sys.stderr)
            embedding = None

    # run the two legs

    # fuse and gate

    # retrieve prompt and embedding

    # prepare recall candidates

    return _mmrSelect(candidates, embedding)  # remove redundancy, widen diversity

```

**The vector leg**. Previously in `llmVec`, the vector leg was inlined to
`recallTurns()` and a failed semantic search means failed recall. Now if only one of
the vector or keyword leg succeeds, hybrid search simply returns results from the
successful leg. It returns an error only if both legs fail---and `recallBlock()` then
serves the `MAX_FALLBACK_TURNS` window, i.e. bounded history. We thus factor out the
same vector leg from `llmVec`'s `recallTurns()` into its own function. Add it after
`_blobFromUnit()`:
```py
async def _vectorLeg(rwdb: aiosqlite.Connection, appID: str, embedding: np.ndarray | None, scanFloor: int) -> list[int]:
    if embedding is None:
        return []
        
    async with rwdb.execute(
        "SELECT v.rowid"
        " FROM vector_quantize_scan('turns','embedding', ?) AS v"
        " JOIN turns t ON t.turnID = v.rowid"
        " WHERE t.appID = ? AND t.turnID < ?"
        " ORDER BY v.distance LIMIT ?",
        (_blobFromUnit(embedding), appID, scanFloor, MAX_VECTOR_LEG_CANDIDATES),
    ) as cur:
        return [row[0] for row in await cur.fetchall()]
```

**The keyword leg**. In [*The keyword index*](llmRAG#the-keyword-index) section of
the cover page, we saw how FTS5 builds the keyword index from *both* the `prompt` and
`summary` of a completed turn. When we perform a keyword search, the function
`_keywordLeg()` below scans the FTS5's keyword index. Whereas matching turns are
ranked by cosine distance in the vector leg, in the keyword leg, matching turns are
ranked by FTS5's built-in BM25 relevance measure, as described in [*The keyword
index*](llmRAG#the-keyword-index) section. Whereas retrieval by relevance is done by
the `vector_quantize_scan()` in the vector leg, the equivalent role is done by the
`MATCH` operator in the keyword leg. `MATCH` is a standard SQL operator keyword, but
it has been appropriated by SQLite to serve FTS5's keyword matching and ranking
algorithm, the way `vector_quantize_scan()` is `sqlite-vector`'s vector matching and
ranking algorithm.

As with `vector_quantize_scan()` in the vector leg, FTS5 also does not allow us to apply any
filtering during the keyword scan. In the vector leg, if we had selected the top-ranked
`MAX_VECTOR_LEG_CANDIDATES` globally we may not have netted any belonging to our `appID`.
Similarly here if we selected the top-ranked `MAX_KEYWORD_LEG_CANDIDATES` globally, we may
not net any belonging to our `appID`. In the vector leg, we work around this problem by
doing lazy accumulation, by collecting up to `MAX_VECTOR_LEG_CANDIDATES` of turns returned by
`vector_quantize_scan()`. Unfortunately we are not able to do lazy accumulation with FTS5.
Instead, we simply pre-select `MAX_KEYWORD_LEG_CANDIDATES` belonging to `appID`, and older
than `scanFloor`, and *then* rank *only these turns* using FTS5's BM25 algorithm. A turn
not pre-selected with a better BM25 score would thus be completely missed by the keyword leg.
As with the vector leg, the list returned contains only the `turnID`'s of the winning entries.

Add the `_keywordLeg()` function below right after the `vectorLeg()` in your code:
```py
async def _keywordLeg(rwdb: aiosqlite.Connection, appID: str, matchQuery: str, scanFloor: int) -> list[int]:
    if not matchQuery:
        return []
    async with rwdb.execute(
        "SELECT rowid FROM turns_kw_idx"
        " WHERE turns_kw_idx MATCH ? AND rowid IN ("
            "SELECT turnID FROM turns WHERE appID = ? AND turnID < ?"
            " ORDER BY turnID DESC LIMIT ?)"
        " ORDER BY rank",
        (matchQuery, appID, scanFloor, MAX_KEYWORD_LEG_CANDIDATES),
    ) as cur:
        return [row[0] for row in await cur.fetchall()]
```

The `MATCH` operator of FTS5 expects to be given the keywords to be matched in its
specialized query format: quoted phrases joined by `OR`. The current prompt that we
want to perform keyword search on is of course in plaintext, not yet formatted in that
specialized format. The function `_buildMatchQuery()` below takes our plaintext
prompt, transforms it, and returns it in the specialized query format. Add
`_buildMatchQuery()` after your `_keywordLeg()`:
```py
def _buildMatchQuery(prompt: str) -> str:
    return " OR ".join(
        '"' + token.replace('"', '""') + '"'
        for token in prompt.split()[:MAX_MATCH_TERMS]
    )
```

We now construct the vector and keyword legs. Replace `# run the two legs` comment in your `_recallTurns()` with:
```py
    matchQuery = _buildMatchQuery(prompt)
    vecIDs: list[int] = []
    kwIDs: list[int] = []
    legErrs: list[str] = []
    try:
        vecIDs = await _vectorLeg(rwdb, appID, embedding, scanFloor)
    except Exception as e:
        legErrs.append(f"vector: {e}")
        print(f"vector leg failed: {e}", file=sys.stderr)
        
    if matchQuery:
        try:
            kwIDs = await _keywordLeg(rwdb, appID, matchQuery, scanFloor)
        except Exception as e:
            legErrs.append(f"keyword: {e}")
            print(f"keyword leg failed: {e}", file=sys.stderr)
    if len(legErrs) == 2:
        raise RuntimeError("; ".join(legErrs))
    if not vecIDs and not kwIDs:
        return []
```

Given two turns, one from each of these two lists, how do we adjudicate which of them
is "closer" to the current prompt? This task is made especially difficult since the
distance metrics used by two legs are basically incomparable. Further, the range of the
distance metric in the vector leg is bounded to [0, 2]. The range of the metric used
in the keyword leg is unbounded, (-∞, 0). We use `_rrfFuse()` to create a fused leg from
these two incomparable legs.

**<code>_rrfFuse()</code>**: How do turns in the list returned by the vector leg rank
against those returned by the keyword leg? How to decide which ones are more relevant
to a given prompt given that the vector and keyword legs use different metrics
(cosine distance vs. BM25) to score the turns? Reciprocal-rank fusion first assigns a
new score to each turn based solely on its ranking within its leg, completely
ignoring the scoring metric used. Then it merges the two lists, sorting the turns by
their new scores, breaking ties by their `turnID`. If a turn appears in both legs, it
is inserted only once in the fused list, with its score being the sum of its scores
from both legs. Add below `_buildMatchQuery()`: 
```py
# RRF: sum 1/(k+rank) per leg
def _rrfFuse(vecLeg: list[int], kwLeg: list[int]) -> list[tuple[int, tuple[int, int]]]:
    fused: dict[int, list] = {}
    for legIdx, leg in enumerate((vecLeg, kwLeg)):
        for rank, turnID in enumerate(leg):
            entry = fused.setdefault(turnID, [0.0, [UNRANKED, UNRANKED]])
            entry[0] += 1.0 / (RRF_K + rank)
            entry[1][legIdx] = min(entry[1][legIdx], rank)
            
    return [(turnID, (ranks[0], ranks[1]))
            for turnID, (_, ranks) in sorted(fused.items(), key=lambda item: (-item[1][0], item[0]))]
```
In addition to the fused placement, each turn retains its original rank in the leg(s) it is
listed. If an entry is not listed in a leg, it is assigned the `UNRANKED` sentinel for that
leg.

To retrieve a budgeted list of at most `MAX_CONVICTION_ITEMS` number of `turnID`s,
`_recallTurns()` further subjects each turn to a *conviction gate* selection process. To
pass the *conviction gate*, a turn must either appear in the top
`MAX_CONVICTION_RANK` (8) of its leg, or appear in both legs. Replace `# fuse and
gate` in `_recallTurns()` with: 
```py
    # conviction gate: top of either leg, or found on both legs
    fusedList = [turnID for turnID, ranks in _rrfFuse(vecIDs, kwIDs)
            if ranks[0] < MAX_CONVICTION_RANK or ranks[1] < MAX_CONVICTION_RANK
            or (ranks[0] != UNRANKED and ranks[1] != UNRANKED)][:MAX_CONVICTION_ITEMS]
    if not fusedList:
        return []
```

**Hydration**. Only turns that pass through the *conviction gate* are then *hydrated*.
Compared to `llmVec`, the hydration process itself now adds a second selection pass. To
support this second selection pass, we retrieve the turn's summary embedding while
retrieving the turn's prompt. Replace `# retrieve prompt and embedding` with:
```py
    async with rwdb.execute(
        "SELECT turnID, prompt, embedding FROM turns WHERE turnID IN (SELECT value FROM json_each(?))",
        (json.encode(fusedList).decode(),),
    ) as cur:
        # hydrated turn, plus embedding for use by MMR
        fusedTurns = {row[0]: (row[1], row[2]) for row in await cur.fetchall()}
```

Now we prepare each candidate turn for MMR selection. Replace `# prepare recall
candidates` with:
```py
    embed = state.runners.embed
    dim = embed.dim if embed else 0
    
    # prepare RecallCandidate
    candidates: list[RecallCandidate] = []
    for turnID in fusedList:
        if turnID not in fusedTurns:
            continue
        turnPrompt, turnEmbedding = fusedTurns[turnID]  # python has no for-loop local scoping

        # cap the per-turn display text
        plaintext = _promptPlaintext(turnPrompt)[:MAX_RECALL_ITEM_CHARS]
        if not plaintext:
            continue
            
        candidates.append(RecallCandidate(
            turnID, plaintext,
            turnEmbedding if turnEmbedding is not None and len(turnEmbedding) == dim * 4 else None,
        ))
```

The function now hands the candidates and the current prompt embedding to `_mmrSelect()`
below. The current prompt embedding may be `None`, in which case MMR only widens the
diversity of the selected pool.

**<code>_mmrSelect()</code>**: relevance minus redundancy:
```py
def _mmrSelect(candidates: list[RecallCandidate], prompt: np.ndarray | None) -> list[Recall]:
    recall: list[Recall] = []
    selected: list[int] = []
    skipped: set[int] = set()
    remaining = MAX_RECALL_CHARS
    
    if not candidates:
        return []

    dim = prompt.shape[0] if prompt is not None else \
        len(next((candidate.embedding for candidate in candidates if candidate.embedding is not None), b"")) // 4
        
    viableCandidates = np.zeros((len(candidates), dim), dtype="<f4")
    
    for idx, candidate in enumerate(candidates):
        if candidate.embedding is not None:
            viableCandidates[idx] = np.frombuffer(candidate.embedding, dtype="<f4")

    # relevance against the current prompt is loop-invariant; compute once per candidate
    relevance = viableCandidates @ prompt if prompt is not None else np.zeros(len(candidates))
    dotProducts = viableCandidates @ viableCandidates.T
    
    # can do selection only if current prompt can be embedded and 
    # some candidates have summary embeddings
    canSelect = prompt is not None and any(candidate.embedding is not None for candidate in candidates)
    
    remaining = MAX_RECALL_CHARS
    while True:  # worst-case time complexity: O(N^3)
        # pick the next best candidate
        # do the MMR selection
    return recall

```

Here is the crux of the MMR algorithm: at each step pick the candidate maximizing
`λ·relevance − (1−λ)·redundancy`, where redundancy is the candidate's similarity to
the *already-selected* bullets. All vectors are unit-length (stored normalized in
`llmVec`), so "similarity" is just a dot product (a negative dot product is clamped
to 0, per standard MMR). A candidate too big for the remaining budget is skipped and
never to be considered again for the current prompt. Replace `# pick the next best candidate`
with: 
```py
        scores = MMR_LAMBDA * relevance \
            - (1 - MMR_LAMBDA) * (np.maximum(dotProducts[:, selected].max(axis=1), 0.0) if selected else 0.0)
        scores[selected] = -np.inf
        scores[list(skipped)] = -np.inf
        nextBestTurn = int(scores.argmax())
        if scores[nextBestTurn] == -np.inf:
            break
```

Now we pick up to `MAX_RECALL_ITEMS` MMR selected turns to return. If `canSelect` is
false, we simply return that many turns from the `candidates` list, in RRF fusion order.
Replace `# do the MMR selection` with:
```py
        if canSelect and scores[nextBestTurn] <= 0.0 and recall:
            break

        # update budget
        cost = len(candidates[nextBestTurn].prompt)
        if cost > remaining:
            skipped.add(nextBestTurn)
            continue
        remaining -= cost

        # hydrate selected
        recall.append(Recall(candidates[nextBestTurn].turnID, candidates[nextBestTurn].prompt))

        # keep the selected
        selected.append(nextBestTurn)

        # stop when we have MAX_RECALL_ITEMS
        if len(recall) >= MAX_RECALL_ITEMS:
            break
```

We're done with `pensieve.py`. Save and exit the file.

## <code>main.py</code>: migrating the SQLite database

If you don't need to keep the content of your SQLite database, you can delete all of its contents
before running the `harnessd` of this tutorial:
```bash
server$ sudo systemctl stop harnessd
server$ sqlite3 harnessd.db
sqlite> delete from turns; vacuum;
```
and skip this section.

However, if your SQLite database already stores a large number of turns, giving you a
long context to work with, it may be useful to keep your existing SQLite database
content. In that case, you need to create a keyword index of the existing turns.

Edit `main.py`:
```bash
server$ vi main.py
```

In the `lifespan()` function, below the line, `app.state.rwdb = rwdb`, add:
```py
    try:
        # keyword search backfill awaited, not spawned — else would race a live turn's FTS feed
        await handlers.backfillFtsIndex(rwdb)
    except Exception as e:
        print(f"turns_kw_idx backfill failed: {e}", file=sys.stderr)
        raise

```
Starlette runs `lifespan()` to completion before the first request is accepted, so
the awaited backfill scan cannot race a live turn's own stream-end feed.

We're done with `main.py`. Save and exit the file.

## <code>handlers.py</code>

Edit `handlers.py`:
```bash
server$ vi handlers.py
```

### <code>llmsearch()</code>

We previously converted the `messages` user sent into plain text, capped at
`MAX_RECALL_ITEM_CHARS`. Now we need to convert the full prompt to plain text, to be used in
constructing the keyword index. Replace:
```py
    prompt = _promptPlaintext(openAIRequest.messages)[:MAX_RECALL_ITEM_CHARS]
```
with:
```py
    fullPrompt = _promptPlaintext(openAIRequest.messages)
    prompt = fullPrompt[:MAX_RECALL_ITEM_CHARS]
```

Then give the `fullPrompt`, instead of just the `prompt`, to `BackgroundTask`:
```py
        background=BackgroundTask(_writeTurnResult, request.app.state, rwdb, turnID, acc, fullPrompt))
```

### <code>writeTurnResult()</code>

In addition to updating the `turns` table at the end of a turn's stream, we must now
also update the keyword index if the turn completed. We want to do both of these
operations in one database transaction such that if one cannot be completed both will
be rolled back. To ensure that our multi-statement transaction can be completed atomically,
we define a lock for the whole transaction. Add the following **before** the definition of
`_writeTurnResult()`:
```py
_rwdbMutex = asyncio.Lock()
```
Then replace the code inside the `try` block in the `for` loop in `_writeTurnResult()` with:
```py
            async with _rwdbMutex:
                await rwdb.execute("BEGIN IMMEDIATE")
                try:
                    await rwdb.execute(
                        "UPDATE turns SET completion = NULLIF(?, ''), summary = NULLIF(?, ''), reasoning = NULLIF(?, ''), completed = ? WHERE turnID = ?",
                        (completion, summary, reasoning, completed, turnID),
                    )
                    if completed == 1:
                        await _feedFtsIndex(rwdb, turnID, prompt, summary)
                    # a failed COMMIT leaves the tx open — the ROLLBACK below must cover it too
                    await rwdb.execute("COMMIT")
                except Exception:
                    await rwdb.execute("ROLLBACK")
                    raise
            break
```

Add the `_feedFtsIndex()` helper function:
```py
async def _feedFtsIndex(rwdb: aiosqlite.Connection, turnID: int, prompt: str, summary: str) -> bool:
    if not prompt:
        # only turn with prompt may be recalled
        return False
        
    await rwdb.execute(
        "INSERT INTO turns_kw_idx(rowid, prompt_text, summary_text) VALUES (?, ?, ?)",
        (turnID, prompt, summary))
    return True
```

### <code>backfillFtsIndex()</code> (optional)

If you decided to keep your SQLite database content from `llmVec` in the `main.py`
section above, you'd need to create a keyword index of the old content. Your `lifespan()`
function will run the following `backfillFtsIndex()` function every time `harnessd`
launches before the first request is accepted.
```py
async def backfillFtsIndex(rwdb: aiosqlite.Connection) -> None:
    # set the high-water mark, the latest turn already added into the keyword index,
    # which should be 0 if building the keyword index for the first time from old db content
    highWaterMark = (await (await rwdb.execute(
        "SELECT COALESCE(MAX(rowid), 0) FROM turns_kw_idx")).fetchone())[0]

    fed = 0
    # build the keyword index

    if fed:
        print(f"turns_kw_idx backfilled {fed} turns")

```
In case the existing database has a very long history with a large number of turns, we don't
want to read it in all at once. Instead we ingest it in batches of 256 turns and feed each
individually to `_feedFtsIndex()` above. Replace `# build the keyword index` with:
```py
    while True:
        async with rwdb.execute(
            "SELECT turnID, prompt, summary FROM turns"
            " WHERE completed = 1 AND turnID > ? ORDER BY turnID LIMIT 256",
            (highWaterMark,),
        ) as cur:
            rows = await cur.fetchall()
        if not rows:
            break

        try:
            await rwdb.execute("BEGIN IMMEDIATE")
            try:
                pageFed = 0
                for turnID, prompt, summary in rows:
                    if await _feedFtsIndex(rwdb, turnID, _promptPlaintext(prompt), summary or ""):
                        pageFed += 1
                await rwdb.execute("COMMIT")
            except Exception:
                await rwdb.execute("ROLLBACK")
                raise
        except Exception as e:
            print(f"fts backfill insert failed after turn {highWaterMark}: {e}", file=sys.stderr)
            return
        fed += pageFed
        highWaterMark = rows[-1][0]
```

We're done with `handlers.py`. Save and exit the file.

## Test run

To test run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc`
as part of the `llmPrompt` tutorial:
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

The cover spec provides instructions on [Testing `/llmsearch` and hybrid
recall](llmRAG#testing-llmsearch-and-hybrid-recall).

<hr>
Prepared by Sugih Jamin | Last updated: November 22nd, 2026
