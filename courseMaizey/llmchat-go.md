---
layout: spec
---
# <tt>Go</tt> with <tt>Echo</tt>

### [Cover Page](llmchat)
### [Back-end Page](llmchat-backend)

## <tt>main.go</tt>

Change to your `harnessd` directory and edit `main.go`:
```bash
server$ cd ~/agentic/harnessd
server$ vi main.go
```

Add to your `import()` block to:
```go
	"database/sql"
	"database/sql/driver"
	"os"
	"os/signal"
	"syscall"

	"github.com/mattn/go-sqlite3"
```

### SQLite database setup

In your `AppState` struct, add the following field:
```go
    sql        *SQLStatements
```
and, outside the struct, add the path to the `harnessd.db` SQLite database file:
```go
const HARNESS_DB_PATH = "/home/ubuntu/agentic/harnessd/harnessd.db"
```

We configure the SQLite database to deliver the performance profile of in-memory database while
respecting the hardware constraints of a 1GB-RAM `*-micro` AWS/GCP instance.
The `sql.Register()`
function will panic if given duplicate names. By calling it in the process's `init()` function,
which Go runtime executes once upon launch, guarantees that the registration will be done exactly
once.
> :point_right:**We assume that the
persistent configurations of SQLite database (`page_size = 16384`, `journal_mode = WAL`,
`auto_vacuum=INCREMENTAL`) have been previously set up using he `sqlite3` CLI tool.**:warning:

Add before your `main()` function:
```go
func init() {
	// for a 1GB GCP/AWS micro instance running on bare-metal Ubuntu, no containerization.
	// mattn/go-sqlite3 opens a fresh connection per slot, so each ConnectHook
	// runs the appropriate PRAGMAs on every connection uniformly.
	sql.Register("harnessd_rw", &sqlite3.SQLiteDriver{
		ConnectHook: func(conn *sqlite3.SQLiteConn) error {
			_, err := conn.Exec(`
                PRAGMA busy_timeout = 5000;            -- 5 secs
                PRAGMA cache_size = -32000;            -- 32 MB
                PRAGMA mmap_size = 0;
                PRAGMA synchronous = NORMAL;
                PRAGMA journal_size_limit = 104857600; -- 100 MB                                
                PRAGMA temp_store = MEMORY;
                PRAGMA wal_autocheckpoint = 0;
            `, []driver.Value{})
			return err
		},
	})

	sql.Register("harnessd_ro", &sqlite3.SQLiteDriver{
		ConnectHook: func(conn *sqlite3.SQLiteConn) error {
			_, err := conn.Exec(`
                PRAGMA busy_timeout = 5000;
                PRAGMA cache_size = -32000;
                PRAGMA mmap_size = 0;
                PRAGMA temp_store = MEMORY;
            `, []driver.Value{})
			return err
		},
	})
}

```

Next we set up a write-pool with at most 1 connection, to avoid to avoid contention on SQLite's
file-global write lock, and a read-pool allowing up to 4 connections. We also validate and byte-compile some SQL statement(s), which we put into a helper struct `SQLStatements`. Add outside the other functions:
```go
// to hold precompiled SQL statements
type SQLStatements struct {
    insertTurn *sql.Stmt
    selectTurns *sql.Stmt
    updateTurn *sql.Stmt
}

func initDB() (*sql.DB, *sql.DB, *sql.DB, *SQLStatements) {
	var (
    	err error
    	wdb *sql.DB
    	rdb *sql.DB
    	waldb *sql.DB
	)

	// mode=rw/ro ensures SQLite errors out instead of creating a db if it doesn't exist.
	wdb, err = sql.Open("harnessd_rw", "file:"+HARNESS_DB_PATH+"?mode=rw")
	if err != nil {
		log.Fatalf("sqlite write open failed: %v", err)
	}
	// limit 1 write connection
	wdb.SetMaxOpenConns(1)
	wdb.SetMaxIdleConns(1)
	if err := wdb.Ping(); err != nil {
		log.Fatalf("sqlite write ping failed: %v", err)
	}
	
    // a dedicated maintenance connection
    waldb, err = sql.Open("harnessd_rw", "file:"+HARNESS_DB_PATH+"?mode=rw")
	if err != nil {
		log.Fatalf("sqlite write open failed: %v", err)
	}    
	waldb.SetMaxOpenConns(1)
	waldb.SetMaxIdleConns(1)
	if err := waldb.Ping(); err != nil {
		log.Fatalf("sqlite write ping failed: %v", err)
	}
	
	go waloop(waldb)
	
	// but read pool with 4 connections
	rdb, err = sql.Open("harnessd_ro", "file:"+HARNESS_DB_PATH+"?mode=ro")
	if err != nil {
		log.Fatalf("sqlite read open failed: %v", err)
	}
	rdb.SetMaxOpenConns(4)
	if err := rdb.Ping(); err != nil {
		log.Fatalf("sqlite read ping failed: %v", err)
	}

	// prepared SQL statements
	insertTurn, err := wdb.Prepare(`INSERT INTO turns (appID, prompt) VALUES (?, ?)`)
	if err != nil {
		log.Fatalf("prepare insertTurn failed: %v", err)
	}
	selectTurns, err := rdb.Prepare(
		`SELECT turnID, prompt, reasoning, completion FROM turns WHERE appID = ? ORDER BY turnID ASC`)
	if err != nil {
		log.Fatalf("prepare selectTurns failed: %v", err)
	}
	updateTurn, err := wdb.Prepare(
		`UPDATE turns SET completion = NULLIF(?, ''), reasoning = CASE WHEN ? = '' THEN reasoning ELSE COALESCE(reasoning || ' ', '') || ? END WHERE turnID = ?`)
	if err != nil {
		log.Fatalf("prepare updateTurn failed: %v", err)
	}

	sqlStatements := SQLStatements {
	    insertTurn: insertTurn,
		selectTurns: selectTurns,
		updateTurn: updateTurn,
	}
	
	return wdb, rdb, waldb, &sqlStatements
}
```

With `wal_autocheckpoint=0` above, we need a background loop to flush the write-ahead log, which we
set to run every minute. Add after `initDB()` above:
```go
func waloop(waldb *sql.DB) {
	ticker := time.NewTicker(time.Minute)
	for range ticker.C {
		// query plan analyzer optimization
		if _, err := waldb.Exec(`PRAGMA optimize=0x10002`); err != nil {
			log.Printf("PRAGMA optimize failed: %v", err)
		}
		
		// PASSIVE reuses flushed WAL blocks, file grows to high-water mark
		// PRAGMA journal_size_limit handles automatic OS file truncation
		if _, err := waldb.Exec(`PRAGMA wal_checkpoint(PASSIVE)`); err != nil {
			log.Printf("Routine PASSIVE checkpoint failed: %v", err)
		}

		// gate incremental vacuum by actual db freelist
		var freePages int
		if err := waldb.QueryRow(`PRAGMA freelist_count`).Scan(&freePages); err != nil {
			log.Printf("Failed to read freelist_count: %v", err)
		} else if freePages > 6400 {
		    // 100 MB for HDD, can lower to 20 MB for SDD
			// reclaim unused pages in batches (of 64) so as not to freeze the db
			if _, err := waldb.Exec(`PRAGMA incremental_vacuum(64)`); err != nil {
				log.Printf("PRAGMA incremental_vacuum failed: %v", err)
			}
		}
	}
}

```

In `main()`, before instantiating the new `client`, add the following lines to initialize
SQLite.
```go
	wdb, rdb, waldb, sqlStatements := initDB()
```	

We attach the prepared `sqlStatements` to the `AppState` instance to make them accessible to all
route handlers. Add the following line below `runners: NewLlmRunners()`:
```go
		sql: sqlStatements,
```

To perform graceful shutdown, we close the database connections, which also cleans up the SQLite
WAL files. Add the following to the end of your `main()`, after launching the
Echo server:
```go
	// Graceful shutdown: close DBs (flushes WAL) on SIGINT/SIGTERM.
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGINT, syscall.SIGTERM)

	<-stop
	_ = wdb.Close() 	// closes DB (flushes WAL)
	_ = rdb.Close()
	_ = waldb.Close()

```
We've set up SQLite, add the `/llmchat` route right after
the route for `/llmprompt` in the `routes` variable: 
```go
	{"POST", "/llmchat/", app.llmchat},
```

We're done with `main.go`.  Save and exit the file.

## <tt>handlers.go</tt>

Edit the file `handlers.go`:
```bash
server$ vi handlers.go
```

First add the following imports to the `import()` block at the top of the file:
```go
	"bufio"
	"context"	
	"database/sql"
	"unsafe"

```

Next add the following field to the top of the `OpenAIRequest` struct.
```go
	AppID    string    `json:"appID"`
```

And add the following structures `llmchat()` will use to handle OpenAI's JSON messages.
Add also the `SseEvent` type and constants (simulating `enum`) to help us keep track of SSE events: 
```go
type OpenAIDelta struct {
	Content          string `json:"content,omitempty"`
	Reasoning        string `json:"reasoning,omitempty"`
	ReasoningContent string `json:"reasoning_content,omitempty"`
}

type OpenAIChoice struct {
	Delta OpenAIDelta `json:"delta"`
}

type OpenAIResponse struct {
	Choices []OpenAIChoice `json:"choices"`
}

type SseEvent uint8
const (
	SseEventMessage SseEvent = iota // 0
	SseEventUnknown
)
```

To store the client's conversation context/history in the SQLite database, `llmchat()` first
confirms that the client has sent an `appID` to be used to tag its entries. Once we've confirmed
that the client has sent an `appID`, we insert the new prompt into our SQLite database, adding to the user's
conversation history with the LLM. The prompt is inserted as plain-text
JSON string to facilitate keyword search in later tutorials. It is stored as type BLOB in the
SQLite database. Here's `llmchat()`. Add it to the end of file:
```go
func (app *AppState) llmchat(c echo.Context) error {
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

	// save prompt to db in an atomic transaction
	cur, err := app.sql.insertTurn.ExecContext(ctx, openAIRequest.AppID, openAIRequest.Messages)
	if err != nil { return logServerErr(c, err) }
	turnID, err := cur.LastInsertId()
	if err != nil { return logServerErr(c, err)	}

	// reconstruct openAIRequest to be sent to LLM runner--add context:
    // retrieve all messages belonging to appID and 
    // insert them as one Messages array of openAIRequest.messages
    history, err := retrieveHistory(ctx, app.sql, openAIRequest.AppID)
    if err != nil { return logServerErr(c, err) }
    historyJson, err := json.Marshal(history)
    if err != nil { return logServerErr(c, err) }
    openAIRequest.Messages = json.RawMessage(historyJson)

   	// prepare response to send to client
   	res := c.Response()
	res.Header().Set(echo.HeaderContentType, "text/event-stream")
	
	// forward prompt to LLM runner
	response, err := routePrompt(c, app, &openAIRequest)
	if err != nil {	
        return logClientErr(c, http.StatusTooManyRequests, err) 
    }
    defer response.Body.Close() 

    // accumulate completion tokens and forward token stream to front-end agent

	// after the stream ends, save the accumulated completion

	return nil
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
the expensive deserialize/serialize round-trip is strictly necessary. 
We have defined a helper type, `Turn`, to hold the contents of each row. The function
`fromRow()` is a `receiver method` for type `Turn`. It retrieves from the 
current database row to the `Turn` instance of its receiver. Put the `Turn` type, its receiver method, and `retrieveHistory()`
**outside** of `llmchat()`. 
```go
type Turn struct {
	id         int64
	prompt     []byte
	reasoning  sql.NullString
	completion sql.NullString
}

func (turn *Turn) fromRow(rows *sql.Rows) error {
	return rows.Scan(&turn.id, &turn.prompt, &turn.reasoning, &turn.completion)
}

// retrieve all past messages by appID, ordered by insertion, 
// push them all into one Message array and return it
func retrieveHistory(ctx context.Context, sqlPrep *SQLStatements, appID string) ([]Message, error) {
	turnRows, err := sqlPrep.selectTurns.QueryContext(ctx, appID)
	if err != nil {
		return nil, err
	}
	defer turnRows.Close()
	var turns []Turn
	for turnRows.Next() {
		var turn Turn
		if err := turn.fromRow(turnRows); err != nil {
			return nil, err
		}
		turns = append(turns, turn)
	}
	if err := turnRows.Err(); err != nil {
		return nil, err
	}

	// create Messages array from prompt messages and reasoning and completion if present
	history := make([]Message, 0, 16)
	for _, turn := range turns {
		if len(turn.prompt) > 0 {
		    // deserialize per-turn prompt(s) into Message array and pushed to history
			var prompts []Message
			if err := json.Unmarshal(turn.prompt, &prompts); err == nil {
				history = append(history, prompts...)
			}
		}

        if turn.completion.Valid && turn.completion.String != "" {
			content := turn.completion.String
			if turn.reasoning.Valid && turn.reasoning.String != "" {
			    // if reasoning present, prepend it to completion			
				content = turn.reasoning.String + "\n\n" + content
			}
			history = append(history, Message{Role: "assistant", Content: &content})
		} // else, current turn, no assistant reply yet, not an error
	}
	return history, nil
}
```

In `llmchat()`, after reconstructing the conversation history, we re-use `routePrompt()` from the [`llmPrompt` tutorial](llmmprompt-ts#routeprompt) to send the reconstructed prompt to the LLM. We want
`routePrompt()` to automatically strip away `appID` from the JSON string it sends to the LLM (otherwise
the LLM will reject the request as being invalid). In `routePrompt()` add an `AppID` field to the
anonymous struct assigned to `requestBody`. We're adding this field to shadow the `AppID` in the
embedded `OpenAIRequest`. Recall that for the shadowing to take effect during serialization, the shadow
must have the same name in its `json:` tag as the native. Add to the anonymous struct assigned to
`requestBody` after the `*OpenAIRequest` field:
 ```go
		AppID bool      `json:"appID,omitempty"`   	
		    // shadowing json name "appID" with "empty" value, so will be omitted
			// strips AppID from openAIRequest to confom to OpenAI API 
```
By adding `omitempty` to the shadow's `json:` tag, `appID` will not be included in the stringified `requestBody`
if it has empty-equivalnt value, such as `false`, the default value for a `bool`.

Now we accumulate the completion tokens received from the LLM while also streaming them to the front-end agent. Back in `llmchat()`, replace `// accumulate completion (and reasoning) tokens and forward token stream to front-end agent` with:
```go    
	acc := newSseAccumulator()
	relaySse(ctx, response.Body, res, acc)
```

Once the stream is completed, we save the accumulated completion into the database. We will retrieve this completion from the database as part of subsequent prompt's context to be sent to the LLM. Following `// after the stream ends, save the accumulated completion` comment in `llmchat()` add:
```go
	completion := bytesToString(acc.tokens.Bytes())
	reasoning := bytesToString(acc.reasoning.Bytes())
	if len(completion) > 0 || len(reasoning) > 0 {	
		if _, err := app.sql.updateTurn.ExecContext(ctx, completion, reasoning, reasoning, turnID); err != nil {
			errMsg, _ := json.Marshal(err.Error())
			fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
			res.Flush()
		}
	}
```
If we encountered any error in the insertion above, we send an SSE error event to the client. The code also relies on
the following helper function.  Put it **outside** `llmchat()`:
```go
func bytesToString(b []byte) string {
	return unsafe.String(unsafe.SliceData(b), len(b))
}
```

The function `relaySse()` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. First we define the `SseAccumulator` helper struct. Put both **outside** `llmchat()`:
```go
type SseAccumulator struct {
	// WARNING: uses internal bytes.Buffer shared across calls,
	// so make a copy if you need to before reusing this struct.
	// Also not for concurrent use due to the sharing.
	tokens        bytes.Buffer
	reasoning     bytes.Buffer
}

func newSseAccumulator() *SseAccumulator {
    acc := &SseAccumulator{}
	acc.tokens.Grow(8192)
	acc.reasoning.Grow(8192)
	return acc
}

func relaySse(
	ctx context.Context,
	response io.Reader,
	res *echo.Response,
	acc *SseAccumulator,
) {
	reader := bufio.NewReader(response)
	var sseEvent SseEvent = SseEventMessage
	var eventName string

	for {
		line, readErr := reader.ReadBytes('\n')
		if readErr != nil {
		    // at end of stream, ReadBytes() returns readErr != io.EOF,
			// so readErr != nil but io.EOF is not an error,
			// but there shouldn't be an unprocessed partial last line:
			// SSE always ends stream after a full line (after `\n`).
			if readErr != io.EOF || len(line) > 0 {
				errMsg, _ := json.Marshal(readErr.Error())
				fmt.Fprintf(res, "event: error\ndata: %s\n\n", errMsg)
				res.Flush()
			}
			return
		}

		// trim trailing \n\r in-place
		for len(line) > 0 && (line[len(line)-1] == '\n' || line[len(line)-1] == '\r') {
			line = line[:len(line)-1]
		}

		// SSE events are delimited by "\n\n"
        // new SSE event, default to Message
		if len(line) == 0 {
			sseEvent = SseEventMessage
			eventName = ""
			continue
		}

		// parse SSE line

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
```go
        // parse SSE line
		splitAt := bytes.IndexByte(line, ':')
		if splitAt < 0 { continue }
		// separate out `tag: tagline` from the SSE line		
		tag := string(line[:splitAt])
		tagline := line[splitAt+1:]
		// drop the first leading space (per SSE spec)		
		if len(tagline) > 0 && tagline[0] == ' ' { tagline = tagline[1:] }

		// "tag" can only be "data" or "event"
		if tag == "data" {
		
		    // handle data line
		
		} else if tag == "event" {
			eventName = string(tagline)
			switch eventName {
			case "message", "Message", "MESSAGE":
				sseEvent = SseEventMessage
			default:
				sseEvent = SseEventUnknown
			}
		}

```

If the line carries OpenAI's `[DONE]` notification, we simply drop it. The front-end correctly handles SSE stream as specified, without the `[DONE]` notification.
Line carrying non-`Message` SSE event is forwarded verbatim to user and also stored in the database.
Replace `// handle data line` with:
```go
		    // OpenAI's `/v1/chat/completions` uses "data: [DONE]"
            // to indicate end of stream 		
			if bytes.Equal(tagline, []byte("[DONE]")) { continue }

			// multiple data lines can belong to the same event			
			if sseEvent == SseEventMessage {

                // handle Message (default) data line
                
			} else {
                // silent passthrough non-Message events, should not happen with 
                // /v1/chat/completions API; support for other APIs will likely 
                // require more extensive support for non-Message events.
				fmt.Fprintf(res, "event: %s\ndata: %s\n\n", eventName, tagline)
			}
			res.Flush()			

```

If the data line belongs to a `Message` (default) event, we convert it into an `OpenAIResponse`
type, accumulate the token carried by the message into a `completion` variable and yield clean SSE
(key:value) line to the front-end agent. Replace the comment, `// handle Message (default) data line` with:
```go
			    // OpenAI's `/v1/chat/completions` API requires that
                // a serialized JSON object follows a `data:` tag.			
				var openAIResponse OpenAIResponse
				if err := json.Unmarshal(tagline, &openAIResponse); err != nil {
				    fmt.Fprintf(res, "event: error\ndata: %s\n\n", err)
				} else {
				    // OpenAI defaults to generating only one completion choice 
                    // when the 'n' parameter is not included in OpenAIRequest				
					if len(openAIResponse.Choices) > 0 {
    					choice := openAIResponse.Choices[0]
    					delta := choice.Delta
                        // the following three fields usage should be mutually exclusive
    					if delta.Content != "" {
                            // assemble response tokens into full completion             
    						acc.tokens.WriteString(delta.Content)
    					} else if delta.ReasoningContent != "" {
                            // some models (e.g., Qwen, Deepseek) stream their reasoning             
    						acc.reasoning.WriteString(delta.ReasoningContent)
    					} else if delta.Reasoning != "" {
    						acc.reasoning.WriteString(delta.Reasoning)
    					}
					}
    				// convey LLM completion stream to client:
                    // yield clean SSE event (key:value line)
    				fmt.Fprintf(res, "data: %s\n\n", tagline)
				}				
```

We're done with `handlers.go`.  Save and exit the file.

## Build and test run

The `mattn/go-sqlite3` requires `gcc` to compile. Install or upgade it:
```bash
server$ sudo apt install gcc -U
```
You then enable CGO to interface C-based sqlite3 to your Go package and build your server:
```bash
server$ go get -u  # to upgrade all packages to the latest version
server$ CGO_ENABLED=1 go build -tags sqlite_omit_load_extension
```

Since we will always need to link sqlite when building the go executable going forward,
you may want to add the above as an alias in your `~/.zshrc`:
```bash
server$ echo "alias gobuild='CGO_ENABLED=1 go build -tags sqlite_omit_load_extension'" >> ~/.zshrc
server$ source ~/.zshrc
```

:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an interpreted language.  This means you **must** run `gobuild` **each and every time** you made changes to your code, for the changes to show up in your executable.

To run your server, assuming you have put your API keys in `/root/.bashrc` or `/root/.zshrc` as
part of the `llmPrompt` tutorial:
```bash
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover back-end spec provides instructions on [Testing `llmChat` API and SSE error handling](llmchat-backend#testing-llmchat-api-and-sse-error-handling).

## References
- [Server-Send Events (SSE)](https://echo.labstack.com/docs/cookbook/sse)
- [bufio.ScanLines](https://pkg.go.dev/bufio#ScanLines)
- [Go in Production: 20 Must-Know Performance Tuning Tips](https://leapcell.io/blog/go-production-performance-tips)
- [database/sql: transactions](https://pkg.go.dev/database/sql#Tx)

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, and Sugih Jamin | Last updated August 29th, 2026
