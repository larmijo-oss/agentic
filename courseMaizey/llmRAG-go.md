---
layout: spec
---
# <code>Go</code> with <code>Echo</code>

### [Cover Page](llmRAG)

We assume that your `harnessd` code base has all the code from the [`llmVec`](llmVec-go)
tutorial. We make changes only to the `main.go`, `handlers.go`, and `pensieve.go` files.

## <code>main.go</code>: provisioning, not creating, the index

Change to your `harnessd` folder and edit the file `main.go`:
```bash
server$ cd ~/agentic/harnessd
server$ vi main.go
```

### <code>SQLStatements</code> and <code>initDB()</code>

We first prepare SQL statements for Go's `database/sql` driver. Add `insertFtsPrompt` and `selectKeywordLeg` fields to your `SQLStatements` struct:
```go
    insertFtsPrompt *sql.Stmt
    selectKeywordLeg *sql.Stmt
```

Then, in `initDB()`, prepare the SQL statements for the two new fields and update the `hydrateRecall` statement to also fetch the turn's `embedding` column:
```go
	insertFtsPrompt, err := wdb.Prepare(
		`INSERT INTO turns_kw_idx(rowid, prompt_text, summary_text) VALUES (?, ?, ?)`)
	if err != nil { log.Fatalf("prepare insertFtsPrompt failed: %v", err) }

	selectKeywordLeg, err := rdb.Prepare(
		`SELECT rowid FROM turns_kw_idx
			 WHERE turns_kw_idx MATCH ? AND rowid IN (
			     SELECT turnID FROM turns WHERE appID = ? AND turnID < ?
			     ORDER BY turnID DESC LIMIT ?)
			 ORDER BY rank`)
	if err != nil { log.Fatalf("prepare selectKeywordLeg failed: %v", err) }

	hydrateRecall, err := rdb.Prepare(
		`SELECT turnID, prompt, embedding FROM turns WHERE turnID IN (SELECT value FROM json_each(?))`)
```
and add the preparations for the new fields in the instantiation of the `SQLStatements` to be returned:
```go
		insertFtsPrompt: insertFtsPrompt,
		selectKeywordLeg: selectKeywordLeg,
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

### <code>AppState</code>

In addition to updating the `turns` table at the end of a turn's stream, we must now
also update the keyword index if the turn completed. We want to do both of these
operations in one database transaction (`BeginTx`) such that if one cannot be
completed both will be rolled back. A transaction cannot be prepared, so we need to
make `wdb` available to the `llmsearch()` API handler in the `AppState`. Add to your
`AppState` struct: 
```go
    wdb        *sql.DB
```
and populate it with `wdb` returned by `initDB()` when instantiating `AppState` in `main()`:
```go
		wdb: wdb,
```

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
case, the two subsections below create a keyword index of the existing turns.

**Before** the line `go waloop(...)`, add:
```go
	// keyword-index backfill: run synchronously, not spawned — else would race a live turn's FTS feed
	backfillFtsIndex(wdb, rdb, sqlStatements.insertFtsPrompt)
```

We're done with `main.go`. Save and exit the file.

## <code>pensieve.go</code>

To `pensieve.go` we add the keyword-search infrastructure to give hybrid-search
capability to our long-term memory: construction of the keyword leg, RRF with
conviction gate merging, and MMR selection.

Edit the file `pensieve.go`:
```bash
server$ vi pensieve.go
```

Add `sort` and `sync` to the import block.


Add the following constants below the definition of `MAX_RECALL_ITEM_CHARS`:
```go
	MAX_MATCH_TERMS            = 32  // initial prompt words, incl. stop words, to match against
	RRF_K                      = 60  // rrf formula's damping constant
	MAX_CONVICTION_RANK        = 8   // conviction gate: single-leg always include
	MAX_CONVICTION_ITEMS       = 24  // max number of turns the gate may include
	MAX_KEYWORD_LEG_CANDIDATES = 512 // max turns in keyword leg
	MMR_LAMBDA                 = 0.5 // relevance/diversity weight in MMR selection
```

### <code>recallTurns()</code>: orchestration

The job of `recallTurns()` comprises the *retrieval* and *hydration* of turns older
than `scanFloor` to be included in the recall block. In `llmVec` *retrieval* is by
semantic search: how close is an old turn to the prompt in terms of meaning (cosine
distance)? From `vectorLeg()` retrieval we budgeted a list of at most
`MAX_VECTOR_LEG_CANDIDATES` number of `turnID`s, sorted by the turns' closeness in
meaning to the prompt. To populate the recall block, we *hydrate* each `turnID`:
retrieve its `prompt` from the `turns` table, convert it to plaintext and add the
plaintext to the recall block. The recall block is allowed at most `MAX_RECALL_ITEMS`
or `MAX_RECALL_CHARS`, whichever comes first.

In `llmRAG`, the job of `recallTurns()` remains the same. However, both the
*retrieval* and the *hydration* processes have changed. While we keep the semantic
search of `vectorLeg()` to retrieve turns older than `scanFloor`, we introduce a
second, keyword search to retrieve such turns, in the function `keywordLeg()`.
Semantic search may rank a turn matching the prompt exactly in words very low if the
meaning of the words are subsumed by the meaning of the surrounding text. "A walk
along the beach, in the orange glow of sunset" ranks high for a semantic search on "a
romantic stroll" but ranks lower for a semantic search on "beach walk orange".
Keyword search counterbalances semantic search's emphasis on meaning to give weight
to literal word matches. Given the expanded process involved, we rewrite
`recallTurns()` completely. Replace the `recallTurns()` in your code with the
following, which has the same signature as the previous version and also starts by
generating an embedding of the current prompt to be used as a search term. We take this
opportunity to introduce the `recallCandidate` type and a dot-product helper function
which `recallTurns()` and the MMR selection function will use later: 
```go
// one hydrated recall candidate for use by MMR
type recallCandidate struct {
	turnID    int64
	prompt string
	cost      int       // display chars, computed once at hydrate
	embedding []float32 // the turn's summary embedding
}

func dotProduct(a []float32, b []float32) float32 {
	var sum float32
	for i := 0; i < min(len(a), len(b)); i++ { sum += a[i] * b[i] }
	return sum
}

func recallTurns(ctx context.Context, app *AppState, appID string, prompt string, scanFloor int64) ([]Recall, error) {
	var embedding []float32
	if app.runners.Embed != nil {
		var err error
		embedding, err = embedText(ctx, app, prompt)
		if err != nil {
			embedding = nil
			log.Printf("vector leg failed: %v (keyword-only recall)", err)
		}
	}

	// run the two legs

    // fuse and gate
	fusedList := rrfFuse(vecIDs, kwIDs)
	if len(fusedList) == 0 { return []Recall{}, nil }
	
	// retrieve prompt and embedding

	// prepare recall candidates

	return mmrSelect(candidates, embedding), nil // remove redundancy, widen diversity
}
```

**The keyword leg**. In [*The keyword index*](llmRAG#the-keyword-index) section of
the cover page, we saw how FTS5 builds the keyword index from *both* the `prompt` and
`summary` of a completed turn. When we perform a keyword search, the function
`keywordLeg()` above scans the FTS5's keyword index. Whereas matching turns are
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
```go
func keywordLeg(ctx context.Context, app *AppState, appID string, matchQuery string, scanFloor int64) ([]int64, error) {
	rows, err := app.sql.selectKeywordLeg.QueryContext(ctx, matchQuery, appID, scanFloor, MAX_KEYWORD_LEG_CANDIDATES)
	if err != nil { return nil, err }
	defer rows.Close()

	return rowIDs(rows, MAX_KEYWORD_LEG_CANDIDATES)
}
```

The `MATCH` operator of FTS5 expects to be given the keywords to be matched in its
specialized query format: quoted phrases joined by `OR`. The current prompt that we
want to perform keyword search on is of course in plaintext, not yet formatted in that
specialized format. The function `buildMatchQuery()` below takes our plaintext
prompt, transforms it, and returns it in the specialized query format. Add
`buildMatchQuery()` after your `keywordLeg()`:
```go
func buildMatchQuery(prompt string) string {
	tokens := strings.Fields(prompt)
	if len(tokens) > MAX_MATCH_TERMS { tokens = tokens[:MAX_MATCH_TERMS] }
	parts := make([]string, 0, len(tokens))
	for _, token := range tokens {
		parts = append(parts, `"`+strings.ReplaceAll(token, `"`, `""`)+`"`)
	}
	return strings.Join(parts, " OR ")
}
```

We now construct the vector and keyword legs concurrently. Replace `// run the two
legs` comment in your `recallTurns()` with: 
```go
	matchQuery := buildMatchQuery(prompt)
	var (
		vecIDs, kwIDs []int64
		vecErr, kwErr error
	)
	var legs sync.WaitGroup
	legs.Add(2)
	go func() {
		defer legs.Done()
		if len(embedding) > 0 { vecIDs, vecErr = vectorLeg(ctx, app, appID, embedding, scanFloor) }
	}()
	go func() {
		defer legs.Done()
		if matchQuery != "" { kwIDs, kwErr = keywordLeg(ctx, app, appID, matchQuery, scanFloor) }
	}()
	legs.Wait()

	if vecErr != nil && kwErr != nil {
		return nil, fmt.Errorf("vector: %v; keyword: %v", vecErr, kwErr)
	}
	if vecErr != nil {
		log.Printf("vector leg failed: %v", vecErr)
	} else if kwErr != nil {
		log.Printf("keyword leg failed: %v", kwErr)
	}
	if len(vecIDs) == 0 && len(kwIDs) == 0 { return []Recall{}, nil }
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
```go
// RRF: sum 1/(k+rank) per leg; the conviction gate at the end returns the hydration pool
func rrfFuse(vecLeg []int64, kwLeg []int64) []int64 {
	const unranked = math.MaxInt
	
	type entry struct {
		score float64
		ranks [2]int
	}
	fused := make(map[int64]*entry, len(vecLeg)+len(kwLeg))
	for legIdx, leg := range [][]int64{vecLeg, kwLeg} {
		for rank, turnID := range leg {
			e := fused[turnID]
			if e == nil {
				e = &entry{ranks: [2]int{unranked, unranked}}
				fused[turnID] = e
			}
			e.score += 1.0 / (RRF_K + float64(rank))
			if rank < e.ranks[legIdx] { e.ranks[legIdx] = rank }
		}
	}

	type scored struct {
		turnID int64
		entry  *entry
	}
	ranked := make([]scored, 0, len(fused))
	for turnID, e := range fused { ranked = append(ranked, scored{turnID, e}) }
	sort.Slice(ranked, func(i, j int) bool {
		if ranked[i].entry.score != ranked[j].entry.score { return ranked[i].entry.score > ranked[j].entry.score }
		return ranked[i].turnID < ranked[j].turnID
	})

	// conviction gate

	return fusedList
}
```
In addition to the fused placement, each turn retains its original rank in the leg(s) it is
listed. If an entry is not listed in a leg, it is assigned the `unranked` sentinel for that
leg.

To retrieve a budgeted list of at most `MAX_CONVICTION_ITEMS` number of `turnID`s,
`rrfFuse()` further subjects each turn to a *conviction gate* selection process. To
pass the *conviction gate*, a turn must either appear in the top
`MAX_CONVICTION_RANK` (8) of its leg, or appear in both legs. Replace `// conviction gate` with: 
```go
	// conviction gate: top of either leg, or found on both legs
	fusedList := make([]int64, 0, MAX_CONVICTION_ITEMS)
	for _, item := range ranked {
		if item.entry.ranks[0] < MAX_CONVICTION_RANK || item.entry.ranks[1] < MAX_CONVICTION_RANK ||
			(item.entry.ranks[0] != unranked && item.entry.ranks[1] != unranked) {
			fusedList = append(fusedList, item.turnID)
			if len(fusedList) == MAX_CONVICTION_ITEMS { break }
		}
	}
```

**Hydration**. Only turns that pass through the *conviction gate* are then *hydrated*.
Compared to `llmVec`, the hydration process itself now adds a second selection pass. To
support this second selection pass, we retrieve the turn's summary embedding while
retrieving the turn's prompt. Replace `// retrieve prompt and embedding` in `recallTurns()` with:
```go
	fusedJson, err := json.Marshal(fusedList)
	if err != nil { return nil, err }
	cur, err := app.sql.hydrateRecall.QueryContext(ctx, fusedJson)
	if err != nil { return nil, err }
	defer cur.Close()
```

Now we prepare each candidate turn for MMR selection. Replace `// prepare recall
candidates` with:
```go
	dim := 0
	if embed := app.runners.Embed; embed != nil { dim = embed.Dim }

    // hydrated turn, plus embedding for use by MMR
    type hydrateRow struct {
    	turnID    int64
    	prompt    []byte
    	embedding []byte
    }
	fusedTurns := make(map[int64]hydrateRow, MAX_CONVICTION_ITEMS)
	for cur.Next() {
		var row hydrateRow
		if err := cur.Scan(&row.turnID, &row.prompt, &row.embedding); err != nil { return nil, err }
		fusedTurns[row.turnID] = row
	}	
	if err := cur.Err(); err != nil { return nil, err }

    // prepare RecallCandidate
	candidates := make([]recallCandidate, 0, len(fusedList))
	for _, turnID := range fusedList {
		row, ok := fusedTurns[turnID]
		if !ok { continue }

        // cap the per-turn display text
		prompt, cost := truncateRunes(promptPlaintext(row.prompt), MAX_RECALL_ITEM_CHARS)
		if cost == 0 { continue }

        // convert SQLite BLOB to []float32 for MMR
		var embeddingVec []float32
		if len(row.embedding) == dim*4 {
			embeddingVec = make([]float32, dim)
			for i := range embeddingVec { embeddingVec[i] = math.Float32frombits(binary.LittleEndian.Uint32(row.embedding[i*4:])) }
		}
		candidates = append(candidates, recallCandidate{turnID: turnID, prompt: prompt, cost: cost, embedding: embeddingVec})
	}
```

The function now hands the candidates and the current prompt embedding to
`mmrSelect()` below. The current prompt embedding may be empty, in which case MMR
only widens the diversity of the selected pool.

**<code>mmrSelect()</code>**: relevance minus redundancy:
```go
func mmrSelect(candidates []recallCandidate, prompt []float32) []Recall {
	recall := make([]Recall, 0, len(candidates))
	selected := make([][]float32, 0, len(candidates))
	remaining := MAX_RECALL_CHARS
	taken := make([]bool, len(candidates))
	
	// relevance against the current prompt is loop-invariant; compute once per candidate
	relevance := make([]float32, len(candidates))
	for i := range candidates { relevance[i] = dotProduct(candidates[i].embedding, prompt) }

    // can do selection only if current prompt can be embedded and 
    // some candidates have summary embeddings
	hasEmbedding := false
	for _, candidate := range candidates {
		if candidate.embedding != nil { hasEmbedding = true; break }
	}	
	canSelect := prompt != nil && hasEmbedding

	for { // worst-case time complexity: O(N^3)
		// pick the next best candidate
		// do the MMR selection
	}
	return recall
}
```
Here is the crux of the MMR algorithm: at each step pick the candidate maximizing
`λ·relevance − (1−λ)·redundancy`, where redundancy is the candidate's similarity to
the *already-selected* bullets. All vectors are unit-length (stored normalized in
`llmVec`), so "similarity" is just a dot product (a negative dot product is clamped
to 0, per standard MMR). A candidate too big for the remaining budget is skipped and 
never to be considered again for the current prompt. Replace `// pick the next best candidate` with:
```go
		nextBestTurn := -1
		nextBestScore := float32(math.Inf(-1))
		
		for idx, candidate := range candidates {
			if taken[idx] { continue }
			
			// check budget fit
			cost := candidate.cost
			if cost > remaining { taken[idx] = true; continue } // skip-if-unfit
			
			// determine redundancy
			diversity := float32(0)
			for _, sel := range selected { diversity = max(diversity, dotProduct(candidate.embedding, sel)) }

			// compute MMR score
			score := MMR_LAMBDA*relevance[idx] - (1-MMR_LAMBDA)*diversity

			// make MMR selection			
			if nextBestTurn < 0 || score > nextBestScore { nextBestTurn = idx; nextBestScore = score }
		}
```

Now we pick up to `MAX_RECALL_ITEMS` MMR selected turns to return. If `canSelect` is
false, we simply return that many turns from the `candidates` list, in RRF ordering.
Replace `// do the MMR selection` with:
```go
		if nextBestTurn < 0 { break }
		if canSelect && nextBestScore <= 0.0 && len(recall) > 0 { break }
		taken[nextBestTurn] = true

		// update budget
		remaining -= candidates[nextBestTurn].cost

		// hydrate selected
		recall = append(recall, Recall{TurnID: candidates[nextBestTurn].turnID, Prompt: candidates[nextBestTurn].prompt})

		// keep the selected
		selected = append(selected, candidates[nextBestTurn].embedding)		

		// stop when we have MAX_RECALL_ITEMS
		if len(recall) >= MAX_RECALL_ITEMS { break }
```

We're done with `pensieve.go`. Save and exit the file.

## <code>handlers.go</code>

Edit `handlers.go`:
```bash
server$ vi handlers.go
```

### <code>llmsearch()</code>

We previously converted the `messages` user sent into plain text, capped at
`MAX_RECALL_ITEM_CHARS`. Now we need to convert the full prompt to plain text, to be used in
constructing the keyword index. Replace:
```go
	prompt, _ := truncateRunes(promptPlaintext(openAIRequest.Messages), MAX_RECALL_ITEM_CHARS)
```
with:
```go
	fullPrompt := promptPlaintext(openAIRequest.Messages)
	prompt, _ := truncateRunes(fullPrompt, MAX_RECALL_ITEM_CHARS)
```

Then give the `fullPrompt`, instead of just the `prompt`, to `writeTurnResult`:
```go
    if err := writeTurnResult(app, turnID, completion, summary, reasoning, completed, fullPrompt); err != nil {
```

### <code>writeTurnResult()</code>

In addition to updating the `turns` table at the end of a turn's stream, we must now
also update the keyword index if the turn completed. We want to do both of these
operations in one database transaction such that if one cannot be completed both will
be rolled back. The busy-retry wrapper is the carried `llmVec` mechanism---what one
attempt does changes. Replace `writeTurnResult()` with:
```go
func writeTurnResult(app *AppState, turnID int64, completion, summary, reasoning string, completed int, fullPrompt string) error {
   ctx := context.Background()
   writeAttempt := func() error {
      tx, err := app.wdb.BeginTx(ctx, nil)
      if err != nil { return err }
      if _, err := tx.StmtContext(ctx, app.sql.updateTurn).ExecContext(ctx, completion, summary, reasoning, completed, turnID); err != nil {
         tx.Rollback()
         return err
      }
      if completed == 1 {
         if _, err := feedFtsIndex(ctx, tx, app.sql.insertFtsPrompt, turnID, fullPrompt, summary); err != nil {
            tx.Rollback()
            return err
         }
      }
      if err := tx.Commit(); err != nil {
         tx.Rollback()
         return err
      }
      return nil
   }
   var err error
   for i := 0; i < 5; i++ {
      err = writeAttempt()
      if !isBusy(err) { return err }
   }
   return err
}
```

Add the `feedFtsIndex()` helper function:
```go
func feedFtsIndex(ctx context.Context, tx *sql.Tx, insert *sql.Stmt, turnID int64, prompt, summary string) (bool, error) {
    // only turn with prompt may be recalled
	if prompt == "" { return false, nil }
	
	if _, err := tx.StmtContext(ctx, insert).ExecContext(ctx, turnID, prompt, summary); err != nil { return false, err }
	
	return true, nil
}
```

#### <code>backfillFtsIndex()</code>

If you decided above to keep your SQLite database content from `llmVec` in the
`main.go` section above, you'd need to create a keyword index of the old content.
Your `main()` function will run the following `backfillFtsIndex()` function every
time `harnessd` launches before spawning `waloop()`.
```go
func backfillFtsIndex(wdb *sql.DB, rdb *sql.DB, insertFtsPrompt *sql.Stmt) {
	// set the high-water mark, the latest turn already added into the keyword index,
	// which should be 0 if building the keyword index for the first time from old db content
	var highWaterMark int64
	if err := rdb.QueryRow(`SELECT COALESCE(MAX(rowid), 0) FROM turns_kw_idx`).Scan(&highWaterMark); err != nil {
		log.Printf("fts backfill query failed: %v", err)
		return
	}

	fed := 0
	// build the keyword index
	
	if fed > 0 { log.Printf("turns_kw_idx backfilled %d turns", fed) }
}
```

In case the existing database has a very long history with a large number of turns, we don't
want to read it in all at once. Instead we ingest it in batches of 256 turns and feed each
individually to `feedFtsIndex()` above. Replace `// build the keyword index` with:
```go
	type backfillRow struct {
		turnID   int64
		prompt   []byte
		summary  string
	}
	for {
		cur, err := rdb.Query(`SELECT turnID, prompt, summary FROM turns WHERE completed = 1 AND turnID > ? ORDER BY turnID LIMIT 256`, highWaterMark)
		if err != nil { log.Printf("fts backfill query failed: %v", err); return }
		
		var rows []backfillRow
		for cur.Next() {
			var turnID int64
			var prompt []byte
			var summary sql.NullString
			if err := cur.Scan(&turnID, &prompt, &summary); err != nil {
				cur.Close()
				log.Printf("fts backfill scan failed: %v", err)
				return
			}
			rows = append(rows, backfillRow{turnID, prompt, summary.String})
		}
		scanErr := cur.Err()
		cur.Close()
		if scanErr != nil { log.Printf("fts backfill scan failed: %v", scanErr); return }
		if len(rows) == 0 { break }
		
		tx, err := wdb.BeginTx(context.Background(), nil)
		if err != nil { log.Printf("fts backfill begin failed: %v", err); return }
		pageFed := 0
		for _, row := range rows {
			inserted, err := feedFtsIndex(context.Background(), tx, insertFtsPrompt, row.turnID, promptPlaintext(row.prompt), row.summary)
			if err != nil {
				tx.Rollback()
				log.Printf("fts backfill insert failed for turn %d: %v", row.turnID, err)
				return
			}
			if inserted { pageFed++ }
		}
		if err := tx.Commit(); err != nil { log.Printf("fts backfill commit failed: %v", err); return }
		fed += pageFed
		highWaterMark = rows[len(rows)-1].turnID
	}
```

We're done with `handlers.go`. Save and exit the file.

## Build and test run

To build your server:
```bash
server$ CGO_ENABLED=1 go build -tags "fts5 sqlite_omit_load_extension" -o harnessd .
```

Since we will always need to link sqlite and fts5 when building the go executable 
going forward, you may want to update your alias `gobuild` in your `~/.zshrc`:
```bash
server$ echo "alias gobuild='CGO_ENABLED=1 go build -tags fts5,sqlite_omit_load_extension'" >> ~/.zshrc
server$ source ~/.zshrc
```

:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an
interpreted language. This means you **must** run `gobuild` **each and every time** you made
changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover spec provides instructions on [Testing `/llmsearch` and hybrid
recall](llmRAG#testing-llmsearch-and-hybrid-recall).

<hr>
Prepared by Sugih Jamin | Last updated: November 22nd, 2026
