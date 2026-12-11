---
layout: spec
---
# <tt>TypeScript</tt> with <tt>Express</tt>

### [Cover Page](llmtools)
### [Back-end Page](llmtools-backend)

We assume that your `harnessd` code base has accumulated code up to at least the `llmChat`
back end.

## <tt>toolbox.ts</tt>

We start by creating a toolbox to hold our tools. Change to your `harnessd` folder and create a
new TypeScript file, name it `toolbox.ts`:
```console
server$ cd ~/agentic/harnessd
server$ vi toolbox.ts
```

Put the following import at the top of the file:
```ts
import HttpStatus from "http-status-codes"
import { request } from 'undici'
import { z as zod } from 'zod'

import type { FastifyHttp2Instance } from './main.js'
import { type OpenAIFunction } from './handlers.js'
```

The contents of this file can be categorized into four: 
1. the *tool schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object respresenting a
tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays. We will 
again be using Zod to parse incoming messages to ensure that they
conform to the OpenAI Chat Completions API. First add the full
nested definitions of OpenAI's tool schema as nested Zod objects to your file. Then use
Zod's `infer<T>` to extract the `OpenAIToolSchema` TypeScript type encoded in corresponding
Zod object:
```ts
export const RawToolSchema = zod.object({
    type: zod.literal("function"),
    function: zod.object({
        name: zod.string(),
        description: zod.string(),
        parameters: zod.object({
            type: zod.string(),
            properties: zod.record(
                zod.string(),
                zod.object({
                    type: zod.string(),
                    description: zod.string(),
                    enum: zod.array(zod.string()).optional()
                })
            ),
            required: zod.array(zod.string()).optional() // parameters MUST be in function-signature order
        }).optional()
    })
})
export type OpenAIToolSchema = zod.infer<typeof RawToolSchema>

```

**Weather tool schema**: in this tutorial, we have only one tool resident on the back end,
`get_weather`. Instead of manually instantiating an `OpenAIToolSchema` for each tool, we read in
(`import`) the JSON object directly from the schema file---JSON is native JavaScript Object Notation
after all. Add the following line at the top-level of your `toolbox.ts` file: 
```ts
import WEATHER_SCHEMA from './tools/get_weather.json' with { type: 'json' }

```

### Tool/function definition

**Weather tool function**: we implement the `get_weather` tool as a `getWeather()` function that
makes an API call to the free [Open Meteo](https://open-meteo.com) weather service. Add the
following nested object definition to hold Open Meteo's return result. For this tutorial, we're only
interested in the latitude, longitude, and temperature returned by Open Meteo: 
```ts
type OMeteoResponse = {
    latitude: number
    longitude: number
    current: {
        temperature_2m: number
    }
}

```
Here's the definition of the `getWeather()` function:
```ts
export async function getWeather(app: FastifyHttp2Instance, argv: string[]): Promise<[string?, string?]> {
    // Open-Meteo API doc: https://open-meteo.com/en/docs#api_documentation
    let response
    try {
        response = await request(`https://api.open-meteo.com/v1/forecast?latitude=${argv[0]}&longitude=${argv[1]}&current=temperature_2m&temperature_unit=fahrenheit`, {
            method: "GET", signal: AbortSignal.timeout(5000),
        })
        if (response.statusCode !== HttpStatus.OK) {
            return [undefined, `Open-meteo: ${response.statusCode}: ${response.statusText}`]
        }
    } catch (error) {
        return [undefined, "Cannot connect to Open Meteo"]
    }
    const ometeoResponse = await response.body.json() as OMeteoResponse

    return [`Weather at latitude ${ometeoResponse.latitude} and longitude ${ometeoResponse.longitude} is ${ometeoResponse.current.temperature_2m}ºF`, undefined]
}

```

### The toolbox

Even though we have only one resident tool in this tutorial, we want a generalized architecture that
can hold multiple tools and invoke the right tool dynamically. To that end, we've chosen to use a
*switch table* (or *jump table* or, more fancily, *service locator registry*) as the data structure
for our tool box. We implement the switch table as a map. The "keys" in the map are the names of the
tools/functions. Each "value" is an object containing the tool's definition/schema and the function
implementing the tool. To advertise a tool to an LLM, we look up its schema in the switch table and
copy it to the request. To invoke a tool called by the LLM in its response, we look up the tool's
function in the switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool` object, comprising the tool's schema and function:
```ts
type ToolFunction = (app: FastifyHttp2Instance, args: string[]) => Promise<[string?, string?]>

type Tool = {
    schema:   OpenAIToolSchema
    function: ToolFunction
}

```

Now create a switch-table toolbox and populate it with the weather tool, which schema we read in earlier:
```ts
export class Toolbox {
    readonly tools: Map<string, Tool>

    constructor() {
        this.tools = new Map<string, Tool>([
            ["get_weather", { schema: WEATHER_SCHEMA as OpenAIToolSchema, function: getWeather }],
            //["ollama_cli",  { schema: OLLAMACLI_SCHEMA as OpenAIToolSchema, function: ollamaCli  }],
        ])
    }

    schemas(): OpenAIToolSchema[] {
        return [...this.tools.values()].map(tool => tool.schema)
    }

    // to invoke the tool
    
}
```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation function. We call this function to run any
tool call we receive from the LLM. It looks up the toolbox for the tool name.
The return value of a tool is a tuple: `[Result, Error]`, both of which are optional
strings:
1. if the tool is absent, the function must return `[undefined, undefined]`, `harnessd` relies on seeing the
   double `undefined`s to determine whether a called tooll is resident or must be forwarded to the agent
   front-end. Note that the values must be `undefined`, not `null`.
2. if there was a problem running the tool, the return value must be `[_, error_msg]` (`_` here simply means "don't care, whatever"); if there's an error message, `harnessd` prioritizes returning the error message to the LLM,
3. if the tool runs to completion, it **must** return a non-empty string, to tell the LLM the outcome, `(result_string, undefined)`.

Put the code
**inside** your `Toolbox` class, replacing the comment, `// to invoke the tool`:
```ts
    async invoke(app: FastifyHttp2Instance, fn: OpenAIFunction): Promise<[string?, string?]> {
        if (!fn.name) return [undefined, undefined]
        const tool = this.tools.get(fn.name)
        if (!tool) return [undefined, undefined]
    
        let args: Record<string, unknown>
        try {
            // parses JSON arguments string: stringifies each required argument into args
            args = JSON.parse(fn.arguments ?? '{}')
        } catch (err: any) {
            return [undefined, `bad tool arguments JSON: ${err.message}`]
        }

        try {
            // get args in parameters.required order, they may arrive out of order from the back end
            const argv = (tool.schema.function.parameters?.required ?? [])
                .map(label => {
                    const value = args[label]
                    if (value == null) {
                        throw new Error(`422 UnprocessableEntity: Missing required argument '${label}'`)
                    }                
                    return typeof value === 'string' ? value : (value == null ? '' : String(value)) // retains 0 and 'false'
                })
            return tool.function(app, argv)
        } catch (err: any) {
            return [undefined, err.message]
        }        
    }
```

That concludes our toolbox definition. Save and exit the file.

## <tt>handlers.ts</tt>

Edit `handlers.ts`:
```console
server$ vi handlers.ts
```

Add this `import` to the import block at the top of the file:
```ts
import { type OpenAIToolSchema, RawToolSchema } from './toolbox.js'
```

Next add the following Zod and inferred TypeScript objects for carrying OpenAI tool call messages:
```ts
const RawFunction = zod.object({
    name: zod.string().nullish(),
    arguments: zod.string().nullish() // arguments are streamed as tokens across deltas
})
export type OpenAIFunction = zod.infer<typeof RawFunction>

const RawToolCall = zod.object({
    id: zod.string(),
    type: zod.literal("function"),
    function: RawFunction
})
export type OpenAIToolCall = zod.infer<typeof RawToolCall>
```
then add their use to the end of Zod object `RawMessage`:
```ts
    tool_calls: zod.array(RawToolCall).nullish(),
    tool_call_id: zod.string().nullish() // must match result with call 
```
Chain the call to Zod objects' `refine()` method to the `RawMessage`.
In the `refine()` method, we enforce the rule that if `role` is `"tool"`, 
the `tool_call_id` field is required. Follow this by chaining the call to Zod object's
`transform()` method, to enforce the rule that if `role` is `"assistant"` and 
there's a tool call, the `content` field must be `undefined`:
```ts
.refine(msg => !(msg.role === 'tool' && !msg.tool_call_id), {
    message: "tool_call_id is explicitly required when role is 'tool'",
    path: ["tool_call_id"]
})
.transform(msg => {
    // Cross-field strict API rule
    if (msg.role === 'assistant' && msg.tool_calls && msg.tool_calls.length > 0) {
        msg.content = undefined
    }
    return msg
})

```
Keep the extraction of `Message` from `RawMessage` unchanged---also for `OpenAIRequest` and
`OpenAIResponse` below.

Then update the `RawRequest` Zod object with these new properties:
```ts
    turnID: zod.number().nullish(),     // NULL/0 or must match tool result with turnID of call
    tools: zod.array(RawToolSchema).nullish(),
```

Add the `ToolCallDelta` object to carry tool argument tokens:
```ts
type ToolCallDelta = {
    index: number
    id: string | null
    function?: Partial<OpenAIFunction> | null
}
```
and update the anonymous object assigned to the `delta` property of the `OpenAIResponse` object to
use it: 
```ts
            tool_calls?: ToolCallDelta[] | null         
```

### <code>llmtools()</code>
The underlying request/response handling of `llmtools()` extends that of `llmchat()` to support tool calling. Here's `llmtools()`. Add it at the end of file:
```ts
export const llmtools: Http2RouteHandler = async function (request, reply) {
    const rawRequest = RawRequest.safeParse(request.body);
    if (!rawRequest.success) {
        return logErr(request, reply, HttpStatus.BAD_REQUEST, rawRequest.error.message);
    }
    const openAIRequest = rawRequest.data as OpenAIRequest;
    
    // insert prompt into database or update existing database with tool result

    // save non-resident tools
 
    // prepare reply to send to client

    // convey completion

    // start the pipeline to send the SSE stream to agent
    try {
        await pipeline(Readable.from(conveyCompletion()), reply.raw)
    } catch (err: any) {
        if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE' && !reply.raw.writableEnded) {
            request.log.error(`llmTools Pipeline Error: ${err.message}`)
            reply.raw.destroy(err)
        }
    }
}
```

Whereas previously in `llmchat()` we only need to store the incoming prompt to the database as
conversation history, we now need to also update the database with tool result from front-end
agent if the LLM has made any non-resident tool calls. Below the comment, `// insert prompt into database or update existing database with tool result` add:
```ts
    let turnID = 0
    try {
        if (openAIRequest.turnID != null && openAIRequest.turnID > 0) {
            // request carries result(s) for non-resident tool call(s) made at turn turnID, 
            // the turnID was forwarded to the agent along with the non-resident tool call(s) 
            // and is now echoed back along with the result(s)
            turnID = openAIRequest.turnID
            
            // ownership gate: the echoed turnID is client-controlled, so verify it
            // belongs to this appID before any write keys on it
            const row = this.sql.selectTurnAppID.get(turnID) as { appID: string } | undefined
            if (row === undefined)
                return logErr(request, reply, HttpStatus.NOT_FOUND, `unknown turn ${turnID}`)
            if (row.appID !== openAIRequest.appID)
                return logErr(request, reply, HttpStatus.FORBIDDEN,
                    `turn ${turnID} does not belong to app ${openAIRequest.appID}`)
            
            for (const msg of openAIRequest.messages) {
                if (msg.role === 'tool') {
                    //console.log("**RESULT**: ", JSON.stringify(openAIRequest, null, 2))
                    this.sql.updateCall.run(msg.content ?? null, msg.tool_call_id, turnID)    // convert Zod's undefined to SQL null
                }
            }
        } else {
            // a new prompt, not carrying any tool call result
            turnID = Number(this.sql.insertTurn.run(openAIRequest.appID, JSON.stringify(openAIRequest.messages)).lastInsertRowid)
        }
    } catch (err: any) {
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, err.message)
    }
```
The front-end agent echoes both the `turnID` and the per-message `ToolCallID` when posting tool
result. The harness looks up the `appID` the echoed turn belongs to and matches it against the
`appID` of the request. The prepared statement's `ToolCallID` is also checked against those of the
`turnID` on record.

When inserting each message into the database, store the client's tools also, put the following lines below the comment, `// save non-resident tools`: 
```ts
    let agentTools: OpenAIToolSchema[]
    agentTools = upsertAgentTools(this.sql, openAIRequest.appID, openAIRequest.tools)

    openAIRequest.messages = retrieveHistory(this.sql, openAIRequest.appID)

    openAIRequest.tools = [...this.toolbox.schemas(), ...agentTools]
```
The code:
1. saves non-resident (front-end agent's) tools (see also `upsertAgentTools()` below for special
   handling of non-resident tools, 
2. retrieve history to reconstruct conversation context---the history includes the newly inserted
   prompt or tool result above, 
3. replace the `messages` array of the incoming `openAIRequest` with the retrieve history, and
4. if there are any resident and/or non-resident tools, insert both into the `tools` field of
   `openAIRequest`.

### <code>upsertAgentTools()</code>
When inserting agent's front-end (non-resident) tools, we want to keep only the agent's current tool
set, including clearing of any previous tools that are no longer available. If the incoming
`OpenAIRequest` carries a tool set in its `tools` field, insert it into the `tools` database on the
row corresponding to the `appID` of the request, *replacing* the current content. The `tools` field
can carry an empty array, `[]`, which will *replace* the current content of the agent's row
with `SQL NULL`. An
agent can thus use an empty array to clear its tool set.
If the `appID` currently has no entry in the `tools` database, a new one will be added to hold
its tool set. If the `tools` field of the incoming `OpenAIRequest` is `JSON NULL`, *no changes*
is made to the `tools` table entry of the `appID`. An agent that doesn't send any tools in
its `OpenAIRequest` continues
to use the current tool set. This way, the agent does not need to send its tools with every turn of a multi-turn conversation. An agent can also continue to use the tool set from a previous
conversation without uploading it again. When retrieving from the `tools` table, if an agent does
not have an entry or if its tool set is empty (`SQL NULL`), we return an empty array. An agent 
not having inserted any tools into the `tools` table is thus not an error condition. In summary,
here are the four **requirements** that `upsertAgentTools()` must satisfy:
1. if `OpenAIRequest.tools` is not `JSON NULL`, "upsert" (update if exists, insert otherwise) the
   tool set into the `tools` table,
2. if `OpenAIRequest.tools` is empty `[]`, but not `JSON NULL`, upsert `SQL NULL` into the `tools`
   table,
3. if `OpenAIRequest.tools` is `JSON NULL`, returns the agent's existing row, if one exists, else
   return `undefined`, which is not an error,
4. if the agent's existing row contains `SQL NULL`, returns an empty array.

Here's `upsertAgentTools()`. Add it to the **top-level** of your `handlers.ts` file:
```ts
function upsertAgentTools(sql: FastifyHttp2Instance['sql'], appID: string, tools: OpenAIToolSchema[] | null | undefined): OpenAIToolSchema[] {
    // REQUIREMENT 1: "tools != None, UPSERT the current tool set"
    if (tools) {
        // REQUIREMENT 2: "map [] to NULL (stale marker), see REQ 4.2 below"        
        const toolSchemas = tools.length > 0 ? JSON.stringify(tools) : null

        // upsert current tool set (maybe [], used to clear tools)       
        sql.upsertTools.run(appID, toolSchemas)

        // returns current set of tools (maybe [], to clear tools)        
        return tools
    }

    // REQUIREMENT 3: "if (tools == None), return the existing row, 
    // if one exists, else set row to undefined, which will return `[]` 
    const row = sql.selectTools.get(appID) as { schemas: string | null } | undefined

    // REQUIREMENT 4: "Returns [] if appID has never registered."
    // 1. If the row doesn't exist, returns `[]`.
    // 2. If the row exists but `schemas` is NULL, returns `[]`.
    if (!row || row.schemas === null) return []
    // 3. Otherwise, it parses the JSON string back into an `OpenAIToolSchema[]`.    
    try { return JSON.parse(row.schemas) as OpenAIToolSchema[] } catch { return [] }
}

```

### <code>retrieveHistory()</code>

We next update `retrieveHistory()` from `llmchat()` to also retrieve tool calls and
their results. First add a new `Call` type right below the `Turn` type, **outside** `retrieveHistory()`, to hold retrieved row from the `calls` table:
```ts
type Call = { turnID: number; id: string; name: string; arguments: string; result: string | null }
```
**Inside** `retrieveHistory()`, after retrieving the turns belonging to `appID` from the `turns` table, we retrieve all the calls made by the LLM on behalf of `appID`. Add these lines after the
`selectTurns` line, before reconstructing history:
```ts
    const calls = sql.selectCalls.all(appID) as Call[]
    let calls_end_idx = 0
```

All the calls made by the LLM on behalf of the `appID` retrieved above are put in one single array.
While looping through each turn/row of `appID`'s conversation, we need to demarcate the calls made
within the current turn so that we can reconstruct the turn with its prompt, completion, tool
call(s) and result(s). Within each round of the `for` loop on the retrieved `turns`, after the current turn's
prompt has been pushed to history, demarcate the call/result history of the turn:
```ts
        const calls_start_idx = calls_end_idx 
        while (calls_end_idx < calls.length && calls[calls_end_idx]?.turnID === turn.turnID) calls_end_idx++
```

If there were call(s) made, reconstruct the turn's call/result history:
```ts
        if (calls_end_idx > calls_start_idx) {
            const turnCalls = calls.slice(calls_start_idx, calls_end_idx)
                   
            const toolCalls: OpenAIToolCall[] = turnCalls.map(call => ({ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments } }))

            // push assistant message declaring the tool calls into history (FIRST, by API)
            // collect tool call reasoning if present
            history.push({ role: 'assistant', content: turn.reasoning || undefined, tool_calls: toolCalls })

            // then extract tool results and append them to history
            for (const call of turnCalls) {
                if (call.result != null) history.push({
                    role: 'tool', content: call.result, tool_call_id: call.id
                })
            }
        } 

        // if (turn.completion) ...
```
Keep the rest of the `retrieveHistory()` code as indicated by the comment `// if (turn.completion) ...`.

Back in `llmtools()`, below the comment, `// prepare reply to send to client`, add these lines:
```ts
    reply.hijack()  // tell Fastify to hand over payload serialization,
                    // connection lifecycle, timer management, and connection termination
    reply.raw.setHeader('Content-Type', 'text/event-stream')
```

We will update the rest of `llmtools()` for tool call but first we update its two helper functions `routePrompt()` and `yieldSse()` to accommodate tool call. 

### <code>routePrompt()</code>

The only change needed of `routePrompt()` is to strip `turnID`, in addition to stripping `appID`, from the incoming `openAIRequest` before forwarding it to the LLM. Replace the line, `const { appID, ...requestBody } = openAIRequest` with:
```ts
    const { appID, turnID, ...requestBody } = openAIRequest
```

### <code>yieldSse()</code>

Add a new property to the `SseAccumulator` type used by `yieldSse()`:
```ts
    parallelCalls: Map<number, OpenAIToolCall>    
```

Inside `yieldSse()`, if the `sseEvent` is `Message`, after accumulating `content` or `reasoning` token, add tool-call token accumulation:
```ts
                        if (delta?.tool_calls) {
                            for (const toolCall of delta.tool_calls) assembleToolCall(acc.parallelCalls, toolCall)
                        }
```

We need to account for the new `SseAccumulator` property in the instantiation of `SseAccumulator` in `llmchat()` even if it's not used in that function. In `llmchat()`, replace the line, `const acc: SseAccumulator = { completion: '', reasoning: '' }` with:
```ts
        const acc: SseAccumulator = { completion: '', reasoning: '', parallelCalls: new Map() }
```

### <code>assembleToolCall()</code>

Here is the definition of `assembleToolCall()`. Put it at the top-level of your `handlers.ts` file, **outside** any function:
```ts
function assembleToolCall(parallelCalls: Map<number, OpenAIToolCall>, delta: ToolCallDelta) {
    // look for call in array; if not found, allocate a new entry
    let call = parallelCalls.get(delta.index)
    
    // new entry        
    if (!call) {
        // ensure OpenAI API required type field is set to the required string "function"
        call = { id: delta.id || '', type: 'function' , function: { name: '', arguments: '' } }
        parallelCalls.set(delta.index, call)
    }
    // sometimes the call ID arrives in a later delta, just store it    
    call.id ||= delta.id || ''

    // populate call with the function name
    // allow for this to also be in later deltas
    call.function.name ||= delta.function?.name || ''
    // accumulate arguments across deltas
    delta.function?.arguments && (call.function.arguments += delta.function.arguments)
}

```

### <code>conveyCompletion()</code>

We now put the rest of `llmchat()` in a generator function, `conveyCompletion()` and update it to
handle tool call. Back in `llmtools()`, below the comment, `// convey completion`, **inside** `llmtools`, put the definition of `conveyCompletion()`:
```ts
    const app = this;
    async function* conveyCompletion(): AsyncGenerator<string> {
        let sendNewPrompt = true
        const acc: SseAccumulator = { completion: '', reasoning: '', parallelCalls: new Map() }

        while (sendNewPrompt) {
            sendNewPrompt = false

            const response = await routePrompt(app, request, reply, openAIRequest)
            if (response === null) return

            // accumulate completion or tool call (and reasoning) tokens and forward token stream to front-end agent
            yield* yieldSse(response, acc)

            // stream ended
            if (acc.parallelCalls.size > 0) {
                // there's tool call!
                try {
                    // save tool call to db
                    for (const [idx, call] of acc.parallelCalls) {                                         
                        app.sql.insertCall.run(turnID, call.id, idx, call.function.name, call.function.arguments)
                    }
                    
                    // save any reasoning associated with tool call
                    const reasoning = !acc.completion 
                      ? acc.reasoning 
                      : !acc.reasoning 
                        ? acc.completion 
                        : acc.completion + acc.reasoning;
                    if (reasoning) app.sql.updateReasoning.run(acc.reasoning, turnID)
                    
                } catch (err: any) {
                    yield `event: error\ndata: ${JSON.stringify(err.message)}\n\n`
                    return
                }
             
                // handle tool call

            } else {
                // there's no tool call
                if (acc.completion || acc.reasoning) try {
                    // save the accumulated completion
                    app.sql.updateTurn.run(acc.completion, acc.reasoning, acc.reasoning, turnID)
                } catch (err: any) {
                    yield `event: error\ndata: ${JSON.stringify(err.message)}\n\n`
                }             
            }
        }
    }
```

We handle calls to resident and non-resident tools differently. Each resident tool result is stored
in the database when they become available. If all calls in a turn are to resident tools only, the
results are sent back to the LLM as a new request when all calls have completed (lines 7 and 8 in
the [llmTools Architecture](https://reactive.eecs.umich.edu/asns/llmtools-backend#tool-calling-workflow) diagram.

If there were one or more non-resident tool calls (line 3) in a turn, they must be forwarded to the
front-end agent (line 4), tagged with the current turn's `turnID`. The agent accumulates its tool
call results and send them as one new request to `harnessd` (line 5), appropriately tagged with the
forwarded `turnID`. Meanwhile, the resident tool call results sits in `harnessd`'s database waiting
to be forwarded back to the LLM. When the results from the agent arrive, they will be forwarded
together with the resident tool call results (of the same `turnID`) as one new request to the LLM
(line 6).

The `Toolbox` type has a method called `invoke()`. The three possible outcomes of calling `invoke()` on a tool are, in order of precedence:
1. if a tool is not resident, `invoke()` **must* return `[undefined, undefined]`
2. if the tool is resident but had an execution error, `invoke()` returns, `[_, "error message"]` (here `_` means "don't care, whatever", most likely it will be `null`), and 
3. if the tool runs to completion, its returned result **must** be a **non-empty** string, which
   `invoke()` passes on as `["result", null]`. 

Non-resident tools are forwarded to the front end, which has its own equivalent `invoke()`
mechanism. If the tool is also not found on the front end, the agent returns an error message
telling the LLM that the tool doesn't exist and to proceed completing the prompt without the tool
(see the front-end implementation). Put the following below the comment, `// handle tool call!`: 
```ts
                sendNewPrompt = true // assume only resident tool calls
                // **opportunistically** prepare request to be posted
                // to LLM with resident tool result(s)
                const toolCalls: OpenAIToolCall[] = [...acc.parallelCalls.values()]
                const assistantMsg: Message = { role: 'assistant', content: acc.reasoning || undefined, tool_calls: toolCalls }
                openAIRequest.messages.push(assistantMsg)

                // make the tool calls!
                const agentToolCalls: OpenAIToolCall[] = []
                for (const call of acc.parallelCalls.values()) {
                    // invoke individual tool call                    
                    const [toolResult, toolErr] = await app.toolbox.invoke(app, call.function)
                    if (toolResult === undefined && toolErr === undefined) {
                        // tool non-resident, need to forward to front-end agent
                        agentToolCalls.push({
                            id: call.id,
                            type: 'function',
                            function: {
                                name: call.function.name,
                                arguments: call.function.arguments
                            }
                        })
                        sendNewPrompt = false
                        continue
                    }

                    const result = toolErr ?? toolResult ?? undefined
                    if (!result) { // neither null, undefined, nor empty string
                        yield `event: error\ndata: ${JSON.stringify(`${call.function.name}: invalid toolResult: cannot be null or an empty string.`)}\n\n`
                        return                        
                    }
                    try {
                        // save resident tool call result or error
                        // turnID guard makes client spoofing impossible, predicated upon
                        // the LLM provider not reusing a call id within one turn
                        app.sql.updateCall.run(result, call.id, turnID)
                    } catch (err: any) {
                        yield `event: error\ndata: ${JSON.stringify(err.message)}\n\n`
                        return
                    }

                    // if only resident tool calls so far . . .                  
                    if (sendNewPrompt) {
                        // **opportunistically** prepare this resident tool result
                        // and append it to the request to be posted to LLM
                        openAIRequest.messages.push({ role: 'tool', content: result, tool_call_id: call.id })
                    }
                }
                if (!sendNewPrompt) {
                    // Some tools were non-resident, forward to front-end agent, along
                    // with the current turn's turnID. Earlier we stored resident tool 
                    // results in db, they just stay there for now. All **opportunistic** 
                    // work to prepare posting response to LLM wasted, oh well.
                    // 
                    // At some point, the agent will post non-resident tool results, tagged with the
                    // turnID of the current turn. At that point, we look up current turn's resident
                    // tool results and append them to the incoming request before posting it to the
                    // LLM. 
                    yield `event: tool_calls\ndata: ${JSON.stringify({turnID: turnID, calls:
                    agentToolCalls})}\n\n`
                }
                // else: all tools resident — **opportunistic** work paid off.
                // loop continues and sends resident tool results, with the current turnID
                acc.reasoning = ''; acc.completion = ''; acc.parallelCalls.clear()

```

And we're done with `handlers.ts`! Save and exit the file.

## <tt>main.ts</tt>

Edit `main.ts`:
```console
server$ vi main.ts
```

Add to the `import` block at the top of the file:
```ts
import { Toolbox } from './toolbox.js'
```

In your `FastifyInstance` interface augmentation, add the following property after `runners: LlmRunners`:
```ts
        toolbox: Toolbox
```
Instantiate a new `Toolbox` and attach it to the `Fastify` instance to make it available
to all route handlers. Add the following line below `.decorate('runners', new LlmRunners()`:
```ts
        .decorate('toolbox', new Toolbox())
```

Now find the initialization of `app` and add this route right
after the route for `/llmchat`:
```ts
        .post('/llmtools', handlers.llmtools)
```

We need to prepare additional SQL statements to manage tool call storage in the database. In the
`initDB()` function, first add the following pragma to the `rwdb` database connection
to enforce the foreign key deletion rules: 
```ts
        PRAGMA foreign_keys = ON;
```
Then validate and byte-compile some additional SQL statement(s) and add them to the `sqlStatements` variable:
```ts
        selectTools: rwdb.prepare(`SELECT schemas FROM tools WHERE appID = ?`),
        upsertTools: rwdb.prepare(
            `INSERT INTO tools (appID, schemas) 
            VALUES (?, ?)
            ON CONFLICT (appID) DO UPDATE SET 
                schemas = excluded.schemas,
                timestamp = unixepoch()`
        ),
        insertCall: rwdb.prepare(
            `INSERT INTO calls (turnID, id, idx, name, arguments) VALUES (?, ?, ?, ?, ?)`
        ),
        selectCalls: rwdb.prepare(
            `SELECT turnID, id, name, arguments, result FROM calls
             WHERE turnID IN (SELECT turnID FROM turns WHERE appID = ?)
             ORDER BY turnID ASC, idx ASC`
        ),
        updateCall: rwdb.prepare(
            `UPDATE calls SET result = ? WHERE id = ? AND turnID = ?`
        ),
        selectTurnAppID: rwdb.prepare(
            `SELECT appID FROM turns WHERE turnID = ?`
        ),        
        updateReasoning: rwdb.prepare(
            `UPDATE turns SET reasoning = COALESCE(reasoning || ' ', '') || ? WHERE turnID = ?`
        ),

```

We're done with `main.ts`.  Save and exit the file.

## Build and test run

:point_right:`TypeScript` is a compiled language, like C/C++ and **unlike** JavaScript and Python, which are an interpreted languages.  This means you **must** run `pnpm build` **each and every time** you made changes to your code, for the changes to show up when you run `node`.

To build your server, transpile TypeScript into JavaScript:
```console
server$ pnpm build
```

To run your server:
```console
server$ sudo node main.js
# Hit ^C to end the test
```

:warning:**Now return to the back-end cover page to complete a [TODO item](llmtools-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmtools` API"
section. **You must complete ithe TODO to get full credit for this tutorial.**

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated October 25th, 2026
