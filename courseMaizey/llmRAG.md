---
layout: spec
---

# Tutorial: llmRAG
### See [Course Schedule](https://reactive.eecs.umich.edu#schedule) (click the "DUE" button) for due date.

In the [`llmVec`](llmVec) tutorial, we added *long-term memory* to the context
accompanying a prompt. Long-term memory in the *llmVec* tutorial consists only of
*semantic memory*, old turns with meaning close to that of the current prompt. The
*meaning* of a turn is its `summary` embedded in the vector space of the model
chosen. By compressing a whole summary into a vector, the role of each *keyword* in
the summary, a person's or place name, an event, a label, an identifier, the very
words a conversation is most likely to be about, becomes diluted and dominated by the
surrounding prose.

In this tutorial we pluck those identifying, but submerged, keywords from the vector
space, so that we can use them to query a **keyword index**, to look up user prompts.
When a queried keyword finds a match in the keyword index, the turns
in which that keyword appeared can be retrieved from the index. If the keyword
appears in multiple turns, the turns will be ranked in order of relevance by BM25, a
keyword-relevance scoring algorithm. Thus while the *vector leg* from
*llmVec* finds relevant turns by meaning, ranked nearest first. The *keyword leg*
here finds relevant turns by exact match. As with the vector leg, only completed
turns are ever indexed for the keyword leg.

**Hybrid recall**: A small ranking layer **fuses** the two legs' rankings into one
list by reciprocal-rank fusion (RRF). The main issue solved by RRF is that due to the
different ways scores on the vector- and keyword-legs are computed, they cannot be
directly compared against each other. Instead, RRF compares the rankings on the two
lists. We will look at the formula RRF uses to compare rankings later. Using this
formula, a turn that appears in either list is put in its place in the fused list. If
a turn appears on both lists, the formula will put it only once on the fused list,
albeit higher up than if it had appeared only on one list.

In `llmVec`, recall reconstruction is a straightforward walk down the memory lane,
adding relevant turns to the recall block as long as space permits. In this tutorial,
a turn appearing in the fused list is **not guaranteed** to be included in the
`recall` block, even when space permits. Instead, turns judged **redundant** to those
already in the recall block will not be selected. The *judgement* here is by
cosine distance, even for turns introduced by the keyword leg. In the space that
opens up, the maximal marginal-relevance (MMR) algorithm will include other 
relevant turns, expanding the margin of relevancy.

## About the tutorials

This tutorial can be completed individually or in teams of up to two students. You
are free to partner differently for each assignment.

Treat messages you send to `harnessd` and the LLM runners as public utterances with
**no reasonable expectation of privacy** and know that these are recorded for grading
purposes and provided to LLM runners for contextual interactions.

# Objectives

## Front end and API

We again reuse the frontends from the `llmChat` tutorial, with the single modification
of using the `/llmsearch` API endpoint.

## Back end:
- Create a *keyword index* using SQLite's FTS5
- Feed the keyword index at the same time when creating summary embedding
- Retrieve semantic memory (*vector leg*) and perform keyword search (*keyword leg*) simultaneously when reconstructing memory
- Fuse results of the two searches using reciprocal-rank fusion (RRF)
- Construct final recall block from the fused list using maximal marginal-relevance (MMR)

# Remembrance of things past

**Semantic search** finds past turns matching the *meaning* of the current prompt. Given the prompt, "a flavor from childhood that suddenly releases a forgotten world", matched against Proust's *Swann's Way*, returns, "And suddenly the memory returns. The taste was that of the little crumb of madeleine which on Sunday mornings at Combray... my aunt Léonie used to give me, dipping it first in her own cup of tea or tisane." The words *madeleine*, *tea*, and *cake* never appear in the prompt, whereas *flavor*, *childhood*, *forgotten*, and *world* do not appear in the passage. That is the power of semantic search.

If you're looking for exact matches, however, semantic search could dilute the result with
matches close in meaning; for example, a search for "heart's intermissions" against Proust's *Cities of the Plain* returns,
"...this fear, this shame bring into play the counter-rhythm, the reflux...." as the
closest match, more so than the actual keyword match, "For with the troubles of memory are closely linked the heart's intermissions." 
      
**Keyword search** matches *literal words*. A search for "heart's intermissions" gives
you exactly the three occurrences of the phrase in Proust's book. A search for "intermittences of the heart", which is closer to Proust's original French, gives you
zero result, telling you that this particular translation doesn't use that phrase.
A semantic search, on the other hand, always returns the top-*k* results; a search
for "intermittences of the heart" returns, amongst the top-*k*, "...this apparition tore him with such anguish that his hand rose impulsively to his heart."

# llmRAG Back End

We build on the back-end `harnessd` server from the [`llmVec`](llmVec) tutorial.

## The keyword index

How does keyword search work? An expensive way is to brute-force match the keyword against
every row on every search. Or we could build an index like the index at the back of a book (called an *inverted index*). When a turn is stored, an *indexer* splits the
text of the turn into words and insert them into a B-tree. Just like a book index, 
each word points to the turn (the `turnID`) in which it appears. If a word to be inserted already
exists in the index, its `turnID` is added to the existing entry; so each word is unique
in the index. A search traverses the B-tree and returns all the `turnID`'s associated with
the word found.

We use SQLite's FTS5, the 5th version of its *full-text search* module, to build
the keyword index. When a `completed` turn is stored, we feed keywords from *both*
its `prompt` and `summary` to the index. The same keyword appearing in both results
in only one entry for `turnID`. We store keywords from the `summary` to
*deanaphorize* the prompt, but keep keywords from the `prompt` so that we can search
for user's literal utterances verbatim. In other words, indexing both columns means
that every turn is findable both by what the user literally said and by what the
conversation was actually about. When a keyword matches, either against the `prompt`
or the `summary`, we always only insert the *actual prompt* into the recall block,
*never the summary*.

Keyword indexing is not optional in `llmRAG`. If the SQLite schema is not set up
correctly for FTS5 indexing, `harnessd` will not be able to store any turns. As in
`llmVec`, only `completed` turns will be stored and keyword-indexed. Summary or
summary embedding failure, on the other hand, would still allow the turn to be
stored, with its `prompt` keyword-indexed.

To look up the keyword index, the current prompt is itself broken up into (up to
`MAX_MATCH_TERMS`, 32) keywords. A match with any of them causes a turn to be added
to the *keyword leg* of the two-legged *long-term memory*. Whereas entries in the
*vector leg* are scored by how close they are to the prompt in meaning, entries in
the *keyword leg* are scored using the *best-match* algorithm, its 25th variant
(BM25), built into FTS5. The score computed by BM25 for each keyword represents how
*rare* and *concentrated* it is in a corpus. In this case, the *corpus* being all the
turns. *Rare* measures how many turns a word appears in. The less
often, the rarer, the higher the score (*inverse document frequency*, IDF). A word
that shows up in nearly every turn ("the", "and") will score low. *Concentrated*
measures the dominance of a word in its own turn: three mentions in a ten-word turn
is more concentrated than three in a five-hundred-word turn (*term frequency*, TF). A word's BM25 score
therefore rises when it appears often in its turn, relative to the turn's length, but
seldom across the whole index. A turn's overall BM25 score is thus the sum of its
matching keywords' scores.

## Fusion, conviction, and selection

How do we determine whether an entry in the *keyword leg* is more or less relevant to
the current prompt than an entry in the *vector leg*? The relevancy of a turn in the
vector leg is measured by its closeness to the prompt in meaning. The relevancy of a
turn in the keyword leg is measured by how common or rare are its keywords and how
dominant are its keywords within the turn itself. These two relevancy scores cannot
be meaningfully compared. Reciprocal-rank fusion (RRF) ignores both scores completely
and assigns a new RRF score to each turn based on the `ranking` of the turn in its
own leg. If a turn is listed in both legs, it gets two new RRF scores, each based on
its ranking on the respective leg. The RRF score of the turn is then the sum of its
two RRF scores.

The construction of the fused list is *not* by a straightforward sorting of the RRF scores.
Instead, to be included in the fused list, a turn must pass through a *conviction gate*: a turn
is added to the fused list if it is either:
1. in the top `MAX_CONVICTION_RANK` (8) of *either leg*, or
2. listed in *both legs*, regardless of rank.

Given that the vector leg has a cap of `MAX_VECTOR_LEG_CANDIDATES` (48) turns while
the keyword leg has a cap of `MAX_KEYWORD_LEG_CANDIDATES` (512) turns, if the
top-8 lists from the two legs are disjoint, the *conviction gate* rules above allow at
most 8+8+40 turns in the fused list. Of these, only up to `MAX_CONVICTION_ITEMS` (24) turns
of the fused list will be forwarded for further selection for inclusion in the recall block.

From the `MAX_CONVICTION_ITEMS` of the fused list, we further select those that are
(1) most related to the prompt in terms of meaning (*relevant*) but (2) discounted by
how related each is to turns already selected (*redundant*), thereby increasing the
diversity of selected turns that are still relevant to the prompt, for inclusion in
the recall block. Relevancy for inclusion is judged by cosine distance, *both* in the
case when the candidate turn was chosen from the vector leg *and* when it was chosen
from the keyword leg. This is the maximal marginal-relevance (MMR) selection
algorithm.

Turns selected by the MMR for inclusion in the recall block are further capped at
`MAX_RECALL_ITEMS` turns, the same bound on recall block size in `llmVec`. As in the
`llmVec` case, a candidate that does not fit what remains of `MAX_RECALL_CHARS`
budget is skipped and never reconsidered. Selection stops when nothing fits. MMR is a
selector, not a retriever: it works only on turns that have passed the conviction
gate. It never reaches beyond the gate to expand its margin of relevancy. Candidates
it demotes can only be replaced by other candidates that have passed the conviction
gate. Setting `MAX_CONVICTION_ITEMS` larger than `MAX_RECALL_ITEMS` allows MMR to
choose the best `MAX_RECALL_ITEMS` bullets by marginal score out of the larger pool
that passed the conviction gate. Though be aware that MMR has worst-case time
complexity of O(*N*^3), where *N* is `MAX_CONVICTION_ITEMS`.

If MMR fails, for example, if the turns have no embeddings to compare against, the
recall block will still be populated with recalls from both the vector and keyword
legs. These will still be fused and ordered by RRF and passed through the conviction
gate, just not selected to reduce redundancy and increase diversity. If recall fails
to return any results at all and there is no recall block, we fall back to filling
`history` with up to `MAX_FALLBACK_TURNS` (200) number of most recent verbatim turns
belonging to the `appID`, as we did in `llmVec`.

## SQLite

`llmRAG` adds a *second* way to access long-term memory, via a keyword index in SQLite.
Launch an interactive SQLite session to set up the keyword index:
```bash
server$ cd ~/agentic/harnessd
server$ sqlite3 harnessd.db
```
and create a *contentless* virtual table that stores only the FTS5 keyword index:
```sql
sqlite> CREATE VIRTUAL TABLE turns_kw_idx USING fts5(prompt_text, summary_text, content='', contentless_delete=1);
```

A contentless FTS5 table, indicated with `content=''` in the `fts5()` call, is not
associated with any existing SQLite table. We have to manually keep the
`turns_kw_idx` table in sync with our `turns` table. When a turn completes, we
`INSERT` the turn's `prompt` and `summary` into `turns_kw_idx` at `rowid` set to the
turn's `turnID`. The advantage of using a contentless FTS5 table is that we don't
need to store any text twice; the `turns` table remains the single source of truth and
the index can stay small. The limitations of a contentless table are that one cannot
query its columns and it does not support the `UPDATE` operation.

Inserting `prompt` and `summary` into `turns_kw_idx` automatically
translates to FTS5 creating keywords of the `prompt` and `summary` and feeding them
into the keyword index. Since only completed turns with non-empty prompts are
inserted into `turns_kw_idx`, the index naturally has gaps, empty rows, reflecting
turns that do not complete or do not have a user prompt. 

The `contentless_delete=1` in the `fts5()` call allows deletion from the keyword index.
To delete all rows associated with an `appID` in your `llmclear()`, for example, you would
manually delete from the index when deleting from the `turns` table:
```sql
  DELETE FROM turns_kw_idx WHERE rowid IN (SELECT turnID FROM turns WHERE appID = ?);
  DELETE FROM turns WHERE appID = ?;
```

To delete all entries from the keyword index, we can use either of:
```sql
sqlite> DELETE FROM turns_kw_idx;
sqlite> INSERT INTO turns_kw_idx(turns_kw_idx) VALUES('delete-all');
```
with the former removing rows one at a time through the virtual table's `xUpdate` operation, whereas "inserting" to the reserved column, `turns_kw_idx`, signals to FTS5 to invoke
its special operation named by the value.

<!-- The alternative worth ruling out is an external content table,
`content='turns'`. It also stores no text, but it does not sync itself either---the
harness would still mirror every write by hand. FTS5 also matches columns by name:
the virtual table's column names double as the names it uses to read values from the
content table, so the declaration would have to become `fts5(prompt, summary,
content='turns')` to line up with `turns`'s own columns at all. And a `SELECT` then
returns the stored column verbatim---the raw wire-format `prompt` `BLOB`, never the
decoded plaintext that was fed to the index---so the retrievable text and the indexed
text diverge. Since recall never reads text out of the index, external content buys
nothing and adds schema constraints.
-->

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

## Preparing git repo

Since we only need to work on the back end, we'll
follow the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend)
instructions of the Git repo branching guide to set up your `llmRAG` (`<NEW_ASSIGNMENT_BRANCH>`)
tutorial off the `llmVec` (`<BASELINE_TAG>`) tutorial.

Once you have your git repo set up, please click the relevant link for the web framework 
of your choice, and return here afterwards to test your server:

<span style="display:block;text-align:center"> 
[Go](llmRAG-go) | [Python](llmRAG-py) | [Rust](llmRAG-rs) | [TypeScript](llmRAG-ts) 
</span>

and return here to resume the server setup once you have your web framework set up.

<details markdown="1">
  <summary>Switching back-end stack</summary>

To switch back-end stack, you do **not** need to set up a new AWS/GCP server, you can re-use the
same server. You can also **re-use** your public key certificate and private key, your
`runners.toml`, and your `harnessd.db` SQLite database---all of the back-end alternatives assume
the same file locations and the same schema. But you would need to set up the alternate
Go/Python/Rust/TypeScript back-end stack you want to switch to from scratch, following the
`llmPrompt`, `llmChat`, `llmVec`, and `llmRAG` back-end specs.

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

## Testing `/llmsearch` and hybrid recall

As usual, you can test your `llmsearch` API using either graphical tools such as
Apidog or Postman or CLI tools such as `curl`. In Apidog and Postman, point your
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

To test *hybrid* recall, carry a conversation long enough to push a topic out of the recent window
(more than `MAX_RECENT_TURNS` turns), then test both means to access the long-term memory:

- **By meaning**: "what's my favorite color?" should recall the turn where you said
  "My favorite color is chartreuse", by semantic search.
- **By exact keyword**: invent a word that will appear nowhere else, e.g., "my
  favorite wifi password is pangolin42, which is not related to armadillo", carry on
  for `MAX_RECENT_TURNS` (20) more turns, then ask "what's my wifi password?". A rare
  token like `pangolin42` can be drown by its surrounding words but keyword search
  cannot miss.
- **By resolved reference**: teach the harness an entity, then refer to it only by
  pronoun. Say "my sync worker polls the queue every minute", then, a turn or two
  later (while the setup turn is still in the recent window), "it deadlocks on stop".
  The second turn's raw prompt never says "sync worker". Without the summary column, 
  a turn whose prompt is only a pronoun was invisible to the keyword leg
  (only the vector leg, embedding the deanaphorized summary, could find it). The
  summary resolves the pronoun against the conversation and gives the inverted index
  the entity the user's pronoun concealed. Carry past the window (20 turns), then ask by the
  entity name: "what about the sync worker?".

Watch both work from the server side:
```console
server$ sudo journalctl -u harnessd -f
```
or inspect the index on the database:
```sql
sqlite> SELECT rowid FROM turns_kw_idx WHERE turns_kw_idx MATCH '"pangolin42"';
sqlite> SELECT turnID, substr(summary, 1, 60), length(embedding) FROM turns WHERE appID = 'edu.umich.reactive.YOUR_UNIQNAME' ORDER BY turnID;
```

<!--
### Testing degraded modes

`llmRAG` degrades by *removing a leg*, never by removing recall:

- **No `[embed]` runner** (comment it out of `runners.toml` and restart): the vector leg goes
  quiet but keyword recall still works---the `pangolin42` probe above should still find its turn.
  `llmVec` would have disabled recall outright.
- **Vector extension absent**: same story---the harness logs the extension failure at startup and
  carries on keyword-only.
- **Both legs fail**: recall falls back to the bounded `MAX_FALLBACK_TURNS` window---the same
  no-recall fallback as `llmVec`.
- **Missing index** (`sqlite> DROP TABLE turns_kw_idx;` then restart): the stream-end write
  pair fails loudly---a turn's completion and its index feed are one commit, so neither lands, and
  the failure shows in the `harnessd` log---while the backfill pass logs and stops. Recall itself
  survives: the keyword leg's failure is absorbed as a per-leg failure and recall continues
  vector-only. Recreate the index (see [provisioning](#sqlite)) to restore the
  second leg.
- **Truncated stream** (`finish_reason: length`): the turn is journaled but never indexed---the
  `pangolin42` test against a truncated turn should find nothing.

### Verifying hybrid recall from the frontend

There is nothing to write, but there *is* something to see. Run your `llmVec` front end against
the class back end (or your own `llmRAG` back end) and carry a conversation long enough to push an
early topic out of the recent window (more than `MAX_RECENT_TURNS = 20` turns). Then probe it twice:

- **By meaning**: refer back to the topic in different words ("when is that thing due?" after
  asking about the project deadline). The vector leg surfaces the turn.
- **By exact keyword**: invent a word that appears nowhere else---tell the harness "my wifi
  password is pangolin42", carry on for a while, then ask "what's my wifi password?". The keyword
  leg surfaces the turn, even though a rare token like that is easily drowned in a summary
  embedding.

Both probes should steer the answer to the right turn, with no visible difference in how the app
behaves: completions still stream in as `OpenAIResponse` frames, reasoning blocks still close on the
thinking→text transition, and truncated streams still raise the alert.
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

## Submitting your back end

Follow Step 4 of the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend) instructions above to commit and push your backend.

:warning:Go to the GitHub website to confirm that your back-end files have been uploaded to your GitHub repo. 

:warning:**IMPORTANT:** If you work in a team, put the names and uniqnames of all members in your
repo's `README.md` so that we'd know (click the pencil icon in the upper right corner of the
`README.md` box on your git repo to edit). Otherwise, we could mistakenly think that you were
cheating and accidentally report you to the Honor Council, which would be a hassle to undo.

Leave your `harnessd` running until you have received your tutorial grade.

Review your information on the [Tutorial and Project Links sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing). If you've changed your teaming arrangement from previous tutorials, please update your entry. If you're using a different GitHub repo from previous tutorials, invite `eecsreactive@umich.edu` to your new GitHub repo and update your entry.

# References

- [SQLite FTS5](https://www.sqlite.org/fts5.html) full-text search, see *external content* and
  *the bm25 ranking function*
- [Reciprocal rank fusion outperforms condorcet and individual rank learning methods
  (Cormack et al., SIGIR 2009)](https://plg.uwaterloo.ca/~gvcormac/cormacksigir09-rrf.pdf)
- [The use of MMR, diversity-based reranking for reordering documents and producing summaries
  (Carbonell & Goldstein, SIGIR 1998)](https://dl.acm.org/doi/10.1145/290941.291025)

<hr>
Prepared by Sugih Jamin | Last updated: November 23rd, 2026

**Acknowledgments**: *I have primarily used GLM 5.3 Flash and Gemini 3.1 Pro (and 3.6 Thinking) to help with both the source code and the preparation of the tutorials. I have also used Deepseek 4.1 (1017) Flash, MiniMax M3(.1) Flash, Mimo V2.6 Pro, GLM 5.3, Qwen 3.8 27B and Max, and Kimi K3(.1) Pro in a Goldfish ponytail and cursor review/audit role. I use the pi coding agent with rtk, context-mode, pi-edit-guard, and pi-subagents. All structural concepts, technical details, and final editorial decisions remain entirely my responsibility. The LLM usages above and this tutorial were made possible by the generous kWh support from Neuralwatt.*
