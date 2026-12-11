---
layout: spec
---
# Tutorial: llmPrompt Compose

### [Cover Page](llmprompt)

This part of the tutorial introduces you to the Android app development environment. You'll learn
some Kotlin syntax and Compose features to build reactive UI declaratively. Let's get started!

### Expected behavior
Posting a prompt and receiving and displaying streamed response:

<video width="500px" height="282px" controls>
    <source src="https://web.eecs.umich.edu/~sugih/courses/reactive/img/llmprompt-compose-480.mp4?v=0" type="video/mp4" alt="llmPrompt video demo" loading="lazy" decoding="async"/>
</video>

<div class="primer-spec-callout danger" markdown="1">

DISCLAIMER: the video demo shows you one aspect of the app's behavior. It is **not** a substitute
for the spec. If there are any discrepancies between the demo and the spec, please follow the spec.
The spec is the *single source of truth*. If the spec is ambiguous, please consult the teaching
staff for clarification.

Be patient, the app on your device or emulator will be very slow because we’re running on debug
mode. Depending on the resources on your development platform and device, it could take several
seconds after launch for the app's first screen to show up.
</div>

# Preliminaries

Before we start, you'll need to prepare a GitHub repo to submit your tutorials and for us to
communicate your tutorial grades back to you. Please follow the instructions in [Preparing GitHub
for Reactive Tutorials and Projects](getting-started-github), up to but **not including** the
[GitHub Branching](getting-started-github#github-branching-for-dual-backendfrontend-repo) section, and then return here to continue.

If you don't have an environment set up for Android development, please read the course notes on
[Getting Started with Android Development](getting-started-android) first.

## Creating an Android Studio project

In the following, replace `<YOUR:UNIQNAME>` with your uniqname. Google will complain if your
`Package name` is not globally unique. Using your uniqname is one way to generate a unique `Package
name`. 

Depending on your version of Android Studio, the screenshots in this and subsequent specs may not
look exactly the same as what you see on screen.

In the following, replace `YOUR:TUTORIALS` with the name of your tutorials folder.
1. Click `New Project` in &ldquo;Welcome to Android Studio&rdquo; screen
   ([screenshot](https://reactive.eecs.umich.edu/img/llmPrompt/Android/CreateNewProject.png))
2. On `Phone and large screens` tab, select `Empty Activity` (NOT `No Activity` and NOT `Empty Views
   Activity`) and click `Next`
   ([screenshot](https://reactive.eecs.umich.edu/img/llmPrompt/Android/EmptyActivity.png))
3. Enter `Name`: Agent ([screenshot, showing all fields
   below](https://reactive.eecs.umich.edu/img/llmPrompt/Android/NewProject.png))
4. `Package name`: edu.umich.`<YOUR:UNIQNAME>`.agent 👈👈👈
> replace `<YOUR:UNIQNAME>` with yours, remove the angle brackets,`< >`
> 
> Android Studio may automatically change all upper case letters in `Name`
> to lower case in `Package name`. If you prefer to use upper case, just 
> edit the `Package name` directly.
5. `Save location`: put your `Agent` folder in 👉👉👉 `/YOUR:TUTORIALS`, where `YOUR:TUTORIALS` is the
   name you've given your assignment GitHub repo clone in [Preparing GitHub for Reactive Tutorials
   and Projects](getting-started-github).
6. `Minimum SDK`: choose API 34 (Android 14.0)
7. `Build configuration language`: Kotlin DSL (build.gradle.kts)
8. Click `Finish`

Subsequently in this and other tutorials, we will use the tag `YOUR_PACKAGENAME` to refer to your
package name. Whenever you see the tag, please replace it with your chosen package name.

## Check in to GitHub

Open GitHub Desktop and
- Click `Current Repository` on the top left of the interface
- Click on the assignment GitHub repo you cloned above
- Add Summary to your changes and click `Commit to main` at the bottom of the left pane
- If you have a teammate and they have pushed changes to GitHub, you'll have to click `Pull Origin`
  and resolve any conflicts, re-commit to main, and
- Finally click on `Push Origin` to push changes to GitHub

> If you are proficient with git, you don't have to use GitHub Desktop. However, we can only help
  with GitHub Desktop, so if you use anything else, you're on your own.

:point_right: Go to the GitHub website to confirm that your folders follow this structure outline:
```console
YOUR:TUTORIALS
    |-- Agent
        |-- app
        |-- gradle
```

<div class="primer-spec-callout danger" markdown="1">

If the folders in your GitHub repo do not have the above structure, we will not be able to grade
your tutorials and **you will get a ZERO**. 
</div>

## Android Studio project structure

Set the left or `Project` pane of your Android Studio window to show your project structure in
`Android` view
([screenshot](https://reactive.eecs.umich.edu/img/llmPrompt/Android/AndroidProject.png)) such that
your project structure looks like this:

- `/app/manifests/AndroidManifest.xml`: general app settings and activity list

- `/app/kotlin+java/`
    - `YOUR_PACKAGENAME`: source code
        - MainActivity.kt: we will be modifying this source file later.
          > While we are not required to call the first activity of the app the `MainActivity` (it
            can be changed in `AndroidManifest.xml`), it is a convention to do so and Android Studio
            automatically does this when it sets up a new project.

        - Color highlight on filenames indicates that the files have modifications not yet committed
          and pushed to the Git repo. They will automatically turn off once changes are committed and
          pushed (including on GitHub Desktop).
    - `YOUR_PACKAGENAME (androidTest)`: testing code to be run on device
    - `YOUR_PACKAGENAME (test)`: testing code to be run on development machine
    - `YOUR_PACKAGENAME.ui.theme` (or `YOUR_PACKAGENAME/ui.theme`):
        - `Color.kt`: ARGB definition of color
        - `Theme.kt`: Material Design 3 Theme with dark and light modes
        - `Type.kt`: definition of type faces, weights, and sizes used

<details markdown="1">
  <summary>Theming and UI</summary>

One can easily spend a whole weekend (or longer) getting the theme &ldquo;just right.&rdquo; It's
best to just leave this folder alone, most of the time.

:point_right: We won’t be grading you on how beautiful your UI looks. You’re free to design your UI
differently, so long as all indicated UI elements are **functioning as specified and fully visible
and non-overlapping on the screen**. 
</details>

- `/app/res/`: resource files
    - `drawable`: vector image and icon assets
    - `mipmap`: bitmap assets at different resolutions
    - `values`: constants for colors, strings, themes (must not delete)
    - `xml`: rules and configurations, such as security configuration

- `/Gradle Scripts`: build scripts (see next section)

<details markdown="1">
  <summary>loading . . .</summary>

If your project pane doesn't look like the above, wait for Android Studio to finish syncing and
building and configuring, which usually take **a long time** on first load or after any project
changes, your project should then be structured per the above. 
</details>

## Gradle build setup

Gradle script is the build script for your Android project. Staying in your `Project` pane, open the
file `/Gradle Scripts/libs.versions.toml`. Under the `[versions]` block, update the following two
entries: 
```toml
# . . .
kotlin = "2.4.10"
composeBom = "2026.08.00"
# . . .
``` 
> &ldquo;BoM&rdquo; stands for &ldquo;Bill of Materials.&rdquo; It lists the latest versions of libraries as of the listed date that are compatible with each other.

At the bottom of the file, under the `[plugins]` section, add the line:
```toml
kotlinSerialization = { id = "org.jetbrains.kotlin.plugin.serialization", version.ref= "kotlin" }
```

Next, open the `/Gradle Scripts/build.gradle.kts (Module:app)` file.

:point_right: this is the **Module** gradle file, listed second in `/Gradle Scripts/`, **not** the first listed **Project** gradle file `/Gradle Scripts/build.gradle.kts (Project: agent)`. 

At the top of the file add:
```kotlin
import org.jetbrains.kotlin.gradle.dsl.JvmTarget
```

**Inside** the `plugins` block, add the line:
```kotlin
    alias(libs.plugins.kotlinSerialization)
```

In the `android` block, **inside** the nested `buildFeatures` block, add:
```kotlin
    buildConfig = true
```

After and **outside** the `android` block add:
```kotlin
kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_11)
        optIn.addAll("androidx.compose.material3.ExperimentalMaterial3Api",
            "kotlinx.serialization.ExperimentalSerializationApi")
    }
}
```

Scroll down until you see the `dependencies` block near the bottom of the file and 
add the following lines **inside** the block, below the other `implementation` statements:
```kotlin
    implementation("androidx.compose.material:material-icons-core:1.7.8")
    implementation("androidx.compose.runtime:runtime-retain:1.12.0")
    implementation("androidx.navigation:navigation-compose:2.10.0")
    implementation("com.squareup.okhttp3:okhttp:5.5.0")
    implementation("org.jetbrains.kotlinx:kotlinx-serialization-json:1.11.0")
```

`OkHttp` is a library from Square Inc. used for network transfers.
`Kotlin serialization` helps with converting Kotlin data structure to/from JSON.

<details markdown="1">
  <summary>Highlighted dependencies</summary>

Android Studio will highlight your newly added `implementation` dependencies. If you hover over the highlighted dependency, for example over `androidx.compose.material3:material3:1.4.0-alpha18`, a dialog box pops up suggesting, `Replace with new library catalog definition for androidx-material`. You can ignore the recommendation or accept by clicking on it. If you accept, the line will be replaced with:
```toml
    implementation(libs.compose.material3)
```
and if you look into `/Gradle Scripts/libs.versions.toml`, you'll see under `[versions]` a new entry has been added:
```toml
# . . .
material3 = "1.4.0"
```
and under `[libraries]` the following line has been added:
```toml
compose-material3 = { module = "androidx.compose.material3:material3", version.ref = "material3" }
```
You can accept (or not) all the recommendations to convert each of the remaining dependencies with the 
&ldquo;new library catalog definitions.&rdquo;

Should you accept the recommendations, click `Sync Now` on the right corner of the message bar that says `Gradle files have changed since last project sync. . . .` After a successful Gradle sync, it should then recognize the new libraries and all the new `implementation` lines should not be highlighted anymore.
</details>

<details markdown="1">
  <summary>compileSDK, minSDK, targetSDK</summary>

In the `android` block of your app build file, set `compileSDK` to the latest Android API level, e.g., 37. This will give you access to the latest Android libraries and compiler warnings of deprecated features or APIs. The `compileSDK` only affects the compilation step; the SDK is not bundled with your app.

Set the `minSDK` to the Android version running on your device or whose API your code depends on (sometimes APIs change signatures between Android versions). You can have `compileSDK = 37` (Android 17), but `minSDK = 34` (Android 14), for example.

Finally, there's `targetSDK`, which is the Android version your app has been tested on. On a device running an Android version higher than your `targetSDK`, OS behavior (e.g., themes) released after your `targetSDK` will not be applied to your app. The `targetSDK` can be set between `minSDK` and `compileSDK`, usually it will be set to be the same value as `compileSDK`.

Google PlayStore also has a [minimum supported version](https://developer.android.com/google/play/requirements/target-sdk) (API Level 35 starting August 31st, 2025). Both `minSDK` and `targetSDK` (if different) will be bundled with your app.

Starting with Android 11 (API Level 11 (R)), when new APIs are added to a certain API level, it may also be made available as `SDK Extensions` to earlier API levels (see [references](#dev)).
</details>

<details markdown="1">
  <summary>Testing dependencies</summary>

If you don't use the testing dependencies, you can reduce your build time by deleting or commenting out the following:
```kotlin
    //testImplementation(libs.junit)
    //androidTestImplementation(platform(libs.androidx.compose.bom))
    //androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    //androidTestImplementation(libs.androidx.espresso.core)
    //androidTestImplementation(libs.androidx.junit)
    //debugImplementation(libs.androidx.compose.ui.test.manifest)
    //debugImplementation(libs.androidx.compose.ui.tooling)
```

If you do, delete these files or or comment out their contents:
- `/app/YOUR_PACKAGENAME (androidTest)/ExampleInstrumentedTest.kt`, and
- `/app/YOUR_PACKAGENAME (test)/ExampleUnitTest.kt`.
</details>

## Permission, colors, and strings

First we need the user's permission to use the network. On the navigation/pane of Android Studio,
In `/app/manifest/AndroidManifest.xml` file, **before** the `<application` block, add:
```xml
        <uses-permission android:name="android.permission.INTERNET"/>
```

Next we define some additional colors. Open the file `/app/kotlin+java/YOUR_PACKAGENAME.ui.theme/Color.kt` (or `YOUR_PACKAGENAME/ui.theme` on Windows) and add the following colors--some of these we will use in subsequent tutorials:
```kotlin
val WhiteSmoke = Color(0xFFEFEFEF)
val HeavenWhite = Color(0xFFFEFEFE)
val Gray88 = Color(0xFFE0E0E0)

val Chartreuse = Color(0xFFDFFF00)
val Moss = Color(0xFF526822)
val DarkGreen = Color(0xFF006400)

val Navy = Color(0, 39, 76)
val NavyLight = Color(0x8800274C)

val Maize = Color(255, 203, 5)
val MaizeLight = Color(0x88FFC84C)

val Canary = Color(0xFFFFC107)
val Firebrick = Color(0xFFB22222)
```

Finally, let's define some strings. Open the file `/app/res/values/strings.xml`. Inside the `resources` block, below the line listing your `name="app_name"`, add:
```xml
    <string name="send">Submit</string>
    <string name="message">howdy?</string>
    <string name="instruction">Type a message…</string> 
```

# <tt>Agent</tt> app

## <tt>AppViewModel</tt>

Let's start by defining `AppViewModel` to hold the user's input (and variables accessed by multiple 
composables, to be discussed later). On Android, a `ViewModel` is a
special construct supported by the Android run time. Composables can share `ViewModel`s. Once a
shared `ViewModel` is created, composables sharing it can simply reach out to the Android runtime to
access it. Add the following `AppViewModel` class to your `MainActivity.kt` file, **outside** the
`MainActivity` class: 
```kotlin
class AppViewModel(app: Application): AndroidViewModel(app) {
    val rein = Rein()

    val message = TextFieldState(app.getString(R.string.message))
    val instruction = app.getString(R.string.instruction)

    val errMsg = mutableStateOf("")

    var conversation = mutableStateListOf<Chat>()
}

```
The `conversation` array will be used to hold prompt and completion exchanges between the user and
the LLM. It is initialized with the `mutableStateListOf()` factory function, which makes it a
`SnapshotStateList`, an **observable** version of `List`. Similarly, the property `errMsg` is
initialized with the `mutableStateOf()` factory function, which makes it an **observable** variable.
When a Jetpack Compose function (a *composable*) reads the value of an observable variable (the
*subject*), the composable is **automatically subscribed** to the subject, i.e., it will be
automatically recomposed whenever the value of the variable changes. If the subject is updated but
the new value is the same as the old value, recomposition will not be triggered (duplicates are
removed). 

<div class="primer-spec-callout info" markdown="1">

With auto import enabled, as you enter code, Android Studio automatically detects and determines which library to import.

In case of multiple potential matches, Android Studio would have you choose. Most of the time the choice would be rather obvious (pick the one with the word `compose` since we're using Jetpack Compose, for example). **We always provide a full list of imports as an Appendix to each tutorial spec. Compare your import list against the list in the Appendix when in doubt.** Or you could cut and paste all of the imports into your source files before adding any code. If you choose to cut and paste the imports, be sure that you do **NOT** check `Optimize imports on the fly` in Android Studio's Preferences/Settings, otherwise Android Studio will automatically remove them all for being unused and not needed.
</div>

> At this point Android Studio will complain that it cannot find `Rein` and `Chat` in scope. You can ignore the
errors, we will provide these next.

## <tt>Chat</tt>

We next define a `Chat` class to hold the prompt and completion we want to display. Create a new
Kotlin File (**not** Class):

<details markdown="1">
  <summary>Kotlin Class/File</summary>

  When you select `New > Kotlin Class/File`, Android Studio defaults to creating
  a Kotlin Class, which automatically adds a blank class definition for you, 
  whereas we want an empty file here. So be sure to choose `File` not `Class`
  ([screenshot](https://reactive.eecs.umich.edu/img/llmPrompt/Android/NewFileNotClass.png)).

  Please remember this distinction between creating a Kotlin File vs. Class. You 
  will need to make this distinction in all subsequent tutorials.
</details>

1. Right click on `/app/kotlin+java/PACKAGE_NAME` folder on the left/project pane
2. Select `New > Kotlin Class/File`
3. Enter `ChatView` in the `Name` text field on top of the dialog box that pops up 
   and double click on `File` (again **not** `Class`).
4. Click `Add` when prompted whether you want to add it to Git.

Add the following `Chat` struct to the file:
```kotlin
data class Chat(val id: UUID = randomUUID(), // composable ID
                var role: String = "user",   // no observation
                val content: MutableState<String> = mutableStateOf(""),
                var timestamp: String = Instant.now().toString()) // no observation

```
Compose can use `id` to uniquely identify each instance of a `Chat` in a list. 
When identifiable items in a list move up or down the list but otherwise not modified,
Compose can skip recomposing them.

## <tt>Rein</tt>

We now define the rein to control and communicate with the harness. Create another Kotlin File
(**not** Class) and name it `Rein.kt`.

We represent the request JSON data format for OpenAI `/v1/chat/completions` API with an
`OpenAIRequest` structure and its response with an `OpenAIResponse` structure. Put the following in
your `Rein.kt`:
```kotlin
@Serializable
data class Message(
    val role: String = "user",
    val content: String? = "",
)

@Serializable
data class OpenAIRequest(
    val model: String,
    val max_tokens: Int = 8192, // don't cut off reasoning stream
    var messages: List<Message>,
    val stream: Boolean = true  // always streaming
)

@Serializable
@JsonIgnoreUnknownKeys
data class Delta(
    val content: String? = null,
    val reasoning: String? = null,
    val reasoning_content: String? = null,
)

@Serializable
@JsonIgnoreUnknownKeys
data class Choice(
    val delta: Delta? = null,
    val finish_reason: String? = null,    
)

@Serializable
@JsonIgnoreUnknownKeys
data class OpenAIResponse(
    val model: String? = null,
    val choices: List<Choice>? = null,   // guaranteed only one completion choice
    val created: Long? = null
)

enum class SseEvent { Error, Message, Unknown }

data class SseAccumulator(
    val completion: Chat,
    val errMsg: MutableState<String>,
)

```
The `@Serializable` annotation generates serialization code to convert Kotlin data types into
JSON strings and conversely convert JSON strings received from the network into Kotlin data types.

We also set streaming of the completion tokens (`val stream: Boolean = true`), which will use the Server-Sent Event
(SSE) protocol. Our agent recognizes two SSE events, as encoded in the `SseEvent` enum class. The streamed completion tokens will be accumulated into the `SseAccumulator` data class.

We next define a number of constants telling the agent how to connect to the harness. Since you will
be changing these for different test cases, you may want to put them at the top of the file, below
the `import` statements, for easy access. 
```kotlin
private const val harness: String = "https://mada.eecs.umich.edu"
private const val api: String = "/llmprompt"
private const val model = "gemma4:e4b"
private const val showThinking = true
```
> The `model` constant is used when connecting to a local LLM runner. For cloud-based runners, the
  actual model used will be filled in by the back-end harness to the appropriate model for each
  runner. The `showThinking` constant toggles whether to show the `<think></think>` output of some
  LLMs (Qwen, DeekSeek). We can extend the app to add a button to set this variable, right now, it's
  left as excercise for students! 😊

We now start to define the `Rein` class by declaring an instance of `Json` encoder, configured to
include fields holding only their initial default values, but to **always** exclude fields with
`null` value, default or not. We also declare the `isThinking` property. It will be used to control
the display of `<think></think>` fencing: 
```kotlin
class Rein() {
    private val JSONEncoder = Json { explicitNulls = false; encodeDefaults = true }
                                // omit all null fields, but keep non-null defaults
    private var isThinking = false

    // OkHttpClient
  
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
     file loaded to your app's memory **at build time**. In-memory variables are vulnerable to a memory
     dump. Mobile devices are considered less secure than hardened back-end servers because an attacker
     can more easily gain access to a mobile device than to the back-end server, and
  2. an attacker with access to your device can also mount a man-in-the-middle attack and spoof your
     server's certificate to obtain your API key.

  Instead, we've adopted the practice of keeping your API key in back-end server's environment
  variables. 
</details>

We use the OkHttp library for network communication with the back end. We first build a reusable
OkHttpClient, with connect, read, and write timeouts open for long-lived SSE streams. With
OkHttpClient, we get a callback-based `Call` API. To maintain a uniform, coroutine-based codebase,
we add an `await()` extension function to OkHttpClient's `Call` interface. This extension bridges
the two APIs by registering a set of callback functions that explicitly resume the suspending
function's continuation. OkHttpClient invokes the appropriate callback function upon completion of
the `enqueue()` function of the `Call` interface. The `await()` extension further ensures that if
the calling coroutine is cancelled, the underlying network request is immediately aborted---which
triggers the `onFailure()` callback; in this case, we guard against calling `resumeWithException`
when the coroutine (and its continuation) has been cancelled.

Add the following code to your `Rein` class, replacing the comment `// OkHttpClient`:
```kotlin
    private val client = OkHttpClient.Builder()
        // no timeouts: https://www.baeldung.com/okhttp-timeouts
        .connectTimeout(0, TimeUnit.MILLISECONDS)
        .readTimeout(0, TimeUnit.MILLISECONDS)
        .writeTimeout(0, TimeUnit.MILLISECONDS)
        .build()
    private suspend fun Call.await() = suspendCancellableCoroutine { cont ->
        enqueue(object : Callback {
            override fun onResponse(call: Call, response: Response) {
                cont.resume(response)
            }
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isCancelled) return // guards against resuming a cancelled coroutine
                cont.resumeWithException(e)
            }
        })

        cont.invokeOnCancellation {
            this@await.cancel() // i.e., Call.cancel(), triggers onFailure()
        }
    }
  
    // rein control
  
```

To send a prompt to the harness, the user calls the suspending function `llmPrompt()`. Replace `//
rein control` comment above with the following function definition : 
```kotlin
    suspend fun llmPrompt(messages: List<Message>, completion: Chat, errMsg: MutableState<String>) {
        val harnessApi = "${harness}${api}"

        // prepare request
        val openAIRequest = OpenAIRequest(
            model = model,
            messages = messages
        )
        val request = runCatching { prepareRequest(harnessApi, openAIRequest) }
            .getOrElse {
                errMsg.value = "Prepare request failed $it"
                return
            }

        // post request
        val bytes = runCatching { postPrompt(request) }.getOrElse {
            errMsg.value = "Connect to harness failed $it"
            return
        }

        // process response
        try {
            processSse(bytes, SseAccumulator(completion = completion, errMsg = errMsg))
        } catch (e: Throwable) {
            errMsg.value = "SSE parsing failed $e"
            completion.content.value += "\n\n**SSE parsing failed**: $e\n\n"
        }
    }
```
Whenever an error occurs, we report it in the `errMsg` argument passed in to `llmprompt()`.
The `errMsg` parameter is of type `MutableState<String>`, which means that updating its value will
notify observers of the change. We'll see later that updating `errMsg` causes an alert dialog box
to pop up in the UI, to warn the user.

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

Here's the definition of `prepareRequest()`. Put it **inside** your `Rein` class, **outside** `llmPrompt()`:
```kotlin
    private fun prepareRequest(harnessApi: String, openAIRequest: OpenAIRequest): Request {
        val requestBody = JSONEncoder.encodeToString(openAIRequest)
            .toRequestBody("application/json; charset=utf-8".toMediaType())

        return Request.Builder()
            .url(harnessApi)
            .addHeader("Accept", "text/event-stream")
            .post(requestBody)
            .build()
    }

```
Given a Kotlin data class `OpenAIRequest`, we can't just post it to the server as is. The server
may not be, and actually is not, written in Kotlin, and could have a different memory layout for
various data structures. Presented with a chunk of binary data, the server will not know that the
data represents a data class, nor how to reconstruct the data class in its memory layout. To post
the Kotlin data class, we first call `Json.encodeToString()` to serialize the data class into a JSON
string. We then put this JSON string in a `requestBody`. Once we have a serialized `requestBody`,
we build the `Request` and return the result.

With the request in hand, we post it to the harness using `postPrompt()`. Again, put it **inside** your `Rein` class, **outside** the other functions:
```kotlin
    private suspend fun postPrompt(request: Request): BufferedSource {
        val response = client.newCall(request).await()
        if (!response.isSuccessful) {
            throw IOException("${response.code}: ${response.body.string()}")
        }
        return response.body.source()
    }

```
We initiate a connection to our harness back end and post the request. If we fail to connect to our
back end or the harness returned any HTTP error, we report it to the user as a thrown
exception and end the session, otherwise we return the byte stream carried by the response.

The function `processSse()` is where we do the bulk of the work to parse the incoming SSE stream to collect the returning completion. Put it **inside** your `Rein` class, **outside** the other functions:
```kotlin
    private fun processSse(bytes: BufferedSource, acc: SseAccumulator) {
        var sseEvent = SseEvent.Message
    
        while (!bytes.exhausted()) {
            val line = bytes.readUtf8Line() ?: continue
            
            if (line.isEmpty()) {
                // SSE events are delimited by "\n\n"
    
                if (sseEvent == SseEvent.Error) {
                    // show error message in content bubble
                    acc.completion.content.value += "\n\n**SSE Error Event**: ${acc.errMsg.value}\n\n"
                }
                
                // new SSE event, default to Message
                sseEvent = SseEvent.Message
                continue
            }

            // parse SSE line

        }
    }
```
In the SSE spec, an empty line signals transition to a new SSE event. If the next line starts with
the text `event`, we're starting a new named event block, otherwise, it's a `data` line, and we
handle (save) it depending on the event it's associated with. By the SSE spec, when unspecified,
`Message` is the default event name. When we detect an empty line, if we are in an `Error` event
block, we report the error on the conversation (in addition to popping up an alert dialog box in the
UI). Othewise we preemptively reset the event to the default `Message` event.

Each SSE line is a string; no quotation marks are used to further indicate that it is a string.
OpenAI's `/v1/chat/completions` API further requires that either `[DONE]` or a serialized JSON
object follows a `data:` tag. Replace the comment `// parse SSE line` above with:
```kotlin
            // parse SSE line
            val splitAt = line.indexOf(':')
            if (splitAt == -1) continue

            // separate out `tag: tagline` from the SSE line
            val tag = line.substring(0, splitAt)
            var tagline = line.substring(splitAt + 1)
            // drop the first leading space (per SSE spec)
            if (tagline.isNotEmpty() && tagline[0] == ' ') {
                tagline = tagline.substring(1)
            }

            // "tag" can only be "data" or "event"
            if (tag == "data") {

                // handle data line

            } else if (tag == "event") {
                sseEvent = when (tagline) {
                    "error", "Error", "ERROR" -> SseEvent.Error
                    "message", "Message", "MESSAGE" -> SseEvent.Message
                    else -> SseEvent.Unknown
                }
            }
                
```

If the `tag` says `data`, we process the data line using the following code Replace `// handle data
line` comment with: 
```kotlin
                // OpenAI's `/v1/chat/completions` idiosyncrasy:
                // it uses "data: [DONE]" to indicate end of stream
                if (tagline.isEmpty() || tagline == "[DONE]") continue
            
                try {
                    when (sseEvent) {
                        // multiple data lines can belong to the same event
                        SseEvent.Message -> {
                            
                            // handle Message (default) data line
                            
                        }
                        SseEvent.Error -> {
                            // Json.decode removes escape characters
                            acc.errMsg.value += runCatching { Json.decodeFromString<String>(tagline) }
                                .getOrDefault(tagline )
                        }
                        else             -> {
                            acc.errMsg.value += "\n\n**Unknown SSE event**: $tagline\n\n"
                        }
                    }
                } catch (e: SerializationException) {
                    acc.errMsg.value += "\n\n**SSE stream JSON decode**: $e\n$tagline\n"
                }
```

If the data line belongs to a `Message` (default) event, we accumulate its content into the `Chat`
completion content, whose changes are observed by SwiftUI. The new content will be immediately
displayed on the UI, giving the typewriter effect. If the stream ended prematurely, for example due
to rate limiting, we inform the user. Replace the comment, `//handle Message (default) data line`
with: 
```kotlin
                            // OpenAI's `/v1/chat/completions` API requires that
                            // a serialized JSON object follows the `data:` tag.
                            val openAIResponse = Json.decodeFromString<OpenAIResponse>(tagline)
                            
                            // extract content from choices[0].delta.content.
                            // OpenAI defaults to generating only one completion
                            // choice when the 'n' parameter is not included in
                            // OpenAIRequest.
                            openAIResponse.choices?.firstOrNull()?.delta?.let { delta ->
                                val content = decoratedContent(delta)
                                if (content.isNotEmpty()) {
                                    acc.completion.content.value += content
                                    if (acc.completion.timestamp.isEmpty()) {
                                        openAIResponse.model?.let {
                                            acc.completion.role = "assistant ($it)"
                                        }
                                        val created =
                                            openAIResponse.created
                                                ?: (System.currentTimeMillis() / 1000)
                                        acc.completion.timestamp =
                                            Instant.ofEpochSecond(created).toString()
                                    }
                                }
                            }
                            val finishReason = openAIResponse.choices?.firstOrNull()?.finish_reason
                            if (finishReason == "length" || finishReason == "content_filter") {
                                acc.errMsg.value += "LLM STREAM CUT OFF!"
                                sseEvent = SseEvent.Error
                            }                        
                            
```

Finally, we add a helper function that `processSse()` will use to handle the accumulation of completion
and "reasoning" tokens returned by the LLM. A number of LLMs, mainly DeepSeek and Qwen, return their
streams of "thought" prior to reaching a conclusion. As such, reasoning and completion tokens are not
sent in the same SSE line. The function `decoratedContent()` prioritizes returning completion tokens.
If no completion tokens are present, it checks and returns any reasoning tokens present. Open-weight
model providers put these in the `reasoning_content` field, but open-source LLM runners (inference 
engines) are putting them in the `reasoning` field, current "standard." Since we're displaying reasoning
tokens in the same completion box as the final completion, we "decorate" the block of reasoning tokens
with `<think></think>` fence. Some LLMs may include this fence automatically anyway; in which case you
will see two pairs of them. Here's the `decoratedContent()` function, put it **inside** the `Rein` class:
```kotlin
private fun decoratedContent(delta: Delta): String {
    delta.content?.ifEmpty { null }?.let { content ->
        val result = if (isThinking) "\n\u003C/think\u003E\n\n$content" else content
        isThinking = false
        return result
    }

    if (showThinking) {
        val reason = delta.reasoning_content?.ifEmpty { null }
            ?: delta.reasoning?.ifEmpty { null }

        reason?.let {
            val result = if (isThinking) it else "\u003Cthink\u003E\n$it"
            isThinking = true
            return result
        }
    }

    return ""
}
```

We are done with the `Rein` our agent uses to control and communicate with the harness and the LLM. We
now turn to the UI the user uses to interact with the agent.

## <tt>MainActivity</tt>

Returning to `MainActivity.kt`, delete the composable functions `Greeting()` and
`GreetingPreview()`. Replace your `MainActivity` class definition with the following:
```kotlin
class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()

        setContent {
            MainView()
        }
    }
}
```
> If your call to `Greeting()` is wrapped inside a `*Theme{}` block, you can retain the `*Theme{}` block
and put `MainView()` in it.

As a general rule, a `@Composable` function can only be called by another `@Composable` function. The only exception is `setContent()`, which binds the given composable to an `Activity` as the content view of the `Activity`. It is the only non-composable allowed to call a composable.

<details markdown="1">
  <summary><tt>@Preview</tt> and <tt>LiveEdit</tt></summary>
  
When Android Studio created `MainActivity.kt`, it also put in a `@Preview` block.  As the name implies, the `@Preview` code allows you to preview your composables. The preview **only** renders your composable, it is not an emulator: it won't populate your composable with data. Given the simple, single-page nature of our apps, I found the preview to be of limited use and would just delete or comment out the whole `@Preview` block, which automatically disables the preview and closes the Design (or Split) pane. The video, [Compose Design Tools](https://www.youtube.com/watch?v=exjL2kGPngI), shows you what is possible with `@Preview`. Also check out the [@Preview section](#preview) of the References below.

Android Studio Giraffe and higher supports [`LiveEdit`](https://developer.android.com/develop/ui/compose/tooling/iterative-development) which &ldquo;update composables in emulators and physical devices in real time.&rdquo; While `@Preview` allows you to see your UI design in different themes, locales, and UI element settings but does not actually run the rest of your app, `LiveEdit` updates your actual running app. &ldquo;Live Edit is focused on UI- and UX-related code changes. It doesn't support changes such as method signature updates, adding new methods, or class hierarchy changes.&rdquo;
</details>

## <tt>ConversationView</tt>

We want to display user exchanges with the LLM runner in a conversation view. First we define what
each row of the conversation contains. Go back to your `ChatView.kt` file and add the following composable,
**below** the `Chat` class:
```kotlin
@Composable
fun ChatView(chat: Chat, onTrailingEnd: Boolean) {
    Column(
        horizontalAlignment = if (onTrailingEnd) Alignment.End else Alignment.Start,
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 8.dp)
    ) {
            // chat displayed here
    }
}

```
For each `chat`, we check whether we're displaying the user's message or a response from the LLM.
In the former case, we display the row flushed to the trailing/end edge of the screen, else flushed
to the other edge. The modifier `fillMaxWidth()` forces the `Column` to use the full width of the
screen.

<div class="primer-spec-callout info" markdown="1">

If your locale has a language that reads left to right, `start` is `left`; otherwise, `start` is
`right` (conversely, `end`). Most of the time you would use `start` and `end` to refer to the two
ends of a UI element, reserving `left` and `right` for use with the physical world, e.g., when
giving direction. 
</div>

Below we check if the message is empty. If it's not empty, we first display the model by the
"assistant" (LLM). Then we display the message in a &ldquo;message bubble,&rdquo; followed by the
timestamp on the message. We put these three elements inside a `Column` which arranges its elements
in a vertical stack. Add the following lines **inside** your `Column(){}` block, replacing `// chat
displayed here`: 
```kotlin
        val msg = chat.content
        if (msg.value.isNotEmpty()) {
            Text(
                text = if (onTrailingEnd) "" else chat.role,
                style = MaterialTheme.typography.labelLarge,
                color = PurpleGrey40,
                modifier = Modifier
                    .padding(start = 4.dp)
            )
        
            Text(
                text = msg.value,
                style = MaterialTheme.typography.bodyLarge,
                modifier = Modifier
                    .shadow(2.dp, shape = RoundedCornerShape(20.dp))
                    .background(if (onTrailingEnd) Chartreuse else HeavenWhite)
                    .padding(12.dp)
                    .widthIn(min = 50.dp, max = 350.dp)
            )
        
            Text(
                text = chat.timestamp,
                color = Color.Gray,
                style = MaterialTheme.typography.labelSmall,
                modifier = Modifier
                    .padding(top = 4.dp, start = 8.dp)
            )
        }
      
```
Hover over the red elements and import any missing classes. Usually the first choice with `compose`
in its package name is the right one.

<details markdown="1">
  <summary>&ldquo;dp&rdquo;, &ldquo;px&rdquo;, &ldquo;sp&rdquo;</summary>

Aside from different screen sizes, different Android devices also have different screen densities,
i.e., the number of pixels per inch. To ensure UI elements have more-or-less uniform sizes on screens
with different densities, Google recommends that sizes be expressed in terms of device-independent
pixels (**dp**) which are then displayed using more or less pixels (**px**) depending on screen
density (see also [*Cracking Android Screen
Sizes*](https://betterprogramming.pub/cracking-android-screen-sizes-88228822-98b28d23260c) and
[*Designing for Multiple Screen Densisites on
Android*](https://blog.prototypr.io/designing-for-multiple-screen-densities-on-android-5fba8afe7ead)).

Text sizes are measured in **sp** (scale-independent-pixel) unit, which specifies font sizes
relative to the user's font-size preference---to assist visually-impaired users. 
</details>

<div class="primer-spec-callout info" markdown="1">

You can hover over a composable (e.g., `Column`, `Text`, or `Scaffold`) to bring up a menu of
possible actions on it. 
</div>

<details markdown="1">
  <summary>DSL</summary>

Notice how type inference and the use of trailing lambda make `Row`, `Column`, `Text`, etc. look and
act like keywords of a programming language, separate from Kotlin. Thus Compose is considered a
&ldquo;domain-specific language (DSL),&rdquo; the &ldquo;domain&rdquo; in this case being UI
description. 
</details>

Now that we have a description of each row, we can put the rows in a list.  Put the
following composable in your `ChatView.kt` file, **outside** the `ChatView` composable:
```kotlin
@Composable
fun ConversationView(modifier: Modifier, listScroll: LazyListState) {
    val vm: AppViewModel = viewModel()

    LazyColumn(
        modifier = modifier,
        verticalArrangement = Arrangement.spacedBy(12.dp),
        state = listScroll,
    ) {
        // import androidx.compose.foundation.lazy.items
        items(items = vm.conversation, key = { it.id as Any }) {
            ChatView(it, it.role == "user")
        }
    }
}
```
The variable `listScroll` is used to scroll the list programmatically. Here we're simply assigning
the provided `LazyListState` to the `LazyColumn`. We will use it in `SubmitButton` later to scroll
the list programmatically.

For each element in the `conversation` array, `ChatView` constructs and returns a composable, which
`LazyColumn` then displays. `LazyColumn` only loads array elements that are visible on screen. The
function `items()` recomposes an item iff the `key` of that item has changed---for example, if a
row's `chat.id` has not changed, the row will not be recomposed even if it gets moved around the
array. Without `id`, each row will be recomposed if it moves up or down in the array even if the
content of the row hasn't changed.

Recall that the `conversation` array is a `MutableStateList`. When a composable accesses
`conversation`, Compose automatically subscribes the composable to the `conversation` property so
that the composable can be automatically recomposed whenever `conversation` is modified.
`ConversationView` helps `ChatView` determine which edge of the screen to display a `chat` by
comparing the `role` property of the `chat.message` against the string `"user"`.

## <tt>SubmitButton</tt>

`SubmitButton` sends each user's prompt to the back end and receives the LLM's completion. Create
another new Kotlin File, name it `MainView.kt`, and put the following code in it:
```kotlin
@Composable
fun SubmitButton(listScroll: LazyListState) {
    val vm: AppViewModel = viewModel()

    var isSending by retain { mutableStateOf(false) }
    // `by` property delegation needs to import `setValue`
    // and `getValue` separately, so do import twice
    // If Android Studio doesn't give you any import option, wait
    // a few minutes, usually it will then find the imports.

    IconButton(
        onClick = {
            isSending = true
            
            val chat = Chat(content = 
                mutableStateOf(vm.message.text.toString())
            )
            vm.conversation.add(chat)
            
            // pass chat to harness in an array of `messages`
            // but kotlin serialization cannot serialize MutableState
            // so must manually convert Chat.content.value to Message.content
            val messages = listOf(Message(chat.role, chat.content.value))

            // prepare completion placeholder
            val completion = Chat(role = "assistant",
                    content = mutableStateOf(""), timestamp = "") // placeholder for assistant's streaming completion
            vm.conversation.add(completion)

            vm.viewModelScope.launch(Dispatchers.IO) {
                vm.rein.llmPrompt(messages, completion, vm.errMsg)
                
                // continuation code
                
            }
        },
        // modifiers
        
    ) {
        // icons

    }
}

```
When the button is clicked, we set `isSending` to `true` and add the user prompt to `conversation`
array. We want each arriving stream element to be displayed right away. To hold the response stream,
we create a placeholder `completion: Chat` and append it also to the `conversation` array. Then we
call `llmPrompt()`, passing it the user prompt. Compose will later reactively display the updated
`conversation` array. The function `llmPrompt()` expects the user prompt to be put in an array of
`messages`. We launch `llmPrompt()` using `vm.viewModelScope` so that our network operations
survive the composable and `Activity` lifecycles, which got terminated when you change the
orientation of your device, for example.

<details markdown="1">
  <summary><tt>remember</tt> and <tt>retain</tt></summary>

As previously discussed, to make a variable observable, we give it a `MutableState` type using
`mutableStateOf()` or `mutableStateListOf()`. A composable that accesses an observable variable
**automatically** subscribes to it. You don't need to use `remember()` to subscribe to a published
variable. Use `remember()` only if you want to retain states declared in composables **across
recompositions**. This is normally used for view-logic states.

Other than recomposition, states in a composable can also be destroyed by events impacting the
`Activity` lifecycle, such as device-orientation change. To save composable states across changes in
orientation, we use the new [`retain()` Compose API](https://medium.com/@kemal_codes/understanding-the-retain-api-a-new-way-to-persist-state-in-jetpack-compose-baf436652ee8).

There's also the more established `rememberSaveable()` Compose API that serializes states and stores
them to Android OS memory whenever the app is moved to the background. This allows developers to (1)
opt to retain states when switching between screens of a bottom navigation tab and (2) manually
restore states when the app restarts after being evicted by the system due to low available memory.

States in a singleton `object` and in `ViewModel`s are not destroyed across recompositions, nor when
switching between screens of a bottom navigation tab. `ViewModel`s can be explicitly saved and restored
using `SavedStateHandle` to survive process death.

There are three ways we can use `remember()`:
1. Directly assign a remembered mutable state to a variable:
```kotlin
val message = remember { mutableStateOf("A message") } // type: MutableState<String>
```
the variable will then be of type `MutableState<T>`. To modify the value
stored in the variable, we modify its `value` property, e.g., `message.value = "Another message"`. This method is required to specify `MutableState<T>` as
a function or (data)class parameter.

2. Use property delegation (`by`):
```kotlin
val message by remember { mutableStateOf("A message") } // type: String
```
we [implicitly cast the state object as an object of type `T` in 
Compose](https://developer.android.com/jetpack/compose/state), which makes
working with the variable more convenient, e.g., we can directly assign a 
literal value of type `T` (`String` in this case) to the variable. This is 
the most convenient method when it is applicable.

3. Or destructure the remembered state into its getter and setter:
```kotlin
val (message, setMessage) = remember { mutableStateOf("A message") }
```
The getter (`message`) is then used to read the state and its setter (`setMessage`) to set the
state. When used with the legacy version of `TextField()`, its `value` parameter will be assigned the
getter, `message`, and its `onValueChange` parameter assigned the setter, `setMessage`. Note that
destructured `message` is not updated (it's a `val`) when `setMessage` is called. If the assignment
is inside a composable function, `message` is re-initialized during recomposition so it *looks like*
it is updated. 
</details>

Upon returning from `llmPrompt()`, we reset `vm.message` and `isSending`. Then we scroll the display
to the bottom of the displayed `conversation` using `animateScrollToItem`. Since
`animateScrollToItem()` updates the UI, we must ensure that it runs on the main thread. Add the
following code **inside** the `launch {}` block, replacing the comment `// continuation code`:
```kotlin
                withContext(AndroidUiDispatcher.Main) {
                    // cleanup
                    vm.message.clearText()
                    isSending = false
                    listScroll.animateScrollToItem(vm.conversation.size)
                }
                
```
To disable the button if `isSending`  is `true` or if there's no message to send,
add the following modifiers to `IconButton` by replacing the comment `// modifiers`: 
```kotlin
        modifier = Modifier
            .size(55.dp)
            .background(if (vm.message.text.isEmpty()) NavyLight else Navy,
                shape = CircleShape),
        enabled = !(isSending || vm.message.text.isEmpty()),
      
```
For the icon itself, we provide two options: one to show a &ldquo;loading&rdquo; view if we're
waiting for a response from the LLM (`isSending` is `true`) and one to show a &ldquo;paperplane&rdquo;
submit icon otherwise. Add the following code as `IconButton`'s `content` parameter, replacing the
comment `// icons`: 
```kotlin
        if (isSending) {
            CircularProgressIndicator(
                color = Gray88,
                strokeWidth = 4.dp,
                modifier = Modifier.size(24.dp)
            )
        } else {
            Icon(
                Icons.AutoMirrored.Filled.Send,
                contentDescription = stringResource(R.string.send),
                tint = if (vm.message.text.isEmpty()) MaizeLight else Maize,
                modifier = Modifier.size(28.dp)
            )
        }
      
```
Again, hover over the red elements and import any missing classes. Usually the first choice with
`compose` in its package name is the right one. For `Instant`, you need to import
`java.time.Instant` instead of `kotlin.time.Instant`. Property delegation using `by` requires import
of `androidx.compose.runtime.setValue` and `androidx.compose.runtime.getValue` as two separate
import actions, so you'd need to hover over `by` and do the import twice.

## <tt>MainView</tt>

We now have all the pieces we need to build our `MainView`.  Add to your
`MainView.kt`, **outside** the `SubmitButton`:
```kotlin
@Composable
fun MainView() {
    val vm: AppViewModel = viewModel()

    val layoutDirection = LocalLayoutDirection.current
    val listScroll = rememberLazyListState()
    val focus = LocalFocusManager.current

    Scaffold(
        topBar = {
            TopAppBar(
                title = {
                    Text(
                        text = stringResource(R.string.app_name),
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.fillMaxWidth(),
                        textAlign = TextAlign.Center
                    )
                },
                colors = TopAppBarDefaults.topAppBarColors(WhiteSmoke),
            )
        },
        // tap background to dismiss keyboard
    ) {
        // describe the content
    }
}
```
We initialize a `LazyListState` that we will pass to `ConversationView` to control the scrolling of
the `LazyColumn` it instantiates. The scrolling itself is done in `SubmitButton`.

`Scaffold` is a composable that implements the basic Material Design visual layout structure,
providing slots for the most common top-level components such as topbar, floating action button, and
others. By using `Scaffold`, we ensure the proper positioning of these components and that they
interoperate smoothly. `Scaffold` and `TopAppBar` are examples of layout composables that follow the
[slot-based layout, a.k.a. Slot
API](https://developer.android.com/jetpack/compose/layout#slot-based-layouts) pattern of Compose. In
our case, we add a `TopAppBar` that consists of only a textbox containing the string `llmPrompt`.

<details markdown="1">
  <summary>Why topBar = { TopBar() }?</summary>

The `topBar` parameter of `Scaffold` takes as an argument a composable with zero parameters and `Unit`
return value. In Kotlin, a function is not a reference, to assign the composable function
`TopAppBar()` to `topBar`, we must wrap it in a parameterless lambda returning a `Unit` value, which
we did above. 
</details>

When the user taps anywhere on the screen other than the `TextField` below, we want to dismiss the
soft keyboard. Replace `// tap background to dismiss keyboard` with: 
```kotlin
        modifier = Modifier
            .pointerInput(Unit) {
                detectTapGestures { focus.clearFocus() }
            }
          
```

`Scaffold`'s last parameter, `content`, also takes a composable as argument. Since it is the last
argument, we have presented it as a trailing lambda in the above. We'll show the `conversation`
here. Replace `// describe the content` with the following code: 
```kotlin
        Column(
            modifier = Modifier
                .fillMaxSize()
                .imePadding()
                .padding(
                    it.calculateStartPadding(layoutDirection),
                    it.calculateTopPadding(),
                    it.calculateEndPadding(layoutDirection),
                )
                .background(color = WhiteSmoke),
        ) {
            ConversationView(modifier = Modifier.weight(1f), listScroll)
            
            // prompt input and submit
        }
      
```
The modifier `imePadding()` causes the `Column` to not vertically extend behind the soft keyboard.
The `padding()` modifier sets padding according to the safe area of the screen, but let the bottom
padding extend to the edge of the screen. Then `MainView` puts the `ConversationView` at the top of
its column.

Below `ConversationView`, we now put a text box, where the user can enter their LLM prompt, and the
`SubmitButton`. We put this text box and button inside a `Row`. Elements in a `Row` are displayed
side by side horizontally. Replace `// prompt input and submit` with: 
```kotlin
            Row(horizontalArrangement = Arrangement.SpaceEvenly,
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .fillMaxWidth(1f)
                    .imePadding()
                    .background(color = WhiteSmoke)
                    .padding(top = 4.dp, start = 20.dp, end = 20.dp, bottom = 40.dp)
            ) {
                OutlinedTextField(
                    state = vm.message,
                    placeholder = {
                        Text(text = vm.instruction, color = Color.Gray)
                    },
                    shape = RoundedCornerShape(40.dp),
                    modifier = Modifier
                        .weight(1f)
                        .padding(end = 12.dp),
                    textStyle = LocalTextStyle.current.copy(fontSize = 18.sp),
                    colors = TextFieldDefaults.colors(
                        unfocusedContainerColor = HeavenWhite,
                        focusedContainerColor = HeavenWhite,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent
                    ),
                    lineLimits = TextFieldLineLimits.MultiLine(1, 6),
                )
                SubmitButton(listScroll)
            }

            // show error
          
```
`OutlinedTextField` can modify `vm.message` as if it were passed by reference. We also give
`vm.instruction` to `OutlinedTextField`, which will be shown as a &ldquo;background&rdquo; text that
automatically goes away when the user starts typing. We also pass `listScroll` to `SubmitButton` so
that it can programmatically scroll the screen to the last item it added to the `conversation` array.

Before we leave `MainView`, we check whether `vm.errMsg` is empty. If it's not empty, we show an
alert dialog with the content of `vm.errMsg` as the error message. Replace `// show error` with:
```kotlin
            if (vm.errMsg.value.isNotEmpty()) {
                AlertDialog(
                    modifier = Modifier
                        .shadow(0.dp, shape = RoundedCornerShape(20.dp))
                        .padding(12.dp)
                        .widthIn(min = 30.dp, max = 300.dp),
                    onDismissRequest = {
                        vm.errMsg.value = ""
                    },
                    title = {
                        Text(
                            "LLM Error",
                            fontWeight = FontWeight.Bold
                        )
                    },                    
                    text = {
                        Text(
                            vm.errMsg.value,
                            fontSize = 20.sp,
                            lineHeight = 24.sp,
                            letterSpacing = 0.5.sp
                        )
                    },
                    confirmButton = {
                        TextButton(onClick = {
                            vm.errMsg.value = ""
                        }) {
                            Text(
                                "OK",
                                fontSize = 28.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                    },                    
                )
            }
          
```
Again, hover over the red elements and import any missing classes. Usually the first choice with `compose` in its package name is the right one.

Congratulations!  You're done with the front end! (Don't forget to [work on the back end!](#completing-the-back-end))

# Run and test to verify and debug

You should now be able to run your front end against the provided back end on `mada.eecs.umich.edu`.

If you're not familiar with how to run and test your code, please review the
instructions in the [Getting Started with Android Development](getting-started-android#running-and-debugging).

# Completing the back end

Once you're satisfied that your front end is working correctly, follow the back-end spec to build
your own back end:

- [lllmprompt Back End](llmprompt-backend)

With your back end completed, return here to prepare your front end to connect to your back end via
HTTP/2 with HTTPS.

# Installing your self-signed certificate

Download a copy of your `harnessd.crt` to the `/YOUR:TUTORIALS/` folder on your laptop. Enter the
following commands: 
```console
laptop$ cd /YOUR:TUTORIALS/
laptop$ scp -i agentic.pem ubuntu@YOUR_SERVER_IP:agentic/harnessd.crt harnessd.crt
```

Install `harnessd.crt` onto your Android: download `harnessd.crt` from your laptop onto your emulator or device:

- If you don't see your device mirrored on Android Studio, [connect it to Android Studio for USB
  debugging](https://reactive.eecs.umich.edu/asns/getting-started-android#on-device), then turn on
  device mirroring by selecting `File/Android Studio > GitSettings > Tools > Device Mirroring` and
  checking `Enable mirroring of physical Android device`. To view the mirrored device, select `View > Tool Windows > Running Devices`.

- With your emulator or mirrored device visible in your Android Studio, drag `harnessd.crt` on your
  laptop and drop it on the home screen of the emulator or mirrored device.
  > Alternatively, you could also email `harnessd.crt` to yourself, then on the device/emulator,
    view your email and tap the attached `harnessd.crt`.

Go to `Settings > Security & privacy > More security settings > Encryption & credentials > Install a certificate > CA certificate`. On the lower left corner click `INSTALL ANYWAY` if you get a pop-up saying "Your data won't be private." Click on your `harnessd.crt` to install.

You can verify that your certificate is installed by clicking the back arrow in the top left corner and then clicking into `User credentials`. Make sure that the IP address following `cn=` is `YOUR_SERVER_IP`.

To test the installation, launch a web browser on the emulator or device and access your server at 
`https://YOUR_SERVER_IP/` (you'd have to enable your `/` API to do this test). 

## Preparing `Agent`

Next, we need to tell your app to trust the self-signed certificate. 

On the left pane in Android Studio, right click the `xml` folder in `/app/res/`, choose `New > File` in the drop-down menu. Name the new XML file `network_security_config.xml` and put the following content in the file:

```xml
<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
    <domain-config>
        <!--                            👇👇👇👇👇👇👇👇👇 -->
        <domain includeSubdomains="true">YOUR_SERVER_IP</domain>
        <trust-anchors>
            <certificates src="user"/>
        </trust-anchors>
     </domain-config>
</network-security-config>
```

<div class="primer-spec-callout danger" markdown="1">

**WARNING**: be sure to limit the use of the self-signed certificate to your back-end server IP as
shown above. In particular use `<domain-config>` instead of the `<base-config>` tag because the
latter will cause your app to try and fail to apply the self-signed certificate with other services,
such as Google Maps. 
</div>

Add the following line that accounts for the new file to your `AndroidManifest.xml`, above the
existing `android:theme` line:

```xml
<application
    <!-- ... other items -->
    android:networkSecurityConfig="@xml/network_security_config"
    android:theme="@style/Theme.Agent">
```

Finally, change the `harness` property of your `Rein` instantiation in `MainActivity.kt` from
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
your submission, you will get ZERO points, and you will have problems getting started on subsequent
tutorials. There could be other files or folders in your local folder not listed below, don't delete
them. As long as you have installed the course `.gitignore` as per the instructions in [Preparing
GitHub for Reactive Tutorials and
Projects](https://reactive.eecs.umich.edu/asns/getting-started-github), only files needed for
grading will be pushed to GitHub.

```
YOUR:TUTORIALS
    |-- harnessd
    |-- harnessd.crt  
    |-- Agent
        |-- app
        |-- gradle
```

<div class="primer-spec-callout danger exclamation" markdown="1">

Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and
build and run your submission to make sure that it works. You will get ZERO points if your tutorial
doesn't open, build, or run. Confirm also that your `AGENTS.md` or `CLAUDE.md` has been submitted if
you've used an AI coding agent in completing the project and don't forget to add the [Honor Code Pledge](llmprompt#academic-integrity-citation) to your `README.md` file.

**IMPORTANT:** If you work in a team, put the names and uniqnames of all members in your repo's
`README.md` so that we'd know (click the pencil icon at the upper right corner of the `README.md`
box on your git repo to edit). Otherwise, we could mistakenly think that you were cheating and
accidentally report you to the Honor Council, which would be a hassle to undo.

Invite `eecsreactive@umich.edu` to your GitHub repo. Enter your uniqname (and that of your team
mates') and the link to your GitHub repo on the [Tutorial and Project Links
sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing).
The request for teaming information is redundant by design. 
</div>

# References

## Dev
- [Android Studio](https://developer.android.com/studio/index.html)
- [Gradle](https://gradle.org): build tool and dependency manager for Android
- [The Android SDK Version Trinity](https://medium.com/@sivavishnu0705/749b6a1f30cc?sk=794ea4d663eb29ef175a27c9e51649fe)
<!-- [Picking your compileSdk~~Version~~, minSdk~~Version~~, and targetSdk~~Version~~](https://medium.com/androiddevelopers/picking-your-compilesdkversion-minsdkversion-targetsdkversion-a098a0341ebd)
    - [Android minSDK~~Version~~, targetSdk~~Version~~, compileSdk~~Version~~](https://stackoverflow.com/a/47269079) -->
    - [API Levels Table](https://developer.android.com/guide/topics/manifest/uses-sdk-element.html?utm_campaign=adp_series_sdkversion_010616&utm_source=medium&utm_medium=blog#ApiLevels)
    - [SDK Extensions](https://developer.android.com/guide/sdk-extensions)
- [Google Play developer account](https://support.google.com/googleplay/android-developer/answer/6112435?hl=en)
- [GooglePlay's Testing Tracks](https://developer.android.com/distribute/best-practices/launch/test-tracks)
- [Publishing app to Play Store](https://developer.android.com/studio/publish/index.html)

### OkHttp3
- [okhttp3](https://square.github.io/okhttp/4.x/okhttp/okhttp3/)
- [How does OkHttp get Json string?](https://stackoverflow.com/a/29680883/)
- [Android Http Requests in Kotlin with OkHttp](https://medium.com/@rohan.s.jahagirdar/android-http-requests-in-kotlin-with-okhttp-5525f879b9e5)
- [OkHttp3 Response](https://square.github.io/okhttp/3.x/okhttp/okhttp3/Response.html#isSuccessful--)
- [OkHttp3 ResponseBody](https://square.github.io/okhttp/3.x/okhttp/okhttp3/ResponseBody.html)
- [OkHttp3 executeAsync \[nonJvm\]](http://okhttp.foofun.cn/4.x/okhttp/okhttp3/-call/execute-async/)

### SSE
- [Using server-sent events](https://html.spec.whatwg.org/multipage/server-sent-events.html)

## Jetpack Compose Concepts
- [Understanding Jetpack Compose](https://medium.com/androiddevelopers/understanding-jetpack-compose-part-1-of-2-ca316fe39050)
- [Thinking in Compose](https://developer.android.com/jetpack/compose/mental-model)
- [Architecting your Compose UI](https://developer.android.com/jetpack/compose/architecture)
- [Layouts in Compose](https://developer.android.com/jetpack/compose/layout)
- [Slot API](https://developer.android.com/jetpack/compose/layout#slot-based-layouts)
- [Lists](https://developer.android.com/jetpack/compose/lists)
- [State and Jetpack Compose](https://developer.android.com/jetpack/compose/state)
- [Observer vs Pub-Sub pattern](https://hackernoon.com/observer-vs-pub-sub-pattern-50d3b27f838c)
- [Navigating with Compose](https://developer.android.com/jetpack/compose/navigation)
- [Get started with Jetpack Compose](https://developer.android.com/jetpack/compose/documentation)
- [Compose tooling](https://developer.android.com/jetpack/compose/tooling)
- [Material Components and layout](https://developer.android.com/jetpack/compose/layouts/material)

## Tutorial Pathways
- [Jetpack Compose](https://developer.android.com/courses/pathways/compose)

## Documentations
- [Use Android Studio with Jetpack Compose](https://developer.android.com/jetpack/compose/setup)
- [androidx.compose](https://developer.android.com/jetpack/androidx/releases/compose)
- [Scaffold](https://developer.android.com/reference/kotlin/androidx/compose/material/package-summary#Scaffold(androidx.compose.ui.Modifier,androidx.compose.material.ScaffoldState,kotlin.Function0,kotlin.Function0,kotlin.Function1,kotlin.Function0,androidx.compose.material.FabPosition,kotlin.Boolean,kotlin.Function1,kotlin.Boolean,androidx.compose.ui.graphics.Shape,androidx.compose.ui.unit.Dp,androidx.compose.ui.graphics.Color,androidx.compose.ui.graphics.Color,androidx.compose.ui.graphics.Color,androidx.compose.ui.graphics.Color,androidx.compose.ui.graphics.Color,kotlin.Function1))
- [Column](https://developer.android.com/reference/kotlin/androidx/compose/foundation/layout/package-summary#Column(androidx.compose.ui.Modifier,androidx.compose.foundation.layout.Arrangement.Vertical,androidx.compose.ui.Alignment.Horizontal,kotlin.Function1))
- [LazyColumn](https://developer.android.com/reference/kotlin/androidx/compose/foundation/lazy/package-summary.html#LazyColumn(androidx.compose.ui.Modifier,%20androidx.compose.foundation.lazy.LazyListState,%20androidx.compose.foundation.layout.PaddingValues,%20kotlin.Boolean,%20androidx.compose.foundation.layout.Arrangement.Vertical,%20androidx.compose.ui.Alignment.Horizontal,%20androidx.compose.foundation.gestures.FlingBehavior,%20kotlin.Function1))
- [Button](https://developer.android.com/reference/kotlin/androidx/compose/material/package-summary#Button(kotlin.Function0,androidx.compose.ui.Modifier,kotlin.Boolean,androidx.compose.foundation.interaction.MutableInteractionSource,androidx.compose.material.ButtonElevation,androidx.compose.ui.graphics.Shape,androidx.compose.foundation.BorderStroke,androidx.compose.material.ButtonColors,androidx.compose.foundation.layout.PaddingValues,kotlin.Function1))
- [MutableState](https://developer.android.com/reference/kotlin/androidx/compose/runtime/MutableState)
- [mutableStateOf()](https://developer.android.com/reference/kotlin/androidx/compose/runtime/package-summary#mutableStateOf(kotlin.Any,androidx.compose.runtime.SnapshotMutationPolicy))
- [mutableStateListOf()](https://developer.android.com/reference/kotlin/androidx/compose/runtime/package-summary#mutableStateListOf())
- [remember](https://developer.android.com/reference/kotlin/androidx/compose/runtime/package-summary#remember(kotlin.Any,kotlin.Any,kotlin.Function0))
- [retain](https://medium.com/@kemal_codes/understanding-the-retain-api-a-new-way-to-persist-state-in-jetpack-compose-baf436652ee8)
- [rememberSaveable](https://developer.android.com/reference/kotlin/androidx/compose/runtime/saveable/package-summary#rememberSaveable(kotlin.Array,androidx.compose.runtime.saveable.Saver,kotlin.String,kotlin.Function0))

# 3rd-party articles on Jetpack Compose

<div class="primer-spec-callout warning" markdown="1">

Depending on date of publication, Compose APIs used in 3rd-party articles may have been deprecated or their signatures may have changed.  Always consult the authoritative official [documentation and change logs](https://developer.android.com/jetpack/androidx/releases/compose) for the most up to date version.
</div>

## Screen sizes and densities
- [How to Find Device Metrics for Any Screen](https://material.io/blog/device-metrics)
- [Designing for multiple screen densities on Android](https://blog.prototypr.io/designing-for-multiple-screen-densities-on-android-5fba8afe7ead)
- [DP vs SP vs DPI vs PX in Android](https://sagar0-0.medium.com/dp-vs-sp-vs-dpi-vs-px-in-android-63cf1ac98f82)
    - [Difference Between dp, dip, sp, px, in, mm, pt in Android](https://javapapers.com/android/difference-between-dp-dip-sp-px-in-mm-pt-in-android/)
  - [How to convert DP, PX, SP among each other?](https://stackoverflow.com/a/29665208/)
  - [Querying dp conversion factor](https://stackoverflow.com/a/6656774/)
- [Screen sizes and densities market distribution](https://developer.android.com/about/dashboards)
- [Screen compatibility overview](https://developer.android.com/guide/practices/screens_support.html)

## Layout and Components
- [Scaffold Widgets Template](https://github.com/AliAzaz/PracticeComposeExamples/tree/ScaffoldItemsViewTemplate)
- [TopAppBar](https://medium.com/google-developer-experts/exploring-jetpack-compose-topappbar-c8b79893be34)

### ViewModel
- [Compose and ViewModel](https://developer.android.com/jetpack/compose/libraries#viewmodel)
- [Composable-scoped ViewModel](https://proandroiddev.com/composable-scoped-viewmodel-an-interesting-experiment-b982b86d84cd)

### ConstraintLayout and Compose
- [ConstraintLayout in Jetpack Compose](https://samirshaikh28.medium.com/constraintlayout-in-jetpack-compose-9ce49fba5fd)
- [Explore Constraint Layout on Jetpack Compose](https://veroanggra.medium.com/explore-constraint-layout-on-jetpack-compose-bb45e489b07)

## LiveEdit and @Preview
- [Deep dive into Live Edit for Jetpack Compose UI](https://android-developers.googleblog.com/2023/07/deep-dive-into-live-edit-for-jetpack-compose-ui.html)
- [Iterative code development](https://developer.android.com/jetpack/compose/tooling/iterative-development)
- [Composable Preview](https://developer.android.com/jetpack/compose/tooling/studio#preview)
- [Jetpack Compose and Composable Preview](https://betterprogramming.pub/jetpack-compose-and-composable-preview-5ebca43ff912)
- [Jetpack Compose Preview like a pro](https://medium.com/mutualmobile/jetpack-compose-preview-like-a-pro-780a7cda52df)
- [The power of @Preview](https://proandroiddev.com/first-steps-in-jetpack-compose-part-1-the-power-of-preview-9be6c2967f21)

## Themes and Styles
- [Setting up Themes](https://mjmanaog.medium.com/jetpack-compose-week-3-androiddevchallenge-part-1-setting-up-themes-f3ebd0513439)
- [How to create a truly custom theme in Jetpack Compose](https://dmytroshuba.com/blog/how-to-create-a-custom-theme-in-jetpack-compose/)
- [Surfaces](https://material.io/design/environment/surfaces.html)
- [Sample Code with Surface](https://medium.com/swlh/jetpack-compose-what-why-and-a-sample-code-9a24f64dda8a)
- [Material Design Color System](https://material.io/design/color/the-color-system.html) scroll all the way down until you get to the &ldquo;2014 Material Design color palettes&rdquo;
- [Access default icon in SDK](https://stackoverflow.com/a/35121283/)
- [Material Design Icons](https://fonts.google.com/icons?selected=Material+Icons)
- [Material Design Icons Guide](https://developers.google.com/fonts/docs/material_icons)
- [Add multi-density vector graphics](https://developer.android.com/studio/write/vector-asset-studio)
  - [updated](https://stackoverflow.com/a/51996612/)

# Appendix: [imports](llmtools-imports)

<hr>
Prepared by Alex Wu, Tiberiu Vilcu, Nowrin Mohamed, Chenglin Li, Xin Jie 'Joyce' Liu, Ryan Chen, and Sugih Jamin | Last updated: September 28th, 2026
