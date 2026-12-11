---
layout: spec
---
# Tutorial: llmPrompt SwiftUI

### [Cover Page](llmprompt)

This part of the tutorial introduces you to the iOS app development environment. You'll learn some
Swift syntax and SwiftUI features to build reactive UI declaratively. This tutorial can be
completed on the iOS simulator. Let's get started!

### Expected behavior
Posting a prompt and receiving and displaying streamed response:

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmprompt-swiftUI-480.mp4?v=0" type="video/mp4" alt="llmPrompt video demo" loading="lazy" decoding="async"/>
</video>

<div class="primer-spec-callout danger" markdown="1">

DISCLAIMER: the video demo shows you one aspect of the app's behavior. It is **not** a substitute
for the spec. If there are any discrepancies between the demo and this spec, please follow the spec.
The spec is the *single source of truth*. If the spec is ambiguous, please consult the teaching
staff for clarification.

Be patient, the app on your device or simulator will be very slow because we’re running in debug
mode, tethered to Xcode, not as stand-alone app in release mode. It could take several seconds after
launch for the app's first screen to show up. 
</div>

# Preliminaries

Before we start, you'll need to prepare a GitHub repo to submit your tutorials and for us to
communicate your tutorial grades back to you. Please follow the instructions in [Preparing GitHub
for Reactive Tutorials and Projects](getting-started-github), up to but **not including** the
[GitHub Branching](getting-started-github#github-branching-for-dual-backendfrontend-repo) section, and then return here to continue.

If you don't have an environment set up for iOS development, please read the course notes on
[Getting Started with iOS Development](getting-started-ios) first.

## Creating an Xcode project

In the following, replace `<YOUR:UNIQNAME>` with your uniqname. Apple will complain if your `Bundle
Identifier` is not globally unique. Using your uniqname is one way to generate a unique `Bundle
Identifier`.

Depending on your version of Xcode, the screenshots in this and subsequent specs may not look
exactly the same as what you see on screen.

In the following, replace `/YOUR:TUTORIALS/` with the name of your tutorials folder.
1. Click `Create a new Xcode project` in &ldquo;Welcome to Xcode&rdquo; screen ([screenshot](https://reactive.eecs.umich.edu/img/PUI/iOS/CreateNewProject.png)) or `New Project > Choose Template...`
2. Select `iOS > App` and click `Next` ([screenshot](https://reactive.eecs.umich.edu/img/PUI/iOS/App.png), be careful that you select `iOS` and **not** `macOS`)
3. Enter `Product Name`: Agent
4. `Team`: None
> if you don't have one yet, otherwise choose your `Personal Team`
5. `Organization Identifier`: edu.umich.`<YOUR:UNIQNAME>` 👈👈👈
> replace `<YOUR:UNIQNAME>` with yours, remove the angle brackets,`< >`
6. `Interface`: SwiftUI 
7. `Language`: Swift
8. Leave the other fields as `None` and all boxes unchecked, click `Next`
9. On the file dialog box that pops up, put your `Agent` folder in `👉👉👉 /YOUR:TUTORIALS`, where
   `YOUR:TUTORIALS` is the name you've given your assignment GitHub repo clone in [Preparing GitHub
   for Reactive Tutorials and Projects](getting-started-github) (`agentic` in the example below). 
10. Leave `Create Git repository on my Mac` **UNCHECKED**
    ([screenshot](https://reactive.eecs.umich.edu/img/PUI/iOS/noGit.png)). We will add the files to
    GitHub using GitHub Desktop instead.
11. Click `Create`

Once the project is created, navigate to your project editor (top line of Xcode left pane showing
your `Product Name`). Xcode will then show the `General` settings for your project in its middle
pane. In the `Minimum Deployments` section, using the drop-down selector, choose iOS 18 or later
(iOS 26 is fine).

Next click the `Signing & Capabilities` tab (up top, next to the `General` tab). In the `Signing`
section. If you selected `None` for `Team` when creating your project above, you will need to
specify a `Team`. If you don't yet have a `Personal Team`, please create one now (for free) using
your Apple ID. In the drop down menu next to `Team` select `Add an Account...` at the bottom of the
menu, sign in using your Apple ID and follow the prompts to create one. Finally confirm that your
`Bundle identifier` is `edu.umich.<YOUR:UNIQNAME>.agent`. Apple will complain if your `Bundle
Identifier` is not globally unique.

## Check in to GitHub

Open **GitHub Desktop** and
- Click `Current Repository` on the top left of the interface
- Click on the assignment GitHub repo you cloned above
- Add Summary to your changes and click `Commit to main` at the bottom of the left pane
- If you have a teammate and they have pushed changes to GitHub, you'll have to click `Pull Origin` and resolve any conflicts, re-commit to main, and
- Finally click on `Push Origin` to push changes to GitHub

> If you are proficient with git, you don't have to use GitHub Desktop. However, we can only help
  with GitHub Desktop, so if you use anything else, you're on your own.

:point_right: Go to the GitHub website to confirm that your folders follow this structure outline:
```console
YOUR:TUTORIALS
    |-- Agent
        |-- Agent
        |-- Agent.xcodeproj
```

<div class="primer-spec-callout danger" markdown="1">

If the folders in your GitHub repo do not have the above structure, we will not be able to grade
your tutorials and **you will get a ZERO**. 
</div>

## Xcode project structure

The left or `Navigator` pane of your Xcode window should show your project files under `agent`
project (top-line), in a `agent` folder:

- `AgentApp`: named after your project, this file tells iOS the entry point (`@main`) of your app.
  Only one data type (`struct`) can be so tagged. This struct describes the `Scene` in which the
  window hierarchy of your app resides. `WindowGroup` is the window hierarchy for your `Scene`
  (we'll discuss the keyword `some` later). Unlike on the iPads or Macs where an app can have
  multiple scenes, each iPhone app can have only one scene.

- `ContentView`: It will hold user exchanges with the LLM runner later.

We will later create additional Swift files. The agent has two main parts: the UI to communicate
with the user and the `Rein` to control and communicate with the harness and LLM. We put the main UI
in `ContentView.swift` but break out the chat conversation UI and put it in `ChatView.swift`. Code
to control and communication with the harness we'll put in `Rein.swift`. Variables to hold user
compile-time choices and run-time input we'll put in an `AppViewModel` class in `AgentApp.swift`.

<details markdown="1">
  <summary>UI Design</summary>

One can easily spend a whole weekend (or longer) getting the UI &ldquo;just right.&rdquo;

:point_right: We won’t be grading you on how beautiful your UI looks. You’re free to design your UI
differently, so long as all indicated UI elements are **functioning as specified and fully visible
and non-overlapping on the screen**. 
</details>

<details markdown="1">
  <summary><tt>#Preview</tt></summary>

The `#Preview` feature is used by Xcode only during development, to preview your View(s). If the
preview pane is not showing, you can toggle it by checking `Canvas` on the `Adjust Editor Options`
menu on the top right corner of your Xcode window
([screenshot](https://reactive.eecs.umich.edu/img/llmPrompt/iOS/Canvas.png)). The preview **only**
renders your View, it is not a simulator: it won't run non-UI related code. Given the simple,
single-page nature of our apps, I found the preview to be of limited use and rather slow and would
therefore just comment out the `#Preview` feature, which automatically disables preview and closes
the `Canvas` pane.
</details>

# <tt>Agent</tt> app

In Swift, to throw and exception, you must provide an object conforming to the `Error` protocol. We
define an `Exception` struct for this purpose at the top of your `AgentApp.swift` file, after the
`import SwiftUI` line:
```swift
import Foundation

struct Exception: Error, LocalizedError {
    let errorDescription: String?
}

extension Optional where Wrapped == String {
    var nilIfEmpty: String? {
        guard let self, !self.isEmpty else { return nil }
        return self
    }
}

```
We've also taken the opportunity to add the `nilIfEmpty` extension method to the `Optional` type. We will gather all potentially project-wide useful helper `struct`s and extensions at the top of `AgentApp.swift` file to make them easy to find.

## <tt>AppViewModel</tt>

Next we define an `AppViewModel` to hold the user's input (and variables accessed by multiple SwiftUI Views,
to be discussed later). Add the following `AppViewModel`
class to your `AgentApp.swift` file, following the above: 
```swift
@Observable
final class AppViewModel {
    let rein = Rein()
        
    var message = "howdy?"
    let instruction = "Type a message…"

    var errMsg = ""
    var showError = false
    
    var conversation: [Chat] = []
}

```
We have annotated the `AppViewModel` with the `@Observable` macro (part of the `Observation`
package) so that its mutable properties are *observable*. The mutable `conversation` array will be
used to hold prompt and completion exchanges between the user and the LLM. When a SwiftUI `View` reads
the value of an observable variable (the *subject*), the `View`` is **automatically subcribed** to
the subject, i.e., it will be automatically recomputed and re-rendered whenever the value of the
variable changes.

> At this point Xcode will complain that it cannot find `Rein` and `Chat` in scope. You can ignore the
errors, we will provide these next.

## <tt>Chat</tt>

We next define a `Chat` structure to hold the prompt and completion we want to display.

Create a new Swift file:
1. Right click on the `Agent` folder (second line, not the project on the first line) on the
   left/navigator pane
2. Select `New Empty File...`
3. Rename the file from `Untitled.swift` to `ChatView.swift`

add the following `Chat` struct to the file:
```swift
import SwiftUI

@Observable
final class Chat: Identifiable {
    let id: UUID = UUID()   // view ID
    @ObservationIgnored
    var role: String
    var content: String   // for reactive UI to display streaming tokens
    @ObservationIgnored
    var timestamp: String
    
    init(role: String = "user", content: String = "", timestamp: String = Date().ISO8601Format()) {
        self.role = role
        self.content = content
        self.timestamp = timestamp
    }
}
```
The `Chat` struct conforms to the `Identifiable` protocol, which simply means that it contains an
`id` property that SwiftUI can use to uniquely identify each instance in a list. When identifiable
items in a list moved up or down the list but otherwise not modified, SwiftUI can skip re-rendering
them. We use randomly generated UUID to identify each `Chat`.

## <tt>Rein</tt>

We now define the rein to control and communicate with the harness. Create another new Swift file
and name it `Rein.swift`.

We represent the request JSON data format for OpenAI `/v1/chat/completions` API with an
`OpenAIRequest` structure and its response with an `OpenAIResponse` structure. Put the following in
your `Rein.swift`: 
```swift
import SwiftUI

struct Message: Encodable {
    let role: String
    let content: String?
    
    init(role: String = "user", content: String = "") {
        self.role = role
        self.content = content
    }
}

struct OpenAIRequest: Encodable {
    let model: String
    let max_tokens = 8192   // don't cut off reasoning stream
    var messages: [Message]
    var stream = true
}

struct OpenAIResponse: Decodable {
    let model: String?
    let choices: [Choice]?   // guaranteed only one completion choice
    let created: Double?
    
    struct Choice: Decodable {
        let delta: Delta?
        let finish_reason: String?
    }
}

struct Delta: Decodable {
    let content: String?
    let reasoning: String?
    let reasoning_content: String?
}

enum SseEvent { case Error, Message, Unknown }

struct SseAccumulator {
    let completion: Chat
    let errMsg: Binding<String>
}
```
Conformance to the `Encodable` protocol allows Swift `Codable` package to convert conforming Swift
data types, including nested ones, into JSON strings. Conversely, conformance to `Decodable` allows
JSON strings received from the network to be converted into (nested) Swift data types by the
`Codable` package.

We also set streaming of the completion tokens (`var stream = true`), which will use the Server-Sent Event
(SSE) protocol. Our agent recognizes two SSE events, as encoded in the `SseEvent` enum. The streamed completion tokens will be accumulated into the `SseAccumulator` struct.

We next define a number of constants telling the agent how to connect to the harness. Since you will
be changing these for different test cases, you may want to put them at the top of the file, below `import SwiftUI`, for easy access. 
```swift
private let harness = "https://mada.eecs.umich.edu"
private let api = "/llmprompt"
private let model = "gemma4:e4b"
private let showThinking = true
```
> The `model` constant is used when connecting to a local LLM runner. For cloud-based runners, the
  actual model used will be filled in by the back-end harness to the appropriate model for each
  runner. The `showThinking` constant toggles whether to show the `<think></think>` output of some
  LLMs (Qwen, DeekSeek). We can extend the app to add a button to set this variable, right now, it's
  left as excercise for students! 😊

We declare a global instance of `JSONDecoder` to be used throughout the app, instead of having to
instantiate one for each arriving token. Then we start the definition the `Rein` structure by declaring
the `isThinking` property. It will be used to control the display of `<think></think>` fencing:
```swift
private let Json = JSONDecoder()
struct Rein {
    private static var isThinking = false

    // rein control

}
```
Rein control methods communicate with the back-end harness at the provided `harness` url and `api`
end point.

<details markdown="1">
  <summary>Connecting directly to an LLM runner</summary>

  **WARNING: NOT RECOMMENDED FOR SECURITY REASON**

  Third-party LLM runners, such as those from OpenAI, Anthropic, OpenRouter, etc., usually require an
  API key to use. Storing your API key on device is not recommended for security reasons:
  1. on mobile platforms, there is no equivalent to back-end `dotenv` libraries that load
     environment variables at run time. Instead, such variables are usually stored in a local config
     file loaded to your app's memory at build time. In-memory variables are vulnerable to a memory
     dump. Mobile devices are considered less secure than hardened back-end servers because an attacker
     can more easily gain access to a mobile device than to the back-end server, and
  2. an attacker with access to your device can also mount a man-in-the-middle attack and spoof your
     server's certificate to obtain your API key.

  Instead, we've adopted the practice of keeping your API key in back-end server's environment
  variables. 
</details>

To send a prompt to the harness, the user calls the asynchronous function `llmPrompt(_:completion:errMsg:)`. Replace `// rein control` comment above with the following function definition:
```swift
    func llmPrompt(_ messages: [Message], completion: Chat, errMsg: Binding<String>) async {
        
        guard let harnessApi = URL(string: "\(harness)\(api)") else {
            errMsg.wrappedValue = "Bad harness URL \(harness)\(api)"
            return
        }

        // prepare request
        let openAIRequest = OpenAIRequest(
            model: model,
            messages: messages,
        )
        let request = Result { try prepareRequest(harnessApi, openAIRequest) }
        guard case .success(let request) = request else {
            if case .failure(let error) = request {
                errMsg.wrappedValue = "Prepare request failed \(error)"
            }
            return
        }

        // post request        
        guard let bytes = try? await postPrompt(request) else {
            errMsg.wrappedValue = "Connect to harness failed"
            return
        }

        // process response    
        var acc = SseAccumulator(completion: completion, errMsg: errMsg)
        do {
            try await processSse(bytes, &acc)
        } catch {
            errMsg.wrappedValue = "SSE parsing failed \(error)"
            completion.content.append("\n\n**\(errMsg.wrappedValue)**\n\n")
        }
    }
```
The `errMsg` property is a mutable variable of type `Binding<String>`, which means that updating its
value will notify observers of the change--*think of it* like pass-by-reference (it's not actually
pass-by-reference, but you gain the same capability to modify the variable). We'll see later that
updating `errMsg` causes an alert dialog box to pop up in the UI, to warn the user.

The harness in this tutorial serves as a straight-through proxy for the LLM runner. We can thus
send our prompt requests using OpenAI-compatible `/v1/chat/completions` API's JSON data format:
```json
{
    "model": string,
    "messages": [
        {
            "role": string,
            "content": string
        }
    ],
    "stream": boolean
}
```

Here's the definition of `prepareRequest(_:_:)`. Put it **inside** your `Rein` structure, **outside** the `llmPrompt(_:completion:errMsg:)` function:
```swift
    private func prepareRequest(_ harnessApi: URL, _ payload: OpenAIRequest) throws -> URLRequest {
        let requestBody = try JSONEncoder().encode(payload)
        
        var request = URLRequest(url: harnessApi)
        request.timeoutInterval = 1200 // for 20 minutes
        request.httpMethod = "POST"
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.httpBody = requestBody
        
        return request
    }
    
```

Given a Swift `OpenAIRequest` struct, we can't just post it to the server as is. The server may not
be, and actually is not, written in Swift, and could have a different memory layout for various data
structures. Presented with a chunk of binary data, the server will not know that the data represents
a struct, nor how to reconstruct the struct in its memory layout. To post the Swift struct, we first
call `JSONEncoder.encode(_:)` to serialize the struct into a JSON string. We then put this JSON
string in a `requestBody`. Once we have a serialized `requestBody`, we build the `Request` and
return the result.

With the request in hand, we post it to the harness using `postPrompt(_:)`. Again, put it **inside** your `Rein` structure, **outside** the other functions:
```swift
    private func postPrompt(_ request: URLRequest) async throws -> URLSession.AsyncBytes {
        let (bytes, response) = try await URLSession.shared.bytes(for: request)
        
        if let http = response as? HTTPURLResponse, http.statusCode != 200 {
            var msg = ""
            for try await line in bytes.lines {
                guard let data = line.data(using: .utf8) else {
                    continue
                }
                msg += String(data: data, encoding: .utf8) ?? ""
            }
            throw Exception(errorDescription: "\(http.statusCode): \(msg.isEmpty ? HTTPURLResponse.localizedString(forStatusCode: http.statusCode) : msg)")
        }
        
        return bytes
    }
```
We initiate a connection to our harness back end and post the request. If we fail to connect to our
back end or the harness returned any HTTP error, we report it to the user as a thrown
exception and end the session, otherwise we return the byte stream carried by the response.

The function `processSse(_:_:_:)` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. Put it **inside** your `Rein` structure, **outside** the other functions:
```swift
    private func processSse(_ bytes: URLSession.AsyncBytes, _ acc: inout SseAccumulator) async throws {
        var sseEvent = SseEvent.Message
        
        // AsyncSequence.lines skips empty lines,
        // must build lines from .characters instead:
        // https://developer.apple.com/forums/thread/725162
        var buffer = Data(capacity: 8192)
        for try await byte in bytes {
            if byte == UInt8(ascii: "\r") { continue } // ignore/skip `\r`
            if byte != UInt8(ascii: "\n") { buffer.append(byte); continue }
            
            let line = String(decoding: buffer, as: UTF8.self)
            buffer.removeAll(keepingCapacity: true)
            
            if line.isEmpty {
                // SSE events are delimited by "\n\n"
                
                if sseEvent == .Error {
                    // show error message in content bubble
                    acc.completion.content.append("\n\n**SSE Error Event**: \(acc.errMsg.wrappedValue)\n\n")
                }

                // new SSE event, default to Message
                sseEvent = .Message
                continue
            }
            
            // parse SSE line

        }
    }
    
```
The `URLSession.AsyncBytes` is a type of `AsyncSequence`. Unfortunately, when looping
through an `AsyncSequence` line by line, the Swift API automatically [skips empty
lines](https://developer.apple.com/forums/thread/725162), whereas the SSE specification uses an
empty line (two consecutive newlines `"\n\n"`) to indicate the end of an `event` block. We thus
re-construct lines from `bytes.characters` on our own.

In the SSE spec, an empty line signals transition to a new SSE event. If the next line starts with
the text `event`, we're starting a new named event block, otherwise, it's a `data` line, and we
handle (save) it depending on the event it's associated with. By the SSE spec, when unspecified,
`Message` is the default event name. When we detect an empty line, if we are in an `Error` event
block, we report the error on the conversation (in addition to popping up an alert dialog box in the
UI). Othewise we preemptively reset the event to the default `Message` event.

Each SSE line is a string; no quotation marks are used to further indicate that it is a string.
OpenAI's `/v1/chat/completions` API further requires that either `[DONE]` or a serialized JSON
object follows a `data:` tag. Replace the comment `// parse SSE line` above with:
```swift
            // parse SSE line
            guard let splitAt = line.firstIndex(of: ":") else { continue }

            // separate out `tag: tagline` from the SSE line
            let tag = line[..<splitAt]
            var tagline = line[line.index(after: splitAt)...]
            // drop the first leading space (per SSE spec)
            if tagline.first == " " { tagline = tagline.dropFirst() }

            // "tag" can only be "data" or "event"
            if tag == "data" {

                // handle data line
                
            } else if tag == "event" {
                sseEvent = switch tagline {
                    case "error",   "Error",   "ERROR"   : .Error
                    case "message", "Message", "MESSAGE" : .Message
                    default: .Unknown
                }
            }
     
```

If the `tag` says `data`, we process the data line using the following code. Replace `// handle data
line` comment with: 
```swift
                // OpenAI's `/v1/chat/completions` uses "data: [DONE]"
                // to indicate end of stream
                if tagline.isEmpty || tagline == "[DONE]" { continue }
                
                do {
                    switch sseEvent {
                        // multiple data lines can belong to the same event
                        case .Message:
                        
                            // handle Message (default) data line
                            
                        case .Error:
                            // Json.decode removes escape characters
                            if let errline = try? Json.decode(String.self, from: Data(tagline.utf8)) {
                                acc.errMsg.wrappedValue += errline
                            } else {
                                acc.errMsg.wrappedValue += String(tagline)
                            }
                        default:
                            acc.errMsg.wrappedValue += "\n\n**Unknown SSE event**: \(tagline)\n\n"
                    }
                } catch {
                    acc.errMsg.wrappedValue += "\n\n**SSE stream JSON decode**: \(error)\n\(tagline)\n"
                }

```

If the data line belongs to a `Message` (default) event, we accumulate its content into the `Chat`
completion content, whose changes are observed by SwiftUI. The new content will be immediately
displayed on the UI, giving the typewriter effect. If the stream ended prematurely, for example due
to rate limiting, we inform the user. Replace the comment, `//handle Message (default) data line`
with: 
```swift
                            // OpenAI's `/v1/chat/completions` API requires that
                            // a serialized JSON object follows a `data:` tag.
                            let openAIResponse = try Json.decode(OpenAIResponse.self, from: Data(tagline.utf8))
                            
                            // extract content from choices[0].delta.content.
                            // OpenAI defaults to generating only one completion
                            // choice when the 'n' parameter is not included in
                            // OpenAIRequest.
                            if let delta = openAIResponse.choices?.first?.delta {
                                let content = decoratedContent(from: delta)
                                if !content.isEmpty {
                                    acc.completion.content.append(content)
                                    if acc.completion.timestamp.isEmpty {
                                        if let model = openAIResponse.model { acc.completion.role = "assistant (\(model))" }
                                        let created = openAIResponse.created ?? Date().timeIntervalSince1970
                                        acc.completion.timestamp = Date(timeIntervalSince1970: created).ISO8601Format()
                                    }
                                }
                            }
                            if let finishReason = openAIResponse.choices?.first?.finish_reason,
                               finishReason == "length" || finishReason == "content_filter" {
                                acc.errMsg.wrappedValue += "LLM STREAM CUT OFF!"
                                sseEvent = .Error
                            }                           
                            
```

Finally, we add the helper function that `processSse(_:_:_:)` will use to handle the accumulation of completion
and "reasoning" tokens returned by the LLM. A number of LLMs, mainly DeepSeek and Qwen, return their
streams of "thought" prior to reaching a conclusion. As such, reasoning and completion tokens are not
sent in the same SSE line. The function `decoratedContent(from:)` prioritizes returning completion tokens.
If no completion tokens are present, it checks and returns any reasoning tokens present. Open-weight
model providers put these in the `reasoning_content` field, but open-source LLM runners (inference 
engines) are putting them in the `reasoning` field, current "standard." Since we're displaying reasoning
tokens in the same completion box as the final completion, we "decorate" the block of reasoning tokens
with `<think></think>` fence. Some LLMs may include this fence automatically anyway; in which case you
will see two pairs of them. Here's the `decoratedContent(from:)` function, put it **inside** the `Rein` 
struct, **outside** all other functions:
```swift
    private func decoratedContent(from delta: Delta) -> String {
        if let content = delta.content.nilIfEmpty {
            let result = Rein.isThinking ? "\n\u{3C}/think\u{3E}\n\n" + content : content
            Rein.isThinking = false
            return result
        }
        
        if showThinking {
            if let reason = (delta.reasoning_content.nilIfEmpty ?? delta.reasoning.nilIfEmpty) {
                let result = Rein.isThinking ? reason : "\u{3C}think\u{3E}\n" + reason
                Rein.isThinking = true
                return result
            }
        }
        
        return ""
    }
```

We are done with the `Rein` our agent uses to control and communicate with the harness and the LLM. We
now turn to the UI the user uses to interact with the agent.

## <tt>AgentApp.swift</tt>

Returning to `AgentApp.swift` file, in addition to user's input, `AppViewModel` also
holds variables accessed by multiple SwiftUI Views. Instead of passing these variables back and
forth between SwiftUI Views, we hoist `AppViewModel` onto the SwiftUI environment. A View that needs
access to these variables can easily reach for the view model in the environment. 

Replace your `AgentApp` structure definition with the following:
```swift
@main
struct AgentApp: App {
    let vm = AppViewModel()
    
    var body: some Scene {
        WindowGroup {
            NavigationStack {
                ContentView()
                    .environment(vm)
            }
        }
    }
}
```
We first instantiate the `AppViewModel`, then put it in the SwiftUI environment with
`.environment(vm)`. We wrap the call to `ContentView()` in a `NavigationStack()` to get a navigation
bar in our `ContentView`.

<details markdown="1">
<summary>Prop drilling vs. State hoisting</summary>

The app will have one instance of `AppViewModel` that almost every View would need to access. We
could pass `AppViewModel` to every View, their child-Views, and so on down the hierarchy of the
View tree. In React this is called &ldquo;prop drilling&rdquo; as the HTML `prop`erties needed to
render the UI are passed down and down to the bottom of the UI hierarchy, even if some intermediate
components do not need access to these properties.

Alternatively, we can &ldquo;hoist&rdquo; the needed state to the top of the UI sub-tree (which may
be the root of the tree in the limit) and have each UI component needing the state search up its UI
sub-tree until it finds the state. The state is said to be &ldquo;provided&rdquo; to the sub-tree.
The `Provider` usually maintains a look-up table of available states, identifiable by the *type* of
the state. When the same data type is provided at different levels of the UI-tree, the one lowest in
the hierarchy above the component searching for the state will match.

The states or values of environment objects are *scoped to the sub-tree where the data is provided*.
The advantage of using an environment object is that we don't have to pass/drill it down a sub-tree
yet Views in the sub-tree can subscribe and react to changes in the object.

In SwiftUI, data hoisted and made available to a View sub-tree is called an `environment` object.
Views within that sub-tree can subscribe to the `environment` object and be notified of changes.
</details>

## <tt>ConversationView</tt>

We want to display user exchanges with the LLM runner in a conversation view. First we define what
each row of the conversation contains. Go back to your `ChatView.swift` file and add the following
struct, **below** the `Chat` class:
```swift
struct ChatView: View {
    let chat: Chat
    let onTrailingEnd: Bool
    
    var body: some View {
        VStack(alignment: onTrailingEnd ? .trailing : .leading, spacing: 4) {
            // chat displayed here
        }
        .padding(.horizontal, 16)
    }
}

```
For each `chat`, we check whether we're displaying the user's message or a response from the LLM. In
the former case, we display the row flushed to the trailing/end edge of the screen, otherwise we
display it flushed to the other edge.

<div class="primer-spec-callout info" markdown="1">

If your locale has a language that reads left to right, `leading` is `left`; otherwise, `leading` is `right` (conversely, `trailing`).  Most of the time you would use `leading` and `trailing` to refer to the two ends of a UI element, reserving `left` and `right` for use with the physical world, e.g., when giving direction.
</div>

Below we check if the message is empty. If it's not empty, we first display the model used by the
"assistant" (LLM). Then we display the message in a &ldquo;message bubble,&rdquo; followed by the
timestamp on the message. We put these three elements inside a `VStack` which arranges its elements
in a vertical stack (a column). Add the following lines **inside** your `VStack{}` block, replacing
`// chat displayed here`: 
```swift
            let msg = chat.content
            if !msg.isEmpty {
                Text(onTrailingEnd ? "" : chat.role)
                    .font(.subheadline)
                    .foregroundColor(.purple)
                    .padding(.leading, 4)
                
                Text(msg)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .background(Color(onTrailingEnd ? .systemBlue : .systemBackground))
                    .foregroundColor(onTrailingEnd ? .white: .primary)
                    .cornerRadius(20)
                    .shadow(radius: 2)
                    .frame(maxWidth: 300, alignment: onTrailingEnd ? .trailing : .leading)
                
                Text(chat.timestamp)
                    .font(.caption2)
                    .foregroundColor(.gray)
                
                Spacer()
                    .frame(maxWidth: .infinity)
            }
          
```
A `Spacer()` in a `VStack` that spans the full width of the screen forces the `VStack` to use the
full width.

When a `struct` conforms to the `View` protocol, as `ChatView` does, it is required to have a
property called `body` of type `some View`. The property `body` is where you describe your `View`:
which UI elements are included, how they relate to each other positionally, e.g., one above the
other? or side by side? The keyword `some` here means that the actual type will be determined at
compile time, depending on actual usage, and it can be any type that conforms to `View`. (We'll say
more about them when discussing *opaque types*.)

<div class="primer-spec-callout info" markdown="1">
You can option-click (⌥-click) on a `View` (e.g., `VStack`, `Text`, or `NavigationStack`) to bring
up a menu of possible actions. The `Show SwiftUI Inspector` menu item allows you to visually set the
paddings, for example. The inspector is also accessible directly by ctl-option-click (⌃⌥-click),
bypassing the menu. 
</div>

<details markdown="1">
  <summary>DSL</summary>

Notice how type inference and the use of trailing closure make `HStack`, `VStack`,
`NavigationStack`, etc. look and act like keywords of a programming language, separate from Swift.
Thus SwiftUI is considered a &ldquo;domain-specific language (DSL),&rdquo; the &ldquo;domain&rdquo;
in this case being UI description. 
</details>

Now that we have a description of each row, we can put the rows in a list.  Put the
following View in your `ChatView.swift` file, **below** the `ChatView` struct:
```swift
struct ConversationView: View {
    @Environment(AppViewModel.self) private var vm

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack {
                    ForEach(vm.conversation) {
                        ChatView(chat: $0, onTrailingEnd: $0.role == "user")
                            .id($0.id)
                    }
                }
            }
            .defaultScrollAnchor(.bottom)
            .onChange(of: vm.conversation.count) {
                if let bottomID = vm.conversation.last?.id {
                    withAnimation {
                        proxy.scrollTo(bottomID, anchor: .bottom)
                    }
                }
            }
        }      
    }
}
```
`ForEach` element in the `conversation` array, `ChatView` constructs and returns a `View`, which
`LazyVStack` then displays. `LazyVStack` only loads array elements that are visible on screen.
Recall that we have previously tagged `AppViewModel` an `@Observable`. When a View accesses
`conversation`, SwiftUI automatically subscribes the View to the `conversation` property so that the
View can be automatically recomputed and re-rendered whenever `conversation` is modified.
`ConversationView` helps `ChatView` determine which edge of the screen to display a `chat` by
comparing the `role` property of `chat.message` against the string `"user"`. The modifier
`.defaultScrollAnchor(.bottom)` of `ScrollView` supposedly automatically scrolls the display to the
bottom of `ConversationView`, but it is buggy and, as of time of writing, we need to wrap it inside
a `ScrollViewReader` and programmatically scrolls the view to the last message. It's still not
perfect, so you may have to scroll up and down manually to follow the incoming completion.

## <tt>SubmitButton</tt>

`SubmitButton` sends each user's prompt to the back end and receives the LLM's completion. In your
`ContentView.swift` file, put the following code below `import SwiftUI`: 
```swift
struct SubmitButton: View {
    @Environment(AppViewModel.self) private var vm
    @State private var isSending = false

    var body: some View {
        Button {
            isSending = true

            let chat = Chat(content: vm.message)
            vm.conversation.append(chat)
            
            // pass chat to harness in an array of `messages`
            // but Swift encoder cannot serialize @Observable hidden 
            // variable correctly (_content in this case) so must 
            // manually convert the hidden Chat._content to Message.content
            let messages = [Message(role: chat.role, content: chat.content)]   
            
            // prepare completion placeholder
            let completion = Chat(role: "assistant",
                                content: "", timestamp: "") // placeholder for assistant's streaming completion
            vm.conversation.append(completion)
            
            Task (priority: .background){
                await vm.rein.llmPrompt(messages, completion: completion, errMsg: Bindable(vm).errMsg)                
                // continuation code
            }
        } label: {
            // icons
        }
        // modifiers
    }
}

```
`SubmitButton` first obtains `AppViewModel` from SwiftUI's environment. When the button is clicked,
we set `isSending` to `true` and add the user prompt to `conversation` array. We want each arriving
stream element to be displayed right away. To hold the response stream, we create a placeholder
`completion: Chat` and append it also to the `conversation` array. Then we call
`llmPrompt(_:completion:errMsg:)`, passing it the user prompt. SwiftUI will later reactively display the
updated `conversation` array. The function `llmPrompt(_:completion:errMsg:)` expects the user prompt to
be put in an array of `messages`. In calling `llmPrompt(_:completion:errMsg:)`, we also specify that the
asynchronous function can be run with a lower, `background` priority if there are other more urgent
task to be scheduled, such as user interaction.

Upon returning from `llmPrompt(_:completion:errMsg:)`, we reset `vm.message` and `isSending` and check
whether any error has been reported, and set `vm.showError` accordingly. Add the following code
**inside** the `Task {}` block, replacing the comment `// continuation code`: 
```swift
                // cleanup
                vm.message = ""
                isSending = false
                vm.showError = !vm.errMsg.isEmpty
              
```
For the button's `label`, we provide two icons: one to show a &ldquo;loading&rdquo; view if 
we're waiting for a response the LLM (`isSending` is `true`) and one to show 
a &ldquo;paperplane&rdquo; submit icon otherwise. Add the following code inside the 
`label:{}` block, replacing the comment `// icons`:
```swift            
            if isSending {
                ProgressView()
                    .progressViewStyle(CircularProgressViewStyle(tint: .secondary))
                    .padding(10)
            } else {
                Image(systemName: "paperplane.fill")
                    .foregroundColor(vm.message.isEmpty ? .gray : .yellow)
                    .padding(10)
            }

```
We also disable the button if `isSending` is `true` or if there's no message to send.
Add the following modifiers to `Button` by replacing the comment `// modifiers`: 
```swift
        .disabled(isSending || vm.message.isEmpty)
        .background(Color(isSending || vm.message.isEmpty ? .secondarySystemBackground : .systemBlue))
        .clipShape(Circle())
        .padding(.trailing)

```

## <tt>ContentView</tt>

We now have all the pieces we need to build our `ContentView`. Assuming you have commented out 
or deleted `#Preview` as described earlier, **replace** your `struct ContentView` definition with:
```swift
struct ContentView: View {
    @FocusState private var messageInFocus: Bool // tap background to dismiss kbd
    @Environment(AppViewModel.self) private var vm

    var body: some View {
        VStack {
            ConversationView()
            
            // prompt input and submit
        }
        // tap background to dismiss kbd
        .navigationTitle("Agent")
        .navigationBarTitleDisplayMode(.inline)
        // show error in an alert dialog

    }
}            
```
`ContentView` puts the `ConversationView` at the top of its column (`VStack`). We also give our
`ContentView` the title `llmPrompt` in the navigation bar at the top of the screen.

Below `ConversationView`, we now put a text box, where the user can enter their LLM prompt, and the
`SubmitButton`. We put this text box and button inside an `HStack` (horizontal stack or row).
Elements in an `HStack` are displayed side by side in a row. Replace `// prompt input and submit`
with: 
```swift 
            HStack (alignment: .bottom) {
                TextField(vm.instruction, text: Bindable(vm).message)
                    .focused($messageInFocus) // to dismiss keyboard
                    .textFieldStyle(.roundedBorder)
                    .cornerRadius(20)
                    .shadow(radius: 2)
                    .background(Color(.clear))
                    .border(Color(.clear))

                SubmitButton()
            }
            .padding(EdgeInsets(top: 0, leading: 20, bottom: 8, trailing: 0))
          
```
Similar to how we passed `vm.errMsg` to `collectCompletion(_:_:_:)` as a `Bindable`, now we pass
`vm.message` to `TextField` as a `Bindable` so that when user types into the `TextField`,
`TextField` can modify `vm.message` as if it were passed by reference. We also give `vm.instruction`
to `TextField()`, which will be shown as a &ldquo;background&rdquo; text that automatically goes
away when the user starts typing. 

When the user taps anywhere on the screen other than the `TextField`, we dismiss the soft keyboard.
Replace `// tap background to dismiss keyboard` near the bottom of the definition of `ContentView`
with: 
```swift
        .contentShape(.rect)
        .onTapGesture {
            messageInFocus.toggle()
        }
      
```

Before we leave `ContentView`, we check whether `vm.showError` is true. If so, we show an alert
dialog with the error message in `vm.errMsg`. Replace `// show error in an alert dialog` with:
```swift
            .alert("LLM Error", isPresented: Bindable(vm).showError) {
                Button("OK") {
                    vm.errMsg = ""
                }
            } message: {
                Text(vm.errMsg)
            }
```

# Run and test to verify and debug

You should now be able to run your front end against the provided back end on `mada.eecs.umich.edu`.

If you're not familiar with how to run and test your code, please review the
instructions in the [Getting Started with iOS Development](getting-started-ios#running-and-debugging).

Congratulations!  You're done with the front end! (Don't forget to [work on the back end!](#completing-the-back-end))

# Completing the back end

Once you're satisfied that your front end is working correctly, follow the back-end spec to build
your own back end:

- [llmprompt Back End](llmprompt-backend)

With your back end completed, return here to prepare your front end to connect to your back end via
HTTP/2 with HTTPS.

# Installing your self-signed certificate

Download a copy of your `harnessd.crt` to the `/YOUR:TUTORIALS/` folder on your laptop. Enter the following
commands: 
```console
laptop$ cd /YOUR:TUTORIALS/
laptop$ scp -i agentic.pem ubuntu@YOUR_SERVER_IP:agentic/harnessd.crt harnessd.crt
```

Install your `harnessd.crt` onto your iOS:

## On iOS simulator

Drag `harnessd.crt` on your laptop and drop it on the home screen of your simulator. That's it!

To test the installation, launch a web browser on the simulator and access your server
at `https://YOUR_SERVER_IP/` (you'd have to enable your `/` API to do this test).

## On iOS device

AirDrop `harnessd.crt` to your iPhone or email it to yourself.

Then **on your device**:

<div class="primer-spec-callout danger" markdown="1">

**WARNING: DO ALL 10 STEPS: IT IS A COMMON ERROR TO MISS THE LAST THREE STEPS!**
</div>

1. If you AirDrop your `harnessd.crt`, skip to next step. If you emailed the certificate to yourself, view your email and tap the attached `harnessd.crt`.
> If you don't using Apple's Mail app on your iPhone, you may have to &ldquo;share&rdquo; the cert and choose `Save to Files`, then launch the `Files` app on your phone and in the `Downloads` folder locate your `harnessd.crt` and tap it.
2. You should see a `Profile Downloaded` dialog box pops up.
3. Go to `Settings > General > VPN & Device Management` and tap on the profile with `YOUR_SERVER_IP`.
4. At the upper right corner of the screen, tap `Install`.
5. Enter your passcode.
6. Tap `Install` at the upper right corner of the screen **again**.
7. And tap the somewhat dimmed out `Install` button.
8. Tap `Done` on the upper right corner of screen.
9. :point_right:**Go back to `Settings > General`**
10. :point_right:**Go to `[Settings > General >] About > Certificate Trust Settings`**
11. :point_right:**Bravely slide the toggle button next to `YOUR_SERVER_IP` to enable full trust of your CA's certificate and click `Continue` on the dialog box that pops up**

To test the installation, launch a web browser on your device and access your server at
`https://YOUR_SERVER_IP/` (you'd have to enable your `/` API to do this test).

You can retrace your steps to remove the certificate when you don't need it anymore.

> If you run into problem using HTTPS on your device, the error code displayed by Xcode may help you
  debug.
> [This post](https://forums.developer.apple.com/thread/80638) has a list of them near the end of
  the thread.

Finally, change the `harness` property of your `Rein` instantiation in `AgentApp.swift` from
`https://mada.eecs.umich.edu` to `https://YOUR_SERVER_IP`. Build and run your app and you should now
be able to connect your mobile front end to your harness via HTTPS. Your front end must work with
**both** `mada.eecs.umich.edu` and your own harness. 

:point_right:**You will not get full credit if your submitted front end is not set up to work with your harness!**

# Front-end submission guidelines

We will only grade files committed to the `main` branch. If you've created multiple branches, please
merge them all to the main branch for submission.

Push your front-end code to the same GitHub repo you've submitted your back-end code:

- Open GitHub Desktop and click `Current Repository` on the top left of the interface
- Click on the GitHub repo you created at the start of this tutorial
- Add a Summary to your changes and click `Commit to main` at the bottom of the left pane
- Since you have pushed your back end code, you'll have to click `Pull Origin` to synch up the repo
  on your laptop
- Finally click `Push Origin` to push all changes to GitHub

:point_right: Go to the GitHub website to confirm that your front-end files have been uploaded to
your GitHub repo under the folder `agent`. Confirm that your repo has a folder structure **outline**
similar to the following. If your folder structure is not as outlined, our script will not pick up
your submission, you will get ZERO points, and you may have problems getting started on subsequent
tutorials. There could be other files or folders in your local folder not listed below, don't delete
them. As long as you have installed the course `.gitignore` as per the instructions in [Preparing
GitHub for Reactive Tutorials and
Projects](https://reactive.eecs.umich.edu/asns/getting-started-github), only files needed for
grading will be pushed to GitHub.

```console
YOUR:TUTORIALS
    |-- harnessd
    |-- harnessd.crt  
    |-- Agent
        |-- Agent
        |-- Agent.xcodeproj
```

<div class="primer-spec-callout danger exclamation" markdown="1">

Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and
build and run your submission to make sure that it works. You will get ZERO points if your tutorial
doesn't open, build, or run. Confirm also that your `AGENTS.md` or `CLAUDE.md` has been submitted if
you've used an AI coding agent in completing the tutorial. Don't forget to add the [Honor Code Pledge](llmprompt#academic-integrity-citation) to your `README.md` file.

**IMPORTANT:** If you work in a team, put the names and uniqnames of all members in your repo's
`README.md` so that we'd know (click the pencil icon at the upper right corner of the `README.md`
box on your git repo to edit). Otherwise, we could mistakenly think that you were cheating and
accidentally report you to the Honor Council, which would be a hassle to undo.

Invite `eecsreactive@umich.edu` to your GitHub repo. Enter your uniqname (and that of your team
mate's) and the link to your GitHub repo on the [Tutorial and Project Links
sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing).
The request for teaming information is redundant by design. 
</div>

# References

## General iOS and Swift
- [Swift guide](https://developer.apple.com/library/content/documentation/Swift/Conceptual/Swift_Programming_Language/index.html#//apple_ref/doc/uid/TP40014097-CH3-ID0)
  - [the underscore '_'](https://stackoverflow.com/a/39627305)
  - [the underscore in func param](https://stackoverflow.com/a/30876436)
  - [guard & defer](https://nshipster.com/guard-and-defer/)

## Getting Started with SwiftUI
- [Quick guide on SwiftUI essentials](https://tanaschita.com/20201017-quick-guide-on-swiftui-essentials)
- [A guide to the SwiftUI layout system - Part 1](https://www.swiftbysundell.com/articles/swiftui-layout-system-guide-part-1/)
- [How to effectively leverage the power of new #Preview feature in SwiftUI](https://medium.com/@developer.sreejithnp/start-right-with-preview-in-swiftui-303e3d76a914)

## SwiftUI at WWDC
- [Introducing SwiftUI: Building Your First App](https://developer.apple.com/videos/play/wwdc2019/204/)
- [Introduction to SwiftUI](https://developer.apple.com/videos/play/wwdc2020/10119/)
- [WWDC20: Advancements in SwiftUI](https://medium.com/captech-corner/wwdc20-advancements-in-swiftui-989db05c997d)
- [SwiftUI Essentials](https://developer.apple.com/videos/play/wwdc2019/216/)
- [App Essentials in SwiftUI](https://developer.apple.com/videos/play/wwdc2020/10037/)
- [Data Flow Through SwiftUI](https://developer.apple.com/videos/play/wwdc2019/226/)
- [Data Essentials in SwiftUI](https://developer.apple.com/videos/play/wwdc2020/10040)
- [Stacks, Grids, and Outlines in SwiftUI](https://developer.apple.com/videos/play/wwdc2020/10031/)
- [Integrating SwiftUI](https://developer.apple.com/videos/play/wwdc2019/231/)

## SwiftUI Programming
- [The New Navigation System in SwiftUI](https://fatbobman.medium.com/the-new-navigation-system-in-swiftui-4-0-13f39dbef102)
- [Custom navigation bar title view in SwiftUI](https://sarunw.com/posts/custom-navigation-bar-title-view-in-swiftui/)
- [How to add button to navigation bar in SwiftUI](https://www.simpleswiftguide.com/how-to-add-button-to-navigation-bar-in-swiftui/)
- [The future of SwiftUI navigation (?)](https://www.fivestars.blog/articles/programmatic-navigation/)
- [How to create views in a loop using ForEach](https://www.hackingwithswift.com/quick-start/swiftui/how-to-create-views-in-a-loop-using-foreach)
- [How to convert `UIColor` to SwiftUI's `Color`](https://stackoverflow.com/a/58605680/)

## State Management
- [Singleton](https://developer.apple.com/documentation/swift/cocoa_design_patterns/managing_a_shared_resource_using_a_singleton)
- [State and Data Flow](https://developer.apple.com/documentation/swiftui/state-and-data-flow)
    - [Managing Model Data in Your App](https://developer.apple.com/documentation/swiftui/managing-model-data-in-your-app)
    - [Managing User Interface State](https://developer.apple.com/documentation/swiftui/managing-user-interface-state)
- [The @State Property Wrapper in SwiftUI Explained](https://learnappmaking.com/state-swiftui-how-to/)
- [Discover Observation in SwiftUI](https://developer.apple.com/videos/play/wwdc2023/10149/)
- [A Deep Dive into Observation](https://betterprogramming.pub/a-deep-dive-into-observation-a-new-way-to-boost-swiftui-performance-f299831c664)
- [Working with @Binding in SwiftUI](https://learnappmaking.com/binding-swiftui-how-to/)
- [Stanger things around SwiftUI's state](https://nalexn.github.io/stranger-things-swiftui-state/)
- [The Inner Workings of State Properties in SwiftUI](https://betterprogramming.pub/the-inner-workings-of-state-properties-in-swiftui-8409ef39a7bd)
- [Observer vs Pub-Sub pattern](https://hackernoon.com/observer-vs-pub-sub-pattern-50d3b27f838c)
- [Observation](https://developer.apple.com/documentation/observation)
- [ObservationIgnored](https://developer.apple.com/documentation/observation/observationignored)
- [EnvironmentValues](https://developer.apple.com/documentation/swiftui/environmentvalues)
- [View.environment(_:_:)](https://developer.apple.com/documentation/swiftui/view/environment(_:_:)/)
- [SwiftUI View Lifecycle](https://www.vadimbulavin.com/swiftui-view-lifecycle/)
- [View modifiers](https://developer.apple.com/documentation/swiftui/list-view-modifiers)
- [Great SwiftUI](https://in.swiftui.wtf/great) see the section &ldquo;Prefer No Effect Modifiers over Conditional Views&rdquo;

## Toolbar and keyboard
- [How to create a toolbar and add buttons to it](https://www.hackingwithswift.com/quick-start/swiftui/how-to-create-a-toolbar-and-add-buttons-to-it)
- [How to dismiss the keyboard for a TextField](https://www.hackingwithswift.com/quick-start/swiftui/how-to-dismiss-the-keyboard-for-a-textfield)
- [How to control the tappable area of a view using contentShape()](https://www.hackingwithswift.com/quick-start/swiftui/how-to-control-the-tappable-area-of-a-view-using-contentshape)
    - [Disabling user interactivity with allowsHitTesting()](https://www.hackingwithswift.com/books/ios-swiftui/disabling-user-interactivity-with-allowshittesting) discusses `contentShape()` near the end of article.
- [SwiftUI Alert: Best Practices and Examples](https://softwareanders.com/swiftui-alert/)

## Async/await
- [Getting Started with async/await in SwiftUI](https://peterfriese.dev/swiftui-concurrency-essentials-part1/)

## Networking
- [URLSession](https://developer.apple.com/documentation/foundation/urlsession)
- [URLSessionTask](https://developer.apple.com/documentation/foundation/urlsessiontask/)

### Working with JSON
- [Swift Tip: String to Data and Back](https://www.objc.io/blog/2018/02/13/string-to-data-and-back/)
- [Convert array to JSON in swift](https://stackoverflow.com/q/28325268/)
- [How can I define Content-type in Swift using NSURLSession](https://stackoverflow.com/a/27042176)
- [How to parse JSON using Coding Keys in iOS](https://swiftpublished.com/article/parse-json-codingkeys)

### SSE
- [Using server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html)

<hr>
Prepared by Ollie Elmgren, Tiberiu Vilcu, Nowrin Mohamed, Xin Jie 'Joyce' Liu, Chenglin Li, and Sugih Jamin | Last updated: Septmeber 28th, 2026
