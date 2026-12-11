---
layout: spec
---
# Tutorial: llmHITL Back End

### [Cover Page](llmHITL)

We extend our `harnessd` back end to (1) receive a Google ID Token from the front end, check
the validity of the ID token, and, if the validity is confirmed, issue an authorization ticket.
For back-end tool requiring an authorization ticket, `harnessd` also checks the validity of
authorization ticket before performing the tool function.

Do NOT start work on your back end until you can obtain a Google ID Token using your front end. You
will need your Google ID Token to test your back end.

# Install updates

Remember to install updates available to your Ubuntu back end. When you ssh to your server and see
that `N` in the following login notice is not 0,
```bash
N updates can be applied immediately.
```
run the following:
```bash
server$ sudo apt update
server$ sudo apt upgrade
```

<div class="primer-spec-callout danger" markdown="1">
Failure to update your packages could lead to your solution **silently** not performing **at all**,
with no warning that it is because you haven't updated, and also makes you vulnerable to security
hacks.

Any time you see `*** System restart required ***` when you ssh to your server, **immediately** run:
```bash
server$ sync
server$ sudo reboot
```
Your ssh session will be ended at the server.  Wait a few minutes for the system to reboot before 
you ssh to your server again.
</div>

# APIs and protocol handshakes

When an agent submits its user's ID Token from Google, in the handler function for `/addagent` we
verify with Google that the token hasn't expired, and generate a new authorization `ticket`. From
Google we obtain the `name` registered with the given ID Token. We use this name as the `creator` of
the authorization ticket. We also compute a `lifetime` for the new `ticket`. We store the `ticket`,
the `creator`, and the `expiration` time into our database. We then return all three pieces of data
to the agent. If the ID Token verification failed, we return HTTP status code 401, "Unautorized" to
the agent.
> Every now and then, Google is not able to return the "registered" name associated with an
  otherwise valid ID Token. We do **not** treat this as an error, but simply use `"Profile NA"` as
  the `creator`.
>
> In a production app, we would probably want to remove the user from the back-end database when
  they sign out, and add a button to revoke Google Sign-in on the app. In this tutorial, we don't
  provide a means to sign out and revoke Google Sign-in.

To validate an authorization ticket presented to use a back-end tool, we simply check that it exists
in the database and that its lifetime has not expired. If validation fails, we return an error
message with HTTP status code 401, "Unauthorized" to the LLM making the tool call.

# Updating database schema

Launch an interactive SQLite session to update our database schema:
```bash
server$ cd ~/agentic/harnessd
server$ sqlite3 harnessd.db
```

We add a `tickets` table to store the authorization tickets, their creators, and their expiration
times, along with its creation time. Note that when returning a ticket created by `harnessd` we
return the ticket's lifetime, but we store the expiration time of the ticket in the database, to
ease expiration checking. Then we create an index to ensure efficient search of expiration times.
```sql
sqlite> CREATE TABLE tickets (
    ticket TEXT PRIMARY KEY,
    creator TEXT NOT NULL,
    expiration INTEGER NOT NULL,
    ticket_ts INTEGER NOT NULL DEFAULT (unixepoch())
);
sqlite> CREATE INDEX tixex_idx ON tickets(expiration);
```

To view `tickets` table with the expiration and timestamps in local time:
```sql
sqlite> CREATE VIEW tix_tz AS SELECT ticket, creator, 
    datetime(expiration, 'unixepoch', 'localtime') AS expiration, 
    datetime(ticket_ts, 'unixepoch', 'localtime') AS ticket_ts FROM tickets;
```

# Tool definition JSON files

We add one new back-end resident tool: `get_weather_auth`:
```console
server$ cd ~/agentic/harnessd/tools
server$ vi tools/get_weather_auth.json
```
Put the following JSON schema in your `get_weather_auth.json`:
```json
{
    "type": "function",
    "function": {
        "name": "get_weather_auth",
        "description": "Get current temperature, requiring authorization ticket",
        "parameters": {
            "type": "object",
            "properties": {
                "ticket": {
                    "type": "string",
                    "description": "Authorization ticket obtained from get_auth tool"
                },
                "latitude": {
                    "type": "string",
                    "description": "latitude of location of interest"
                },
                "longitude": {
                    "type": "string",
                    "description": "longitude of location of interest"
                }
            },
            "required": [
                "ticket",
                "latitude",
                "longitude"
            ]
        }
    }
}
```

# Web server

We now prepare the `harnessd` back end to handle issue authroziation ticket to authenticated agents.

Assuming you have set up the repo for this tutorial while working on the front end, follow the
[Track 2: Part 2](getting-started-github#part-2-complete-on-the-ubuntu-server-backend) instructions
to set up the repo for the back end. Then please click the relevant link for the web framework of
your choice:

<span style="display:block;text-align:center">| 
    [Go](llmHITL-go) | [Python](llmHITL-py) | [Rust](llmHITL-rs) | [TypeScript](llmHITL-ts) |
</span>

and return here to resume the server setup once you have your web framework set up.

# Testing Google Sign-in

To test your implementation, you'd need your `idToken`. Put a debugging breakpoint at the start of your front end's `Rein.addAgent()` function. The `idToken` parameter passed to `Rein.addAgent()` is your `idToken`.

<details markdown="1">
  <summary>ID Token on iOS</summary>

  For iOS, on Xcode, mouse over the `idToken` variable inside the `addAgent(_:username:errMsg:)` function, then click on the `i` icon on the extreme right of the box that pops up.  The `idToken` will be displayed as plain text on yet another pop up box.  Click in the box, then select all and copy (⌘-A, ⌘-C). This is your `idToken`.
  <img src="https://reactive.eecs.umich.edu/img/Signin/iOS/idToken.png" width="100%">
</details>

Create a new HTTP POST request to `/addagent` with your Google ID Token (`idToken`) and your front end's Google Client ID (`clientID`):
```json
{
    "clientID": "YOUR_CLIENT_ID",
    "idToken": "YOUR_GOOGLE_ID_TOKEN"
}
```

Adding agent with an invalid token results in HTTP status code `401: Unauthorized` error, while a valid Google ID Token results in HTTP status code `200` with a payload body with a `ticket`, its `creator`, and `lifetime`. That's it! You're now all set up on the back end for `harnessd`!

<div class="primer-spec-callout info" markdown="1">

:point_right:**WARNING: You will not get full credit if your front end is not set up to work with your back end!**

Everytime you rebuild your Go or Rust server or make changes to either of your JavaScript or Python files, you need to restart `harnessd`:
```bash
server$ sudo systemctl restart harnessd
```

:warning:Leave your `harnessd` running until you have received your tutorial grade.

:point_right:**TIP**:
```bash
server$ sudo systemctl status harnessd
```
is your **BEST FRIEND** in debugging your server. If you get an HTTP error code `500 Internal Server Error` or if you just don't know whether your HTTP request has made it to the server, first thing you do is run `sudo systemctl status harnessd` on your server and study its output, including any error messages and debug printouts from your server.
</div>

That's all we need to do to prepare the back end. Before you return to work on your 
front end, wrap up your work here by submitting your files to GitHub.

# Submitting your back end

Follow Step 4 of the [Track 2: Part 2](getting-started-github#part-2-complete-on-the-ubuntu-server-backend) instructions above to commit and push your backend. Then follow instructions in [Track 2: Part 3](getting-started-github#part-3-final-laptop-catch-up-sync) section to wrap up your work.

:warning:Go to the GitHub website to confirm that your back-end files have been uploaded to your GitHub repo. 

Congratulations! You've completed the back end modifications necessary to support authenticated agents!

<hr>
Prepared by Benjamin Brengman, Ollie Elmgren, Wendan Jiang, Alexander Wu, and Sugih Jamin | Last updated October 26th, 2026
