---
layout: spec
---
# <tt>TypeScript</tt> with <tt>Express</tt>

### [Cover Page](llmchat)
### [Back-end Page](llmchat-backend)

## Install SQLite3

Install the following packages:
```bash
server$ pnpm install better-sqlite3
server$ pnpm approve-builds # hit space, then enter, 'y', enter to approve building better-sqlite3
server$ pnpm install -D @types/better-sqlite3
```

## <tt>main.ts</tt>

Change to your `harnessd` directory and edit `main.ts`:
```bash
server$ cd ~/agentic/harnessd
server$ vi main.ts
```

Add the following `import` to the top of the file:
```ts
import Database from 'better-sqlite3' 
import type BetterSqlite3 from 'better-sqlite3'
```

### SQLite database setup

In your `FastifyInstance` interface augmentation, add the following property after `runners: LlmRunners`:
```ts
        sql: ReturnType<typeof initDB>['sqlStatements']
```
and, outside the module augmentation declaration, add the path to the `harnessd.db` SQLite database file:
```ts
const HARNESS_DB_PATH = "/home/ubuntu/agentic/harnessd/harnessd.db" as const
```

We configure the SQLite database to deliver the performance profile of in-memory database while
respecting the hardware constraints of a 1GB-RAM `*-micro` AWS/GCP instance.
> :point_right:**We assume that the
persistent configurations of SQLite database (`page_size = 16384`, `journal_mode = WAL`,
`auto_vacuum=INCREMENTAL`) have been previously set up using he `sqlite3` CLI tool.**:warning:

We also validate and byte-compile some SQL statement(s). Add the following before the first `try {}`
block:
```ts
function initDB() {
    const rwdb = new Database(HARNESS_DB_PATH, {
        fileMustExist: true, // SQLite errors out instead of creating a db if it doesn't exist.
    })
    const waldb = new Database(HARNESS_DB_PATH, { // dedicated db connection just for the background worker
        fileMustExist: true, // SQLite errors out instead of creating a db if it doesn't exist.
    })   
   
    // for a 1GB GCP/AWS micro instance running on bare-metal Ubuntu, no containerization.
    rwdb.exec(`
        PRAGMA busy_timeout = 5000; -- 5 secs
        PRAGMA cache_size = -32000; -- 32 MB
        PRAGMA mmap_size = 0;
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 104857600; -- 100 MB
        PRAGMA temp_store = MEMORY;
        PRAGMA wal_autocheckpoint = 0;
    `)

    // a dedicated maintenance connection
    waldb.exec(`
        PRAGMA busy_timeout = 5000; -- 5 secs
        PRAGMA synchronous = NORMAL;
        PRAGMA journal_size_limit = 104857600; -- 100 MB
        PRAGMA wal_autocheckpoint = 0;        
    `)    

    waloop(waldb)

    // precompiled SQL statements
    const sqlStatements = {
        insertTurn: rwdb.prepare(
            `INSERT INTO turns (appID, prompt) VALUES (?, ?)`
        ),
        updateTurn: rwdb.prepare(
            `UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?`
        ),
        selectTurns: rwdb.prepare(
            `SELECT turnID, CAST(prompt AS TEXT) AS prompt, reasoning, completion FROM turns WHERE appID = ? ORDER BY turnID ASC`
        ),
    }
    
    return { rwdb, waldb, sqlStatements }
}

```

With `wal_autocheckpoint=0` above, we need a background loop to flush the write-ahead log, which we
set to run every minute. Add after `initDB()` above: 
```ts
function waloop(waldb: BetterSqlite3.Database) {
    setInterval(() => {
        try {
            // query plan analyzer optimization
            waldb.pragma('optimize=0x10002')

            // PASSIVE reuses flushed WAL blocks, file grows to high-water mark 
            // PRAGMA journal_size_limit handles automatic OS file truncation
            waldb.pragma('wal_checkpoint(PASSIVE)')

            // gate incremental vacuum by actual db freelist
            const freePages = waldb.pragma('freelist_count', { simple: true }) as number

            if (freePages > 6400) {
                // 100 MB for HDD, can lower to 20 MB for SDD
                // reclaim unused pages in batches (of 64) so as not to freeze the db
                waldb.pragma('incremental_vacuum(64)')                    
            }

        } catch (error) {
            console.error("SQLite checkpointing or optimization failed:", error)
        }
    }, 60000).unref()
    // runs every minute, unref() unlinks this timer from current process:
    // let node.js kill process without waiting for timer to end.
}

```

Inside the `try {}` block, before instantiating the `client`, add the following lines to initialize SQLite:
```ts
    const { rwdb, waldb, sqlStatements } = initDB()
    onShutdown(rwdb, waldb)
```

We attach the prepared `sqlStatements` to the `Fastify` instance to make them accessible to all
route handlers. Add the following line below `.decorate('runners', new LlmRunners()`:
```ts
        .decorate('sql', sqlStatements)
```

To perform graceful shutdown, we close the database connections, which also cleans up the SQLite
WAL files, in the `onShutdown()` function. Add the following to the end of file:
```ts
let isShuttingDown = false  // guard against successive ^C's
function onShutdown(rwdb: BetterSqlite3.Database, waldb: BetterSqlite3.Database) {
    const signalHandler = (signal: string | Error, exitCode: number = 0) => {
        if (isShuttingDown) return
        isShuttingDown = true

        // force exit if cleanup below fails
        const cleanupTimeout = setTimeout(() => {
            console.error(`Shutting down ungracefully!`)
            process.exit(1)
        }, 3000)
        cleanupTimeout.unref()

        // cleaning up
        try {
            rwdb.close() 	// closes DB (flushes WAL)
            waldb.close()
        } catch (dbErr) {
            console.error(`Error closing dbs: ${dbErr}`)
        } finally {
            clearTimeout(cleanupTimeout)
            process.exit(exitCode)
        }
    }
    // register signal handler with process
    process.on('SIGINT', signalHandler)
    process.on('SIGTERM', signalHandler)
    
    return
}
```


We've set up SQLite, now find the initialization of `app` and add the
`/llmchat` route right after the route for `/llmprompt`: 
```ts
        .post("/llmchat", handlers.llmchat)
```

We're done with `main.ts`.  Save and exit the file.

### <tt>handlers.ts</tt>

Edit the file `handlers.ts`:
```bash
server$ vi handlers.ts
```

Add the following import to the top of the file:
```ts
import * as readline from 'readline/promises'
import { Readable } from "stream"
import { pipeline } from 'stream/promises'
import { z as zod } from 'zod'
```

We will be using Zod to parse incoming messages to ensure that they
conform to the OpenAI Chat Completions API. Replace:
```ts
export type Message = {
    role: string
    content: string | null
}

type OpenAIRequest = {
    model: string
    messages: Message[]
    stream: boolean
}
```
with:
```ts
const RawMessage = zod.object({
    role: zod.string(),
    content: zod.string().nullish(),
})
export type Message = zod.infer<typeof RawMessage>

const RawRequest = zod.object({
    appID: zod.string(),
    model: zod.string(),
    max_tokens: zod.number().optional(),    // don't cut off reasoning stream     
    messages: zod.array(RawMessage),
    stream: zod.boolean(),
})
export type OpenAIRequest = zod.infer<typeof RawRequest>
```
Zod's `infer<T>` does a deep extraction of the TypeScript type encoded in the Zod type `T` at
compile time. We use it to automatically extract the TypeScript `Message` and `OpenAIRequest` types
we previously defined manually.

And add the following class `llmchat()` will use to handle OpenAI's JSON messages.
Add also the `SseEvent` type to help us keep track of SSE events:
```ts
type OpenAIResponse = {
    choices?: {  // guaranteed only one completion choice
        delta: {
            content?: string
            reasoning?: string
            reasoning_content?: string            
        }
    }[]
}

type SseEvent = 'Message' | (string & {})

```

### <code>llmchat</code>
To store the client's conversation context/history in the SQLite database, `llmchat()` first
confirms that the client has sent an `appID` to be used to tag its entries. Once we've confirmed
that the client has sent an `appID`, we insert the new prompt into our SQLite database, adding to the user's
conversation history with the LLM. The prompt is inserted as plain-text
JSON string to facilitate keyword search in later tutorials. It is stored as type BLOB in the
SQLite database. Here's `llmchat()`. Add it at the end of file:
```ts
export const llmchat: Http2RouteHandler = async function (request, reply) { 
    const rawRequest = RawRequest.safeParse(request.body);
    if (!rawRequest.success) {
        return logErr(request, reply, HttpStatus.BAD_REQUEST, rawRequest.error.message);
    }
    const openAIRequest = rawRequest.data as OpenAIRequest
    
    let turnID = 0
    try {
        // save prompt to db    
        // use null for appID to test SSE error event  
        turnID = Number(this.sql.insertTurn.run(openAIRequest.appID, Buffer.from(JSON.stringify(openAIRequest.messages))).lastInsertRowid)
    } catch (err: any) {
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, err.message)
    }

    try {
        // reconstruct openAIRequest to be sent to LLM runner--add context:
        // retrieve all messages belonging to appID and 
        // insert them as one Messages array of openAIRequest.messages   
        openAIRequest.messages = retrieveHistory(this.sql, openAIRequest.appID)
    } catch (err: any) {
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, err.message)
    }

   	// prepare reply to send to client
    reply.hijack()  // tell Fastify to hand over payload serialization, 
                    // connection lifecycle, timer management, and connection termination
    reply.raw.setHeader('Content-Type', 'text/event-stream')
    
    // forward prompt to LLM runner
    const response = await routePrompt(this, request, reply, openAIRequest)
    if (response === null) { return }
        
    try {

        // accumulate completion (and reasoning) tokens and forward token stream to front-end agent 

        // after the stream ends, save the accumulated completion

    } catch (err: any) {
        // If the client disconnects early, pipeline automatically throws an AbortError
        // and correctly destroys the underlying fetch body and readline interface.        
        if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE' && !reply.raw.writableEnded) {
            logErr(request, reply, err.code, `Pipeline Error: ${err.message}`)
            // may not be able to send to client anymore
            console.error(`Pipeline Error: ${err.message}`)

            // forcibly destroy the raw response stream to stop it hanging.
            reply.raw.destroy(err)
        }
    }
    return
}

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
and its helper `Turn` type **outside** `llmchat()`:
```ts
type Turn = { turnID: number; prompt: string; reasoning: string | null; completion: string | null }

function retrieveHistory(sql: FastifyHttp2Instance['sql'], appID: string): Message[] {
    // retrieve full message history by appID, ordered by insertion,
    // push them all into one Message array and return it
    const turns = sql.selectTurns.all(appID) as Turn[]

   // create Messages array from prompt messages, parsed and validated by Zod,
   // and, if present, reasoning and completion
    const history: Message[] = []
    for (const turn of turns) {
        // skip-not-crash: a non-list snapshot (a string, say) fails the
        // array parse
        if (turn.prompt) try { history.push(...zod.array(RawMessage).parse(JSON.parse(turn.prompt)) as Message[]) } catch {}

        if (turn.completion) {
            // if reasoning present, prepend it to completion
            const content = turn.reasoning ? turn.reasoning + '\n\n' + turn.completion : turn.completion
            history.push({ role: 'assistant', content })
        } // else, current turn, no assistant reply yet, not an error
    }
    return history
}

```

Back in `llmchat()`, after reconstructing the conversation history, we re-use `routePrompt()` from the [`llmPrompt` tutorial](llmmprompt-ts#routeprompt) to send the reconstructed prompt to the LLM. We want
`routePrompt()` to automatically strip away `appID` from the JSON string it sends to the LLM (otherwise
the LLM will reject the request as being invalid). In `routePrompt()` replace the line `const requestBody = { ...openAIRequest }` with:
```ts
    const { appID, ...requestBody } = openAIRequest // strips out appID
```
and `appID` will not be included in the stringified `requestBody`.

<!-- details markdown="1">
  <summary>delete or rest?</summary>

An alternative to using the `spread` operator to make a shallow copy and then `delete` to elide `appID`
 is to use the `rest` operator:
```ts
    const { appID, ...requestBody } = openAIRequest
```
which also creates a shallow copy of the rest of `openAIRequest`. Using `delete` does the elision faster,
but it "downgrades" the representation of the object from a slotted shape (Hidden Class) to
a dictionary, slowing down subsequent accesses to the object's remaining properties. Since the only
subsequent use of our `requestBody` is to have it stringified for sending to an LLM, we have opted
to use `spread` and `delete` here.
</details -->

We will be using `pipeline()` to stream LLM reponse directly to the agent, so we prepare the reply header and, with `reply.hijack()`, tell Fastify that we (or rather, `pipeline()`) are taking over the management of the reply stream.

We now accumulate the completion tokens received from the LLM while also streaming them to the front-end agent. Back in `llmchat()`, replace `// accumulate completion (and reasoning) tokens and forward token stream to front-end agent` with:
```ts
        const acc: SseAccumulator = { completion: '', reasoning: '' }
        await pipeline( // pipeline() will take care of all of the above.
            Readable.from(yieldSse(response, acc)),
            reply.raw,
        )
```

Once the stream is completed, we save the accumulated completion into the database. We will retrieve this completion from the database as part of subsequent prompt's context to be sent to the LLM. Following `// after the stream ends, save the accumulated completion` comment in `llmchat()` add:
```ts
        if (acc.completion || acc.reasoning) {
            try {
                this.sql.updateTurn.run(acc.completion, acc.reasoning, acc.reasoning, turnID) // LLMRAG for completed
            } catch (err: any) {
                // reply.raw has been ended by pipeline(), cannot send to client anymore
                console.error(`SQLite turn result update error: ${err.message}`)
            }
        }
```
If we encountered any error in the insertion above, we can no longer send an SSE error event to the client
as `pipeline()` has ended the `reply` for us. We simply log the error on the back-end harness.

The function `yieldSse()` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. First we define the `SseAccumulator` helper struct. Put both **outside** `llmchat()`:
```ts
type SseAccumulator = {
    completion: string
    reasoning: string
}

async function* yieldSse(
    response: Dispatcher.ResponseData,
    acc: SseAccumulator,
): AsyncGenerator<string> {
    const reader = readline.createInterface({
        input: response.body as any,
        crlfDelay: Infinity,
    })
    
    try {
        let sseEvent: SseEvent = 'Message'

        for await (const line of reader) {
            // SSE events are delimited by "\n\n"
            // new SSE event, default to Message
            if (line === '') { sseEvent = 'Message'; continue }

            // parse SSE line

        }     
    } finally {
        reader.close()
    }
}     
```
In the SSE spec, an empty line signals transition to a new SSE event. If the next line starts with
the text `event`, we're starting a new named event block, otherwise, it's a `data` line, and we
handle (save) it depending on the event it's associated with. OpenAI's `/v1/chat/completions` API
does not utilize this feature of the spec and never sends any `"event"` line. By the SSE spec, when
unspecified, `Message` is the default event name. When we detect an empty line, we reset the event
to the default `Message` event.

Each SSE line is a string; no quotation marks are used to further indicate that it is a string.
OpenAI's `/v1/chat/completions` API further requires that either `[DONE]` or a serialized JSON
object follows a `data:` tag. Replace the comment `// parse SSE line` above with:
```ts
            // parse SSE line
            const splitAt = line.indexOf(':')
            if (splitAt === -1) continue
            // separate out `tag: tagline` from the SSE line
            const tag = line.substring(0, splitAt)
            let tagline = line.substring(splitAt + 1)
            // drop the first leading space (per SSE spec)            
            if (tagline && tagline[0] === ' ') tagline = tagline.substring(1)

            // "tag" can only be "data" or "event"
            if (tag === 'data') {

                // handle data line
                
            } else if (tag === 'event') {
                sseEvent = tagline as SseEvent
            }
```

If the line carries OpenAI's `[DONE]` notification, we simply drop it. The front-end correctly handles SSE stream as specified, without the `[DONE]` notification.
Line carrying non-`Message` SSE event is forwarded verbatim to user and also stored in the database.
Replace `// handle data line` with: 
```ts
                // OpenAI's `/v1/chat/completions` uses "data: [DONE]"
                // to indicate end of stream                   
                if (tagline === '[DONE]') continue

                // multiple data lines can belong to the same event               
                if (sseEvent === 'Message') {

                    // handle Message (default) data line
                    
                } else {
                    // silent passthrough non-Message events, should not happen with 
                    // /v1/chat/completions API; support for other APIs will likely 
                    // require more extensive support for non-Message events.
                    yield `event: ${sseEvent}\ndata: ${tagline}\n\n`
                }
```

If the data line belongs to a `Message` (default) event, we convert it into an `OpenAIResponse`
type, accumulate the token carried by the message into a `completion` variable and yield clean SSE
(key:value) line to the front-end agent. Replace the comment, `// handle Message (default) data line` with:
```ts
                    try {
                        // OpenAI's `/v1/chat/completions` API requires that
                        // a serialized JSON object follows a `data:` tag.                        
                        const openAIResponse: OpenAIResponse = JSON.parse(tagline)
                        // OpenAI defaults to generating only one completion choice 
                        // when the 'n' parameter is not included in OpenAIRequest	
                        const choice = openAIResponse.choices?.[0]
                        const delta = choice?.delta
                        // the following three fields usage should be mutually exclusive
		                // assemble response tokens into full completion
						if (delta?.content) acc.completion += delta.content
                        // some models (e.g., Qwen, Deepseek) stream their reasoning             
                        else if (delta?.reasoning_content) acc.reasoning += delta.reasoning_content
                        else if (delta?.reasoning) acc.reasoning += delta.reasoning  

                        // convey LLM completion stream to client:
                        // yield clean SSE event (key:value line)
                        yield `data: ${tagline}\n\n`				
                    } catch (err: any) {
                        yield `event: error\ndata: ${JSON.stringify(err.message)}\n\n`
                    }
```

We're done with `handlers.ts`.  Save and exit the file.

## Build and test run

:point_right:`TypeScript` is a compiled language, like C/C++ and **unlike** JavaScript and Python, which are an interpreted languages.  This means you **must** run `pnpm build` **each and every time** you made changes to your code, for the changes to show up when you run `node`.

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

The cover back-end spec provides instructions on [Testing `llmChat` API and SSE error handling](llmchat-backend#testing-llmchat-api-and-sse-error-handling).

## References
- [How to stream data over HTTP using Node and Fetch API](https://dev.to/bsorrentino/how-to-stream-data-over-http-using-node-and-fetch-api-4ij2)
- [Node.js stream pipeline](https://nodejs.org/api/stream.html#streampipelinesource-destination)

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, Ryan Chen, and Sugih Jamin | Last updated September 28th, 2026
