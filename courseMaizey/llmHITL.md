---
layout: spec
---

# Tutorial: llmHITL
### [Course Schedule](https://reactive.eecs.umich.edu#schedule)

The exciting thing about agentic AIs is that they can act on the physical world, beyond looking up
information. They can do this when we give them tools that are not just pure functions, but
*operative tools* with real-world, sometimes irreversible, side effects. In our (futile?) attempt to
guard against potential harm operative tools can inflict upon their users and the physical world, we
try to put limits and guardrails against the intellectual capacities that will unlock these
capabilites. We design the tools so that they can only perform a defined set of actions in a
contained system (we hope). We impose human-in-the-loop (HITL) checks on their actions. In this
`llmHITL` tutorial, we require authorization by authenticated user before our operative tools can
perform any action.

This tutorial may be completed individually or in teams of at most 2. You can partner differently
for each tutorial.

We assume that you're building off your `llmChat` tutorial, front- and back-ends. If you haven't
done that tutorial, you should complete it first. To access your back end, you will need your
[self-signed certificate](llmprompt-swiftUI#installing-your-self-signed-certificate) installed on
your front-end.

## Expected behavior

To bring the provision of HITL into sharp relief, this tutorial minimally adds a requirement for
authorization to the tools we built in the `llmTools` tutorial. The tool, `get_loc_auth`, requires
an authorization `ticket` as its first argument, but is otherwise the same `get_location` tool we've
seen previously. Similarly, `get_weather_auth` requires an authorization `ticket` as its first
argument. If the authentication ticket is valid, `get_weather_auth` simply calls `get_weather` and
returns the result to the LLM caller. In terms of end-user functionaliy of the agent, it still does
only one thing: to answer the question, "What is the weather at my location?", except it now
requires authorization from authenticated user to read device location and, optionally, to make API
call to perform web search.

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmHITL-480.mp4?v=0" type="video/mp4" alt="llmHITL video demo" loading="lazy" decoding="async"/>
</video>

<div class="primer-spec-callout danger" markdown="1">

DISCLAIMER: the video demo shows you one aspect of the app's behavior. It is **not** a substitute
for the spec. If there are any discrepancies between the demo and the spec, please follow the spec.
The spec is the *single source of truth*. If the spec is ambiguous, please consult the teaching
staff for clarification.

Treat messages you sent to `harnessd` and the LLM runners as public utterances with **no
reasonable expectation of privacy** and know that these are recorded for the purposes of carrying
out contextual interactions with the LLMs and for grading. 
</div>

# Objectives

## Front end:
- Google Sign-in (OAuth2.0) API
- Secure-enclave encryption/decryption of authentication ticket
- Biometric-guarded access to stored encrypted authentication ticket
- Network-initiated biometric check
- A tool for LLM to obtain authorization ticket
- An on-device tool requiring authorization ticket to operate

## Back end:
- Google Sign-in ID token validation
- Limited-lifetime ticket generation and storage
- A back-end tool requiring authorization ticket to operate

# Using Google Sign-In for Authentication 

To deliver HITL using on-device authentication, we first introduce the use of [OAuth
2.0](https://developer.okta.com/blog/2017/06/21/what-the-heck-is-oauth) as implemented by [Google
Sign-In](https://developers.google.com/identity/siwg#ready-to-get-started), a part of the [Google
Identity Platform](https://developers.google.com/identity/protocols/oauth2). While intended to be
used on the iOS platform, the Google Sign-In process works as well on Android platform---with more
straight-forward developer experience than other, newer authentication flows developed for the
Android platform. We have chosen to use the same process for both platforms. Apple, Meta, X, WeChat,
among others, [all use OAuth 2.0](https://en.wikipedia.org/wiki/List_of_OAuth_providers) for 
authentication. We've chosen Google Sign-in for illustrative purposes due to its ubiquity.

<div class="primer-spec-callout warning" markdown="1">

**DISCLAIMER:** this tutorial is not an exercise in the design of a secure authentication protocol.
It is only meant to familiarize you with some of the authentication tools available in the mobile
environment. The protocol implemented here has **not** been vetted by a security expert. :warning:Do **NOT**
use it in production.:warning:

Further, we assume that authentication is authorization---not the best security practice. As long as
you're authenticated, you can perform any of the app's functions. We don't separately check whether
you're authorized to perform any particular task.
</div>

## Authorization Flow

Here's the authorization flow:
1. We've designed the agent to require authorization at individual tool level. Using
   the app to interact with an LLM itself does not require authorization. Some tools may require
   authorization to perform its function, others not. To reduce the number of trips the app makes to
   secure storage, we retrieve any previously stored authorization ticket at the launch of the
   app, however, it is **not** an error to not have a valid ticket stored, the ticket will simply
   be (re-)acquired on its actual use.

2. The agent provides a `get_auth` tool that an LLM can call to obtain a ticket. If the agent has a
   valid ticket, it can return the ticket to the LLM immediately. Otherwise, it tries to obtain one.

3. To obtain a new ticket, the agent first need a valid Google ID Token. When a user successfully
   sign in, Google Sign-in returns a valid Google ID Token. If the user is already signed in or if
   their ID Token from an earlier sign in is still valid and can be refreshed, we re-use the
   existing token and don't initiate another sign-in.

4. Once we have a valid ID Token, we can send it to `harnessd` to obtain an authorization ticket. To
   check the validity of the ID token, the backend also needs the app's Google Client ID.

5. Upon receiving a new ticket from `harnessd`, we save it to the device's secure storage.

6. As long as the ticket is valid, i.e., its lifetime has not expired, the LLM can use it to call
   tools requiring authorization without further checks on the user's authentication and
   authorization.

Later we will add biometric control to access the device's secure storage:
1. to retrieve previously stored ticket at launch (#1 above), and
2. to save or update the authorization ticket in secured storage (#5).

Crucially, our use of biometric check does **not** make the sign-in process itself any more secure.
If you don't have a ticket from a previous run of the app stored, or if storing your ticket failed
for whatever reasons, you can still sign in with Google and perform tool call requiring
authorization. Even without a stored ticket, as long as your previous Google Sign-in has not
expired, you can also still obtain a new ticket without being prompted to sign in again, as per
standard Google Sign-in behavior. The only purpose of the biometric check is to control access to
the stored ticket across app launches.

<div class="primer-spec-callout danger" markdown="1">
<details markdown="1">
  <summary>Signing out is not logging out</summary>

**WARNING:** With Google Sign-In, signing out only signs the user out of the app, it does not log
the user out of Google on the device. Subsequently, all the user has to do to sign back in on the
app is to select their account. Google will not challenge them for password again. Apparently, this
is OAuth 2.0 standard-compliant behavior. The user is thus left vulnerable on public computers (see
[github](https://github.com/google/google-api-javascript-client/issues/419) and
[stackoverflow](https://stackoverflow.com/a/39151275) postings). Further, if the app is killed or
force closed from outside the app, the user will not be signed out. The only way to sign a user out
from the device is through the user's `Manage your Google Account` button on a browser or Google
app. Navigate to `Security > Your devices`. Click on the three vertical dots on the upper right of
your device's card on the web page and choose `Sign out`. 
</details>
</div>

# API and protocol handshakes

To obtain a limited-lifetime authorization ticket, we add an `/addagent` API to `harnessd`:
- `addagent`: uses HTTP POST to add an authenticated agent

Using this syntax:
```html
url-endpoint
-> request: data sent to Server
<- response: data sent to Client
```

the additional protocol handshake consists of:
```json
/addagent
-> HTTP POST { clientID, idToken }
<- { ticket, creator, lifetime } 200 OK
```
If `harnessd` cannot validate the provided `idToken`, `addagent`
returns HTTP status code 401, "Unauthorized".

## New `/addagent` API data formats

The data format `addagent` expects is, assuming use of Google Signin for authentication:
```json
{
    "clientID": "YOUR_CLIENT_ID",
    "idToken": "YOUR_GOOGLE_ID_TOKEN"
}
```
where:
- `YOUR_CLIENT_ID` is issued by Google Signin when you create an
OAuth 2.0 Client ID with Google Sign-In and 
- `YOUR_GOOGLE_ID_TOKEN` is issued to the user when they signed in.

## Tool definition JSON files

We add two new on-device tools: `get_auth` and `get_loc_auth`:
- on your laptop, go to your tools folder (`/YOUR:TUTORIALS/tools`)
- in your text editor, for each new tool, create a new file, put the JSON schema below in it,
and save the file as **plain text** with the indicated names
- `get_auth.json`:
```json
{
    "type": "function",
    "function": {
        "name": "get_auth",
        "description": "Get authorization ticket",
        "parameters": {
            "type": "object",
            "properties": {}
        }
    }
}
```
- `get_loc_auth.json`:
```json
{
    "type": "function",
    "function": {
        "name": "get_loc_auth",
        "description": "Get current location, requiring authorization ticket",
        "parameters": {
            "type": "object",
            "properties": {
                "ticket": {
                    "type": "string",
                    "description": "Authorization ticket obtained from get_auth tool"
                }
            },
            "required": [ "ticket" ]
        }
    }
}
```

Don't forget to git add these new tools JSON files.

# Specifications

As in previous tutorials, you only need to build **one** front end, **AND** **one** of the
alternative back-end stacks. To receive full credit, your front end **MUST** work with your own back
end and with `mada.eecs.umich.edu` (see below).

You will need all the functionalities of the `llmTools` tutorial, including the location manager, so
you should build off your code base from that tutorial. The bulk of the work in this tutorial is on
the front end. You can start there:

- [llmHITL Compose](llmHITL-compose)
- [llmHITL SwiftUI](llmHITL-swiftUI)

And upgrade **one** of the alternative back-end servers:

- [llmHITL Back End](llmHITL-backend)

If you choose to work on the back end first, be prepared that you won't be able 
to test it until you have obtained a Google **ID Token** from your front end.

<hr>
Prepared by Sugih Jamin | Last updated: October 3rd, 2026
