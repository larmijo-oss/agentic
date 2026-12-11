---
layout: spec
---
# <tt>Go</tt> with <tt>Echo</tt>

### [Cover Page](llmtools)
### [Back-end Page](llmtools-backend)

We assume that your `harnessd` code base has all the code from the previous tutorials.

## <tt>toolbox.go</tt>

We start by creating a toolbox to hold our tools. Change to your `harnessd` folder and create a
new Go file, name it `toolbox.go`:
```console
server$ cd ~/agentic/harnessd
server$ vi toolbox.go
```

Put the following `import()` block at the top of the file:
```go
package main

import (
   	_ "embed"
    "fmt"
    "net/http"
    "time"

	"github.com/goccy/go-json"    
)

```

The contents of this file can be categorized into four:
1. the *tool/function schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object respresenting a
tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays. Add the full nested definition of OpenAI's tool schema to your file: 
```go
type OpenAIToolSchema struct {
	Type     string `json:"type"`
	Function struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Parameters  *struct {
			Type       string `json:"type"`
			Properties map[string]struct {
				Type        string   `json:"type"`
				Description string   `json:"description"`
				Enum        []string `json:"enum,omitempty"`
			} `json:"properties"`
			Required []string `json:"required,omitempty"` // parameters MUST be in function-signature order
		} `json:"parameters,omitempty"`
	} `json:"function"`
}

```

**Weather tool schema**: in this tutorial, we have only one tool resident on the back end,
`get_weather`. Instead of manually instantiating an `OpenAIToolSchema` for each tool, we use Go's
`embed` package to read a JSON schema file into a string and then we unmarshall the JSON string
into `OpenAIToolSchema` using the `goccy/go-json` package.

To load the weather tool's schema, add the following
line at the top-level of your `toolbox.go` file:
```go
// the following line is not a comment
//go:embed tools/get_weather.json
var WEATHER_JSON string

````

Next we define `jsonToSchema()` to unmarshal the string into an instance of `OpenAIToolSchema`. We will use this function later when creating a new `Toolbox`.
```go
func jsonToSchema(tool string) *OpenAIToolSchema {
	var schema OpenAIToolSchema
	
	if err := json.Unmarshal([]byte(tool), &schema); err != nil {
		fmt.Printf("Failed to unmarshal tool schema")
		panic(err)
	}
	return &schema
}

```

### Tool/function definition

**Weather tool function**: we implement the `get_weather` tool as a `getWeather()` function that
makes an API call to the free [Open Meteo](https://open-meteo.com) weather service. Add the
following nested struct definition to hold Open Meteo's return result. For this tutorial, we're only
interested in the latitude, longitude, and temperature returned by Open Meteo: 
```go
type OMeteoResponse struct {
    Lat     float64 `json:"latitude"`
    Lon     float64 `json:"longitude"`
    Current struct {
        Temp float64 `json:"temperature_2m"`
    } `json:"current"`
}

```
Here's the definition of the `getWeather()` function:
```go
func getWeather(app *AppState, argv []string) (*string, error) {
    // Open-Meteo API doc: https://open-meteo.com/en/docs#api_documentation
    client := *app.client
	client.Timeout = 5 * time.Second
	response, err := client.Get(fmt.Sprintf(
		"https://api.open-meteo.com/v1/forecast?latitude=%s&longitude=%s&current=temperature_2m&temperature_unit=fahrenheit",
		argv[0], argv[1],
	))
    if err != nil {
        return nil, fmt.Errorf("Cannot connect to Open Meteo: %w", err)
    }
    defer response.Body.Close()

    if response.StatusCode != http.StatusOK {
        return nil, fmt.Errorf("Open-meteo (%d): %s", response.StatusCode, response.Status)
    }
    var ometeoResponse OMeteoResponse
    if err = json.NewDecoder(response.Body).Decode(&ometeoResponse); err != nil {
        return nil, fmt.Errorf("Cannot decode Open Meteo's response: %w", err)
    }
    weather := fmt.Sprintf("Weather at lat: %f, lon: %f is %fºF",
        ometeoResponse.Lat, ometeoResponse.Lon, ometeoResponse.Current.Temp)
    return &weather, nil
}

```

### The toolbox

Even though we have only one resident tool in this tutorial, we want a generalized architecture that
can hold multiple tools and invoke the right tool dynamically. To that end, we've chosen to use a
*switch table* (or *jump table* or, more fancily, *service locator registry*) as the data structure
for our tool box. We implement the switch table as a map. The "keys" in the map are the names of the
tools/functions. Each "value" is a record containing the tool's definition/schema and the function
implementing the tool. To advertise a tool to an LLM, we look up its schema in the switch table and
copy it to the request. To invoke a tool called by the LLM, we look up the tool's function in the
switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool`
struct, comprising the tool's schema and function: 
```go
type ToolFunction func(app *AppState, args []string) (*string, error)

type Tool struct {
    Schema    *OpenAIToolSchema
    Function  ToolFunction
}
```

Now create a switch-table toolbox and populate it with the weather tool. We use the `jsonToSchema()`
function ceated earlier to convert the string read using the `embed` package into `OpenAIToolSchema`. The method `Schemas()` returns the schemas of all the tools in the `Toolbox`.
```go
type Toolbox struct {
	Tools map[string]Tool
}

func NewToolbox() *Toolbox {
	return &Toolbox{
		Tools: map[string]Tool{
			"get_weather": {jsonToSchema(WEATHER_JSON), getWeather},
		},
	}
}

func (toolbox *Toolbox) Schemas() []*OpenAIToolSchema {
	schemas := make([]*OpenAIToolSchema, 0, len(toolbox.Tools))
	for _, tool := range toolbox.Tools {
		schemas = append(schemas, tool.Schema)
	}
	return schemas
}

```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation function. We call this function to run
any tool call we receive from the LLM. It looks up the toolbox for the tool name.
The return value of a tool is a tuple: `(Result, Error)`, `Result` can be either
a pointer to string or `nil`, `Error` is `error` type:
1. if the tool is absent, the function must return `(nil, nil)`, `harnessd` relies on seeing the
   double `nil`s to determine whether a called tooll is resident or must be forwarded to the agent
   front-end.
2. if there was a problem running the tool, the return value must be `(_, error_msg)` (`_` here simply means "don't care, whatever"); if there's an error message, `harnessd` prioritizes returning the error message to the LLM,
3. if the tool runs to completion, it **must** return a non-empty string, to tell the LLM the outcome, `(result_string, nil)`.
```go
func (toolbox *Toolbox) Invoke(app *AppState, function OpenAIFunction) (*string, error) {
	tool, ok := toolbox.Tools[function.Name]
	if !ok {
		return nil, nil
	}
	
	// parses JSON arguments string: stringifies each required argument into args
	var args map[string]any
	if err := json.Unmarshal([]byte(function.Arguments), &args); err != nil {
		return nil, fmt.Errorf("bad tool arguments JSON: %w", err)
	}

	// get args in parameters.required order, they may arrive out of order from the back end
	var argv []string
	if tool.Schema.Function.Parameters != nil {
		for _, label := range tool.Schema.Function.Parameters.Required {
            arg, exists := args[label]
            if !exists || arg == nil {
                return nil, fmt.Errorf("422 UnprocessableEntity: Missing required argument: '%s'", label)
            }		
            if value, ok := arg.(string); ok {
                argv = append(argv, value)
            } else {
                argv = append(argv, fmt.Sprint(arg))
            }
		}
	}
	return tool.Function(app, argv)
}

```

That concludes our toolbox definition. Save and exit the file.

## <tt>handlers.go</tt>

Edit `handlers.go`:
```console
server$ vi handlers.go
```

First add the following structs for carrying OpenAI tool call messages:
```go
type OpenAIFunction struct {
	Name      string `json:"name,omitempty"`
	Arguments string `json:"arguments,omitempty"` // arguments are streamed as tokens across deltas deltas
}

type OpenAIToolCall struct {
	ID       string			`json:"id"`
	Type     string			`json:"type"` // "function"
	Function OpenAIFunction `json:"function"`
}
```
then add their use to the end of your `Message` struct:
```go
	ToolCalls  []OpenAIToolCall	`json:"tool_calls,omitempty"`	
	ToolCallID string           `json:"tool_call_id,omitempty"`  // must match result with call 
```

Then update the `OpenAIRequest` struct with these new fields:
```go
    TurnID   *int64  `json:"turnID,omitzero"` // NULL/0 or must match tool result with turnID of call
    Tools    json.RawMessage `json:"tools,omitempty"`   // for []OpenAIToolSchema
```

Add the `ToolCallDelta` struct to carry tool argument tokens:
```go
type ToolCallDelta struct {
	Index    uint32 		 `json:"index"`
	ID       *string 		 `json:"id,omitempty"`
	Function *OpenAIFunction `json:"function,omitempty"`
}
```
and update `OpenAIDelta` struct to use it:
```go
	ToolCalls        []ToolCallDelta `json:"tool_calls,omitempty"`
```

### <code>llmtools()</code>
The underlying request/response handling of `llmtools()` extends that of `llmchat()` to support tool calling. Here's `llmtools()`. Add it at the end of file:
```go
func (app *AppState) llmtools(c echo.Context) error {
	var openAIRequest OpenAIRequest
	req := c.Request()
	ctx := req.Context()

	if err := json.NewDecoder(req.Body).Decode(&openAIRequest); err != nil {
		return logClientErr(c, http.StatusBadRequest, err)
	}
	if len(openAIRequest.AppID) == 0 {
		return logClientErr(c, http.StatusUnprocessableEntity,
			fmt.Errorf("invalid appID"))
	}

    // insert prompt into database or update existing database with tool result

    // save non-resident tools
 
    // prepare response to send to client

    // convey completion

	return nil
}
```

Whereas previously in `llmchat()` we only need to store the incoming prompt to the database as
conversation history, we now need to also update the database with tool result from front-end
agent if the LLM has made any non-resident tool calls. Below the comment, `// insert prompt into database or update existing database with tool result` add:
```go
	var turnID int64 = 0
	if openAIRequest.TurnID != nil && *openAIRequest.TurnID > 0 {
	    // request carries result(s) for non-resident tool call(s) made at turn turnID, 
        // the turnID was forwarded to the agent along with the non-resident tool call(s) 
        // and is now echoed back along with the result(s)	
		turnID = *openAIRequest.TurnID

		// ownership gate: the echoed turnID is client-controlled, so verify it
		// belongs to this appID before any write keys on it
		var appID string
		err := app.sql.selectTurnAppID.QueryRowContext(ctx, turnID).Scan(&appID)
		if err == sql.ErrNoRows {
		    return logClientErr(c, http.StatusNotFound, fmt.Errorf("unknown turn %d", turnID))
		}
		if err != nil { return logServerErr(c, err) }
		if appID != openAIRequest.AppID {
		    return logClientErr(c, http.StatusForbidden,
						fmt.Errorf("turn %d does not belong to app %s", turnID, openAIRequest.AppID))
		}
		
		var messages []Message
		if err := json.Unmarshal([]byte(openAIRequest.Messages), &messages); err != nil { return logClientErr(c, http.StatusBadRequest, err) }
		for _, msg := range messages {
			if msg.Role == "tool" {
				if _, err := app.sql.updateCall.ExecContext(ctx, msg.Content, msg.ToolCallID, tunID); err != nil {
					return logServerErr(c, err)
				}
			}
		}
	} else {
    	// a new prompt, not carrying any tool call result
    	cur, err := app.sql.insertTurn.ExecContext(ctx, openAIRequest.AppID, openAIRequest.Messages)
    	if err != nil { return logServerErr(c, err) }
    	turnID, err = cur.LastInsertId()
    	if err != nil { return logServerErr(c, err)	}
	}
```
The front-end agent echoes both the `turnID` and the per-message `ToolCallID` when posting tool
result. The harness looks up the `appID` the echoed turn belongs to and matches it against the
`appID` of the request. The prepared statement's `ToolCallID` is also checked against those of the
`turnID` on record.

When inserting each message into the database, store the client's tools also. Put the following lines below the comment, `// save non-resident tools`: 
```go
	agentTools, err := upsertAgentTools(ctx, app.sql, openAIRequest.AppID, openAIRequest.Tools)
	if err != nil { return logServerErr(c, err)	}

	history, err := retrieveHistory(ctx, app.sql, openAIRequest.AppID)
	if err != nil {	return logServerErr(c, err) }
	
	allToolsJson, err := json.Marshal(append(app.toolbox.Schemas(), agentTools...))
    if err != nil { return logServerErr(c, err) }
	openAIRequest.Tools = json.RawMessage(allToolsJson)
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

Here's `upsertAgentTools()`. Add it to the **top-level** of your `handlers.go` file:
```go
func upsertAgentTools(ctx context.Context, sqlPrep *SQLStatements, appID string, tools json.RawMessage) ([]*OpenAIToolSchema, error) {
    // REQUIREMENT 1: "tools != None, UPSERT the current tool set"
    if tools != nil {
        // REQUIREMENT 2: "map [] to NULL (stale marker), see REQ 4.2 below"        
		var agentTools []*OpenAIToolSchema
	    if err := json.Unmarshal(tools, &agentTools); err != nil { return nil, err }

		// upsert current tool set (maybe [], used to clear tools) 		
		if _, err := sqlPrep.upsertTools.ExecContext(ctx, appID, tools); err != nil {
			return nil, err
		}

		// returns current set of tools (maybe [], to clear tools)		
		return agentTools, nil
	}

	// REQUIREMENT 3: "if (tools == None), return the existing row."
	var row sql.NullString
	err := sqlPrep.selectTools.QueryRowContext(ctx, appID).Scan(&row)

	// REQUIREMENT 4: "Returns [] if appID has never registered."
	// 1. If the row doesn't exist, returns `[]`.
    // 2. If the row exists but `schemas` is NULL, returns `[]`.
	if err == sql.ErrNoRows || !row.Valid { return nil, nil }
	if err != nil { return nil, err }
	
	// 3. Otherwise, it parses the JSON string back into an `OpenAIToolSchema[]`.    
	var schemas []*OpenAIToolSchema
	if err := json.Unmarshal([]byte(row.String), &schemas); err != nil { return nil, err }
	return schemas, nil
}

```

### <code>retrieveHistory()</code>

We next update `retrieveHistory()` from `llmchat()` to also retrieve tool calls and
their results. First add a new `Call` type right below the `Turn` type, **outside** `retrieveHistory()`, to hold retrieved row from the `calls` table. We also define the receiver method to retrieve from the current
database row to the `Call` instance of its receiver:
```go
type Call struct {
	turnID              int64
	id, name, arguments string
	result              sql.NullString
}

func (call *Call) fromRow(rows *sql.Rows) error {
	return rows.Scan(&call.turnID, &call.id, &call.name, &call.arguments, &call.result)
}

```
**Inside** `retrieveHistory()`, after retrieving the turns belonging to `appID` from the `turns` table, we retrieve all the calls made by the LLM on behalf of `appID`. Add these lines after the
`selectTurns` block populating an array with all the turns of an `appID`, before reconstructing history:
```go
    callRows, err := appSql.selectCalls.QueryContext(ctx, appID)
	if err != nil {
		return nil, err
	}
	defer callRows.Close()
	var calls []Call
	for callRows.Next() {
		var call Call
		if err := call.fromRow(callRows); err != nil {
			return nil, err
		}
		calls = append(calls, call)
	}
	if err := callRows.Err(); err != nil {
		return nil, err
	}
	calls_end_idx := 0
```

All the calls made by the LLM on behalf of the `appID` retrieved above are put in one single array.
While looping through each turn/row of `appID`'s conversation, we need to demarcate the calls made
within the current turn so that we can reconstruct the turn with its prompt, completion, tool
call(s) and result(s). Within each round of the `for` loop on the retrieved `turns`, after the current turn's
prompt has been pushed to history, demarcate the call/result history of the turn:
```go
        calls_start_idx := calls_end_idx
		for calls_end_idx < len(calls) && calls[calls_end_idx].turnID == turn.id {
			calls_end_idx++
		}
```

If there were call(s) made, reconstruct the turn's call/result history:
```go
		if calls_end_idx > calls_start_idx {
		    turnCalls := calls[calls_start_idx:calls_end_idx]
        		         		
			toolCalls := make([]OpenAIToolCall, len(turnCalls))
			for idx, call := range turnCalls {
				toolCalls[idx] = OpenAIToolCall{ID: call.id, Type: "function", Function: OpenAIFunction{Name: call.name, Arguments: call.arguments}}
			}

			// push assistant message declaring the tool calls into history (FIRST, by API)			
			// collect tool call reasoning if present
			history = append(history, Message{Role: "assistant", Content: &turn.reasoning.String, ToolCalls: toolCalls})

			// then extract tool results and append them to history
			for _, call := range turnCalls {
				if call.result.Valid {
					history = append(history, Message{Role: "tool", Content: &call.result.String, ToolCallID: call.id})
				}
			}
		}

		//  if turn.completion.Valid ...
```
Keep the rest of the `retrieveHistory()` code as indicated by the comment `// if turn.completion.Valid ...`.

Back in `llmtools()`, below the comment, `// prepare response to send to client`, add these lines:
```go
   	res := c.Response()
	res.Header().Set(echo.HeaderContentType, "text/event-stream")
```

We will update the rest of `llmtools()` for tool call but first we update its two helper functions `routePrompt()` and `relaySse()` to accommodate tool call. 

### <code>routePrompt()</code>

The only change needed of `routePrompt()` is to strip `turnID`, in addition to stripping `appID`, from the incoming `openAIRequest` before forwarding it to the LLM. Add the following line below the `AppID  bool` field of the anonymous struct assigned to `requestBody`:
```go
		TurnID bool     `json:"turnID,omitempty"`
```

### <code>relaySse()</code>
Add a new field to the `SseAccumulator` type used by `relaySse()`:
```go
	parallelCalls map[uint32]*OpenAIToolCall
```
adding the same field to the `newSseAccumulator()` factory function, replace the line, `acc := &SseAccumulator{}` with:
```go
    acc := &SseAccumulator{
        parallelCalls: make(map[uint32]*OpenAIToolCall, 4), // LLMTOOLS
    }
```
and add a receiver method to clear `SseAccumulator`:
```go
func (acc *SseAccumulator) clear() {
	// CRITICAL MEMORY WARNING:
	// Do NOT clear unless you no longer need the contents of the bytes.Buffer.
	// NOT THREAD SAFE: ensure NO goroutine or db transaction is still
	// using the bytes.Buffer.
	acc.tokens.Reset()				// sets length to 0, retains capacity
	acc.reasoning.Reset()
	// LLMTOOLS
	if len(acc.parallelCalls) > 8 {
		acc.parallelCalls = make(map[uint32]*OpenAIToolCall, 8)
	} else {
		clear(acc.parallelCalls) 	// retains capacity
	}
}
```

Inside `relaySse()`, if the `sseEvent` is `Message`, after accumulating `content` or `reasoning` token, add tool-call token accumulation, **inside** the `if len(opeAIResponse.Choices) > 0` block:
```go
                        for _, toolCall := range delta.ToolCalls {
							assembleToolCall(acc.parallelCalls, toolCall)
						}
```

### <code>assembleToolCall()</code>

Here is the definition of `assembleToolCall()`. Put it at the top-level of your `handlers.go` file, **outside** any function:
```go
func assembleToolCall(parallelCalls map[uint32]*OpenAIToolCall, delta ToolCallDelta) {
    // look for call in array; if not found, allocate a new entry    
	call, ok := parallelCalls[delta.Index]
	if !ok {
	    // new entry
		call = &OpenAIToolCall{}
		call.Type = "function" // ensure OpenAI API required type field is set to the required string "function"    
		parallelCalls[delta.Index] = call
	}
	
	// sometimes the call ID arrives in a later delta, just store it
	if call.ID == "" && delta.ID != nil && *delta.ID != "" {
		call.ID = *delta.ID
	}

	if delta.Function != nil {
    	if delta.Function.Name != "" && call.Function.Name == "" {
        	// populate call with function name
            // allow for this to also be in later deltas
    		call.Function.Name = delta.Function.Name
    	}
        if delta.Function.Arguments != "" {
           	// accumulate arguments across deltas
           	call.Function.Arguments += delta.Function.Arguments
        }
	}
}
```

### Convey completion

We now update the rest of `llmchat()` to handle tool call. Back in `llmtools()`, below the comment,
`//convey completion`, **inside** `llmtools`, add these lines: 
```go
	sendNewPrompt := true
	acc := newSseAccumulator()
	
	for sendNewPrompt {
		sendNewPrompt = false

		historyJson, err := json.Marshal(history)
        if err != nil { return logServerErr(c, err) }	
		openAIRequest.Messages = json.RawMessage(historyJson)
		
		response, err := routePrompt(c, app, &openAIRequest)
		if err != nil {
			return logClientErr(c, http.StatusTooManyRequests, err)
		}

		// accumulate completion or tool call (and reasoning) tokens and forward token stream to front-end agent
		relaySse(ctx, response.Body, res, acc)
		response.Body.Close()

		// stream ended
		if len(acc.parallelCalls) > 0 {
		    // there's tool call!
		
			toolCalls := make([]OpenAIToolCall, 0, len(acc.parallelCalls))
			for idx, call := range acc.parallelCalls {
			    // save tool call to db
				if _, err := app.sql.insertCall.ExecContext(ctx, turnID, call.ID, idx, call.Function.Name, call.Function.Arguments); err != nil {
					errMsg, _ := json.Marshal(err.Error())
					fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
					res.Flush()
					return nil
				}
				toolCalls = append(toolCalls, *call)
			}

            // save any reasoning associated with tool call                    			
			var reasoning string
			if acc.tokens.Len() == 0 {
                reasoning = bytesToString(acc.reasoning.Bytes())
			} else if acc.reasoning.Len() == 0 {
                reasoning = bytesToString(acc.tokens.Bytes())
			} else {
                acc.tokens.Write(acc.reasoning.Bytes())
                reasoning = bytesToString(acc.tokens.Bytes())
			}			
			if reasoning != "" {
				if _, err := app.sql.updateReasoning.ExecContext(ctx, reasoning, turnID); err != nil {
					errMsg, _ := json.Marshal(err.Error())
					fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
					res.Flush()
					return nil
				}
			}

			// handle tool call

		} else {
		    // there's no tool call		
			completion := bytesToString(acc.tokens.Bytes())
			reasoning := bytesToString(acc.reasoning.Bytes())			
			if completion != "" || reasoning != "" {
				if _, err := app.sql.updateTurn.ExecContext(ctx, completion, reasoning, reasoning, turnID); err != nil {
					errMsg, _ := json.Marshal(err.Error())
					fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
					res.Flush()
				}
			}
		}
		acc.clear() // retains capacity for next iteration		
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

The `Toolbox` type has a method called `Invoke()`. The three possible outcomes of calling `Invoke()` on a tool are, in order of precedence:
1. if a tool is not resident, `Invoke()` **must* return `nil, nil`
2. if the tool is resident but had an execution error, `Invoke()` returns, `_, error` (here `_` means "don't care, whatever", most likely it will be `nil`), `error` is Go's `error` interface, and 
3. if the tool runs to completion, its returned result **must** be a **non-empty** string, which
   `Invoke()` passes on as `"result", nil`. 

Non-resident tools are forwarded to the front end, which has its own equivalent `Invoke()`
mechanism. If the tool is also not found on the front end, the agent returns an error message
telling the LLM that the tool doesn't exist and to proceed completing the prompt without the tool
(see the front-end implementation). Put the following below the comment, `// handle tool call!`: 
```go
            sendNewPrompt = true // assume only resident tool calls
            // **opportunistically** prepare request to be posted
            // to LLM with resident tool result(s)
            assistantMsg := Message {
    			Role: "assistant",
    			Content: &reasoning,
    			ToolCalls: toolCalls,
			}
			history = append(history, assistantMsg)

			// make the tool calls!
			var agentToolCalls []map[string]any
			for _, call := range acc.parallelCalls {
			    // invoke individual tool call
				toolResult, toolErr := app.toolbox.Invoke(app, call.Function)
				if toolResult == nil && toolErr == nil {
				    // tool non-resident, need to forward to front-end agent
					agentToolCalls = append(agentToolCalls, map[string]any{
						"id": call.ID, 
						"function": map[string]string {
						    "name": call.Function.Name, 
							"arguments": call.Function.Arguments,
						},
					})
					sendNewPrompt = false
					continue
				}

				result := ""
				if toolErr != nil {
					result = toolErr.Error()
				} else if toolResult == nil || len(*toolResult) == 0 {
    				fmt.Fprintf(res, "event: error\ndata: %s: invalid toolResult: cannot be null or an empty string.\n\n", call.Function.Name)
    				res.Flush()
                    return nil
				} else {
					result = *toolResult
				}
				// save resident tool call result or error	
				// turnID guard makes client spoofing impossible, predicated upon
				// the LLM provider not reusing a call id within one turn			
				if _, err := app.sql.updateCall.ExecContext(ctx, result, call.ID, turnID); err != nil {
					errMsg, _ := json.Marshal(err.Error())
					fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
					res.Flush()
					return nil
				}

				// if only resident tool calls so far . . .                  
				if sendNewPrompt {
				    // **opportunistically** prepare this resident tool result
                    // and append it to the request to be posted to LLM				
    				toolMsg := Message{Role: "tool", Content: &result, ToolCallID: call.ID}
    				history = append(history, toolMsg)			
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
				toolCallsLine, _ := json.Marshal(map[string]any{"turnID": turnID, "calls": agentToolCalls})
				fmt.Fprintf(res, "event: tool_calls\ndata: %s\n\n", toolCallsLine)
				res.Flush()
			}
		    // else: all tools resident — **opportunistic** work paid off.
            // loop continues and sends resident tool results, with the current turnID
```

And we're done with `handlers.g`! Save and exit the file.

## <tt>main.go</tt>

Edit `main.go`:
```console
server$ vi main.go
```

In your `AppState` struct, add the following field to make our `toolbox` available to all handlers:
```go
    toolbox    *Toolbox
```
In the `main()` function, instantiate a new `Toolbox` and assign it to this field when instantiating `AppState`:
```go
		toolbox: NewToolbox(),
```

Now find the global variable `routes` and add this route right
after the route for `/llmchat`:
```go
        {"POST", "/llmtools", app.llmtools},
```

We need to prepare additional SQL statements to manage tool call storage in the database. In the
`init()` function, first add the following pragma to the `harnessd_rw` connection hook registration
to enforce the foreign key deletion rules: 
```go
                PRAGMA foreign_keys = ON;
```

Add to your `SQLStatements` struct definition these additional tool-call related fields:
```go
    selectTools *sql.Stmt
	upsertTools *sql.Stmt
	insertCall *sql.Stmt
	selectCalls *sql.Stmt
	updateCall *sql.Stmt
	selectTurnAppID *sql.Stmt
	updateReasoning *sql.Stmt
```

In the `initDB()` function, add the following SQL statement preparations,
assign them to local variables:
```go
	selectTools, err := rdb.Prepare(
	    `SELECT schemas FROM tools WHERE appID = ?`)
	if err != nil { log.Fatalf("prepare selectToolSchemas failed: %v", err)	}
	
	upsertTools, err := wdb.Prepare(
	    `INSERT INTO tools (appID, schemas) 
		VALUES (?, ?)
		ON CONFLICT (appID) DO UPDATE SET 
			schemas = excluded.schemas,
			timestamp = unixepoch()`)
	if err != nil { log.Fatalf("prepare upsertToolSchemas failed: %v", err)	}
	
	insertCall, err := wdb.Prepare(
	    `INSERT INTO calls (turnID, id, idx, name, arguments) VALUES (?, ?, ?, ?, ?)`)
	if err != nil {	log.Fatalf("prepare insertCall failed: %v", err) }
	
	selectCalls, err := rdb.Prepare(
		`SELECT turnID, id, name, arguments, result FROM calls
		 WHERE turnID IN (SELECT turnID FROM turns WHERE appID = ?)
		 ORDER BY turnID ASC, idx ASC`)
	if err != nil {	log.Fatalf("prepare selectCalls failed: %v", err) }	
	
	updateCall, err := wdb.Prepare(
	    `UPDATE calls SET result = ? WHERE id = ? AND turnID = ?`)
	if err != nil {	log.Fatalf("prepare updateResult failed: %v", err) }	

	selectTurnAppID, err := wdb.Prepare(
	    `SELECT appID FROM turns WHERE turnID = ?`)
	if err != nil { log.Fatalf("prepare selectTurnAppID failed: %v", err) }
	
	updateReasoning, err := wdb.Prepare(
	    `UPDATE turns SET reasoning = COALESCE(reasoning || ' ', '') || ? WHERE turnID = ?`)
	if err != nil {	log.Fatalf("prepare appendReasoning failed: %v", err) }

```
and use the local variables in the instantiation of `SQLStatements`:
```go
		selectTools: selectTools,
		upsertTools: upsertTools,
		insertCall: insertCall,
		selectCalls: selectCalls,
		updateCall: updateCall,		
		selectTurnAppID: selectTurnAppID,		
		updateReasoning: updateReasoning,
```

We're done with `main.go`. Save and exit the file.

## Build and test run

To build your server:
```console
server$ go get   # -u  # to upgrade all packages to the latest version
server$ gobuild  # previously aliased to 'CGO_ENABLED=1 go build -tags sqlite_omit_load_extension'
```
:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an interpreted language.  This means you **must** run `go build` **each and every time** you made changes to your code, for the changes to show up in your executable.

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
