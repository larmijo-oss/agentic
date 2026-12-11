---
layout: spec
---
# <tt>Go</tt> with <tt>Echo</tt>

### [Cover Page](llmprompt)
### [Back-end Page](llmprompt-backend)

## Install <tt>Go</tt>

`ssh` to your server and download the latest version of <tt>Go</tt>:
Check <tt>Go</tt>'s [Downloads page](https://go.dev/dl/) for the latest version.
Replace the two instances of `1.27.0` below with the latest version:
```bash
server$ cd /tmp
server$ wget https://go.dev/dl/go1.27.0.linux-amd64.tar.gz
server$ sudo rm -rf /usr/local/go
server$ sudo tar -C /usr/local -xzf go1.27.0.linux-amd64.tar.gz
server$ sudo chmod -R go+rX /usr/local/go

```
> :warning:use <tt>Go</tt> version 1.26 or later for better CGo scheduling.

<!-- If you need the password for your `ubuntu` account to do `sudo`, you can run:
    ```bash
    server$ sudo su -
    server$ passwd ubuntu
    Enter new UNIX password:
    ```
    to [enter a new password for `ubuntu`](https://stackoverflow.com/a/60083007/).
-->

<details markdown="1">
  <summary>update</summary>

  To update to a later version of <tt>Go</tt>, repeat the instructions above---which would have you
  **manually delete** the existing <tt>Go</tt> folder (usually `/usr/local/go/`), so don't put any
  custom files there.

  To upgrade all dependent packages to their latest versions:
  ```bash
  server$ go get -u
  ```
</details>

First create and change into a directory where you want to keep your `harnessd` module:
```bash
server$ mkdir ~/agentic/harnessd
server$ cd ~/agentic/harnessd
```

Create a <tt>Go</tt> module called `harnessd`:
```bash
server$ go mod init harnessd
# output:
go: creating new go.mod: module harnessd
```

## <tt>main.go</tt>

Create a file called `main.go`:
```bash
server$ vi main.go
```

We will put the server and URL routing code in `main.go`, starting with the following 
import lines:
```go
package main

import (
	"log"
	"net"
	"net/http"
  	"time"

	"github.com/labstack/echo/v4"
	"github.com/labstack/echo/v4/middleware"
)

```

We create an `AppState` struct to hold states all API handlers need to access. For this tutorial,
the handlers only need to access our list of potential LLM runners, and the HTTP client to use to communicate with the LLMs. Add the following lines:
```go
type AppState struct {
    client     *http.Client
    runners    *LlmRunners
}

```

We instantiate a single `http.Client` to connect to the LLM runner. We set the client's
connection setup timeout to 5 secs so that a non-responding runner will not stall our LLM runner
selector. We keep a connection alive if the client is idle for up to 90 secs, to skip connection 
setup time following expected LLM interaction pattern. We also disable connection timeout to 
prevent an idle but incomplete SSE stream from being automatically ended. Define the server's
`main()` function with the following lines to start with:
```go
func main() {

	var client = &http.Client{              
		Timeout: 0 * time.Second,                    // allow long-lived SSE streams
		
		Transport: &http.Transport{
			DialContext: (&net.Dialer{               // conect time
				Timeout:  5 * time.Second,           // dead destination timeout
				KeepAlive: 30 * time.Second,         // sends TCP keepalive during connect time
			}).DialContext,
			TLSHandshakeTimeout: 30 * time.Second,   // for HTTPS connections
			ResponseHeaderTimeout: 90 * time.Second, // wait longer for busy provider (nvidia)

			MaxIdleConnsPerHost: 100,                // reuses open connections to the same host, default 2
			IdleConnTimeout:     90 * time.Second,   // ends open but idle connections		
			MaxIdleConns:        100,                // global idle, default unlimited
		},
	}

	// populate AppState

}
```

Next we attach the `client` above and an instance of our `LlmRunners()` to an `AppState` instance. 
Replace the comment `// populate AppState` with:
```go
	app := &AppState {
	    client: client,
	    runners: NewLlmRunners(),
	}

	// add route
```

We next create a *routing table* to hold the URL routing information needed by `Echo` and assign it
to a global variable `routes`. Create the following `Route` struct and put it **outside** your
`main()` function: 
```go
type Route struct {
    httpMethod  string
    urlPath    string
    urlHandler echo.HandlerFunc
}
```
then define the route to serve the HTTP POST request with URL endpoint `/llmprompt`. We route the
endpoint to the `llmprompt()` function. With each route, we specify which HTTP method is allowed for
the URL endpoint, in this case the endpoint accepts only HTTP POST requests. Replace the comment `//
add route` with: 
```go
	var routes = []Route {
			{"POST", "/llmprompt/", app.llmprompt},
	}

	// set up and launch server
```
Notice how we `llmprompt()` function as a method of the `AppState` instance. We give all handlers
access to the `AppState` instance by declaring them as *receiver methods* of the `AppState` struct
(see `handlers.go` below).

Staying in the `main()` function, set up the `Echo` server:
- disable printing the `Echo` banner on the console,
- load up the `routes` array above,
- set it to automatically reroute any URL specified without a trailing '/' to one 
  with trailing '/'; for example `https://YOUR_SERVER_IP/llmprompt` will be rerouted 
  to `https://YOUR_SERVER_IP/llmprompt/`,
- bind it to the default HTTPS port (443), 
- and assign it the `harnessd` certificate and key we created earlier.

Replace the comment, `// set up and launch server` with:
```go
	server := echo.New()
	server.HideBanner = true
	for _, route := range routes {
		server.Match([]string{route.httpMethod}, route.urlPath, route.urlHandler)
	}
	server.Pre(middleware.AddTrailingSlash())

	go func() {
	    err := server.StartTLS(":8080", //":443",
		"/etc/ssl/certs/mada-bundle.crt",
		"/etc/ssl/private/all-key.pem/key.pem")

		// Ignore http.ErrServerClosed so intentional shutdowns don't trigger a fatal crash
		if err != nil && err != http.ErrServerClosed { log.Fatal(err) }		
	}()

```
We launch the server on a separate goroutine so as not to block the graceful shutdown setup later.

We're done with `main.go`.  Save and exit the file.

### <tt>handlers.go</tt>

We implement URL path API handlers in `handlers.go`:
```bash
server$ vi handlers.go
```
Start the file with the following imports:
```go
package main

import (
    "bytes"
    "fmt"
    "io"
    "log"
    "net/http"

    "github.com/goccy/go-json"
    "github.com/labstack/echo/v4"
)

```

Next define the following structures `llmprompt()` will use to handle client's OpenAI request messages. Add
these lines right below the import block:
```go
type Message struct {
	Role    string `json:"role"`
	Content *string `json:"content"`
}

type OpenAIRequest struct {
	Model    string          `json:"model"`
	MaxTokens *int           `json:"max_tokens,omitempty"` // don't cut off reasoning stream
	Messages json.RawMessage `json:"messages"`
	Stream   bool            `json:"stream"`
}
```

We add logging functions to print to console results of handling each HTTP request:
```go
func logOk(c echo.Context, runner string, model string) {
    log.Printf("[Echo] | %v | %s | %s:%s | %s %s", http.StatusOK, c.RealIP(), runner, model, c.Request().Method, c.Request().RequestURI)
}

func logInfo(c echo.Context, runner string, model string, errcode int, msg string) {
    log.Printf("[Echo] | %v | %s | %s:%s | %s", errcode, c.RealIP(), runner, model, msg)
}

func logServerErr(c echo.Context, err error) error {
    log.Printf("[Echo] | %v | %s | %s %s %s", http.StatusInternalServerError, c.RealIP(), c.Request().Method, c.Request().RequestURI, err.Error())
    return c.JSON(http.StatusInternalServerError, err.Error())
}

func logClientErr(c echo.Context, errcode int, err error) error {
    log.Printf("[Echo] | %v | %s | %s %s %s", errcode, c.RealIP(), c.Request().Method, c.Request().RequestURI, err.Error())
    return c.JSON(errcode, err.Error())
}
```

We add a `flushWriter` wrapper for Echo's writer. Echo buffers writes into ~4 KB chunks before sending them, which would make streaming LLM response stutter. Wrapping its writer in `flushWriter` forces Echo to `Flush()` each `Write()` as it occurs, restoring the typewriter-style streaming of LLM completion.
```go
// flushWriter forwards Write to the Echo response and flushes after
// each write so SSE events are forwarded to the client as they arrive.
type flushWriter struct{ response *echo.Response }

func (fw flushWriter) Write(p []byte) (int, error) {
    n, err := fw.response.Writer.Write(p)
    fw.response.Flush()
    return n, err
}
```

We next define the handler `llmprompt()`, which calls `routePrompt()` to pick an LLM runner from a
ranked list, sends the message from the client to the LLM runner, and returns the LLM
runner's response to the client. To give `llmprompt()` access to `AppState`, we declare it as a *receiver method* of `AppState`.
```go
func (app *AppState) llmprompt(c echo.Context) error {
    var openAIRequest OpenAIRequest
	if err := json.NewDecoder(c.Request().Body).Decode(&openAIRequest); err != nil {
		return logClientErr(c, http.StatusBadRequest, err)
	}
	
	response, err := routePrompt(c, app, &openAIRequest)
	if err != nil {
        return logClientErr(c, http.StatusTooManyRequests, err) 
	}
	defer response.Body.Close()
   
	// pass upstream body straight through
	res := c.Response() 
	res.Header().Set(echo.HeaderContentType, "text/event-stream")	
	// io.Copy streams chunks efficiently without loading the whole response in RAM
	if _, err := io.Copy(flushWriter{res}, response.Body); err != nil {
		return logServerErr(c, err)
	}
	return nil
}
```

<details markdown="1">
  <summary>Receiver method</summary>

Receiver methods can access the instance (the *receiver*) of the struct they are attached to. In Go,
this is the way to declare functions as struct methods. It facilitates structual subtyping ("duck
typing") to achieve interface-based polymorphism, though unlike in TypeScript, you're limited to
duck taping methods to struct, you cannot add or delete the fields of a struct. 
</details>

### <tt>routePrompt()</tt>

In `routePrompt()`, since different runners provide different models, we patch the `model` field
of the incoming `openAIRequest`, carrying the user's prompt, to the model available at the runner.
We have passed `openAIRequest` object by reference so as to avoid copying. Yet in
`routePrompt()` we don't want to mutate the incoming `OpenAIRequest` instance, for two reasons:
first, if we fail to receive completion from all hosted LLMs and need to fall back on our local
runner, we will need to restore the `model` to the one from the user. We need the original `model`
immutable while looping through the runners. Second, in later tutorials, we may call `routePrompt()`
multiple times in a loop to process a single user prompt. For the same reason above, we need the
original model in subsequent passes through the loop. To achieve the immutability of `openAIRequest`
while providing a different `model` *when sending the request to an LLM runner*, we use *struct embedding* with *field shadowing*. 

<details markdown="1">
  <summary>Struct embedding and field promotion and shadowing</summary>

When struct is embedded into an *anonymous field* (`*OpenAIRequest` without naming the field, e.g.,
`openAIRequest *OpenAIRequest`), its fields are *promoted* to the embedding struct, so that you can
access them with a single dot notation as if they were fields of the embedding struct. A *shadow*
field must the same name as the native field it shadowing and takes precedence over the native
field. However, the type of the shadow field can be different from that of the native field.
For the purposes of serialization, both shadow and native field must have the same name in their
`json:` tags, else the shadowing won't take, even if the field names are the same.
In Go, *struct embedding* with *field shadowing* is the way to achieve
composition/delegation, while *field promotion* gives it the flavor of subtyping. 
</details>

Once we have made a shadowed copy of embedded `openAIRequest`, we retrieve our list of potential LLM runners from the `AppState` passed to `routePrompt()` (`app`).
Then for the runner we're communicating, we assemble together a
request addressed to the runner's OpenAI-compatible API end point, along with the preloaded API key
for that runner, and send it to the LLM runner. We also retrieve the `client` to communicate
with the LLM runner from the `AppState`.
```go
// performs the LlmRunners round-robin;
// returns the LLM response on success; caller must close response.Body.
func routePrompt(c echo.Context, app *AppState, openAIRequest *OpenAIRequest) (*http.Response, error) {
    // openAIRequest is passed by value with shalow copy
    req := c.Request()

    // requestBody is assigned an "anonymous shadowed embedded struct literal" 
    // or a "composite literal of a shadowed anonymous struct with an embedded 
    // anonymous field"
	requestBody := struct {	            // anonymous struct
		*OpenAIRequest			        // anonymous field to embed *OpenAIRequest
		Model string    `json:"model"`  // shadowing `model` by its *json name*
	}{ OpenAIRequest: openAIRequest}   // a struct literal, model not initialized

	client := app.client
	runners := app.runners
	for _, runner := range runners.RoundRanked() {
		// patch the "model" field with the model available for this runner,
		// if specified, else restore original model that came with request.
		if runner.Model != "" { 
		    requestBody.Model = runner.Model 
		} else {
		    requestBody.Model = openAIRequest.Model 
		}
		
		requestJson, err := json.Marshal(requestBody)
		if err != nil { continue }
   
		request, err := http.NewRequestWithContext(
			req.Context(), // propagate client disconnects!
			req.Method,
			runner.Api.Url+"/v1/chat/completions",
			bytes.NewReader(requestJson),
		)
		if err != nil { continue }
   
		request.Header.Set("Content-Type", "application/json") // prevents web app firewall (WAF) block
		if runner.Api.Key != "" {
			request.Header.Set("Authorization", "Bearer "+runner.Api.Key)
		}
   
		response, err := client.Do(request)
		if err != nil {
			// catch network/connection errors and failover
			logInfo(c, runner.Api.Url, runner.Model, http.StatusProcessing,
				"Connection error: "+err.Error()+" Trying another one.")
			continue
		}
   
		// If rate limited or server error, 'continue' advances the iterator
		if response.StatusCode != http.StatusOK {
			logInfo(c, runner.Api.Url, runner.Model, response.StatusCode,
				"Server error. Trying another one.")
			response.Body.Close() // cleanup: prevent goroutine leaks!
			continue
		}
   
		// Success! Return upstream response to caller
		logOk(c, runner.Api.Url, runner.Model)
		return response, nil
	}
   
	// If the for-loop naturally finishes without returning, we are exhausted.
	return nil, 
		fmt.Errorf("All available LLM providers are rate limited or offline.")
}

```
If we fail to connect to the LLM runner, we log the error and try the next runner on our list. If
connection is successful but the runner returns any kind of error, including being rate limited, we
again log the error and try the next runner on our list. If the runner completes the prompt, we log
the success and return the completion to be forwarded to the user. If we've exhausted all the
runners on our list but couldn't find any to complete the prompt, we log the error and inform the
client.

We're done with `handlers.go`.  Save and exit the file.

## <tt>runners.go</tt>

Your harness needs to connect to an LLM to perform prompt completion. This part of the tutorial
connects the harness to an LLM runner of your choice. If you have a list of available LLM runners,
we do a weighted-random round-robin selection to pick a runner to complete each incoming
HTTP-request. You can also provide a locally provisioned LLM runner to fall back to in case no
cloud-based runners are available. Once set up, we will be using the runner selector for the rest of
the term.

We list the available LLM runners, its base URL, the environment variable name holding its API key,
and models you want to use at each runner in a configuration file. The code will expects to find
this file at the path stored in the global constant `RUNNERS_CONFIG`. You can download and install a
sample [`runners.toml`](runners.toml) in your `RUNNERS_CONFIG`. The sample configuration file lists
LLM runners with a free tier. You have to provide your own API key for each runner in an environment
variable, listed in the configuration file. If you have a subscription to other LLM runners (such as
Claude or ChatGPT), you can add them to the list. If you have provisioned for a local LLM, as shown
in [llmprompt-backend](llmprompt-backend#appendix-a), as your ultimate fallback server, set the
`url` of the `"local"` entry in the `runners` array to `https://localhost:11433`. 

Create `runners.go`:
```bash
server$ vi runners.go
```
Start the file with the following imports.
```go
package main

import (
	"cmp"
	"log"
	"math"
	"math/rand/v2"
	"os"
	"slices"

	"github.com/pelletier/go-toml/v2"
)
```

Specify where you want the runner configuration file to be stored:
```go
const RUNNERS_CONFIG = "/home/ubuntu/agentic/runners.toml"

```

We use `pelletier/go-toml/v2` to deserialize and validate TOML content from a string. We put in the Go struct `LlmRunnerAPI` a deserialized and validated runner's `api` entry from the list of `apis`.
```go
type LlmRunnerAPI struct {
   	Url string
	Key string
}
```

Next we define a struct, `LlmRunner`, to hold an entry in the list of `runners`. Each LLM runner
hosts a different set of models. Put the string that identifies the model you want to use on the LLM
runner in the `model` field of a `runners` array entry in the configuration file. We will patch
the `"model"` field of user's prompt with this string before sending it to this runner. If you want
the option to run multiple models from the same runner, create a separate entry for each model. The
`weight` field records the priority you want to give to this model. The value of the `weight` should
be in the range \[0.0, 1.0\], with 1.0 being the highest priority. If a model hosted by `Runner A`
has a weight of `0.8` and two models hosted by `Runner B` each has a weight of `0.5`, you may see
`Runner B` selected more frequently in your trace. The weights don't have to add up to 1.0. Add the
following code to your file: 
```go
type LlmRunner struct {
    Api    LlmRunnerAPI
	Model  string
	Weight float64
}
```
Unlike the `LlmRunnerAPI` case, however, the Go struct to hold the `runners` entries have a
different structure than what's in the TOML configuration file. In the configuration file, the `api`
field simply names the runner's entry in the `apis` list, whereas in the Go struct, the `api`
entry so named is copied from the `apis` list to the `runners` list. Since the two structures are
different, we need to specify another structure to describe what's in the configuration file: 
```go
type RawRunner struct {
    Api    string  `toml:"api"`
    Model  string  `toml:"model"`
    Weight float64 `toml:"weight"`
}
```

Next, we define another struct to specify the two arrays expected in the whole configuration TOML file:
```go
type RawRunners struct {
    Apis    map[string]LlmRunnerAPI `toml:"apis"`
    Runners []RawRunner             `toml:"runners"`
}
```

The data ingested into `RawRunners` will be *dehydrated* into fields `runners` and `local` of the
Go struct, `LlmRunners`. Note that `LlmRunners` also has a different structure than `RawRunners`: we
don't need to keep the `apis` list around once we have copied its contents into the `runners` list. And
we also designate a `local` LLM as the fallback router, if one is provisioned.
```go
type LlmRunners struct {
    Runners []LlmRunner
    Local   *LlmRunner
}
```

The weighted-random round-robin selection is implemented as returning a simple array of pointers to
`LlmRunner`. If the selected runner cannot complete the prompt, we move on to the next one on the
list. Failover runners are also selected in a weighted random, round-robin manner. Add the following
code to create an iterable list of `LlmRunner`s: 
```go
// The Schwartzian Transform (Decorate-Sort-Undecorate)
// returns a runners array weighted-randomized per HTTP-request to load balance
func (llmRunners *LlmRunners) RoundRanked() []*LlmRunner {
    // Calculate the Efraimidis and Spirakis A-Res scores based on weights
	// Each runner gets a randomized score that, when sorted, determines
	// the fallback order for each HTTP-request.
	// Each HTTP-request gets a different ordered list, effecting the
	// round-robin selection of runners across HTTP-requests.
	//
	// decorate: bind scores to pointers (zero-copy sorting)
	type decorated struct {
		score float64
		runner *LlmRunner
	}

	scored := make([]decorated, len(llmRunners.Runners))
	for i := range llmRunners.Runners {
		weight := llmRunners.Runners[i].Weight
		if weight <= 0.0 {
			weight = 1e-9
		}
		
		scored[i] = decorated{
			score: -math.Log(rand.Float64()) / weight,
			runner: &llmRunners.Runners[i],
		}
	}

	// Sort ascending
	slices.SortFunc(scored, func(a, b decorated) int {
		return cmp.Compare(a.score, b.score)
	})

	// undecorate: extract and yield just the ordered references
	numrunners := len(llmRunners.Runners)
	if llmRunners.Local != nil {
		numrunners++
	}

	runners := make([]*LlmRunner, 0, numrunners)
	for _, item := range scored {
		runners = append(runners, item.runner)
	}

	// append the local fallback if it exists
	if llmRunners.Local != nil {
		runners = append(runners, llmRunners.Local)
	}

	return runners
}

```

Finally, `NewLlmRunners()` reads in the configuratoin file and initializes the list of runners: 
```go
func NewLlmRunners() *LlmRunners {
    log.Printf("Reading %s", RUNNERS_CONFIG)
    
	// ingest runners config file
	toml_str, err := os.ReadFile(RUNNERS_CONFIG)
	if err != nil {
	    log.Panicf("Config file not found at %s: %v", RUNNERS_CONFIG, err)
	}
    
	var rawRunners RawRunners
	if err := toml.Unmarshal(toml_str, &rawRunners) ; err != nil {
	    log.Panicf("Failed to parse TOML config file: %v", err)
	}

	// build each runner's base url and API key (fetched from the environment)
	// build a new map of only the ACTIVE ones
	apis := make(map[string]LlmRunnerAPI)
    
	for runner, api := range rawRunners.Apis {
		key := os.Getenv(api.Key)
		
		if len(key) > 0 {
			log.Printf("Runner %s ACTIVE\n", runner)
			api.Key = key
			apis[runner] = api
		} else if runner == "local" {
   	        if api.Url != "" {
				log.Printf("Local runner %s ACTIVE with API key '%s'\n", api.Url, api.Key)
				apis[runner] = api
 			} else {
 			    log.Printf("Local runner INACTIVE. No URL")
 			}
		} else {
			log.Printf("Runner %s INACTIVE: NO '%s'\n", runner, api.Key)
		}
	}
    
	if len(apis) == 0 {
	    log.Panicf("CRITICAL: No API keys found and no local LLM configured. Terminating process.")	
	}
    
	// construct the full list of potential runners
	runners := LlmRunners{
		Runners: make([]LlmRunner, 0), 
	}
    
	for _, runner := range rawRunners.Runners {
	    // a "local" entry in runners would cause local to be 
        // tried twice in iter() -- instead, the local field below 
        // is the sole, always-last fallback representation
        // (entry model/weight ignored).
        if runner.Api == "local" { continue }
  		// skips this runner if its API isn't in the (ACTIVE) apis
		api, ok := apis[runner.Api]
		if !ok { continue }
    
		runners.Runners = append(runners.Runners, LlmRunner{
			Api:    api,
			Model:  runner.Model,
			Weight: runner.Weight,
		})
	}
    
	if local, ok := apis["local"]; ok && local.Url != "" {
		runners.Local = &LlmRunner{
			Api:    local,
			Model:  "", // let agent set
			Weight: 1.0,
		}
	}
    
	return &runners
}

```
We're done with `runners.go`.  Save and exit the file.

## Build and test run

To build your server:
```bash
server$ go get   # -u  # to upgrade all packages to the latest version
server$ go build
```
:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an interpreted
language. This means you **must** run `go build` **each and every time** you make changes to your
code, for the changes to show up in your executable.


### Storing API keys

When we have only one or two environment variables to set, we can do it on the
command-line interface (CLI) right before running `harnessd`, e.g., 
```bash
server$ sudo LLM_RUNNER_API_KEY=YOUR_API_KEY node harnessd.js
```

When you have multiple API keys, however, this becomes impractical. A not very secure option is
to store your API keys in `/root/.bashrc` or `/root/.zshrc` (:warning: make sure you don't push
this file to your git repo!):  
```bash
server$ sudo su
# You are now root, note the command-line prompt changed from '$' to '#'.
# You can do a lot of harm with root privileges, so be very careful what you do here.
server# vi /root/.bashrc
```
Add these to the end of the file and provide your available API keys:
```bash
export CEREBRAS_API_KEY=""
export GEMINI_API_KEY=""
export GROQ_API_KEY=""
export MISTRAL_API_KEY=""
export NVIDIA_API_KEY=""
export OPENROUTER_API_KEY=""

export GOMEMLIMIT=320MiB
``` 

<!-- # export GOMAXPROCS=3   # if you had `Prefork` enabled and wanted to prefork 3 servers -->

After you add these environment variables to your `/root/.bashrc`, you'd have to do: 
```bash
server# source /root/.bashrc
```
to load them into your current shell. Subsequent `sudo su` will load them automatically.

Then you can just run your `harnessd`:
```bash
server# ./harnessd
# Hit ^C to end the test
server# exit
# So that you're no longer root.
server$
```
  
<details markdown="1">
  <summary><tt>dotenv</tt></summary>

The `dotenv` library is often used to read a `.env` file. However, common container,
serverless, and managed runtime platforms (such as AWS ECS/Fargate and Lambda, Cloudflare Workers,
Heroku, Kubernetes, Vercel, etc.), inject configurations directly into process memory, bypassing
physical files. We thus import environment variables directly from the parent (shell) process
when you run `harnessd` from the CLI or access them indirectly through a [`systemd` service configuration file](llmprompt-backend#automatic-harnessd-restart).
  
</details>

:warning:**Now return to the back-end cover page to complete a [TODO item](llmprompt-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmprompt` API"
section. **You must complete the TODO to get full credit for this tutorial.**

## References
- [Working with <tt>Go</tt>](https://mkaz.blog/working-with-go/)
  - [Golang tutorial series](https://golangbot.com/learn-golang-series/)
    gentle and clear, though a bit out of date in parts now.
- [Running multiple HTTP servers in <tt>Go</tt>](https://medium.com/rungo/running-multiple-http-servers-in-go-d15300f4e59f)
- [Making a RESTful JSON API in <tt>Go</tt>](https://thenewstack.io/make-a-restful-json-api-go/)
- [Golang Json Marshal Example](https://golang.cafe/blog/golang-json-marshal-example.html)
- [HTTP Status Code](https://go.dev/src/net/http/status.go)
- [Effective Error Handling in Golang](https://earthly.dev/blog/golang-errors/)
- [URL](https://pkg.go.dev/net/url#URL)
- [Single Host Reverse Proxy](https://fideloper.com/golang-single-host-reverse-proxy)

<hr>
Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, Ryan Chen, Sugih Jamin | Last updated October 27th, 2026
