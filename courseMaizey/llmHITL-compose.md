---
layout: spec
---
# Tutorial: llmHITL Compose

### [Cover Page](llmHITL)

Biometric check can be **simulated** on the Android emulator, but access to a physical device with
biometric sensor (fingerprint or facial recognition) will give much more satisfying experience.

# Preparing your GitHub repo

Assuming you are starting the tutorial on the front end, follow the
[Track 2: Part 1](getting-started-github#part-1-start-on-the-macoswsl-laptop-frontend) instructions 
of the Git repo branching guide to set up your `llmHITL` (`<NEW_ASSIGNMENT_BRANCH>`)
tutorial off the `llmTools` (`<BASELINE_TAG>`) tutorial.

# Creating Google OAuth Client

Recall that our human-in-the-loop [authorization flow](llmHITL#authorization-flow) requires Google
Sign-in to obtain an authorization ticket. To use Google Sign-in, we first need to install the
Google Sign-in SDK. The following instructions are largely based on [Authenticate users with Sign in
with
Google](https://developer.android.com/identity/sign-in/credential-manager-siwg#declare-dependencies)
and [Set up your Google APIs console
project](https://developers.google.com/identity/sign-in/ios/start-integrating#get_an_oauth_client_id),
simplified and elaborated upon.

## Dependencies

In your app (Module) build file, add the following dependencies:
```gradle
    dependencies {
        // ...
        implementation("androidx.credentials:credentials:1.6.0")
        implementation("androidx.credentials:credentials-play-services-auth:1.6.0")
        implementation("com.google.android.libraries.identity.googleid:googleid:1.2.1")
        implementation("androidx.biometric:biometric:1.4.0-alpha07")
        implementation("androidx.appcompat:appcompat:1.8.0")
        implementation("androidx.datastore:datastore-preferences:1.2.1")
    }
```
and tap on `Sync Now` on the Gradle menu strip that shows up at the top of the editor screen.

## Creating an OAuth client ID

Go to this link: [Set up your Google APIs console
project](https://developers.google.com/identity/sign-in/ios/start-integrating#get_an_oauth_client_id).
Click on the big blue [Create an OAuth client
ID](https://developers.google.com/identity/sign-in/ios/start-integrating#get_an_oauth_client_id)
button. If you're not signed in to Google, you'll be prompted to sign in. You will need a `gmail`
account, not your `umich` email address, to create an OAuth client ID. Once you've signed in, click
the `Create an OAuth client ID` button again.

> The link is for iOS, but it works as well for Android. The Android page is now overly complicated
  with manual steps, full of legalese. We'll use the iOS page instead. You just need to get to
  [Create an OAuth client
  ID](https://developers.google.com/identity/sign-in/ios/start-integrating#get_an_oauth_client_id)
  button on the page, you can ignore the rest of the page.

1. Click the big blue `Create an OAuth client ID` button
2. On the `Configure a project for Google Sign-In`, enter your project name, 
   for example, `Agent`.
4. Click `Next` and when prompted to `Configure your OAuth client`
   enter your project name yet again.
5. The next step is "Where are you calling from?". Choose `Android`.
6. This will prompt for a `Package name`. Open your app build file and search 
   for `applicationID`, for example:
   ```gradle
    defaultConfig {
        applicationId "edu.umich.DUMMY_UNIQNAME.Agent"
        // . . .
    }
   ```
   replace `DUMMY_UNIQNAME` will be your uniqname. Copy and paste your `applicationId`. The
   `applicationId` of your Android Studio project must match EXACTLY the package name used in the
   Google API Console, **including any capitalization in the package name**.

7. You also need to enter the `SHA-1 signing certificate`. To get your 
   certificate, on your laptop enter:

   MacOS on Terminal:
   ```bash
   laptop$ keytool -v -list -keystore ~/.android/debug.keystore -alias androiddebugkey -storepass android -keypass android
   ```

   Windows on PowerShell:
   ```powershell
   PS laptop> keytool -v -list -keystore ~\.android\debug.keystore -alias androiddebugkey -storepass android -keypass android
   ```
   <div class="primer-spec-callout info" markdown="1">
   <details markdown="1">
     <summary>Don't have keytool or Java Runtime?</summary>

   On macOS, if `keytool` complains that operation couldn't be completed because it is unable to locate a Java Runtime, download and install it from `www.java.com`.

   To install `keytool` on Windows natively, you can follow the instructions on ["How to fix `keytool` is not recognized as an internal or external command"](https://codewithandrea.com/articles/keytool-command-not-found-how-to-fix-windows-macos/) [thanks to K. Kovalchuk F21].

   If you're using WSL as terminal but run Android Studio as a Windows application, instead of a Linux application, point `keytool` to `/mnt/c/users/YOUR_WINDOWS_USERNAME/.android/debug.keystore`.

   If you're running Linux and don't have `keytool` installed, you can install it with [thanks to D. Wegsman F21]:
   ```bash
   laptop$ sudo apt install openjdk-17-jre-headless
   ```
   </details>
   </div>

   You should see amongst the output, three lines that start like this:
   ```bash
   Certificate fingerprints:
            SHA1: XX:XX:XX:...:XX
            SHA256: YY:YY:YY:...:YY
   ```
   Cut and paste the SHA1 certificate to the Google API Console. Click `CREATE`.

8. Copy your `Client ID` (of `Web client`) to the clipboard and add it to your 
   `/app/res/values/strings.xml`, replacing `YOUR_WEB_CLIENT_ID` below with your 
   actual client ID:
   ```xml
   <resources>
       ...
       <string name="clientID">YOUR_WEB_CLIENT_ID</string>
   </resources>
   ```

   <div class="primer-spec-callout danger" markdown="1">

   The `credentials.json` you downloaded above contains your Google **Web** client ID.  You MUST use this client ID in your app. On your Google API Console, the client ID should be the one listed with `Web client (Auto-created for Google Sign-in)`, **not** with `OAuth client` ([screenshot](https://reactive.eecs.umich.edu/img/Signin/Android/OAuthvsWebclient.png)).
   </div>

And that's all you need to obtain a Google OAuth client ID.

We'll tackle integrating Google Sign-In with your agent as two separate tasks:
1. to use Google Sign-In to obtain an authorization `ticket`,
2. to use Android `Preference DataStore` to store the encrypted `ticket`, with the cryptographic
   operations done in `Android KeyStore`, biometrically guarded.

# Obtaining authorization <code>ticket</code>

## <code>Ticket</code>

Create a new Kotlin source file called `Ticket.kt`. We store the authorization `ticket` 
obtained from the `harnessd` back end in a **singleton** called `Ticket` object:
```kotlin
object Ticket {
    var creator = ""
    var expiration = Instant.EPOCH         // import java.time.Instant
    var ticket: String? = null
        get() {
            return if (Instant.now() > expiration.minusSeconds(3)) {
                null
            } else {
                field
            }
        }
        set(newValue) {
            field = newValue
        }
    lateinit var ticketBox: TicketBox
    
    fun init(ctx: Context, vm: AppViewModel, authenticate: Boolean) {
        if (!::ticketBox.isInitialized) {
            ticketBox = TicketBox(authenticate, vm)
            vm.viewModelScope.launch {
                Ticket.ticketBox.open(ctx, vm.errMsg, vm.showOk)
            }
        }
    }
}
```
`Ticket.ticket` is `null` when either the user has not obtained an authorization
`ticket` from `harnessd` or the ID has expired. 

## <code>SigninView</code>

To obtain an authorization `ticket` from the `harnessd` back end, we first need to sign in to
Google. Create a new Kotlin file, call it `SigninView.kt` and declare the following 
composable in it:
```kotlin
@Composable
fun SigninView() {
    val vm: AppViewModel = viewModel()
    val context = LocalContext.current

    LaunchedEffect(Unit) {
        withContext(Dispatchers.Main.immediate) {
            signin(context, vm)
            vm.getSignedin.value = false
            vm.signinCompletion?.invoke()
        }
    }
}
```

## <code>signin()</code>

Following [Authenticate users with Sign in with
Google](https://developer.android.com/identity/sign-in/credential-manager-siwg#enable-sign-up), we
first create an instance of Android's `CredentialManager`. When calling the manager's
`getCredential()`, we pass to it a `GetCredentialRequest`. In the credential request, we first try
to obtain existing credential using `GetGoogleIdOption`, which requires that the user is already
signed in to Google on device, before launching the app. If it turns out no user has signed in to
Google on device (`NoCredentialException`), we trigger sign in using `GetSignInWithGoogleOption`
instead. Using either option to obtain `GoogleId` require the `YOUR_WEB_CLIENT_ID` assigned to you when you
[created your OAuth client with Google](#creating-an-oauth-client-id), step 8, and had saved to
`/app/res/values/strings.xml`. Your client ID allows the `CredentialManager` to authenticate you
with Google. Here's the implementation in the `signin()` function. Put it **outside** your
`SigninView`: 
```kotlin
suspend fun signin(context: Context, vm: AppViewModel) {
    val clientID = context.getString(clientID)
    lateinit var googleIdCredential: GetCredentialResponse

    // define the getTicket function
    
    try {
        // try signin using existing credential first:
        // user must already be signed in to a Google account on device
        googleIdCredential = CredentialManager.create(context)
            .getCredential(
                request = GetCredentialRequest.Builder()
                    .addCredentialOption(
                        GetGoogleIdOption.Builder()
                            .setServerClientId(clientID)
                            .setFilterByAuthorizedAccounts(true) // signed in on phone?
                            .setAutoSelectEnabled(true)          // restore
                            .build()
                    )
                    .build(),
                context = context.applicationContext,
            )
    } catch (e: NoCredentialException) {
        // signin with Google Signin
        googleIdCredential = CredentialManager.create(context)
            .getCredential(
                request = GetCredentialRequest.Builder()
                    .addCredentialOption(
                        GetSignInWithGoogleOption.Builder(clientID)
                            .build()
                    )
                    .build(),
                context = context.applicationContext,
            )
    } catch (e: GetCredentialException) {
        vm.errMsg.value =
            "Failed Google Sign-In ${e.localizedMessage}\nIs application.id in Module's build.gradle and SHA-1 as registered?"
        return
    }

    getTicket(googleIdCredential)
}
```

<details markdown="1">
  <summary><tt>GetGoogleIdOption</tt> options</summary>

- `setServerClientId`: the `clientID` argument is `YOUR_WEB_CLIENT_ID` that you've saved to
  `/app/res/values/strings.xml`. It allows the `CredentialManager` to authenticate you with Google.

- `setFilterByAuthorizedAccounts(false)`: If no authorized Google Accounts has previously been used
  to sign in **to your app** on this device/emulator, the user will be prompted to sign up with any
  accounts currently signed in on device/simulator. If no account is signed in on device/emulator,
  `GetGoogleIdOption` causes `GetCredentialRequest` to fail with "Found no credentials" error
  message.

- `setAutoSelectEnabled`: `true` means if you have only one account signed in on device,
  `CredentialManager` will immediately use that account automatically.

- (Optional) `setNonce()`: to prevent your request being maliciously replayed. [I was able to make
  multiple credential requests, back to back, using the same nonce?]

</details>

Once the user is signed in and we have a credential, we call
`getTicket()` to extract the Google ID Token from the credential and send it
to the `harnessd` back end to obtain a `ticket`.  Add the following function
**inside** your `signin()` function, **before** the existing `try-catch` block,
replacing the `// define the getTicket function` comment:
```kotlin
    suspend fun getTicket(result: GetCredentialResponse) {
        // handle the successfully returned credential
        when (val credential = result.credential) {
            is CustomCredential -> {
                if (credential.type == GoogleIdTokenCredential.TYPE_GOOGLE_ID_TOKEN_CREDENTIAL) {
                    try {
                        // extract idToken to send to harnessd
                        val idTokenCredential = GoogleIdTokenCredential
                            .createFrom(credential.data)
                            
                        // call addAgent to obtain ticket from harnessd
                        if (vm.rein.addAgent(clientID, idTokenCredential.idToken, vm.errMsg ) != null ) {
                            withContext(Dispatchers.Main.immediate) {
                                // save ticket to Preference DataStore
                                ticketBox.save(context, vm.errMsg, vm.showOk) 
                                if (vm.errMsg.value.isEmpty()) {
                                    vm.showOk.value = true
                                    vm.errMsg.value = "Ticket refreshed."
                                }
                            }
                        } else {
                            vm.errMsg.value = "harnessd cannot add user. Please try again."
                        }
                    } catch (e: GoogleIdTokenParsingException) {
                        vm.errMsg.value = "Invalid GoogleIdToken credential: $e"
                    }
                } else {
                    vm.errMsg.value = "Unexpected credential type"
                }
            }
    
            else -> {
                // catch any unrecognized credential type here
                vm.errMsg.value = "Unexpected non-custom credential"
            }
        }
    }

```
The function `getTicket()` calls `addUser()` to add the agent to the `harnessd` back end and obtain
an authorization `ticket`. If `addAgent()` succeeds, we save the `ticket` to Android's `Prefernce DataStore`.

## <code>addAgent()</code>

The method `addAgent(_:errMsg:)` is what we use to obtain an authorization ticket from the
`harnessd` back end. To obtain an authorization ticket, the agent must send to the `harnessd` (1)
the app's OAuth 2.0 Client ID, which you previously created with Google Sign-In, and (2) the
`idToken` the user obtained when signing in with Google Signin and which we retrieved from the
`CredentialManager`. These are assembled together into a JSON object and sent to the `harnessd` back
end as the payload of an HTTP POST request.

The back-end `harnessd` verifies the validity of the presented `idToken` with Google. If
verification is successful, the back end returns a JSON comprising the `ticket`, the registered name
of the ticket's `creator`, as returned by Google, and the ticket's `lifetime`. If the token cannot
be verified for whatever reason, `addAgent()` returns `null`. Every now and then Google does not
return the creator's registered name, in which case we default it to `"Profile NA"`.

Add the following `addAgent()` function to your `Rein` class in `Rein.kt`:
```kotlin
    suspend fun addAgent(clientID: String, idToken: String?, errMsg: MutableState<String>): String? {
    
        if (idToken == null) return null
    
        val harnessApi = "${harness}/addagent"
    
        val agentAuth = mapOf(
            "clientID" to clientID,
            "idToken" to idToken,
        )
        val requestBody = JSONObject(agentAuth).toString()
            .toRequestBody("application/json".toMediaType())
    
        val request = Request.Builder()
            .url(harnessApi)
            .header("Content-Type", "application/json")
            .post(requestBody)
            .build()
    
        try {
            val response = client.newCall(request).await()
            if (!response.isSuccessful) {
                errMsg.value = "addAgent: ${response.code}\n$harnessApi\n${response.body.string()}"
                return null
            }
    
            // obtain creator and ticket from harnessd
    
            return ticket
        } catch (e: Exception) {
            errMsg.value = "addAgent: ${e.localizedMessage ?: "POSTing failed"}"
            return null
        }
    }
```
If we did not retrieve a valid `ticket` from the back end, the `catch` block updates the error
message and returns `null`. 

Otherwise, we deserialize the back end's response to our POST above. If the deserialization is
successful, we store the `ticket` returned by `harnessd` along with its computed expiration time in
the `Ticket` singleton. We also set the `creator` of the `ticket` in the `Ticket` singleton to be
the registered name returned by Google. 

If all goes well, `addAgent(_:errMsg:)` returns the `ticket`. Replace the `// obtain ticket and
creator from harnessd` comment above with:
```kotlin
            val ticketObj = JSONObject(response.body.string())
            ticket = if (ticketObj.isNull("ticket")) null else ticketObj.optString("ticket")
            creator =  ticketObj.optString("creator")
            expiration = Instant.now().plusSeconds(ticketObj.optLong("lifetime")-1) // ticket must be valid for at least 1 sec.
            
``` 

## <code>AppViewModel</code>

To use the `ticket` obtained we need to define a couple of properties in our `AppViewModel`,
along with the `showOk` flag. We'll see how these properties, including the `showOk` flag,
and our additions to the `MainActivity` are used in later parts of the spec. Right now,
we're just adding them to the file to ease access.

Open up your `MainActivity.kt` file and add the following to your `AppViewModel`, right below
the `errMsg` property:
```kotlin
    var showOk = mutableStateOf(false)
    
    var getSignedin = mutableStateOf(false)
    var signinCompletion: (() -> Unit)? = null
    
```

While we're in `MainActivity.swift`, :warning:**crucially**, **replace** the super-class `MainActivity`
extends from `ComponentActivity` to `FragmentActivity` and add an instantiation of `AppViewModel`: 
```kotlin
class MainActivity : FragmentActivity() {
    val vm by viewModels<AppViewModel>()
    
```
Otherwise, your app will crash when trying to perform biometric check as the biometric check modal
uses Android's `Fragment`.

Next, initialize the `Ticket` singleton, which will also load the previous session's `ticket` from
the `Preference DataStore`. Add the following to the `onCreate()` function of your `MainActivity`
class, right before `setContent()`: 
```kotlin
        Ticket.init(this@MainActivity, vm, authenticate = true)
        // authenticate = true means we're doing encryption with biometric authentication

```

Also add the following `Context` extension to extract the fragment `Context` from the `FragmentActivity`.
Put it **outside** your `MainActivity` class:
```kotlin
fun Context.extractFragmentActivity(): FragmentActivity? {
    var context = this
    while (context is ContextWrapper) {
        if (context is FragmentActivity) {
            return context
        }
        context = context.baseContext
    }
    return null
}
```

## <code>getLocAuth</code> and <code>getAuth</code>

**Two new tool schemas**: we add two new on-device tools, `get_loc_auth` and `get_auth`.
**Replace** the following line in your `Toolbox`'s `tools` property, in the `Toolbox.kt` file:
```kotlin
        "get_location" to Tool(schema = jsonToSchema("get_location"), function = ::getLocation),
```
with:
```kotlin
        "get_auth" to Tool(schema = jsonToSchema("get_auth"), function = ::getAuth),
        "get_loc_auth" to Tool(schema = jsonToSchema("get_loc_auth"), function = ::getLocAuth),
```
You must **remove** the `get_location` tool, otherwise your `get_loc_auth` tool may never be 
called by the LLM.

The `getLocAuth()` tool takes an authorization `ticket` as its sole argument. If the `ticket`
is valid, not `null`, the function returns the device's location:
```kotlin
suspend fun getLocAuth(argv: List<String>): String = //"Current location is 42.27N, 83.73W""Ann Arbor"
    if (ticket == argv[0]) {
        "latitude: ${LocManager.location.value.latitude}, longitude: ${LocManager.location.value.longitude}"
    } else {
        "401 Unauthorized. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message."
    }
```

The `getAuth()` tool checks if the `ticket` in `Ticket` is still valid. If so, it simply
returns the `ticket`, to be posted back to `harnessd` and the LLM as the tool call result.
If there's no valid `ticket` in `Ticket`, it triggers Google Sign-in. If Google Sign-in
fails and the ticket is still not valid, it returns HTTP status code 401, "Unauthorized"
to the LLM, along with a message instructing the LLM to inform the user that authorization
failed:
```kotlin
suspend fun getAuth(argv: List<String>): String {
    while (true) {
        if (ticket != null) {
            return "Authorization ticket is: $ticket"
        }

        // trigger Google Sign-in

        if (ticket == null) { // failed to sign in, or vm is null
            return "401 Unauthorized. Complete the prompt by informing user that task cannot be completed due to failed authentication."
        }
    }
}
```
The code to trigger Google Sign-in is conceptually interesting. To present the Google Sign-in and
biometric check panels, we wrapped both in a composable, `SigninView`. Unfortunately, a composable
cannot be "called." Instead, we set the `getSignedin` flag in `AppViewModel` so that `MainView` will
reactively show the `SigninView` to run Google Sign-in. Since we are not "calling" `SigninView`, we
need some way for it to inform us that Google Sign-in is done. For that, we provide a *completion*
or callback function, `signinCompletion()` that `SigninView` can run after completing sign in. To
facilitate access to both `getSignedin` and `signinCompletion()` by `getAuth()`, running in the
network layer, and `SigninView`, running in the UI layer, we put both in the `AppViewModel`.
Further, so that the networking code can access `AppViewModel`, we put assign it toa property of the
singleton, `Ticket`. These explain the usage of the properties we set up in `AppViewModel` and the
call to `Ticket.init()` in `MainActivity`.

Replace the comment `// trigger Google Sign-in` above with:
```kotlin
        Ticket.ticketBox.vm?.let { vm ->
            try {
                suspendCancellableCoroutine<Unit> { getAuthAt ->
                    vm.signinCompletion = {
                        getAuthAt.resume(Unit)
                    }
                    vm.getSignedin.value = true

                    getAuthAt.invokeOnCancellation {
                        vm.signinCompletion = null
                    }
                }
                // here be getAuthAt
            } catch (e: CancellationException) {
                throw e
            }
        }
```
The code does three things:
1. obtains the current code continuation (`getAuthAt`) by calling
   `suspendCancellableCoroutine()`,
2. creates a completion closure that simply resumes execution at the saved continuation
   (`getAuthAt.resume()`) and assigns it to `vm.signinCompletion`, and
3. with `vm.signinCompletion` prepared, sets `vm.getSignedin.value` to `true`, upon which the
   reactive UI framework launches `SigninView`. `SigninView` in turn will call the
   `signin()` to access the `CredentialManager`.

When `Google Signin` is done (or doesn't need to be run), `SigninView` in `SigninView.kt` sets
`vm.getSignedin.value` to `false` and calls `vm.signinCompletion()` to signal `getAuth()` that the
sign-in process has concluded before exiting.

In `MainView`, to show `SigninView` when `vm.getSignedin` is `true`, add the following line **inside**
the trailing lambda of `Column()` in `MainView()`:
```kotlin
            if (vm.getSignedin.value) { SigninView() }
            
```

When showing the alert dialog box in `MainView`, we adapt its contents according to whether
`vm.showOk` is `true`. Replace the existing `AlertDialog()` call in `MainView` with:
```kotlin
                AlertDialog(
                    modifier = Modifier
                        .shadow(0.dp, shape = RoundedCornerShape(20.dp))
                        .padding(12.dp).widthIn(min = 30.dp, max = 300.dp),
                    onDismissRequest = { vm.errMsg.value = "" },
                    title = {
                        Text(if (vm.showOk.value) "Advisory" else "LLM Error",
                            fontWeight = FontWeight.Bold)
                    },
                    text = {
                        Text(vm.errMsg.value, fontSize = 20.sp,
                            lineHeight = 24.sp, letterSpacing = 0.5.sp)
                    },
                    confirmButton = {
                        TextButton(onClick = {
                            vm.errMsg.value = ""
                            vm.showOk.value = false
                        }) {
                            Text("OK", fontSize = 28.sp, fontWeight = FontWeight.Bold)
                        }
                    },
                )

```
We added an alert when `showOk.value = true` for better transparency into when the authorization
`ticket` is retrieved or restored. In production app, the `"Advisory"` alerts of `showOk`
is most likely not desirable as the operations should be transparent to the user.

<!-- div class="primer-spec-callout info" markdown="1">
At this point, we suggest you switch gear to work on your back end and return here after you've
completed your back end. You'll need the ID Token obtained from Google Sign-In to test your back
end, which is why we had you work on the front end up to this point first. 

The ID Token is the second argument passed to `addUser()` above. Put a break point 
in `addUser()` and run your front end to this break point. Or you can have Android 
Studio print it out for you using `Log.d()`, for example. 
</div -->

# <code>Preference DataStore</code> with biometric access control

We now store the `ticket` obtained from the back end in Android `Preference DataStore`, encrypted.
We use `Android Keystore` to hold our keys, with key access protected by biometric authentication.
Recall that the only purpose of the biometric check is to control access to the stored `ticket`
across invocations of the app. It doesn't make the sign-in process itself any more secure.

<details markdown="1">
  <summary>The Android KeyStore trusted execution environment</summary>

The `Android KeyStore` is a "trusted execution environment" (TEE), a.k.a. a "secure enclave." It's a
piece of hardware dedicated to performing cryptographic functions and storing secret keys. It has a
limited set of APIs. To use it, you ask it to create a key for you. It returns a handle/alias for
the key, but not the key itself. You can give the hardware plain text to be encrypted using the key
it is holding for you. And you can give it encrypted text to be decrypted using the key under your
name. The key itself never leaves the hardware and you can only ask the hardware to do encryption or
decryption, i.e., no other functions that may be surfaces of attack.

Since the authorization `ticket` itself is not an encryption key, storing it encrypted in
`Preference DataStore` is sufficient for our need.
</details>

The following instructions are heavily based on [Using BiometricPrompt with CryptoObject: how and
why](https://medium.com/androiddevelopers/using-biometricprompt-with-cryptoobject-how-and-why-aace500ccdb7).

Add the following constants, and declare the `TicketBox` class in your `Ticket.kt` file, **outside** the `Ticket` singleton: 
```kotlin
// Create the Preference DataStore
val Context.dataStore by preferencesDataStore(name = "Agent")
// preferenceDataStore is factory function to lazily provide a DataStore<Preferences> singleton

// Datastore keys used to identify parts of ticket
private val KEY_TICKET_ENC = byteArrayPreferencesKey("ticketEnc")
private val KEY_TICKET_IV = byteArrayPreferencesKey("ticketIV")
private val KEY_TICKET_EXP = stringPreferencesKey("ticketExp")
private val KEY_CREATOR = stringPreferencesKey("creator")

// Key's KeyStore cryptographic configurations
private const val KEY_NAME = "Ticket"
private const val KEY_STORE = "AndroidKeyStore"
private const val KEY_ALGORITHM = KeyProperties.KEY_ALGORITHM_AES
private const val KEY_BLOCK_MODE = KeyProperties.BLOCK_MODE_GCM
private const val KEY_PADDING = KeyProperties.ENCRYPTION_PADDING_NONE // GCM requires no padding

class TicketBox(val authenticate: Boolean, val vm: AppViewModel? = null) {
    // authenticate = true means we're doing encryption with biometric authentication

    // encryption methods

    // biometric prompt setup

    // retrieve ticket

    // save ticket

}
```

## Encryption methods

We will need two helper encryption methods, `getKey()` and `createCipher()`. The method `getkey()`
asks Android `KeyStore` to generate a key given your specifications. The build parameter,
`.setUserAuthenticationParameters()` enables authentication check. Replace the comment line `//
encryption methods` in your `TicketBox` class with the following two methods. First, `getKey()`:
```kotlin
    private fun getKey(keyName: String): SecretKey {
        return KeyStore.getInstance(KEY_STORE)
            .apply {
                load(null)
            }.getKey(keyName, null) as? SecretKey
            ?: KeyGenerator.getInstance(KEY_ALGORITHM, KEY_STORE)
                .apply {
                    init(
                        KeyGenParameterSpec.Builder(keyName,
                            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                            .setBlockModes(KEY_BLOCK_MODE)
                            .setEncryptionPaddings(KEY_PADDING)
                            .setKeySize(256)
                            .setUserAuthenticationRequired(authenticate)
                            .build()
                    )
                }.generateKey()
    }

```

Given a key, you can then create a `Cipher` engine. You need one cipher to perform encryption and, for each decryption operation, you'll need a different a cipher (due to the need to feed the initialization vector (IV) into the decryptor). Add the following `createCipher()` method to your `TicketBox` class:
```kotlin
    fun createCipher(keyName: String, iv: ByteArray? = null): Cipher {
        return Cipher.getInstance("$KEY_ALGORITHM/$KEY_BLOCK_MODE/$KEY_PADDING")
            .apply {
                iv?.let {
                    init(Cipher.DECRYPT_MODE, getKey(keyName), GCMParameterSpec(128, it))
                } ?: run {
                    init(Cipher.ENCRYPT_MODE, getKey(keyName))
                }
            }
    }

```

## Biometric prompt

Replace the comment line `// biometric prompt setup` in `TicketBox` class with the following code:
```kotlin
    private suspend fun biometricAuthenticate(ctx: Context, purpose: String, cryptoObject: BiometricPrompt.CryptoObject): BiometricPrompt.AuthenticationResult? {
        // extract FragmentActivity: cannot authenticate if no FragmentActivity in Context.
        val activity = ctx.extractFragmentActivity() ?: return null
    
        return suspendCancellableCoroutine { cont ->
            val promptInfo = BiometricPrompt.PromptInfo.Builder()
                .setTitle("Biometric ID")
                .setSubtitle("to allow LLM tool use")
                .setDescription(purpose)
                .setAllowedAuthenticators(BIOMETRIC_STRONG)
                .setNegativeButtonText(activity.getString(android.R.string.cancel))
                .setConfirmationRequired(false)
                .build()
    
            val biometricPrompt = BiometricPrompt(
                activity,
                ContextCompat.getMainExecutor(activity),
                object : BiometricPrompt.AuthenticationCallback() {
                    override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                        cont.resume(result)
                    }
    
                    override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                        cont.resume(null)
                    }
                }
            )
    
            cont.invokeOnCancellation {
                biometricPrompt.cancelAuthentication()
            }
    
            biometricPrompt.authenticate(promptInfo, cryptoObject)
        }
    }

``` 

## <code>open()</code>

We define `open()` as a suspending method of the `TicketBox` class. When `ticket`'s expiration time
is not the default Unix epoch (1/1/70), it indicates that we have previously called `open()`, so we
can just return without doing another open. Next we check that biometric authentication is available
on device. If not, we also return immediately. Replace the comment line `// retrieve ticket` in
`TicketBox` with: 
```kotlin
    suspend fun open(context: Context, errMsg: MutableState<String>, showOk: MutableState<Boolean>) {
        // import java.time.Instant
        if (expiration != Instant.EPOCH) return // this is not first launch

        // biometric check available?
        val status = BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)
        if (status != BiometricManager.BIOMETRIC_SUCCESS) {
            return
        }
        
        // check if ticket exists

    }

```

If biometric check is available, we search `Preference DataStore` for previously encrypted `ticket`.
Replace the comment, `// check if ticket exists` with: 
```kotlin
        // search for the ticket in datastore, load its parts
        val prefs = context.dataStore.data.first()
        val ticketEnc = prefs[KEY_TICKET_ENC]
        val iv = prefs[KEY_TICKET_IV]
        val ticketExpStr = prefs[KEY_TICKET_EXP]
        val ticketCreator = prefs[KEY_CREATOR]
        
        // if doesn't exist, exits cleanly. No biometric prompts shown to the user!
        if (ticketEnc == null || iv == null || ticketExpStr == null || ticketCreator == null) {
            errMsg.value = "No previous Ticket found. Will acquire on sign in."
            showOk.value = true            
            return
        }

        // biometric check
```

Otherwise, we perform biometric check. Replace `// biometric check` with:
```kotlin
        val ticketExp = Instant.parse(ticketExpStr)
        val decryptor = createCipher(KEY_NAME, iv)
        val cryptoObject = BiometricPrompt.CryptoObject(decryptor)
        
        val authResult = biometricAuthenticate(context, "To open and read Ticket", cryptoObject)
        
        // retrieve ticket
```

With the user authenticated, retrieve and decrypt the stored `ticket`. Replace `// retrieve ticket` with:
```kotlin
        authResult?.cryptoObject?.cipher?.run {
            creator = ticketCreator
            if (Instant.now() >= ticketExp) {
                errMsg.value = "Ticket from last session expired. Will re-acquire on sign in."
            } else {
                errMsg.value = "Ticket available from last session."
                ticket = String(doFinal(ticketEnc), Charsets.ISO_8859_1)
                expiration = ticketExp
            }
            showOk.value = true
        } ?: run {
            errMsg.value = "TicketBox.open: biometric authentication failed or cancelled"
        }

```

## <code>save()</code>

We define `save()` as another suspending method of the `TicketBox` class. Again, we check that
biometric authentication is available on device. If not, we return immediately. Replace the comment
line `// save ticket` in `TicketBox` with: 
```kotlin
    suspend fun save(context: Context, errMsg: MutableState<String>, showOk: MutableState<Boolean>) {
        
        // biometric check available?
        val status = BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG)
        if (status != BiometricManager.BIOMETRIC_SUCCESS) {
            errMsg.value = "TicketBox.save: cannot do biometric authentication ($status)"
            return
        }

        // encrypt and store ticket
    }
```

Then if we have a valid `ticket`, we first do biometric authentication, then, with the user
authenticated, we encrypt the `ticket` and store it in the `Preference DataStore`. Replace `//
encrypt and store ticket` with: 
```kotlin
        ticket?.let {
            val encryptor: Cipher by lazy { createCipher(KEY_NAME) }
            val cryptoObject = BiometricPrompt.CryptoObject(encryptor)

            // biometric check
            val authResult =
                biometricAuthenticate(context, "To save authentication ticket", cryptoObject)

            // user authenticated
            authResult?.cryptoObject?.cipher?.run {
                // encrypt ticket
                val ticketEnc = doFinal(it.toByteArray(Charsets.ISO_8859_1))
        
                // store all parts of ticket to Preference DataStore by key
                context.dataStore.edit { prefs ->
                    prefs[KEY_TICKET_ENC] = ticketEnc
                    prefs[KEY_TICKET_IV] = iv
                    prefs[KEY_TICKET_EXP] = expiration.toString()
                    prefs[KEY_CREATOR] = creator
                }
        
                errMsg.value = "Ticket saved."
                showOk.value = true
            } ?: run {
                errMsg.value = "TicketBox.save: biometric authentication failed or cancelled"
            }
        }
        
```
Unlike `open()`, which we run only once upon app launch, we could run `save()` multiple times, once
for every `ticket` lifetime, during the lifetime of the app. Since we only need one instance of
the `encryptor` cipher, we create it using the `lazy()` delegate.

<details markdown="1">
    <summary><tt>by lazy()</tt> delegation</summary>

The `lazy()` delegate defers initialization of a variable until its first use and, like singleton, there will only be one instance of it and its creation is thread-safe.
</details>

To test your implementation of `Preference DataStore` storage, close your `Agent` app after signing in, re-launch it within your ticket's `lifetime` (which you set in the back end), and it should allow you to use the `ticket` without requiring sign in again. You may also want to play with shorter or longer ticket `lifetime` in the back end and see whether you're asked to sign in again when expected.

## <code>delete()</code>

Finally, add the `delete()` method to the `Ticket` singleton to delete your `Preference DataStore`
entry. If the back end fails to validate the presented `ticket`, you can force delete the `ticket`
from your Keychain to obtain a new one: 
```kotlin
    suspend fun delete(context: Context) {
        context.dataStore.edit { it.clear() }
    }
```

Congratulations! You're done with the front end!

# Run and test to verify and debug

<div class="primer-spec-callout danger" markdown="1">

To use biometric check, make sure that you have enabled screen lock and you have enrolled your biometric info with your device. For the Android emulator, follow [the instructions in Getting Started with Android Development](https://reactive.eecs.umich.edu/asns/getting-started-android#signin).
</div>

Once you have your back end setup, run your front end against your back end. **You will not get full credit if your front end is not set up to work with your back end!**

You may need to sign out from your Google account on your device to test Google Sign-In.  **On your development host**, open up your browser and go to a Google property, e.g., Gmail. At the upper right corner of your browser, click on your avatar icon and tap on `Manage your Google Account` button on the drop-down menu. Once in your `Google Account`, click on the `Security` menu on the left. In `Security`, scroll down until you see `Your devices` card. At the bottom of the card, click on `Manage your devices`. Find your device and click on the 3-vertical dot menu and select `Sign out`. On device, you'd have to sign out on the Google app.

# Front-end submission guidelines

:point_right: Unlike in previous tutorials and projects, there are a couple of **CRUCIAL** extra steps to do before you push your tutorial to GitHub:
- Copy `debug.keystore` in (`~/.android/` on Mac Terminal and Windows PowerShell) to your `signin` tutorial folder.
- Put a copy of the `SHA1 certificate` (in the format of `xx:xx:xx:...`) you used to obtain your Client ID in the `README.md` file at your repo's top level folder.

Without these we won't be able to run and grade your app.

Then complete the [Track 2: Part 1](getting-started-github#part-1-start-on-the-macoswsl-laptop-frontend)
instructions of the Git repo branching guide to commit and push your work.
<div class="primer-spec-callout danger exclamation" markdown="1">

Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and build and run your submission to make sure that it works. You will get ZERO point if your tutorial doesn't build, run, or open.

**IMPORTANT:** If you work in a team, put your team mate's name and uniqname in your repo's `README.md` (click the pencil icon at the upper right corner of the `README.md` box on your git repo) so that we'd know. Otherwise, we could mistakenly think that you were cheating and accidentally report you to the Honor Council, which would be a hassle to undo. You don't need a `README.md` if you work by yourself.

Review your information on the [Tutorial and Project Links sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing). If you've changed your teaming arrangement from previous tutorial's, please update your entry. If you're using a different GitHub repo from previous tutorial's, invite `eecsreactive@umich.edu` to your new GitHub repo and update your entry.
</div>

# References

- [Add Google Sign-in to Your Android App](https://developers.google.com/identity/sign-in/android)
- [GoogleSignIn.silentSignIn](https://stackoverflow.com/a/49332556)
- The overall [Google Identity Platform](https://developers.google.com/identity/choose-auth)
- [JWT (JSON Web Token) (in)security](https://research.securitum.com/jwt-json-web-token-security/)
- [Object (Singleton)](https://kotlinlang.org/docs/reference/object-declarations.html#object-declarations)
- [Instant](https://developer.android.com/reference/java/time/Instant) Android instantaneous point on the time-line.

## Android Keystore and Credential Manager
- [Android Crypto API Part 3 -- Android Keystore](https://proandroiddev.com/shedding-light-on-android-encryption-android-crypto-api-part-3-android-keystore-0054fb386a98)
- [Authenticate users with Sign in with Google](https://developer.android.com/identity/sign-in/credential-manager-siwg)
    - [Trigger a Sign in with Google button flow](https://developer.android.com/identity/sign-in/credential-manager-siwg#trigger-siwg)
    - [Credential Manager - How do I create a "SignInWithGoogle" credential?](https://stackoverflow.com/a/77643555/)
    - [Google Sign-in with Credential Manager](https://proandroiddev.com/google-sign-in-with-credential-manager-c54762376170)
    - [Streamlining Android authentication: Credential Manager replaces legacy APIs](https://android-developers.googleblog.com/2024/09/streamlining-android-authentication-credential-manager-replaces-legacy-apis.html).

## `SharedPreferences`
- [SharedPreferences is your answer to simple storage](https://medium.com/google-developers/sharedpreferences-is-your-answer-to-simple-storage-a7c8499ea8ff)
- [Shared Preferences](https://developer.android.com/reference/android/content/SharedPreferences)
- [getSharedPreferences](https://developer.android.com/reference/android/content/Context#getSharedPreferences(java.lang.String,%20int))
- [Shared Preferences Editor](https://developer.android.com/reference/android/content/SharedPreferences.Editor)
- [EncryptedSharedPreferences isUserAuthenticationRequired not working properly](https://stackoverflow.com/q/62153438)

## Biometric Authentication
- [Using BiometricPrompt with CryptoObject: how and why](https://medium.com/androiddevelopers/using-biometricprompt-with-cryptoobject-how-and-why-aace500ccdb7)
- [Show a biometric authentication dialog](https://developer.android.com/training/sign-in/biometric-auth#allow-fallback)
- [What is the difference between CBC and GCM mode?](https://crypto.stackexchange.com/a/2311)
- [What exactly does the "NoPadding" parameter do in the Cipher class?](https://stackoverflow.com/a/59923808/)
- [Class3BiometricOrCredentialAuthPrompt.authenticate](https://developer.android.com/reference/kotlin/androidx/biometric/auth/package-summary?hl=fa#(androidx.biometric.auth.Class3BiometricOrCredentialAuthPrompt).authenticate(androidx.biometric.auth.AuthPromptHost,%20androidx.biometric.BiometricPrompt.CryptoObject))
- [BiometricPrompt in android is not supporting exit on back button](https://stackoverflow.com/a/59722425/)

# Appendix: [imports](llmHITL-imports)

<hr>
Prepared by Benjamin Brengman, Alexander Wu, Ollie Elmgren, Wendan Jiang, Nowrin Mohamed, Chenglin Li, Xin Jie 'Joyce' Liu, Yibo Pi, and Sugih Jamin | Last updated:  October 5th, 2026
