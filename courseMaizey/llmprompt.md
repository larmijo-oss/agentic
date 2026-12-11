---
layout: spec
---

# Tutorial: llmPrompt

### See [Course Schedule](https://reactive.eecs.umich.edu#schedule) (click the "DUE" button) for due date.

<span style="display:block;text-align:center">
  <img
    src="https://reactive.eecs.umich.edu/img/llmPrompt/llmprompt.webp?v=0"
    width="50%"
    alt="llmPrompt Chatbot"
    loading="lazy"
    decoding="async"
  />
  <br />
  <i>Image: [Live Chat Symbol Icon](https://www.freeiconspng.com/img/7407), [AI Tools Icon Set](https://www.figma.com/community/file/1473266600527013880/ai-tools-icon-set-24-free-icons), ChatGPT</i>
</span>

<!-- ?v={{ site.time | date: '%s' }} -->

We are building a live LLM agent from scratch using a two-part architecture: a mobile agent front end and a back-end harness.

In this first tutorial, the mobile agent acts as a simple chatbot interface where you enter prompts,
and the back-end `harnessd` works as a straightforward proxy, routing traffic straight to and from an
LLM runner. As the model streams completions back, your mobile app will render the output token by
token, typewriter-style in real time. The back end sends your prompt to various available free LLM
runners. If you have a paid subscription to a cloud-based LLM provider such as OpenAI/ChatGPT,
Anthropic/Claude, OpenRouter, etc., you can use it in addition. We will also show you how to host a
local LLM on an Ubuntu host.

We will add new features to both the harness and the agent in every single tutorial. By the end of the
term, the back-end harness will evolve to handle episodic memory, tool execution, human-in-the-loop
guardrails, semantic memory (vector database), and retrieval-augmented generation (RAG) with hybrid
search. Meanwhile, your mobile agent will transform into a dedicated control center used to manage
the harness and to provide essential human-in-the-loop guardrails.

Note: throughout the term, always treat messages you send to the harness and the LLM runner as
public utterances **without any reasonable expectation of privacy**. Further, prompts sent to LLM
runners will be used by the providers for various reasons set out in their "Terms of Service" that
you will have agreed to when you sign up.

<span style="display:block;text-align:center">
  <img
    src="https://reactive.eecs.umich.edu/img/llmPrompt/llmprompt-backend.webp?v=0"
    width="100%"
    alt="Image showing"
    loading="lazy"
    decoding="async"
  />
  <br />
  <i><code>harnessd</code> serving as HTTP/2 proxy for an LLM runner</i>
</span>

# About the Tutorials

All tutorials and projects in this course can be completed individually or in teams of up to two students.
You are free to change partners for each assignment.

We do not assume any prior mobile, back-end, or LLM-assisted development experience on your part. We
will start from the ground up by introducing you to the front-end integrated development
environments (IDEs) and back-end development tools. You are welcome to use coding assistants (AI
agents). However, you are responsible for understanding all covered material, and you must be able
to defend all architectural and design choices during project evaluations.

## Are the tutorials cumulative?

Yes, the tutorials and projects are all cumulative. We are building a single agent-and-harness
system piece by piece over the term. By the end of the semester, you will have engineered a
comprehensive, fully functional agentic AI system.

Because the tutorials require manual infrastructure configuration tailored to each student or team,
including but not limited to individualized security certificates and API keys, we cannot provide
ready-made reference solutions for download. If you encounter setup difficulties, please seek help
from the teaching staff **immediately**.

For the ULCS (non-MDE) version of the course, each project is directly supported by two immediately
preceding tutorials. For example, Tutorials 1 and 2 demonstrate how to accomplish the foundational
tasks required for Project 1.

While the tutorials can largely be completed by cut-and-pasting code snippets from the
specifications, you will be significantly more productive during project design and implementation
if you actively understand the codebase. As a general rule of thumb: **the less time you spend
reading, the more time you will spend debugging.**

## AI Coding

You are allowed and encouraged, though *not required*, to use an AI coding assistant in completing your
tutorials and projects.

### Rules Files (<tt>AGENTS.md</tt> or <tt>CLAUDE.md</tt>)

To prevent your AI assistant from generating outdated, inefficient, or mixed-language code, it is
industry practice to feed it a brief rule file at the start of your coding session. You can adopt
the sample [`AGENTS.md`](AGENTS) in full or in part. Using it has prevented Claude and Gemini from
generating any of the [legacy patterns](https://reactive.eecs.umich.edu/lectures/AGENTS.pdf) in
code, though I haven't tested it against other AI coding agents. Presence of these legacy patterns
in your code will lead to automatic point deductions. You **MUST** include your most up-to-date
`AGENTS.md` or `CLAUDE.md` when submitting your work.

<details markdown="1">
  <summary>Reducing coding agent token usage</summary>

I use the following tools to help reduce pi and Claude token usage (work with other agents too):
- [`rtk`](https://github.com/rtk-ai/rtk): **filters and compresses verbose CLI output** (git, grep, logs, test runners) before it ever reaches the agent, with the full original always recoverable via `rtk recall`.
- [`mksglu/context-mode`](https://github.com/mksglu/context-mode): **keeps large tool output out of your context window**: commands run in a sandbox, results land in a searchable on-disk index; agent retrieves only the excerpts it needs, on demand.

`rtk` compresses shell **command** output; context-mode keeps large **tool** output out of context by sandboxing and indexing it — neither mutates agent–model traffic in transit.

I avoided the following for potentially impairing model's inference fidelity:
- [`Headroom`](https://github.com/headroomlabs-ai/headroom): **compresses input to LLM**: API proxy that compresses what Claude feeds to the LLM before it leaves your machine.
- [`caveman`](https://github.com/juliusbrussee/caveman): **reduces LLM's output**: makes LLM's output concise.

If you have a large code base,
[codebase-memory-mcp](https://github.com/DeusData/codebase-memory-mcp) builds a knowledge graph to
encode relationships between parts of the code so that the LLM can query function interdependencies
instead of searching and building them on the fly. For small and dynamic code bases, simple CLI
tools like `grep` are [easier to maintain and can be more
effective](https://zerofilter.medium.com/why-claude-code-is-special-for-not-doing-rag-vector-search-agent-search-tool-calling-versus-41b9a6c0f4d9).

</details>

### Academic Integrity & Citation
You **MUST** document any AI coding assistant used to generate any block of code. Failing to cite 
use of AI coding assistant **is a violation of the Honor Code**.

Add the following text to the `README.md` file at the top level of your project git repo and select
`HAVE` or `HAVE NOT` before you digitally sign (enter each team member's legal name and UMID) and
date the pledge.

```
Honor Code Pledge:

"I [ HAVE / HAVE NOT ] received aid from an LLM or automated coding 
assistant on this submitted work. If I received aid, the specific 
tool used was (specify model and version): [____________________].
Regardless of assistance, I fully understand and can defend all code
and design choices within this submission, and I have not concealed 
any violations of the Honor Code."
  
Signed: _________________________  Date: ___________________
```

# Objectives

## Front end:
- Familiarize yourself with the development environments
- Start learning Kotlin/Swift syntax and language features
- Learn declarative UI with reactive state management (Compose for Android, SwiftUI for iOS)
- Observe the unidirectional data flow architecture
- Install self-signed certificate on your mobile device
- Learn HTTP GET and POST asynchronous exchanges
- Learn JSON serialization/deserialization
- Process Server-Sent Events (SSE) stream
- Use reactive UI to display asynchronous events: display each streamed token as they arrive
- Learn how to connect a front-end agent with a back-end harness

## Back end:
- Communicate with an LLM runner using OpenAI-compatible `/v1/chat/completions` API, JSON data format, and SSE streaming
- Generate self-signed private key and its public key certificate
- Set up an HTTPS server with self-signed certificate
- Implement URL path routing
- Set up HTTP forwarding proxy
- Use JSON for HTTP request/response with both the LLM runner and your agent front end
- Implement a round-robin LLM runners iterator
- Optional: set up and run `llama-server` as a self-hosted LLM runner

# API and protocol handshake

Our harness communicates with the LLM runner using OpenAI-compatible `/v1/chat/completions` API. Being
the first API to popularize LLM, it has become the industry `de facto` standard, supported not
only by OpenAI, but also Claude, Gemini, Perplexity, Grok, Qwen, Kimi, GLM, MiniMax, Mistral,
OpenRouter, Ollama, oMLX, and others (some with variations in the actual endpoint URL). It governs
the format of the JSON data sent to/from the LLM runner. It also governs how the SSE protocol is
used to stream the return completion.

**Server-sent events streaming**: [commercial LLMs, such as ChatGPT, and tool use protocol, such as
MCP's "Streaming HTTP", often use server-sent events (SSE) to stream
replies](https://docs.apidog.com/sse-debugging-629889m0#auto-merge-message). SSE allows multiple
streams interleaved into one connection. In this tutorial, we see how error messages can be tagged
as `"error"` SSE event and sent alongside normal messages. In processing the SSE stream, the front
end can identify and handle the `"error"` event separately. We will have another use of stream
interleaving in subsequent tutorials and projects.

For this tutorial, our back-end harness, `harnessd` ('*d*' for *daemon*, as a long-running background
Unix process that acts as a server is usually called), has two APIs:
- `/`: uses HTTP GET to check that the harness is up and running!
- `/llmprompt`: uses HTTP POST to post user's prompt to the LLM runner.

Using the following syntax:
```html
url-endpoint
-> request: data sent to harness
<- response: data sent to agent followed by HTTP Status
```

The protocol handshake consists of:
```html
/
-> HTTP GET
<- "UM EECS Agentic harnessd" 200 OK
    
/llmprompt
-> HTTP POST { model, messages, stream=true }
<- { OpenAI's /v1/chat/completions SSE stream } 200 OK
```
> Note: '/' API is **disabled** on `mada.eecs.umich.edu` to deter random probing.

## Data format
To post a prompt to the harness using the `llmprompt` API, the front-end agent sends a **JSON
object** consisting of a `model` field, a `messages` field, and a `stream` field. The `model` field
holds the name of the model, for example, `gemma4:e4b` or `qwen3.5:9b`. The `messages` field carries a JSON Array of
one or more JSON objects. The `content` of each message carries a prompt, and the `role` specifies
the kind of prompt, whether it's a `"user"` prompt, for the LLM to complete, or a `"system"` prompt,
giving the LLM instructions. Completion from the LLM will have role set to `"assistant"`. Remember
to separate each element with a comma if you have more than one element in the array. The `stream`
field indicates whether the LLM runner should stream its response or batch and send it in one
message. For example:
```json
{
    "model": "gemma4:e4b",
    "messages": [
        {
            "role": "user",
            "content": "howdy?"
        }
    ],
    "stream": true
}
```
> Some models require `"max_tokens"` to be listed as a top-level field, in addition.

Upon receiving this JSON object, `harnessd` simply forwards it to an LLM runner. In this course, we
only work with streaming responses, so `stream` is always set to `true`, and the reply from the LLM
runner is in the form of an SSE stream.

### SSE stream

Server-Sent Events (SSE) stream consists of **text strings** in a specific format:
```console
event: watchamacallit
data: a line of info associated with the watchamacallit event

event: yabadabado
data: a line of yabadabado info
data: another line of yabadabado info

data: a line of info implicitly associated with the default Message event

data: another line also of the Message event
```
Each event is tagged with an `event` line followed by the event's name. An event line is delimited
with a newline (`'\n'` or, for streams from a Python server or on Windows, `"\r\n"`). Then followed by
one or more lines of data associated with that event. Each `data` line is also delimited with a newline.
An empty line (equivalently, two consecutive newlines `"\n\n"`) denotes the end of an event block.

When no `event` is explicitly specified prior to a `data` line, as in the last two `data` lines in
the above example, the `data` line is assumed to be associated with the default `Message` event.
To put it another way, a `data` line after an empty line is assumed to be part of the default
`Message` event.

An SSE stream returning from an `/llmchat` POST would look like the following:
```json
data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":0,"model":"keepalive","choices":[{"index":0,"delta":{"role":"assistant","content":""},"finish_reason":null}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372901,"model":"gemma4:e4b","choices":[{"index":0,"delta":{"role":"assistant"}}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372902,"model":"gemma4:e4b","choices":[{"index":0,"delta":{"content":"Howdy!"}}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372902,"model":"gemma4:e4b","choices":[{"index":0,"delta":{"content":" What can I"}}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372902,"model":"gemma4:e4b","choices":[{"index":0,"delta":{"content":" help you with"}}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372902,"model":"gemma4:e4b","choices":[{"index":0,"delta":{"content":" today? 😊"}}]}

data: {"id":"chatcmpl-46c4661a","object":"chat.completion.chunk","created":1788372902,"model":"gemma4:e4b","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]

```

On API test app such as Postman, the `data` tag may not be shown, only the data lines. On Apidog, the token stream is **auto-merged** into a readable paragraph.

While the above is the official stream format specified in the SSE specification, OpenAI's
`/v1/chat/completions` API has some divergence, as specified in their [Create chat
completion](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
document. In this tutorial, `harnessd` works as a straightforward proxy, it simply passes traffic
straight through. It does **not** accumulate and store traffic going in either direction.

# Specifications

There are **TWO** parts to this tutorial: a front-end mobile agent and a back-end harness.
For the front end, you can build either for Android with Kotlin/Compose or for iOS in SwiftUI.
For the back end, you can choose between these micro web frameworks: Echo (Go),
Fastify (TypeScript), Starlette (Python), or Axum (Rust).

You only need to build **one** front-end agent, **AND** **one** of the alternative back-end harnesses.
Until you have a working harness of your own, you can use the one running on `mada.eecs.umich.edu`
to test your front end. To receive full credit, your agent **MUST** work with your own harness
**and** with the one on `mada.eecs.umich.edu`. Your harness can connect to either a cloud-based or a
self-hosted LLM. We have provided a list of LLM providers with free-tier access. You will need to
apply for an API key at the provider of your choice (usually no credit card required). We have also provided [instructions on how to host a local LLM provider](llmprompt-backend#appendix-a). Local
hosting is optional.

- [llmPrompt Android](llmprompt-compose)

- [llmPrompt iOS](llmprompt-swiftUI)

<div class="primer-spec-callout warning exclamation" markdown="1">
**IMPORTANT:** unless you plan to learn both the Android and iOS platforms, you should 
do all tutorials on the same platform as for your projects.
</div>

- [llmPrompt Back End](llmprompt-backend)

:warning:**There is a graded TODO item in the back-end spec that you must complete as part of the tutorial.**

---
Prepared by Sugih Jamin | Last updated: October 28th, 2026

**Acknowledgments**: *I have used Gemini 3.5+ to proofread text, refine phrasing, and improve stylistic
flow throughout this course. All structural concepts, technical details, and final editorial
decisions remain entirely my responsibility.*
