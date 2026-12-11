---
layout: spec
---
# <tt>Go</tt> with <tt>Echo</tt>

### [Cover Page](llmHITL)
### [Back-end Page](llmHITL-backend)

## <tt>main.go</tt>

Change to your `harnessd` folder and edit the file `main.go`:
```console
server$ cd ~/agentic/harnessd
server$ vi main.go
```

Add the following libraries to the `import` block at the top of `main.go`:
```go
import (
    "context"
    //...
    "google.golang.org/api/idtoken"
)
```

In your `AppState` struct, add the following field to make the Google JSON Web Key Set validator
available to the `addagent` handler:
```go
    googleJWKS *idtoken.Validator
```

In the `main()` function, instantiate a new `Validator`:
```go
	validator, err := idtoken.NewValidator(context.Background())
	if err != nil {
	    log.Fatalf("ID Token new validator failed: %v", err)
	}
```
and assign it to the `googleJWKS` field when instantiating `AppState`:
```go
		googleJWKS: validator,
```

Now find the global variable `routes` and add this new route:
```go
        { "POST", "/addagent", app.addagent },
```

We need to prepare additional SQL statements to manage ticket storage in the database.
Add to your `type SQLStatements struct` these ticket related fields:
```go
	countExpiredTickets *sql.Stmt
	deleteExpiredTickets *sql.Stmt
	insertTicket *sql.Stmt
	selectTicket *sql.Stmt
```

In the `initDB()` function, add the following SQL statement preparations,
assign them to local variables:
```go
	countExpiredTickets, err := rdb.Prepare(
	    `SELECT COUNT(*) FROM tickets WHERE ? > (expiration + 300)`)
	if err != nil {	log.Fatalf("prepare countExpiredTickets failed: %v", err) }

	deleteExpiredTickets, err := wdb.Prepare(
	    `DELETE FROM tickets WHERE ? > expiration`)
	if err != nil {	log.Fatalf("prepare deleteExpiredTickets failed: %v", err) }

	insertTicket, err := wdb.Prepare(
	    `INSERT INTO tickets (ticket, creator, expiration) VALUES (?, ?, ?)`)
	if err != nil {	log.Fatalf("prepare insertTicket failed: %v", err) }

	selectTicket, err := rdb.Prepare(
	    `SELECT expiration FROM tickets WHERE ticket = ?`)
	if err != nil {	log.Fatalf("prepare selectTicket failed: %v", err) }
```
and use the local variables in the instantiation of `sqlStatements := SQLStatements`:
```go
		countExpiredTickets: countExpiredTickets,
		deleteExpiredTickets: deleteExpiredTickets,
		insertTicket: insertTicket,
		selectTicket: selectTicket,
```

We're done with `main.go`.  Save and exit the file.

## `handlers.go`

Edit `handlers.go`:
```console
server$ vi handlers.go
```

Add the following libraries to the `import` block at the top of `handlers.go`:
```go
import (
    "crypto/rand"    
    "encoding/hex"
    "time"
    // ...
)
```

Next add the following new `struct` to the end of file:
```go
type AgentAuth struct {
    ClientID string `json:"clientID"`
    IdToken  string `json:"idToken"`
}
```

Then add the `addagent()` function:
```go
func (app *AppState) addagent(c echo.Context) error {
    var agentAuth AgentAuth
	if err := c.Bind(&agentAuth); err != nil {
	    return logClientErr(c, http.StatusUnprocessableEntity, err)
	}

	ctx := c.Request().Context()

	// validate user's idToken and the Google client the idToken was issued to (using cached JWKS)
	idInfo, err := app.googleJWKS.Validate(ctx, agentAuth.IdToken, agentAuth.ClientID)
	if err != nil {
	    return logClientErr(c, http.StatusUnauthorized, err)
	}

	// create ticket

}
```
The function `addagent()` first receives a POST request containing a `ClientID` and `IdToken` from
the agent. It uses Google's `idtoken` package to validate the user's `IdToken`, passing along the
`ClientID` as required by Google. The validation process checks that `IdToken` hasn't expired and
is valid. If the token is invalid or has expired, a `401`, "Unauthorized" HTTP
error is returned to the front end. 

If `IdToken` is verified, the function create a `ticket` for the agent. The `ticket` is just
a hex-encoded 32-byte random number. The function also assigns a `lifetime` to the `ticket`. 
The `lifetime` is set to be no more than the total expected lifetime of the `IdToken`. During
the lifetime of a `ticket`, the user does not need to check the freshness of their `IdToken` with
Google. Replace `// create ticket` with: 
```go
	creator := "Profile NA"
	if name, ok := idInfo.Claims["name"].(string); ok {
		creator = name
	}

	random := make([]byte, 32)
	if _, err := rand.Read(random); err != nil {
		return logServerErr(c, err)
	}
	ticket := hex.EncodeToString(random)

	now := time.Now().Unix()
	lifetime := min((idInfo.Expires-now)+1, 180) // secs, up to max of 1800, idToken lifetime

	// insert ticket to database

```
During testing, setting `lifetime` to 1 minute allows faster triggering of the various use cases.
Longer `lifetime` leads to less frequent sign-in challenge for user, but also leaves open a larger
window of vulnerability.

The `ticket`, the creator's registered name obtained from the `idToken`, and the `ticket`'s
expiration time (`now+lifetime`) are then entered into the `tickets` table. At the same time, we take this oppotunity to do some house keeping to
remove all expired `tickets` from the database. Replace `// insert ticket to database` with: 
```go
	// clean up tickets table at most once every 5 minutes
	var expired int64
	err = app.sql.countExpiredTickets.QueryRowContext(ctx, now).Scan(&expired)
	if err == nil && expired > 10 {
		// if 10 or more entries have been stale for > 5 mins, run the greedy DELETE
		_, _ = app.sql.deleteExpiredTickets.ExecContext(ctx, now)
	}

	// insert ticket to database
	_, err = app.sql.insertTicket.ExecContext(ctx, ticket, creator, now+lifetime)
	if err != nil {
		return logClientErr(c, http.StatusNotAcceptable, err)
	}

	logOk(c, "NA", "NA")

	// return ticket, creator, lifetime 
	return c.JSON(http.StatusOK, struct {
		Ticket   string `json:"ticket"`
		Creator  string `json:"creator"`		
		Lifetime int64  `json:"lifetime"`
	}{
		Ticket:   ticket,
		Creator:  creator,		
		Lifetime: lifetime,
	})
```
The newly created `ticket`, the registered `creator` name, and the ticket's `lifetime` are returned
to the user as a JSON object. While we store the ticket's `expiration` time into the database to
ease expiration checking, we return its `lifetime` to the agent for its own computation of
expiration time.

We're done with `handlers.go`.  Save and exit the file.

## <tt>toolbox.go</tt>

Edit your `toolbox.go`:
```console
server$ vi toolbox.go
```

Add the following libraries to the `import` block at the top of `toolbox.go`:
```go
import (
    dbsql "database/sql"
    // ...
)
```

**Authorized weather tool schema**: we add a new resident tool on the back end, `get_weather_auth`.
To load the tool's schema, add the following line at the top-level of your `toolbox.go` file, for
example, below similar lines to ingest the `get_weather` tool:
```go
// the following line is not a comment
//go:embed tools/get_weather_auth.json
var WEATHER_AUTH_JSON string
```

Now **replace** the `get_weather` tool in your `Toolbox` creation in the `NewToolbox()` function with:
```go
			"get_weather_auth": { jsonToSchema(WEATHER_AUTH_JSON), getWeatherAuth },
```

The `getWeatherAuth()` function takes an authorization ticket in addition to the latitude and
longitude of the location for which the user wants to get the weather. It calls the `checkAuth()`
function to check the validity of the authorization ticket. If the ticket is valid, it simply calls
the original `getWeather()` with the provided lat/lon and returns what `getWeather()` returns.
```go
func getWeatherAuth(app *AppState, argv []string) (*string, error) {
	if err := checkAuth(app.sql, argv[0]); err != nil {
		return nil, err
	}

	return getWeather(app, argv[1:])
}
```

Here's the definition of the `checkAuth()` function:
```go
func checkAuth(sql *SQLStatements, ticket string) error {
    authErr := fmt.Errorf("401 Unauthorized: The ticket is invalid or expired. Ask the user if they want to try again. If so, you **MUST** call the get_auth tool again to get a fresh new ticket and retry the operation. DO NOT reuse any ticket in context/history that came before this message.")
	var exp int64
	now := time.Now().Unix()

	err := sql.selectTicket.QueryRow(ticket).Scan(&exp)
	if err == dbsql.ErrNoRows {
		return authErr
	} else if err != nil {
		return err
	}
	if now > exp {
		return authErr
	}
	return nil
}
```

We're done with `toolbox.go`.  Save and exit the file.

## Build and test run

Since we added new packages, you need to run:
```bash
server$ go get -u
```
before you can rebuild your server:
```console
server$ gobuild
```

:point_right:`Go` is a compiled language, like C/C++ and **unlike** Python, which is an 
interpreted language.  This means you **must** run `go build` **each and every time** 
you made changes to your code, for the changes to show up in your executable.

To run your server:
```console
server$ sudo ./harnessd
# Hit ^C to end the test
```

The cover back-end spec provides instructions for [Testing Google Sign-in](llmHITL-backend#testing-google-sign-in).

## References

- [Validating Google sign in ID token in Go](https://stackoverflow.com/a/67113050/)
- [Hash checksums: MD5, SHA-1, SHA-256](https://yourbasic.org/golang/hash-md5-sha256-string-file/)
- [JSON Web Token - exp, nbf, iat claims - convert DateTime to Unix time](https://kmatyaszek.github.io/2018/09/07/jwt-exp-convert-datetime-to-unix-timestamp.html)
- [What is the correct way to find the min between two integers in Go?](https://stackoverflow.com/a/27516559/)

<hr>
Prepared by Benjamin Brengman, Ollie Elmgren, Wendan Jiang, Alexander Wu, and Sugih Jamin | Last updated October 3rd, 2026
