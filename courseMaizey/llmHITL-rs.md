---
layout: spec
---
# <tt>Rust</tt> with <tt>axum</tt>

### [Cover Page](llmHITL)
### [Back-end Page](llmHITL-backend)

Install `libssl`:
```bash
server$ sudo apt install libssl-dev
```

Change to your `harnessd` folder and edit `Cargo.toml`:
```console
server$ cd ~/agentic/harnessd
server$ vi Cargo.toml
```
and add the following dependencies:
```toml
# . . .
chrono = { version = "0.4.45", features = ["serde"] }
hex = "0.4.3"
google-oauth = "1"
```

Save and exit `Cargo.toml`. 

## <tt>main.rs</tt>

Edit the file `main.rs`:
```console
server$ vi src/main.rs
```

Add the following additional imported crate/module at the top of your `src/main.rs`:
```rs
use google_oauth::AsyncClient;
```

In your `AppState`, add the following field to make the Google JSON Web Key Set validator
available to the `addagent` handler:
```rs
    googleJWKS: AsyncClient,
```

In the `main()` function, instantiate a new validator and assign it to this field when instantiating `AppState`:
```rs
        googleJWKS: AsyncClient::new(""),
```

Now find the `router = Router::new()` instantiation in the `main()` function and add this route:
```rs
        .route("/addagent", post(handlers::addagent))
```

We're done with `main.rs`.  Save and exit the file.

## `handlers.rs`

Edit `handlers.rs`:
```console
server$ vi src/handlers.rs
```

Add the following additional crates/modules at the top of your `src/handlers.rs`:
```rs
use chrono::Utc;
use hex::encode;
use rand::Rng;
```
then add the following crate/module in the `use std::{}` block:
```rs
use std::{
    // . . .
    cmp::min,
    // . . .
};
```

Next add the following new `struct` to the end of file:
```rs
#[derive(Debug, Deserialize)]
pub struct AgentAuth {
    clientID: String,   // validate app
    idToken: String,    // validate user
}

```

Then add the `addagent()` function:
```rs
pub async fn addagent(
    State(app): State<AppState>,
    ConnectInfo(clientIP): ConnectInfo<SocketAddr>,
    Json(agentAuth): Json<AgentAuth>,
) -> Result<Json<impl Serialize>, (StatusCode, String)> {
    // validate user's idToken (using cached JWKS)
    let idInfo = app
            .googleJWKS
            .validate_id_token(&agentAuth.idToken)
            .await
            .map_err(|err| {
                logClientErr(&clientIP, StatusCode::UNAUTHORIZED, err.to_string())
            })?;

    // validate Google client the idToken was issued to
    if idInfo.aud != agentAuth.clientID {
            return Err(logClientErr(
                &clientIP,
                StatusCode::UNAUTHORIZED,
                "idToken not issued to agent".to_string(),
            ));
        }

    // create ticket
    
}
```
The function `addagent()` first receives a POST request containing a `clientID` and `idToken` from
the agent. It uses Google's `google-oauth` crate to validate the user's `idToken`, passing along the
`clientID` as required by Google. The validation process checks that `idToken` hasn't expired and
is valid. If the token is invalid or has expired, a `401`, "Unauthorized" HTTP
error is returned to the front end. 

If `idToken` is verified, the function create a `ticket` for the agent. The `ticket` is just
a hex-encoded 32-byte random number. The function also assigns a `lifetime` to the `ticket`. 
The `lifetime` is set to be no more than the total expected lifetime of the `idToken`. During
the lifetime of a `ticket`, the user does not need to check the freshness of their `idToken` with
Google. Replace `// create ticket` with: 
```rs
    let creator = idInfo.name.unwrap_or_else(|| "Profile NA".to_string());

    let mut random = [0u8; 32];
    rand::rng().fill_bytes(&mut random);
    let ticket = encode(random);

    let now = Utc::now().timestamp();
    let lifetime = min((idInfo.exp as i64 - now) + 1, 180); // secs, up to max of 1800, idToken lifetime

    // insert ticket to database
    
```
During testing, setting `lifetime` to 1 minute allows faster triggering of the various use cases.
Longer `lifetime` leads to less frequent sign-in challenge for user, but also leaves open a larger
window of vulnerability.

The `ticket`, the creator's registered name obtained from the `idToken`, and the `ticket`'s
expiration time (`now+lifetime`) are then entered into the `tickets` table. At the same time, we take this oppotunity to do some house keeping to
remove all expired `tickets` from the database. Replace `// insert ticket to database` with: 
```rs
    // clean up tickets table at most once every 5 minutes
    let expired: (i64,) =
        query_as("SELECT COUNT(*) FROM tickets WHERE ? > (expiration + 300)")
            .bind(&now)
            .fetch_one(&app.wdb)
            .await
            .unwrap_or((0,));

    // if 10 or more entries have been stale for > 5 mins, run the greedy DELETE
    if expired.0 > 10 {
        let _ = query("DELETE FROM tickets WHERE ? > expiration")
            .bind(&now)
            .execute(&app.wdb)
            .await;
    }

    // insert ticket to database
    query("INSERT INTO tickets (ticket, creator, expiration) VALUES (?, ?, ?)")
        .bind(&ticket)
        .bind(&creator)
        .bind(&(now + lifetime))
        .execute(&app.wdb).await
        .map_err(|err| logClientErr(&clientIP, StatusCode::NOT_ACCEPTABLE, err.to_string()))?;

    logOk(&clientIP, "NA", "NA");

    // return ticket, creator, lifetime 
    #[derive(Serialize)]
    struct Ticket {
        ticket: String,
        creator: String,
        lifetime: i64,
    }
    Ok(Json(Ticket {
        ticket,
        creator,
        lifetime,
    }))
```
The newly created `ticket`, the registered `creator` name, and the ticket's `lifetime` are returned
to the user as a JSON object. While we store the ticket's `expiration` time into the database to
ease expiration checking, we return its `lifetime` to the agent for its own computation of
expiration time.

We're done with `handlers.rs`.  Save and exit the file.

## <tt>toolbox.rs</tt>

Edit your `toolbox.rs`: 
```console
server$ vi src/toolbox.rs
```

Add the following `use` imports at the top of the file:
```rs
use chrono::Utc;        // LLMHITL
use sqlx::{
    sqlite::SqlitePool,
    query_as
};
```

**Authorized weather tool schema**: we add a new resident tool on the back end, `get_weather_auth`.
**Replace** the `get_weather` tool in your `Toolbox`'s `new()` function's `tools` variable `HashMap` with:
```rs
            (
                "get_weather_auth".to_string(),
                Tool {
                    schema: from_str(include_str!("../tools/get_weather_auth.json"))
                        .expect("Failed to parse get_weather_auth tool schema"),
                    function: Box::new(|app, argv| {
                        async { getWeatherAuth(app, argv).await }.boxed()
                    }),
                },
            ),
```

The `getWeatherAuth()` function takes an authorization ticket in addition to the latitude and
longitude of the location for which the user wants to get the weather. It calls the `checkAuth()`
function to check the validity of the authorization ticket. If the ticket is valid, it simply calls
the original `getWeather()` with the provided lat/lon and returns what `getWeather()` returns.
```rs
pub async fn getWeatherAuth(app: &AppState, argv: &[String]) -> Result<Option<String>, String> {
    checkAuth(&app.rdb, &argv[0]).await?;
    getWeather(app, &argv[1..]).await
}
```

Here's the definition of the `checkAuth()` function:
```rs
async fn checkAuth(rdb: &SqlitePool, ticket: &str) -> Result<bool, String> {
    let authErr = "401 Unauthorized: The ticket is invalid or expired. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message.";

    let row: Option<(i64,)> = query_as("SELECT expiration FROM tickets WHERE ticket = ?")
        .bind(ticket)
        .fetch_optional(rdb)
        .await
        .map_err(|e| e.to_string())?;
    let exp = row.ok_or_else(|| authErr.to_string())?.0;
    let now = Utc::now().timestamp();
    if now > exp {
        Err(authErr.to_string())
    } else {
        Ok(true)
    }
}
```

We're done with `toolbox.rs`.  Save and exit the file.

## Build and test run

To build your server, first install `pkg-config` so that `cargo` can find 
our installation of `openssl`.
```bash
server$ sudo apt install pkg-config
server$ cargo update
server$ cargo build --release
```

:point_right:`Rust` is a compiled language, like C/C++ and **unlike** Python, which is an 
interpreted language.  This means you **must** run `cargo build` **each and every time**
you made changes to your code, for the changes to show up in your executable.

To run your server:
```console
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover back-end spec provides instructions for [Testing Signin](signin-backend#testing-signin).

## References

- [Crate openidconnect](https://docs.rs/openidconnect/2.3.2/openidconnect/)
- [JsonWebKeySet](https://docs.rs/openidconnect/2.3.2/openidconnect/struct.JsonWebKeySet.html)
- [IdToken.claims()](https://docs.rs/openidconnect/2.3.2/openidconnect/struct.IdToken.html#method.claims)
- [IdTokenClaims](https://docs.rs/openidconnect/2.3.2/openidconnect/struct.IdTokenClaims.html)
- [OpenID Connect Library for Rust](https://github.com/ramosbugs/openidconnect-rs)

<hr>
Prepared by Benjamin Brengman, Ollie Elmgren, Wendan Jiang, Alexander Wu, and Sugih Jamin | Last updated October 3rd, 2026
