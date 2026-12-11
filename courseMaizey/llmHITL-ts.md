---
layout: spec
---
# <tt>TypeScript</tt> with <tt>Express</tt>

### [Cover Page](llmHITL)
### [Back-end Page](llmHITL-backend)

To verify Google's ID Token, first change to your `harnessd` folder and add the Google API python client as a dependency:
```bash
server$ cd ~/agentic/harnessd
server$ pnpm install google-auth-library
```
This should add the following lines to the `dependencies` block of your `package.json`:
```json
    "google-auth-library": "^11.1.0",
```

## <tt>main.ts</tt>

Edit the file `main.ts`:
```console
server$ vi main.ts
```

Add the following libraries to the `import` block at the top of `main.ts`:
```ts
import { OAuth2Client } from 'google-auth-library'
```

In your `FastifyInstance` interface augmentation, add the following property after `toolbox: Toolbox`:
```ts
        googleJWKS: OAuth2Client
```
Instantiate a new `OAuth2Client` and attach it to the `Fastify` instance to make the Google JSON Web Key Set validator
available to the `addagent` handler. Add the following line below `.decorate('toolbox', new Toolbox()`:
```ts
        .decorate('googleJWKS', new OAuth2Client())
```

Now find the initialization of `app` and add this route right:
```ts
        .post('/addagent', handlers.addagent)
```

We need to prepare additional SQL statements to manage ticket storage in the database. In the
`initDB()` function, validate and byte-compile some additional SQL statement(s) and add them to the
`sqlStatements` variable: 
```ts
        countExpiredTickets: rwdb.prepare(
            `SELECT COUNT(*) FROM tickets WHERE ? > (expiration + 300)`
        ),
        deleteExpiredTickets: rwdb.prepare(
            `DELETE FROM tickets WHERE ? > expiration`
        ),
        insertTicket: rwdb.prepare(
            `INSERT INTO tickets (ticket, creator, expiration) VALUES (?, ?, ?)`
        ),
        selectTicket: rwdb.prepare(
            `SELECT expiration FROM tickets WHERE ticket = ?`
        ),
```

We're done with `main.ts`. Save and exit the file.

### `handlers.ts`

Edit `handlers.ts`:
```console
server$ vi handlers.ts
```

Add to the following import at the top of `handlers.ts`:
```ts
import { randomBytes } from 'crypto'
```


Next add the following new type, to the end of the file:
```ts
type AgentAuth = {
    clientID: string
    idToken: string
}
```

Then add the `addagent()` function:
```ts
export const addagent: Http2RouteHandler = async function (request, reply) {
    const agentAuth = request.body as AgentAuth;

    let idInfo
    try {
        // automatically uses cached JWKS
        idInfo = (await this.googleJWKS.verifyIdToken({
            idToken: agentAuth.idToken,     // validate user's idToken
            audience: agentAuth.clientID,   // validate Google client the idToken was issued to
        })).getPayload()
    } catch (error) {
        return logErr(request, reply, HttpStatus.UNAUTHORIZED, `Unauthorized: ${error}`)
    }

    if (!idInfo) {
        return logErr(request, reply, HttpStatus.UNAUTHORIZED, "Invalid token payload")
    }

    // create ticket
    
}
```
The function `addagent()` first receives a POST request containing a `clientID` and `idToken` from
the agent. It uses Google's `google_auth_library` package to validate the user's `idToken`, passing along the
`clientID` as required by Google. The validation process checks that `idToken` hasn't expired and
is valid. If the token is invalid or has expired, a `401`, "Unauthorized" HTTP
error is returned to the front end. 

If `idToken` is verified, the function create a `ticket` for the agent. The `ticket` is just
a hex-encoded 32-byte random number. The function also assigns a `lifetime` to the `ticket`. 
The `lifetime` is set to be no more than the total expected lifetime of the `idToken`. During
the lifetime of a `ticket`, the user does not need to check the freshness of their `idToken` with
Google. Replace `// create ticket` with: 
```ts
    const creator = idInfo.name ?? "Profile NA"
    const ticket = randomBytes(32).toString('hex')
    
    const now = Math.floor(Date.now() / 1000)
    const lifetime = Math.min((idInfo.exp - now) + 1, 180) // secs, up to max of 1800, idToken lifetime

	// insert ticket to database

```
During testing, setting `lifetime` to 1 minute allows faster triggering of the various use cases.
Longer `lifetime` leads to less frequent sign-in challenge for user, but also leaves open a larger
window of vulnerability.

The `ticket`, the creator's registered name obtained from the `idToken`, and the `ticket`'s
expiration time (`now+lifetime`) are then entered into the `tickets` table. At the same time, we take this oppotunity to do some house keeping to
remove all expired `tickets` from the database. Replace `// insert ticket to database` with: 
```ts
    try {
        // clean up tickets table at most once every 5 minutes
        const row = this.sql.countExpiredTickets.get(now) as Record<string, number> | undefined
        const expired = (row ? Object.values(row)[0] : 0) ?? 0
        
        if (expired > 10) {
            // if 10 or more entries have been stale for > 5 mins, run the greedy DELETE
            this.sql.deleteExpiredTickets.run(now)
        }

	    // insert ticket to database
        this.sql.insertTicket.run(ticket, creator, now + lifetime)

	    // return ticket, creator, lifetime 
        return reply.send({
            ticket: ticket, 
            creator: creator,
            lifetime: lifetime
        })
    } catch (error: any) {
        return logErr(request, reply, HttpStatus.INTERNAL_SERVER_ERROR, error.message)
    }
```
The newly created `ticket`, the registered `creator` name, and the ticket's `lifetime` are returned
to the user as a JSON object. While we store the ticket's `expiration` time into the database to
ease expiration checking, we return its `lifetime` to the agent for its own computation of
expiration time.

We're done with `handlers.ts`.  Save and exit the file.

## <tt>toolbox.ts</tt>

Edit your `toolbox.ts`:
```console
server$ vi toolbox.ts
```

**Authorized weather tool schema**: we add a new resident tool on the back end, `get_weather_auth`.
To load the tool's schema, add the following line at the top-level of your `toolbox.ts` file, for
example, below similar lines to ingest the `get_weather` tool:
```ts
import WEATHER_AUTH_SCHEMA from './tools/get_weather_auth.json' with { type: 'json' }
```

Now **replace** the `get_weather` tool in your `Toolbox` constructor with:
```ts
            [ "get_weather_auth", { schema: WEATHER_AUTH_SCHEMA as OpenAIToolSchema, function: getWeatherAuth } ],
```

The `getWeatherAuth()` function takes an authorization ticket in addition to the latitude and
longitude of the location for which the user wants to get the weather. It calls the `checkAuth()`
function to check the validity of the authorization ticket. If the ticket is valid, it simply calls
the original `getWeather()` with the provided lat/lon and returns what `getWeather()` returns.
```ts
export async function getWeatherAuth(app: FastifyHttp2Instance, argv: string[]): Promise<[string?, string?]> {
    const [ticket, ...args] = argv
    if (!ticket) return [undefined, "No authorization ticket"]
    const err = checkAuth(app.sql, ticket)
    if (err instanceof Error) return [undefined, err.message]

    return getWeather(app, args)
}
```

Here's the definition of the `checkAuth()` function:
```ts
function checkAuth(sql: FastifyHttp2Instance['sql'], ticket: string): Error | null { 
    try {
        const row = sql.selectTicket.get(ticket) as [number] | undefined
        return !row || Math.floor(Date.now() / 1000) > row[0]
            ? Error("401 Unauthorized: The ticket is invalid or expired. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message.")
            : null
    } catch (error) {
        return error as Error
    }
}
```

We're done with `toolbox.ts`.  Save and exit the file.

## Build and test run

To build your server, transpile TypeScript into JavaScript:
```console
server$ pnpm build
```

<!-- Node may give the warning, `[DEP0040] DeprecationWarning: The 'punycode' module 
is deprecated.` This is due to `google-auth-library`'s use of `punycode`. Hopefully 
it will be upgraded in its next release. -->

:point_right:`TypeScript` is a compiled language, like C/C++ and **unlike** JavaScript and Python, which are an interpreted languages.  This means you **must** run `pnpm build` **each and every time** you made changes to your code, for the changes to show up when you run `node`.

To run your server:
```console
server$ sudo node main.js
# Hit ^C to end the test
```

The cover back-end spec provides instructions for [Testing Google Sign-in](llmHITL-backend#testing-google-sign-in).

## References

- [Authenticate with a back-end server](https://developers.google.com/identity/sign-in/ios/backend-auth#node.js)
- [Node.js -- Calculate a SHA256 Hash](https://futurestud.io/tutorials/node-js-calculate-a-sha256-hash)

<hr>
Prepared by Benjamin Brengman, Ollie Elmgren, Wendan Jiang, Alexander Wu, and Sugih Jamin | Last updated October 3rd, 2026
