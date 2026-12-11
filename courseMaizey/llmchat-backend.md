---
layout: spec
---
# Tutorial: llmChat Back End

### [Cover Page](llmchat)

You will need the back-end server with HTTPS infrastructure from the [`llmPrompt`
tutorial](llmprompt-backend). If you haven't, please follow the link and set up the back-end server
first. You will also need to install your self-signed certificate on your front-end platform
following the instructions in the `llmPrompt` tutorial for
[Android](llmprompt-compose#installing-your-self-signed-certificate) or
[iOS](llmprompt-swiftUI#installing-your-self-signed-certificate). All subsequent tutorials and
projects in this course require access to a back-end server as set up in these two tutorials.
Instead of setting a separate server for each assignment, you may want to keep your server up and
running for the duration of the term.

# Install updates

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
Your ssh session will be ended at the server. Wait a few minutes for the system to reboot before you
ssh to your server again.
</div>

# SQLite

We will use the SQLite relational database management system (RDBMS) to store prompts posted by the 
front end and the responses/completions returned by LLM. These will form the history/context for 
subsequent prompts.

<details markdown="1">
  <summary>Why SQLite?</summary>

We chose SQLite to minimize operational complexity of providing episodic memory, semantic memory (with vector search), hybrid search (for RAG), and forensic archival (which we won't implement in this course--usually using Litestream) to our agentic harness. Even though SQLite is a disk-first RDBMS, we configure it to use write-ahead logging (WAL) which, together with OS page caching, delivers a performance profile more like that of an in-memory database. We also tune the SQLite deployment with respect to the hardware constraints of 1GB micro instances of AWS/GCP. For more robust, enterprise grade deployment, in lieu of SQLite you can use in-memory Redis/ValKey for episodic memory, Qdrant for semantic memory with hybrid search, and PostgreSQL for forensic archival.
</details>

:warning:**IMPORTANT:** We assume you've already set up your [Linux swap
file](getting-started-gcp#startup-script) and [swap
behavior](getting-started-aws#persistent-swapfile) when you set up your GCP/AWS instance. Please do
so if you haven't as it materially affects your SQLite in-memory performance. Check:
```console
server$ swapon
# expect output similar to (/swap.img is fine too):
NAME      TYPE SIZE   USED PRIO
/swapfile file  2+G 196.2M   -2
```

First install SQLite:
```bash
server$ sudo apt install sqlite3
server$ printf ".headers on\n.mode markdown\n" > ~/.sqliterc
```

Once installed, launch an interactive SQLite session to set up our database:
```bash
server$ cd ~/agentic/harnessd
server$ sqlite3 harnessd.db
```
Your command-line prompt should now change to `sqlite>`.

Next use SQL command to 
1. configure your database persistent profile for in-memory performance,
2. create a `turns` table to hold user prompts and corresponding LLM completion,
3. a trigger to timestamp the returning LLM completion, and
4. an index `turns_idx` to speed up selecting from the table by `appID` or `turnID`.

:point_right:**Before** you create any table, you **MUST** set the `pragma`s first, on an **empty database**, in the **exact order specified**: `page_size` must come first, `journal_mode` must come last!:warning:

```sql
sqlite> PRAGMA page_size = 16384; PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = WAL;
sqlite> CREATE TABLE turns (
    turnID INTEGER PRIMARY KEY,
    appID TEXT NOT NULL,
    prompt BLOB NOT NULL,
    reasoning TEXT,
    completion TEXT,
    completed INTEGER,
    prompt_ts INTEGER NOT NULL DEFAULT (unixepoch()),
    completion_ts INTEGER
);
sqlite> CREATE TRIGGER completion_ts_trg
AFTER UPDATE OF completion ON turns
WHEN NEW.completion IS NOT NULL AND OLD.completion IS NULL
BEGIN
    UPDATE turns
    SET completion_ts = unixepoch()
    WHERE turnID = NEW.turnId;
END;
sqlite> CREATE INDEX turns_idx ON turns(appID, turnID);
```

If you want to view your `turns` table in SQLite CLI with the timestamps shown as local time, create a view:
```sql
sqlite> CREATE VIEW turns_tz AS SELECT appID, datetime(prompt_ts, 'unixepoch', 'localtime') AS prompt_ts, prompt, reasoning, completion, datetime(completion_ts, 'unixepoch', 'localtime') AS completion_ts FROM turns;
```
and then perform your `SELECT` on this view, e.g.,
```sql
sqlite> SELECT * from turns_tz;
```

You can use the following commands to view your list of tables and indices and full schemas of your database:
```sql
sqlite> .tables
sqlite> .indices
sqlite> .schema
```

To delete all entries from the `turns` table:
```sql
sqlite> DELETE FROM turns;
```

To defragment and compact your database file:
```sql
sqlite> VACUUM;
```

If you see `harnessd.db-wal` and `harnessd.db-shm` files in your `~/agentic` folder, you can apply the write-ahead logs to your `harnessd.db` with (else automatically done by sqlite3 on next launch, either way no data is lost):
```sql
sqlite> PRAGMA wal_checkpoint(TRUNCATE);
```
or on the CLI:
```console
server$ sqlite3 harnessd.db "PRAGMA wal_checkpoint(TRUNCATE);"
```

Note: to avoid crowding the SQLite database on `mada.eecs.umich.edu`, we may periodically empty the
database. Don't rely on `mada.eecs.umich.edu` keeping your context, use it only for final testing.

## `/llmchat` API

What `/llmchat` API handler does is very simple:
- insert (append) new prompt to database with prompt's `appID`,
- retrieve all database entries matching `appID`, in chronological order,
- send retrieved entries to the LLM runner,
- accumulate LLM runner's completion tokens and forward them to client in an SSE stream,
- once streaming is concluded, insert accumulated completion to databse with user's `appID`.

Please click the relevant link to setup the `/llmchat` API using the web framework of your choice:

<span style="display:block;text-align:center"> 
[Go](llmchat-go) | [Python](llmchat-py) | [Rust](llmchat-rs) | [TypeScript](llmchat-ts) 
</span>

and return here to resume the server setup once you have your web framework set up.

<details markdown="1">
  <summary>Switching back-end stack</summary>

To switch back-end stack, you do **not** need to set up a new AWS/GCP server, you can re-use the same server. You can also **re-use** your public key certificate and private key. All of the back-end alternatives assume the same file locations for these. You do not need to move them. All alternatives also work with the same SQLite set up. You can **re-use** your existing `harnessd.db` SQLite database, without further set up. But you would need to set up the alternate Go/Python/Rust/TypeScript back-end stack you want to switch to from scratch, following **both**
the `llmPrompt` and `llmChat` back-end specs.

If you're switching between Go and Rust back ends, you don't need to edit the `harnessd.service` file, just restart `harnessd`. :warning:However, to switch from a Go/Rust back end to a Python or TypeScript back end, or vice versa, you'd need to update your `/etc/systemd/system/harnessd.service` file to point to the new back-end server
([instructions](https://reactive.eecs.umich.edu/asns/llmprompt-backend#automatic-chatterd-restart)) and do:
```console
server$ sudo systemctl daemon-reload
server$ sudo systemctl restart harnessd
```
</details>

# Testing `/llmchat` and SSE error handling

As usual, you can test your `llmchat` API using either graphical tool such as
APIdog or Postman or CLI tool such as `curl`.  In Apidog and Postman, point your `POST` request to
`https://YOUR_SERVER_IP/llmchat`, provide the `Body > raw` JSON content as shown
in [the example](llmchat#data-formats).  The same example using `curl`:
```console
laptop$ curl -X POST -H "Content-Type: application/json" -H "Accept: text/event-stream" -d '{ "appID": "edu.umich.reactive.postman.llmChat", "model": "gemma4:e4b", "messages": [ { "role": "user", "content": "Where is Tokyo?" } ], "stream": true }' -kL https://YOUR_SERVER_IP/llmchat
```

To test `llmChat`'s ability to provide context, ask a follow up question
related to your earlier prompt. For example, if you prompted, "Where is Tokyo?",
you could follow up with, "and London?". The model `gemma4:e4b` should be able to 
reason that the second prompt asks for the location of London (UK).

## Testing SSE error handling

On your back end, in the `handlers` source file, at the top of the `llmchat()` function, search for the 
SQL query to insert incoming `prompt` into the SQLite database. Replace `'openRequest.appID'` with `NULL` as the `role` (see exact replacement to use in code comment). (Rebuild and) restart your back end. 

With your front end set up to communicate with your so modified back end at `YOUR_SERVER_IP`,
**not** `mada.eecs.umich.edu`, submit a prompt to an LLM runner. The SQL operation to insert the assistant's
completion/reply should now fail and an SSE `error` event, along with its data line, should
be generated and sent to your front end. On the front end, two things should happen:
1. an alert dialog box pops up with the error message, and
2. the error message, prepended with `**SSE Error Event**`, inserted into the assistant's
   text bubble.
If you see both, congratulations! Your SSE event generation and handling are working!

<div class="primer-spec-callout info" markdown="1">

:point_right:**TIPS**:

Every time you rebuild your Go or Rust server or make changes to either of your JavaScript or Python files, you need to restart `harnessd`:
```bash
server$ sudo systemctl restart harnessd
```
If you get an HTTP error code `500 Internal Server Error` or if you just don't know whether your HTTP request has made it to the server, first thing you do is run `sudo systemctl status harnessd` on your server and study its output, including any error messages and debug printouts from your server.
```bash
server$ sudo systemctl status harnessd
```
is your **BEST FRIEND** in debugging your server. 
</div>

That's all we need to do to prepare the back end. Wrap up your work here by submitting your files to
GitHub.

# Submitting your back end

We will only grade files committed to the `main` branch. If you use multiple branches, please merge
them all to the main branch for submission.

Navigate to your `agentic` folder:
```bash
server$ cd ~/agentic/
```

Commit changes to the local repo:
```bash
server$ git commit -am "llmchat back end"
```
and push your `agentic` folder to the remote GitHub repo:
```bash
server$ git push
```

If `git push` failed due to changes made to the remote repo by your tutorial partner, you must run
`git pull` first. Then you may have to resolve any conflicts before you can `git push` again.

<div class="primer-spec-callout danger" markdown="1">

Go to the GitHub website to confirm that your back-end files have been uploaded to your
GitHub repo. 

:point_right:**WARNING: You will not get full credit if your front end is not set up to work with
your back end!** 

Leave your `harnessd` running until you have received your tutorial grade.
</div>

# References

- [Stream updates with server-sent events](https://web.dev/articles/eventsource-basics)
- [Server-Sent Events: A Comprehensive Guide](https://medium.com/@moali314/server-sent-events-a-comprehensive-guide-e4b15d147576)
- [How do server-sent events actually work?](https://stackoverflow.com/questions/7636165/how-do-server-sent-events-actually-work/11998868#11998868)
- [Server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html#server-sent-events) The spec.
- ["Connection: Keep-Alive" prohibited in HTTP/2 and HTTP/3](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Connection)
- [Understanding HTTP Streaming: A Practical Guide](https://www.majdibo.com/blog/Understanding%20HTTP%20Streaming/)
- [From JSON to Streaming: Building an OpenAI-Compatible Proxy for Ollama with .NET](https://medium.com/@pashkovdenis/from-json-to-streaming-building-an-openai-compatible-proxy-for-ollama-with-net-2c7d1eec78cb)
- [MCP: Streamable HTTP](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports#streamable-http)

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, Ryan Chen, and Sugih Jamin | Last updated October 25th, 2026
