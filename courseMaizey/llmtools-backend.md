---
layout: spec
---
# Tutorial: llmTools Back End

### [Cover Page](llmtools)

You will need the HTTPS web framework and LLM runner router infrastructure from the [`llmPrompt`
tutorial](llmprompt-backend) and the SQLite database and `appID` set up in the [`llmChat`
tutorial](llmchat-backend) to complete this tutorial.

# Install updates

Remember to install updates available to your Ubuntu back end. If `N` in the following notice you see when you ssh to your back-end server is not 0,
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
Your ssh session will be ended at the server.  Wait a few minutes for the system to reboot before you ssh to your server again.
</div>

# Tool calling workflow

To add tool calling infrastructure, we first recogize that LLMs are stateless, meaning that they
don't save any data (or "state") from a request-response interaction with the client. Consequently,
**each round** of HTTP request-response is considered a separate and standalone interaction. For
example, a prompt requiring chained tool calls---first, call `get_location`; then, call
`get_weather`---is three separate HTTP request-reponse *round*s:
- The first interaction carries the prompt and the definition of the two tools.
  This *round* is completed by the LLM returning a tool call for `get_location`.
  This initial *round* is depicted in the figure below as the red communication 
  lines numbered 1 to 4.
- The second interaction carries all messages from the first exchange including the LLM's 
  completion and the result of the `get_location` tool call. This *round* is completed 
  by the LLM returning the second tool call for `get_weather`. In the figure, this *round* is
  depicted as the purple communication lines numbered 5 to 7.
- The third interaction carries all of the above and the result of the `get_weather` 
  tool call. This *round* is completed by the LLM returning the combined results 
  of the two tool calls as the final completion of the original prompt. This final
  *round* is depicted in the figure as the green communication lines numbered 8 to 10.

<span style="display:block;text-align:center"><img src="https://reactive.eecs.umich.edu/img/llmTools/toolcalling.webp?v=0" width="100%" align="center" type="image/webp" alt="Image showing" loading="lazy" decoding="async"/><br/>
<i>Tool-call Handling: <tt>harnessd</tt> handling resident and non-resident tool calls from the LLM to complete "What is the weather at my location?" prompt.</i></span>

The initial request from the client carries the original prompt and the `get_location` tool 
definition (1). Upon receiving this request, `harnessd` tags on the `get_weather` 
tool and forwards it to the LLM (2). When the LLM's response arrives (3), `harnessd` inspects 
the response for any tool call. If there is a tool call for a non-resident tool,
`harnessd` forwards the call to the front end (4). This concludes the initial HTTP 
request/response interaction.

If the tool exists on the front end, it returns the result as a new HTTP POST connection (5), and
`harnessd` forwards the results to the LLM (6). If the tool doesn't exist, the front end informs the
LLM, "Tool does not exist. Complete the prompt without the tool.", and the full interaction is
considered complete.

If the response from the LLM contains a call for a tool resident on the back end, however, 
`harnessd` calls the tool (7) and concludes the ongoing HTTP interaction. Then `harnessd` 
opens a new HTTP POST connection to the LLM to return the result of the resident tool call 
(8), "short circuiting" the front end.

Finally, using the result of the two tool calls, the LLM returns a completion to the
original prompt (9), which `harnessd` forwards to the client (10), completing the final interaction.

An LLM can also make parallel tool calls, and the tools called can be a mix of resident and non-resident tools.  When parallel tool calls are made, all the tool results will be returned to the LLM as a **single** new HTTP request. When the parallel tool calls consist of both resident and non-resident tools, resident tools will be run first, and their results stored in the database, before non-resident calls are forwarded to the agent. The agent will return all
results in one new HTTP request, to which `harnessd` will attach the resident tool call results retrieved from the database, before forwarding it to the LLM. Calls made in parallel cannot have interdepency: the functions called in parallel cannot require output from another in the same call as input.

> From HTTP 1.1 on, the protocol automatically tries to reuse the underlying TCP connections
> to transfer multiple requests/responses between the same end points, to avoid the overhead 
> of opening new connections. Though incorrect use may still [prevent connection 
> reuse](https://golang.cafe/blog/how-to-reuse-http-connections-in-go.html).

In summary, our back end's interaction with LLM with tool use follows this pseudo-code outline:
```console
stores front-end prompt and tool definition(s) to appID's context
prepares prompt with appID's context and both back-end and front-end tool definition(s)
sendNewPrompt = true
while sendNewPrompt {
  sendNewPrompt = false
  sends prompt
  parses LLM's prompt completion {
    if has tool call {
        sendNewPrompt = true // assumes resident only tool call
        foreach tool call {
            if back-end tool call {
                runs back-end tool call and
                stores tool result to db
                *optimistically* appends tool result to prompt
            } else {
                accumulates non-resident tool calls
                sendNewPrompt = false // <<< breaks loop, optimistic work wasted
            }
        }
        if has non-resident tool call {
            forwards non-resident tool calls to agent
        }
  }
}
```
Results from front-end tool calls will arrive at the back end as a new front-end prompt of the given
`appID`.

## Tool definition JSON files

Create a new `tools` folder for your `harnessd`. This is different from the
`tools` folder you [created earlier](llmtools#tool-definition-json) for your front end.
Add a new tool schema file, `get_weather.json`: 
```console
server$ cd ~/agentic/harnessd
server$ mkdir tools
server$ vi tools/get_weather.json
```
Put the following JSON schema in your `get_weather.json`:
```json
{
  "type": "function",
  "function": {
    "name": "get_weather",
    "description": "Get current temperature",
    "parameters": {
      "type": "object",
      "properties": {
        "latitude": {
          "type": "string",
          "description": "latitude of location of interest"
        },
        "longitude": {
          "type": "string",
          "description": "longitude of location of interest"
        }
      },
      "required": [
        "latitude",
        "longitude"
      ]
    }
  }
}
```

# Updating database schema

Launch an interactive SQLite session to update our database schema:
```bash
server$ cd ~/agentic/harnessd
server$ sqlite3 harnessd.db
```

The update is to add support for LLM tool calls:
1. create a `calls` table to hold individual tool call and its result:
    - the `id` field holds the `toll_call_id` the LLM sent with its tool call. The result of a tool call must carry the same `id` assigned to its corresponding tool call,
    - the `idx` field is the ordering (`index`) in which a tool call is listed in the tool call array sent by an LLM. Its value is always 0 if the LLM only makes calls one at a time; when the LLM makes calls in parallel, the returning results must be put in the same order as how the calls were ordered in array.
    - `turnID` associates tool calls and results with the prompt-completion "conversation" turn they are a part of,
    - `name`, `arguments`, `results` are those of each function/tool,
    - `call_ts` and `result_ts` are the timestamps when the call and its results are entered into the database.
    - a *foreign key* preventing addition to the `calls` table with an invalid `turnID` and deletion of the `turnID` entry in the `turns` table if there're entries with the same `turnID` in the `calls` table. <!-- ON DELETE CASCADE can be appended to the foreign key declaration to cause deletion of parents to delete children -->
2. a trigger to timestamp the toll call result, 
3. an index `calls_idx` to speed up selecting from the `calls` table by `turnID` or the call order (`idx`), and
4. a table containing front-end agent's tools, `tools`, which is always looked up by its primary key and hence no need for an additional index.

```sql
sqlite> CREATE TABLE calls (
    id TEXT PRIMARY KEY,
    idx INTEGER NOT NULL,
    turnID INTEGER NOT NULL,
    name TEXT NOT NULL,
    arguments TEXT NOT NULL,
    result TEXT,
    call_ts INTEGER NOT NULL DEFAULT (unixepoch()),
    result_ts INTEGER,
    FOREIGN KEY(turnID) REFERENCES turns(turnID)
);
sqlite> CREATE TRIGGER result_ts_trg
AFTER UPDATE OF result ON calls
WHEN NEW.result IS NOT NULL AND OLD.result IS NULL
BEGIN
    UPDATE calls
    SET result_ts = unixepoch()
    WHERE id = NEW.id;
END;
sqlite> CREATE INDEX calls_idx ON calls(turnID, idx);
sqlite> CREATE TABLE tools (
    appID        TEXT PRIMARY KEY,
    schemas BLOB,
    timestamp    INTEGER NOT NULL DEFAULT (unixepoch())
);
```

If you want to view your `turns` and `calls` tables as one in SQLite CLI,
you can create a view:
```sql
sqlite> CREATE VIEW turns_calls AS 
SELECT 
    t.turnID, t.appID, t.prompt, t.reasoning, t.completion,
    c.id, c.idx, c.name, c.arguments, c.result
FROM turns t
LEFT JOIN calls c USING (turnID);
```
Since we created the view by joining the two tables, each parent (`turns`) entry referenced by
multiple child (`calls`) entries will be duplicated in the output. It doesn't mean they're stored
duplicated in the database. You can also add the timestamps to the view as we did for the
`turns_tsz` view, but that will make the resulting view very wide on the screen. 

You can then `SELECT` on this view, e.g.,
```sql
sqlite> SELECT * from turns_calls;
```

To enforce the foreign key deletion rules, you must turn on `foreign_keys` pragma for each
database connection. To do this on the SQLite CLI:
```sql
sqlite> PRAGMA foreign_keys=ON;
```
To do this automatically on every launch of the CLI, run:
```bash
server$ printf "\nPRAGMA foreign_keys=ON;\n" >> ~/.sqliterc
```
We will see how to enforce foreign key deletion rules this in your `harnessd` later.

To delete all entries from all tables, in order, due to use of `FOREIGN KEY`, followed by a vacuum:
```sql
sqlite> delete from calls; delete from turns; delete from tools; vacuum;
```

# Web server

To implement tool calling on `harnessd`, first we need to prepare your git repo.
If you have come here directly from the `llmChat` tutorial and have not created
an `llmChat` baseline tag for your repo, please do so first by following the instructions
in the [Create Tag](getting-started-github#%EF%B8%8F-how-to-create-and-push-a-git-tag) section
of our Git repo guide. Otherwise, your repo should have the `llmChat`
baseline tag already defined, create a new tag for your `llmPlay` project 1 following
the same instructions.

Since we're starting this tutorial by working on the back end first, we'll
follow the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend)
instructions of the Git repo branching guide to set up your `llmTools` (`<NEW_ASSIGNMENT_BRANCH>`)
tutorial off the `llmChat` (`<BASELINE_TAG>`) tutorial.

Once you have your git repo set up, please click the relevant link for the web framework 
of your choice, and return here afterwards to test your server:

<span style="display:block;text-align:center">| 
[Go](llmtools-go) | [Python](llmtools-py) | [Rust](llmtools-rs) | [TypeScript](llmtools-ts) |
</span>

# **TODO (Graded!)**

Add a `/weather` API to test your back-end call to the OpenMeteo API. The API should accept
an HTTP request with the following `application/json` body:
```json
{
    "lat": "42.292098",
    "lon": "-83.715880"
}
```
where the values for the `"lat"` and `"lon"` keys can be any valid lat/lon values.

The API handler must:
1. make a call to the provided `getWeather()` function, with the lat/lon
in the JSON body as arguments, and 
2. return the string returned by `getWeather()` as `text/plain` body in an HTTP response.

You can test the `/weather` API using Apidog or `curl`:
```console
laptop$ curl -X POST -H "Content-Type: application/json" -H "Accept: application/json" -d '{ "lat": "42.292098", "lon": "-83.715880" }' -kL https://YOUR_SERVER_IP/weather
```
but not on your front-end app.

You should see something like "Weather at lat: 42.28831, lon: -83.700775 is 70.5ºF" returned. (The lat/lon in the result are those of the closest weather station and would not exactly match the ones provided in the prompt.)

# Testing <tt>/llmtools</tt> API

You can also test your back end's handling of resident tools. As usual, you can use either graphical tool such as Apidog or CLI tool such as `curl`. In Apidog, point your
`POST` request to `https://YOUR_SERVER_IP/llmtools` with this `Body > raw` JSON:
```json
{
    "appID": "edu.umich.DUMMY_UNIQNAME",
    "model": "qwen3.5:9b",
    "messages": [
        { "role": "user", "content": "What is the weather at lat/lon 42.292098/-83.715880?" }
    ],
    "stream": true
}
```

As with the `/weather` API, you should see something like "Weather at lat: 42.28831, lon: -83.700775 is 50.5ºF" returned to you.

This is only a limited test of your back-end resident tool. A full test of tool calling with both
resident and non-resident tool calls would have to wait until your front end is implemented. Once
your front end is completed, you can do end-to-end testing, see [End-to-end
Testing](llmtools#end-to-end-testing) section of the spec.

And with that, you're done with your back end. Congrats!

<div class="primer-spec-callout info" markdown="1">

:point_right:**WARNING: You will not get full credit if your front end is not set up to work with your back end!**

Everytime you rebuild your Go or Rust server or make changes to either of your JavaScript or Python files, you need to restart `harnessd`:
```bash
server$ sudo systemctl restart harnessd
```

:warning:Leave your `harnessd` running until you have received your tutorial grade.

:point_right:**TIP**:
```bash
server$ sudo systemctl status harnessd
```
is your **BEST FRIEND** in debugging your server. If you get an HTTP error code `500 Internal Server Error` or if you just don't know whether your HTTP request has made it to the server, first thing you do is run `sudo systemctl status harnessd` on your server and study its output, including any error messages and debug printouts from your server.
</div>

Before you return to work on your front end, wrap up your work here by submitting your files to GitHub.

# Submitting your back end

Follow Step 4 of the [Track 1: Part 1](getting-started-github#part-1-start-on-the-ubuntu-server-backend) instructions above to commit and push your backend. Then follow instructions in the [Track 1: Part 2](getting-started-github#part-2-complete-on-the-macoswsl-laptop-frontend) section before you start work on the front end.

:warning:Go to the GitHub website to confirm that your back-end files have been uploaded to your GitHub repo. 

# References

- [Sequential Function Calls](https://jrmyphlmn.com/posts/sequential-function-calls)

<!-- 
- [How to Use the LLM for Streaming Responses and Tool Calling](https://apidog.com/blog/the LLM-streaming-responses-and-tool-calling/)
- [Streaming responses with tool calling](https://the LLM.com/blog/streaming-tool)

- [the LLM-mcp MCP Server: The Definitive Guide for AI Engineers](https://skywork.ai/skypage/en/the LLM-mcp-MCP-Server:-The-Definitive-Guide-for-AI-Engineers/1972585330623180800#part2)

- [WRONG: DOESN'T INCLUDE TOOLS IN RESPONSE? How to Implement LLM Tool-calling with Go and the LLM](https://dev.to/calvinmclean/how-to-implement-llm-tool-calling-with-go-and-the LLM-237g)
- [INCOMPLETE: no return result: "Tool Calling" and the LLM](https://k33g.hashnode.dev/tool-calling-and-the LLM)
-->

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated September 27th, 2026
