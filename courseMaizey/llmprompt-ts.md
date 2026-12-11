---
layout: spec
---
# <tt>TypeScript</tt> with <tt>Fastify</tt>

### [Cover Page](llmprompt)
### [Back-end Page](llmprompt-backend)

## Install Node.js

Set up `nodesource.com` as the source for `node.js`, to get the latest version.
Use the `apt` package manager to install the `mimalloc` memory manager along with
`node.js`:
```bash
server$ curl -sL https://deb.nodesource.com/setup_26.x | sudo bash -
server$ sudo apt update
server$ sudo apt install libmimalloc3 nodejs
server$ node --version
# confirm output:
v26.7.0
# or later
```

Install the `pnpm` package manager:
```bash
server$ curl -fsSL https://get.pnpm.io/install.sh | sh -
server$ source ~/.zshrc     # or ~/.bashrc if you're using bash
```

<details markdown="1">
  <summary>Installing other versions of Node.js</summary>

For other versions of Node.js, replace `26` in the `curl` command above with the version number you
want.

To remove Node.js installed from `nodesource.com`:
```
server$ sudo apt purge nodejs
server$ sudo rm /etc/apt/sources.list.d/nodesource.list
```

See documentations on [How to Install Node.js on Ubuntu](https://www.digitalocean.com/community/tutorials/how-to-install-node-js-on-ubuntu-22-04) and [How to remove nodejs from nodesource.com](https://askubuntu.com/a/629321)
</details><br/>

## <tt>package.json</tt> and <tt>tsconfig.json</tt>

First create and change into a directory where you want to keep your `harnessd` package:
```bash
server$ mkdir ~/agentic/harnessd
server$ cd ~/agentic/harnessd
```

Create the file `package.json` with the following content:
```json
{
  "type": "module",
  "scripts": {
    "build": "pnpm exec tsc && esbuild main.ts --bundle --platform=node --format=esm --external:better-sqlite3 --banner:js=\"import { createRequire } from 'module'; import { fileURLToPath } from 'url'; import { dirname } from 'path'; const require = createRequire(import.meta.url); const __filename = fileURLToPath(import.meta.url); const __dirname = dirname(__filename);\" --outfile=harnessd.js"
  },
  "devDependencies": {
    "typescript": "^7.0.2"
  }  
}
```
This allows use of `import` statements instead of `require()` of CommonJS and install `tsc`.

<!-- 
or to run as CJS:
- remove `"type": "module"` from package.json
- pnpm exec tsc && pnpm exec esbuild main.ts --bundle --platform=node --external:readline/promises --outfile=harnessd.cjs
-->

Install the following packages:
```bash
server$ pnpm install fastify http-status-codes smol-toml undici zod
server$ pnpm install -D esbuild @types/node typescript
server$ pnpm approve-builds # hit space, then enter, 'y', enter to approve building esbuild
```

Your `~/agentic/harnessd` directory should now contain the following:
```bash
node_modules/  package.json  pnpm-lock.yaml  pnpm-workspace.yaml
```

The `package.json` file should now contain (higher versions are ok):
```json
{
  "type": "module",
  "scripts": {
    "build": "pnpm exec tsc && esbuild main.ts --bundle --platform=node --format=esm --external:readline/promises --external:better-sqlite3 --banner:js=\"import { createRequire } from 'module'; import { fileURLToPath } from 'url'; import { dirname } from 'path'; const require = createRequire(import.meta.url); const __filename = fileURLToPath(import.meta.url); const __dirname = dirname(__filename);\" --outfile=harnessd.js"
  },
  "devDependencies": {
    "@types/node": "^26.4.0",
    "esbuild": "^0.28.2",
    "typescript": "^7.0.2"
  },
  "dependencies": {
    "fastify": "^5.12.1",
    "http-status-codes": "^2.3.0",
    "smol-toml": "^1.8.0",
    "undici": "^8.10.0",
    "zod": "^4.4.3"
  }
}
```
The `devDependencies` are used in development, not deployed in production. In our case, all the
`devDependencies` are for static type checking. The dependencies with `@types` prefix define the
types used in their corresponding native JavaScript modules that have no static typing information.
The file `package-lock.json` locks the dependencies to specific versions, to prevent automatically
incorporating later, breaking versions. The `node_modules` directory contains the module files of
both direct dependencies in `package.json` and indirect dependencies used by the direct
dependencies.

<details markdown="1">
  <summary>updates</summary>

[Updating packages downloaded from the registry](https://docs.npmjs.com/updating-packages-downloaded-from-the-registry):
```bash
server$ pnpm self-update
server$ pnpm outdated
server$ pnpm update # -g # to update globally
```
</details><br/>

Create a `tsconfig.json` configuration file for use by TypeScript:
```bash
server$ vi tsconfig.json
```
and put the following lines in it:
```js
{
  "compilerOptions": {
    // https://aka.ms/tsconfig for definitions

    // to use esbundler
    "noEmit": true,
    // save project graph for incremental build in tsconfig.tsbuildinfo
    "incremental": true,
    
    /* Language and Environment */
    "target": "esnext",                   // version of emitted JavaScript and compatible library
    "module": "esnext",                   // version of generated module code
    "moduleResolution": "bundler",        // how TypeScript looks up a file from module

    /* Interop Constraints */
    "verbatimModuleSyntax": true,         // transform and elide only imports/exports marked
                                          // "type"; the rest are emitted per the "module" setting
    "esModuleInterop": true,              // can import CommonJS modules; enables 'allowSyntheticDefaultImports'

    /* Lazy Iterator */
    "lib": ["ESNext"],
    
    /* Type Checking */
    "strict": true,                       // enable strict type-checking options    
    "alwaysStrict": true,                 // always enable all strict type-checking options
    "noImplicitAny": true,

    /* Null Check */
    "strictNullChecks": true,
    
    /* Type safe array access */
    "noUncheckedIndexedAccess": true,
    
    /* Completeness */
    "skipLibCheck": true,                  // skip type checking all .d.ts files

    /* Functions */
    "noImplicitReturns": true,    
    "noImplicitOverride": true,
    "strictFunctionTypes": true,
    "strictBindCallApply": true,

    "noImplicitThis": true,
    "useUnknownInCatchVariables": true,
  }
}
```
Save and exit `tsconfig.json`.

You have installed all packages and set up all configurations needed by the `harnessd` back end. 

## <tt>main.ts</tt>

Create a file called `main.ts`:
```bash
server$ vi main.ts
```

Edit the file to add the following import lines:
```ts
import Fastify from "fastify"
import type { FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface, RouteHandlerMethod } from "fastify"
import type { Http2SecureServer, Http2ServerRequest, Http2ServerResponse } from "node:http2"
import { readFileSync } from 'node:fs'       // import function
import type { AddressInfo } from 'node:net'  // import type
import { Agent, type Dispatcher } from 'undici'

import * as handlers from './handlers.js'    // import namespace
import { LlmRunners } from './runners.js'
```
We import our modules `handlers` and `runners`, which we will define later.

We will use the `FastifyInstance` to hold states all API handlers need to access. For this tutorial,
the handlers only need to access our logging function, our list of potential LLM runners, and the HTTP client to use to communicate with the LLMs. For logging, we also need to
save the client's IP address so that it is available at the end of Fastify's request handling.
We also specialize a number of Fastify's generic types to handle HTTP/2 traffic. 
Add the following lines:
```ts
declare module 'fastify' {
    interface FastifyInstance {
        client: Dispatcher        
        logRequest: () => this        
        runners: LlmRunners
    }
    interface FastifyRequest {
      clientIP: string;
    }    
}

export type Http2RouteHandler = RouteHandlerMethod<Http2SecureServer>
export type FastifyHttp2Instance = FastifyInstance<
    Http2SecureServer,
    Http2ServerRequest,
    Http2ServerResponse
>
export type FastifyHttp2Request = FastifyRequest<
    RouteGenericInterface,
    Http2SecureServer,
    Http2ServerRequest
>
export type FastifyHttp2Reply = FastifyReply<
    RouteGenericInterface,
    Http2SecureServer,
    Http2ServerRequest,
    Http2ServerResponse
>
```

We instantiate a single `undici.Agent` dispatcher to connect to the LLM runner. We set the dispatcher's
connection setup timeout to 5 secs so that a non-responding runner will not stall our LLM runner
selector. We keep a connection alive after it is terminated to reuse it for subsequent connections
to the same destination, to skip connection setup time. We also disable per-byte read deadline to prevent an idle but incomplete SSE stream from being automatically ended. Add the following lines:
```ts
try {
    // share a fetch dispatcher to the same destination to avoid
    // subsequent connection establishment handshake
    const client = new Agent({
        connect: { timeout: 5_000 }, // dead destination
        headersTimeout: 10_000,      // stalled upstream
        bodyTimeout: 0,              // keep SSE streams open indefinitely
        keepAliveTimeout: 90_000,    // reuse socket for the same destination
    })

    // start the Fastify server

} catch (error) {
    console.error(error) 
    process.exit(1) 
}

// logRequest function goes here

```

Next we instantiate a Fastify instance (`app`) and configure it to:
- serve HTTP/2 with the `harnessd` certificate and key you created earlier, and
- automatically reroute any URL specified with a trailing '/' to one 
  without a trailing '/'; for example `https://YOUR_SERVER_IP/llmprompt/` will be rerouted 
  to `https://YOUR_SERVER_IP/llmprompt`,

We also add the `logRequest()` function to our Fastify instance ("decorate" the instance) and 
invoke the function (we
will provide the function provided below). Next we attach the `client` above and an instance of 
our `LlmRunners()` to the Fastify instance. Replace the comment `// start the Fastify server`
with the following code:
```ts
    const app = Fastify({
        http2: true,
        https: {
            key: readFileSync("/home/ubuntu/agentic/harnessd.key"),
            cert: readFileSync("/home/ubuntu/agentic/harnessd.crt"),        
            allowHTTP1: true,
        },
        routerOptions: {
            ignoreTrailingSlash: true,
        },
        trustProxy: true,            // accept proxy-reported client IP (X-Forwarded-For)
        logger: { level: "error" },  // log only if server crashes
    })
        // log request
        .decorate('logRequest', logRequest)
        .logRequest()
        // add global states
        .decorate('client', client)
        .decorate('runners', new LlmRunners())

        // Routes follow
        .post("/llmprompt", handlers.llmprompt)

    // launch server

```
The line `.post("/llmprompt", handlers.llmprompt)` populates `Fastify`'s *routing table* to serve
the HTTP POST request with URL endpoint `/llmprompt`. We route the endpoint to the `llmprompt()`
function. Since we only allow HTTP POST requests for the `/llmprompt` endpoint, we pass the
`llmprompt()` handler to `post()`. The function `llmprompt()` will be implemented in `handlers.ts` later. 

Staying inside the `try` block, after setting up the Fastify `app`, we launch the Fastify server, 
binding it to the wildcard IP address (`0.0.0.0`, equivalent to `any`) and the default HTTPS
port (443). Replace `// launch the server` with: 
```ts
    app.listen({ host: "0.0.0.0", port: 443 }, (err, addr) => {
        if (err) {
            console.error(err) 
            process.exit(1) 
        }
        const address = app.server.address() as AddressInfo 
        console.log(`harnessd on https://${address.address}:${address.port}`) 
    }) 
    
```

The function `logRequest()` 
sets up an `onRequest` hoook to save each incoming agent's IP 
address to the `clientIP` property we added to the `FastifyInstance` above. It also sets up
an `onResponse` hook to print out a log of the turn upon receiving the LLM's completion.
Add the function to your `main.ts` below and
**outside** the `try-catch` block, replacing the `// logRequest function goes here` comment:
```ts
function logRequest(this: FastifyHttp2Instance) { 
  this
    .addHook("onRequest", (request: FastifyHttp2Request, reply: FastifyHttp2Reply, done: any) => {
      request.clientIP = request.ip || request.raw.socket.remoteAddress || "127.0.0.1";
      done();
    })
    .addHook("onResponse", (request: FastifyHttp2Request, reply: FastifyHttp2Reply, done: any) => {
      const time = new Date().toISOString().replace("T", " ").substring(0, 19);
      console.log(
        `${time} [Fastify] | ${reply.statusCode} | ${request.clientIP} | ${request.method} ${request.url} HTTP/${request.raw.httpVersion}`,
      );
      done();
    });

  return this;
}
```

We're done with `main.ts`.  Save and exit the file.

### <tt>handlers.ts</tt>

We implement URL path API handlers in `handlers.ts`:
```bash
server$ vi handlers.ts
```
Start the file with the following imports:
```ts
import HttpStatus from 'http-status-codes'
import { type Dispatcher } from 'undici'

import type { FastifyHttp2Instance, FastifyHttp2Reply, FastifyHttp2Request, Http2RouteHandler } from './main.js'

```

Next define the following types `llmprompt()` will use to handle client's OpenAI request messages. Add
these lines right below the import block:
```ts
export type Message = {
    role: string
    content: string | null
}

type OpenAIRequest = {
    model: string
    max_tokens: number  // don't cut off reasoning stream
    messages: Message[]
    stream: boolean
}
```

We add a couple of logging functions that, in case of error, prepare a JSON response 
to be returned to the client:
```ts
const logOk = (request: FastifyHttp2Request, runner: string, model: string) => {
    console.info(`runner: ${runner}:${model}`)
}

const logInfo = (request: FastifyHttp2Request, runner: string, model: string, errcode: number, msg: string) => {
    console.info(`${errcode} |${request.ip} | ${runner}:${model} | ${msg}`)
}

const logErr = (request: FastifyHttp2Request, reply: FastifyHttp2Reply, errcode: number, errmsg: string): FastifyHttp2Reply => {
    console.warn(`${errcode} | ${request.ip} | ${errmsg}`) 
    return reply.status(errcode).send(errmsg)
}
```

We next define the handler `llmprompt()`, which calls `routePrompt()` to pick an LLM runner from a
ranked list, sends the message from the client to the LLM runner, and returns the LLM
runner's response to the client.
```ts
export const llmprompt: Http2RouteHandler = async function (request, reply) {
    const response = await routePrompt(this, request, reply, request.body as OpenAIRequest)
    if (response === null) return

    return reply    // must have `return` so that Fastify will not close the connection before the stream is done
        .header('Content-Type', 'text/event-stream')
        .send(response.body) // Fastify natively streams Undici's raw IncomingMessage body stream    
}
```

### <tt>routePrompt()</tt>

In `routePrompt()`, since different runners provide different models, we patch the `model` property
of the incoming `openAIRequest`, carrying the user's prompt, to the model available at the runner.
JavaScript/TypeScript passes object by reference. We don't want to mutate the incoming
`OpenAIRequest` instance, for two reasons: first, if we fail to receive completion from all hosted
LLMs and need to fall back on our local runner, we will need to restore the `model` to
the one from the user. So we need the original immutable while looping through the runners.
Second, in later tutorials, we may call `routePrompt()` multiple times in a loop to process a single
user prompt. For the same reason above, we need the original model in subsequent passes through the loop. To achieve
the immutability of `openAIRequest` while providing a different `model`, we make a
shallow copy of it.
Using the *spread operator* is the preferred method to make a shallow copy of an object.

Once we have made a shallow copy of `openAIRequest`, we retrieve our list of potential LLM runners
from the `FastifyHttp2Instance` (`app`). Then for the runner we're communicating, we assemble
together a request addressed to the runner's OpenAI-compatible API end point, along with the
preloaded API key for that runner, and send it to the LLM runner. We also retrieve the `client` to
communicate with the LLM runner from `app`. 
```ts
// performs the LlmRunners round-robin; returns the LLM response on success, 
// or null if all runners are exhausted.
async function routePrompt(app: FastifyHttp2Instance,
    request: FastifyHttp2Request, reply: FastifyHttp2Reply,
    openAIRequest: OpenAIRequest // passed by reference, no copy
): Promise<Dispatcher.ResponseData | null> {

    // make a shallow copy so as not to mod openAIRequest
    const requestBody = { ...openAIRequest }
    
    const client = app.client
    const runners = app.runners    
    for (const runner of runners) {
        // patch the "model" field with the model available for this runner,
        // if specified, else restore original model that came with request.
        requestBody.model = runner.model || openAIRequest.model

        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            'User-Agent': 'harnessd/1.0 (Node.js/Undici)', 
            // prevents Cloudflare 401/404 web app firewall (WAF) blocks            
        }
        if (runner.api.key) {
            headers["Authorization"] = `Bearer ${runner.api.key}`
        }

        try {
            const fullUrl = new URL(`${runner.api.url}/v1/chat/completions`);
            const response = await client.request({
                origin: fullUrl.origin,
                path: fullUrl.pathname + fullUrl.search,
                method: request.method as Dispatcher.HttpMethod,
                headers,
                body: JSON.stringify(requestBody),
            })

            // If rate limited or server error, 'continue' advances the iterator
            if (response.statusCode < 200 || response.statusCode >= 300) {
                logInfo(request, runner.api.url, runner.model, response.statusCode,
                    "Server error. Trying another one.")
                if (response.body) {
                    //  cleanup: drop the stream directly to prevent Node target connection leaks
                    response.body.destroy() 
                }
                continue
            }

            // Success! Return upstream response to caller
            logOk(request, runner.api.url, runner.model)
            return response

        } catch (error: any) {
            // failover if network/connection error
            // user would have to deal with partial output if error mid-stream
            logInfo(request, runner.api.url, runner.model, HttpStatus.PROCESSING, `Connection error: ${error.message}. Trying another one.`)
            continue
        }
    }

    // If the for-loop naturally finishes without returning, LlmRunners choices are exhausted.
    return logErr(request, reply, HttpStatus.SERVICE_UNAVAILABLE, "All available LLM providers are rate limited or offline.")
} 
```
If we fail to connect to the LLM runner, we log the error and try the next runner on our list. If
connection is successful but the runner returns any kind of error, including being rate limited, we
again log the error and try the next runner on our list. If the runner completes the prompt, we log
the success and return the completion to be forwarded to the user If we've exhausted all the runners
on our list but couldn't find any to complete the prompt, we log the error and inform the client.

We're done with `handlers.ts`.  Save and exit the file.

## <tt>runners.ts</tt>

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

Create `runners.ts`:
```bash
server$ vi runners.ts
```
Start the file with the following imports. We will use these to read in the configuration TOML file.
```ts
import * as fs from 'fs'
import { parse } from "smol-toml"
import { z as zod } from "zod"

```

Specify where you want the runner configuration file to be stored:
```ts
const RUNNERS_CONFIG = "/home/ubuntu/agentic/runners.toml"

```

We use `smol-toml` to deserialize TOML content from a string. Then we use Zod to validate the
deseriliazed TOML content against expected schemas. The **Zod object** `RawRunnerAPI` is the schema
specifying the shape expected of a runner's `api` entry in the list of `apis`: 
```ts
const RawRunnerAPI = zod.object({
    url: zod.string(),
    key: zod.string()
})

type LlmRunnerAPI = zod.infer<typeof RawRunnerAPI>
```
Zod's `infer<T>` does a deep extraction of the TypeScript type encoded in the Zod type `T` at
compile time. We use it to automatically create the TypeScript `LLMRunnerAPI` type from Zod type `RawRunnerAPI`. `LlmRunnerAPI` holds the base URL and API key of an LLM runner.

Similarly, we create a Zod object to specify the shape expected of data that will go into the list of `runners`:
```ts
const RawRunner = zod.object({
    api: zod.string(),
    model: zod.string(),
    weight: zod.number()
})
```
Unlike the `LlmRunnerAPI` case, however, the TypeScript object to hold the `runners` entries have a
different shape than the Zod object. In the Zod object, the `api` property simply names the runner's entry
in the `apis` list, whereas in the TypeScript object, the `api` entry so named is copied from the `apis`
list to the `runners` list. Since the two objects have different shapes, we cannot use Zod to infer
the TypeScript shape. Instead we specify manually:
```ts
interface LlmRunner {
    api: LlmRunnerAPI
    model: string
    weight: number
}
```
Each LLM runner hosts a different set of models. Put the string that identifies the model you want to use on
the LLM runner in the `model` property of a `runners` array entry in the configuration file. We will patch the `"model"` field of user's prompt with this
string before sending it to this runner. If you want the option to run multiple models from the same
runner, create a separate entry for each model. The `weight` field records the priority you
want to give to this model. The value of the `weight` should be in the range \[0.0, 1.0\], with 1.0
being the highest priority. If a model hosted by `Runner A` has a weight of `0.8` and two models
hosted by `Runner B` each has a weight of `0.5`, you may see `Runner B` selected more
frequently in your trace. The weights don't have to add up to 1.0.

Finally, we define the Zod object specifying the shape expected of the whole configuration TOML file:
```ts
const RawRunners = zod.object({
    apis: zod.record(zod.string(), RawRunnerAPI).default({}),
    runners: zod.array(RawRunner).default([])
})
```

The data ingested into `RawRunners` will be *dehydrated* into properties `runners` and `local` of the
TypeScript class, `LlmRunners`. Note that `LlmRunners` also has a different shape than `RawRunners`: we
don't need to keep the `apis` list around once we have copied its contents into the `runners` list. And
we also designate a `local` LLM as the fallback router, if one is provisioned.
```ts
export class LlmRunners implements Iterable<LlmRunner> {
    private runners: LlmRunner[] = []
    private local: LlmRunner | null = null; // ';' required to avoid enjambment

    // iterator

    // constructor
    
}
```
The weighted-random round-robin selection is implemented as the `[Symbol.iterator]()` method of the `Iterable`
interface. If the selected runner cannot complete the prompt, we move on to the next one on the list.
Failover runners are also selected in a weighted random, round-robin manner. Add the following
code to create an iterable list of `LlmRunner`s, replacing the comment, `// iterator` above:
```ts
    // The iterator that powers the `for (const runner of runners)` loop:
    // Implemented using the Schwartzian Transform (Decorate-Sort-Undecorate).
    [Symbol.iterator](): Iterator<LlmRunner> {
        // Calculate the Efraimidis and Spirakis A-Res scores based on weights
        // Each runner gets a randomized score that, when sorted, determines
        // the fallback order for each HTTP-request.
        // Each HTTP-request gets a different ordered list, effecting the
        // round-robin selection of runners across HTTP-requests.
        const scored = this.runners.map(runner => {
            const score = -Math.log(Math.random()) / (runner.weight > 0.0 ? runner.weight : 1e-9)
            return { score, runner } // decorate
        })

        // Sort ascending by score.        
        scored.sort((a, b) => a.score - b.score)

        // undecorate: extract just the ordered references and dynamically append the local fallback.
        const sorted = scored.map(item => item.runner)
        if (this.local) {
            sorted.push(this.local)
        }

        return sorted.values()
    }

```

Finally, `constructor()` reads in the configuratoin file and initializes the list of runners. Replace the `// constructor` comment in the `class` definition above with: 
```ts
    constructor() {
        console.log(`Reading ${RUNNERS_CONFIG}`)
            
        // ingest runners config file, validate the structure using Zod
        let toml_str: string
        try {
            toml_str = fs.readFileSync(RUNNERS_CONFIG, 'utf8')
        } catch (err) {
            throw new Error(`Config file not found ${RUNNERS_CONFIG}`)
        }
        const rawRunners = RawRunners.parse(parse(toml_str))

        // build each runner's base url and API key (fetched from the environment)
        // build a new map of only the ACTIVE ones        
        const apis = new Map<string, LlmRunnerAPI>()

        for (const [runner, api] of Object.entries(rawRunners.apis)) {
            const key = process.env[api.key]

            if (key) { // don't want empty string either
                console.log(`Runner ${runner} ACTIVE`)
                apis.set(runner, { url: api.url, key: key })
            } else if (runner === "local") {
                if (api.url) {
                    console.log(`Local runner ${api.url} ACTIVE with API key: '${api.key}'`)
                    apis.set(runner, { url: api.url, key: api.key })
                } else {
                    console.log(`Local runner INACTIVE. No URL`)
                }
            } else {
                console.log(`Runner ${runner} INACTIVE: NO '${api.key}'`)
            }
        }

        if (apis.size === 0) {
            throw new Error("CRITICAL: No API keys found and no local LLM configured. Terminating process.")
        }

        // construct the full list of potential runners
        for (const runner of rawRunners.runners) {
            // a "local" entry in runners would cause local to be 
            // tried twice in iter() -- instead, the local field below 
            // is the sole, always-last fallback representation
            // (entry model/weight ignored).
            if (runner.api === "local") continue
  
            const api = apis.get(runner.api)
      		// skips this runner if its API isn't in the (ACTIVE) apis
            if (api) {
                this.runners.push({
                    api: api,
                    model: runner.model,
                    weight: runner.weight
                })
            }
        }
        const local = apis.get("local")
        if (local?.url) {
            this.local = {
                api: local,
                model: "", // let agent set
                weight: 1.0
            }
        }
    }
    
```
We're done with `runners.ts`.  Save and exit the file.

## Build and test run

:point_right:To run, `TypeScript` must first be transpiled into JavaScript. This means you **must** run `pnpm build` **each and every time** you make changes to your code, for the changes to show up when you run `node`.

To build your server, transpile TypeScript into JavaScript:
```bash
server$ pnpm build
```
You should now see a `harnessd.js` file in the directory.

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

export LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libmimalloc.so.3
export MIMALLOC_ARENA_RESERVE=320MiB
export NODE_ENV=production
```
Note that we have also added an environment variable to point to the `mimalloc` memory allocator we're using with `harnessd`. `Mimalloc` uses memory more efficiently and supports higher concurrency than either the V8 or Linux `malloc` or `jemalloc`, especially for harness architecture workloads. After you add these environment variables to your `/root/.bashrc`, you'd have to do: 
```bash
server# source /root/.bashrc
```
to load them into your current shell. Subsequent `sudo su` will load them automatically.

Then you can just run your `harnessd`:
```bash
server# node harnessd.js     # NOTE `.js` not `.ts`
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
when you run `harnessd` from the CLI or access them indirectly through a
[`systemd` service configuration file](llmprompt-backend#automatic-harnessd-restart).
  
</details>

<!--
For long-running and recoverable back end, we'll use the
[OxMgr](https://github.com/Vladimir-Urik/OxMgr) process manager we have installed above.
Create a config file for `OxMgr`: 
```bash
server$ vi harnessd.toml
```
and put the following in it:
```toml
version = 1

[defaults]
restart_policy = "on_failure"
max_restarts = 3
stop_timeout_secs = 5

[[apps]]
name = "harnessd"
command = "node harnessd.js"

[apps.env]
NODE_ENV = "production"
```

Double check that the config file is valid:
```bash
server$ oxmgr validate harnessd.toml
```
-->

:warning:**Now return to the back-end cover page to complete a [TODO item](llmprompt-backend#todo)**
and test your implementation following the instructions in the subsequent "Testing `/llmprompt` API"
section. **You must complete the TODO to get full credit for this tutorial.**

## References
- [7 Simple Steps to build your own TypeScript Node.js project](https://medium.com/@plee_/7-simple-steps-to-build-your-own-typescript-node-js-project-5aea8320a05e)
  - [pnpm Installation](https://pnpm.io/installation)
- [A Complete Guide to HTTP/2 in Node.js](https://www.sohamkamani.com/nodejs/http2/)
  - [http2-express](https://github.com/markjovis/http2-express)
<!-- - [morgan](https://github.com/expressjs/morgan)
  - [Logging in Node.js: A Comparison of the Top 8 Libraries](https://betterstack.com/community/guides/logging/best-nodejs-logging-libraries/) -->
- [Mastering Error Handling in JavaScript](https://dev.to/accreditly/mastering-error-handling-in-javascript-3ice)
  - [Control flow and error handling: Exception types](https://dev.to/accreditly/mastering-error-handling-in-javascript-3ice)
  - [JavaScript error reference](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Errors)
  - [Node.js Process Exit Strategies: Signals, Errors, and Graceful Shutdowns](https://leapcell.io/blog/nodejs-process-exit-strategies)
- [Production best practices: performance and reliability](https://expressjs.com/en/advanced/best-practice-performance.html#set-node_env-to-production)
  - [Why is NODE_ENV considered an antipattern?](https://nodejs.org/en/learn/getting-started/nodejs-the-difference-between-development-and-production#why-is-node_env-considered-an-antipattern)
  - [How I Cut Node.js Memory Usage by 40% Without Touching the Code](https://sachinkasana.medium.com/how-i-cut-node-js-memory-usage-by-40-without-touching-the-code-ecbc8083d8a9?sk=1183708ff1d577f61eccc7360f7aa437)
- [The Basics of Node.js Streams](https://www.sitepoint.com/basics-node-js-streams/)
  - [piping using pipeline()](https://stackoverflow.com/a/61973673)
  - [Node.js Local Proxy Server](https://developer.eagleeyenetworks.com/page/live-playing)
<hr>
    
<!-- 
- [OxMgr: Quick Start](https://github.com/Vladimir-Urik/OxMgr#quick-start)
- [Running Node.js Apps with PM2 (Complete Guide)](https://betterstack.com/community/guides/scaling-nodejs/pm2-guide/)
- [Launch PM2 in no daemon](https://pm2.keymetrics.io/docs/usage/specifics/)
-->

Prepared by Chenglin Li, Xin Jie 'Joyce' Liu, Ryan Chen, Sugih Jamin | Last updated October 27th, 2026
