---
layout: spec
render_with_liquid: false
<!-- requires Jekyll 4.0, GitHub Pages is using 3.10.0 https://pages.github.com/versions.json
protect double curly braces from Liquid, whole document {% raw %} {% endraw %} -->
---
# <tt>Python</tt> with <tt>Starlette</tt>

### [Cover Page](llmchat)
### [Back-end Page](llmchat-backend)

## Add dependencies

Change to your `harnessd` folder and add:
```bash
server$ cd ~/agentic/harnessd
server$ uv add aiosqlite sse_starlette
```

## <tt>main.py</tt>

Edit main.py`:
```bash
server$ vi main.py
```

Add the following import lines:
```py
import aiosqlite
import asyncio
from contextlib import asynccontextmanager
import sys
```

### SQLite database setup

Add the path to the `harnessd.db` SQLite database file:
```py
HARNESS_DB_PATH = "/home/ubuntu/agentic/harnessd/harnessd.db"
```

The `lifespan()` function provided to Starlette instance contains the application's startup and
shutdown routines (separated by a `yield` statement). In the startup routine, we create a database
connection to the SQLite database and assign it to Starlette's `state`. We configure the SQLite
database to deliver the performance profile of in-memory database while respecting the hardware
constraints of a 1GB-RAM `*-micro` AWS/GCP instance.
> :point_right:**We assume that the persistent configurations of
SQLite database (`page_size = 16384`, `journal_mode = WAL`, `auto_vacuum=INCREMENTAL`) have been
previously set up using the `sqlite3` CLI tool.**:warning:

Add the `lifespan()` function right below the `HARNESS_DB_PATH` you just added:
```py
@asynccontextmanager
async def lifespan(app: Starlette):
    # mode=rw ensures SQLite errors out instead of creating a db if it doesn't exist.
    rwdb = await aiosqlite.connect(f"file:{HARNESS_DB_PATH}?mode=rw", uri=True, autocommit=True)
    waldb = await aiosqlite.connect(f"file:{HARNESS_DB_PATH}?mode=rw", uri=True, autocommit=True)

    # for a 1GB GCP/AWS micro instance running on bare-metal Ubuntu, no containerization.
    await rwdb.executescript("""
        PRAGMA busy_timeout = 5000;     -- 5 secs
        PRAGMA cache_size = -32000;     -- 32 MB
        PRAGMA mmap_size = 0;
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 104857600; -- 100 MB        
        PRAGMA temp_store = MEMORY;
        PRAGMA wal_autocheckpoint = 0;
    """)
    # make db accessible to all route handlers
    app.state.rwdb = rwdb

    # a dedicated maintenance connection 
    await waldb.executescript("""
        PRAGMA busy_timeout = 5000;     -- 5 secs
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 104857600; -- 100 MB        
        PRAGMA wal_autocheckpoint = 0;        
    """)

    task = asyncio.create_task(waloop(waldb))
    
    # graceful shutdown
    try:
        yield
    finally:
        task.cancel()
        try:
            await task          # await wal_checkpoint() to complete
        except (asyncio.CancelledError, Exception):
            pass
        await rwdb.close()  	# close DB (flushes WAL)
        await waldb.close()


```

With `wal_autocheckpoint=0` above, we need a background loop to flush the write-ahead log.
We created this backgound task with `asyncio.create_task()` and set it to run every 1 minute.
Add after `lifespan()` above:
```py
async def waloop(waldb: aiosqlite.Connection):
    while True:
        await asyncio.sleep(60)
        try:
            # query plan analyzer optimization
            await waldb.execute("PRAGMA optimize=0x10002")
            
            # PASSIVE reuses flushed WAL blocks, file grows to high-water mark 
            # PRAGMA journal_size_limit handles automatic OS file truncation
            await waldb.execute("PRAGMA wal_checkpoint(PASSIVE)")
            
            # gate incremental vacuum by actual db freelist
            row = await (await waldb.execute("PRAGMA freelist_count")).fetchone()
                
            if row is not None and row[0] > 6400:
                # 100 MB freePages for HDD, can lower to 20 MB for SDD
                # reclaim unused pages in batches (of 64) so as not to freeze the db
                await waldb.execute("PRAGMA incremental_vacuum(64)")                
        except Exception as e:
            print(f"SQLite checkpointing or optimization failed: {e}", file=sys.stderr)

```

In the graceful shutdown routine in the `lifespan()` function above, in the `finally` block after the `yield` keyword, we cancel the task running the `waloop()` function and close the database connections,
which also cleans up the SQLite WAL files.


We've set up SQLite, now find the `routes` array and add the `/llmchat` route right after the route
for `/llmprompt`: 
```py
    Route('/llmchat', handlers.llmchat, methods=['POST']),
```

Also update your construction of `Starlette` with the `lifespan` argument:
```py
# must come after route definitions
app = Starlette(routes=routes, lifespan=lifespan)
```

We're done with `main.py`.  Save and exit the file.

## <tt>handlers.py</tt>

Edit `handlers.py`:
```bash
server$ vi handlers.py
```

First add the following imports at the top of the file: :point_right:`from __future__ import annotations` must be the first line in your `handlers.py`.:warning:
```py
from __future__ import annotations # must be the first line of the file
import aiosqlite
from collections.abc import AsyncGenerator
from enum import IntEnum, auto
from sse_starlette.sse import EventSourceResponse
```
Update the line `from msgspec import` to add `UNSET, UnsetType, `.

Next add the following field to the top of the `OpenAIRequest` struct. The `UnsetType` allows
`msgspec` to omit the field during stringify if its value is `UNSET`.
```rs
    appID:    str | UnsetType
```

And add the following classes `llmchat()` will use to handle OpenAI's JSON messages.
The `msgspec` package requires nested classes to be defined first, to avoid forward references.
Add also the `SseEvent` enum to help us keep track of SSE events:
```py
class OpenAIDelta(Struct):
    content:           str | None = None
    reasoning:         str | None = None
    reasoning_content: str | None = None

class OpenAIChoice(Struct):
    delta:         OpenAIDelta = field(default_factory=OpenAIDelta)

class OpenAIResponse(Struct):
    choices: list[OpenAIChoice] = []

class SseEvent(IntEnum):
    Message = auto()
    Unknown = auto()
```

Add a logger helper function to log server-side error:
```py
def _logServerErr(clientIP: str, errmsg: str) -> PlainTextResponse:
    logger.warning(f"{HTTPStatus.INTERNAL_SERVER_ERROR} | {clientIP} |")
    return PlainTextResponse(status_code=HTTPStatus.INTERNAL_SERVER_ERROR, content=errmsg)
```

To store the client's conversation context/history in the SQLite database, `llmchat()` first
confirms that the client has sent an `appID` to be used to tag its entries. In Python, `json.decode()`
deserialization will throw an exception if `appID` is absent or null. With the `appID` confirmed, we insert the new prompt into our SQLite 
database, adding to the user's conversation history with the LLM. The prompt is inserted as plain-text
JSON string to facilitate keyword search in later tutorials. It is stored as type BLOB in the
SQLite database. Here's `llmchat()`, add it to the end of file:
```py
async def llmchat(request: Request):
    clientIP = request.client.host if request.client else "Unknown"
    try:
        openAIRequest = json.decode(await request.body(), type=OpenAIRequest)
    except DecodeError as err:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, f"Invalid JSON body: {err}")

    rwdb = request.app.state.rwdb

    try:
        # save prompt to db in an atomic transaction
        turnID = (await rwdb.execute(
            "INSERT INTO turns (appID, prompt) VALUES (?, ?)",
            (openAIRequest.appID, # None, # for testing SSE error event
                openAIRequest.messages),
        )).lastrowid
    except Exception as e:
        return _logServerErr(clientIP, str(e))

    try:
        # reconstruct openAIRequest to be sent to LLM runner--add context:
        # retrieve all messages belonging to appID and
        # insert them as one Messages array of openAIRequest.messages        
        history = await _retrieveHistory(rwdb, openAIRequest.appID)
        openAIRequest.messages = Raw(json.encode(history))
    except Exception as e:
        return _logClientErr(clientIP, HTTPStatus.INTERNAL_SERVER_ERROR, str(e))

    # forward prompt to LLM runner
    response = await _routePrompt(request, openAIRequest)
    if response is None:
        return _logClientErr(clientIP, HTTPStatus.SERVICE_UNAVAILABLE,
            "All available LLM providers are rate limited or offline.")

    async def _conveyCompletion(response: Response) -> AsyncGenerator[dict[str, str]]:

        # accumulate completion (and reasoning) tokens and forward token stream to front-end agent

        # after the stream ends, save the accumulated completion

    return EventSourceResponse(_conveyCompletion(response),
        headers= { "Content-Type": "text/event-stream" })
```

We use `retrieveHistory()` to retrieve the client's conversation history chronologically, 
including the prompt just inserted, to be sent to the LLM. Recall that at the start of 
`llmchat()` we inserted each prompt as its own BLOB of JSON string. The LLM, on the other 
hand, expects to receive the full conversation history as a single, continuous JSON array.
Simply appending the raw strings of each prompt together creates back-to-back arrays,
like `[...] [...]`, which is not valid JSON. Instead, we must first deserialize
each database row into an array of `Message` objects in memory, merge (*flatten*) them into one unified
array, and then serialize that combined array back into JSON for the LLM. This is why 
the expensive deserialize/serialize round-trip is strictly necessary. Put this function
and its helper `Turn` struct **outside** `llmchat()`:
```py
class Turn(Struct):
    turnID:     int
    prompt:     bytes
    reasoning:  str | None
    completion: str | None

async def _retrieveHistory(rwdb: aiosqlite.Connection, appID: str) -> list[Message]:
    # retrieve full message history by appID, ordered by insertion, 
    # push them all into one Message array and return it
    async with rwdb.execute(
        "SELECT turnID, prompt, reasoning, completion FROM turns WHERE appID = ? ORDER BY turnID ASC",
        (appID,)
    ) as cur:
        turns = [Turn(*row) for row in await cur.fetchall()]

    # create Messages array from prompt messages and reasoning and completion if present
    history: list[Message] = []
    for turn in turns:
        if turn.prompt: # deserialize prompt into Message array and pushed to history
            history.extend(json.decode(turn.prompt, type=list[Message]))

        if turn.completion:
            # if reasoning present, prepend it to completion
            content = (turn.reasoning + "\n\n" + turn.completion) if turn.reasoning else turn.completion
            history.append(Message(role="assistant", content=content))
        # else, current turn, no assistant reply yet, not an error
    return history
    
```

In `llmchat()`, after reconstructing the conversation history, we re-use `_routePrompt()` from the [`llmPrompt` tutorial](llmmprompt-py#routeprompt) to send the reconstructed prompt to the LLM. We want
`_routePrompt()` to automatically strip away `appID` from the JSON string it sends to the LLM (otherwise
the LLM will reject the request as being invalid). Recall
that when we added the `appID` field to the `OpenAIRequest` struct above, we set its type to 
`str | UnsetType`. In `_routePrompt()` now replace the line `requestBody = structs.replace(openAIRequest)`
with:
```py
    requestBody = structs.replace(openAIRequest, appID = UNSET)
    # strips appID, msgspec.json.encode() drops fields with value UNSET    
```
and `appID` will not be included in the stringified `requestBody`.

Now we accumulate the completion tokens received from the LLM, while also streaming them to the front-end agent. Back in `llmchat()`, add after `# accumulate completion (and reasoning) tokens and forward token stream to front-end agent`:
```py
        acc = SseAccumulator()
        async for event in _yieldSse(response, acc):
            yield event # convey LLM completion stream to client
```  

Once the stream is completed, we save the accumulated completion into the database. We will retrieve this completion from the database as part of subsequent prompt's context to be sent to the LLM. Following `# after the stream ends, save the accumulated completion` comment in `llmchat()` add:
```py
        completion = "".join(acc.tokens)
        reasoning = "".join(acc.reasoning)
        if completion or reasoning:
            try:
                await rwdb.execute(
                    "UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?",
                    (completion, reasoning, reasoning, turnID),
                )
            except Exception as e:
                yield {"event": "error", "data": json.encode(str(e)).decode()}
```
If we encountered any error in the insertion above, we send an SSE error event to the client.

The function `yieldSse()` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. First we define the `SseAccumulator` helper class. Put both **outside** `llmchat()`:
```py
class SseAccumulator(Struct):
    reasoning:     list[str] = field(default_factory=list)
    tokens:        list[str] = field(default_factory=list)

async def _yieldSse(
    # yield clean SSE event (key:value line) to agent, accumulate content deltas
    # and assemble tool call deltas.
    response: Response,
    acc: SseAccumulator,
) -> AsyncGenerator[dict[str, str]]:
    sseEvent = SseEvent.Message
    eventName = ''
    accTokens = acc.tokens.append
    accReasoning = acc.reasoning.append

    try:
        async for line in response.aiter_lines():
            # delimiter ('\n') discarded from resulting line

            # SSE events are delimited by "\n\n"
            # new SSE event, default to Message
            if not line or line.isspace():
                sseEvent = SseEvent.Message
                eventName = ''
                continue
              
            # parse SSE line
            
    finally:
        await response.aclose()            
```
In the SSE spec, an empty line signals transition to a new SSE event. If the next line starts with
the text `event`, we're starting a new named event block, otherwise, it's a `data` line, and we
handle (save) it depending on the event it's associated with. OpenAI's `/v1/chat/completions` API
does not utilize this feature of the spec and never sends any `"event"` line. By the SSE spec, when
unspecified, `Message` is the default event name. When we detect an empty line, we reset the event
to the default `Message` event.

Each SSE line is a string; no quotation marks are used to further indicate that it is a string.
OpenAI's `/v1/chat/completions` API further requires that either `[DONE]` or a serialized JSON
object follows a `data:` tag. Replace the comment `# parse SSE line` above with:
```py
            # parse SSE line  
            splitAt = line.find(":")
            if splitAt == -1: continue
            # separate out `tag: tagline` from the SSE line
            tag = line[:splitAt]
            tagline = line[splitAt + 1:]
            # drop the first leading space (per SSE spec)
            tagline = tagline.removeprefix(" ")

            # "tag" can only be "data" or "event"
            if tag == "data":
                
                # handle data line
            
            elif tag == "event":
                eventName = tagline
                match eventName:
                    case "message" | "Message" | "MESSAGE":
                        sseEvent = SseEvent.Message
                    case _:
                        sseEvent = SseEvent.Unknown
```

If the line carries OpenAI's `[DONE]` notification, we simply drop it. The front-end correctly handles SSE stream as specified, without the `[DONE]` notification.
Line carrying non-`Message` SSE event is forwarded verbatim to user and also stored in the database.
Replace `# handle data line` with: 
```py
                # OpenAI's `/v1/chat/completions` uses "data: [DONE]"
                # to indicate end of stream 
                if tagline == "[DONE]": continue

                # multiple data lines can belong to the same event
                if sseEvent == SseEvent.Message:

                    # handle Message (default) data line

                else:
                    # silent passthrough non-Message events, should not happen with
                    # /v1/chat/completions API; support for other APIs will likely
                    # require more extensive support for non-Message events.
                    yield {"event": eventName, "data": tagline}
```

If the data line belongs to a `Message` (default) event, we convert it into an `OpenAIResponse`
type, accumulate the token carried by the message into a `completion` variable and yield clean SSE
(key:value) line to the front-end agent. Replace the comment, `# handle Message (default) data line`:
```py
                    try:
                        # OpenAI's `/v1/chat/completions` API requires that
                        # a serialized JSON object follows a `data:` tag.
                        openAIResponse = json.decode(tagline, type=OpenAIResponse)
                        if openAIResponse.choices:
                            # OpenAI defaults to generating only one completion choice
                            # when the 'n' parameter is not included in OpenAIRequest
                            delta = openAIResponse.choices[0].delta
                            # the following three fields usage should be mutually exclusive
                            if delta.content:
                                # assemble response tokens into full completion
                                accTokens(delta.content)
                            elif delta.reasoning_content:
                                # some models (e.g., Qwen, Deepseek) stream their reasoning
                                accReasoning(delta.reasoning_content)
                            elif delta.reasoning:
                                accReasoning(delta.reasoning)

                        # convey LLM completion stream to client:
                        # yield clean SSE event (key:value line) 
                        yield {"data": tagline}                          
                    except Exception as e:
                        yield {"event": "error", "data": json.encode(str(e)).decode()}
```

We're done with `handlers.py`.  Save and exit the file.

## Test run

To test run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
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

The cover back-end spec provides instructions on [Testing `llmChat` API and SSE error handling](llmchat-backend#testing-llmchat-api-and-sse-error-handling).

## References
- [Server-Sent Events for Starlette and FastAPI](https://github.com/sysid/sse-starlette?tab=readme-ov-file#server-sent-events-for-starlette-and-fastapi)
- [Streams](https://docs.python.org/3/library/asyncio-stream.html)

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, and Sugih Jamin | Last updated September 15th, 2026
