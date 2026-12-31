# Known bugs

Bugs that are known and not fixed. Remove an entry when it is fixed; the
changelog names the fix.

## Signing in to a second server signs the tabs of the first one out

The session cookie has one name for all ports of a host. Signing in to a new
server replaces the cookie of an older one, whose open tabs then stop working.
*(Noted 2026-12-30.)*

- Browsers do not separate cookies by port. A name with the port in it would
  keep them apart; behind a proxy the server does not know the port the browser
  uses, but any name that differs by server does.

## The web app opened from the terminal is sometimes old or broken

Opening the browser link from the terminal client sometimes showed an old or a
broken web app. *(User report 2026-12-30: the client was started after the build,
then "Continue in the browser". Never reproduced.)*

- Fixed on 2026-12-31: a running server sent the web app of a later build. It now
  keeps the one it was started with, and a page or terminal client of another
  build says so. This does not explain the report when the client started its own
  server after the build.
- Every start takes another port, and to the browser that is another site: theme,
  density, folds and the open right column are kept per address, so the web app
  comes up with its defaults and can look like an older one. A fixed port
  (`--port`) avoids that.
- If it happens again: does the page show the message about different builds, and
  what does "broken" look like (blank page, missing buttons, an error)?

## Subagents stay in the tree after a rewind that needed a full replay

When the agent rewinds to a position the chat does not hold, the chat loads the
transcript again. Subagents that the replay no longer names stay as past ones,
as after a reconnect: the client cannot tell a removed subagent from one the
agent does not replay. *(Noted 2026-12-31.)*
