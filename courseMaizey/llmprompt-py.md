---
layout: spec
---
# <tt>Python</tt> with <tt>Starlette</tt>

### [Cover Page](llmprompt)
### [Back-end Page](llmprompt-backend)

## Install `uv`

First confirm that you have Python version 3.14 or higher installed on your system:

```bash
server$ python3 --version
# output:
Python 3.14
```

<details markdown="1">
  <summary>Installing other versions of Python</summary>

:warning:Do NOT remove the Python that comes with Ubuntu.  Ubuntu relies on it.

To install other versions of Python:
```bash
server$ sudo add-apt-repository ppa:deadsnakes/ppa
server$ sudo apt update
server$ sudo apt install python3.14 # for example
```
To choose the version of Python as default:
```bash
server$ sudo update-alternatives --install /usr/bin/python python /usr/bin/python3<TAB> 0 # TAB for autocompletion
server$ sudo update-alternatives --config python3
# then type a selection number corresponding to the Python of choice.
```

See documentation on [deadsnakes personal package archive (PPA)](https://launchpad.net/~deadsnakes/+archive/ubuntu/ppa)

</details>

We'll be using [`uv`](https://docs.astral.sh/uv/) to manage Python package and project. 
It is reputably faster than other Python package management tools you may have used, 
such as `pip`, `pip-tools`, `pipx`, `poetry`, `pyenv`, `twine`, `virtualenv`, and others. 
```bash
server$ curl -LsSf https://astral.sh/uv/install.sh | sh
```

Confirm that `uv` is installed:
```bash
server$ uv --version
```

Use the `apt` package manager to install the `mimalloc` memory manager:
```bash
server$ sudo apt install libmimalloc3
```

## Create project and install dependencies

Create and change into a directory where you want to keep your `harnessd` project
and initialize the project:

```bash
server$ mkdir ~/agentic/harnessd
server$ cd ~/agentic/harnessd
server$ uv init --bare
```

Install the following packages:
```bash
server$ uv add granian 'httpx[http2]' msgspec starlette uvloop
```
<!-- http.client pydantic-core still needed? -->

<details markdown="1">
  <summary>update and upgrade</summary>

  To update `uv` and upgrade all project packages to the latest compatible version:
  ```bash
  server$ uv self update
  server$ uv sync --upgrade
  ```
</details>

## <tt>main.py</tt>

Create and open a file called `main.py`:
```bash
server$ vi main.py
```

Edit the file to add the following import lines:
```py
from httpx import AsyncClient, Timeout

from starlette.applications import Starlette
from starlette.routing import Route

import handlers
from runners import LlmRunners
```
We import our module `handlers` and `runners`, which we will define later.

We create a *routing table* to hold the URL routing information needed by `Starlette` and assign it
to a global variable `routes`. We define the route to serve the HTTP POST request with URL endpoint
`/llmprompt`. We route the endpoint to the `llmprompt()` function. With each route, we specify which
HTTP method is allowed for the URL endpoint, in this case the endpoint accepts only HTTP POST
requests: 
```py
routes = [
    Route('/llmprompt', handlers.llmprompt, methods=['POST']),
]

```
The function `llmprompt()` will be implemented in `handlers.py` later.

For now, staying in `main.py`, construct a `Starlette` web `server`, providing it the `routes`
array. We will use Starlette instance's `state` attribute to hold states all API handlers 
need to access. For this tutorial, the handlers only need to access our list of potential 
LLM runners and the HTTP
client to use to communicate with the LLMs. We instantiate a single `httpx.AsyncClient` to
connect to the LLM runner. We set the client's connection
setup timeout to 5 secs so that a non-responding runner will not stall our LLM runner 
selector. We disable all other timeouts to prevent an idle but incomplete SSE stream 
from being automatically ended.
```py
# must come after route definitions
app = Starlette(routes=routes)

app.state.runners = LlmRunners()
app.state.client = AsyncClient(
    # 5 s timeout on dead destination, but keep SSE streams open indefinitely        
    timeout=Timeout(connect=5.0, read=None, write=None, pool=None), http2=True)
```
We're done with `main.py`.  Save and exit the file.

### <tt>harnessd.py</tt>

Python's web server, including `Starlette` needs a gateway to "plug" HTTP to Python's Asynchronous
Server Gateway Interface (ASGI)--or WSGI, the synchronous version. The `uvicorn` gateway from the
author of `Starlette` is a popular choice, but unfortunately at the time of writing it supports only
HTTP/1.1. We run `Starlette` over the `Granian` gateway for its HTTP/2 support, which is
interoperable with `Starlette` thanks to the ASGI standard.

Create a `harnessd.py` file:
```bash
server$ vi harnessd.py
```
and create an instance of Granian `Server` to serve as the gateway between HTTP/2 and the `Starlette` web server:
```py
from granian.server import Server
from pathlib import Path

if __name__ == '__main__':
    Server(
        "main:app",
        address="0.0.0.0",
        port=443,
        interface="asgi",
        loop="uvloop",
        log_access=True,
        ssl_cert=Path("/home/ubuntu/agentic/harnessd.crt"),
        ssl_key=Path("/home/ubuntu/agentic/harnessd.key"),
        workers=1,
        workers_kill_timeout=3,
        respawn_failed_workers=True,
        respawn_interval=1.0,    
    ).serve()
```
We're done with `harnessd.py`.  Save and exit the file.

### <tt>handlers.py</tt>

We implement URL path API handlers in `handlers.py`:
```bash
server$ vi handlers.py
```
Start the file with the following imports:
```py
from http import HTTPStatus
import httpx
from httpx import RequestError, Response
import logging
import msgspec
from msgspec import DecodeError, Raw, Struct, field, json, structs
from starlette.background import BackgroundTask
from starlette.requests import Request
from starlette.responses import PlainTextResponse, StreamingResponse

```

Next define the following classes `llmprompt()` will use to handle client's OpenAI request messages. 
The `msgspec` package requires nested classes to be defined first, to avoid forward references.
Add these lines right below the import block: 
```py
class Message(Struct, omit_defaults=True):
    role: str
    content: str | None

class OpenAIRequest(Struct, omit_defaults=True):
    model:    str
    max_tokens: int | None = None   # don't cut off reasoning stream
    messages: Raw
    stream:   bool = False
    
```

We configure the Python standard logger and add a couple of logging functions to print to console
results of handling each HTTP request and, in the case of error, return a tuple of HTTP status code
and error message to the client: 
```py
logger = logging.getLogger("runner")
logging.basicConfig(level=logging.INFO) # Ensures WARNING logs go to standard output
logging.getLogger("httpx").setLevel(logging.WARNING)

def _logOk(clientIP: str, runner: str, model: str):
    logger.info(f"{clientIP} | {runner}:{model}")

def _logInfo(clientIP: str, runner: str, model: str, errcode: int, msg: str):
    logger.info(f"{errcode} | {clientIP} | {runner}:{model} {msg} |")

def _logClientErr(clientIP: str, errcode: HTTPStatus, errmsg: str) -> PlainTextResponse:
    logger.warning(f"{errcode.value} | {clientIP} |")
    return PlainTextResponse(status_code=errcode, content=errmsg)

```

We next define the handler `llmprompt()`, which calls `_routePrompt()` to pick an LLM runner from a
ranked list, sends the message from the client to the LLM runner, and returns the LLM
runner's response to the client. 
```py
async def llmprompt(request: Request):
    clientIP = request.client.host if request.client else "Unknown"
    try:
        openAIRequest = json.decode(await request.body(), type=OpenAIRequest)
    except DecodeError as err:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, f"Invalid JSON body: {err}")

    # forward prompt to LLM runner
    response = await _routePrompt(request, openAIRequest)
    if response is None:
        return _logClientErr(clientIP, HTTPStatus.SERVICE_UNAVAILABLE,
            "All available LLM providers are rate limited or offline.")
        
    # pass upstream body straight through.
    return StreamingResponse(response.aiter_raw(), 
        headers= { "Content-Type": "text/event-stream" },
        background=BackgroundTask(response.aclose))
        
```

### <tt>_routePrompt()</tt>

In `_routePrompt()`, since different runners provide different models, we patch the `model` attribute
of the incoming `openAIRequest`, carrying the user's prompt, to the model available at the runner.
Python passes object by reference. We don't want to mutate the incoming
`OpenAIRequest` instance, for two reasons: first, if we fail to receive completion from all hosted
LLMs and need to fall back on our local runner, we will need to restore the `model` to
the one from the user. So we need the original `model` immutable while looping through the runners.
Second, in later tutorials, we may call `_routePrompt()` multiple times in a loop to process a single
user prompt. For the same reason above, we need the original model in subsequent passes through the loop. To achieve
the immutability of `openAIRequest` while providing a different `model`, we use `msgspec`'s`structs.replace()` to make the shallow copy. 

Once we have made a shallow copy of `openAIRequest`, we retrieve our list of potential LLM runners
from the `state` attribute of Starlette's instance, `app.state`, which we access through the
incoming `request`. Then for the runner we're communicating, we assemble together a request
addressed to the runner's OpenAI-compatible API end point, along with the preloaded API key for that
runner, and send it to the LLM runner. We also retrieve the `client` to communicate with the LLM
runner from `request.app.state`. 
```py
# performs the LlmRunners round-robin; returns the raw upstream Response
# on success (caller must close it), or None if all runners are exhausted.
async def _routePrompt(request: Request, openAIRequest: OpenAIRequest) -> Response | None: # passed by reference, no copy

    clientIP = request.client.host if request.client else "Unknown"
    
    # make a shallow copy using replace(), so as not to mod openAIRequest
    requestBody = structs.replace(openAIRequest)

    client = request.app.state.client
    runners = request.app.state.runners
    for runner in runners:
        # patch the "model" field with the model available for this runner,
        # if specified, else restore original model that came with request.
        requestBody.model = runner.model or openAIRequest.model

        headers = {"Content-Type": "application/json"}
        if runner.api.key:
            headers["Authorization"] = f"Bearer {runner.api.key}"

        try:
            # async with client.send( // NOT send()
            # https://www.python-httpx.org/async/
            # Cannot use `async with`, instead we will close the response manually in
            # a background task after streaming is done (https://stackoverflow.com/a/73736138)
            response = await client.send(
                # client.build_request allows us to stream the response safely
                client.build_request(
                    method=request.method,
                    url=f"{runner.api.url}/v1/chat/completions",
                    headers=headers,
                    content=json.encode(requestBody),
                ), stream=True)

            # If rate limited or server error, continue advances the iterator
            if response.status_code != HTTPStatus.OK:
                _logInfo(clientIP, runner.api.url, runner.model, response.status_code, "Server error. Trying another one.")
                await response.aclose()  # cleanup: prevent client target connection leaks
                continue

            # Success! Return upstream response to caller
            _logOk(clientIP, runner.api.url, runner.model)
            return response

        except RequestError as e:
            # failover if network/connection error
            # user would have to deal with partial output if error mid-stream
            _logInfo(clientIP, runner.api.url, runner.model, HTTPStatus.PROCESSING,
                f"Connection error: {e}. Trying another one.")
            continue

    # If the for-loop naturally finishes without returning, we are exhausted.
    return None
```
If we fail to connect to the LLM runner, we log the error and try the next runner on our list. If
connection is successful but the runner returns any kind of error, including being rate limited, we
again log the error and try the next runner on our list. If the runner completes the prompt, we log
the success and return the completion to be forwarded to the user. If we've exhausted all the
runners on our list but couldn't find any to complete the prompt, we log the error and inform the
client.

We're done with `handlers.py`.  Save and exit the file.

## <tt>runners.py</tt>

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

Create `runners.py`:
```bash
server$ vi runners.py
```
Start the file with the following imports:
```py
from collections.abc import Iterator
import itertools
import math
import msgspec
from msgspec import Struct
import os
from pathlib import Path
import random
import sys
```

Specify where you want the runner configuration file to be stored:
```py
RUNNERS_CONFIG = "/home/ubuntu/agentic/runners.toml"

```

We use `msgspect` to deserialize and validate TOML content from a string. We put in the Python class `LlmRunnerAPI` a deserialized and validated runner's `api` entry from the list of `apis`.
```py
class LlmRunnerAPI(Struct):
    url: str
    key: str
    
```

Next we define a class, `LlmRunner`, to hold an entry in the list of `runners`. Each LLM runner
hosts a different set of models. Put the string that identifies the model you want to use on the LLM
runner in the `model` field of a `runners` array entry in the configuration file. We will patch
the `"model"` field of user's prompt with this string before sending it to this runner. If you want
the option to run multiple models from the same runner, create a separate entry for each model. The
`weight` field records the priority you want to give to this model. The value of the `weight` should
be in the range \[0.0, 1.0\], with 1.0 being the highest priority. If a model hosted by `Runner A`
has a weight of `0.8` and two models hosted by `Runner B` each has a weight of `0.5`, you may see
`Runner B` selected more frequently in your trace. The weights don't have to add up to 1.0. Add the
following code to your file:
```py
class LlmRunner(Struct):
    api: LlmRunnerAPI
    model: str
    weight: float
    
```
Unlike the `LlmRunnerAPI` case, however, the Python class to hold the `runners` entries have a
different structure than what's in the TOML configuration file. In the configuration file, the `api`
field simply names the runner's entry in the `apis` list, whereas in the Python class, the `api`
entry so named is copied from the `apis` list to the `runners` list. Since the two structures are
different, we need to specify another structure to describe what's in the configuration file: 
```py
class RawRunner(Struct):
    api: str
    model: str
    weight: float
    
```

Next, we define another struct to specify the two arrays expected in the whole configuration TOML file:
```py
class RawRunners(Struct):
    apis: dict[str, 'LlmRunnerAPI'] = {}
    runners: list[RawRunner] = []
    
```

The data ingested into `RawRunners` will be *dehydrated* into attributes `runners` and `local` of
the Pythion class, `LlmRunners`. We will define these attributes in the class's initializer. Note that
`LlmRunners` also has a different shape than `RawRunners`: we don't need to keep the `apis` list
around once we have copied its contents into the `runners` list. And we also designate a `local` LLM
as the fallback router, if one is provisioned.

The weighted-random round-robin selection is implemented as the `iter()` method of an `Iterator`
trait. If the selected runner cannot complete the prompt, we move on to the next one on the list.
Failover runners are also selected in a weighted-random round-robin manner. Add the following
code to create an iterable list of `LlmRunner`s:
```py
class LlmRunners:
    # The iterator that powers the `for runner in runners` loop:
    # to iterate through the runner array randomized per HTTP-request to load balance
    def __iter__(self) -> Iterator[LlmRunner]:
        '''
        Calculate the Efraimidis and Spirakis A-Res scores based on weights
        Each runner gets a randomized score that, when sorted, determines
        the fallback order for each HTTP-request.
        Each HTTP-request gets a different ordered list, effecting the
        round-robin selection of runners across HTTP-requests.
        '''
        scored = sorted( # sort ascending by score
            self.runners,
            key=lambda r: -math.log(random.random()) / (r.weight if r.weight > 0.0 else 1e-9)
        )
        
        if self.local:
            # lazily chain the local fallback as the last resort
            return itertools.chain(scored, (self.local,))
        
        # If no local fallback, just return the list iterator
        return iter(scored)

    # __init__()
```

Finally, `__init__()` reads in the configuratoin file and initializes the list of runners. Replace `# __init__()` comment with: 
```py
    def __init__(self):
        print(f"Reading {RUNNERS_CONFIG}")
        
        # ingest runners config file
        try:
            toml_bytes = Path(RUNNERS_CONFIG).read_bytes()
        except FileNotFoundError:
            raise ValueError(f"Config file not found at {RUNNERS_CONFIG}")
            
        rawRunners = msgspec.toml.decode(toml_bytes, type=RawRunners)
    
        # build each runner's base url and API key (fetched from the environment)
        # build a new dict of only the ACTIVE ones        
        apis: dict[str, LlmRunnerAPI] = {}
        
        for runner, api in rawRunners.apis.items():
            key = os.environ.get(api.key) if api.key != "" else None
            
            if key: # don't want empty string either
                print(f"Runner {runner} ACTIVE", file=sys.stderr)
                apis[runner] = LlmRunnerAPI(url=api.url, key=key)
            elif runner == "local":
                if api.url:
                    print(f"Local runner {api.url} ACTIVE. API key {api.key}", file=sys.stderr)
                    apis[runner] = api
                else:
                    print("Local runner INACTIVE. No URL", file=sys.stderr)
            else:
                print(f"Runner {runner} INACTIVE: NO '{api.key}'", file=sys.stderr)
                    
        if not apis:
            raise ValueError("CRITICAL: No API keys found and no local LLM configured.")
            
        # construct the full list of potential runners
        self.runners: list[LlmRunner] = [
            LlmRunner(api=api, model=runner.model, weight=runner.weight)
            for runner in rawRunners.runners
            # a "local" entry in runners would cause local to be 
            # tried twice in iter() -- instead, the local field below 
            # is the sole, always-last fallback representation
            # (entry model/weight ignored).
            if runner.api != "local"
            # skips this runner if its API isn't in the (ACTIVE) apis
            if (api := apis.get(runner.api)) is not None
        ]
    
        self.local: LlmRunner | None = None
        local = apis.get("local")
        if local is not None and local.url != "":
            self.local = LlmRunner(
                api=local,
                model="", # let agent set
                weight=1.0
            )

```
We're done with `runners.py`.  Save and exit the file.

## Test run

To test run your server, launch it from the command line:
```bash
server$ sudo su
# You are now root, note the command-line prompt changed from '$' to '#'.
# You can do a lot of harm with root privileges, so be very careful what you do here.
```

### Storing API keys

When we have only one or two environment variables to set, we can do it on the
command-line interface (CLI) right before running `python3 harnessd.py`, e.g., 
```bash
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# LLM_RUNNER_API_KEY=YOUR_API_KEY python3 harnessd.py
```

When you have multiple API keys, however, this becomes impractical. A not very secure option is
to store your API keys in `/root/.bashrc` or `/root/.zshrc` (:warning: make sure you don't push
this file to your git repo!):
```bash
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

export LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libmimalloc.so.3
export MIMALLOC_ARENA_RESERVE=320MiB
```
Note that we have also added an environment variable to point to the `mimalloc` memory allocator
we're using with `harnessd`. `Mimalloc` uses memory more efficiently and supports higher concurrency
than either the Python memory manager, Linux `malloc`, or `jemalloc`, especially for harness
architecture workloads. After you add these environment variables to your `/root/.bashrc`, you'd have
to do: 
```bash
server# source /root/.bashrc
```
to load them into your current shell. Subsequent `sudo su` will load them automatically.

Next activate the python virtual environment:
```bash
server# source .venv/bin/activate
```
Your prompt should change to indicate that you are
operating within a Python virtual environment. Now you can run your `harnessd`:
```bash
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# python3 harnessd.py
# Hit ^C to end the test
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# exit
# So that you're no longer root.
server$
```

<!--
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# granian --host 0.0.0.0 --port 443 --interface asgi --ssl-certificate /home/ubuntu/agentic/harnessd.crt --ssl-keyfile /home/ubuntu/agentic/harnessd.key --access-log --workers-kill-timeout 1 main:server
-->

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
- [uv: building Modern Python Projects](https://medium.com/@lmpo/from-chaos-to-clarity-building-modern-python-projects-with-uv-974bcde80c9b?sk=3cf136875bbb8cbc246dde30e3f42e54)
    - [UV Cheatsheet for Python Developers](https://tarzzotech.medium.com/2142bf6be8bf?sk=886409ebf033f5d109e06612bb30b9ee)
- [Python Modules can import each other cyclically](https://stackoverflow.com/a/11698542)
- [Granian](https://github.com/emmett-framework/granian?tab=readme-ov-file#rationale)
- [Starlette](https://www.starlette.io)
- [Exceptions](https://docs.python.org/3/tutorial/errors.html#exceptions)
- [HTTPX Async Support](https://www.python-httpx.org/async/)

<hr>
Prepared by Tiberiu Vilcu, Wendan Jiang, Alexander Wu, Benjamin Brengman, Ollie Elmgren, Luke Wassink, Mark Wassink, Nowrin Mohamed, Chenglin Li, Xin Jie 'Joyce' Liu, Yibo Pi, and Sugih Jamin | Last updated October 27th, 2026
