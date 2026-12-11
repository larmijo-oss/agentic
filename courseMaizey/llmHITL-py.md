---
layout: spec
---
# <tt>Python</tt> with <tt>Starlette</tt>

### [Cover Page](llmHITL)
### [Back-end Page](llmHITL-backend)

To verify Google's ID Token, first change to your `harnessd` folder and install the Google API python client in your Python's virtual environment:
```bash
server$ cd ~/agentic/harnessd
server$ uv add google-api-python-client
```

## <tt>main.py</tt>

Edit the file `main.py`:
```console
server$ vi main.py
```

Add to the `import` block at the top of the file:
```py
from google.auth.transport.requests import Request
import requests
```

Instantiate a new `Session` to cache Google JSON Web Key Set and make it available to the `addagent` handler.
Add after the line `app.state.toolbox = Toolbox()`:
```py
app.state.googleJWKS = Request(session = requests.Session())
```

Now find the `routes` array and add this new route:
```py
    Route('/addagent', handlers.addagent, methods=['POST']),
```

We're done with `main.py`.  Save and exit the file.

## `handlers.py`

Edit your `handlers.py`:
```console
server$ vi handlers.py
```

Add the following libraries to the `import` block at the top of `handlers.py`:
```py
from google.oauth2 import id_token
import secrets
from starlette.concurrency import run_in_threadpool
import time
```
and update your import from `starlette.responses` to:
```py
from starlette.responses import Response as Reply, PlainTextResponse, StreamingResponse
```

Next add the following new `class` to the end of file:
```py
class AgentAuth(Struct):
    clientID: str
    idToken: str
```

Then add the `addagent()` function:
```py
async def addagent(request):
    clientIP = request.client.host if request.client else "Unknown"
    try:
        agentAuth = json.decode(await request.body(), type=AgentAuth)
    except DecodeError as err:
        return _logClientErr(clientIP, HTTPStatus.UNPROCESSABLE_ENTITY, f"Invalid JSON body: {err}")

    try: 
        # https://developers.google.com/identity/sign-in/ios/backend-auth#python
        # Collect user info from the Google idToken, verify_oauth2_token checks
        # the integrity of idToken and throws a "ValueError" if idToken or
        # clientID is corrupted or if user has been disconnected from Google
        # OAuth (requiring user to log back in to Google).
        # idToken has a lifetime of about 1 hour
        # Must have clock_skew_in_seconds=50, else python gets "token used too early"
        # Offload synchronous Google verification to threadpool to prevent blocking Granian.
        idInfo = await run_in_threadpool(
            id_token.verify_oauth2_token,
            agentAuth.idToken,              # validate user's idToken
            request.app.state.googleJWKS,
            audience=agentAuth.clientID,    # validate Google client the idToken was issued to
            clock_skew_in_seconds=50
        )
    except ValueError:
        return _logClientErr(clientIP, HTTPStatus.UNAUTHORIZED, "Unauthorized")   

    # create ticket

```
The function `addagent()` first receives a POST request containing a `clientID` and `idToken` from
the agent. It uses Google's `google.oauth2` package to validate the user's `idToken`, passing along the
`clientID` as required by Google. The validation process checks that `idToken` hasn't expired and
is valid. If the token is invalid or has expired, a `401`, "Unauthorized" HTTP
error is returned to the front end. 

If `idToken` is verified, the function create a `ticket` for the agent. The `ticket` is just
a hex-encoded 32-byte random number. The function also assigns a `lifetime` to the `ticket`. 
The `lifetime` is set to be no more than the total expected lifetime of the `idToken`. During
the lifetime of a `ticket`, the user does not need to check the freshness of their `idToken` with
Google. Replace `# create ticket` with: 
```py
    creator = idInfo.get('name', 'Profile NA')
    ticket = secrets.token_hex(32)

    now = int(time.time()) 
    lifetime = min((idInfo['exp'] - now) + 1, 180) # secs, up to max of 1800, idToken lifetime

    # insert ticket to database

```
During testing, setting `lifetime` to 1 minute allows faster triggering of the various use cases.
Longer `lifetime` leads to less frequent sign-in challenge for user, but also leaves open a larger
window of vulnerability.

The `ticket`, the creator's registered name obtained from the `idToken`, and the `ticket`'s
expiration time (`now+lifetime`) are then entered into the `tickets` table. At the same time, we take this oppotunity to do some house keeping to
remove all expired `tickets` from the database. Replace `# insert ticket to database` with: 
```py
    rwdb: aiosqlite.Connection = request.app.state.rwdb
    try:
        # clean up tickets table at most once every 5 minutes
        #async with rwdb.execute('SELECT COUNT(*) FROM tickets WHERE ? > (expiration + 300)', (now,)) as cur:
        #    row = await cur.fetchone()
        row = await (await rwdb.execute('SELECT COUNT(*) FROM tickets WHERE ? > (expiration + 300)', (now,))).fetchone()
        expired = row[0] if row else 0

        # if 10 or more entries have been stale for > 5 mins, run the greedy DELETE
        if expired > 10:
            await rwdb.execute('DELETE FROM tickets WHERE ? > expiration', (now,))

	    # insert ticket to database
        await rwdb.execute(
            'INSERT INTO tickets (ticket, creator, expiration) VALUES (?, ?, ?)', 
            (ticket, creator, now + lifetime)
        )

        # return ticket, creator, lifetime 
        return Reply(json.encode({
            'ticket': ticket, 
            'creator': creator, 
            'lifetime': lifetime
        }), media_type="application/json")
        
    except Exception as e:
        return _logServerErr(clientIP, str(e))
```
The newly created `ticket`, the registered `creator` name, and the ticket's `lifetime` are returned
to the user as a JSON object. While we store the ticket's `expiration` time into the database to
ease expiration checking, we return its `lifetime` to the agent for its own computation of
expiration time.

We're done with `handlers.py`.  Save and exit the file.

## <tt>toolbox.ts</tt>

Edit your `toolbox.ts`:
```console
server$ vi toolbox.ts
```

**Authorized weather tool schema**: we add a new resident tool on the back end, `get_weather_auth`.
To load the tool's schema, add the following line at the top-level of your `toolbox.py` file, for
example, below similar lines to ingest the `get_weather` tool:
```py
WEATHER_AUTH_JSON = pkgutil.get_data(__name__, "tools/get_weather_auth.json").decode("utf-8")
```

Now **replace** the `get_weather` tool in your `Toolbox` initializer with:
```py
            "get_weather_auth": Tool(json.decode(WEATHER_AUTH_JSON, type=OpenAIToolSchema), getWeatherAuth),
```

The `getWeatherAuth()` function takes an authorization ticket in addition to the latitude and
longitude of the location for which the user wants to get the weather. It calls the `checkAuth()`
function to check the validity of the authorization ticket. If the ticket is valid, it simply calls
the original `getWeather()` with the provided lat/lon and returns what `getWeather()` returns.
```py
async def getWeatherAuth(app: State, argv: list[str]) -> tuple[str | None, str | None]:
    err = await _checkAuth(app.rwdb, argv[0])
    if err is not None:
        return None, err

    return await getWeather(app, argv[1:])
```

Here's the definition of the `checkAuth()` function:
```py
async def _checkAuth(rwdb: aiosqlite.Connection, ticket) -> str | None:
    try:
        async with rwdb.execute(
            "SELECT expiration FROM tickets WHERE ticket = ?", (ticket,)
        ) as cur:
            row = await cur.fetchone()
        now = int(time.time())
        if row is None or now > row[0]:
            return "401 Unauthorized: The ticket is invalid or expired. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message."
        return None
    except Exception as e:
        return str(e)
```

We're done with `toolbox.py`.  Save and exit the file.

## Test run

To test run your server, launch it from the command line:
```console
server$ sudo su
# You are now root, note the command-line prompt changed from '$' or '%' to '#'.
# You can do a lot of harm with all of root's privileges, so be very careful what you do.
server# source .venv/bin/activate
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# granian --host 0.0.0.0 --port 443 --interface asgi --ssl-certificate /home/ubuntu/agentic/harnessd.crt --ssl-keyfile /home/ubuntu/agentic/harnessd.key --access-log --workers-kill-timeout 1 main:server
# Hit ^C to end the test
(harnessd) ubuntu@server:/home/ubuntu/agentic/harnessd# exit
# So that you're no longer root.
server$
```

The cover back-end spec provides instructions for [Testing Google Sign-in](llmHITL-backend#testing-google-sign-in).

## Reference

- [Authenticate with a back-end server](https://developers.google.com/identity/sign-in/android/backend-auth#python)
  > Once the mobile client obtained an ID Token from an SSO, it presents the ID Token to a back-end server. The back-end server must authenticate that ID Token.
- [SHA in Python](https://www.geeksforgeeks.org/sha-in-python/)
- [Token used too early error](https://stackoverflow.com/a/72977610/)

<hr>
Prepared by Benjamin Brengman, Ollie Elmgren, Wendan Jiang, Alexander Wu, and Sugih Jamin | Last updated October 3rd, 2026
