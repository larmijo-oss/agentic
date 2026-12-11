---
layout: spec
---
# Tutorial: llmTools SwiftUI

### [Cover Page](llmtools)

This tutorial can be completed on the iOS simulator.

We assume that you're building off your `llmChat` tutorial, front- and back-ends. If you haven't
done that tutorial, you should complete it first. To access your back end, you will need your
[self-signed certificate](llmprompt-swiftUI#installing-your-self-signed-certificate) installed on
your front-end.

The front-end work involves mostly:
- preparing the toolbox and tool invocation infrastructure,
- loading tool schema file,
- adding a *Location Manager* and calling it from the `get_location` tool,
- adding `llmTools(_:completion:errMsg:)` to `Rein` to process tool 
  calls in the SSE stream:
  - adding tool management to the LLM message handling,
  - handling `tool_calls` SSE event,
  - calling the tool(s) if available and returning the results to the LLM; or report an error to LLM
    if the tool called is not available.

# Preparing your GitHub repo

Since you have set up the repo for this tutorial while working on the back end, follow the
[Track 1: Part 2](getting-started-github-branching#part-2-complete-on-the-macoswsl-laptop-frontend) instructions 
to set up the repo for the front end.

We added the `tools` folder in the cover [Tool definition JSON](llmtools#tool-definition-json) section earlier.
If you haven't, go ahead and add it now. You will need this folder to complete the front end.

## The Toolbox

Let us start by creating a toolbox to hold our tools. Create a new Empty file and name 
it `Toolbox.swift`. Add `import Foundation` to the top of the file.

The contents of this file can be categorized into four: 
1. the *tool schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object
respresenting a tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays.
Add the full definitions of OpenAI's tool schema to your file: 
```swift
struct OpenAIToolSchema: Codable {
    let type: String = "function"
    let function: OpenAISchemaFunction
    
    enum CodingKeys: String, CodingKey {
        case type = "type"
        case function = "function"
    }
}

struct OpenAISchemaFunction: Codable {
    let name: String
    let description: String
    let parameters: OpenAIFunctionParams?
}

struct OpenAIFunctionParams: Codable {
    let type: String
    let properties: [String:OpenAIParamProp]?
    let required: [String]?
}

struct OpenAIParamProp: Codable {
    let type: String
    let description: String
    let enum_: [String]?
}

```

**Location tool schema**: in this tutorial, we have only one tool on device, `get_location`.
Nevertheless, instead of manually instantiating an `OpenAIToolSchema` to hold the schema of each
tool, we use Swift's `Codable` package to create one for us from a JSON schema file. First we must
add the file to Xcode's `Copy Bundle Resources`. So as not to have to add and remove files manually,
we make this process "reactive," by having Xcode watch a `tools` folder for file addition/deletion:
1. From the **Finder**, find and drag the `tools` folder you [created
   earlier](llmtools#tool-definition-json) to your project (**first** item in the Project
   Navigator, the left sidebar) in **Xcode**
2. In the dialog box that pops up select in the first two drop-down menus (if you don't see the following choices, it could mean you dropped off the folder in the second item in the Project Navigator instead of the first item.  Click `Cancel` and try the first step again):
   - `Action`: "Reference files in place"
   - `Groups`: "Create folders"
   - `Targets`: should have your app name already **checked**; if not, check it.
3. Click `Finish`
4. Confirm that on your Project Navigator pane, the folder shows up in **blue**, not yellow, along with an "alias" arrow on its bottom left.

To further verify that you've successfully added `get_location.json` schema file to your `Copy Bundle Resources`:
1. Click your project (top item on the Project Navigator)
2. Under `TARGETS` in pane next to the Project Navigator, your app should already be selected.  If not, select it.
3. Click on the `Build Phases` tab along the top of the pane next to `TARGETS`
4. Expand the `Copy Bundle Resources` item (usually the last one)
5. Confirm that `get_location.json` is listed.

Next we define `jsonToSchema(_:)` function to load a schema file from Xcode's `Bundle` and decode the
schema into an instance of `OpenAIToolSchema`. You can put this function definition at the top-level of your
`Toolbox.swift` file: 
```swift
private let Json = JSONDecoder()
fileprivate func jsonToSchema(_ tool: String) -> OpenAIToolSchema {
    guard let url = Bundle.main.url(forResource: tool, withExtension: "json"),
            let data = try? Data(contentsOf: url) else {
        fatalError("Failed to find \(tool).json in bundle")
    }
    do {
        return try Json.decode(OpenAIToolSchema.self, from: data)
    } catch {
        fatalError("Failed to decode \(tool).json: \(error)")
    }
}

```

### Tool/function definition

**Location tool function**: we implement the `get_location` tool as a `getLocation(_:)` function
that reads the device's latitude and longitude data off the *Location Manager* we will create later.
Here's the definition of the `getLocation(_:)` function. Put it at the top-level of your
`Toolbox.swift` file: 
```swift
func getLocation(_ argv: [String]) async -> String {
    "latitude: \(LocManagerViewModel.shared.location.lat), longitude: \(LocManagerViewModel.shared.location.lon)"
}

```

### The toolbox

Even though we have only one on-device tool in this tutorial, we want a generalized architecture
that can hold multiple tools and invoke the right tool dynamically. To that end, we'll use a *switch
table* (or *jump table* or, more fancily, *service locator registry*) as the data structure for our
tool box. We implement the switch table as a dictionary. The "keys" in the dictionary are the names
of the tools/functions. Each "value" is an object containing the tool's definition/schema and the function
implementing the tool. To advertise a tool to an LLM, we look up its schema in the switch table and
copy it to the request. To invoke a tool called by the LLM in its response, we look up the tool's
function in the switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool`
object, comprising the tool's schema and function: 
```swift
typealias ToolFunction = ([String]) async -> String

struct Tool {
    let schema: OpenAIToolSchema
    let function: ToolFunction
}

```

Now create a switch-table toolbox and populate it with the location tool. We use the
`jsonToSchema()` function ceated earlier to ingest and convert the tool resource into
`OpenAIToolSchema`. The method `schemas()` returns the schemas of all the tools in the `Toolbox`.
```swift
struct Toolbox {
    let tools: [String: Tool]

    init() {
        self.tools = [
            "get_location": Tool(schema: jsonToSchema("get_location"), function: getLocation),
        ]
    }

    func schemas() -> [OpenAIToolSchema] {
        return tools.values.map { $0.schema }
    }

    // to invoke the tool

}

```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation function. We call this function to execute
any tool call we receive from the LLM. It looks up the toolbox for the tool name. If the
tool is resident, it runs it and returns the result, otherwise it returns a `nil`. Put the code
**inside** your `Toolbox` struct, replacing the comment, `// to invoke the tool`: 
```swift
    func invoke(function: OpenAIFunction) async -> String? {
        guard let name = function.name, let tool = tools[name] else { return nil }
        guard let argsJson = function.arguments,
            let argsData = argsJson.data(using: .utf8),
            let args = try? JSONSerialization.jsonObject(with: argsData) as? [String: Any] else {
            return "bad tool arguments JSON"
        }

        // get args in parameters.required order, they may arrive out of order from the back end
        let argv: [String] = (tool.schema.function.parameters?.required ?? []).map { label in
            switch args[label] {
            case let value as String:   return value
            case let value?:            return String(describing: value)
            default:                    return ""
            }
        }
        return await tool.function(argv)
    }
```

That concludes our toolbox definition.

## Accesssing Device Location

### Requesting Permission

To get device's location, we must first request user's permission and explain why we need the location data. 
To provide *justification for access* to the `Info` list, click on your project name (first item in your left/navigator pane), then click on the project in the `TARGETS` section, and then the `Info` tab. 

In the `Custom iOS Target Properties` section, right click (or ctl-click) on any row in the table and choose `Add Row` ([screenshot](https://reactive.eecs.umich.edu/img/Audio/iOS/Info.png)). Select `Privacy - Location When In Use Usage Description` (you can search by type-to-match) and in the `Value` field to the right enter the reason you want to access location, for example, "To lookup weather at location". What you enter into the value field will be displayed to the user when seeking their permission.

> If your app was created using the CLI Swift Package Manager and you don't see an `Info` tab, you can click `Build Settings`, search for `Location When In Use` (under `Info.plist Values`) and set it accordingly. Or you can re-enable the `Info` tab by setting `Build Settings > Packaging > Generate Info.plist File` to `Yes` and rebuild.

On app's launch, we will prompt the user for permission to access the device's location.
> If you accidentally choose "Allow Once" or "Don't Allow" when your app requests permission, go to `Settings > Privacy > Location Services`, select your app and tap "Ask Next Time" to reset it.

### Location Manager

Create a new empty file and name it `LocManager.swift`. At the top of the file, import `MapKit` and `Observation`
and create the following `Location` struct:
```swift
import MapKit
import Observation

struct Location: Decodable {
    var lat: CLLocationDegrees
    var lon: CLLocationDegrees
}

```
> We store information from `MapKit`'s legacy `CLHeading` class in this `struct` so that we can
pass it between tasks without the compiler complaining that `CLHeading` is not `Sendable`.

We now create an observable `LocManagerViewModel` singleton that SwiftUI can observe and react to,
with the latest location reported by the device stored in the `location` property:
```swift
@Observable
final class LocManagerViewModel {
    static let shared = LocManagerViewModel()
    private init() {}
    
    private(set) var location = Location(lat: 0.0, lon: 0.0)

    func setLocation(lat: CLLocationDegrees, lon: CLLocationDegrees) {
        location.lat = lat
        location.lon = lon
    }
}
```

For thread safety, we would ideally create an `actor` to host the location and heading states. But the
`CLLocationManagerDelegate` protocol and `CLLocationManager` class being legacy API make it simpler to 
host them in a `class` instead:
```swift
final class LocManager: NSObject, CLLocationManagerDelegate {
    static let shared = LocManager()
    private let locManager = CLLocationManager()
    
    override private init() {
        super.init()

        // configure the location manager
        locManager.desiredAccuracy = kCLLocationAccuracyBest
        locManager.delegate = self
    }

    // start updates
}
```
Inside the class we create an instance of `CLLocationManager`, specify our desired location accuracy, and assign `self` as the delegate to handle `CLLocationManagerDelegate` callbacks. To be the delegate, the class must adopt `CLLocationManagerDelegate`, which requires that the class must be a subtype of `NSObject`, which means its designated initializer must `override` that of `NSObject` and it must call `super.init()` to initialize `NSObject`.

To retrieve the location updates provided by `MapKit`, add the following code to your `LocManager` class, replacing
the comment `// start updates` above:
```swift
    func startUpdates() {
        if locManager.authorizationStatus == .notDetermined {
            // ask for user permission if undetermined
            // Be sure to add 'Privacy - Location When In Use Usage Description' to
            // Info.plist, otherwise location read will fail silently, with (lat/lon = 0)
            locManager.requestWhenInUseAuthorization()
        }
    
        Task {
            do {
                for try await update in CLLocationUpdate.liveUpdates() {
                    if let loc = update.location {
                        LocManagerViewModel.shared.setLocation(
                            lat: loc.coordinate.latitude,
                            lon: loc.coordinate.longitude)
                    }
                }
            } catch {
                print(error.localizedDescription)
            }
        }
    }
    
```
To prompt the user for location permission, we first 
call `CLLocationManager.requestWhenInUseAuthorization()` to present the prompt. You can use either `requestWhenInUseAuthorization()` or `requestAlwaysAuthorization()`, corresponding to the permission key-value pair you listed in `Info` earlier.

After obtaining user's permission, we use `for try await` to collect `update`s from the `AsyncSequence` returned by `CloLocationUpdate.liveUpdates()`. With each `update`, we call `setLocation` in `LocManagerViewModel` to update its observable `location` with the lat/lon and speed information in the latest `update`.

#### Start location collection

To start collecting location updates upon app launch, add the following code to your `AgentApp`, **inside**
the struct, before the `body` property:
```swift
    init() {
        LocManager.shared.startUpdates()
    }
```

## The Rein

In your `Rein.swift`, change your `api` endpoint to `/llmtools` and your `model` to `qwen3.5:9b`.
The `qwen3.5:9b` can reason about and perform chained tool call: call `get_location` to get the
lat/lon, then call `get_weather` to get the weather at the obtained lat/lon. Model `gemma4:e4b` is
not able to do this.

Now add the following structs for carrying OpenAI tool call messages:
```swift
struct OpenAIFunction: Codable {
    let name: String?
    let arguments: String?
}

struct OpenAIToolCall: Codable {
    let id: String
    let type: String = "function"
    let function: OpenAIFunction

    // CodingKeys required "type" being immutable with default value
    enum CodingKeys: String, CodingKey {
        case id = "id"
        case type = "type"
        case function = "function"
    }
}
```
then add their use to your `Message` struct. Replace your existing one with:
```swift
struct Message: Encodable {
    let role: String
    let content: String?
    var tool_calls: [OpenAIToolCall]?
    var tool_call_id: String?
    
    init(role: String = "user", content: String = "",
         tool_calls: [OpenAIToolCall]? = nil,
         tool_call_id: String? = nil) {
        self.role = role
        self.content = content
        self.tool_calls = tool_calls
        self.tool_call_id = tool_call_id
    }
}
```

And update the `OpenAIRequest` struct with these additional fields, including making the `messages` field mutable:
```swift
    var turnID: Int64?
    var tools: [OpenAIToolSchema]?
```

Add the `ToolCallDelta` struct to carry tool argument tokens:
```swift
struct ToolCallDelta: Decodable {
    let index: Int
    let id: String?
    let function: OpenAIFunction?
}
```
and update `Delta` struct to use it:
```swift
    let tool_calls: [ToolCallDelta]?
```

Add a `ToolCalls` case arm to your `SseEvent`, to receive tool call forwarding from the harness.
Replace existing `enum SseEvent` with:
```swift
enum SseEvent { case Error, Message, ToolCalls, Unknown }
```
and add a `ToolCallsData` struct to hold the parsed data associated with the `ToolCalls` event:
```swift
struct ToolCallsData: Decodable {
    let turnID: Int64
    let calls: [OpenAIToolCall]
}

```

To make the `Toolbox` available to `Rein`, add the following line to the top-level of your `Rein.swift`,
right after `private let appID` line:
```swift
private let toolbox = Toolbox()
```

### <tt>llmTools(appID:chatt:errMsg:)<tt>

First add the following two properties, with default values, to the helper struct `SseAccumulator` to handle tool call:
```swift
    var turnID: Int64? = nil
    var parallelCalls = [OpenAIToolCall]()
```

The underlying request/response handling of `llmTools(_:completion:errMsg:)` extends that of `llmPrompt(_:completion:errMsg:)` to support tool calling. Here's `llmTools(_:completion:errMsg:)`. Add it as a method of your `Rein` struct:
```swift
    func llmTools(_ messages: [Message], completion: Chat, errMsg: Binding<String>) async {
        guard let harnessApi = URL(string: "\(harness)\(api)") else {
            errMsg.wrappedValue = "Bad harness URL \(harness)\(api)"
            return
        }
        
        // prepare LLM request
        var openAIRequest = OpenAIRequest(
            appID: appID,
            model: model,
            messages: messages,
            tools: toolbox.schemas(),
        )
        
        var request: Result<URLRequest, any Error>
        var sendNewPrompt = true

        while sendNewPrompt {
            sendNewPrompt = false
            
            // prepare HTTP request
            request = Result { try prepareRequest(harnessApi, openAIRequest) }
            guard case .success(let request) = request else {
                if case .failure(let error) = request {
                    errMsg.wrappedValue = "Prepare request failed \(error)"
                }
                return
            }    

            // post request
            /* Xcode 27
            bytes = await Result { try await postPrompt(request) }
            guard case .success(let bytes) = bytes else {
                if case .failure(let error) = bytes {
                    errMsg.wrappedValue = "Connect to harness failed \(error)"
                }
                return
            }*/
            // Xcode 26
            var bytes: URLSession.AsyncBytes
            do {
                bytes = try await postPrompt(request)
            } catch {
                errMsg.wrappedValue = "Connect to harness failed \(error)"
                return
            }
            
            // process response
            var acc = SseAccumulator(completion: completion, errMsg: errMsg)
            do {
                try await processSse(bytes, &acc)
            } catch {
                errMsg.wrappedValue = "SSE parsing failed \(error)"
                completion.content.append("\n\n**\(errMsg.wrappedValue)**\n\n")
                return
            }
            
            if !acc.parallelCalls.isEmpty {

                // handle tool call

            }
        }
    }
```    
To accommodate on-device tool call, we use a flag, `sendNewPrompt`, to indicate whether we have any
prompt to send to the LLM. Initially, `sendNewPrompt` is set to `true`, to always send user's initial
prompt to the LLM. Subsequently, `sendNewPrompt` is set to `true` only if the LLM has made a call for 
an on-device tool, which will cause the result(s) of the tool call(s) to be sent back to the LLM as
as a new prompt.

Whether the LLM has made a tool call is detected in an updated `processSse(_:_:)`. Add the following case 
arm to detect and transition the `sseEvent` to the `ToolCalls`. Add this line, before the `default` arm, 
when switching on the `tagline` when `tag == "event"`:
```swift
                    case "tool_calls", "Tool_calls", "TOOL_CALLS" : .ToolCalls
```
Then when switching on `sseEvent` when `tag == data`, add the following
case arm before the `default` arm to process `ToolCalls` event's data line:
```swift
                        case .ToolCalls:
                            let event = try Json.decode(ToolCallsData.self, from: Data(tagline.utf8))
                            acc.turnID = event.turnID
                            acc.parallelCalls.append(contentsOf: event.calls)
```

Back in `llmTools(_:completion:errMsg:)`, replace the `// handle tool call` comment with the following lines:
```swift
                    guard let turnID = acc.turnID else {
                        errMsg.wrappedValue = "Tool call event missing turnID"
                        completion.content.append("\n\n**\(errMsg.wrappedValue)**\n\n")
                        return // LLM will be expecting the result if continue
                    }
                    
                    // resolve each on-device tool call
                    var toolResults = [Message]()
                    for call in acc.parallelCalls {
                        let result = await toolbox.invoke(function: call.function) ?? 
                        "Tool '\(call.function.name ?? "unknown")' does not exist. Complete the prompt without the tool."
                        
                        toolResults.append(Message(
                            role: "tool",
                            content: result,
                            tool_call_id: call.id,
                        ))
                    }
                    
                    // POST ONLY the tool results, with turnID echoed, not the tools themselves
                    // (backend will retrieve the full history and tools from DB — sending the
                    // tools again here will create duplicates, confusing the LLM).
                    openAIRequest.messages = toolResults
                    openAIRequest.turnID = turnID
                    openAIRequest.tools = nil

                    sendNewPrompt = true
```

And we're done with `Rein`!

### <tt>SubmitButton</tt>

Finally, in `SubmitButton()` in `ContentView.swift`, replace the call to
`llmPrompt(_:completion:errMsg:)` with a call to `llmTools(_:completion:errMsg:)`.

And search for and change `.navigationTitle()` to `"llmTools"` also.

That should do it for the front end!

# Run and test to verify and debug

Please see the [End-to-end testing](llmtools#end-to-end-testing) section of the spec
to test your front-end implementation.

Once you finished testing, change your `harness` back to `YOUR_SERVER_IP` so that
we know what your server IP is. **You will not get full credit if your front end is 
not set up to work with your back end!**

# Front-end submission guidelines

Follow Steps 4 and 5 of [Track 1: Part 2](https://reactive.eecs.umich.edu/asns/getting-started-github-branching#part-2-complete-on-the-macoswsl-laptop-frontend) instructions to submit your front-end code.

<div class="primer-spec-callout danger exclamation" markdown="1">

Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and build and run your submission to make sure that it works. You will get ZERO point if your tutorial doesn't build, run, or open.

**IMPORTANT:** If you work in a team, put your team mate's name and uniqname in your repo's `README.md` (click the pencil icon at the upper right corner of the `README.md` box on your git repo) so that we'd know. Otherwise, we could mistakenly think that you were cheating and accidentally report you to the Honor Council, which would be a hassle to undo. You don't need a `README.md` if you work by yourself.

Review your information on the [Tutorial and Project Links sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing). If you've changed your teaming arrangement from previous tutorial's, please update your entry. If you're using a different GitHub repo from previous tutorial's, invite `eecsreactive@umich.edu` to your new GitHub repo and update your entry.
</div>

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated September 29th, 2026
