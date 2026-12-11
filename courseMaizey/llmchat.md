---
layout: spec
---

# Tutorial: llmChat
### See [Course Schedule](https://reactive.eecs.umich.edu#schedule) (click the "DUE" button) for due date.

**Prompt context**: when interacting with users, LLMs are usually memoryless. Each prompt is
standalone. If you want to keep a continuing back-and-forth "conversation" with an LLM, you must
send a transcript ("context") of your ongoing "conversation" up to the current point. In this
tutorial, we store each prompt from the user and the reply ("completion") from the LLM ("assistant")
in a SQLite database, whose recent entries we keep in memory. With each new prompt from the user, 
we send the full transcript of the user's conversation with the LLM, in chronological order, over 
to the LLM before sending the new prompt.

**<code>appID</code>**: Since you will be sharing a multi-tenant database storage with the rest of the
class, we need to identify your entries so that we forward only your entries to the LLM runner during your
conversation. We accomplish this by tagging each row of your database entry with your `appID`, which is
the package name (Android) or bundle identifier (iOS) of your app.

<span style="display:block;text-align:center">
    <img
        src="https://reactive.eecs.umich.edu/img/llmChat/llmchat-backend.webp?v=2"
        width="100%"
        alt="Image showing"
        loading="lazy"
        decoding="async"
    />
    <br />
    <i><code>chatterd</code> serving as SSE proxy and providing context for Ollama</i>
</span>

## About the tutorials
This tutorial can be completed individually or in teams of up to two students. You are free to
change partners for each assignment.

Treat messages you send to `harnessd` and the LLM runners as public utterances with **no reasonable
expectation of privacy** and know that these are recorded for grading purposes and provided to LLM
runners for contextual interactions.

# Objectives

## Front end:
- Send `appID` to multi-tenant back end to identify current user

## Back end:
- Set up a relational database schema to hold LLM conversation context
- Use user's `appID` to differentiate user contexts in a multi-tenant database
- Persist user's prompt in addition to forwarding prompt to an LLM runner
- Retrieve and creation of conversation context
- Stream returning prompt completion token while accumulating the tokens
- At end of stream, persist accumulated tokens as full completions to database
- Keep recent conversations in available RAM by utilizing SQLite's write-ahead-logging and OS page buffering

# API and protocol handshake

In this tutorial, we add one new API to `harnessd`:
- `/llmchat`: uses HTTP POST to post user's prompt to the LLM runner. The **main difference** between `/llmprompt` and `/llmchat` is the addition of `appID` to the payload sent to `harnessd`.

Using this syntax:
```html
url-endpoint
-> request: data sent to Server
<- response: data sent to Client followed by HTTP Status
```

The protocol handshake consists of:
```html
/llmchat
-> HTTP POST { appID, model, messages, stream=true }
<- { SSE event stream } 200 OK
```

## Data formats

To post a prompt to `harnessd` with the `llmchat` API, the front-end client sends
a **JSON Object** consisting of an `appID` field to uniquely identify this client to the multi-tenant back-end
database. The rest of the payload remains the same as that of `/llmprompt`. For example:
```json
{
    "appID": "edu.umich.reactive.apidog",
    "model": "gemma4:e4b",
    "messages": [
        { "role": "user", "content": "Where is Agra?" }
    ],
    "stream": true
}
```

### SSE stream

The format of the SSE stream returned by `harnessd` in this tutorial follows the official SSE specification.
On error, the following `error` event will be returned:
```json
event: error
data: <error message>
```

# Specifications

As in previous tutorials, you only need to build **one** front end, **AND** **one** of the alternative back-end stacks. Until you have a working backend of your own, you can use `mada.eecs.umich.edu` to test your front end. To receive full credit, your front end **MUST** work with both `mada.eecs.umich.edu` **and** your own back end. 

## Front end

We continue to use the front end from the `llmPrompt` tutorial with only **four** modifications, mostly related to the maintenance and use of `appID`:

<details markdown="1">
  <summary><code>Android Compose</code></summary>

In the file `Rein.kt`:
1. replace `/llmprompt` with `/llmchat` in the global variable `api`.
2. add an `appID` property to the `OpenAIRequest` data class:
```kotlin
    val appID: String,
```
3. add an `appID` property to the `Rein` class:
```kotlin
    private val appID = BuildConfig.APPLICATION_ID
```
4. and set it when constructing an `OpenAIRequest` in `llmPrompt()`:
```kotlin
            appID = appID,
```    
We use `llmPrompt()` to communicate with `harnessd` unmodified otherwise.

### Expected behavior
Carrying a "conversation" with an LLM:

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmchat-compose-480.mp4?v=0" type="video/mp4" alt="llmChat Android video demo" loading="lazy" decoding="async"/>
</video>
</details>

<details markdown="1">
  <summary><code>iOS SwiftUI</code></summary>

In the file `Rein.swift`:
1. replace `/llmprompt` with `/llmchat` in the global variable `api`.
2. add an `appID` global variable:
```swift
private let appID = Bundle.main.bundleIdentifier
```
3. add an `appID` property to the `OpenAIRequest` data class:
```swift
    let appID: String?
```
4. and set it when instantiating an `OpenAIRequest` in `llmPrompt(_:_:completion:)`:
```swift
            appID: appID,
```
We use `llmPrompt(_:_:completion:)` to communicate with `harnessd` unmodified otherwise.

### Expected behavior
Carrying a "conversation" with an LLM:

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmchat-swiftUI-480.mp4?v=0" type="video/mp4" alt="llmChat iOS video demo" loading="lazy" decoding="async"/>
</video>
</details>

<div class="primer-spec-callout danger" markdown="1">

DISCLAIMER: the video demo shows you one aspect of the app's behavior. It is **not** a substitute for the spec. If there are any discrepancies between the demo and this spec, please follow the spec. The spec is the *single source of truth*. If the spec is ambiguous, please consult the teaching staff for clarification.
</div>

### Front-end submission guidelines

We will only grade files committed to the `main` branch. If you've created multiple 
branches, please merge them all to the main branch for submission.

Push your front-end code to the **same** GitHub repo used in the previous tutorial:

- Open GitHub Desktop and click on `Current Repository` on the top left of the interface
- Click on the GitHub repo you created at the start of this tutorial
- Add Summary to your changes and click `Commit to main` at the bottom of the left pane
- Since you have pushed your back-end code, you'll have to click `Pull Origin` to sync up the repo on your laptop
- Finally click `Push Origin` to push all changes to GitHub

:point_right: Go to the GitHub website to confirm that your front-end files have been uploaded to your GitHub repo. Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and
build and run your submission to make sure that it works. You will get ZERO points if your tutorial
doesn't open, build, or run.

:warning:**IMPORTANT:** If you work in a team, put the names and uniqnames of all members in your repo's
`README.md` so that we'd know (click the pencil icon in the upper right corner of the `README.md`
box on your git repo to edit). Otherwise, we could mistakenly think that you were cheating and
accidentally report you to the Honor Council, which would be a hassle to undo.

Enter your uniqname (and that of your team
mates') and the link to your GitHub repo on the [Tutorial and Project Links
sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing) for this tutorial (separate from the first tutorial).
The request for teaming information is redundant by design.

## Back end

The balance of work in this tutorial is more heavily weighted towards the backend:

- [llmchat Back End](llmchat-backend)

<hr>
Prepared by Sugih Jamin | Last updated: August 28th, 2026
