---
layout: spec
---
# Tutorial: llmPrompt Back End

### [Cover Page](llmprompt)

All the tutorials and projects in this course require access to a back-end server to host your
harness. You may want to keep the server you set up here running for the duration of the term.

<span style="display:block;text-align:center">
  <img
    src="https://reactive.eecs.umich.edu/img/llmPrompt/llmprompt-backend.webp?v=0"
    width="80%"
    alt="Image showing"
    loading="lazy"
    decoding="async"
  />
  <br />
  <i><code>harnessd</code> serving as HTTP/2 proxy for an LLM runner</i>
</span>

# Harness hosting

You need an Internet-accessible server **that has a public IP address and is online at all times**
(i.e., it cannot be running on your laptop) to host your harness. And your server must be running
the Ubuntu 26.04 operating system. You can use a real physical host or a virtual machine on Amazon
Web Services (AWS), Google Cloud Platform (GCP), Microsoft Azure, AlibabaCloud, etc. as long as you
can `ssh` to an Ubuntu shell with root privileges. Apparently GCP offers a **permanent Always Free**
tier that includes a free micro virtual machine. It's worth checking out, especially since AWS's
free tier is limited to only 6 months. The setup presented here has been verified to work on Ubuntu
26.04 hosted on AWS, GCP, a local Linux KVM and on a physical host. 


<div class="primer-spec-callout danger" markdown="1">

**WARNING**:point_right: if you need help with your back-end server setup and code, **we can only
help if your back end is running on GCP or AWS**. For example, in the past, students have been
assigned compromised Digital Ocean IP addresses that were blocked by the rest of the Internet.
Unfortunately we are **not** able to help solve this issue and students' only recourse would be to
set up a new server, with a clean IP address, from scratch. Oracle Cloud also offers a free tier, but
is capacity limited, so you may not get one. It also reclaims your instance if your usage stays
below 20% for seven consecutive days. 
</div>

<!-- We have observed intermittent service interruptions with Go and Python on AWS, though 
we haven't isolated the cause, whether it's due to our setup or AWS itself. -->

Please click the relevant link below to view the instructions to set up your host and return here to
resume the server setup once you have your instance running.

<span style="display:block;text-align:center">
[GCP](./getting-started-gcp) |
[AWS](./getting-started-aws)
</span>

## Updating packages

Log in or `ssh` to your newly instantiated server and run the following:
```bash
server$ sudo apt update
server$ sudo apt upgrade
```

If you see `*** System restart required ***` when you ssh to your server,
**immediately** run:
```bash
server$ sync
server$ sudo reboot
```
Your `ssh` session will be ended at the server.  Wait a few minutes for the system
to reboot before you `ssh` to your server again.

## Clone your course tutorial repo

Clone your course tutorial GitHub repo so that you can push your
back-end files for submission:

- First, on your browser, navigate to your course tutorial GitHub repo
- Click the green `Code` button and copy the URL to your clipboard by
  clicking the clipboard icon next to the URL
- Then on your back-end server:
  ```bash
    server$ cd ~
    server$ git clone <paste the URL you copied above> agentic
  ```
  > If you haven't, you [would need to create a personal access token
  > to use HTTPS Git](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/creating-a-personal-access-token#creating-a-token).

If all goes well, your assignment repo should be cloned to `~/agentic`.
Check that:
```bash
server$ ls ~/agentic
```
shows the content of your `agentic` git repo, including your `Agent` front end.

# Preparing certificates for HTTPS

Apple requires apps to use HTTPS, the secure version of HTTP. Android Playground has followed suit and 
defaulted to blocking all cleartext (HTTP) traffic.

To support HTTPS, we first need a public key signed by a Certification Authority (CA). Obtaining 
a certificate from a legitimate CA requires that your server have a fully qualified domain name (FQDN), 
such as `www.eecs.umich.edu`, which would require extra setup. Instead, we opt to generate our own 
certificate, which can only be used during development--good enough for the course.

Start by installing `wget` so that we can grab the configuration file, `selfsigned.cnf`, which 
we will use to generate a certificate and its corresponding private key:
  ```bash
  server$ sudo apt install wget
  server$ rehash # or hash -r
  server$ wget https://reactive.eecs.umich.edu/asns/selfsigned.cnf
  ```

Open `selfsigned.cnf`:
  ```bash
  server$ vi selfsigned.cnf
  ```
  > When asked to open and/or edit a file on your back-end server, use your favorite editor.
  > In this and all subsequent tutorials, we will assume [`vi`](https://www.cs.colostate.edu/helpdocs/vi.html)
  > (or `vim` or `nvim`) because it has the shortest name 😊. You can replace `vi` with your
  > favorite editor; for example, [`nano`](https://www.nano-editor.org/dist/v2.2/nano.html)
  > has on-screen help and may be easier to pick up. See [cheatsheet](https://www2.seas.gwu.edu/~mems/ece215/reference/vi-cheatsheet.pdf)
  > for a list of `vi`'s commands.

search for the string `YOUR_SERVER_IP` and replace it with yours:
  ```bash
  extendedKeyUsage = serverAuth
  #                  👇👇👇👇👇👇👇
  subjectAltName = IP:YOUR_SERVER_IP   # replace YOUR_SERVER_IP with yours
  ```

<details markdown="1">
  <summary>Can I use DNS instead of IP?</summary>

  If your server has a fully qualified domain name (FQDN, e.g., `agentic.eecs.umich.edu` and
  not the public DNS AWS/GCP assigned you), you can use it instead, tagging it as `DNS` 
  instead of `IP` in the `subjectAltName` field above. With your IP address in the `subjectAltName`,
  you can only access your server using its IP address, not by its FQDN, and vice versa.
</details>

Now create a self-signed key-certificate pair with the following command; here also, 
replace `YOUR_SERVER_IP` in the command line with yours:
  ```bash
  server$ openssl req -x509 -newkey rsa:4096 -sha256 -keyout /home/ubuntu/agentic/harnessd.key -out /home/ubuntu/agentic/harnessd.crt -days 100 -subj "/C=US/ST=MI/L=AA/O=UM/OU=CSE/CN=YOUR_SERVER_IP" -config selfsigned.cnf -nodes
  # replace YOUR_SERVER_IP with yours
  ```
We will use the generated key and certificate files later. 

<details markdown="1">
  <summary>Can I use <code>mkcert</code> instead?</summary>

Instead of generating a self-signed certificate, you could use the tool
[`mkcert`](https://github.com/FiloSottile/mkcert#linux) to create a local Certification Authority
(CA) and then generate certificates signed by that local CA.

With self-signed certificates, you must tell your device OS to trust each and every one, one at a
time. If you have a local CA, once you tell your device OS to trust the local CA's root certificate,
all certificates generated by this local CA will be trusted. The process to get your device OS to
trust your self-signed certificate or the local CA's root certificate is the same (on both iOS and
Android). If you need to trust multiple server certificates, installing a local CA's root certificate
is more convenient. However, trusting a root CA's certificate means you trust all certificates
generated by that root, which seems to be a bit more vulnerable than just trusting one self-signed
certificate. Since we are running only one server in this course, we've opted to use a single
self-signed certificate. 
</details>

# Web server framework and `harnessd`

We provide instructions to set up the harness using different back-end stacks. 

<div class="primer-spec-callout info" markdown="1">

:point_right:**Note**: in this and all subsequent tutorials and projects, we will assume your
folders/directories are named using the &ldquo;canonical&rdquo; names listed here. For example, we
will always refer to the directory where we put the back-end source code as `~/agentic/harnessd`.
You're welcome to choose your own names, if you prefer, but be aware that you'd have to map your
naming scheme to the canonical one in all the tutorials---plus we may not be able to grade your
tutorials correctly, requiring back and forth to sort things out. 
</div>

Please click the relevant link to set up the `harnessd` server with `llmprompt` API
using the web framework of your choice:

<span style="display:block;text-align:center"> 
[Go](llmprompt-go) | [Python](llmprompt-py) | [Rust](llmprompt-rs) | [TypeScript](llmprompt-ts)
</span>

and return here to resume the server setup once you have your web framework running.

<details markdown="1">
  <summary>Which back-end stack to use?</summary>

🔸 <code>Go</code> is a popular back-end language due to its learnability. We considered several Go-based
web frameworks and ended up using the [<code>Echo</code> web framework](https://echo.labstack.com/docs),
which is built on the `net/http` web server from Go's standard library. Personally, I find Go
awkward to use; see, for example, [<i>I wish Go were a Better Programming
Language</i>](https://surferjeff.medium.com/i-wish-go-were-a-better-programming-language-e4aafe39f207).

🔸 <code>JavaScript</code> is familiar to web front-end developers.
[`TypeScript`](https://www.typescriptlang.org) introduces static type checking to JavaScript.
[`Node.js`](https://nodejs.org/en) was the first runtime environment that enabled use of JavaScript
outside a web browser, to build back-end applications. Subsequently, [`Deno`](https://deno.com)
(written in Rust) and [`Bun`](https://bun.sh) (written in Zig--transitioning to Rust?) have come on
the scene, with better runtime performance and smoother developer experience; unfortunately, neither
fully supported HTTP/2 when we started this project. We have chosen the [`Fastify` web
framework](https://github.com/fastify/fastify) running on `Node.js`, with TypeScript code compiled
with [`tsgo`](https://github.com/microsoft/typescript-go) for its native support for HTTP/2 and iOS
and Android video streaming. JavaScript documentation and community often assume code running in a
web browser, resulting in explanations that can be disorienting to native mobile developers.
JavaScript being an interpreted language also makes it slower than compiled languages. For example,
the TypeScript compiler achieved a 10x performance increase by switching from JavaScript to Go
[[1](https://devblogs.microsoft.com/typescript/typescript-native-port/),
[2](https://devblogs.microsoft.com/typescript/progress-on-typescript-7-december-2025/)].

🔸 <code>Python</code>: If you plan to use any AI-related libraries in your project's back end, a
Python-based stack could mean easier integration. We considered several web frameworks that support
asynchronous Python operations and ended up choosing [`Starlette`](https://www.starlette.io).
`Starlette` commonly runs on the `uvicorn` web server, created by the same author. To support HTTP/2,
however, we run `Starlette` on [`Granian`](https://github.com/emmett-framework/granian/tree/master).
This is made possible by Python's [Asynchronous Standard Gateway Interface
(ASGI)](https://asgi.readthedocs.io/en/latest/introduction.html), which was expressedly designed to
allow plug-and-play between various modules in the Python stack. Interestingly, `Granian` uses
[<code>hyper</code>](https://hyper.rs), written in Rust, as the underlying web server. If you decide to
use the Python stack, be aware that it has the worst performance compared to the other options, by a
large distance. Python's reliance on indentation to delimit code blocks makes it bug prone. A Python
IDE that uses a Language Server to watch over the use of the correct amount of indentations is
highly recommended.

🔸 <code>Rust</code> does static type checking and memory-ownership data-flow analysis, resulting in a
language that allows you to write safe *and* performant code, two goals that are hitherto considered
antithetical. Alone amongst the language choices here, Rust does *not* rely on runtime garbage
collection for memory management. We use the [<code>axum</code> web
framework](https://www.youtube.com/watch?v=ETdmhh7OQpA), built on the [<code>hyper</code> web
server](https://hyper.rs) and the [<code>tokio</code>](https://tokio.rs/tokio/tutorial) asynchronous
stack. Rust-based `axum-hyper` stack consistently outperforms all the other options here, by an
order of magnitude. Should you contemplate using the Rust stack, however, be forewarned that Rust
does have a reputation for being [**hard to learn** and **unforgiving in
use**](https://fasterthanli.me/articles/frustrated-its-not-you-its-rust), mainly due to its
*reliance on its type system to enforce memory ownership, scoped lifetime, and safe concurrency*.
The advantage is that the compiler can check and enforce these ownership, lifetime, and safe access
requirements statically at compile time. The frustration comes when your use of existing APIs does
not meet one or more of these requirements and you don't know how to satisfy them. A Rust IDE that
uses a Language Server for type inference can be immensely helpful, or rather, indispensable, in
resolving type mismatches. So why learn Rust?
- [Rust Goes Mainstream in the Linux Kernel](https://thenewstack.io/rust-goes-mainstream-in-the-linux-kernel/)
- [Rewriting Bun in Rust](https://bun.com/blog/bun-in-rust)
- [What's different in pnpm 12](https://pnpm.io/blog/whats-different-in-pnpm-12)
- [The AI Industry is Quietly Rewriting Itself in Rust](https://medium.com/gitconnected/the-ai-industry-is-quietly-rewriting-itself-in-rust-471fb4edaf4a?sk=3c1c1f0cd048aba80ea42cdb85dcc098)

:warning:Should you decide to switch from one back-end stack to another during the term, be sure
to disable the previous one completely before enabling the new one or you won't be able to start
the new one due to the HTTP/S **port already in use**:
```console
server$ sudo systemctl stop harnessd
server$ sudo systemctl daemon-reload
server$ sudo systemctl start harnessd
```

<details markdown="1">
  <summary>Evaluating web frameworks</summary>

In this course, our demands on web frameworks are modest, yet the need to support mobile apps, on
*both* the Android and iOS platforms, brings its own requirements: the front-ends are not web
browsers and do not understand JavaScript. The framework must support HTTPS, required by both iOS
and Android. The apps in our tutorials are multi-modal and the web framework must support both
download and upload of text, audio, images, and video. Some frameworks can support video transfer
when communicating with one mobile platform but not the other. Others can transfer video on
HTTP/1.1, but not on HTTP/2, even when they otherwise purportedly support HTTP/2. We require HTTP/2
in course projects that transmit Server-Sent Events (SSEs). We further require the following from
web frameworks:
<!-- integration with PostgreSQL with connection pool, -->
- handling of missing or duplicated trailing slash in URL endpoints,
- serving dynamically added static files from a designated directory,
- generating url for dynamically added static files,
- enforcing max upload size.

We limit our back-end stack choices to those supporting asynchronous operations--hence not Flask nor
Django for Python, for example. Finally, given our modest needs, we consider only frameworks with
minimal API surface---so-called <em>microframeworks</em>, eschewing more comprehensive,
&ldquo;batteries included,&rdquo; ones that integrate object-relational mapper (ORM) for database
access, OAuth and JSON web token (JWT) for authentication/authorization, auto-generated interactive
documentation (OpenAPI), automatic collection of instrumentation and logging (telemetry) data
(OpenTelemetry), etc. While such frameworks are useful for building and maintaining enterprise-level
production sites, they are usually also more opinionated and have a larger API surface. [This
table](https://docs.litestar.dev/1/#feature-comparison-with-similar-frameworks) comparing
microframework [`Starlette`](https://www.starlette.io) (our choice for Python) against the more
comprehensive and opinionated [`Starlite`](https://litestar.dev) illustrates the differences. (For
further discussions on micro- vs. batteries-included frameworks see also, [<em>Which Is the Best
Python Web Framework: Django, Flask, or
FastAPI?</em>](https://blog.jetbrains.com/pycharm/2025/02/django-flask-fastapi/), [I Compared 4
Python Web Frameworks: One Surprised Me
Completely](https://medium.com/@inprogrammer/i-compared-4-python-web-frameworks-one-surprised-me-completely-f1ece0976418?sk=760235fb3620c7631f06f2f42c2e3d4b),
and [Flask as April Fools' joke](https://lucumr.pocoo.org/2010/4/3/april-1st-post-mortem/)
([slides](http://mitsuhiko.pocoo.org/flask-pycon-2011.pdf)).)

<!-- We found the [TechEmpower Web Framework Benchmarks (TFB)](https://www.techempower.com/benchmarks/#section=data-r21)
to be a decent place to get to know what frameworks are available. Not all frameworks participate
in the benchmark: three of the ones we've evaluated here are not, and it's likely there are more
we're not aware of. As with most benchmarks, [TFB entries](https://github.com/TechEmpower/FrameworkBenchmarks/tree/master/frameworks)
do not always reflect [common, casual usage of web frameworks](https://x.com/uNetworkingAB/status/1811425564764610926),
and its results should be taken with a grain of salt. Discounting those entries intended only to
show how the benchmark can be gamed, we nevertheless found it useful to compare the relative
performance of the frameworks we do consider. -->
The linked table below lists the web frameworks,
with their web server pairing, that we have either considered (C), evaluated (E), implemented (I),
or finally deployed (D). For those we do not deploy, the notes column records the *first* road-block
we encountered, stopping us from considering the entry further. A couple of those not deployed
we're watching (W) for further development.

[Web framework evaluation table](https://docs.google.com/spreadsheets/d/1V0t6XLtn8qIWvGq1G_-u2OMpkmj7b-B6xNsuhioHy5M/edit?usp=sharing)

</details>
</details>

# **TODO (Graded!)**

Add a route for an HTTP GET `/` API end point and route it to a `top()` handler. The `top()` handler
simply returns a JSON containing the string &ldquo;UM EECS agentic harnessd&rdquo; and, by default,
HTTP status code OK (200).

<div class="primer-spec-callout success" markdown="1">

**WARNING**: We found that an HTTP(S) server with the `/` API endpoint seems to attract more random
probes from sundry hosts on the Internet.

**Disable** the `/` API endpoint in your back-end server after you're done testing your setup,
before you turn in your submission. With the `/` API endpoint disabled, trying to access it using a
REST API client or the Chrome browser should result in HTTP error code `404: Not Found` (Safari may
simply show a blank page instead of the `404` error code).

:warning:**Disabling the `/` API endpoint is part of the TODO. You will not get full credit if you don't
disable your otherwise working `/` API endpoint.** 
</div>

# Testing <code>/llmprompt</code> API

There are several ways to test HTTP APIs. You can use a REST API client with a graphical
interface or you can use a command-line tool.

:point_right:**Your `harnessd` must be running on your back-end host.**:point_left:
If it's not running, there is no server to test.

## with a REST API client

To test HTTP APIs graphically, you could use a REST API client such as [Apidog](https://apidog.com), 
[Postman](https://www.getpostman.com) or, if you use VSCode, the
[EchoAPI](https://marketplace.visualstudio.com/items?itemName=EchoAPI.echoapi-for-vscode) plugin. On
Android or iOS devices and emulator/simulator, you can use `Teste - API`, downloadable from both
Apple AppStore and Google PlayStore.

### Apidog

For streaming AI completion, Apidog can **auto-merge** the return stream and display it as
horizontally scrolling text. It is a bit more opinionated and more fussy to get started
than Postman, but the Auto-Merge feature for viewing LLM completion is **indispensable**.

Follow Apidog's [QuickStart](https://docs.apidog.com/get-started-with-apidog-644404m0)
(with video) to get started. Instructions on how to interact with the back end on Postman below also
apply to Apidog once you get pass the setting up.
  
### Postman

The instructions for Postman in this and subsequent tutorials are for the desktop version.
If you're proficient with the web version, you can use the web version.

- First, for `Settings > General > Request > HTTP version` choose `HTTP/2` on the drop down menu.
Then three items down, disable `Settings > General > SSL certificate verification`. We use a
self-signed certificate that cannot be verified with a trusted authority.

- Then in the main Postman screen, next to the `Overview` tab, click the `+` tab. You get a new
  `Untitled Request` screen. You should see `GET` listed under `Untitled Request`.  

- Click on `GET` to show the drop down menu and select `POST`.

- Enter `https://YOUR_SERVER_IP/llmprompt/` in the field next to `POST`.

- Under the server URL you entered, there's a menu with `Body` as the fourth element.  Click on `Body`.

- You should see a submenu under `Body`.  Click on `raw`.

- At the end of the submenu, click on `TEXT` and replace it with `JSON` in the drop down menu.

- You can now enter the following in the box under the submenu:

```json
{
    "model": "gemma4:e4b",
    "messages": [
      { "role": "user", "content": "howdy?"}
    ],
    "stream": true
}
```

and click the big blue `Send` button.

If everything works as expected, the bottom pane of Postman should say, to the right of its menu line,
`200 OK`, and the pane should display OpenAI's SSE stream. If you're using the provided `llama-server`,
the first JSON looks something like:
```json
{
    "choices": [
        {
            "finish_reason": null,
            "index": 0,
            "delta": {
                "role": "assistant",
                "content": null
            }
        }
    ],
    "created": 1781690778,
    "id": "chatcmpl-LeLlnEvnjbZAveeg9QgABzJmAfWoR8Cw",
    "model": "gemma4:e4b",
    "system_fingerprint": "b9656-581e8eca8",
    "object": "chat.completion.chunk"
}

```

## with a command-line tool

For all of the below, if you're running a server without HTTPS, replace `https` with `http`.

<details markdown="1">
  <summary><code>curl</code></summary>

To test `HTTP POST` requests with `curl`:
```bash
laptop$ curl -i -X POST -H "Content-Type: application/json" -d '{ "model": "gemma4:e4b", "messages": [ { "role": "user", "content": "howdy?"} ], "stream": true }' -kL https://YOUR_SERVER_IP/llmprompt/
# output:
HTTP/2 200
server: llama.cpp
content-type: text/event-stream
access-control-allow-origin:
date: Wed, 17 Jun 2026 10:33:12 GMT

data: {"choices":[{"finish_reason":null,"index":0,"delta":{"role":"assistant","content":null}}],"created":1781692392,"id":"chatcmpl-2nXU2XB3p2MW21VHomxZOSmdMv2HD846","model":"gemma4:e4b","system_fingerprint":"b9656-581e8eca8","object":"chat.completion.chunk"}
# and a few more lines . . . .
```
The `-k` (`--insecure`) option tells `curl` not to verify your self-signed certificate and the `-L`
(`--location`) option tells it to follow redirect (usually from a URL with trailing `/` to one
without, or vice versa, depending on the back end router implementation).

> If you have `jq` installed, you can try the following to pretty print the output, without HTTP headers:
```bash
laptop$ curl -X POST -H "Content-Type: application/json" -d '{ "model": "gemma4:e4b", "messages": [ { "role": "user", "content": "howdy?"} ], "stream": true }' -kL https://mada.eecs.umich.edu/llmprompt/ | awk '/^data:/ && !/\[DONE\]/ {sub(/^data: /, ""); print}' | jq --unbuffered .
```
> To view the list of available models **on the back-end server**:
```bash
server$ curl -s http://localhost:11433/models | jq -r '.data[] | "\(.id)\t\(.status.args | contains(["--embeddings"]))\t\(.status.value // "loaded")"' | sort -t$'\t' -k2,2 | awk -F'\t' 'BEGIN {printf "%-20s %-12s %-12s\n", "MODEL", "EMBEDDINGS", "STATUS"} {printf "%-20s %-12s %-12s\n", $1, $2, $3}'
```

</details>

<details markdown="1">
  <summary><code>HTTPie</code></summary>

You can also use [HTTPie](https://httpie.org/docs#installation) instead of `curl` to test on the command line. The `--verify=no` option tells HTTPie not to verify your self-signed certificate:
```bash
laptop$ echo '{ "model": "gemma4:e4b", "messages": [ { "role": "user", "content": "howdy?"} ], "stream": true }' | http --verify=no POST https://YOUR_SERVER_IP/llmprompt/
# output:
HTTP/1.1 200 OK
access-control-allow-origin:
connection: close
content-type: text/event-stream
date: Wed, 17 Jun 2026 10:20:01 GMT
keep-alive: timeout=5, max=100
server: llama.cpp
transfer-encoding: chunked

data: {
    "choices": [
        {
            "delta": {
                "content": null,
                "role": "assistant"
            },
            "finish_reason": null,
            "index": 0
        }
    ],
    "created": 1781691601,
    "id": "chatcmpl-vAxze9iMVWniY7MoLjdMCgU6VBosW12I",
    "model": "gemma4:e4b",
    "object": "chat.completion.chunk",
    "system_fingerprint": "b9656-581e8eca8"
}
# and a few more lines . . . .
```

</details>

# Automatic `harnessd` restart

<div class="primer-spec-callout info" markdown="1">

The following steps apply to all variants of the web server.  The only difference is in
the `ExecStart` entry of the `harnessd.service` file.  Go and Rust have the same entry.
Python and TypeScript each has a different entry. All options are listed but commented
out in the file below. You need to uncomment the line(s) corresponding to your framework
of choice.
</div>

Once you have your server tested, to run it automatically on system reboot or on failure, first
create the `/home/ubuntu/.env.sys` file:
```bash
server$ vi /home/ubuntu/.env.sys
```
and put the following lines in the file, with your available API keys. **NOTE**: unlike the
additions to `/root/.bashrc`, you do **NOT** use the `export` keyword here:
```console
CEREBRAS_API_KEY=""
GEMINI_API_KEY=""
GROQ_API_KEY=""
MISTRAL_API_KEY=""
NVIDIA_API_KEY=""
OPENROUTER_API_KEY=""
```

Next create the service configuration file:
```bash
server$ sudo vi /etc/systemd/system/harnessd.service
```
and put the following lines in it:
```bash
[Unit]
Description=UM EECS Agentic harnessd
After=network.target
StartLimitIntervalSec=0

[Service]
Type=simple
Restart=on-failure
RestartSec=1
User=ubuntu
Group=www-data
WorkingDirectory=/home/ubuntu/agentic/harnessd

# Allow non-root user to bind to port 443 and read
SecureBits=keep-caps
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
AmbientCapabilities=CAP_NET_BIND_SERVICE

# API keys
EnvironmentFile=/home/ubuntu/.env.sys

# >>>>>> Uncomment one of the following choices for your web framework of choice <<<<<<

# >>>>>> Go or Rust <<<<<<
#ExecStart=/home/ubuntu/agentic/harnessd/harnessd

# >>>>>> Python <<<<<<
#ExecStart=/home/ubuntu/agentic/harnessd/.venv/bin/python3 -u harnessd.py

# >>>>>> TypeScript <<<<<<
#ExecStart=/usr/bin/node harnessd.js

[Install]
WantedBy=multi-user.target
```

<!-- Verify that mimalloc is used (from Gemini):
Rust: can also use LD_PRELOAD instead of building with dependencies
server$ grep mimalloc /proc/$(pgrep -n harnessd)/maps

TypeScript:
server# grep "mimalloc" /proc/$(pgrep -n node)/maps
# or
server# LD_PRELOAD=/usr/lib/x86_64-linux-gnu/libmimalloc.so MIMALLOC_VERBOSE=1 node harnessd.js

Python: add the following to main.py
```py
import _testinternalcapi

try:
    # This will return 'mimalloc', 'pymalloc', or 'malloc'
    allocator = _testinternalcapi.pymem_getallocatorsname()
    print(f"Active Allocator: {allocator}")
except AttributeError:
    print("This build does not expose the allocator name.")
```
-->

To test the service, run:
```console
server$ sudo systemctl daemon-reload
server$ sudo systemctl start harnessd
server$ systemctl status harnessd
# first 3 lines of output:
● harnessd.service - UM EECS Agentic harnessd
     Loaded: loaded (/etc/systemd/system/harnessd.service; disabled; vendor preset: enabled)
     Active: active (running) since Thu 2026-08-15 01:28:56 EDT; 2min 30s ago
     . . .   👆👆👆👆👆👆👆👆
```
The last line should say, `Active: active (running)`.

To have the system restart automatically upon reboot, run:
```console
server$ sudo systemctl enable harnessd
server$ systemctl status harnessd
# first 2 lines of output:
● harnessd.service - UM EECS Agentic harnessd
     Loaded: loaded (/etc/systemd/system/harnessd.service; enabled; vendor preset: enabled)
     . . .                                                 👆👆👆👆
```
The second field inside the parentheses in the second line should now say &ldquo;enabled.&rdquo;

:warning:For each tutorial, leave your `harnessd` running until you have received your tutorial grade!

To view `harnessd`'s console output, run:
```console
server$ sudo systemctl status harnessd
```
To view *continuous* status updates from `harnessd`, run:
```bash
server$ sudo journalctl -fu harnessd
```

<div class="primer-spec-callout info" markdown="1">

:point_right:**TIP**:
```bash
server$ sudo systemctl status harnessd
```
is your **BEST FRIEND** in debugging your server. If you get an HTTP error code `500 Internal Server Error`
or if you just don't know whether your HTTP request has made it to the server, the first thing you do is run
`sudo systemctl status harnessd` on your server and study its output, including any error messages and
debug printouts from your server.
</div>

Every time you rebuild your Go or Rust server or make changes to either of your TypeScript or Python files,
you need to restart `harnessd`:
```bash
server$ sudo systemctl restart harnessd
```

If you change the `/etc/systemd/system/harnessd.service` configuration file, run:
```console
server$ sudo systemctl daemon-reload
```
before restarting your `harnessd`.

To turn off auto restart:
```console
server$ sudo systemctl disable harnessd
```

:point_right:**WARNING: You will not get full credit if your front end is not set up to work with your back end!**

That's all we need to do to prepare the back end. Before you return to work on your front end,
wrap up your work here by submitting your files to GitHub.

# Submitting your back end

We will only grade files committed to the `main` branch.  If you use multiple branches,
please merge them all to the main branch for submission.

Navigate to your `agentic` folder:
```bash
server$ cd ~/agentic/
```

Run:
```bash
server$ cp /etc/systemd/system/harnessd.service harnessd/
```

Then run:
```bash
server$ git add harnessd
```

You can check git status by running:
```bash
server$ git status
```
You should see the newly added files.

Commit changes to the local repo:
```bash
server$ git commit -am "harnessd"
```
and push your `harnessd` folder to the remote GitHub repo:
```bash
server$ git push
```

If `git push` failed due to changes made to the remote repo by your tutorial
partner, you must run `git pull` first. Then you may have to resolve any
conflicts before you can `git push` again.

:warning:Go to the GitHub website to confirm that your back-end files have
been uploaded to your GitHub repo. 

Confirm also that your `AGENTS.md` or `CLAUDE.md` has been submitted if you've used an AI coding
agent in completing the project.

You can now return to complete the front end:
[Android](llmprompt-compose#installing-your-self-signed-certificate) | [iOS](llmprompt-swiftUI#installing-your-self-signed-certificate).

# References

## Setup
  - [Ubuntu setup](https://www.digitalocean.com/community/tutorials/initial-server-setup-with-ubuntu-20-04)
  - [GCP Instructions to set up ssh access with public key pair](https://cloud.google.com/compute/docs/connect/add-ssh-keys#add_ssh_keys_to_project_metadata).
  - [`chmod` in WSL](https://superuser.com/a/1392722)
  - [Creating a Linux service with systemd](https://medium.com/@benmorel/creating-a-linux-service-with-systemd-611b5c8b91d6)
    - [How to add your own services to systemd for easier management](https://www.howtogeek.com/devops/how-to-add-your-own-services-to-systemd-for-easier-management/)
    - [How to create a systemd service in Linux](https://www.shubhamdipt.com/blog/how-to-create-a-systemd-service-in-linux/)    

## Security
  - [What is HTTPS](https://www.cloudflare.com/learning/ssl/what-is-https/)
  - [Everything about HTTPS and SSL](https://dzone.com/articles/ssl-in-java)
  - [New self-signed SSL Certificate for iOS 13](https://7402.org/blog/2019/new-self-signed-ssl-cert-ios-13.html)
    - [Requirements for trusted certificates in iOS 13 and macOS 10.15](https://support.apple.com/en-us/HT210176)
    - [Missing X.509 extensions with an openssl-generated certificate](https://security.stackexchange.com/q/150078)
    - [iOS SSL-related error code](https://forums.developer.apple.com/thread/80638)
  - [Self-Signed SSL Certificate for Nginx](https://www.digitalocean.com/community/tutorials/how-to-create-a-self-signed-ssl-certificate-for-nginx-in-ubuntu-18-04)
  - [Connecting mobile apps (iOS and Android) to backends for development with SSL](https://medium.com/@noumaan/ssl-app-dev-a2923d5113c6)
    - [Android Network Security Configuration](https://developer.android.com/training/articles/security-config.html)
    - [Network security config for range of ip addresses?](https://stackoverflow.com/q/53317137/)
  - [How to do the CHMOD 400 Equivalent Command on Windows](https://www.youtube.com/watch?v=P1erVo5X3Bs)
    - [icacls](https://docs.microsoft.com/en-us/windows-server/administration/windows-commands/icacls)

<!-- ## Ollama
- [Developing Generative AI Applications in Go with Ollama (and Tiny models)](https://k33g.hashnode.dev/developing-generative-ai-applications-in-go-with-ollama-and-tiny-models)
- [Example Ollama models](https://github.com/ollama/ollama#model-library)
- [Awesome SLMs](https://parakeet-nest.github.io/awesome-slms/)
- [Ollama model library](https://ollama.com/library) most up-to-date
<!- [Generating JSON with an LLM \[with "format"\]](https://k33g.hashnode.dev/generating-json-with-an-llm-the-old-method-and-the-new-method)
  - [Structured outputs](https://ollama.com/blog/structured-outputs)
  - [RAG "from Scratch" with Go and Ollama](https://k33g.hashnode.dev/rag-from-scratch-with-go-and-ollama?source=more_series_bottom_blogs)
  - [Embedding models](https://ollama.com/blog/embedding-models) ->
- [Ollama API](https://github.com/ollama/ollama/blob/main/docs/api.md#generate-a-chat-completion)
- [How to Use Ollama](https://apidog.com/blog/how-to-use-ollama/)
- [Independent analysis of AI](https://artificialanalysis.ai) -->

## LLMs
- [A Very Gentle Introduction to Large Language Models without the Hype](https://mark-riedl.medium.com/a-very-gentle-introduction-to-large-language-models-without-the-hype-5f67941fa59e)
- [Large language models, explained with a minimum of math and jargon](https://www.understandingai.org/p/large-language-models-explained-with?mc_cid=f9f0fc5f43)
- [How computers got shockingly good at recognizing images](https://arstechnica.com/science/2018/12/how-computers-got-shockingly-good-at-recognizing-images/)
- [Few-Shot Prompting](https://www.promptingguide.ai/techniques/fewshot)
- [A Deep Dive into Building Enterprise grade Generative AI Solutions](https://www.sitepoint.com/building-enterprise-grade-generative-ai-solutions/)

# Appendix A (OPTIONAL)

## Self-hosting `llama-server`

**Should you choose to self-host an LLM**, we provide a `llama-server` LLM runner you can run on a
1GB `*-micro` instance. On such a resource-constrained host, however, the LLM models you can run are
limited; we found `qwen2.5:0.5b` (~490 MB file) the smallest model that can still carry on a conversation. You likely won't be
satisfied interacting with these models, but they are **good enough to show that your solutions are
working**. Furthermore, you will need to run two such instances in the last third of the term, so
you may want to team up with a classmate then if not now. Incidentally, the reference `harnessd`
running on `mada.eecs.umich.edu` connects to an oMLX LLM runner hosting model `gemma4:e4b`. 

You can download the `llama-server` LLM runner we have pre-built for Ubuntu hosts following the
instructions below: 
```console
server$ cd ~/agentic 
server$ wget --no-check-certificate https://web.eecs.umich.edu/~sugih/courses/reactive/llama-server-bundle.tgz
server$ tar xzf llama-server-bundle.tgz
server$ cd llama-server 
server$ ls                  # and you should see:
README.txt   args   bin/   llama-server.service   models/   models.ini
```
Our `llama-server` bundle comes with four models in the `models` subfolder that are suitable to run
on GCP/AWS free-tier micro instances: `gemma3:270m` (for quick connection testing), `qwen2.5:0.5b` (for tool
use in subsequent tutorials and projects), `nomic1.5` (for quick testing of embedding generation), and
`egemma:300m` (for embedding generation in subsequent tutorials and projects). The file `README.txt` tells you more about the content of this bundle.

You run the `llama-server` on the CLI by:
```console
server$ xargs -P 1 -a args bin/llama-server-static
# Hit ^C to end process
```
You can then connect to your `llama-server` at `http://localhost:11433`.

To run your `llama-server` every time your instance reboots:
```console
server$ sudo cp llama-server.service /etc/systemd/system
server$ systemctl daemon-reload
server$ systemctl start llama-server.service
```

<!-- How to build the statically linked server
```console
# https://llama-cpp.com/getting-started/#how-to-install-llama-cpp-on-linux
server$ sudo apt install -y git build-essential cmake libopenblas-dev libgfortran-13-dev libquadmath0
# https://github.com/ggml-org/llama.cpp
server$ cd /tmp
server$ git clone https://github.com/ggml-org/llama.cpp.git

server$ cd llama.cpp
server$ cmake -B build
server$ cmake -B build -DGGML_BLAS=ON -DGGML_BLAS_VENDOR=OpenBLAS

# if statically linked:
server$ cmake -B build -DGGML_BLAS=ON -DGGML_BLAS_VENDOR=OpenBLAS -DGGML_OPENMP=OFF -DLLAMA_CURL=OFF -DLLAMA_OPENSSL=OFF -DBUILD_SHARED_LIBS=OFF -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DLLAMA_BUILD_SERVER=ON -DBLAS_LIBRARIES="/usr/lib/x86_64-linux-gnu/libopenblas.a" -DCMAKE_EXE_LINKER_FLAGS="-static -lgfortran -lquadmath"

server$ cmake --build build --config Release -j 8

server$ mkdir -p ~/.llama/models
server$ cd ~/.llama/models
server$ wget https://huggingface.co/ggml-org/gemma-3-270m-it-qat-GGUF/resolve/main/gemma-3-270m-it-qat-Q4_0.gguf

server$ mv /tmp/llama/cpp/build/bin ~/.llama
server$ setenv PATH $PATH:~/.llama
server$ setenv LD_LIBRARY_PATH $LD_LIBRARY_PATH:~/.llama
# create ~/.llama/models.ini and ~/.llama/args.txt
server$ xargs -P1 -a ~/.llama/args.txt llama-server
```

`~/.llama/models.ini`:
```console
; model 1: gemma3 interactive
[gemma3:270m]
model = /Users/ubuntu/.llama/models/gemma-3-270m-it-qat-Q4_0.gguf

; model 2: nomic embeddings
[nomic:embed]
model = /Users/ubuntu/.llama/models/nomic-embed-text-v1.5.Q4_K_M.gguf
embedding = true
pooling = mean
```

`~/.llama/args.txt`:
```console
-t 4
--ssl-key-file /etc/ssl/private/key.pem
--ssl-cert-file /etc/ssl/certs/mada-bundle.cert
--port 11433
--models-preset ~/.llama/models.ini
```
-->

<!-- # Installing Ollama

To force Ollama to run on CPU only, so as not to incur GPU charges, enter on your shell:
```bash
server$ sudo su
server# echo "CUDA_VISIBLE_DEVICES=-1" >> /etc/environment
server# exit
```

Then install `curl` so that we can grab Ollama:
```bash
server$ sudo apt install curl
server$ hash -r
server$ sudo curl -fsSL https://ollama.com/install.sh | sh
```

After completion of the last command above, you should and **want to** see the following warning:
```console
WARNING: No NVIDIA/AMD GPU detected. Ollama will run in CPU-only mode.
```
Otherwise, you will be paying for GPU usage in addition to your instance usage.

After you've installed Ollama, pull the [`gemma3:270m`](https://ollama.com/library/gemma3)
model to your Ollama:
```bash
server$ ollama pull gemma3:270m
```
As mentioned earlier, you likely won't be satisfied interacting with `gemma3:270m` (292 MB), 
but it is **good enough to show that your solutions work**.

Ollama only accepts HTTP/1.1 connections and, by default, only from the same host it is running on.
Mobile platforms, on the other hand, require published apps to connect over HTTP/2, encrypted (HTTPS). 
In this course, we create our own back-end server, which we called `harnessd` (`d` for &lquo;daemon&rdquo;, a 
long-running background Unix process that acts as a server), not only to serve as a simple proxy 
to bridge HTTP/2+HTTPS to HTTP/1.1, but also to act as a gateway so that your Ollama instance is 
not running exposed to the whole Internet (though you should not rely on it as any kind of permanent
security measure!).
-->

<hr>
Prepared by Tiberiu Vilcu, Wendan Jiang, Alexander Wu, Benjamin Brengman, Ollie Elmgren, Luke
Wassink, Mark Wassink, Nowrin Mohamed, Chenglin Li, Xin Jie 'Joyce' Liu, Yibo Pi, and Sugih Jamin |
Last updated August 31st, 2026
