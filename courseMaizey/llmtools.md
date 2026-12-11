---
layout: spec
---

# Tutorial: llmTools
### [Course Schedule](https://reactive.eecs.umich.edu#schedule)

**LLM tool use** is one of the main enablers of agentic AI, allowing LLMs to accomplish tasks such
as looking up information on the web, making a reservation, buying tickets, etc. In this `llmTools`
tutorial, we give LLMs access to web services and front-end tools such as reading GPS location.

<details>
  <summary>MCP?</summary>

The most widely known tool-use infrastructure is the open-standard Model Context Protocol (MCP). It
is used by tool providers to advertise available tools and, conversely, by LLMs to discover tools
provided by said providers. Given the good amount of [constraints and
requirements](https://modelcontextprotocol.io/specification/2025-06-18#key-principles) a full MCP
tool definition involves and the substantial amount of resulting [boiler-plate
code](https://github.com/modelcontextprotocol/specification/blob/main/schema/2025-06-18/schema.ts),
in our tutorials we focus only on the mechanism of providing and invoking tools.

While MCP continues to be the standard for tool discovery in the industry, a number of agent
frameworks such as [OpenClaw](https://openclaw.ai/blog/introducing-openclaw) have been designed to
mainly use CLI (command-line interface) tools directly, without reliance on MCP, to avoid the [large
amount of tokens consumed to load tools onto LLMs via
MCP](https://lalatenduswain.medium.com/why-clis-beat-mcp-for-ai-agents-and-how-to-build-your-own-cli-army-8db9e0467dd8).
</details>

This tutorial may be completed individually or in teams of at most 2. You can partner differently
for each tutorial.

## Expected behavior

The basic loop of an AI agent:
- prompted with a task/goal,
- checks available tools,
- determines what tools to use and the steps to use them, and
- assuming serial execution of tools:
    - calls the first tool,
    - looks at the result and determines the next step (e.g., loop until done)

Our tutorial app has only one goal: to answer the question, "What is the weather at my location?".
It does this by using two tools: `get_location()`, which queries your device for its GPS lat/lon
coordinates, and `get_weather()`, which takes the lat/lon of a location as arguments to query the
open-source weather service Open Meteo, which has a free-to-use API.

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmtools-together-480.mp4?v=0" type="video/mp4" alt="llmTools video demo" loading="lazy" decoding="async"/>
</video>

<div class="primer-spec-callout danger" markdown="1">

DISCLAIMER: the video demo shows you one aspect of the app's behavior. It is **not** a substitute for the spec. If there are any discrepancies between the demo and the spec, please follow the spec. The spec is the *single source of truth*. If the spec is ambiguous, please consult the teaching staff for clarification.

Treat messages you sent to `harnessd` and the LLM runners as public utterances with **no reasonable
expectation of privacy** and know that these are recorded for the purposes of carrying out
contextual interactions with the LLMs and for grading.
</div>

# Objectives

## Front end:
- Learn how to provide a tool on device
- Setup web/cloud-based and on-device tool calling infrastructure
- Recognize tool-call event in an SSE stream
- Perform tool call on device and return results to the LLM through the back end

## Back end:
- Learn how to provide a tool in the back end
- Setup web/cloud-based tool calling and forwarding infrastructure
- Recognize tool-call events in SSE stream and determine whether the tool call is
  for a back-end or front-end tool
- Forward a front-end tool call as an SSE event to the front end and return the tool-call
  results to the LLM
- Perform tool call on the back end and return results to LLM
- Setup and record tool call events and resulting tool results in SQLite database

# API and protocol handshakes

We add one new "production" API to `harnessd`:
- `/llmtools`: uses HTTP POST to post user's prompt, with tool definition(s), to a LLM
  as a JSON Object and to receive the LLM's response, with tool calls(s), as an HTTP 
  SSE stream.

And one "testing" API for use with development tools like Apidog, but not with your front end:
- `/weather`: uses HTTP POST to post user's prompt, with `get_weather()` tool definition, 
  as a JSON Object, to test tool call fulfillment at the back end.

Using this syntax:
```html
url-endpoint
-> request: data sent to Server
<- response: data sent to Client
```

the protocol handshakes consist of:
```html
/llmtools
-> HTTP POST { appID, turnID, model, messages, tools, stream }
<- { SSE event-stream lines } 200 OK
```
where each element in the `messages` array can carry no, one, or more tool calls.

```html
/weather
-> HTTP POST { lat, lon }
<- { "Weather at lat: 42.29272, lon: -83.71627 is 56.5ºF" } 200 OK
```

## Data formats

To post a prompt to Ollama with the `llmtools` API, the front-end client sends
a **JSON Object** consisting of:
- an `appID` field, to uniquely identify this client device for SQLite database sharing, to store the user's prompt context,
- a `turnID` field, used to associate tool results with the prompt-completion "conversation" turn they are a part of,
- a `model` field, to specify the fall-back, local LLM model to use, 
- a `messages` field for the prompt itself (more details below),
- a `tools` field, explained below, and
- a `stream` field, always set to `true`, to indicate that we want the LLM to stream its completion.

### Tool definition JSON

A **request** from the client to our harness can carry a `tools` field, which is a **JSON 
Array** of tool signatures encoded as JSON Objects. For example, here's a request with the
signature of a single tool, `get_location`:
```json
{	
  "appID": "edu.umich.DUMMY_UNIQNAME",
  "turnID": 0, 
  "model": "qwen3.5:9b",
  "messages": [
      { "role": "user", "content": "What is the lat/lon at my location?" }
  ],
  "tools": [
      {
          "type": "function",
          "function": {
            "name": "get_location",
            "description": "Get current location",
            "parameters": {
                "type": "object",
                "properties": {}
            }
          }
      }
  ],
  "stream": true  
}
```

The `messages` field is mostly the same as in the `llmChat` tutorial: a JSON Array
with one or more JSON Objects as its elements. In the example above, there is only one 
JSON Object in the `messages` array. Each element of `messages` consists of a `role`
field, which can be `"system"`, to give instructions to the model, 
`"user"`, to carry user's prompt, `"assistant"`, to indicate prompt completion from 
the LLM, or `"tool"`, to carry tool results. The `content` field hold the instruction, 
prompt, reply, results, etc. from the entity listed in `role`.

<div class="primer-spec-callout success" markdown="1">
    
Let's save that definition for the `get_location` tool for later use:
- on your laptop, go to your tutorials folder (`/YOUR:TUTORIALS/`)
- create a new sub-folder and call it `tools`
- in your text editor, create a new file and put the JSON schema below in it
- save the file as **plain text** in your newly created `/YOUR:TUTORIALS/tools` folder and 
  name it `get_location.json` (**without** `.txt` filename extension)
  ```json
  {
      "type": "function",
      "function": {
        "name": "get_location",
        "description": "Get current location",
        "parameters": {
            "type": "object",
            "properties": {}
        }
      }
  }
  ```

Git add your `tools` folder and the `get_location.json` file, commit your changes, and push to your
git repo.

</div>

### Tool call JSON

A **response** from the LLM can carry a `tool_calls` field in the JSON Object
of `messages`.  A `tool_calls` field is a JSON Array listing the tools the model wants to 
call, in parallel. Each tool call is specified as a JSON Object, e.g., here's an example 
prompt completion from `qwen3.5:9b` calling the `get_location` tool:
```json
{
    "model": "qwen3.5:9b",
    "created_at": "2026-10-03T18:13:28.011173Z",
    "message": {
        "role": "assistant",
        "tool_calls": [
            {
                "id": "call_id_1234",
                "type": "function",
                "function": {
                    "name": "get_location",
                    "arguments": ""
                }
            }
        ]
    },
    "done": false
}
```
Briefly, each tool call 
completes an HTTP POST request sent to the LLM. Results of the tool call are sent 
as a new HTTP POST request, with the results stored in the `content` field 
of the new request. Each HTTP POST request an agent sent with an `appID` causes the
harness to **always** prepend all the exchanges between the agent+harness and the LLM 
of the same `appID`, up to and including the last tool call. This gives the LLM the 
context it needs to interpret the tool result sent as a new HTTP request (see the 
specifications for the back end for more detailed discussion of this exchange).
Here's what the `get_location` tool call result would look like:
```json
{	
  "appID": "edu.umich.DUMMY_UNIQNAME",
  "turnID": 0, 
  "model": "qwen3.5:9b",
  "messages": [
      { "role": "user", "content": "What is the lat/lon at my location?" },
      { "role": "assistant", "tool_calls": [{<as above>}] },
      { "role": "tool", "content": "latitude: 42.292098, longitude: -83.715880", "tool_call_id": "call_id_1234" }      
  ],
  "tools": [
      {
          "type": "function",
          "function": {
            "name": "get_location",
            "description": "Get current location",
            "parameters": {
                "type": "object",
                "properties": {}
            }
          }
      }
  ],
  "stream": true  
}
```

# Specifications

As in previous tutorials, you only need to build **one** front end, **AND** **one** of the
alternative back-end stacks. To receive full credit, your front end **MUST** work with your own back
end and with `mada.eecs.umich.edu` (see below).

You should start this tutorial by working on the back end:

- [llmtools Back End](llmtools-backend)

:warning:**There is a graded TODO item in the back-end spec that you must complete as part of the tutorial.**

before tackling the front end:

- [llmtools Android](llmtools-compose)

- [llmtools iOS](llmtools-swiftUI)

# End-to-end Testing

You will need a working front end to fully test your back end's handling of tool calls.
Once you have your front end implemented, first test it against the provided 
back end on `mada.eecs.umich.edu`: change the `serverUrl` property in your `Rein` file
to `mada.eecs.umich.edu`.

With `qwen3.5:9b` specified as the model in your `AppViewModel`, send a request to `mada` with the
prompt, "What's the weather at my location?". You should see Qwen3 reporting the temperature at your
current lat/lon position.

The other small model available on `mada`, the `gemma4:e4b`, can do tool call, but doesn't
seem capable of making chained tool calls, i.e., it won't be able to reason that it must 
first call `get_location` to obtain lat/lon, and then use these to call `get_weather`.
Instead, it will try to call `get_weather`, realize it doesn't have the lat/lon to call 
the tool with, and gives up.

Since `mada` is a shared resource and is connected to a single tasking local LLM runner, you would 
have to wait your turn if others are using `mada`. :warning:**Don't wait until the deadline to test 
your code and then get stuck behind a long line of classmates trying to access `mada`.**:warning:

<hr>
Prepared by Ryan Chen and Sugih Jamin | Last updated: September 28th, 2026
