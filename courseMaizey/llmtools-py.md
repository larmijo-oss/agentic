---
layout: spec
render_with_liquid: false
<!-- requires Jekyll 4.0, GitHub Pages is using 3.10.0 https://pages.github.com/versions.json
protect double curly braces from Liquid, whole document {% raw %} {% endraw %} -->
---
# <tt>Python</tt> with <tt>Starlette</tt>

### [Cover Page](llmtools)
### [Back-end Page](llmtools-backend)

We assume that your `harnessd` code base has all the code from the previous tutorials.

## <tt>toolbox.py</tt>

We start by creating a toolbox to hold our tools. Change to your `harnessd` folder and create a
new Python file, name it `toolbox.py`:
```console
server$ cd ~/agentic/harnessd
server$ vi toolbox.py
```

Put the following imports at the top of the file:
```py
import asyncio
from collections.abc import Awaitable, Callable
from http import HTTPStatus
import httpx
import msgspec
from msgspec import Struct, json
import pkgutil
from starlette.datastructures import State
import time

import main
from handlers import OpenAIFunction
```

The contents of this file can be categorized into four: 
1. the *tool schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object respresenting a
tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays. Add the full
definitions of OpenAI's tool schema to your file: 
```py
class OpenAIParamProp(Struct, omit_defaults=True):
    type:        str
    description: str
    enum:        list[str] | None = None

class OpenAIFunctionParams(Struct, omit_defaults=True):
    type:       str
    properties: dict[str, OpenAIParamProp]
    required:   list[str] | None = None      # parameters MUST be in function-signature order

class OpenAISchemaFunction(Struct, omit_defaults=True):
    name:        str
    description: str
    parameters:  OpenAIFunctionParams | None = None

class OpenAIToolSchema(Struct, omit_defaults=True):
    type: str
    function: OpenAISchemaFunction

```

**Weather tool schema**: in this tutorial, we have only one tool resident on the back end,
`get_weather`. Instead of manually instantiating an `OpenAIToolSchema` for each tool, we use
Python's `pkgutil` module to read a JSON schema file into a string and then we decode the JSON
string into `OpenAIToolSchema` using the `msgspec` module.

To load the weather tool's schema, add the following line at the
top-level of your `toolbox.py` file:
```py
WEATHER_JSON = pkgutil.get_data(__name__, "tools/get_weather.json").decode("utf-8")
```

### Tool/function definition

**Weather tool function**: we implement the `get_weather` tool as a `getWeather()` function that
makes an API call to the free [Open Meteo](https://open-meteo.com) weather service. Add the
following class definitions to hold Open Meteo's return result. For this tutorial, we're only
interested in the latitude, longitude, and temperature returned by Open Meteo: 
```py
class Current(Struct):
    temperature_2m: float = 0.0

class OMeteoResponse(Struct):
    latitude: float
    longitude: float
    current: Current
```
Here's the definition of the `getWeather()` function:
```py
async def getWeather(app: State, argv: list[str]) -> tuple[str | None, str | None]:
    # Open-Meteo API doc: https://open-meteo.com/en/docs#api_documentation
    try:
        response = await app.client.get(
            url=f"https://api.open-meteo.com/v1/forecast?latitude={argv[0]}&longitude={argv[1]}&current=temperature_2m&temperature_unit=fahrenheit",
            timeout=5.0
        )
        if response.status_code != HTTPStatus.OK:
            return None, f"Open-meteo response: {response.status_code}"

        ometeoResponse = json.decode(response.content, type=OMeteoResponse)
        return f"Weather at lat: {ometeoResponse.latitude}, lon: {ometeoResponse.longitude} is {ometeoResponse.current.temperature_2m}ºF", None
    except Exception as err:
        return None, f"Cannot connect to Open Meteo: {err}"
```

### The toolbox

Even though we have only one resident tool in this tutorial, we want a generalized architecture that
can hold multiple tools and invoke the right tool dynamically. To that end, we've chosen to use a
*switch table* (or *jump table* or, more fancily, *service locator registry*) as the data structure
for our tool box. We implement the switch table as a dictionary. The "keys" in the dictionary are
the names of the tools/functions. Each "value" is a record containing the tool's definition/schema
and the function implementing the tool. To advertise a tool to an LLM,
we look up its schema in the switch table and copy it to the request. To invoke a tool called by
the LLM in its response, we look up the tool's function in the switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool` class, comprising the tool's schema and function: 
```py
type ToolFunction = Callable[[State, list[str]], Awaitable[tuple[str | None, str | None]]]

class Tool:
    __slots__ = ("schema", "function")
    def __init__(self, schema: OpenAIToolSchema, function: ToolFunction):
        self.schema = schema
        self.function = function
```

Now create a switch-table toolbox and populate it with the weather tool. We use the `msgspec` module to convert the string read using the `pkgutil` module into `OpenAIToolSchema`. The method `schemas()` returns the schemas of all the tools in the `Toolbox`: 
```py
class Toolbox:
    def __init__(self):
        self.tools: dict[str, Tool] = {
            "get_weather": Tool(json.decode(WEATHER_JSON, type=OpenAIToolSchema), getWeather),
        }

    def schemas(self) -> list[OpenAIToolSchema]:
        return [tool.schema for tool in self.tools.values()]

    # to invoke the tool
    
```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation function. We call this function to run
any tool call we receive from the LLM. It looks up the toolbox for the tool name. 
The return value of a tool is a tuple: `[Result, Error]`, both of which can be either
a string or `None`:
1. if the tool is absent, the function must return `[None, None]`, `harnessd` relies on seeing the
   double `None`s to determine whether a called tooll is resident or must be forwarded to the agent
   front-end.
2. if there was a problem running the tool, the return value must be `[_, error_msg]` (`_` here simply means "don't care, whatever"); if there's an error message, `harnessd` prioritizes returning the error message to the LLM,
3. if the tool runs to completion, it **must** return a non-empty string, to tell the LLM the outcome, `[result_string, None]`.

Put the code
**inside** your `Toolbox` class, replacing the comment, `# to invoke the tool`:
```py
    async def invoke(self, app: State, function: OpenAIFunction) -> tuple[str | None, str | None]:
        if not function.name: return (None, None)
        tool = self.tools.get(function.name)
        if tool is None:
            return None, None
        try:
            # parses JSON arguments string: stringifies each required argument into args
            args = json.decode(function.arguments or '{}')
        except Exception as err:
            return None, f"bad tool arguments JSON: {err}"
            
        # get args in parameters.required order, they may arrive out of order from the back end
        params = tool.schema.function.parameters
        required = (params.required if params else []) or []
        argv = []
                
        for label in required:
            value = args.get(label)
            if value is None:
                return None, f"422 UnprocessableEntity: Missing required argument '{label}'"
            argv.append(value if isinstance(value, str) else str(value))
            
        return await tool.function(app, argv)
```

That concludes our toolbox definition. Save and exit the file.

## <tt>handlers.py</tt>

Edit `handlers.py`:
```console
server$ vi handlers.py
```

First add the following classes for carrying OpenAI tool call messages:
```py
class OpenAIFunction(Struct, omit_defaults=True):
    name:      str | None = None
    arguments: str | None = None    # arguments are streamed as tokens across deltas

# kw_only=True stops type check complaining about ordering of fields with default values
class OpenAIToolCall(Struct, kw_only=True):
    id:       str
    type:     str = "function"    
    function: OpenAIFunction
```
then add their use to the end of your `Message` class:
```py
    tool_calls: list[OpenAIToolCall] | None = None
    tool_call_id: str | None = None    # must match result with call
```

Then update the `OpenAIRequest` class definition to allow for optional fields to precede required ones
by adding `kw_only=True`:
```py
class OpenAIRequest(Struct, omit_defaults=True, kw_only=True):
```
and add these new fields:
```py
    turnID:   int | UnsetType = UNSET       # NULL/0 or must match tool result with turnID of call
    tools: Raw | UnsetType = UNSET          # for list[OpenAIToolSchema]     
```

Add the `ToolCallDelta` class to carry tool argument tokens:
```py
class ToolCallDelta(Struct, kw_only=True):
    index: int = 0         # for parallel tool calls
    id: str | None = None  # must be echoed as tool_call_id in result message
    function: OpenAIFunction | None = None
    
```
and update `OpenAIDelta` class to use it:
```py
    tool_calls:        list[ToolCallDelta] | None = None
```

### <tt>llmtools<tt>
The underlying request/response handling of `llmtools()` extends that of `llmchat()` to support tool calling. Here's `llmtools()`. Add it at the end of file:
```py
async def llmtools(request: Request):

    clientIP = request.client.host if request.client else "Unknown"
    try:
        openAIRequest = json.decode(await request.body(), type=OpenAIRequest)
    except DecodeError as err:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, f"Invalid JSON body: {err}")

    rwdb: aiosqlite.Connection = request.app.state.rwdb
    toolbox = request.app.state.toolbox

    # insert prompt into database or update existing database with tool result

    # save non-resident tools
 
    # convey completion

    # send the SSE stream to agent  
    return EventSourceResponse(_conveyCompletion())
```

Whereas previously in `llmchat()` we only need to store the incoming prompt to the database as
conversation history, we now need to also update the database with tool result from front-end
agent if the LLM has made any non-resident tool calls. Below the comment, `# insert prompt into database or update existing database with tool result` add:
```py
    try:
        if openAIRequest.turnID is not UNSET and openAIRequest.turnID > 0:
            # request carries result(s) for non-resident tool call(s) made at turn turnID,
            # the turnID was forwarded to the agent along with the non-resident tool call(s)
            # and is now echoed back along with the result(s)
            turnID = openAIRequest.turnID

            # ownership gate: the echoed turnID is client-controlled, so verify it
            # belongs to this appID before any write keys on it
            row = (await rwdb.execute(
                "SELECT appID FROM turns WHERE turnID = ?", (turnID,),
            )).fetchone()
            if row is None:
                return _logClientErr(clientIP, HTTPStatus.NOT_FOUND, f"unknown turn {turnID}")
            if row[0] != openAIRequest.appID:
                return _logClientErr(clientIP, HTTPStatus.FORBIDDEN,
                    f"turn {turnID} does not belong to app {openAIRequest.appID}")
            
            messages = json.decode(openAIRequest.messages, type=list[Message])
            for msg in messages:
                if msg.role == "tool" and msg.tool_call_id:
                    await rwdb.execute(
                        "UPDATE calls SET result = ? WHERE id = ? AND turnID = ?",
                        (msg.content, msg.tool_call_id, turnID),    # both content and tool_call_id must be valid for the LLM
                    )
        else:
            # a new prompt, not carrying any tool call result
            turnID = (await rwdb.execute(
                "INSERT INTO turns (appID, prompt) VALUES (?, ?)",
                (openAIRequest.appID, openAIRequest.messages),
            )).lastrowid
    except Exception as e:
        return _logServerErr(clientIP, str(e))
```
The front-end agent echoes both the `turnID` and the per-message `ToolCallID` when posting tool
result. The harness looks up the `appID` the echoed turn belongs to and matches it against the
`appID` of the request. The prepared statement's `ToolCallID` is also checked against those of the
`turnID` on record.

When inserting each message into the database, store the client's tools also, put the following lines below the comment, `# save non-resident tools`: 
```py
    agentTools = await _upsertAgentTools(rwdb, openAIRequest.appID, openAIRequest.tools)

    history = await _retrieveHistory(rwdb, openAIRequest.appID)

    openAIRequest.tools = Raw(json.encode(toolbox.schemas() + agentTools))
```
The code:
1. saves non-resident (front-end agent's) tools (see also `_upsertAgentTools()` below for special
   handling of non-resident tools, 
2. retrieve history to reconstruct conversation context---the history includes the newly inserted
   prompt or tool result above, 
3. replace the `messages` array of the incoming `openAIRequest` with the retrieve history, and
4. if there are any resident and/or non-resident tools, insert both into the `tools` field of
   `openAIRequest`.

### <code>_upsertAgentTools()</code>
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
here are the four **requirements** that `_upsertAgentTools()` must satisfy:
1. if `OpenAIRequest.tools` is not `JSON NULL`, "upsert" (update if exists, insert otherwise) the
   tool set into the `tools` table,
2. if `OpenAIRequest.tools` is empty `[]`, but not `JSON NULL`, upsert `SQL NULL` into the `tools`
   table,
3. if `OpenAIRequest.tools` is `JSON NULL`, returns the agent's existing row, if one exists, else
   return `[]`, which is not an error,
4. if the agent's existing row contains `SQL NULL`, returns an empty array.

Here's `_upsertAgentTools()`. Add it to the **top-level** of your `handlers.py` file:
```py
from toolbox import OpenAIToolSchema    # workaround circular import

async def _upsertAgentTools(rwdb: aiosqlite.Connection, appID: str, tools: Raw | UnsetType) -> list[OpenAIToolSchema]:
    # REQUIREMENT 1: "tools != None, UPSERT the current tool set"
    if tools is not UNSET:
        # REQUIREMENT 2: "map [] to NULL (stale marker), see REQ 4.2 below"    
        agentTools: list[OpenAIToolSchema] | None = json.decode(tools, type=list[OpenAIToolSchema] | None )

        # upsert current tool set (maybe [], used to clear tools)
        await rwdb.execute(
            """
            INSERT INTO tools (appID, schemas) 
            VALUES (?, ?)
            ON CONFLICT (appID) DO UPDATE SET 
                schemas = excluded.schemas,
                timestamp = unixepoch()
            """,
            (appID, tools),
        )
        # returns current set of tools (maybe [], to clear tools)        
        return agentTools

    # REQUIREMENT 3: "if (tools == None), return the existing row."            
    row = await (await rwdb.execute("SELECT schemas FROM tools WHERE appID = ?", (appID,))).fetchone()

    # REQUIREMENT 4: "Returns [] if appID has never registered."
    if not row or row[0] is None:
        # 1. If the row doesn't exist, returns `[]`.
        # 2. If the row exists but `schemas` is NULL, returns `[]`.
        return []
    try:
        # 3. Otherwise, it parses the JSON string back into an `OpenAIToolSchema[]`.    
        return json.decode(row[0], type=list[OpenAIToolSchema])
    except Exception:
        return []
```

### <code>_retrieveHistory()</code>

We next update `_retrieveHistory()` from `llmchat()` to also retrieve tool calls and
their results. First add a new `Call` type right below the `Turn` type, **outside** `_retrieveHistory()`, to hold retrieved row from the `calls` table:
```py
class Call(Struct):
    turnID:    int
    id:        str
    name:      str
    arguments: str
    result:    str | None
```
**Inside** `_retrieveHistory()`, after retrieving the turns belonging to `appID` from the `turns` table, we retrieve all the calls made by the LLM on behalf of `appID`. Add these lines after the
block selecting all turns by `appID`, before reconstructing history:
```py
    async with rwdb.execute(
        "SELECT turnID, id, name, arguments, result FROM calls"
        " WHERE turnID IN (SELECT turnID FROM turns WHERE appID = ?)"
        " ORDER BY turnID ASC, idx ASC",
        (appID,)
    ) as cur:
        calls = [Call(*row) for row in await cur.fetchall()]

    calls_end_idx = 0
```

All the calls made by the LLM on behalf of the `appID` retrieved above are put in one single array.
While looping through each turn/row of `appID`'s conversation, we need to demarcate the calls made
within the current turn so that we can reconstruct the turn with its prompt, completion, tool
call(s) and result(s). Within each round of the `for` loop on the retrieved `turns`, after the current turn's
prompt has been pushed to history, demarcate the call/result history of the turn:
```py
        calls_start_idx = calls_end_idx
        while calls_end_idx < len(calls) and calls[calls_end_idx].turnID == turn.turnID:
            calls_end_idx += 1
```

If there were call(s) made, reconstruct the turn's call/result history:
```py
        if calls_end_idx > calls_start_idx:
            turnCalls = calls[calls_start_idx:calls_end_idx]
        
            #if turnCalls:
            # if there are any tool calls: extract the calls of this turn 
            # into a tool calls array.  
            toolCalls = [OpenAIToolCall(id=call.id, function=OpenAIFunction(name=call.name, arguments=call.arguments)) for call in turnCalls]

            # push assistant message declaring the tool calls into history (FIRST, by API)
            # collect tool call reasoning if present
            history.append(Message(role="assistant", content=turn.reasoning or "", tool_calls=toolCalls))

            # then extract tool results and append them to history
            for call in turnCalls:
                if call.result is not None:
                    history.append(Message(role="tool", content=call.result, tool_call_id=call.id))

        # if turn.completion:
```
Keep the rest of the `_retrieveHistory()` code as indicated by the comment `# if turn.completion:`.


We will update the rest of `llmtools()` for tool call but first we update its two helper functions `routePrompt()` and `yieldSse()` to accommodate tool call. 

### <code>_routePrompt()</code>

The only change needed of `_routePrompt()` is to strip `turnID`, in addition to stripping `appID`, from the incoming `openAIRequest` before forwarding it to the LLM. Replace the line, `requestBody = structs.replace(openAIRequest, appID = UNSET)` with:
```py
    requestBody = structs.replace(openAIRequest, appID = UNSET, turnID = UNSET)
```

### <code>_yieldSse()</code>

Add a new property to the `SseAccumulator` type used by `yieldSse()`, along with a method to clear the type:
```py
    parallelCalls: dict[int, OpenAIToolCall] = field(default_factory=dict) 

    def clear(self):
        self.reasoning.clear()
        self.tokens.clear()
        self.parallelCalls.clear() # retains capacity   
```

Inside `_yieldSse()`, if the `sseEvent` is `Message`, after accumulating `content` or `reasoning` token,
add tool-call token accumulation, **inside** the `if openAIResponse.choices:` block:
```py
                            if delta.tool_calls:
                                for toolCall in delta.tool_calls:
                                    _assembleToolCall(acc.parallelCalls, toolCall)
```

### <code>_assembleToolCall()</code>

Here is the definition of `_assembleToolCall()`. Put it at the top-level of your `handlers.py` file, **outside** any function:
```py
def _assembleToolCall(parallelCalls: dict[int, OpenAIToolCall], delta: ToolCallDelta) -> None:
    # look for call in array; if not found, allocate a new entry
    call = parallelCalls.get(delta.index)
    if call is None:
        # new entry
        call = OpenAIToolCall(id=delta.id or "", function=OpenAIFunction())
        parallelCalls[delta.index] = call

    if delta.id and not call.id:
        # sometimes the call ID arrives in a later delta, just store it
        call.id = delta.id

    if delta.function is not None:
        if delta.function.name and not call.function.name:
            # populate call with function name
            # allow for this to also be in later deltas
            call.function.name = delta.function.name
        
        if delta.function.arguments:
            # accumulate arguments across deltas.
            call.function.arguments = (call.function.arguments or "") + delta.function.arguments

```

### <code>_conveyCompletion()</code>

We now put the rest of `llmchat()` in a generator function, `_conveyCompletion()` and update it to
handle tool call. Back in `llmtools()`, below the comment, `# convey completion`, **inside** `llmtools`, put the definition of `_conveyCompletion()`:
```py
    async def _conveyCompletion() -> AsyncGenerator[dict[str, str], None]:
        sendNewPrompt = True
        acc = SseAccumulator()

        while sendNewPrompt:
            sendNewPrompt = False

            openAIRequest.messages = Raw(json.encode(history))        

            response = await _routePrompt(request, openAIRequest) # body)
            if response is None:
                yield {"event": "error", "data": json.encode("All available LLM providers are rate limited or offline.").decode()}
                return

            # accumulate completion or tool call (and reasoning) tokens and forward token stream to front-end agent
            acc.clear()
            async for event in _yieldSse(response, acc):
                yield event

            # stream ended
            completion = "".join(acc.tokens)
            reasoning = "".join(acc.reasoning)
            if acc.parallelCalls:
                # there's a tool call!
                try:
                    for idx, call in acc.parallelCalls.items():
                        # save tool call to db
                        await rwdb.execute(
                            "INSERT INTO calls (turnID, id, idx, name, arguments) VALUES (?, ?, ?, ?, ?)",
                            (turnID, call.id, idx, call.function.name or "", call.function.arguments or ""),
                        )

                    # save any reasoning associated with tool call
                    if not acc.tokens:
                        reasoning = "".join(acc.reasoning)
                    elif not acc.reasoning:
                        reasoning = "".join(acc.tokens)
                    else:
                        reasoning = "".join(acc.tokens) + "".join(acc.reasoning)                        
                    if reasoning:
                        await rwdb.execute(
                            "UPDATE turns SET reasoning = COALESCE(reasoning || ' ', '') || ? WHERE turnID = ?",
                            (reasoning, turnID),
                        )
                except Exception as e:
                    yield {"event": "error", "data": json.encode(str(e)).decode()}
                    return

                # handle tool call

            else:
                # there's no tool call
                if completion or reasoning:
                    try:
                        # save the accumulated completion
                        await rwdb.execute(
                            "UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?",
                            (completion, reasoning, reasoning, turnID),
                        )                                            
                    except Exception as e:
                        yield {"event": "error", "data": json.encode(str(e)).decode()}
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
1. if a tool is not resident, `invoke()` **must* return `None, None`
2. if the tool is resident but had an execution error, `invoke()` returns, `_, "error message"` (here `_` means "don't care, whatever", most likely it will be `None`), and 
3. if the tool runs to completion, its returned result **must** be a **non-empty** string, which
   `invoke()` passes on as `"result", None`. 

Non-resident tools are forwarded to the front end, which has its own equivalent `invoke()`
mechanism. If the tool is also not found on the front end, the agent returns an error message
telling the LLM that the tool doesn't exist and to proceed completing the prompt without the tool
(see the front-end implementation). Put the following below the comment, `# handle tool call!`: 
```py
                sendNewPrompt = True # assume only resident tool calls
                # **opportunistically** prepare request to be posted
                # to LLM with resident tool result(s) 
                toolCalls = list(acc.parallelCalls.values())
                assistantMsg = Message(role="assistant", content=reasoning, tool_calls=toolCalls)
                history.append(assistantMsg)

                # make the tool calls!
                agentToolCalls = []
                for call in acc.parallelCalls.values():
                    # invoke individual tool call
                    toolResult, toolErr = await toolbox.invoke(request.app.state, call.function)
                    if toolResult is None and toolErr is None:
                        # tool non-resident, need to forward to front-end agent
                        agentToolCalls.append({"id": call.id, "function": {"name": call.function.name, "arguments": call.function.arguments}})
                        sendNewPrompt = False
                        continue

                    result = toolErr if toolErr is not None else toolResult
                    if not result:
                        yield {"event": "error", "data": f'"{call.function.name}: invalid toolResult: cannot be null or an empty string."'}                        
                        return
                        
                    try:
                        # save resident tool call result or error
                        # turnID guard makes client spoofing impossible, predicated upon
                        # the LLM provider not reusing a call id within one turn
                        await rwdb.execute(
                            "UPDATE calls SET result = ? WHERE id = ? AND turnID = ?",
                            (result, call.id, turnID),
                        )                        
                    except Exception as e:
                        yield {"event": "error", "data": json.encode(str(e)).decode()}
                        return

                    # if only resident tool calls so far . . .
                    if sendNewPrompt:
                        # **opportunistically** prepare this resident tool result
                        # and append it to the request to be posted to LLM
                        toolMsg = Message(role="tool", content=result, tool_call_id=call.id)
                        history.append(toolMsg)
                        
                if not sendNewPrompt:
                    # Some tools were non-resident, forward to front-end agent, along
                    # with the current turn's turnID. Earlier we stored resident tool 
                    # results in db, they just stay there for now. All **opportunistic** 
                    # work to prepare posting response to LLM wasted, oh well.
                    # 
                    # At some point, the agent will post non-resident tool results, tagged with the
                    # turnID of the current turn. At that time, we look up current turn's resident
                    # tool results and append them to the incoming request before posting it to the
                    # LLM. 
                    yield {"event": "tool_calls", "data": json.encode({"turnID": turnID, "calls":
                    agentToolCalls}).decode()}

                # else: all resident — **opportunistic** work paid off.
                # loop continues and sends resident tool results, with the current turnID

```

And we're done with `handlers.py`! Save and exit the file.

## <tt>main.py</tt>

Edit `main.py`:
```console
server$ vi main.py
```

Add to the `import` block at the top of the file:
```py
from toolbox import Toolbox
```

Instantiate a new `Toolbox` and assign it to `app.state` to make it available to all handlers.
Add after the line `app.state.runners = LlmRunners()`:
```py
app.state.toolbox = Toolbox()
```

Now find the `routes` array and add this route right
after the route for `/llmchat`:
```py
    Route('/llmtools', handlers.llmtools, methods=['POST']),
```

In the `lifespan()` function, add the following pragma to the `rwdb` database connection to enforce
the foreign key deletion rules:
```py
        PRAGMA foreign_keys = ON;    
```

We're done with `main.py`.  Save and exit the file.

## Test run

To test run your server, launch it from the command line:
```console
server$ sudo su
# You are now root, note the command-line prompt changed from '$' or '%' to '#'.
# You can do a lot of harm with all of root's privileges, so be very careful what you do.
server# source .venv/bin/activate
(chattterd) ubuntu@server:/home/ubuntu/agentic/harnessd# granian --host 0.0.0.0 --port 443 --interface asgi --ssl-certificate /home/ubuntu/agentic/harnessd.crt --ssl-keyfile /home/ubuntu/agentic/harnessd.key --access-log --workers-kill-timeout 1 main:server
# Hit ^C to end the test
(chattterd) ubuntu@server:/home/ubuntu/agentic/harnessd# exit
# So that you're no longer root.
server$
```

:warning:**Now return to the back-end cover page to complete a [TODO item](llmtools-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmtools` API"
section. **You must complete ithe TODO to get full credit for this tutorial.**

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated October 25th, 2026
