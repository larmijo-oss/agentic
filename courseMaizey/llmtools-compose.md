---
layout: spec
---
# Tutorial: llmTools Compose

### [Cover Page](llmtools)

We assume that you're building off your `llmChat` tutorial, front- and back-ends. If you haven't
done that tutorial, you should complete it first. To access your back end, you will need your
[self-signed certificate](llmprompt-swiftUI#installing-your-self-signed-certificate) installed on
your front-end.

The front-end work involves mostly:
- preparing the toolbox and tool invocation infrastructure,
- loading of tool schema file,
- adding a *Location Manager* and calling it from the `get_location` tool,
- adding `llmTools()` to `Rein` to process tool 
  calls in the SSE stream:
  - adding tool management to the LLM message handling,
  - handling `tool_calls` SSE event,
  - calling the tool(s) if available and returning the results to the LLM; or report an error to LLM
    if the tool called is not available.

# Preparing your GitHub repo

Since you have set up the repo for this tutorial while working on the back end, follow the
[Track 1: Part 2](https://reactive.eecs.umich.edu/asns/getting-started-github-branching#part-2-complete-on-the-macoswsl-laptop-frontend) instructions 
to set up the repo for the front end.

We added the `tools` folder in the cover [Tool definition JSON](llmtools#tool-definition-json) section earlier.
If you haven't, go ahead and add it now. You will need this folder to complete the front end.

# Dependencies

We will be loading JSON schema files providing tool definitions to Android's `AssetManager`. So as
not to have to add and remove files manually, we make this process "reactive," by having Android
Studio watch a `tools` folder for file addition/deletion and update the `AssetManager` accordingly.
Add the following line to the `android {}` block in your `build:gradle (Module:)`: 
```kotlin
android {
    // . . .
    sourceSets {
        getByName("main") {
            assets.directories += project.rootDir.parentFile.resolve("tools").absolutePath
        }
    }    
}
```
The path `project.rootDir.parentFile` should automatically be pointing to `/YOUR:TUTORIALS/` folder,
where we've put the `tools` folder containing the `get_location.json` schema file.

To read device location, add the following line to the `dependencies {}` block 
near the bottom of the file:
```toml
dependencies {
    // . . .
    implementation("com.google.android.gms:play-services-location:21.4.0")
}
```

Tap on `Sync Now` on the Gradle menu strip that shows up at the top of the editor screen. After
Gradle sync finishes, confirm that there's now an `assets` folder above your `res` folder on your
Project View (left-most pane) with your `get_location.json` in it.

Once you've build your project, you can further verify that you've successfully added `get_location.json`
schema file to your `AssetManager`:
1. Select from Android Studio's top menu `Build > Analyze APK...`
    2. Select your generated APK (eitehr simply `app-debug.apk` or some form of `app-*-debug.apk`, e.g., `app-arm64-v8a-debug.apk` on macOS)
3. In the APK Analyzer pane, look for and expand the `assets` folder
4. Confirm that `get_location.json` is listed.

## The Toolbox

Let us start by creating a toolbox to hold our tools. Create a new `Kotlin Class/File > File`
in your package folder and name it `Toolbox.kt`.

The contents of this file can be categorized into four: 
1. the *tool schema*, 
2. the *tool/function definition*, 
2. the toolbox itself,
3. *tool use* (or *function calling*).

### Tool schema

**OpenAI tool schema**: at the top level of OpenAI's JSON tool definition is a JSON Object
respresenting a tool schema. The tool schema is defined using nested JSON Objects and JSON Arrays.
Add the full nested definitions of OpenAI's tool schema to your file: 
```kotlin
@Serializable
data class OpenAIToolSchema(
    val type: String,
    val function: OpenAISchemaFunction
)

@Serializable
data class OpenAISchemaFunction(
    val name: String,
    val description: String,
    val parameters: OpenAIFunctionParams? = null
)

@Serializable
data class OpenAIFunctionParams(
    val type: String,
    val properties: LinkedHashMap<String, OpenAIParamProp>? = null,
    val required: List<String>? = null
)

@Serializable
data class OpenAIParamProp(
    val type: String,
    val description: String,
    @SerialName("enum") // Required because enum is a keyword
    val enum_: List<String>? = null
)

```

### Tool/function definition

**Location tool function**: we implement the `get_location` tool as a `getLocation()` function that
reads the device's latitude and longitude data off the *Location Manager* we will create later.
Here's the definition of the `getLocation()` function. Put it at the top-level of your
`Toolbox.kt` file: 
```kotlin
suspend fun getLocation(argv: List<String>): String = 
    "latitude: ${LocManager.location.value.latitude}, longitude: ${LocManager.location.value.longitude}"
```

### The toolbox

Even though we have only one resident tool in this tutorial, we build a generalized architecture
that can hold multiple tools and invoke the right tool dynamically. To that end, we'll use a *switch
table* (or *jump table* or, more fancily, *service locator registry*) as the data structure for our
tool box. We implement the switch table as a map. The "keys" in the map are the names
of the tools/functions. Each "value" is an object containing the tool's definition/schema and the function
implementing the tool. To advertise a tool to an LLM, we look up its schema in the switch table and
copy it to the request. To invoke a tool called by the LLM in its response, we look up the tool's
function in the switch table and invoke the function.

Add the following `ToolFunction` type for a generic tool function and the definition of a `Tool`
object, comprising the tool's schema and function: 
```kotlin
typealias ToolFunction = suspend (List<String>) -> String

data class Tool(
    val schema: OpenAIToolSchema,
    val function: ToolFunction
)

```

Now create a switch-table toolbox and populate it with the location tool. In this tutorial, we have
only one tool on device, `get_location`. Nevertheless, instead of manually instantiating an `OpenAIToolSchema` to hold
the schema of each tool, we use Kotlin's `Serialization` package to create one for us from a JSON schema file. We
have set up Android Studio in the "Dependencies" section above to load the JSON schema file from the
`tools` folder into Android's `AssetManager`. In `jsonToSchema()` we ingest the tool schema file
from the `AssetManager` and convert it into an `OpenAIToolSchema`. The method `schemas()`
returns the schemas of all the tools in the `Toolbox`. 
```kotlin
class Toolbox(private val assets: AssetManager) {
    val tools: Map<String, Tool> = mapOf(
        "get_location" to Tool(schema = jsonToSchema("get_location"), function = ::getLocation),
    )

    private fun jsonToSchema(tool: String): OpenAIToolSchema {
        try {
            val schema = assets.open("${tool}.json").bufferedReader().use { it.readText() }
            return Json.decodeFromString<OpenAIToolSchema>(schema)
        } catch (e: IOException) {
            error("Failed to find asset ${tool}.json: $e")
        } catch (e: Throwable) {
            error("Failed to decode ${tool}.json: $e")
        }
    }

    fun schemas(): List<OpenAIToolSchema> = tools.values.map { it.schema }

    // to invoke the tool

}    
```

### Tool use or function calling

**Tool invocation**: finally, here's the tool invocation function. We call this function to execute
any tool call we receive from the LLM. It looks up the toolbox for the tool name. If the
tool is resident, it runs it and returns the result, otherwise it returns a `null`.  Put the code
**inside** your `Toolbox` struct, replacing the comment, `// to invoke the tool`: 
```kotlin
    suspend fun invoke(function: OpenAIFunction): String? {
        function.name?.let {
            tools[it]?.run {
                val args: Map<String, JsonElement> = try {
                    Json.parseToJsonElement(function.arguments ?: "{}").jsonObject
                } catch (e: Throwable) {
                    return "bad tool arguments JSON: ${e.localizedMessage ?: e.toString()}"
                }
    
                // get args in parameters.required order, they may arrive out of order from the back end
                val argv: List<String> = (schema.function.parameters?.required ?: emptyList())
                    .map { label ->
                        val value = args[label]
                        when {
                            value is JsonPrimitive -> value.content
                            value == null -> ""
                            else -> value.toString()
                        }
                    }
                return function(argv)
            }
        }
    
        return null
    }
```
> Android Studio will complain that it doesn't have the definition of `OpenAIFunction`. We will provide this below.

That concludes our toolbox definition.

## Accesssing Device Location

### Requesting Permission

To get device's location, we must first request user's permission. In your `AndroidManifest.xml` file, find `android.permisssion.INTERNET` and add the following lines right below it:
```xml
    <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
    <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
    <uses-permission android:name="android.permission.HIGH_SAMPLING_RATE_SENSORS"
        tools:ignore="HighSamplingRate" />
        
```
> "Fine" location uses GPS, WiFi, and cell-tower localization to determine device's location. "Coarse" location uses only WiFi and/or cell-tower localization, with city-block level accuracy.

We will follow up the permission tags added to `AndroidManifest.xml` above with code to
prompt user for access permission, but let us implement the location manager first.

We now follow up the permission tags added to `AndroidManifest.xml` with code to
prompt user for access permission and, if granted, store it in the location manager. 
In the `onCreate()` of your `MainActivity` class in `MainActivity.kt` add the 
following code **before** and **outside** the `setContent{}` block:
```kotlin
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            if (!granted) {
                toast("Location access denied")
                finish()
            }
            LocManager.permission.value = granted
        }.launch(Manifest.permission.ACCESS_FINE_LOCATION)
        
```
> You may need to manually import `Manifest` (of android).

If permission were denied, we use a `Toast` to inform the user.  A `Toast` is a small
pop-up that appears briefly on screen. Toasts can be very helpful while debugging and to 
notify users of their current state in the app. Instead of using `Toast` directly however, 
we have added a `toast()` extension to the `Context` class.  The extension allows us to use
`Toast` with some boiler-plate arguments pre-set. By attaching the extension to `Context`, 
we can use it anywhere we have access to `Context`. Add the following code to the top-level of
your `MainActivity.kt`, **outside** your `MainActivity` class:
```kotlin
fun Context.toast(message: String, short: Boolean = true) {
    Toast.makeText(this, message, if (short) Toast.LENGTH_SHORT else Toast.LENGTH_LONG).show()
}
```

<details markdown="1">
  <summary><tt>registerForActivityResult()</tt></summary>

We did three things in the above code. First we created a "contract" that informs Android that a certain Activity will be started and the Activity will be expecting input of a certain type and will be returning output of other certain type.  This ensures the type safety of starting an Activity for results. In this case, we specified that the Activity we want to start is to request permission, which is a standard Activity for which Android already provides a canned contract with baked-in input/output types.

The second thing we did after creating the "contract" was to register it with the Android OS by calling `registerForActivityResult()`. As part of the registration process, we provided a callback to handle results from starting the Activity, in the form of a trailing lambda expression. The callback handler will examine the result the permission request. If permission is denied, for the sake of expediency, we simply inform the user permission has been denied with a `toast()` and end `MainActivity`, closing the app. In a real app, you may want to be less draconian and let user continue to post text messages.

Since activities can be and are destroyed and re-created, for example everytime the screen orientation changes, if we register an activity result contract in an Activity, as we do here, the registration **must** be done in the Activity's `onCreate()`. This way, every time the Activity is re-created, the contract is re-registered. Alternatively, in composables, we can register activity result contract using `rememberLauncherForActivityResult()`, which will take care of registering the contract correctly. We will use the compose version in the images tutorial.

The call to `ActivityResultContracts()` returns a contract that we can store in a local variable. In this case, since we have no further use of the contract, we didn't store it in a variable. Instead, we use it directly in the call to `registerForActivityResult()`.

The third thing we did in the above code, was to launch the registered contract to ask access permission to the location sensor (or rather, to `ACCESS_FINE_LOCATION`). The call to `registerForActivityResult()` returns a registration handler that we are again not storing in a local variable, but have instead called its `launch()` method immediately. If we had stored both the contract and the registration handler in local variables, the code above would be the equivalent of:
```kotlin
        val contract = ActivityResultContracts.RequestMultiplePermissions()
        val launcher = registerForActivityResult(contract) { granted ->
            if (!granted) {
                toast("Location access denied")
                finish()
            }
        }
        launcher.launch(Manifest.permission.ACCESS_FINE_LOCATION)              
```
</details>

### The Location Manager

Create another Kotlin file and name it `LocManager`. Next create a `LocManager` `object`. Our
`LocManager` requires access to the application context. Unfortunately, [passing argument
to a singleton at construction in a thread-safe manner is not trivial](https://bladecoder.medium.com/kotlin-singletons-with-argument-194ef06edd9e). Instead, we create an `init()` method to 
pass context to the singleton. We will request user permission to access fine location in 
`MainActivity` later, so we tell Android Studio to ignore the "MissingPermission" error for this class.

<div class="primer-spec-callout info" markdown="1">
You may want to consult the list of imports in the [Appendix](#appendix) as there are several plausible
import options and you need to import from the right libraries.  Rule of thumb: prioritize
`GMS` then `location` then `compose`, `kotlinx`, and finaly `android` libraries.
</div>

In lieu of waiting for the location updates to flow, we initialize our observable `location` 
property with an immediate read of the current location.
```kotlin
@SuppressLint("MissingPermission")
object LocManager {
    lateinit var locManager: FusedLocationProviderClient
    private lateinit var sensorManager: SensorManager

    val permission = mutableStateOf(false)
    var location = mutableStateOf(Location(""))
        private set

    fun init(context: Context) {
        locManager = LocationServices.getFusedLocationProviderClient(context)
    }

    // set up location update flow

    // start updates with lifecycle
    
}
```

We now use the callback mechanism of `FusedLocationProvider` to yield an event stream 
of location updates using `callbackFlow`. We store the latest location reading in the 
observable property `location` above. Replace `// set up location update flow` with the 
following extension function to `FusedLocationProviderClient`:
```kotlin
    private fun FusedLocationProviderClient.locationFlow() = callbackFlow<Location> {
        val locationFeeder = object: LocationCallback() {
            override fun onLocationResult(result: LocationResult) {
                // Send update to the flow
                result.lastLocation?.let { trySend(it) }
            }
        }

        locManager.requestLocationUpdates(
            LocationRequest.Builder(PRIORITY_HIGH_ACCURACY, 2_000L) // interval: 2 secs
              .build(),
            locationFeeder,
            Looper.getMainLooper()
        ).addOnFailureListener { error ->
            Log.e("locationFlow", error.localizedMessage ?: "listener registration failed")
            close(error) // in case of error, close the Flow
        }

        awaitClose {
            removeLocationUpdates(locationFeeder)
        }
    }.buffer(1, BufferOverflow.DROP_OLDEST)
    
```
The extension function creates a `Flow` of `Location` events. It then creates the callback function
`onLocationResult` that emits its argument (a new location result) as the next event in the flow.
The callback is encapsulated in a `LocationCallback` object, as required by the
`FusedLocationProvider` API, and stored in the variable `locationFeeder`. The property
`locationFeeder` bridges the delegated callback mechanism to `Flow`. We initialize it with an
`onLocationResult()` callback that yields (`trySend()`) the next stream element (`LocationResult`)
to the `Flow`. The function `locationFlow()` then registers this callback object by calling
`requestLocationUpdates()` of the API, which also starts the location updates.

When the flow is closed, the function removes the callback registration from
`FusedLocationProvider`. We set the `callbackFlow` to buffer only the latest element if updates
arrive faster than we can read them (the default is to suspend the emitter if the default buffer of
size 64 is full; by specifying `BufferOverflow.DROP_OLDEST` the emitter becomes non-suspending and
the default capacity of non-suspending buffer is 1). 

To start retrieving location and sensor updates from the device, we provide a `StartUpdatesWithLifecycle()` 
composable.  This must be a composable function since it calls `collectAsStateWithLifecycle()`, which is a 
composable function. The composable `collectAsStateWithLifecycle` automatically closes the flow when the 
composable is terminated and restarts collection across recompositions and device configuration changes.
Replace `// start updates with lifecycle` with:
```kotlin
    @Composable
    fun StartUpdatesWithLifecycle() {
        location.value = locManager.locationFlow()
            .collectAsStateWithLifecycle(location.value).value
    }    
```

#### Start location collection

If the user gives permission to access device location, we pass the application context to the
`LocManager` singleton and start the update flows. Recall that `StartUpdatesWithLifecycle()` is 
a composable and thus can only be called from inside the `setContent{}` block. Back in your 
`MainActivity`, **inside** the `setContent{}` block, **replace** your call to `MainView()` with:
```kotlin
            if (LocManager.permission.value) {
                LocManager.init(applicationContext)
                LocManager.StartUpdatesWithLifecycle()

                MainView()
            }
            
```

While we're in `MainActivity.kt`, let's update your `AppViewModel` class to give your `Rein` instance
access to Android's `AssetManager`, to load tool schema files. Replace the line `val rein = Rein()` with:
```kotlin
    val rein = Rein(app.assets)
```

## The Rein

In your `Rein.kt`, change your `api` endpoint to `/llmtools` and your `model` to `qwen3.5:9b`.
The `qwen3.5:9b` can reason about and perform chained tool call: call `get_location` to get the
lat/lon, then call `get_weather` to get the weather at the obtained lat/lon. Model `gemma4:e4b` is
not able to do this.

Now add the following classes for carrying OpenAI tool call messages:
```kotlin
@Serializable
@JsonIgnoreUnknownKeys
data class OpenAIFunction(
    val name: String? = null,
    val arguments: String? = null,
)

@Serializable
@JsonIgnoreUnknownKeys
data class OpenAIToolCall(
    val id: String,
    val type: String = "function",
    val function: OpenAIFunction,
)
```
then add their use to the end of your `Message` class (don't forget to add a `,` to the `val content` line):
```kotlin
    val tool_calls: List<OpenAIToolCall>? = null,
    val tool_call_id: String? = null,
```

And update the `OpenAIRequest` class with these additional fields, including making the `messages` field mutable:
```kotlin
    var turnID: Long? = null,
    var tools: List<OpenAIToolSchema>? = null,
```

Add the `ToolCallDelta` class to carry tool argument tokens:
```kotlin
@Serializable
@JsonIgnoreUnknownKeys
data class ToolCallDelta(
    val index: Int = 0,
    val id: String? = null,
    val function: OpenAIFunction? = null,
)
```
and update `Delta` class to use it:
```kotlin
    val tool_calls: List<ToolCallDelta>? = null,
```
Add a `ToolCalls` enum variant to your `SseEvent`, to receive tool call forwarding from the harness.
Replace existing `enum class SseEvent` with:
```kotlin
enum class SseEvent { Error, Message, ToolCalls, Unknown }
```
and add a `ToolCallsData` class to hold the parsed data associated with the `ToolCalls` event:
```kotlin
@Serializable
@JsonIgnoreUnknownKeys
data class ToolCallsData(
    val turnID: Long,
    val calls: List<OpenAIToolCall>,
)
```

To make the `Toolbox` available to `Rein`, add `assets` as an argument to the `Rein` primary constructor and
add a `toolbox` property with default initialization:
```kotlin
class Rein(assets: AssetManager) { 
    private val toolbox = Toolbox(assets)
    
    // ... existing code . . .
}
```

### <tt>llmTools()<tt>

First add the following two properties, with default values, to the helper struct `SseAccumulator` to handle tool call:
```kotlin
    var turnID: Long? = null,
    val parallelCalls: MutableList<OpenAIToolCall> = mutableListOf(),
```

The underlying request/response handling of `llmTools()` extends that of `llmPrompt()` to support tool calling. Here's `llmTools()`. Add it as a method of your `Rein` struct:
```kotlin
suspend fun llmTools(messages: List<Message>, completion: Chat, errMsg: MutableState<String>) {
    val harnessApi = "${harness}${api}"

    // prepare LLM request
    val openAIRequest = OpenAIRequest(
        appID = appID,
        model = model,
        messages = messages,
        tools = toolbox.schemas(),
    )

    var request: Request
    var bytes: BufferedSource
    var sendNewPrompt = true

    while (sendNewPrompt) {
        sendNewPrompt = false

        // prepare HTTP request
        request = runCatching { prepareRequest(harnessApi, openAIRequest) }.getOrElse {
            errMsg.value = "Prepare request failed $it"
            return
        }

        // post request
        bytes = runCatching { postPrompt(request) }.getOrElse {
            errMsg.value = "Connect to harness failed $it"
            return
        }

        // process response
        val acc = SseAccumulator(completion = completion, errMsg = errMsg)
        try {
            processSse(bytes, acc)
        } catch (e: Throwable) {
            errMsg.value = "SSE parsing failed $e"
            completion.content.value += "\n\n**SSE parsing failed**: $e\n\n"
            return
        }

        if (acc.parallelCalls.isNotEmpty()) {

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

Whether the LLM has made a tool call is detected in an updated `processSse()`. Add the following enum variant
to detect and transition the `sseEvent` to the `ToolCalls`. Add this line, before the `else` variant, 
when switching on the `tagline` when `tag == "event"`:
```kotlin
                    "tool_calls", "Tool_calls", "TOOL_CALLS" -> SseEvent.ToolCalls
```
Then when switching on `sseEvent` when `tag == data`, add the following
enum variant before the `else` arm to process `ToolCalls` event's data line:
```kotlin
                        SseEvent.ToolCalls -> {
                            val event = Json.decodeFromString<ToolCallsData>(tagline)
                            acc.turnID = event.turnID
                            acc.parallelCalls.addAll(event.calls)
                        }
```

Back in `llmTools()`, replace the `// handle tool call` comment with the following lines:
```kotlin
            if (acc.turnID == null) {
                errMsg.value = "Tool call event missing turnID\n\n"
                completion.content.value += "\n\n**${errMsg.value}**\n\n"
                return // LLM will be expecting the result if continue
            }
            
            // resolve each on-device tool call
            val toolResults = mutableListOf<Message>()
            for (call in acc.parallelCalls) {
                val result = toolbox.invoke(call.function) ?: 
                "Tool '${call.function.name ?: "unknown"}' does not exist. Complete the prompt without the tool."

                toolResults.add(Message(
                    role = "tool",
                    content = result,
                    tool_call_id = call.id,
                ))
            }

            // POST ONLY the tool results, with turnID echoed, not the tools themselves
            // (backend will retrieve the full history and tools from DB — sending the
            // tools again here will create duplicates, confusing the LLM).
            openAIRequest.messages = toolResults
            openAIRequest.turnID = acc.turnID
            openAIRequest.tools = null

            sendNewPrompt = true
```

And we're done with `Rein`!

### <tt>SubmitButton</tt>

Finally, in `SubmitButton()` in `MainView.kt`, replace the call to `llmPrompt()`, with a call to
`llmTools()`.

Also change `app_name` in `/res/values/strings.xml` to `llmTools`.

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

# Appendix: [imports](llmtools-imports)

<hr>
Prepared by Xin Jie 'Joyce' Liu, Chenglin Li, Ryan Chen, and Sugih Jamin | Last updated September 29th, 2026
