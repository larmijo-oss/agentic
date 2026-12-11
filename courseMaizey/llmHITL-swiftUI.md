---
layout: spec
---
# Tutorial: llmHITL SwiftUI

### [Cover Page](llmHITL)

Biometric check can be **simulated** on the iOS simulator, but access to a physical device with
biometric sensor (fingerprint or facial recognition) will give much more satisfying experience.

# Preparing your GitHub repo

Assuming you are starting the tutorial on the front end, follow the
[Track 2: Part 1](getting-started-github#part-1-start-on-the-macoswsl-laptop-frontend) instructions 
of the Git repo branching guide to set up your `llmHITL` (`<NEW_ASSIGNMENT_BRANCH>`)
tutorial off the `llmTools` (`<BASELINE_TAG>`) tutorial.

# Creating Google OAuth Client

Recall that our human-in-the-loop [authorization flow](llmHITL#authorization-flow) requires Google Sign-in to obtain an authorization ticket. To use Google Sign-in, we first need to install the Google Sign-in SDK.
The following instructions are largely based on [Get started with Google Sign-In for iOS and macOS](https://developers.google.com/identity/sign-in/ios/start-integrating) and [Integrating Google Sign-In into your iOS and macOS app](https://developers.google.com/identity/sign-in/ios/sign-in), simplified and elaborated upon.

## Install the SDK

We will be using Apple's Swift Package Manager (SPM) to install the Google SignIn SDK for iOS:
1. In Xcode, select `File > Add Packages Dependencies...`.
2. In the search box at the upper right of the `Apple Swift Packages` window, enter the URL:
   `https://github.com/google/GoogleSignIn-iOS` and
3. Click the `Add Package` button
   ([screenshot](https://reactive.eecs.umich.edu/img/Signin/iOS/SPM.png)).
4. On the `Choose Package Products for GoogleSignIn-iOS` panel, click `Add Package` to add **both**
   the `GoogleSignIn` and the `GoogleSignInSwift` libraries. 

You've added the Google SignIn SDK to your project! Now to use it.

## Creating an OAuth client ID

On the [Get started with Google Sign-In for iOS and
macOS](https://developers.google.com/identity/sign-in/ios/start-integrating) page, scroll down till
you see the big blue [Create an OAuth client
ID](https://developers.google.com/identity/sign-in/ios/start-integrating#get_an_oauth_client_id)
button. Click on the button. If you're not signed in to Google, you'll be prompted to sign in. You
will need a `gmail` account, not your `umich` email address, to create an OAuth client ID. Once
you've signed in, click the `Create an OAuth client ID` button again.

1. Click the big blue `Create an OAuth client ID` button.
2. Enter your project name, in this case we will use `Agent`.
3. Click `Next` and enter your project name yet again.
4. The next step is "Where are you calling from?". Choose `iOS`.
5. This will prompt for a `Bundle ID`. For this we need to navigate to the Xcode project and get the
`Bundle Identifier` under the Project Information (first item on Xcode's Project Navigator (left)
pane). Click `TARGETS > Agent`, then on the tab menu along the top of the pane, click
`Signing & Capabilities`. Copy the bundle identifier to your clipboard
([screenshot](https://reactive.eecs.umich.edu/img/Signin/iOS/BundleID.png)). The Bundle ID of your
Xcode project must match EXACTLY the Bundle ID used for the OAuth client.
<!-- maybe only need Bundle ID to get ClientID? -->
6. Click `Create`.
7. Click `Download Client Configuration`. This will download a `credentials.plist` file to your Mac (most likely into your `Downloads` folder). 

Next we add your `CLIENT_ID` and a `URL Scheme` to Xcode, as required by Google Sign-in:

1. Click on the downloaded `credentials.plist` file.
2. Copy the value of `CLIENT_ID` to your clipboard.
3. In Xcode Project Navigator, select the top `Agent` to open up the project properties again and select `TARGETS > Agent`, then navigate to `Info` on the tab bar along the top of the pane ([screenshot](https://reactive.eecs.umich.edu/img/Signin/iOS/info_list.png)).
4. Click the `+` button on any entry of the `Info` list (or right click and select `Add Row`).
5. In the new row, under `Key` enter `GIDClientID` and paste your `CLIENT_ID` from the clipboard to the corresponding `Value` field and hit return.
6. Go back to your `credentials.plist` file and copy the value of `REVERSED_CLIENT_ID` to your clipboard.
7. Back on the `Info` tab, scroll down and expand `URL Types`, then click the `+` button in the `URL Types` section and paste the content of your clipboard into the `URL Schemes` field, leaving all of the other fields empty/unchanged ([screenshot](https://reactive.eecs.umich.edu/img/Signin/iOS/url_schemes.png)). 

<!-- 8. On Xcode Project Navigator (left) pane, click the `Info` entry and verify that you've correctly set your info properties: `GIDClientID` should hold your `CLIENT_ID` and `URL Types > Item 0 > URL Schemes > Item 0` should have your `REVERSED_CLIENT_ID` ([screenshot](https://reactive.eecs.umich.edu/img/Signin/iOS/Info.png)). -->

And that's all you need to obtain a Google OAuth client ID.

We'll tackle integrating Google Sign-In with your agent as two separate tasks:
1. to use Google Sign-In to obtain an authorization `ticket`,
2. to use iOS Keychain to store the encrypted `ticket`, with the cryptographic operations done in
   iOS's `Secure Enclave`, biometrically guarded.

# Obtaining authorization <code>ticket</code>

## <code>Ticket</code>

Create a new Swift source file called `Ticket.swift`. We store the authorization `ticket` 
obtained from the `harnessd` back end in a **singleton** `Ticket` class:
```swift
import SwiftUI
import LocalAuthentication

final class Ticket {
    static let shared = Ticket() // create one instance of the class to be shared
    private init() {}            // and make the constructor private so no other
                                 // instances can be created: hence a **singleton**
    
    var vm: AppViewModel?

    // the ticket
    var creator = ""
    var expiration = Date(timeIntervalSince1970: 0.0)
    private var _ticket: String?
    var ticket: String? {
        get { Date() > expiration ? nil : _ticket }
        set(newValue) { _ticket = newValue }
    }
}
```
`Ticket.shared.ticket` is `nil` when either the user has not obtained an authorization
`ticket` from `harnessdd` or the ID has expired.

## <code>SigninView</code>

To obtain an authorization `ticket` from the `harnessd` back end, we first need to sign in to
Google. Google Sign-in, as provided by Google, requires the app to show a `Google Signn-in` button to
initiate sign in, which we encapsulate in its own View for display by SwitUI. Create a new Swift
file, call it `SigninView.swift` and declare the following `View` in it. 
```swift
import SwiftUI
import GoogleSignIn
import GoogleSignInSwift

struct SigninView: View {
    @Environment(AppViewModel.self) private var vm
    @Binding var isPresenting: Bool
    private let signinClient = GIDSignIn.sharedInstance
    @State private var isRefreshing = true

    // body
}
```

The Google Sign-in library is asynchronous but not suspending. Instead, it relies on callback
functions. For Swift 6 `MainActor` compatibility, we wrap these in suspending functions that
manually bridge callback calls with resumption of the suspending wrappers---we will look at this
mechanism in more details when we discuss how to trigger sign-in from a tool. For now, add the following
extensions to `GIDSignin` **outside** your `SigninView`: 
```swift
extension GIDSignIn {
    func signInAsync(withPresenting presenting: UIViewController) async -> String? {
        return await withUnsafeContinuation { cont in
            signIn(withPresenting: presenting) { result, error in
                if let result, let token = result.user.idToken?.tokenString  {
                    cont.resume(returning: token)
                } else {
                    print("Google SignIn error: \(String(describing: error?.localizedDescription))")
                    cont.resume(returning: nil)
                }
            }
        }
    }
    
    func restorePreviousSignInAsync() async -> String? {
        return await withUnsafeContinuation { cont in
            restorePreviousSignIn() { user, error in
                if let token = user?.idToken?.tokenString  {
                    cont.resume(returning: token)
                } else  {
                    print("Google Restore SignIn error: \(String(describing: error?.localizedDescription))")
                    cont.resume(returning: nil)
                }
            }
        }
    }
}
```

With those suspending wrappers defined, put the following code **inside** your `SigninView` `struct`,
replacing the comment, `// body`:
```swift
    var body: some View {
        if let rootVC = (UIApplication.shared.connectedScenes.first as? UIWindowScene)?.keyWindow?.rootViewController {
            VStack {
                Spacer()
                GoogleSignInButton {
                    Task {
                    if let token = await signinClient.signInAsync(withPresenting: rootVC) {
                        await getTicket(token)
                    } else {
                        vm.errMsg = "Failed Google Sign-In. Please try again."
                    }
                    isPresenting.toggle()
                    }
                }
                .frame(width:100, height:50, alignment: Alignment.center)
                .opacity(isRefreshing ? 0 : 1) // hidden while refreshing
                .overlay {
                    if isRefreshing {
                        VStack(spacing: 16) {
                            Text("Refreshing credentials...")
                                .fixedSize()
                            Spacer()
                            ProgressView()
                                .controlSize(.large)
                        }
                    }
                }
                // refresh or restore
                
                Spacer()
            }
            // upon conclusion
        }
    }  
    
```
The `frame()` modifier sizes the sign-in button and centers it. We called `GoogleSignInButton()` to
create the sign-in button and initiate the sign-in process. To sign in the user, Google Sign-In
presents a UIKit-based view for user to enter their account name, another to enter their password or
perform biometric check, and perhaps a number of other UIKit-based views for user-confirmation. To
present these UIKIt views, Google Sign-In requires a UIKit `ViewController`. This being an iPhone
SwiftUI app, we have only one `ViewController`: the `rootViewController` of the application's only
scene, which we obtained in the above code, assignedit to `rootVC`, and passed it to Google's
sign-in flow.

To reduce the frequency we prompt the user to sign in, with the accompanying laggy trip to UIKit
land and long network latency, we perform two checks prior to showing the sign-in button:
1. if the user is already signed in (`signinClient.currentUser` is not `nil`), 
   we "silently" check the freshness of the user's ID Token, and obtain a new 
   one if needed, without asking the user to sign in again,
2. if the user is not currently signed in, but their previous sign-in has not 
   expired at Google, we simply restore the previous sign-in and grab a new
   ID Token.

We perform the above two checks when the sign-in button is displayed by putting 
them in the `.task` modifier of `GoogleSignInButton` so that these side-effect 
functions are not called upon every re-rendering. Replace `// refresh or restore`
comment above with:
```swift
                .task {
                    if let token = signinClient.currentUser?.idToken?.tokenString {
                        await getTicket(token)
                        isPresenting.toggle()
                    } else if let token = await signinClient.restorePreviousSignInAsync() {
                        await getTicket(token)
                        isPresenting.toggle()
                    } else {
                        isRefreshing = false // show GoogleSignInButton and let user sign in
                    }
                }
            
```
If we're able to obtain a `ticket` or if Google Sign-In returns an error, we
dismiss `SigninView()`, otherwise, we present the `GoogleSignInButton()`.

In all three success cases: whether we're refreshing the token of an already signed in user, 
or we're restoring the user's previous sign-in, or the user is newly signed in, we 
always call `getTicket(_:)` to obtain a `ticket`.  Add `getTicket(_:)` as
a method of your `SigninView` struct:
```swift
private func getTicket(_ token: String) async {
    // call addAgent to obtain ticket from harnessd
    if let _ = await vm.rein.addAgent(token, errMsg: Bindable(vm).errMsg) {
        // save ticket to Keychain
        await Ticket.shared.save(errMsg: Bindable(vm).errMsg, showOk: Bindable(vm).showOk)
        if vm.errMsg.isEmpty {
            vm.showOk = true
            vm.errMsg = "Ticket refreshed."
        }
    } else {
        vm.errMsg = "harnessd cannot add user. Please try again."
    }
}
```
The function `getTicket(_:)` calls `addAgent(_:errMsg:)` to add the agent to the `harnessd` back end
and obtain an authorization `ticket`. If `addAgent(_:errMsg:)` succeeds, we save the `ticket` to iOS Keychain.

## <code>addAgent(_:errMsg:)</code>

The method `addAgent(_:errMsg:)` is what we use to obtain an authorization ticket from the
`harnessd` back end. To obtain an authorization ticket, the agent must send to the `harnessd`
(1) the app's OAuth 2.0 Client ID, which you previously created with Google Sign-In, and 
(2) the `idToken` the user obtained when signing in with Google Signin. These are assembled
together into a JSON object and sent to the `harnessd` back end as the payload of an HTTP POST request.

The back-end `harnessd` verifies the validity of the presented `idToken` with Google. If 
verification is successful, the back end returns a JSON comprising the `ticket`, the 
registered name of the ticket's `creator`, as returned by Google, and the ticket's `lifetime`.
If the token cannot be verified for whatever reason, `addAgent(_:errMsg:)` 
returns `nil`. Every now and then Google does not return the creator's registered name, in which
case we default it to `"Profile NA"`.

:point_right:Replace `YOUR_CLIENT_ID` below with the app's OAuth 2.0 Client ID
assigned to you when you [created your OAuth client with Google](#creating-an-oauth-client-id)
(retain the quotation marks below when copying your client ID):
> You can retrieve your `clientID` from the `credentials.plist` file you downloaded 
from Google earlier.

Add the following `addAgent(_:errMsg:)` function to your `Rein` struct in `Rein.swift`:
```swift
    func addAgent(_ idToken: String?, errMsg: Binding<String>) async -> String? {
        guard let idToken else {
            return nil
        }
        
        guard let harnessApi = URL(string: "\(harness)/addagent") else {
            errMsg.wrappedValue = "addAgent: Bad URL"
            return nil
        }
        let agentAuth = [
            "clientID": "YOUR_CLIENT_ID",   // replace with your client ID, keep the double quotation marks
            "idToken" : idToken
        ]
        guard let requestBody = try? JSONSerialization.data(withJSONObject: agentAuth) else {
            errMsg.wrappedValue = "addAgent: JSONSerialization error"
            return nil
        }
        
        var request = URLRequest(url: harnessApi)
        request.httpMethod = "POST"
        request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.httpBody = requestBody
        
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            
            if let http = response as? HTTPURLResponse, http.statusCode != 200 {
                errMsg.wrappedValue = "addAgent: \(http.statusCode)\n\(harnessApi)\n\(HTTPURLResponse.localizedString(forStatusCode: http.statusCode))"
                return nil
            }

            // obtain ticket and creator from harnessd

        } catch {
            errMsg.wrappedValue = "addAgent: POSTing failed \(error)"
            return nil
        }
    }
```
If we did not retrieve a valid `ticket` from the back end, the `catch` block updates the error
message and returns `nil`.

Otherwise, we deserialize the back end's response to our POST above. If the deserialization is
successful, we store the `ticket` returned by `harnessd` along with its computed expiration time in
the `Ticket` singleton. We also set the `creator` of the `ticket` in the `Ticket` singleton to be
the registered name returned by Google. 

If all goes well, `addAgent(_:errMsg:)` returns the `ticket`. Replace the `// obtain ticket and
creator from harnessd` comment above with:
```swift
            guard let ticketObj = try? JSONSerialization.jsonObject(with: data) as? [String:Any] else {
                errMsg.wrappedValue = "addAgent: JSON deserialization"
                return nil
            }
            Ticket.shared.ticket = ticketObj["ticket"] as? String
            Ticket.shared.creator = ticketObj["creator"] as? String ?? ""
            Ticket.shared.expiration = Date()+(ticketObj["lifetime"] as! TimeInterval)-1 // ticket must be valid for at least 1 sec.
            
            return Ticket.shared.ticket
``` 

## <code>AppViewModel</code>

To use the `ticket` obtained we need to define a couple of properties in our `AppViewModel`,
along with the `showOk` flag. We'll see how these properties, including the `showOk` flag,
and our additions to the `AgentApp` struct are used in later parts of the spec. Right now,
we're just adding them to the file to ease access.

Open up your `AgentApp.swift` file and add the following to your `AppViewModel`, right below
the `showError` property:
```swift
    var showOk = false
    
    var getSignedin: Bool = false
    @ObservationIgnored var signinCompletion: (() async -> Void)?
    
```

While we're in `AgentApp.swift`, let's load the previous session's `ticket` from the Keychain. Add
the following to the `init()` function of your `AgentApp` struct, below the
`LocManager.shared.startUpdates()` line: 
```swift
        Ticket.shared.vm = vm
        Task { [vm] in
            await Ticket.shared.open(errMsg: Bindable(vm).errMsg, showOk: Bindable(vm).showOk)
        }

```

## <code>getLocAuth</code> and <code>getAuth</code>

**Two new tool schemas**: we add two new on-device tools, `get_loc_auth` and `get_auth`.
**Replace** the following line in your `Toolbox`'s `tools` property, in the `Toolbox.swift` file:
```swift
            "get_location": Tool(schema: jsonToSchema("get_location"), function: getLocation),
```
with:
```swift
            "get_auth": Tool(schema: jsonToSchema("get_auth"), function: getAuth),
            "get_loc_auth": Tool(schema: jsonToSchema("get_loc_auth"), function: getLocAuth),
````
You must **remove** the `get_location` tool, otherwise your `get_loc_auth` tool may never be 
called by the LLM.

The `getLocAuth(_:)` tool takes an authorization `ticket` as its sole argument. If the `ticket`
is valid, not `nil`, the function returns the device's location:
```swift
func getLocAuth(_ argv: [String]) async -> String {     //"Ann Arbor"
    Ticket.shared.ticket == argv[0]
    ? "latitude: \(LocManagerViewModel.shared.location.lat), longitude: \(LocManagerViewModel.shared.location.lon)"
    : "401 Unauthorized. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message."
}
```

The `getAuth(_:)` tool checks if the `ticket` in `Ticket` is still valid. If so, it simply
returns the `ticket`, to be posted back to `harnessd` and the LLM as the tool call result.
If there's no valid `ticket` in `Ticket`, it triggers Google Sign-in. If Google Sign-in
fails and the ticket is still not valid, it returns HTTP status code 401, "Unauthorized"
to the LLM, along with a message instructing the LLM to inform the user that authorization
failed:
```swift
func getAuth(_ argv: [String]) async -> String {
    repeat {
        if let ticket = Ticket.shared.ticket {
            return "Authorization ticket is: \(ticket)"
        }
        
        // trigger Google Sign-in
        
        if Ticket.shared.ticket == nil { // failed to sign in, or vm is nil
                                         // or is currently signing in?
            return "401 Unauthorized. Complete the prompt by informing user that task cannot be completed due to failed authorization."
        }
    } while true
}
```
The code to trigger Google Sign-in is conceptually interesting. `GoogleSignInButton` is given to us
as a UIKit element, which we wrapped in a SwiftUI View so that we can display it in our SwiftUI app.
Similarly, we need access to the screen to perform biometric check, which we also wrapped in the
same `SigninView`. Unfortunately, SwiftUI View cannot be "called." Instead, we set the `getSignedin`
flag in `AppViewModel` so that `ContentView` will reactively show the `SigninView` to run Google
Sign-in. Since we are not "calling" `SigninView`, we need some way for it to inform us that Google
Sign-in is done. For that, we provide a *completion* or callback function, `signinCompletion()` that
`SigninView` can run after completing sign in. To facilitate access to both `getSignedin` and
`signinCompletion()` by `getAuth()`, running in the network layer, and `SigninView`, running in the
UI layer, we put both in the `AppViewModel`. Further, so that the networking code can access
`AppViewModel`, we put assign it toa property of the singleton, `Ticket`. These explain the usage of
the properties we set up in `AppViewModel`.

Replace the comment `// trigger Google Sign-in` above with:
```swift
        if let vm = Ticket.shared.vm {
            await withUnsafeContinuation { getAuthAt in
                vm.signinCompletion = { () -> Void in
                    getAuthAt.resume()
                }
                vm.getSignedin = true
            }
            // here be getAuthAt
        }
```
The code does three things:
1. obtains the current code continuation (`getAuthAt`) by calling
   `withUnsafeContinuation()`,
2. creates a completion closure that simply resumes execution at the saved continuation
   (`getAuthAt.resume()`) and assigns it to `vm.signinCompletion`, and
3. with `vm.signinCompletion` prepared, sets `vm.getSignedin` to `true`, upon which the
   reactive UI framework launches `SigninView`. `SigninView` in turn will launch the
   `GoogleSignInButton`.

When `Google Signin` is done (or doesn't need to be run), `SigninView` exits. Upon `SigninView`'s
disappearance, we call `vm.signinCompletion()` to signal `getAuth()` that the sign-in process
has concluded. Return to your `SigninView.swift` and replace the comment, `// upon conclusion` with:
```swift
            .onDisappear {
                if let completion = vm.signinCompletion {
                    vm.signinCompletion = nil
                    Task {
                        await completion()
                    }
                }
            }
```

In `ContentView` we add two modifiers: one to show an alert dialog box when `vm.showOk` is `true`
and one to show `SigninView` when `vm.getSignedin` is `true`.
Replace the existing `.alert` modifier in `ContentView` with:
```swift
            .alert(vm.showError ? "LLM Error" : "Advisory", isPresented: Binding<Bool>(
                get: { vm.showError || vm.showOk },
                set: { _ in
                    vm.showError = false
                    vm.showOk = false
                }
            )) {
                Button("OK") {
                    vm.errMsg = ""
                }
            } message: {
                Text(vm.errMsg)
            }
```
We added an alert when `showOk = true` for better transparency into when the authorization
`ticket` is retrieved or restored. In production app, the `"Advisory"` alerts of `showOk`
is most likely not desirable as the operations should be transparent to the user.

To show `SigninView` when `vm.getSignedin` is `true`, add the following modifier right below
the `alert` modifier:
```swift
            .sheet(isPresented: Bindable(vm).getSignedin) {
                SigninView(isPresenting: Bindable(vm).getSignedin)
                    .presentationDetents([.fraction(0.25)])
                    .presentationDragIndicator(.hidden)
                    .interactiveDismissDisabled()
            }
```

<!-- div class="primer-spec-callout info" markdown="1">
At this point, we suggest you switch gear to work on your back end and return here after you've
completed your back end. You'll need the ID Token obtained from Google Sign-In to test your back
end, which is why we had you work on the front end up to this point first. 

The ID Token is the first argument passed to `addUser(_:errMsg:)` above. Put a break point in
`addUser(_:errMsg:)` and run your front end to this break point. In Xcode, mouse over the `idToken`
variable inside the `addUser(_:errMsg:)` function, then click on the `i` icon on the extreme right
of the box that pops up. The `idToken` will be displayed as plain text on yet another pop up box.
Click in the box, then select all and copy (⌘-A, ⌘-C). This is your `idToken` to be used when
testing your back end. <img src="https://reactive.eecs.umich.edu/img/Signin/iOS/idToken.png"
width="100%"> 
</div -->

# Keychain with biometric access control

We now store the authorization `ticket` obtained from the back end in iOS's Keychain, encrypted.
Keychain uses iPhone's `Secure Enclave` to hold our keys, with key access protected by biometric
authentication. Recall that the only purpose of the biometric check is to control access to the
stored `ticket` across invocations of the app. It doesn't make the sign-in process itself any more
secure.

<details markdown="1">
  <summary>Keychain and Secure Enclave</summary>
  
Keychain is used to store small encrypted data (such as passwords and `ticket`) in an SQLite
database. The key that encrypts the data itself is generated and stored in iPhone's `Secure
Enclave`. "Secure Enclave" or "trusted execution environment" (TEE) is a piece of hardware dedicated
to performing cryptographic functions and storing secret keys. It has a limited set of APIs. To use
it, you ask it to create a key for you. It returns a handle/alias for the key, but not the key
itself. You can give the hardware plain text to be encrypted using the key it is holding for you. Or
you give it encrypted text to be decrypted using the key under your name. The key itself never
leaves the hardware and you can only ask the hardware to do encryption or decryption, i.e., no other
functions that may be surfaces of attack.

Since the authorization `ticket` itself is not an encryption key, storing it encrypted in the
Keychain is sufficient for our need.
</details>

The following instructions are heavily based on [Using the iOS Keychain with
Biometrics](https://www.andyibanez.com/posts/ios-keychain-touch-id-face-id/).

## Permission

To request biometric check permission, add the `Privacy - Face ID Usage Description` key to your `Info` list:
> even if you only have Touch ID

- Click on your project name (first item in your Xcode Project Navigator (left) pane), then click on the `Info` tab.
- In the `Custom iOS Target Properties` section, right click (or ctl-click) any row in the table,
- choose `Add Row` ([screenshot](https://reactive.eecs.umich.edu/img/Audio/iOS/Info.png)), and 
- in the drop down menu, select `Privacy - Face ID Usage Description` and, in the `Value` field to the right enter a descriptive usage such as, "To access ticket in Keychain"

### <code>open(errMsg:showOk:)</code>

We define `open(errMsg:showOk:)` as an asynchronous method of the `Ticket` singleton in
`Ticket.swift`. When `ticket`'s expiration time is not the default Unix epoch (1/1/70), it indicates
that we have previously called `open(errMsg:showOk:)`, so we can just return without doing another
open. Add `open(errMsg:showOk:)` as a method of the `Ticket` singleton: 
```swift
    func open(errMsg: Binding<String>, showOk: Binding<Bool>) async {
        if expiration != Date(timeIntervalSince1970: 0.0) {
            // not first launch
            return
        }
        
        // check if ticket exists

    }
```

Next we search the Keychain for `ticket` and if it doesn't exist, we return
witout asking for biometric check. Otherwise we set up security enforcement
by the iOS kernel and secure enclave processor. Replace `// check if ticket exists` with:
```swift
        // check for ticket in KeyChain
        var searchFor: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrDescription: "Ticket", // check existence only
        ]

        var searchStatus = SecItemCopyMatching(searchFor as CFDictionary, nil)
        if searchStatus == errSecItemNotFound {
            errMsg.wrappedValue = "No previous Ticket found. Will acquire on sign in."
            showOk.wrappedValue = true
            return
        }

        let authContext = LAContext()

        // if simulator
        
        // search for ticket

```

<div class="primer-spec-callout info" markdown="1">

<b>Biometric prompt on simulator (optional)</b>

You can skip this part if you don't plan to run this tutorial on the iPhone simulator.

We explain the use of simulated biometric prompt in [Getting Started with iOS
Development](https://reactive.eecs.umich.edu/asns/getting-started-ios#signin). To use it, add the
following code to `open(errMsg:showOk:)` **and** `save(errMsg:showOk:)` methods where the `//
if simulator` comments are. Replace `<KEYCHAIN_OP>` in the following with "Open" or "Save""
respectively. 
```swift
        #if targetEnvironment(simulator)
        guard let _ = try? await authContext.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "to allow simulator to access KeyChain") else { errMsg.wrappedValue = "<KEYCHAIN_OP> Keychain failed"; return }
        #endif
```
</div>

The code search for an item of "generic password" security class in the Keychain. The item has attribute description of `"Ticket"`. If the item is found, we want both the value associated with the attribute and all of its other attributes to be returned. We also specify the date format to use. Replace `// search for ticket` comment with:
```swift
        // https://developer.apple.com/documentation/security/item-attribute-keys-and-values
        searchFor = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrDescription: "Ticket",
            kSecReturnData: true,
            kSecReturnAttributes: true,
            // Forces biometric authentication through the Secure Enclave hardware prompt
            kSecUseAuthenticationContext: authContext
        ]

        var itemRef: AnyObject?
        searchStatus = SecItemCopyMatching(searchFor as CFDictionary, &itemRef)
        guard searchStatus == errSecSuccess else {
            errMsg.wrappedValue = "Ticket.open search: \(String(describing: SecCopyErrorMessageString(searchStatus, nil) as String? ?? "authentication failed"))"
            return
        }    
    
        let df = DateFormatter()
        df.dateFormat="yyyy-MM-dd HH:mm:ss '+'SSSS"
    
        // ticket found
```

If the search is successful, store it in the `ticket` property of `Ticket` singleton, and store the `Label` attribute of the found item in the `expiration` property of `Ticket`. Replace `// ticket found` with the following code:
```swift
        if let item = itemRef as? NSDictionary,
            let data = item[kSecValueData] as? Data,
            let dateStr = item[kSecAttrLabel] as? String,
            let ticketExp = df.date(from: dateStr),
            let ticketCreator = item[kSecAttrCreator] as? String
        {
            creator = ticketCreator
            if Date() >= ticketExp {
                errMsg.wrappedValue = "Ticket from last session expired. Will re-acquire on sign in."
            } else {
                errMsg.wrappedValue = "Ticket available from last session."
                ticket = String(data: data, encoding: .utf8)
                expiration = ticketExp
            }
            showOk.wrappedValue = true
        } else {
            errMsg.wrappedValue = "Ticket found but invalid...deleting from KeyChain. Will re-acquire on sign in."
            await delete(errMsg: errMsg)
        }

```

### <code>save(errMsg:showOk:)</code>

Define `save(errMsg:showOk:)` as another method of the `Ticket` singleton:
```swift
    func save(errMsg: Binding<String>, showOk: Binding<Bool>) async {
        guard let ticketData = ticket?.data(using: .utf8) else {
            // no ticket to save.
            return
        }
        
        // check for ticket in KeyChain
        var item: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrDescription: "Ticket", // Check existence only
        ]
        
        var opStatus = SecItemCopyMatching(item as CFDictionary, nil)
        
        let authContext = LAContext() // push core security enforcement to iOS kernel and secure enclave processor
        
        // if simulator
        
        let df = DateFormatter()
        df.dateFormat="yyyy-MM-dd HH:mm:ss '+'SSSS"
        let expStr = df.string(from: expiration)

        // save ticket

       if (opStatus == errSecSuccess) {
          errMsg.wrappedValue = "Ticket saved"
          showOk.wrappedValue = true
       } else {
          errMsg.wrappedValue = "\(String(describing: SecCopyErrorMessageString(opStatus, nil) as String? ?? "Ticket save failed"))\nYou can use ticket, but will be asked to sign in again when Agent relaunch."
       }        
    }
```

If the `ticket` is found in the Keychain, we want to update it. The code to update the `ticket`
defines two dictionary variables: the `item` variable describing the item we want to update (in this
case an item of "generic password" security class with attribute description `"Ticket"`) and the
`updates` variable containing the fields of the item we want to update (in this case, the value
associated with the item and its `Label` and `Creator` attributes). Then we call the secure update
method, passing it the two dictionaries. Otherwise, if it's not found, we insert it. Replace `//
save ticket` comment with: 
```swift
        if opStatus == errSecSuccess {
            
            item = [
                kSecClass: kSecClassGenericPassword,
                kSecAttrDescription: "Ticket",
                // forces biometric authentication through the Secure Enclave hardware prompt
                kSecUseAuthenticationContext: authContext
            ]
            
            let updates: [CFString: Any] = [
                kSecValueData: ticketData,
                kSecAttrLabel: expStr,
                kSecAttrCreator: creator
            ]
            
            opStatus = SecItemUpdate(item as CFDictionary, updates as CFDictionary)
            
        } else if opStatus == errSecItemNotFound {
            let accessControl = SecAccessControlCreateWithFlags(
                nil,
                kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly,
                .userPresence,  // triggers biometric/pin check
                nil)!
            
            item = [
                kSecClass: kSecClassGenericPassword,
                kSecAttrDescription: "Ticket",
                kSecValueData: ticketData,          // ticket
                kSecAttrLabel: expStr,
                kSecAttrCreator: creator,
                kSecAttrAccessControl: accessControl,  // requires biometric check
                // forces biometric authentication through the Secure Enclave hardware prompt
                kSecUseAuthenticationContext: authContext
            ]
            
            opStatus = SecItemAdd(item as CFDictionary, nil)
        }

```
The `kSecAttrAccessControl: accessControl` field enables access control. The `.userPresence` flag
requires the user to be present, which translates to a FaceID or Touch ID check, depending on
availability, or, as fallback, prompt for passcode.

To test your implementation of Keychain storage, close your `Agent` app after signing in, re-launch it within your ticket's `lifetime` (which you set in the back end), and it should allow you to use the `ticket` without requiring sign in again. You may also want to play with shorter or longer ticket `lifetime` in the back end and see whether you're asked to sign in again when expected.

### <code>delete(errMsg:)<code>

Finally, add the `delete(_:)` method to the `Ticket` singleton to delete your Keychain entry. If the
back end fails to validate the presented `ticket`, you can force delete the `ticket` from your
Keychain to obtain a new one: 
```swift
    func delete(errMsg: Binding<String>) async {
        let item: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword,
            kSecAttrDescription: "Ticket",
        ]
        
        let delStatus = SecItemDelete(item as CFDictionary)
        if (delStatus != 0) {
            errMsg.wrappedValue += "\n\nTicket.delete: \(String(describing: SecCopyErrorMessageString(delStatus, nil)!))"
        } else {
            errMsg.wrappedValue += "Ticket: DELETED!"
        }
    }
```

Congratulations! You're done with the front end!

# Run and test to verify and debug

Once you have your back end set up, run your front end against your back end. **You will not get full credit if your front end is not set up to work with your back end!**

You may need to sign out from your Google account on your device to test Google Sign-In.  **On your development host**, open up your browser and go to a Google property, e.g., Gmail. At the upper right corner of your browser, click on your avatar icon and tap on `Manage your Google Account` button on the drop-down menu. Once in your `Google Account`, click on the `Security` menu on the left. In `Security`, scroll down until you see `Your devices` card. At the bottom of the card, click on `Manage your devices`. Find your device and click on the 3-vertical dot menu and select `Sign out`. On device, you'd have to sign out on the Google app.

# Front-end submission guidelines

Complete the [Track 2: Part 1](getting-started-github#part-1-start-on-the-macoswsl-laptop-frontend)
instructions of the Git repo branching guide to commit and push your work.

<div class="primer-spec-callout danger exclamation" markdown="1">

Verify that your Git repo is set up correctly: on your laptop, grab a new clone of your repo and build and run your submission to make sure that it works. You will get ZERO point if your tutorial doesn't build, run, or open.

**IMPORTANT:** If you work in a team, put your team mate's name and uniqname in your repo's `README.md` (click the pencil icon at the upper right corner of the `README.md` box on your git repo) so that we'd know. Otherwise, we could mistakenly think that you were cheating and accidentally report you to the Honor Council, which would be a hassle to undo. You don't need a `README.md` if you work by yourself.

Review your information on the [Tutorial and Project Links sheet](https://docs.google.com/spreadsheets/d/1hnqqtIbmLlJLKdGAZvjfyyQzgxWH-kdY2sbTVPzJF0g/edit?usp=sharing). If you've changed your teaming arrangement from previous tutorial's, please update your entry. If you're using a different GitHub repo from previous tutorial's, invite `eecsreactive@umich.edu` to your new GitHub repo and update your entry.
</div>

# References

- [Start integrating Google Sign-In into your iOS app](https://developers.google.com/identity/sign-in/ios/start-integrating)
- [Google Sign-in for iOS and macOS](https://swiftpackageindex.com/google/GoogleSignIn-iOS)
- [GIDAuthenticaton-getTokensWithHandler](https://developers.google.com/identity/sign-in/ios/reference/Classes/GIDAuthentication#-gettokenswithhandler:)
- [Bringing up the Google Signin Screen in SwiftUI](https://stackoverflow.com/a/68277747)
- [JWT (JSON Web Token) (in)security](https://research.securitum.com/jwt-json-web-token-security/)
- [Date](https://developer.apple.com/documentation/foundation/date)

## Secure Enclave
- [iOS Keychain: using Secure Enclave-stored keys](https://medium.com/@alx.gridnev/ios-keychain-using-secure-enclave-stored-keys-8f7c81227f4)
- [iOS Security](https://web.archive.org/web/20190729092058/https://www.apple.com/business/site/docs/iOS_Security_Guide.pdf)
- [Apple Platform Security](https://support.apple.com/guide/security/welcome/web)

## Keychain
- [Using the iOS Keychain in Swift](https://www.andyibanez.com/posts/using-ios-keychain-swift/)
- [Using the Keychain to Manage User Secrets](https://developer.apple.com/documentation/security/keychain_services/keychain_items/using_the_keychain_to_manage_user_secrets)
- [SecItemAdd(_:_:)](https://developer.apple.com/documentation/security/1401659-secitemadd)
- [SecItemCopyMatching(_:_:)](https://developer.apple.com/documentation/security/1398306-secitemcopymatching)
- [SecItemUpdate(_:_:)](https://developer.apple.com/documentation/security/1393617-secitemupdate)
- [Item Class Keys and Values](https://developer.apple.com/documentation/security/keychain_services/keychain_items/item_class_keys_and_values)
- [Item Attribute Keys and Values](https://developer.apple.com/documentation/security/keychain_services/keychain_items/item_attribute_keys_and_values)
- [Security Framework Result Codes](https://developer.apple.com/documentation/security/1542001-security_framework_result_codes)
- [Restricting Keychain Item Accessibility](https://developer.apple.com/documentation/security/keychain_services/keychain_items/restricting_keychain_item_accessibility)

## Biometric
- [Using the iOS Keychain with Biometrics](https://www.andyibanez.com/posts/ios-keychain-touch-id-face-id/)
- [Accessing Keychain Items with Face ID or Touch ID](https://developer.apple.com/documentation/localauthentication/accessing_keychain_items_with_face_id_or_touch_id)
- [Get the biometric authentication prompt for protected keychain items in the iOS simulator](https://blog.eidinger.info/get-the-biometric-authentication-prompt-for-protected-keychain-items-in-the-ios-simulator)

<hr>
Prepared by Wendan Jiang, Alexander Wu, Benjamin Brengman, Ollie Elmgren, Nowrin Mohamed, Xin Jie 'Joyce' Liu, Chenglin Li, Yibo Pi, and Sugih Jamin | Last updated: October 5th, 2026
