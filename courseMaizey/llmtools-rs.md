---
layout: spec
---
# <tt>Rust</tt> with <tt>axum</tt>

### [Cover Page](llmtools)
### [Back-end Page](llmtools-backend)

We assume that your `harnessd` code base has all the code from the previous tutorials.

## <tt>toolbox.rs</tt>

We start by creating a toolbox to hold our tools. Change to your `harnessd` folder and create a
new Rust file, name it `toolbox.rs`: 
```console
server$ cd ~/agentic/harnessd 
server$ vi src/toolbox.rs
```

Put the following `use` imports at the top of the file:
```rs
#![allow(non_snake_case)]
use crate::AppState;
use futures::future::{BoxFuture, FutureExt};
use serde::{Deserialize, Serialize};
use serde_json::{from_str, value::RawValue};
use std::{borrow::Cow, collections::HashMap};

use crate::handlers::OpenAIFunction;
```

The contents of this file can be categorized into four: 
1. the *tool schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object
respresenting a tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays.
Add the full definitions of OpenAI's tool schema to your file: 
```rs
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct OpenAIToolSchema {
    #[serde(rename = "type")]
    type_: String,
    function: OpenAISchemaFunction,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct OpenAISchemaFunction {
    name: String,
    description: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    parameters: Option<OpenAIFunctionParams>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct OpenAIFunctionParams {
    #[serde(rename = "type")]
    type_: String,
    properties: HashMap<String, OpenAIParamProp>, 
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    // if `required` field is missing, default to an empty Vec, 
    // which is then skipped during serialization
    required: Vec<String>, // parameters MUST be in function-signature order
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct OpenAIParamProp {
    #[serde(rename = "type")]
    type_: String,
    description: String,
    #[serde(rename = "enum", skip_serializing_if = "Option::is_none")]
    enum_: Option<Vec<String>>,
}

```

**Weather tool schema**: in this tutorial, we have only one tool resident on the back end,
`get_weather`. Instead of manually instantiating an `OpenAIToolSchema` for each tool, we use Rust's
`serde` crate to create one for us from a JSON schema file. We'll use the `include_str!` macro
to read in the file and feed it directly to `serde::from_str` later when creating a new `Toolbox`.

### Tool/function definition

**Weather tool function**: we implement the `get_weather` tool as a `getWeather()` function that
makes an API call to the free [Open Meteo](https://open-meteo.com) weather service. Add the
following struct definitions to hold Open Meteo's return result. For this tutorial, we're only
interested in the latitude, longitude, and temperature returned by Open Meteo: 
```rs
#[derive(Deserialize)]
struct Current {
    #[serde(rename = "temperature_2m")]
    temp: f64,
}

#[derive(Deserialize)]
struct OMeteoResponse {
    latitude: f64,
    longitude: f64,
    current: Current,
}

```

Here's the definition of the `getWeather()` function:
```rs
pub async fn getWeather(app: &AppState, argv: &[String]) -> Result<Option<String>, String> {
    // Open-Meteo API doc: https://open-meteo.com/en/docs#api_documentation
    let response = app.client
        .get(format!("https://api.open-meteo.com/v1/forecast?latitude={}&longitude={}&current=temperature_2m&temperature_unit=fahrenheit", argv[0], argv[1]))
        .send().await.map_err(|e| e.to_string())?;
    let ometeoResponse: OMeteoResponse = response.json().await.map_err(|e| e.to_string())?;

    Ok(Some(format!("Weather at lat: {}, lon: {} is {}ºF", ometeoResponse.latitude, ometeoResponse.longitude, ometeoResponse.current.temp)))
}

```

### The toolbox

Even though we have only one resident tool in this tutorial, we want a generalized architecture that
can hold multiple tools and invoke the right tool dynamically. To that end, we've chosen to use a
*switch table* (or *jump table* or, more fancily, *service locator registry*) as the data structure
for our tool box. We implement the switch table as a hash map. The "keys" in the hash map are
the names of the tools/functions. Each "value" is a record containing the tool's definition/schema
and a pointer to the function implementing the tool. To advertise a tool to an LLM,
we look up its schema in the switch table and copy it to the request. To invoke a tool called by
the LLM, we look up the tool's function in the switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool` struct, comprising the tool's schema and its function: 
```rs
type ToolFunction = 
    dyn for <'a> Fn(&'a AppState, &'a [String]) -> BoxFuture<'a, Result<Option<String>, String>> + Send + Sync;

pub struct Tool {
    pub(crate) schema: OpenAIToolSchema,
    function: Box<ToolFunction>,
}

```

Now create a switch-table toolbox and populate it with the weather tool. We'll use the
`include_str!` macro to read `get_weather.json` schema file. We then convert the read string to
`OpenAIToolSchema` using `serde::from_str`. The method `schemas()` returns the schemas of all
the tools in the `Toolbox`.
```rs
pub struct Toolbox {
    pub tools: HashMap<String, Tool>,
}

impl Toolbox {
    pub fn new() -> Self {
        let tools = HashMap::from([
            (
                "get_weather".to_string(),
                Tool {
                    schema: from_str(include_str!("../tools/get_weather.json"))
                        .expect("Failed to parse get_weather tool schema"),
                    function: Box::new(|app, argv| {
                        async { getWeather(app, argv).await }.boxed()
                    }),
                },
            ),
        ]);
        Self { tools }
    }

    pub fn schemas(&self) -> Vec<OpenAIToolSchema> {
        self.tools.values().map(|tool| tool.schema.clone()).collect()
    }

    // to invoke the tool
    
}

```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation method. We call this function to run
any tool call we receive from the LLM. It looks up the toolbox for the tool name. 
The return value of a tool is `Result<Option<String>, String>`:
1. if the tool is absent, the function must return `Ok(None)`, `harnessd` relies on seeing this to
   determine whether a called tooll is resident or must be forwarded to the agent front-end.
2. if there was a problem running the tool, the return value must be `Err`, `harnessd` will return the error message to the LLM,
3. if the tool runs to completion, it **must** return a non-empty string, to tell the LLM the outcome, `Ok(Some(result))` and `result` cannot be an empty string.

Put the code **inside** your `Toolbox` struct, replacing the comment, `// to invoke the tool`: 
```rs
    pub async fn invoke(
        &self,
        app: &AppState,
        function: OpenAIFunction,
    ) -> Result<Option<String>, String> {
        let name = function.name.as_deref().unwrap_or_default();
        let Some(tool) = self.tools.get(name) else { return Ok(None); };
    
        let raw_args = function.arguments.as_deref().unwrap_or("{}");
            
        // parses JSON arguments string: stringifies each required argument into args
        let args: HashMap<Cow<'_, str>, &RawValue> = from_str(raw_args)
            .map_err(|err| format!("bad tool arguments JSON: {err}"))?;      
            
        // get args in parameters.required order, they may arrive out of order from the back end
        let argv: Vec<String> = tool.schema.function.parameters
            .as_ref()
            .map(|params| &params.required)
            .into_iter()
            .flatten()
            .map(|label| {
                args.get(label.as_str())
                    .map(|raw_value| {
                        let str_value = raw_value.get();
                            // if it's a JSON string (e.g., '"Paris"'), unquote it into a String.
                            // else if it's a primitive (e.g., '42', 'true') or object/array,
                            // copy the existing raw slice directly without re-formatting.
                            from_str::<Cow<'_, str>>(str_value)
                                .map(|cow| cow.into_owned())
                                .unwrap_or_else(|_| str_value.to_string())
                    })
                    .ok_or_else(|| format!("422 UnprocessableEntity: Missing required argument: '{}'", label))
            })
            .collect::<Result<Vec<String>, String>>()?;
    
        (tool.function)(app, &argv).await
    }

```

That concludes our toolbox definition. Save and exit the file.

## <tt>handlers.rs</tt>

Edit `src/handlers.rs`:
```console
server$ vi src/handlers.rs
```

First modify the `use` imports at the top of the file:
- add `replace` to the `mem` block in `std`:
```rs
use std::{ mem::{replace, take } };
```
- add to the `use sqlx` block, `query_scalar`
- add to the `use serde_json` block:
```rs
    json, 
```
- add to the `use std` block:
```rs
    borrow::Cow,
    collections::HashMap,
```
- then add a new `use` line:
```rs
use crate::toolbox::OpenAIToolSchema;
```
- and below `use crate::AppState;` add:
```rs
use crate::toolbox::{OpenAITCall, OpenAITSchema, TOOLBOX, getWeather, toolInvoke };
```

Next add the following structs for carrying OpenAI tool call messages:
```rs
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct OpenAIFunction {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) arguments: Option<String>,  // arguments are streamed as tokens across deltas
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct OpenAIToolCall {
    pub(crate) id: String,
    #[serde(rename = "type")]
    pub(crate) type_: String, // "function"
    pub(crate) function: OpenAIFunction,
}

```
then add their use to the end of your `Message` struct:
```rs
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<OpenAIToolCall>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>, // must match result with call 
```

Then update the `OpenAIRequest` struct with these new fields:
```rs
    #[serde(skip_serializing, default)]
    pub turnID: Option<i64>,        // NULL/0 or must match tool result with turnID of call
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tools: Option<Box<RawValue>>, // for Option<Vec<OpenAIToolSchema>>,
```

Add the `ToolCallDelta` struct to carry tool argument tokens:
```rs
#[derive(Clone, Deserialize, Default)]
pub struct ToolCallDelta {
    pub index: u32,         // for parallel tool calls
    pub id: Option<String>, // must be echoed as tool_call_id in result message
    pub function: Option<OpenAIFunction>,
}
```
and update `OpenAIDelta` struct to use it:
```rs
    pub tool_calls: Option<Vec<ToolCallDelta>>,
```

### <tt>llmtools<tt>
The underlying request/response handling of `llmtools()` extends that of `llmchat()` to support tool calling. Here's `llmtools()`. Add it at the end of file:
```rs
pub async fn llmtools(
    State(app): State<AppState>,
    ConnectInfo(clientIP): ConnectInfo<SocketAddr>,
    Json(mut openAIRequest): Json<OpenAIRequest>,
) -> Result<Sse<impl Stream<Item = Result<Event, Infallible>>>, (StatusCode, String)> {

    // insert prompt into database or update existing database with tool result

    // save non-resident tools
 
    // convey completion

}    
```

Whereas previously in `llmchat()` we only need to store the incoming prompt to the database as
conversation history, we now need to also update the database with tool result from front-end
agent if the LLM has made any non-resident tool calls. Below the comment, `// insert prompt into database or update existing database with tool result` add:
```rs
    let turnID: i64;
    if let Some(forTurnID) = openAIRequest.turnID && forTurnID > 0 {
        // request carries result(s) for non-resident tool call(s) made at turn turnID, 
        // the turnID was forwarded to the agent along with the non-resident tool call(s) 
        // and is now echoed back along with the result(s)
        turnID = forTurnID;

        // ownership gate: the echoed turnID is client-controlled, so verify it
        // belongs to this appID before any write keys on it
        match query_scalar::<_, String>("SELECT appID FROM turns WHERE turnID = ?")
            .bind(turnID)
            .fetch_optional(&app.rdb).await
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        {
            Some(appID) if appID == openAIRequest.appID => (),
            Some(_) => return Err(logClientErr(&clientIP, StatusCode::FORBIDDEN,
                format!("turn {turnID} does not belong to app {}", openAIRequest.appID))),
            None => return Err(logClientErr(&clientIP, StatusCode::NOT_FOUND,
                format!("unknown turn {turnID}"))),
        }
        
        let messages = from_str::<Vec<Message>>(openAIRequest.messages.get()).unwrap_or_default();
        for msg in messages {
            if msg.role == "tool" {
                let result = msg.content
                    .ok_or_else(|| logClientErr(&clientIP, StatusCode::BAD_REQUEST, "NULL tool result".to_string()))?;
                let callID = msg.tool_call_id
                    .ok_or_else(|| logClientErr(&clientIP, StatusCode::BAD_REQUEST, "Missing tool call id".to_string()))?;
                query("UPDATE calls SET result = ? WHERE id = ? AND turnID = ?")
                    .bind(&result).bind(&callID).bind(turnID)
                    .execute(&app.wdb).await
                    .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            }
        }
    } else {
        // a new prompt, not carrying any tool call result
        turnID = query("INSERT INTO turns (appID, prompt) VALUES (?, ?)")
            .bind(&openAIRequest.appID)
            .bind(&openAIRequest.messages.get().as_bytes())
            .execute(&app.wdb).await
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
            .last_insert_rowid();
    }
```
The front-end agent echoes both the `turnID` and the per-message `ToolCallID` when posting tool
result. The harness looks up the `appID` the echoed turn belongs to and matches it against the
`appID` of the request. The prepared statement's `ToolCallID` is also checked against those of the
`turnID` on record.

When inserting each message into the database, store the client's tools also, put the following lines below the comment, `// save non-resident tools`: 
```rs
    let agentTools = upsertAgentTools(&app, &openAIRequest.appID, openAIRequest.tools.as_ref())
        .await
        .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut history = retrieveHistory(&app, &openAIRequest.appID)
        .await
        .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let mut allTools = app.toolbox.schemas();
    allTools.extend(agentTools);
    openAIRequest.tools = Some(
        to_raw_value(&allTools)
            .map_err(|e| logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to serialize context: {}", e)))?
    );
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
   return `[]`, which is not an error,
4. if the agent's existing row contains `SQL NULL`, returns an empty array.

Here's `upsertAgentTools()`. Add it to the **top-level** of your `handlers.rs` file:
```rs
async fn upsertAgentTools(
    app: &AppState,
    appID: &str,
    tools: Option<&Box<RawValue>>,
) -> Result<Vec<OpenAIToolSchema>, sqlx::Error> {
    // REQUIREMENT 1: "tools != None, UPSERT the current tool set"
    if let Some(toolsRaw) = tools {
        let toolsJson = toolsRaw.get();
        let agentTools: Vec<OpenAIToolSchema> = from_str(toolsJson).unwrap_or_default();

        // upsert current tool set (maybe [], used to clear tools)
        query("INSERT INTO tools (appID, schemas)
            VALUES (?, ?)
            ON CONFLICT (appID) DO UPDATE SET
                schemas = excluded.schemas,
                timestamp = unixepoch()"
        )
        .bind(appID)
        // REQUIREMENT 2: "map [] to NULL (stale marker), see REQ 4.2 below"
        .bind((!agentTools.is_empty()).then_some(toolsJson))
        .execute(&app.wdb).await?;

        // returns current set of tools (maybe [], to clear tools)
        return Ok(agentTools);
    }

    // REQUIREMENT 3: "if (tools == None), return the existing row."
    let row: Option<String> = query_scalar(
        "SELECT schemas FROM tools WHERE appID = ?",
    ).bind(appID).fetch_optional(&app.rdb).await?;

    // REQUIREMENT 4: "Returns [] if appID has never registered."
    // 1. If the row doesn't exist (`fetch_optional` returns `None`), `unwrap_or_default()` yields `[]`.
    // 2. If the row exists but `schemas` is NULL (`Some((None,))`), `unwrap_or_default()` yields `[]`.
    // 3. Otherwise, it parses the JSON string back into a `Vec<OpenAIToolSchema>`.
    Ok(row.and_then(|schemas| from_str(&schemas).ok()).unwrap_or_default())
}
```
### <code>retrieveHistory()</code>

We next update `retrieveHistory()` from `llmchat()` to also retrieve tool calls and
their results. First add a new `Call` type right below the `Turn` type, **outside** `retrieveHistory()`, to hold retrieved row from the `calls` table. We also implement the `From` trait to extract an `OpenAIToolCall` type from
from a `Call` type.
```rs
#[derive(FromRow)]
struct Call {
    turnID:    i64,
    id:        String,
    name:      String,
    arguments: String,
    result:    Option<String>,
}

impl From<&mut Call> for OpenAIToolCall {
    fn from(call: &mut Call) -> Self {
        OpenAIToolCall {
            id: call.id.clone(),
            type_: "function".to_string(),
            function: OpenAIFunction {
                name: Some(take(&mut call.name)),
                arguments: Some(take( &mut call.arguments))
            },
        }
    }
}
```

**Inside** `retrieveHistory()`, after retrieving the turns belonging to `appID` from the `turns` table, we retrieve all the calls made by the LLM on behalf of `appID`. Add these lines before reconstructing history:
```rs
    let mut calls = query_as::<_, Call>(
        "SELECT turnID, id, name, arguments, result FROM calls
         WHERE turnID IN (SELECT turnID FROM turns WHERE appID = ?)
         ORDER BY turnID ASC, idx ASC",
    )
    .bind(appID)
    .fetch_all(&app.rdb)
    .await?;
    let mut calls_end_idx = 0usize;
```

All the calls made by the LLM on behalf of the `appID` retrieved above are put in one single array.
While looping through each turn/row of `appID`'s conversation, we need to demarcate the calls made
within the current turn so that we can reconstruct the turn with its prompt, completion, tool
call(s) and result(s). Within each round of the `for` loop on the retrieved `turns`, after the current turn's
prompt has been pushed to history, demarcate the call/result history of the turn:
```rs
        let calls_start_idx = calls_end_idx;
        while calls_end_idx < calls.len() && calls[calls_end_idx].turnID == turn.turnID {
            calls_end_idx += 1;
        }
```

If there were call(s) made, reconstruct the turn's call/result history:
```rs
        if calls_end_idx > calls_start_idx {
            let turnCalls = &mut calls[calls_start_idx..calls_end_idx];
            
            let mut toolCalls  = Vec::<OpenAIToolCall>::with_capacity(turnCalls.len());
            let mut toolResults = Vec::<Message>::with_capacity(turnCalls.len());

            for call in turnCalls.iter_mut() {
                // extract tool calls and tool results and
                // push them into their respective arrays
                
                toolCalls.push(call.into());

                if let Some(result) = take(&mut call.result) {
                    toolResults.push(Message {
                        role: "tool".to_string(),
                        content: Some(result),
                        tool_calls: None,
                        tool_call_id: Some(take(& mut call.id)),
                    });
                }
            }

            // push assistant message declaring the tool calls (FIRST, by API)
            // collect tool call reasoning if present
            history.push(Message {
                role: "assistant".to_string(),
                content: turn.reasoning.clone(),
                tool_calls: Some(toolCalls),
                tool_call_id: None,
            });
            // then append tool results to history
            history.extend(toolResults);

        } 

        // if let Some(completion) ...
```
Keep the rest of the `retrieveHistory()` code as indicated by the comment `// if let Some(completion) ...`.
The `Message` struct created to hold the completion,
plus reasoning, content must further account for the two new, tool-call related fields:
```rs
            history.push(Message {
                role: "assistant".to_string(),
                content: Some(content),
                tool_calls: None,           // add this line
                tool_call_id: None,         // and this line
            });
```

We will update the rest of `llmtools()` for tool call but first we update its helper function `yieldSse()` to accommodate tool call.

### <code>yieldSse()</code>

Add a new property to the `SseAccumulator` type used by `yieldSse()`:
```rs
    parallelCalls: HashMap<u32, OpenAIToolCall>,
```
and update its `new()` associated factory function accordingly:
```rs
            parallelCalls: HashMap::with_capacity(4),
```

Inside `yieldSse()`, if the `sseEvent` is `Message`, after accumulating `content` or `reasoning` token, add tool-call token accumulation, **inside** the `if let Some(choice) = openAIResponse.choices.first()` block:
```rs
                                if let Some(toolCalls) = &choice.delta.tool_calls {
                                    for toolCall in toolCalls { assembleToolCall(&mut acc.parallelCalls, toolCall); }
                                }
```

### <code>assembleToolCall()</code>

Here is the definition of `assembleToolCall()`. Put it at the top-level of your `handlers.rs` file, **outside** any function:
```rs
fn assembleToolCall(parallelCalls: &mut HashMap<u32, OpenAIToolCall>, delta: &ToolCallDelta) {
    // look for call in array; if not found, allocate a new entry
    let call = parallelCalls.entry(delta.index).or_default();

    // new entry
    if call.id.is_empty() {
        // sometimes the call ID arrives in a later delta, just store it
        if let Some(id) = &delta.id {
            call.id = id.clone();
        }
        // ensure OpenAI API required type field is set to the required string "function"
        call.type_ = "function".to_string();
    }

    if let Some(function) = &delta.function {
        // populate call with function name
        // allow for this to also be in later deltas
        if let Some(name) = &function.name {
            call.function.name.get_or_insert_with(|| name.clone());
        }
        // accumulate arguments across deltas
        if let Some(arguments) = &function.arguments {
            call.function.arguments
                .get_or_insert_with(|| String::with_capacity(4096))
                .push_str(&arguments);
        }
    }
}

```

### Convey completion

We now put the rest of `llmchat()` in a stream and update it to handle tool call. Back in
`llmtools()`, below the comment, `//convey completion`, **inside** `llmtools`, add these lines:
```rs
    Ok(Sse::new(stream! {
        let mut sendNewPrompt = true;
        let sseAcc = Arc::new(Mutex::new(SseAccumulator::new()));

        while sendNewPrompt {
            sendNewPrompt = false;
            let replacement = SseAccumulator::new();

            openAIRequest.messages = match to_raw_value(&history) {
                Ok(val) => val,
                Err(e) => {
                    let err_tuple = logClientErr(&clientIP, StatusCode::INTERNAL_SERVER_ERROR, format!("Failed to serialize history: {}", e));
                    yield Ok(Event::default().event("error").data(err_tuple.1));
                    return;
                }
            };

            let response = match routePrompt(&app, &clientIP, &openAIRequest).await {
                Ok(r) => r,
                Err((_, msg)) => { yield Ok(Event::default().event("error").data(msg)); return; }
            };

            // accumulate completion or tool call (and reasoning) tokens and forward token stream to front-end agent
            let sseStream = yieldSse(response, Arc::clone(&sseAcc));
            pin!(sseStream);
            while let Some(event) = sseStream.next().await {
                yield Ok(event);
            }
            let acc = replace(&mut *sseAcc.lock().unwrap(), replacement);

            // stream ended
            if !acc.parallelCalls.is_empty() {
                // there's a tool call!

                for (idx, call) in &acc.parallelCalls {
                    // save tool call to db
                    if let Err(err) = query("INSERT INTO calls (turnID, id, idx, name, arguments) VALUES (?, ?, ?, ?, ?)")
                        .bind(Some(turnID))
                        .bind(&call.id)
                        .bind(*idx as i64)
                        .bind(&call.function.name)
                        .bind(&call.function.arguments)
                        .execute(&app.wdb).await
                    { yield Ok(Event::default().event("error").data(err.to_string())); return; }
                }

                // save any reasoning associated with tool call
                let reasoning: Cow<str> = match (acc.completion.is_empty(), acc.reasoning.is_empty()) {
                    (true, true) => Cow::Borrowed(""),
                    (false, true) => Cow::Borrowed(&acc.completion),
                    (true, false) => Cow::Borrowed(&acc.reasoning),
                    (false, false) => Cow::Owned(format!("{}{}", acc.completion, acc.reasoning)),
                };
                if !reasoning.is_empty() {
                    if let Err(err) = query("UPDATE turns SET reasoning = COALESCE(reasoning || ' ', '') || ? WHERE turnID = ?")
                        .bind(&reasoning).bind(Some(turnID))
                        .execute(&app.wdb).await
                    { yield Ok(Event::default().event("error").data(err.to_string())); return; }
                }

                // handle tool call

            } else {
                // there's no tool call
                if !acc.completion.is_empty() || !acc.reasoning.is_empty() {
                    // save the accumulated completion
                    if let Err(err) = query(
                        "UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?")
                        .bind(&acc.completion).bind(&acc.reasoning).bind(&acc.reasoning)
                        .bind(Some(turnID))
                        .execute(&app.wdb).await
                    { yield Ok(Event::default().event("error").data(err.to_string())); }
                }
            }
        }
    }))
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
1. if a tool is not resident, `invoke()` **must* return `Ok(None)`
2. if the tool is resident but had an execution error, `invoke()` returns, `Err` (`String`), and 
3. if the tool runs to completion, its returned result **must** be a **non-empty** string, which
   `invoke()` passes on as `Ok(Some(String))`. 

Non-resident tools are forwarded to the front end, which has its own equivalent `invoke()`
mechanism. If the tool is also not found on the front end, the agent returns an error message
telling the LLM that the tool doesn't exist and to proceed completing the prompt without the tool
(see the front-end implementation). Put the following below the comment, `// handle tool call!`: 
```rs
                sendNewPrompt = true; // assume only resident tool calls
                // **opportunistically** prepare request to be posted
                // to LLM with resident tool result(s)
                let assistantMsg = Message {
                    role: "assistant".to_string(),
                    content: Some(acc.reasoning),
                    tool_calls: Some(acc.parallelCalls.values().cloned().collect()),
                    tool_call_id: None,
                };
                history.push(assistantMsg);

                // make the tool calls!
                let mut agentToolCalls = Vec::new();
                for call in acc.parallelCalls.values() {
                    // invoke individual tool call
                    let result = match app.toolbox.invoke(&app, call.function.clone()).await {
                        Ok(None) => {
                            // tool non-resident, need to forward to front-end agent
                            agentToolCalls.push(json!({
                                "id": call.id,
                                "function": {"name": call.function.name, "arguments": call.function.arguments}
                            }));
                            sendNewPrompt = false;
                            continue;
                        }
                        Ok(Some(toolResult)) if !toolResult.is_empty() => toolResult,
                        Err(toolErr) => toolErr,
                        _ => { 
                            yield Ok(Event::default().event("error").data(format!("{}: invalid toolResult: cannot be null or an empty string.", call.function.name.as_deref().unwrap_or("unknown tool"))));
                            return; 
                        }
                    };

                    // save resident tool call result or error
                    // turnID guard makes client spoofing impossible, predicated upon
                    // the LLM provider not reusing a call id within one turn
                    if let Err(err) = query("UPDATE calls SET result = ? WHERE id = ? AND turnID = ?")
                        .bind(&result).bind(&call.id).bind(Some(turnID))
                        .execute(&app.wdb).await
                    { yield Ok(Event::default().event("error").data(err.to_string())); return; }
                                                       // failed saving resident call results

                    // if only resident tool calls so far . . .
                    if sendNewPrompt {
                        // **opportunistically** prepare this resident tool result
                        // and append it to the request to be posted to LLM
                        let toolMsg = Message {
                            role: "tool".to_string(),
                            content: Some(result),
                            tool_calls: None,
                            tool_call_id: Some(call.id.clone())
                        };
                        history.push(toolMsg);
                    }
                }

                if !sendNewPrompt {
                    // Some tools were non-resident, forward to front-end agent, along
                    // with the current turn's turnID. Earlier we stored resident tool
                    // results in db, they just stay there for now. All **opportunistic**
                    // work to prepare posting response to LLM wasted, oh well.
                    //
                    // At some point, the agent will post non-resident tool results, tagged with the
                    // turnID of the current turn. At that point, we look up current turn's resident
                    // tool results and append them to the incoming request before posting it to the
                    // LLM. 
                    yield Ok(Event::default().event("tool_calls").data(json!({"turnID": turnID, "calls": agentToolCalls}).to_string()));
                }
                // else: all tools resident — **opportunistic** work paid off.
                // loop continues and sends resident tool results, with the current turnID
```

And we're done with `handlers.rs`! Save and exit the file.

## <tt>main.rs</tt>

Edit `src/main.rs`:
```console
server$ vi src/main.rs
```

Add to the top of the file, below `user runners::LlmRunners`:
```rs
use toolbox::Toolbox;

mod toolbox;
```

Add a `toolbox` field to the `AppState` struct definition to make it available to all
handlers:
```rs
    toolbox: Arc<Toolbox>,   
```

In the `main()` function, instantiate a new `Toolbox` and assign it to this field when instantiating `AppState`:
```rs
        toolbox: Arc::new(Toolbox::new()),
```

Now find the `router = Router::new()` instantiation in the `main()` function and add this route right
after the route for `/llmchat`:
```rs
        .route("/llmtools", post(handlers::llmtools))
```

In the `initDB()` function, add the following pragma to the `wdb` write connection to enforce
the foreign key deletion rules:
```rs
                .pragma("foreign_keys", "ON")
```

We're done with `main.rs`.  Save and exit the file.

## Build and test run

To build your server:
```console
server$ cargo build --release
```

As before, it will take some time to download and build all the 3rd-party crates. Be patient.

<details markdown="1">
  <summary>Linking error with <tt>cargo build</tt>?</summary>

  When running `cargo build --release`, if you see:
  ```bash
  error: linking with cc failed: exit status: 1
  note: collect2: fatal error: ld terminated with signal 9 [Killed]
  ```
  below a long list of object files, try running `cargo build --release` **again**. It usually works the second time around, when it will have less remaining linking to do. If the error persisted, please talk to the teaching staff.
</details><br/>

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python, which is an interpreted language.  This means you **must** run `cargo build` **each and every time** you made changes to your code, for the changes to show up in your executable.

To run your server:
```console
server$ sudo ./harnessd
# Hit ^C to end the test
```

:warning:**Now return to the back-end cover page to complete a [TODO item](llmtools-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmtools` API"
section. **You must complete ithe TODO to get full credit for this tutorial.**

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated October 25th, 2026
