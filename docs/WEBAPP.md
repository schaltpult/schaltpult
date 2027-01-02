# Standalone web app

The standalone surface runs the **same** agent chats as the VS Code extension,
served to a local browser over loopback HTTP + WebSocket. It is an additional
delivery target — the native VSIX is unchanged and remains supported.
The server↔client wire contract (HTTP routes, WebSocket frames, commands and
their authority rules) is specified in `docs/WIRE-PROTOCOL.md`.

**Run it sandboxed.** The server spawns real agent child processes under its
user account and credentials. There are no per-user accounts; an optional
single-operator password gate can be enabled locally (see **Authorization**).
Run the web app and the agents it spawns inside a
sandbox — ideally a dedicated virtual machine — especially for untrusted
repositories or agents. The loopback default is a convenience, not a
security boundary.

## Baseline

- **Node ≥ 24** (the packaged `devEngines.runtime` baseline) is recommended;
  **Bun ≥ 1.5** is supported through the packaged launcher `bin/schaltpult-web`.
  Node 24 LTS is the supported floor; the extension itself targets VS Code
  `^1.125.0`. Building and packaging need Node ≥ 24.
- A modern browser. Development and the automated tests use Chromium;
  Firefox, Safari and other modern browsers are expected to work but are not
  covered by the test suite.
- Linux/macOS/Windows can run the server, but **Linux is the only tested and
  evidenced platform** (Linux Chromium; not native-editor, Windows or
  assistive-technology evidence). macOS is expected to work but is untested.
  On Windows, run the server and its agents inside **WSL2** rather than
  natively.

## Checkout, build and start

```bash
npm ci
npm run typecheck
npm run build:vscode        # native extension + webviews
npm run build:standalone # server, web app and terminal client
npm run set-webapp-auth # optional: password sign-in (needs the build)
npm run start:web       # same as: node dist/server/main.js
node dist/server/main.js
```

`node dist/server/main.js --help` (or `-h`; with npm: `npm run start:web -- --help`)
prints every server option and exits without starting the server.

The standalone package (`npm run package:standalone`) holds the server, the web
app and the terminal client, already built: extract it and run
`bin/schaltpult-web` or `bin/schaltpult-tui`. They use Node, or Bun when Node is
not installed; `--node` or `--bun` chooses one. All other options go to the
program, for example `bin/schaltpult-web --port 8080`.

`start:web` prints one line: the loopback URL (for example
`http://127.0.0.1:41234/#<one-time-token>`). Open it in a browser on the same
machine. By default the server binds loopback only; it is not reachable from
other hosts.

`--port 0` (the default in tests) chooses an ephemeral port. The URL is the only
place the one-time token appears.

`npm run set-webapp-auth` (runs `node dist/server/main.js --set-auth`) is
optional and requires the normal build. It prompts for a username and a hidden
password, writes `~/.config/schaltpult/auth.json` (mode `0600`, directory `0700`,
atomic write) and takes effect on the next server start. See **Optional password
sign-in** below.

`--host <address>` binds a specific address instead — e.g. `--host 0.0.0.0`
for a VM whose browser runs on the host, or the WireGuard interface address
for a phone over a VPN tunnel. A wildcard bind (`0.0.0.0` or `::`)
prints one URL per non-internal IPv4 address; any other address prints only
its own line. Binding a non-loopback host prints a warning on stderr, exposes
the server to the network and relaxes the `Host`-header check from the exact loopback
allowlist to a port match (the token/session, `Origin` and fetch-site checks
are unchanged). **Never open or port-forward the Schaltpult port to the
internet.** For phone access put the phone and server on a VPN — WireGuard in
particular — and expose only the VPN port.

## Authorization

1. The first navigation carries a **256-bit one-time fragment token**: the
   server prints the URL containing it on stdout at startup
   (`http://<host>:<port>/#<token>`, one line per bound address when binding a
   wildcard host). The page exchanges it for a host-only, `HttpOnly`,
   `SameSite=Strict` session cookie and clears the fragment from history.
2. Additional tabs and refreshes reuse the cookie; a full stop/start rotates it.
   The token is single-use: a second exchange fails.
3. Session access requires an exact `Host` and `Origin` match and a non-cross
   site fetch. There is no CORS/preflight surface.
4. Closing the last page drops only the connection lease. Live chats,
   requests and agent processes keep running on the server.

The token grants **access**, never **launch authority** — see Consent.
This is transport access control, **not a multi-user account system**: there are
no per-user identity, projects, consent or isolation. Anyone who holds a valid
session cookie — on your machine or on the network you bind it to — can drive
your agents under its user account and credentials. The server is built for a
browser on the same machine: do not bind it directly to public or shared-network
addresses, and **never open or port-forward the Schaltpult port to the
internet**. For remote access — including a phone browser — put the peer and
server on a VPN (WireGuard in particular) and keep the Schaltpult port inside
the tunnel; otherwise keep the server on loopback and put an authenticating
reverse proxy with TLS in front (see
[Behind an HTTPS reverse proxy](#behind-an-https-reverse-proxy)), or forward a
single port over SSH.

### Behind an HTTPS reverse proxy

Name the address that browsers use, once, and restart the server:

```sh
schaltpult-web --set-auth --public-origin https://chat.example.com
schaltpult-web --port 8080
```

The proxy only has to pass `Host` and `Origin` through. Caddy does that by
itself:

```caddyfile
chat.example.com {
    reverse_proxy 127.0.0.1:8080
}
```

Repeat `--public-origin` when browsers use several addresses, such as a name at
home and the address in a VPN; the proxy must serve each of them. In `auth.json`,
`publicOrigin` is then a list instead of one address. There is no option that
accepts every address.

To change the addresses later and keep the password:

```sh
schaltpult-web --add-public-origin https://10.0.0.5:8443
schaltpult-web --remove-public-origin https://chat.example.com
```

Both are repeatable, go together and take `--auth-file`. They print the saved
addresses and count from the next server start.

When the server refuses an address, the browser shows only
`{"error":"forbidden"}`. The server's log on stderr names the `Host` and `Origin`
it received and the addresses it accepts, at most one line in 10 seconds.

The server then also accepts exactly this `Host` together with exactly this
`https` `Origin`, on a loopback bind, too, and offers the address in sign-in
links. `X-Forwarded-*` headers are ignored, because any client can send them.
The address needs its own host name; a path below another site does not work. If
the proxy runs on another computer or in a container, the server needs `--host`,
and the way between the two is plain HTTP.

### Optional password sign-in

Password sign-in is **off unless a credential file is configured**. The token
URL stays alongside it: it is still printed on startup and still works once per
runtime.

- **Setup.** `npm run set-webapp-auth` (`node dist/server/main.js --set-auth`,
  or `--set-auth` of `schaltpult-web` and `schaltpult-tui`)
  prompts `Username:`, then `Password:` and `Confirm password:` with input
  hidden. An empty password generates a random 128-bit base64url password (22
  characters) printed once to the terminal. Passwords shorter than 16
  characters are rejected, and passwords are NFC-normalized before hashing and
  verification. Usernames are trimmed, NFC-normalized and capped at 256
  characters on setup and sign-in. `--public-origin <url>` (repeatable) writes
  `publicOrigin` and `--allowed-host <host:port>` (repeatable) writes
  `allowedHosts`;
  `--auth-file <path>` changes the output path; `--force` skips the
  existing-file overwrite prompt (without it an existing file is named and
  overwrite is refused unless confirmed, default no). It writes
  `~/.config/schaltpult/auth.json`, or the `--auth-file` path (env
  `SCHALTPULT_AUTH_FILE`), with directory mode `0700`, file mode `0600` and an
  atomic rename.
- **Credential file.** `version: 1`, `username`, `passwordHash`
  (`scrypt$<salt>$<hash>`, Node scrypt defaults N=16384, r=8, p=1, 32-byte
  output) and optional `publicOrigin` (one address or a list) and `allowedHosts`. There is no plaintext password field.
  Only file-based configuration is supported: no env or argv password, so a
  secret cannot leak into spawned agents. An absent default file leaves password
  sign-in disabled; a missing explicit `--auth-file`, malformed file, wrong
  version, unknown key, bad mode or wrong owner is a startup error.
- **Server and flow.** On startup stderr says password sign-in is enabled; the
  token URL is still printed on stdout and remains single-use. Password sign-in
  registers `POST /api/session/password` and makes `GET /api/session` return
  `loginMethods` (`["password"]` when configured, `[]` otherwise) on both 200
  and 401. A successful sign-in sets the same session cookie
  (`HttpOnly; SameSite=Strict; Path=/`, and `Secure` through the
  `publicOrigin`). Multiple browsers and devices may be
  signed in at once: up to 16 in-memory sessions are kept, oldest evicted; there
  is no time-based expiry. A browser tab without a valid session shows a
  **Sign in** form (username, password, inline `Invalid username or password.`
  on 401 and rate-limit copy on 429) and enters the normal authorized flow
  after success.
- **Signed-in devices.** **Settings** ends with a list of everyone who is signed
  in, with or without a password: browser and system as the device names itself
  (the full text is the tooltip), whether it is connected now or when it was last
  active, and when it signed in. **Sign out…** asks first, then ends that sign-in,
  its connections and the links it made for other browsers; agents and chats go
  on. It works for the device you are using, too. Signing out does not change the
  password: if a device is lost, set a new one as well and restart the server. A
  browser that signs in again stays one entry. The terminal clients on the
  server's own computer share one entry and cannot be signed out, because they
  sign in with a file instead of a password. The terminal client has the same
  list in its menu. When a 17th device signs in, the oldest sign-in ends and its
  connections close.
- **Logout.** `POST /api/logout` is global: it revokes every session and the
  bootstrap token and closes all sockets. After logout, password sign-in works
  again; the token URL stays dead until restart. Sessions and the already
  validated credential travel in the in-memory handoff for a reset-all
  restart, so the restarted child does not re-read `auth.json`; a full
  stop/start picks up file changes.
- **Plain HTTP.** The server speaks plain HTTP. Password sign-in is safe over
  loopback, inside a VPN (such as WireGuard), or over an SSH-forwarded port;
  on any other network path the password is visible. A non-loopback bind with
  password sign-in prints a stderr warning; there is no automatic TLS. Never
  expose the port publicly.
- **DNS rebinding and `allowedHosts`.** On a non-loopback bind the `Host` check
  otherwise matches by port only. When `allowedHosts` is set in `auth.json`
  (canonical `host:port` strings: lowercase hostnames, compressed lowercase
  IPv6), `authorize()` uses it for every route and
  rejects any other `Host` with 403 before credentials; loopback names for the
  bound port are always accepted; on a non-loopback bind every entry's port
  must equal the explicit `--port` (so `--port` is required), and on a loopback
  bind the field is accepted but has no effect. With a
  `publicOrigin` the port-only match is closed, too: a network bind then accepts
  that address, the `allowedHosts` and loopback names. With neither,
  startup warns on a network bind; the residual risk is bounded by the
  enforced ≥16-character
  password and a per-client capped exponential sign-in delay keyed by the
  remote socket address (never `X-Forwarded-For`; all addresses of one IPv6 /64
  network count as one client): 0, 1, 2, 4, 8, then 30 s per
  failed attempt, reset on success, with one verification in flight per
  client and two in all. The bounded client map evicts idle-expired entries and caps its size,
  so one client's failures cannot lock out another; that client waits up to
  30 s on 429, already signed-in devices are unaffected, and a restart resets
  the delays. There is no persistent lockout. The delay blunts guessing but is
  not a substitute for a VPN.
- **Behind a proxy** every client has the proxy's address, so they share one
  sign-in delay: failed attempts of one slow down the others.
- **Cookie name.** Browsers ignore ports for cookies, so each server has a name of
  its own, `schaltpult_session_<12 hex digits>`, made from the computer's name and
  the state directory. Several servers on one host name do not sign each other
  out, and the name stays the same after a restart. A page on another port of the
  host still gets the cookie sent along; the `Origin` check refuses its requests.
- **Non-goals.** No multiple accounts, per-user project/consent isolation,
  password reset flows, session TTL/expiry UI, TLS termination or a button
  that signs out every device at once. Passwords, hashes and request bodies are never logged.

## Saved projects and the application state root

- The project catalog lives under one application state root, outside every
  project repository: `SCHALTPULT_STATE_DIR` when set (must be absolute),
  otherwise an absolute `$XDG_STATE_HOME/schaltpult`, otherwise
  `~/.local/state/schaltpult`. The file is `projects.json`; each change reads it
  again first, so what a second server or an editor saved stays. A relative state
  override is refused rather than resolved against the current directory.
  Durable project overrides (`configuration.json`) and consent grants
  (`consent.json`) live in the same state root, keyed by the persisted project
  id. Only one server may use a state root: it holds `server.lock` there, and a
  second one refuses to start and names the first. A lock left by a crashed
  server is replaced. The hand-editable **global** agent-definition layer stays separate
  (`SCHALTPULT_CONFIG`, default `~/.config/schaltpult/agents.json`).
- The catalog is a versioned document (`version: 1`) with a `projects` array.
  Each record carries an opaque random `id` (16 bytes, base64url), a
  `displayName` (default: canonical basename), the `chosenPath` you entered, the
  resolved `canonicalDir`, `createdAt` and `lastOpenedAt`. Paths and inodes
  never derive the identity. Duplicate display names are allowed; the canonical
  path disambiguates them.
- A directory is canonicalized with `realpath` plus a directory `stat`. Any
  lexical or symlink alias that resolves to the same canonical directory
  reopens the same project. Reopen reads the stored `canonicalDir` only: an
  alias that now resolves elsewhere is a different project and never silently
  re-points a saved row.
- A missing canonical directory retains its row and badges it `missing`; opening
  it refuses explicitly. A moved directory becomes a new project when its new
  path is selected, while the old row stays missing until explicitly forgotten.
  A replacement directory at the same canonical path is accepted as path
  identity — inode identity is not promised.
- Mutations are serialized in one in-process queue and written by a
  same-directory temp file plus atomic rename. A new project is reported as
  selected only after the durable write succeeds; a failed write refuses the
  save. A failed `lastOpenedAt` refresh is surfaced and logged, never reported
  as persisted. Malformed JSON or an unknown future version is an explicit
  catalog error (nothing is silently reset); invalid individual records are
  skipped with diagnostics while valid siblings load.
- `configuration.json` and `consent.json` follow the same durable-write shape
  (one in-process FIFO, same-directory temp, `fsync`, atomic rename) and the
  same explicit error state: a malformed or unsupported-version file has no
  write path, and invalid records are preserved verbatim rather than silently
  dropped. Both documents are `version: 1`. Nothing from either document is
  ever written inside a project repository.
- `history.json`, `session-capabilities.json`, `session-options.json` and
  `session-commands.json` live in the same state root, keyed by project id; see
  **History** for what they hold, their caps and the 1 s write debounce.
- `prompt-history.json` lives there too; see **Search earlier messages**. So do
  `unsent.json`, see **Unsent messages over a restart**, and
  `saved-prompts.json`; see **Files, quotes and saved prompts in a message**.
- `model-favorites.json` lives in the same application state root and is
  `version: 1`: `records[{ projectId, agents{ agentName: { configId: string[] } } }]`,
  one record per saved project and one list per agent and config id. It is
  never written inside a project repository. Favorites are keyed by the
  persisted project id and the registry agent name, so they are shared by every
  tab of a project and never cross projects; the same project keeps them
  through a server restart. A malformed or unsupported-version document is an
  explicit error state with no write path. A failed write reaches only the
  asking tab (`Favorite not saved`) and is never echoed as saved; the star and
  the selected model stay unchanged.
- `message-dismissals.json` lives in the application state root: a versioned
  (`version: 1`) document of dismissed host messages (`key`, `episode`,
  `expiresAt`), stored server-wide with each key scoped by its project.
  Expired and invalid records are pruned on load and on every add; a missing,
  unreadable or malformed file starts with an empty set (a lost dismissal only
  shows the message again) and no file is created until the first add. Writes
  use the same durable-write shape (one FIFO, same-directory temp, atomic
  rename).
- `server.json` lives in the application state root while the server runs: its
  address and a random key, mode `0600`, removed on shutdown. The terminal
  client of the same user reads it and joins the running server without a
  login (`POST /api/session/local`). Both sides prove that they know the key
  and neither sends it. All local clients share one of the 16 sessions; a
  logout ends that session too, and a client can then join again. A server
  that finds another live server on the same state root starts, but logs a
  warning: each can overwrite the other's saved chats.
- The session HTTP surface (static assets and fonts are public; everything
  else requires the session cookie):
  - `POST /api/session` — bootstrap: the one-time fragment token is
    exchanged for the session cookie here.
  - `GET /api/session` — bootstrap: checks the cookie itself and answers
    `200 {"ok":true,"loginMethods":[...]}` or
    `401 {"error":"unauthorized","loginMethods":[...]}`; `loginMethods` is
    always present (`["password"]` when password sign-in is configured, `[]`
    otherwise).
  - `POST /api/session/password` — password sign-in, registered only when
    configured. Accepts strict JSON `{ "username", "password" }`; wrong
    credentials get an identical 401; `400` is an invalid request and `429`
    carries `retryAfterMs` during the sign-in delay. Sets the same session
    cookie as the token exchange.
  - `POST /api/session/link` — a signed-in client gets a token for another
    browser, exchanged like the fragment token. It works once, for 5 minutes,
    and not after a logout or restart. The terminal client puts it into
    `/?project=<id>&chat=<id>#<token>`.
  - `POST /api/logout` — global: revokes every session and the bootstrap
    token, closes all sockets and clears the cookie. With password sign-in
    configured the password can sign in again; the token URL stays dead until
    restart.
  - `GET /api/projects` — saved records plus directory state, `selected`,
    `active` and `liveChats`.
  - `POST /api/projects/select` — absolute-path add/reopen, returning
    `projectId`, `canonicalDir` and `existed`.
  - `POST /api/projects/open` — reopen by `projectId`, revalidating the saved
    `canonicalDir`.
  - `POST /api/projects/forget` — forgets a saved project whether or not its
    folder still exists. A row in use answers `409 project-in-use`: a live
    runtime, a connected tab, a chat or a client listing its agents uses it.
    The web app always asks first and says what stays: the project folder and
    the agents' own sessions stay as they are, as do the project's agent
    definitions with their environment values, its settings, consents,
    favourites and permission rules; adding the folder again starts a fresh
    entry without the forgotten history, sessions and saved messages.
  - `GET /api/projects/<id>/catalog` and
    `GET /api/projects/<id>/configuration` — read-only projections for a
    saved project, open or not; no runtime is created and nothing spawns.
  - `GET /api/projects/<id>/branch` — `{branch, detached}` of the project's
    directory or a parent, or `{branch: null}` outside of a git repository. It
    reads git's own files and starts no process.
  - `GET /api/projects/<id>/git` — `{state: "ready", changed, files, ahead?,
    behind?}`, or `state` `unavailable` (no git, no repository, no approved
    agent), `refused` (the folder belongs to another user) or `failed`. An
    answer can be some seconds old; after a failure git rests up to 5 minutes.
  - `GET /api/projects/<id>/changes` — the same states with the changed lines
    of up to 300 files, always read again.
  - `POST /api/tab/pagehide` — the resume beacon (see **Reconnect, resume
    and receipts**).

  Unknown projects answer 404. URLs carry opaque ids only, never paths, and a
  path is never command authority.
- Recents are ordered by `lastOpenedAt` descending and show the display name,
  canonical path, last-opened time and explicit `running` / `missing` badges.
  `running` marks an active project or one with a live chat; a project that is
  merely selected (a runtime exists, no work runs) carries no badge.
  Manual absolute-path entry remains the only way to add a project. Selecting a
  recent reopens metadata only: it creates no runtime, no chat and no
  `session/new`. The confirmation applies to the header, path and
  no-chat surface at once; the agent catalog and recents list load
  afterwards, and a slow open reports `Opening project…` while it waits.
  Beside a chat the directory form is collapsed behind **Add a
  project**. Opening another project from there switches the tab (below).
- **Refresh versus restart.** Refreshing against the same live server restores
  the tab's selected project, last live chat and tab work (draft, viewport, read
  state, still-pending form values) after the server revalidates them. A server
  full restart rotates the bootstrap token and session cookie (a reset-all
  restart hands the token, sessions and password credential over in memory);
  the page then opens the project opened last (next point) and starts no agent.
  The per-server-start `runtimeId` is an opaque runtime fact; it is never persisted
  client-side and cannot restore access or capability. The tab's `sessionStorage`
  hints survive a reload but are refused by the new runtime, so no draft or
  receipt is recovered across a restart.
- **A page without a place of its own** (a new tab, another device, a sign-in, a
  restarted server) opens the project with the newest `lastOpenedAt`, whichever
  client opened it, exactly as a click on it in the list does: its latest live
  chat is shown, or its start page. If that directory is not available, the list
  stays. A stored place of the tab and an address that names a project come
  first, and `/?choose` always begins with the list, like `--choose` of the
  terminal client.
- **One project per tab at a time.** A connection binds to one project on its
  first authoritative command. **Open** on another project, also from the
  command palette, switches the tab: the app starts again in the same page and
  shows that project where this tab last left it, or its start page. Chats of the old project keep
  running. Drafts, scroll positions, read state and half-filled forms are in the
  server's tab context of each project; the Files selection is in
  `sessionStorage`, for the 16 projects used last. The switch asks only about
  unsaved edits in agent management or settings. It needs a connection, and a
  project that cannot be opened leaves the tab where it is.
- **How the switch works.** The page opens the project over HTTP, stores the
  one-time record `schaltpult.switchTarget` and sends `tab/release` last on its
  socket. The server handles everything sent before it, frees the tab context
  and closes the socket; then the page loads again. The new page's
  `webview/ready` may name `openChatId` and `openChildId`: that chat is shown
  instead of the recorded one, which is never shown on the way. If it ended, the
  recorded one is shown with `That chat is no longer open.`
- **Chats of the other projects.** The server offers the feature `project-feed`
  in `session/status`. After `projects/feed-subscribe` it sends `projects/feed`:
  the whole list of projects with a live chat, each with its chats' titles,
  states, waiting request kinds, one unread flag per chat and listed active
  subagent, and those subagents. It carries no transcript, prompt, draft, link
  or raw session id. The unread flag comes from the project's shared read state
  (see **Read and unread**); a frame follows a change, at most one per 250 ms.
  Streaming text alone causes none, and neither does a new streamed item once a
  chat is already unread. Reading the feed opens no project and starts nothing.
  A subscription ends with its connection.
- **Another project in a new tab.** `?project=<id>`
  preselects a catalog-validated saved project (fills the launcher, highlights
  the row and strips the query) without creating a runtime or spawning. The
  no-chat surface names the project and offers the one explicit
  **Open project** action, so a new tab lands on a visible next step rather
  than "No project selected". Each recent offers **Open in new tab**, and the
  shell **Projects** link opens `/?choose` in a new tab. Launch still requires the
  project-scoped exact-launch-tuple consent described above.

## Concurrent projects and isolation

- `ProjectRuntimes` keeps one runtime per saved project, shared by every tab
  that selects it. Different projects own independent runtimes, consent grants,
  agent processes, diagnostics and metadata. A live chat keeps the cwd captured
  at its project's selection; selecting or reopening another project never
  changes an existing chat's cwd.
- Raw agent session and request ids are not globally unique. Commands,
  snapshots, restore hints, diagnostics and stopped-work reads resolve inside
  the connection's bound project, so coincident ids in two projects cannot
  expose or mutate the other project. A wrong-project envelope on a bound
  connection is refused with no effect and never rebinds the connection.
- Closing a page drops only that connection's lease: live chats, requests and
  processes keep running. Server shutdown retires every acquired owner for
  every project and reports a truthful confirmed/unconfirmed result.

## Shell, parallel roots and navigation

The browser surface is one three-region shell inside `#app`: **Agents/history**
above **Chats** in the left rail, and **Chat** in the remaining
width. Each region keeps its own header, scroll container and empty/loading
state. The header above them names the open project, its directory and its git
branch (`detached at <commit>` without one); the branch is read again every five
seconds while the page is visible. Behind it stand the commits ahead (`↑`) and
behind (`↓`) and the number of changed files, see **Uncommitted changes**. Narrow windows show the name alone. The rail is resizable (default 300 px, 240 px up to whatever leaves Chat 240 px) and the
Agents/Running split is resizable with 160 px minimums; both separators are
`role="separator"` keyboard controls (arrows ±8 px, Shift+arrows ±32 px,
Home/End or Enter/Space reset) that expose `aria-valuenow` and persist their size in
`sessionStorage` only.

- **Many roots in one project tab.** Starting another chat no longer
  replaces the previous one. Each root keeps its own agent process, turn,
  pending interactions and transcript; the server owns the per-project chat
  registry and the connection only selects which root the Chat region shows.
  Raw agent `sessionId` values are display/protocol facts — even two roots
  answering the same raw id stay isolated because the host-minted `chatId`
  is the navigation, ownership and command target.
- **Switching is presentation-only.** Selecting a card replaces only the Chat
  mount. It sends one `overview/activate`; it never sends `session/new`,
  `session/load`, `session/resume`, a prompt or a cancel, and it never pauses
  the previous turn. Late snapshots for a superseded selection are dropped by
  the tab's monotonic navigation epoch, and an unselected root keeps streaming
  into its own facts.
- **Several projects.** As soon as another project has a live chat, the pane
  groups the chats by project, in name order; the open project is marked, never
  moved. With one project there are no headers. A header shows the number of
  chats, a waiting request, and while collapsed the most urgent state. It
  collapses with a click or Left/Right (kept for the tab), and its `+` starts a
  chat in that project. A chat of another project can only be opened: a click
  switches the tab to its project (see **One project per tab at a time**), and
  Ctrl/Cmd-click or middle-click opens it in a new tab at
  `/?project=<id>&chat=<chatId>`. If that chat has ended, the new tab shows the
  project and says so; it never starts an agent. The counts line, search and the
  command palette cover all projects. While the connection is down the other
  groups stay visible as the last known state and cannot be opened.
  A chat or subagent of another project shows the same unread mark as one of
  the open project (a semibold title and **New activity** in the accessible
  name, and a dot on its subagent row), from that project's shared read state:
  it appears on unseen output and goes away when the chat is read in any tab or
  client of its project. Its row still only opens the chat.
  Settings, **Chats**, chooses whether their active subagents are
  counted, with a row only for those that wait (default), or all listed.
- **Rename** is the existing inline card input (`Rename chat`): Enter
  commits, Escape cancels, an empty value is inert, and an open input keeps its
  typed value across background snapshots. The title precedence stays
  user → session → history → stable `Chat N`.
- **Filter** (the funnel in the headers of Agents and Chats, or typing on a
  row) shows a box under the heading and hides the rows in place, so each keeps
  its menu. Every word must occur, in any case: for a chat in its title, agent,
  directory label or project; for a subagent also in its own title, description
  or path. A chat that is only there for a subagent shows just the subagents
  that were found. Chats of other projects are filtered in their groups, folded
  groups too. Down goes to the first match and Enter opens it; Escape clears the
  words, a second one closes the box. A switch of project keeps the words.
- **Next needing input** (`Go to next chat needing input` on a card
  menu, the shared overview button, or the header `Agent attention requested`
  control) reveals the round-robin owner; it never answers. With no owner the
  overview status says `No chat needs input.` When a chat or subagent
  waits in another project, the control goes through all projects, the open one
  first, and switches the tab where needed; it visits each once before it
  repeats. The bell counts what waits in all projects, and the strip above the
  chat lists the requests of the others with the name of their project.
- **New chat** opens the launcher in the Chat region and preserves the
  shell and every existing root. It prefills the selected (else most recent)
  root's agent and directory once, starts only on `Start chat`, and
  `Cancel` returns to the prior selection. The directory is shown as
  plain text and cannot be edited there. A zero-agent or unavailable
  directory state is explicit and never a phantom card.
- **Stop and close** is chat-scoped. With no draft, running turn,
  pending request (a subagent's included), queued prompt or background task the card's stop is
  immediate; otherwise the card shows the inline confirmation, which counts the
  queued prompts that would be lost.
  The affected selection follows the next root, else the previous root, else the
  launcher, from the stable order captured before the removal. Another tab's
  selection never moves. Unsent text stays with the originating tab and is
  recoverable only through the retained-work surface.
- **Narrow/phone widths (≤600 px)** collapse the rail to a 48 px icon strip
  (Agents/history, Chats, Projects, Settings, Agent definitions,
  Diagnostics) while Chat keeps the width. An icon opens that region as the
  single dismissible drawer;
  the same DOM node moves, focus is trapped inside, and Escape (or the scrim)
  closes only the drawer and restores focus to the invoking icon. Region sizes
  and the last drawer are tab-local `sessionStorage` hints. The document never
  scrolls horizontally at 320/375/480/600 px. The website's phone gallery is
  captured by `scripts/screenshots/mobile.shot.ts` at a 360×640 CSS viewport,
  3× device scale (1080×1920) with mobile/touch emulation; physical phones are
  not part of the test evidence. Reach the app from a phone over a VPN such as
  WireGuard; never expose the web app port directly.
- **Theme.** The shell uses the existing `--vscode-*` tokens for light/dark,
  keeps every interactive target at least 24 px (32 px for shell chrome), and
  honours forced colors and reduced motion. `:focus-visible` outlines use
  `--vscode-focusBorder`; a state is never conveyed by color alone.

Reconnect, resumption and submission receipts are delivered — see **Reconnect,
resume and receipts** below. History discovery and explicit session reopening
are delivered — see **History** below. There is no automatic process restart; a
stopped root is retired through the existing scoped stop path. The
Agents/history tree shows only rows the host can source from the agent's own
listing or from local metadata, and never fabricates saved-session rows.


**Pin chat to the top** in a card's menu keeps a chat first in Running
agents, marked `Pinned`, in every client of the project. The pin belongs to the
session: it is there again when the session is reopened.

**Mark as unread** in the same menu puts a chat aside for later: it stays unread
in this tab, whatever else is read, until you open it, write in it or mark all
as read. The mark is kept while the server runs. Its chat also shows unread in
other projects' chat lists, through the project's shared read state.

**Mark all read** beside the counts is there while a chat or subagent of the open
project is unread. It clears new activity, the marks of **Mark as unread** and the
line where new text begins, without a question. What it clears is also cleared
for this project's chats in other projects' chat lists; chats of other
projects are not touched. Other tabs of this project, VS Code and the terminal
client keep their own marks on the open project's cards. What comes later is
unread again.

## Files

The shell's fourth region is a read-only browser for the selected project. It
opens from the header **Files** control (or the strip glyph at ≤600 px), lists
one directory per request, and renders the chosen file as inert, line-numbered
text with a tabular gutter. At ≤600 px the same `#files-region` node is moved
into the existing drawer, so navigation state and scroll position survive.

**Containment.** The root is the project's resolved `canonicalDir`, decided at
use from live project membership — never a client-supplied path, an
agent-reported directory or a session id. Every list and read re-runs the
containment decision: lexical refusal (traversal, absolute, drive/UNC, NUL),
root identity at use, an `lstat` pre-gate, an opened descriptor, descriptor
identity (`dev`/`ino`, failing closed when identity is unavailable), and a
descriptor-bound read. A path outside the selected project, a prefix sibling, a
retargeted root, an escaping symlink or a symlink swapped between listing and
use is refused visibly with zero bytes read; refusals carry a reason word
(`missing`, `unreadable`, `binary`, `unsupported-encoding`, `too-large`,
`too-many-lines`, `not-a-file`, `outside-project`, `unsafe-link`,
`symlink-loop` and siblings — the full set is the `FilesRefusal` type in
`src/files/contract.ts`) and never an outside path. A hardlink created inside
the project to an outside inode is indistinguishable from a project file; this
is path containment, not an OS sandbox.

**Stored locations.** Activating `Open file — <name>:<line>` in the transcript
sends the existing bounded `tool/open-location` intent (`chatId`,
`toolCallId`, `locationIndex`); the client supplies no path. The host re-reads
the stored item, resolves the agent-reported path against the receipt-time
project cwd, applies the same containment, and answers `files/open` with a
project-relative path and line (or a typed `files/refused`). The browser then
opens the region, expands ancestors, selects the file and issues the ordinary
contained `files/read`; exactly one requested-line marker is scrolled into
view. The host performs no filesystem read for this step and never emits
`open-location-result` (which would echo an agent-reported path).

**Freshness.** Requests happen on open, on an explicit **Refresh files**, and
on one hidden→visible document transition while the region is open: one list of
the current directory and one re-read of the open file. There is no watcher, no
polling timer, no focus/blur-driven re-read and no request while hidden or
while the region is closed. Region opening and refresh use the same request
shape, so a previous body is never shown as if current.

**Toggles and persistence.** `Show hidden` filters already-listed entries at
render time; `Wrap lines` switches only the content scroll axis. The tab-local
hint `schaltpult.files.v1` holds one entry per project (at most 16): the project id, project-relative selection and
expanded directories, the two toggles, scroll offsets and the clamped width —
never file text and never an absolute path. A foreign, stale or invalid hint
falls back to the project root with no selection, and every restore re-requests
and revalidates containment server-side. A project switch continues with the
new project's own entry, or at its root.

**Non-claims.** The region is read-only: it has no editor, save, rename, delete,
Attach-to-chat, diff view, syntax highlighting, find, file watcher or
project-file server. Files over 1 MiB or 20,000 lines are refused whole, never
truncated silently. Names, paths, bodies and refusal reasons are inserted as
text only — no `innerHTML`, `srcdoc`, `blob:`/`data:` document, `iframe` or
`object`, and no `href`/`src` derived from a project path — so an HTML or SVG
file renders as text with no script execution and no request. The VSIX keeps its
existing editor-based open-location behavior and gains no project tree; this
exception does not narrow or extend VSIX authority. Child receipt-time
locations are not offered here. Captured tool details and
read-only captured diffs are described in **Captured diffs and tool details**
below; they do not read a file from disk as part of Review diff.

## Captured diffs and tool details

Failed, empty and replaced tool output remains inspectable under the shared
row's existing disclosure rules: a failed row opens its output once, explicit
choices survive streaming patches, and each raw field keeps its host-escaped
JSON. Captured bodies originate from the host's stored tool item at the time
of the tool call. The browser sends bounded ids and a host-minted opaque
handle, never a path, body text or client token; the host rechecks ownership
before revealing anything.

**Capped raw JSON.** Raw input and output are capped at 100 KB. A capped field
shows the `… truncated at 100 KB` marker, and its Copy is disabled with the
reason in the control's title; no partial copy is offered. An untruncated
field's Copy shows `Copy…` while the request is outstanding. The host resolves
the retained body under the owner-bound handle and sends it only to the owning
page as `captured/copy-text`; the page writes that exact text to the clipboard
and reports only its verdict as `captured/copy-result`. The host then emits
`captured/copy-outcome`, and the row shows `Copied` only after that frame. The
server holds no clipboard adapter. A rejected clipboard write ends at
`Copy failed` on the button — the only visible failure indicator — with a
retryable control and a polite live-region announcement for assistive tech.
Truncation and disclosure behavior are unchanged.

**Clipboard needs a secure context.** `navigator.clipboard` exists only on a
trustworthy origin. Loopback (`http://127.0.0.1:…`) qualifies and uses it; a
plain-HTTP `--host 0.0.0.0` URL such as `http://192.168.x.x:PORT` does not, so
the page falls back to the browser's legacy copy command, which still writes
on those origins and reports its own result. If the browser refuses that too,
Copy reports `Copy failed`. The legacy command is deprecated; serving over
HTTPS or keeping the server on loopback and forwarding its port (for example
`ssh -L 41234:127.0.0.1:41234 <vm>`) keeps the modern path.

**Offline and lost requests.** Copy and Review diff are command controls, so
while the connection is not live they are inert like every other command
control and send nothing. If a captured command still meets a socket that is
not open, the shell answers locally with the same fixed failure state a host
refusal produces, without inventing a token, body or `Copied`. When a request
was sent and no host outcome arrives within 10 seconds, Copy ends at
`Copy failed` and Review diff ends at
`Captured diff unavailable. Try Review diff again.`; both controls stay
enabled, a later host outcome replaces that state, and a refused Review diff
re-requests on its next activation.

**Review diff.** The inline viewer shows read-only old/new text captured with
the tool call from a live host-side store. A later change to the file on disk
does not change the viewer: Review diff sends no `files/read` command and
never substitutes current disk content. `oldText: null` hides the old side
for a new file. A missing, truncated or unrepresentable side leaves Review
diff disabled with an explicit reason; a host refusal names the reason in
the viewer without echoing a path, token or captured text. There is no edit,
save, attach, highlight or editor action, and the viewer adds no page overflow
at 240/320/480 px.

**Inertness.** Captured raw and diff bodies are text: the diff sides use
`textContent`, and raw disclosures keep their host-built escaped HTML sinks.
Script, SVG event attributes and markup-like names stay literal, with no
`iframe`, `object`, `embed`, `srcdoc`, `blob:`/`data:` document, network
request or active element created from captured content or paths. CSP is a
backstop, not the proof. The browser flow performs zero writes to the
project.

**Non-claims.** Child-scoped captured bodies resolve under the child's own
receipt-time directory and are refused by default, exactly like root bodies.
This is a browser-only, host-authoritative route: the
VSIX keeps its existing `acp-diff:` provider, native tool actions and
immediate disclosure/copy behavior unchanged. No syntax highlighter, editor,
diff library or new dependency is added.

### Review changes

**Review changes** in the View menu (the eye) opens a page over the transcript
with every file that the chat's tools reported as changed. The same page is in
VS Code and, as a menu entry, in the terminal client.

- Files are in the order of their first edit. Each one shows what became of it
  (added, modified, deleted, moved), the added and removed lines, and all its
  edits with the diffs of their tool rows. Up to five files start open.
- Edits of failed tools are left out and counted. An edit of a running tool is
  marked `running`; the page follows new edits.
- Only reported diffs are listed. Changes made by shell commands or subagents
  are not, and the page says so. A subagent's own view has its own page.
- Counts leave out diffs that were not kept whole.
- The composer stays usable. When the agent asks something in the covered
  transcript, the page says that an answer is awaited.
- `Escape` or **Back to chat** returns to the transcript. The page also closes
  when the chat is presented again, for example after a reconnect.

**Comments.** Click a line of a diff to comment on it; `Shift`+click extends the
choice. With the keyboard: arrow keys, `Shift`+arrow keys, `Enter`. The comments
stay with their lines while the agent goes on, also when the page is closed.
A comment you are still writing follows the chosen lines, also into another file.
**Put … comments into the message** adds all of them to the message box, each
with file, line numbers and the lines themselves. Nothing is sent. Reloading
the page discards comments that were not put into the message.

### Uncommitted changes

**Uncommitted changes** in the View menu lists every file of the project that
differs from the last commit: changes by tools, commands, subagents, you and
other programs. The page works like **Review changes**, comments included, and
the terminal client has it as a menu entry. VS Code has its Source Control view.

- Only files in the project's directory are listed, also when the repository is
  larger. New files are listed, ignored ones are not.
- The changes are read when the page opens and with **Read again**.
- Binary, very large, linked and Git LFS files are listed without lines, and the
  page says why. At most 300 files are listed.
- Linked worktrees of the repository, where agents often work, follow below the
  project, each under its own heading: `fix-login (worktree): 1 commit, 5
  changed`. There a file is compared with the commit where the worktree left the
  project's branch, so committed work counts too; a moved file is listed as
  deleted and added. Worktrees without a difference are left out, and so is the
  folder of a worktree inside the project. At most 20 are read. They can lie
  outside the project's directory. A project that is a linked worktree itself
  shows only its own changes. Clones are other repositories and are not found.
- In the Files tree, changed files carry git's letter (`M`, `A`, `?` for new).
- The server runs `git status`, `git cat-file` and, for worktrees, `git worktree
  list`, `rev-list`, `merge-base` and `diff-tree`. They write nothing, and run only
  in projects where you have approved an agent. As in your terminal, filters
  that the repository configures can run. Its fsmonitor is not used.
- Without git, or outside a repository, neither the numbers nor the menu entry
  are there; the branch stays. When git fails or takes longer than 10 seconds,
  the numbers are left out and the page says it.

### Worktrees

**Worktrees** in the View menu lets an agent work in a second folder of the
repository, with a branch of its own, while your files stay as they are. The
terminal client has it as a menu entry; VS Code does not.

- **Create worktree** takes the name of a new branch and makes
  `.worktrees/<branch>` in the project, from your last commit. Uncommitted
  changes and ignored files, such as installed packages, are not in it.
- The instructions for the agent then stand in the message box: where to work,
  to commit there, and not to merge until you ask. Nothing is sent by itself. A
  chat without messages is named after the branch.
- The chat stays in the project, with its history, permission rules and files.
  The instructions are no sandbox: the agent can still reach your files.
- **Work here in this chat** gives the same instructions for a worktree that is
  there already, whoever made it.
- **Remove worktree** asks first and deletes the folder, ignored files included.
  The branch and its commits stay. Git refuses while there is uncommitted work,
  and nothing is forced.
- What was done there is listed in **Uncommitted changes**. To merge, ask the
  agent or do it yourself.
- It needs git and an agent you have approved in the project. As in your
  terminal, hooks and filters of the repository can run.

### Jump between your messages

`Alt+Up` and `Alt+Down`, or the View menu, scroll to your previous and next
message. On a Mac the keys keep their editing meaning while the message box has
text. VS Code has the same keys.

**Your messages in this chat** in the View menu, or `Alt+J`, lists all of them,
newest first, with the first line and the position ("3 of 12"). Typing filters;
choosing one scrolls to it and puts the focus on it. While you read further up,
new text does not move the view. VS Code has the same list and key.

### Find in this chat

`Alt+K`, or **Find in this chat** in the View menu, searches the open chat or
subagent: messages, reasoning, plans, agent logs, and the titles, input, output,
terminals and shown diff lines of tools. The browser's own search does not see
folded parts. `Enter` and `Shift+Enter` go to the next and previous match and
unfold what it is in; what was only passed folds again, and the last one stays
open when `Escape` closes the bar.

"2 of 5, place 1 of 3" means the second of five messages or tools, and the first
of three places in it. Rows that a display mode hides are only counted
("1 hidden"). The search takes the text literally, in any case. It reads the
Markdown source, so a word with marks inside it is not found. Answered questions
and permissions are not searched. VS Code has the same bar and key.

### Hiding the left pane

The ✕ of the left pane hides it as a whole. Then a panel button stands left of
the chat's title and brings it back. `Alt+L` and "Agents and chats" in the command
palette do both. The chat takes its place, and is
pushed aside again when the pane returns, with its width and folds as before.
The choice is kept in the browser (`localStorage["schaltpult.leftPane"]`) and
applies to tabs opened later. The bell keeps counting the chats that wait. Up to
600 px the tabs at the bottom stand in for the pane, and there are no buttons for it.

### This chat

`Alt+I`, or the panel button above the chat, opens "This chat" in the
right column: context use and cost (a warning from 80 % on), the usage limits of
the account, the messages that wait to be sent, the agent's latest plan with its
progress, and running subagents and background work. While the queue stands here,
it is not shown above the message box too. Sections
without content are left out. A click on the plan or on running work goes to it
in the chat, or opens the subagent; **Stop** is there where the agent
offers it. In a subagent's view, context and plan are the subagent's, and only
subagents are listed as running.

**Uncommitted changes** stands last where git is available: up to ten files that
differ from the last commit, in the whole project and whoever changed them. A
click opens the page of that name at the file. Below them stands each worktree
that differs, with its commits and changed files. Without changes the heading says
"none", and "not available" when git could not read the project. It is not listed
in a subagent's view.

**Plan usage** shows each limit with the part used and when it resets. It needs
an agent that reports them (`quota` capability, draft "Quotas and Limits"), such
as a current claude-agent-acp; Codex does not. When a limit is nearly reached,
one message in the chat says so, also in VS Code. "Nearly" is what the agent
says, or 80 % when it does not say.

The column has two tabs, "This chat" and "Files", and one width. On a wide
window it opens by default, once a chat is shown, when the chat
keeps at least 560 px beside it; `Alt+I` or the panel button toggles it. An open column returns on reload
(`localStorage["schaltpult.chatSidebar"]`), and a closed one opens again on a
wide window. In a narrow window it is a drawer; "This chat" is then in the menu
above the chat. The content comes from `src/client/chatSidebar.ts`,
which the terminal client uses too.

### The line after a finished turn

Below a finished turn one line says how long it took and how many tools it
called: "4 min 12 s, 23 tool calls". A turn with text alone gets the line only
from 30 seconds on. It names no changed files: commands and subagents change
files that no tool reports, so a count would be wrong.

The server measures the time from sending the prompt to the end of the turn;
waiting for your answer counts. Turns under one second, turns the agent began
by itself and history loaded from the agent have no time. A subagent's
transcript has no such lines.

### Keyboard shortcuts

`?` outside of text fields, **Keyboard shortcuts** in the header's More menu,
or the command palette shows all keys of the web app.

### Search earlier messages

**Search earlier messages** in the View menu, or `Alt+R` in the browser, lists
what was sent in this project, in any chat and from any client, newest first
with the chat's title. Typing filters; choosing one puts it into the message box
at the cursor. Nothing is sent.

The server keeps the texts in `prompt-history.json` in the state root, per
project: the newest 300, each text once, none longer than 10,000 characters.
They can contain secrets. The setting `promptHistory` (`save` by default, or
`off`) turns saving off, and `off` also removes what is saved. Forgetting the
project and the reset remove it as well, and deleting a session at the agent
removes the texts sent in it. Attachments are not kept.

### Files, quotes and saved prompts in a message

- **Files.** `@` in the message box offers the files and directories of the
  chat's working directory; `Enter` or `Tab` takes one, and a directory goes on
  inside. The message holds the text `@path`; no file is attached. Names with a
  space are not offered.
- **Quote.** Select text in the transcript and choose **Quote in message**.
- **Saved prompts** in the View menu, or in the command palette, keeps texts
  under a name, for every project. Choosing one adds it to the message; the
  current message can be saved there. The server keeps at most 200 in
  `saved-prompts.json` in the state root. Unlike earlier messages they are saved
  only when you ask for it. The reset removes them.

### Context window notice

From 80 % on, a notice above the message box says how full the context window
is, where the agent reports it. It offers a new chat, and the agent's own
`/compact` or `/compress` when it advertises one; that needs an empty message
box. A dismissed notice returns only after the use has fallen below 60 %.

### Plans, notices and named sessions

A plan with an id of its own keeps one row while the agent changes it, also in
later turns, and the row goes when the agent removes the plan. A Markdown plan
shows the path of its file above the text, when the agent names one. An agent's
notice appears in the message bar and is not part of the transcript.

When a tool call works on a subagent, its details have **Open chat**
with the subagent's title. In a subagent's transcript the same button can lead
back to the root chat. Other sessions are shown by their id. A call the
agent paused says "paused"; it can still be stopped where the agent offers that.

### Context compaction

When the agent shortens its context, the transcript says so at that place:
"Compacting context…", then "Context compacted", or that it failed or was
cancelled. A click opens the summary the agent kept, if it sent one. The
messages above stay readable, but the agent may no longer know their details.
Not every agent reports this.

### Since you left

When a presented chat has unseen text, the line where it begins (the first-unseen
marker) says what happened since you left: turns finished (a finished turn whose
unseen part has only tool rows counts too), failed tools, open questions and
permission requests. Zero counts are left out; when nothing is
left to say the marker keeps its plain `New since your last view` text. The
facts are the transcript rows and the requests the host has already pushed, and
an answered request is no longer open and not counted. It gives no count of
changed files: tool calls do not report file changes reliably — commands and
subagents change files too, and the disk does not say who changed a file
(D-100). Questions and permission requests lead to the first open one. Changing
the line keeps the reader's scroll position, it is not a live region and is not
re-announced, and it goes away together with the first-unseen marker.

When the first unseen place is above the view — including at the end of the chat
after long unseen output — **Back to last seen** sits beside **Jump to latest**
at the bottom of the transcript. It scrolls the place to the top (the
`Since you left` line above the row while the marker is still there) and, from
the keyboard, moves focus to the row as Jump to latest does; pointer use leaves
focus alone. It is a quiet button visible without hover and is not a live
region. It goes away when the place comes into view (by the link or scrolling),
a message is sent in this chat, the chat is left or the row no longer exists;
new output while present or reading does not bring it back, a new first-unseen
row after being away again does. The row is remembered per chat only in the
open page and is never stored or sent, so it outlives the new-text line being
acknowledged, and using the link marks nothing read or unread by itself. If a
display mode hides or folds the row, the link leads to the nearest shown row as
the marker does. There is no link when nothing unseen arrived or when the unseen
text fits in the view. After using it, Jump to latest leads back to the end and
following new output stays off until then. Both controls share one slot and
never overlap each other, the composer or text at phone width and in dense
display modes, and the link is suppressed wherever Jump to latest is. The rule
lives in `src/presentation/backToLastSeen.ts`; each view supplies its geometry.

### Save as Markdown

**Save as Markdown** in the View menu downloads the conversation: both sides'
messages as they are, plans, notices, compactions and one line per tool with the files it
changed. Tool input and output, reasoning, logs and compaction summaries are left out.

### Continue with another agent

**Continue with…** in the View menu of a chat with messages opens a page over
the transcript. Choose another agent of the project and whether the new chat
gets the whole chat or only the last 20 messages, then **Continue**. The page
says that sending the text gives this conversation to that agent and its
provider, that tool input and output are left out (each tool is one line), that
nothing is sent by itself, and that the text is capped at 90,000 characters.

The text uses the formatting of **Save as Markdown**, with a note in the text
when only the last 20 messages are included. When it would be longer than
90,000 characters (the 100,000-character draft cap minus room to write), its
beginning is left out, the text says so, and the new chat shows a warning row.
The conversation is put before whatever is already in the new chat's message
box: conversation first, one empty line, then your text, with the cursor kept
in that text and attachments kept. If together they would exceed the
100,000-character limit, your text stays unchanged, the conversation is not
inserted, and the new chat says why. The original chat stays open and
unchanged, and nothing is sent until you edit and send the text yourself.

Starting the new chat goes through the normal consent card for that agent.
Declining it, or a start that fails, returns to the original chat with nothing
lost; a failed start says why in the original chat's message bar. The command
and text rules live in `src/domain/continueWith.ts`,
`src/application/continueWith.ts` and `src/presentation/continueWith.ts`.

## Uploads and paste

Attach and a real-byte image paste share one host pipeline. A picked file and
a pasted image are read from the page's own bytes, validated by the host and
shown as chips; nothing is read from a path and no file is staged. Text files
are embedded as resource blocks; images and audio are sent only to agents that
advertise the capability. The inherited caps apply: 2 MiB per file, 8 MiB per
image, 20 MiB of held bytes per chat and 20 attachments per chat, with
magic-byte image and audio sniffing at acceptance and again at send time.

**URI-only paste.** When the clipboard payload is a `file://` URI list with no
real bytes, the browser refuses it locally, calls no server filesystem
function and never sends the URI. It writes the shipped sentence
`Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.` to the composer note and once to
`#chat-status`. The draft stays intact and the Attach button is the offered
alternative. The server never reads a pasted path.

**Whole-send refusal.** If a held byte cannot be represented for the agent
(unsupported kind, failed sniff, fatal UTF-8 decode, missing or stale handle,
or the exact 32 MiB serialized prompt frame), the entire send is refused before
any prompt frame. Nothing is accepted, queued or reduced: there is no
text-only fallback, fabricated resource link or implicit staged file. The
composer keeps its text, chips and bytes and states
`This message could not be sent: an attachment can't be represented for this agent. Your text, attachments and files are still here. Remove or replace the attachment, then send again.`

**Ownership and release.** A chip's bytes belong to exactly one owner at a
time: the tab draft that accepted them, its accepted submission (`actionId`),
the shared queue item, the delivered attempt, the chat-owned failed work, or a
recovered draft. Handles are opaque and host-minted; the wire, snapshots,
duplicated tabs and `sessionStorage` never carry bytes, paths or client-minted
handles. Bytes are released by an explicit discard, by consumption into a
recovered draft, by tab-context eviction under the existing visible notice, and
by the end of the server runtime. A disconnect, reload, cancel, queue clear or
stop does not release bytes still owned by queued, failed or stopped work.

**Stopped work that still holds bytes is never recovered.** Retained stopped
work whose draft held attachments refuses `Recover` instead of returning
text-only, and states
`This stopped draft has attachments that cannot be recovered here. Discard the stopped work to remove them, or re-add the files after recovering.`
A text-only stopped record recovers normally. The refusal exists because the
recovered attachments would be bound to an owner with no way to present, send
or remove them; the explicit `Discard` is their release point.

**Tabs and duplicates.** Each tab context owns its own drafts; navigation and
refresh re-project the same chips from host facts, and another tab never sees
or consumes them. Duplicating a tab copies an accepted draft with a distinct
handle, so a send or remove in one copy cannot consume the other copy's bytes.
A copy of a draft whose bytes are still being read holds a pending handle and
shows `Pending on this copy — unavailable until upload completes`.

**Reconnect and restart.** A reconnect re-projects chips from the host's live
owners and never treats a handle as a path. After a server restart every prior
upload handle is dead: the chip shows `Attachment bytes are unavailable after the server restarted. Re-add the file to send it.` and a send of it is
refused truthfully. A handle whose bytes are no longer resolvable on this
connection shows `Bytes are unavailable on this connection. Remove the attachment or re-add the file.` Recovered failed work whose bytes the
recovering connection cannot represent stays in `Failed to send` and states
`This attachment's bytes are unavailable. The message is still in Failed to send; re-add the file before sending.`

**Non-claims.** Child work has no byte path of its own: an attach, remove or
command that names a child is refused whole with `This action is not available
for a subagent.` and zero byte effect. There
is no cross-restart byte durability. There is no project-tree Attach, no file
editing, saving or staging, and no byte-specific cap, LRU or TTL. Evidence is
Linux/Chromium headless only; desktop file-manager paste, the installed-VSIX
smoke and screen-reader behavior are not claimed here.

## Multiple tabs on one project

Opening the same saved project in several tabs is supported. Every tab of one
project shares the server-owned live facts and owns only its own presentation
and unfinished input.

- **Shared facts.** The root cards and their titles, each presented root's live
  transcript, permission and form request facts, lifecycle state (including the
  `Creating session` card state with `Preparing the first message` while a first
  send is in flight), the per-root waiting-only queued count and attention. One runtime, one
  chat registry and one agent process per project serve every tab; a tab never
  owns a copy.
- **Per-tab facts.** Selection and focused root, unsent composer text, the
  scroll viewport, partial form values, unread and first-unseen state, and the
  stop/consent/launch transients. A project broadcast never writes them.
- **No steal.** Another tab's create, open, rename, answer, stop or read
  acknowledgment never moves this tab, replaces its input, changes its scroll
  position or reveals its private draft. Only this tab's own launch, activate,
  restore or duplicate presents a chat; another tab starting a root while this
  one shows a consent card, the launcher or the welcome surface leaves that
  surface installed.
- **Notices.** Another tab's creation and rename show one quiet, polite row in
  the Chat region (`Created in another tab: <title>.` /
  `Renamed in another tab: <title>.`). A mere selection or open elsewhere is
  silent, and this tab's own actions are silent. A notice never moves focus and
  never carries draft or form text.
- **Pending requests strip.** A `Pending requests` strip above the transcript
  lists permission and form requests held by roots this tab is not viewing.
  Each row names the root and the request and offers **Open**, which selects
  that root with no ACP call and reveals the existing card. The strip is
  discovery only: it never answers, never moves selection by itself and is
  hidden with no placeholder when it has no row. Sign-in-required stays the card
  state, and URL elicitations stay on the shared card; neither becomes a strip
  row.
- **Viewport.** Scroll position is per tab and per root: each tab reports its
  own anchor and re-applies it on a root switch, and another tab's scrolling
  never moves this one.

## Duplicating a tab

**Duplicate** (accessible name and title `Duplicate tab`) in the Chat actions is
the deterministic way to copy a tab. It asks the server for a one-use clone
ticket for this tab, its project and its selected chat. The ticket
expires after 60 seconds and is single use; a reused, expired or foreign ticket
creates no context and never affects the source tab.

- **What is copied.** The selection and its scroll position, the unsent composer
  text and the pending form's partial values. Nothing is submitted, no session
  or process is created and neither tab's connection is displaced.
- **What is never copied.** Retained stopped work, unread and first-unseen
  state, credentials and any connection lease.
- **Afterwards the tabs diverge.** Later navigation, edits, sends, answers and
  acknowledgments affect only the tab that made them. Copied partial values are
  cleared when the request settles, is cancelled or retires, exactly like values
  typed in the new tab.
- **Refusals and expiry.** A replayed ticket reports `This duplicate request was
  already used. Nothing was copied.`; an expired ticket reports `The duplicate
  request expired. Duplicate the tab again from the original tab.` in the new
  tab and `The duplicate request expired. Try again.` in the source tab. A
  pop-up blocked by the browser is reported as such and sends nothing.
- **Refresh is not a duplicate.** A refresh resumes the same tab context with a
  fresh connection: selection, draft, scroll position, read state and
  still-pending form values are restored within one server runtime, and a
  locally newer draft is never overwritten. Duplicate still copies only what
  the ticket copies.
- **Native browser tab duplication.** Native browser tab duplication is best-effort and may not copy your selection, scroll position, text or form values; use Duplicate tab for the deterministic copy. Measured on Chrome for Testing 158 on Linux, a native duplicate re-presented the source tab's selected chat; that measurement is best-effort and is not a promise.

## Races and stop across tabs

- **One committed answer.** Every answer is bound to the original chat
  and pending request. Exactly one valid answer commits; every tab showing that
  chat receives the same settled audit, keeps it as the record and
  loses the answer controls. The tab that lost the race shows the transient
  `Answered in another tab: <title>.`; this tab's own answer produces no notice.
- **Stale ids are inert.** A late, repeated or reused answer for a settled,
  cancelled, retired or replaced request changes nothing and never inherits the
  replacement's ownership.
- **Partial values are tab-local and invalidated.** Settlement, cancellation or
  retirement clears the partial form values in every tab holding a copy,
  including a duplicated tab. A partial value can never be attached to a
  replacement request.
- **Shared stop keeps drafts private.** Stop and cancel stay chat-scoped
  and guarded by the captured turn, so a stale or repeated stop cannot affect
  replacement work. Another tab's stop never depends on, reveals or destroys
  this tab's draft: each tab keeps its own unsent text privately recoverable
  through its own retained-work surface.
- **Stopped elsewhere.** When another tab stops the chat this tab is
  viewing, this tab renders the existing stopped state and one quiet
  `Stopped in another tab: <title>.` notice. It never shows the stopping tab's
  text, and no control offers to restore it.
- **Retained work stays with its tab.** The retained stopped-work record is tied
  to the tab context that created it: it is not duplicated, and it survives a
  refresh or a disconnect-and-return within one server runtime. It never
  survives a full server restart. (Drafts of open chats do; see **Unsent
  messages over a restart**.)

## Reconnect, resume and receipts

The browser tab is a recoverable context, not a disposable page. A tab's
presentation state, unsent work and submission outcomes survive a refresh or a
transient disconnect for as long as one server runtime serves the project.

### Resume token and beacon

- Each tab stores one server-minted opaque resume token (128 random bits,
  base64url) in `sessionStorage`, alongside the pending action ids. The token
  names a project-bound tab context on the server that holds the tab's moved
  view context, read state, seen chats, retained stopped work and part-filled
  forms. The raw agent session ids never leave the server.
- `pagehide` posts `{projectId, token}` to `/api/tab/pagehide` with
  `navigator.sendBeacon`, falling back to a keepalive `fetch`. The endpoint is
  session-cookie plus same-origin authorized, caps the body at 256 bytes and
  answers `204` for known and unknown tokens alike — it is never an existence
  oracle and it logs nothing.
- A connecting tab resumes that token's context only when its beacon was
  recorded or when no connection is live for it. A live connection without a
  beacon is a native browser Duplicate and receives a fresh, empty context with
  its own token — never a takeover. A missing beacon is `unknown`, never proof
  of duplication. An unknown or foreign-project token is fresh; an evicted one
  is reported as evicted.
- **Best-effort, measured.** On Chrome for Testing 158 on Linux, refresh
  resumes and native Duplicate starts fresh. That measurement does not promise
  another browser or platform. Native browser Duplicate is a fresh context and
  copies nothing; it may re-present the selected chat. Use Duplicate
  tab for the deterministic copy.

### Automatic reconnect

- A transient WebSocket close reconnects automatically with bounded backoff of
  250 → 500 → 1000 → 2000 → 4000 ms, then held at 4000 ms. The shell shows one
  `Reconnecting…` line after 250 ms of continuous non-live state; a reconnect
  that completes sooner shows no connection text at all, and retries never
  repeat it.
- The installed transcript, selection, notices, delivery notice and rejected
  rows stay exactly as last rendered. While the connection is not `live`, every
  command-emitting control is inert (`aria-disabled`, no activation) and the
  composer stays locally editable. Reading, scrolling, selection and copy stay
  available.
- A disconnect stops nothing: no chat, agent process, turn or pending request
  is stopped, recreated or cancelled, and a pending permission request returns
  answerable on resume with no new spawn.
- An unauthorized close (`1008`) or an unauthorized resume stops the machine
  and shows the inherited `Not authorized` sign-in state; there is no automatic
  retry. A boot failure with no previously installed view keeps the inherited
  `Disconnected` surface.

### Complete snapshot

- A resume installs the full root projection in place: the timeline with its
  revision, turn and lifecycle facts, pending and settled interactions, the
  auth flow, session options, available commands, usage, session title, the
  queue projection and count, turn health, attention facts, model favorites,
  and the tab context's draft, selection, viewport anchor and partial form
  values. Retained stopped-work summaries are rehydrated. Child rows, the
  displayed child's own transcript and the host-built child facts are
  re-projected in place, and the tab's displayed child is revalidated against
  the live or retained tree before it is presented. The shared FIFO, recoverable
  failed work and upload byte handles are re-projected as described in
  **Uploads and paste**.
- **Flush rule.** Building the snapshot flushes queued presentation work. The
  snapshot's returned revision is the base, and the live tail keeps only
  operations newer than that base. A flushed row therefore appears exactly once
  — in the base or in the tail — and an operation is never replayed after the
  snapshot already covers it.
- A detected revision gap requests one silent resync of the presented root. No
  spinner, notice or replay of a user action is involved. If the resync fails,
  the connection becomes `stale`, the last transcript stays visible and
  read-only with `This chat could not be refreshed. Reload the page to
  continue.`, and only a page reload recovers it.
- A resume never resends a prompt, answer, cancel or stop, and it never replays a
  user intent. A locally newer draft wins over the host draft: it is re-sent as
  one `chat/draft` and is never overwritten by the restored snapshot.

### Handover

- When a newer connection takes over the same tab context, the older connection
  receives one typed `superseded` frame. The handover is one synchronous step:
  the lease flips, pending deliveries are cancelled and every subscription is
  released, so no command can interleave between the frame and the fence.
- The old connection is fenced for good: it never reconnects, never answers,
  never acknowledges read state and never claims an outcome that arrived after
  the handover. A later transport close does not change the state. It shows
  `Read-only: a newer connection took over this tab.` once.
- Its last facts stay on screen — transcript, selection, notices, delivery
  notice, rejected rows, the ended surface and outcomes accepted before
  handover — and nothing is silently closed. The composer becomes `readonly`
  and the pending-requests strip is hidden.
- A fresh context (duplicate, unknown or evicted) owns nothing, so it can never
  supersede the source tab.

### Receipts

- Every submission has one immutable logical identity (a host-minted action id)
  and exactly one of four outcomes: `accepted` (captured, delivery pending),
  `sent` (delivery confirmed), `failed` (definite no execution) or `uncertain`
  (bytes may have reached the agent; no response). Two submissions with
  identical text are two independent records.
- `accepted` shows `Sending…` once per action per presentation episode and only
  for the presented chat. `sent` writes nothing — the transcript row is the
  record. `uncertain` is terminal and, for an accepted submission, is
  represented in `Failed to send`: its text and descriptors are retained, it is
  never retried, resent or acked as a delivery, and it produces no separate
  `Delivery` notice and no tombstone.
- `failed` is definite. An accepted submission that fails is represented in
  `Failed to send` with its full text, attachment descriptors and reason — no
  composer restore and no `Not sent` row. The text is never overwritten or sent
  again.
- A resume pushes the tab context's unacknowledged receipts across all chats
  plus its rejected rows after the snapshot tail. `receipt/read` answers only
  this tab context's live record or tombstone and reports `receipt-absent` for
  anything else — another tab's id, another project's id or an evicted context.
  `receipt/ack` replaces a settled record with a tombstone (identity, action id,
  outcome, SHA-256 digests) and deletes the payload. An acknowledged action
  never reappears, and a replayed action id replays its record instead of
  prompting again.
- Only opaque action ids live in `sessionStorage`. Message text, attachment
  bytes, drafts and outcomes are never stored in the browser, and the action id
  is never rendered, logged or exposed to another tab. Attachment descriptors
  (id, name, kind, optional size; at most 32) are captured with the acceptance;
  the bytes are not.

### Shared queue

- Busy sends are accepted: a submission sent while the chat is running a turn
  (or while the FIFO is non-empty) is captured and placed in that chat's one
  shared FIFO in acceptance order. There is no per-tab queue; every tab
  presenting the chat sees the same items in the same order, and a later
  arrival can never overtake a queued item. Accepting a queue submission never
  raises `Sending…`.
- The queue drains one item per turn settlement on every protocol (ACP v1 and
  v2): a queued row is not dequeued or sent while a turn is active. On dequeue
  the head becomes the handoff row, displayed as `Sending now` and then
  `Sent, waiting for the agent` until insertion; the handoff row is a delivery
  fact, not a queued row. A waiting row is removable; a delivering or sent row
  offers Cancel only while the ACP v2 agent advertises
  `capabilities.session.prompt._meta["dev.schaltpult/heldPromptCancel"]`. That
  Cancel is a best-effort `$/cancel_request` for the one prompt, not
  `session/cancel`; if insertion wins the race, the normal user bubble appears
  and the message cannot be withdrawn. A held delivery is re-inserted silently
  and keeps its position.
- **Send now** is an explicit per-submission mode on the composer for busy chats with
  a live ACP v2 connection (hidden on v1 and while the protocol is unknown).
  The composer shows a send-action button next to the main button while busy:
  it offers the other mode as `Send now` (carries `mode: "send-now"`) when
  Enter's default is `queue`, or `Queue` (carries `mode: "queue"`) when Enter's
  default is `sendNow`. Clicking it sends the current draft (text and
  attachments) through the same submission path as Enter with that mode; like
  Send, it is never dimmed and does nothing with an empty draft. Alt+Enter also sends
  with the other mode while the control is shown. Enter sends with the user
  setting `busySendMode` (`queue` by default, or `sendNow`), never inferred
  from agent options; when the control is not shown Enter behaves as before and
  the setting has no effect. A send-now bypasses the FIFO and goes out
  immediately while the turn is active (the agent decides whether to insert it
  right away or hold it); it is shown as the handoff row and never changes the
  queued count or order. If a `session/prompt` request is already in flight, a
  send-now waits as a **next row** above the queued rows (`Sends next`), not
  counted, removable, sent as soon as the request settles and before queued
  work. A send-now intent that reaches a busy v1 chat (stale tab or reconnect)
  is accepted as a queue submission and records mode `queue`. A failed or
  uncertain send-now becomes `Failed to send` work, never requeued or
  auto-retried.
- A queued row has **Send now** (`chat/queue-send`) while the composer offers
  that mode. The row leaves the queue and takes the route above; the rows before
  it keep their order. On v1 the host refuses it and the row stays.
- A message that the agent took during a turn is marked `Added to the running
  turn`. Before that nothing says that it steers the turn, because the agent may
  hold it. Neither its send nor its insertion ends the agent's open reasoning
  row: that ends when the agent does something else or the turn ends.
- A user Stop of the running turn keeps the queued rows and next rows on v1 and
  v2 and pauses the queue. While paused nothing drains (neither next nor queued
  rows); a new queue submission joins the back of the paused FIFO, Send now can
  still send without resuming the queue, and the strip heading shows
  `Queued · paused` with **Send queued** (`chat/queue-resume`, clears the pause;
  next rows send first, then the idle-gated queue) and **Discard**
  (`chat/queue-clear` with `includeNext: true`, clears every queued and next
  row and ends the pause). The pause also ends by itself when both queued and
  next rows are gone, and a later submission starts unpaused.
  Stopping/closing the chat clears the still-queued and next rows; the
  waiting-only queued count is reported as before and cleared next rows get
  their own `Cleared M message(s) that were about to send.` sentence.
- The queued count is waiting-only: `N queued` counts rows with no delivery
  state and excludes the handoff row and next rows. Every surface (composer
  chip, Chats card, search result badge) uses that same count and
  wording, hidden at 0; a handoff row or next rows alone leave every queued
  badge hidden and offer no Clear all. Clear all is offered only while the
  count is greater than zero and clears only queued rows.
- Remove and Clear are shared and authoritative: any tab presenting the chat may
  remove one queued or next row, cancel one held delivery the agent advertises,
  or clear all queued rows. Every presenting tab receives the same live
  projection, and the acting tab never mutates its own list optimistically. A
  clear scoped to the presented chat emits nothing when nothing is still
  queued; the cleared count and announcement count only queued rows, never the
  handoff row or next rows.
- The queue is rehydrated silently on resume. After a full server restart its
  texts come back paused; see **Unsent messages over a restart**.

### Send later

The clock button beside Send asks for a time: in some minutes or hours, or a time
of today or tomorrow. The message becomes a row under **Scheduled** in the queue
area, with its local time, **Send now**, **Edit** (text and time) and remove.

- The browser sends an absolute instant; the server's clock decides when it has
  come (checked at least every 30 s, so a clock change counts too).
- A scheduled row does not hold up queued rows and is not in the queued count.
  When due it is sent to an idle chat as a normal prompt. In a busy chat it joins
  the back of the queue, and in a paused queue it stays paused.
- The server must keep running and the chat must stay open; the form says so.
  Stopping or closing the chat discards scheduled rows and counts them with the
  queued ones in the confirmation. Clear all and Discard leave them alone.
- More than 15 minutes late, for example because the computer slept: the row is
  held and says that the time has passed. **Send now** or a new time ends that.
- **Send now** goes past a paused queue. In a busy chat the message is the next
  row on ACP v2 and a queued row on v1.

### After a usage limit

When the agent stops at a usage limit of the account, the queue area says so and
when the limit resets, with **Continue …** and **Dismiss**. This needs an agent
that reports the limit as ACP error `-32003` (draft "Quotas and Limits"), such as
a current claude-agent-acp. The text of an error is never guessed at.

- **Continue** makes a row under **Scheduled**, one to two minutes after the
  reset; the rules of **Send later** apply. Nothing goes on without that click,
  unless you set the chat to **Continue by itself** (below).
  Chats get different seconds, so that they do not all start at once.
- The row says "Continue where you left off." When the agent had not begun, it
  is your own message again. On ACP v2 such a message is also offered as a failed
  send: use one of the two. You can edit the row.
- Queued messages wait in a paused queue. They follow after the continued turn,
  or on **Send queued**.
- When the agent names no reset time, **Continue later…** asks for one.
- When the limit still holds, the offer comes back with the new time.
- **Continue by itself after a usage limit**, in the session options (terminal
  client: in the menu), makes that row without the click. **Short limits only**
  does it when the limit resets within 24 hours, **Any limit** also for a weekly
  one. It is off at first, counts for one chat, and ends when the chat is closed.
  After three limits in a row without a finished turn, and when the agent names
  no reset time, the chat asks.
- Sending another message, Dismiss, or a restart of the server ends the offer.

### Unsent messages over a restart

The server saves the texts of drafts and of queued, next and scheduled rows in
`unsent.json` in the state root (mode `0600`), per project, for the agent, the
directory and the session. Nothing is sent and no agent starts by itself.

- Opening the session again puts the draft into the message box, never over a
  text that is there. The queue comes back paused with **Send queued** and
  **Discard**; scheduled rows show their time and are held.
- Of the drafts of several tabs, the newest that is not empty comes back.
- Texts of a chat that never got a session are offered in the next new chat of
  the same agent and directory.
- Attachments are not saved. A row says how many are missing. A row that had
  only attachments does not come back, and a draft does not mention its files.
- A text is removed from the file before the agent gets it, so a crash never
  sends one twice. Sending, discarding, closing the chat, forgetting the session
  or the project, and the reset remove it too.
- Writes are debounced by 1 s; a graceful shutdown saves the rest. A crash can
  lose the last second.
- The texts can contain secrets. The setting `keepUnsent` (`save` by default, or
  `off`) turns this off, and `off` also removes what is saved.

### Failed to send

- An accepted delivery that fails (`failed`, definite no execution) or becomes
  uncertain (`uncertain`, the agent may have executed it) becomes chat-owned
  failed work: a row carrying the full text, attachment descriptors and the
  reason. `Not delivered` and `Delivery uncertain` label the two meanings;
  uncertainty is never reported as a successful delivery and is never replayed.
- Failed work belongs to the chat, not the submitting tab. It stays reachable
  from every tab bound to that chat, survives the submitting tab disconnecting
  and survives a chat stop, for the lifetime of the server runtime.
- Recover and Discard are explicit user actions and single-winner: exactly one
  tab's command commits, and the outcome is remembered per tab and recovery id so
  a lost response resolves once rather than transferring twice. Recover
  establishes this tab's complete destination before the row is consumed and
  never sends, retries or injects a prompt. When the origin chat is live and
  presented the destination is this tab's own draft; when it is stopped the
  destination is this tab's retained unsent work bound to the origin chat, never
  a survivor chat and never a new chat.
- A non-empty or newer destination needs an explicit `Replace` or `Append` at the
  inspected revision; `Cancel` leaves both the destination and the failed item
  intact, and a stale choice never overwrites the newer draft.
- Upload bytes follow the same failed-work owner: a failed or uncertain
  submission keeps its held bytes in the chat-owned row, and recovery can move
  them into the acting tab's draft. See **Uploads and paste** for the release
  points and the truthful unavailable-byte states.

### Rejected work

- A host refusal of a send leaves the text in the composer, and an accepted
  submission that fails becomes chat-owned `Failed to send` work. Nothing
  creates tab-private `Not sent` records; the slot below is the inert legacy
  surface for them. One row names the originating chat and
  its ordinal when that chat has more than one record; three rows are
  visible and the list scrolls. The message text is never rendered, previewed
  or put in a tooltip.
- **Restore** returns the text to the originating composer only. It presents
  the origin with one zero-ACP activation when needed, never sends, never
  retries and never overwrites a non-empty draft; it announces `This tab's
  draft is newer. Clear it to restore the unsent message.` in that case. A
  gone origin keeps the row and announces `That chat is no longer open.
  The unsent message is kept in this tab.` There is no discard action; the
  record ends with the tab context or the runtime.

### Eviction

- One project keeps at most 32 disconnected tab contexts and 1,000,000 retained
  characters (draft text plus part-filled form values, in UTF-16 code units).
  Eviction is least-recently-detached first and never removes a context that a
  live connection owns.
- An evicted context releases its acceptance payloads and its retained
  stopped-work summaries. A reconnecting tab that finds its context released
  returns fresh and shows `This tab's saved context was released. The view
  starts fresh.` once. That sentence describes the tab context only; it never
  claims a chat, message or delivery was lost.

### Ended root

- When the selected root ended while the tab was away, the ended surface names
  it: `The chat ended while this tab was away: <title>.` The dead mount
  is disposed, the title stays in the head and retained stopped work stays
  reachable through the inherited stopped-work controls.
- There is no automatic successor: no other root is selected, no launcher
  opens and nothing resumes. `New chat` and `Duplicate tab` remain
  available.

### Non-claims

- The browser has no hidden-to-visible reveal producer: that
  reveal stays a native-panel transition, and a reconnect never emits one.
- `uncertain` is never inferred from silence, and no receipt state sends,
  retries or replays a prompt or an answer.
- Locally buffered text that never reached the host is not persisted across a
  page reload, and the UI never claims it was saved. Only the opaque resume
  token and pending action ids live in `sessionStorage`.
- There is no server-restart transcript or upload-byte recovery: a
  restart rejects stale runtime, action and upload-handle references and lands
  on the welcome/recents surface.
- `Failed to send` work does not survive a server restart, and
  there is no cross-chat failed-work inbox: failed work is reachable only from
  tabs bound to its own chat for the runtime's lifetime.
- Evidence is Linux/Chromium headless only. These results do not establish
  Windows, native-editor, headed or screen-reader behavior.

## Read and unread

For the open project, acknowledgment is per tab and per root, never a shared
project fact; the feed's flag of other projects is separate (below). Displaying
a root never clears a child's unread state; child content is acknowledged only
by a displayed child view.

The Chat region acknowledges the revision it currently displays only while all
of this holds:

1. the document is visible (`document.visibilityState === "visible"`; OS
   occlusion and window focus are never guessed);
2. the Chat region shows this tab's selected live chat, not the
   launcher, a consent card, the welcome/empty surface, a stopped state or a
   loading/restoring one;
3. at least 50% of `#chat-region`'s rendered area intersects the visual
   viewport (measured against the visual viewport, so pinch zoom stays
   truthful);
4. no drawer or scrim covers it;
5. the first user interaction inside the Chat region has happened since it
   became eligible — a transcript scroll, a pointer or keyboard activation, or
   composer focus/typing. Becoming visible alone acknowledges nothing, so a
   reload is not a read receipt, and interacting with the pending-request strip
   or the notices does not acknowledge the transcript.

- **Monotonic and revision-scoped.** An acknowledgment names the displayed
  revision and clears only up to it. A late acknowledgment from a hidden or
  covered period leaves newer content unread; it never clears a newer revision
  or moves/removes a newer first-unseen marker.
- **First-unseen marker.** While a presented root has unseen items, the
  transcript shows one `New since your last view` marker immediately before the
  first unseen item, with the `Since you left` summary described above, and the
  existing first-unseen > anchor > pinned bottom > bottom scroll precedence
  applies.
- **No cross-tab effect on the open project's cards.** One tab reading a root
  never clears another tab's unread dot or marker on the open project's cards.
  Unseen items are marked on every append, including in the focused root, so a
  hidden or covered tab keeps accumulating unread until it acknowledges.
- **Other projects.** The project feed shows a chat or listed active subagent
  of another project as unread from that project's own read state
  (`src/server/sharedReadStates.ts`, using the same monotonic, revision-scoped
  rules as the per-tab model). Every append marks it unseen; when any
  connection of that project acknowledges the displayed revision, opens or
  writes in the chat, or **Mark all read** runs there, the shared state clears
  too, so the mark in another client's or tab's list goes away. **Mark as
  unread** sets it there as well. The per-tab read state above is unchanged
  for the open project's own cards; the shared state is runtime-local, keeps
  no content or drafts, and only its unread flag crosses the feed.
- **Silent.** Acknowledgment is announced never: the dot disappears, the marker
  moves with the acknowledged revision and then goes away, and no status line
  says "marked read".

## Subagents

A root's agent may announce child sessions. The browser projects them from
host facts: the same association, work-state and request rules apply to a child
as to a root, with no second store and no second transport. The browser
advertises the `subagents` client capability on ACP v1, as does the native
VSIX; the v2 handshake carries no client marker and v2 subagent updates are
handled without one. The behavior below is exercised by the real-server and
real-Chromium suites.

**How a child appears.** Each announcement adds a nested row under its parent
in announcement order (never sorted), at its depth, with the ancestor titles
outermost first. Inactive children are grouped per parent under the host label
`Inactive subagents (n)`; branches start expanded and groups start collapsed.
The parent card carries one host rollup sentence built from live facts:
`1 subagent needs input` / `<n> subagents need input`, `1 with new activity` /
`<n> with new activity`, and `1 with a reported error` / `<n> with reported
errors`. A descendant's unresolved request counts as the root's own effective
needs-input, so **Next needing input** can present the child owner; it
revalidates that owner against the live tree before presenting. **Search**
reaches children inside a collapsed branch. A selected child's whole path is
force-revealed without writing a collapse record, so a later republish cannot
re-hide it. Expansion, grouping, reveal, search and Next are host-owned
navigation: they send no ACP call and spawn no process.

**The restricted child view.** Selecting a child replaces the Chat mount with
that child's own view. The strip shows the host designation `Subagent · <title>`
and an `Ancestors` breadcrumb (root, each ancestor, the current child); the
pinned notice states `This subagent's work is assigned by <parentTitle>.` The
timeline, revisions, title, work state and pending requests are the child's
own. Usage, cost and directories are the child's own facts and are never summed
into the root: `Context unavailable` and `This subagent has not reported usage`
before a report, `Cost: unknown` when a report carried no cost, and
`inherited working directory` when the child reports none. Validated images
share the one root-tree image budget. There is no composer, queue, draft,
attach, rename, close, reconnect or prompt-setter control for a child: a
command that tries to use one on a child is refused with
`This action is not available for a subagent.` and zero effect.

**Answering child requests.** A child permission, form or URL is a card in the
displayed child's transcript, keyed by the typed owner (chat, child, request
id). The request id keeps its JSON-RPC kind, so a numeric `1` and a string `"1"`
never collide. The first valid answer wins and every tab then sees the frozen
audit; a later activation in another tab reads
`That action is no longer available for this subagent. Open an ancestor to continue.`
A child permission
inherits the receipt-time effective policy: `Allow all` covers permissions only,
and child forms and URLs stay explicit user actions. A child form focuses its
first control once per activation.

**Stop this subagent's work.** `Stop this subagent's work` first reveals
the inline confirmation `Stop this subagent's work?` with the `Stop work` and
`Keep working` controls. `Stop work` sends exactly one host-validated cancel per observed
work episode under a fresh plain-object grant; `Keep working` or Escape
dismisses the confirmation and sends nothing. While the cancel is pending only
`Stopping…` shows. It persists until the agent reports the outcome; the strip
then shows the reported idle or error. A refusal reads
`That action is no longer available for this subagent. Open an ancestor to continue.`;
a failed send reads
`Could not request cancellation. No outcome was reported; you can try again while work is still active.`,
and an undelivered answer reads
`The response was not delivered. This request is still open; try again.`
A cancel never cascades to a descendant. Closing the root retires the whole
tree once.

**Directed messages.** A directed report between two announced participants
renders as a non-actionable, host-labeled row. Same message id replaces in
place, a chunk appends, and a counterpart link is offered only when the stored
references and the live tree both hold; otherwise the row stays inert.

**Parent recovery.** A displayed child follows its owning root's binding.
During a restore the banner reads
`Restoring this chat. This subagent's current work is not confirmed.`;
fresh observations are staged and rolled back if the restore fails. A failed or
unavailable view composes one host sentence ending
`This subagent view is read-only.` A rolled-back child that still has a request
reads
`This request is still available, but this subagent's earlier work was not restored. Answer it here or open an ancestor.`
A retired transport reads
`This subagent is no longer available. Open an ancestor to choose another chat.`,
and an unrenderable child reads
`This subagent view cannot be shown. Open an ancestor to continue.` Retained
agent-reported content is marked `Agent-reported history — may be incomplete`;
with no retained content the view states
`This subagent's transcript is unavailable.` A stale ancestor link reads
`That chat is no longer available. Choose another ancestor from the breadcrumb.`
Recovery is always an explicit root action from a root-presenting connection:
a child view never starts its own restore, and a failed, request-only,
historical or unavailable child is never silently redirected to the root. The
one announced transition is a refresh that finds the child gone: the tab keeps
the root and states the §13.4 unreachable sentence.

**Locations, captured bodies and bytes.** Child stored locations and captured
bodies resolve under the call's receipt-time effective directory (the child's
own cwd, then the root's) with the same use-time containment as roots, and are
refused by default outside it. Captured handlers are bound to the full owner
tuple including the displayed child, so one child's handle never resolves in
another scope. Child work has no byte path of its own: root drafts,
submissions, queue and failed-work bytes stay under their root owners while a
child is displayed, during parent recovery, and when the tree retires.

**Tabs, forms and acknowledgement.** Child selection, viewport, partial form
values and acknowledgement are per-tab facts keyed by chat, optional child and
interaction; the shared request and transcript facts remain project facts. A
refresh restores the displayed child, viewport and still-valid partial values
from host facts. When another tab's settlement invalidates this tab's partial
answers, the card states
`This request was answered in another tab. The form here is no longer valid.`
and focus does not move. A displayed child
acknowledges only its own revision; a root view never clears child unread, and
a child view never clears a sibling's.

**Build, start and evidence.** Build and start the standalone server with the
commands in **Checkout, build and start** (`npm run build:standalone`,
`npm run start:web`). The subagent evidence runs against a real agent and a
real browser:

```bash
npm run build:vscode
npm run test:webapp -- test/browser/webapp/childWorkload.spec.ts
./node_modules/.bin/mocha --no-config --timeout 300000 dist-test/test/serverChildWorkload.test.js
```

The server workload prints one `PHASE56_WORKLOAD` JSON line with switch
latency (p50, p95, max), the number of switches and the ACP lines gained (0).

**Non-claims.** History discovery and explicit reopening are documented in
**History** below, and a reopened parent restores no child session. There is no
server-restart durability for a child transcript, no project-tree Attach, no
automatic restart or prompt replay, and no global modal. Evidence is
Linux/Chromium headless; the installed-VSIX smoke and real-agent
interoperability are not covered by the automated suites.

## History

The Agents/history tree lists saved sessions for the selected project folder and
reopens one only when you ask. The behavior below is exercised against the real
server, a real stdio agent and real Chromium.

### What the tree shows, and from where

One agent row appears per configured agent. Its saved-session children come
from exactly one source at a time (the exclusivity rule: sources are never
merged):

| Source | When it applies | What you see |
|---|---|---|
| Agent-listed | The agent advertises `session/list` **and** discovery access is granted for its exact launch tuple | Rows the agent itself lists for this folder; the agent row reads `<executable> · Agent-listed history` while expanded. Local rows are not shown beside them. |
| Local fallback | The agent has no listing but advertises load or resume, or its capabilities are not known yet and local entries exist | Rows from local metadata; the agent row reads `<executable> · Local history` while expanded. |
| Consent | The agent advertises listing but access is not granted | Any local rows, then one `Grant access…` leaf (see below). |
| Cold | Capabilities unknown and no local entries | `No history yet` with `Saved sessions appear here after an agent chat.` |
| Unavailable | Capabilities known, no listing, no load, no resume | `History unavailable` with `This agent does not advertise session listing or reopening.` |

The other leaves, quoted from `src/sessionTree/model.ts`:

- `No local sessions for this folder yet.` under the consent leaf when there are no local rows.
- `No sessions for this folder` when an agent-listed sweep is empty.
- `Couldn't load history` with `Retry to load this agent's sessions.` when a first page fails.
- `Couldn't load more` with `The sessions already shown are unchanged. Retry to continue.` when a later page fails.
- `Authentication required` with `Sign in to list this agent's history.`

A session row's label is its title, else its first prompt (each cut at 60 code
units with a single `…`), else `Session <first 8 of the id>`; an open one adds
` (open in Chat)`.
Its description is the relative time, plus ` — Earlier messages unavailable`
for a resume-only agent or ` — Cannot reopen` for an agent that can neither
load nor resume. A row whose agent cannot reopen is shown inert
(`aria-disabled`): it stays reachable by arrow keys and sends nothing. When the
agent's capabilities are not known yet the tooltip says `Reopening needs this agent's capabilities, which are not known yet. Start a chat with it once.` and the row stays openable.

### Other projects

With more than one saved project the pane has a group per project, by name. The
open one is marked and unfolded; the others start folded. Unfolding one lists its agents and, below
an expanded agent, its saved sessions, with that project's own consent and
sign-in. Opening a session or starting a chat there switches the tab to that
project and chat. Agents are added, changed and removed in the open project only.

Each unfolded project uses one more connection. It can send only the commands of
this pane and receives only its frames, and it does not change when the project
was last opened. Folding the project closes it and ends its listings.
Switching projects leaves the groups, expanded agents and listed sessions as
they are, further pages included.

### Expansion, discovery and pagination

- **Expanding an agent row starts one listing for that tab only.** Nothing is
  listed at page load, at server start or by another tab's expansion. The
  listing is one retained agent child per expanded agent per tab; two tabs of
  one project hold two independent operations, children and cursors.
- **Pagination** is explicit. A trailing `Load more…` leaf requests the next
  page over the same child; while it runs it reads `Loading more…` and the rows
  already shown stay. The first page reads `Loading…` until it arrives. Rows keep
  the agent's page order; the host never re-sorts them. The client never
  supplies an operation id, a folder or a cursor.
- **The sweep that prunes local metadata.** When a listing has loaded every page
  without an error, filtered to the selected folder, the host removes local
  entries for that agent and folder that the agent no longer lists. Sessions
  open in a live chat are protected, and a partial or errored listing prunes
  nothing.
- **Release.** Collapsing a row, **Refresh**, closing the tab, a disconnect and
  server shutdown each release that tab's operation and stop its child. Late
  pages for a released operation are inert. Live chats keep running.
- **Refresh** is offered only for agents whose history can be listed live
  (the agent advertises `session/list` and discovery access is granted); every
  other row shows no Refresh action. On a collapsed row Refresh expands the row
  and starts a new listing for that tab from the first page. On an expanded row
  it releases that tab's operation and starts a new one the same way.
  **Retry** re-issues an errored listing on an expanded row; without an
  operation it answers `That listing is no longer available.`, as does a late
  Refresh whose listing no longer exists.

### Discovery consent and sign-in

- Listing starts an agent process, so it needs the same durable, exact-launch-tuple
  consent as a launch (see **Consent and agent definitions**). When access is not granted
  the tree shows one `Grant access…` leaf. Activating it opens an **inline
  block in the tree** — never a chat card, and never a bare grant control.
- The block asks `Allow this agent to list its saved sessions?`, shows
  `Runs:` with the literal command and arguments and `Working directory:`, the
  local-code warning (`This agent runs local code on your machine: it can read and modify files and execute commands in the chosen working directory.`) and, for an `npx` agent definition only, `Agents launched with npx may download code on each run; npx @latest versions can change without notice.` Buttons: `Grant discovery access`
  and `Cancel grant`.
- The grant is written durably before any listing starts. A failed write says
  `Discovery access could not be saved. Try again.` and starts nothing. If the
  agent's command changed since the block was drawn, nothing is granted and the
  block is shown again with `The agent's command changed. Review it again before granting.`
- After a grant, every tab that has that agent expanded starts its own listing;
  a collapsed tab starts none.
- When an agent answers a listing with `authentication required`, the tree shows
  `Authentication required` and one row per advertised method. An
  **agent-type** method is actionable: choosing it signs in on that tab's own
  operation, then retries the listing once on the same connection. A
  **terminal-type** method is guidance only in the browser, with
  `Terminal sign-in — run this method outside the browser.`; a method without a
  description reads `Sign in with this method.`. A method that is no longer
  answerable says `That sign-in method is no longer available. Refresh to try again.`; a rejected
  sign-in says `Sign-in did not complete. Choose a method to try again.` Only environment variable
  **names** of a method are ever shown, never values.

### Copy Session ID and Forget

- **Copy Session ID** (row menu) writes the id to the clipboard. The result is
  reported on the row: `Copied` or `Copy failed.` The clipboard needs a secure
  context (loopback counts); elsewhere the row says `Copy failed.` and never a
  false success.
- **Forget Session** appears only on local-source rows and is a two-step
  confirmation: `Forget '<label>' from local history? The agent's own record is not deleted.` with `Forget session` and `Cancel forget`. It removes that
  one local metadata entry and nothing else: it sends no `session/delete`,
  never stops a live chat, and a still-live chat can record the session again.
  A row that is no longer there answers `That session is no longer in local history for the selected folder.`
  Agent-listed rows have no Forget.

### Delete a session at the agent

- **Delete session at the agent…** is on a session row (button and row menu) when
  the agent advertises `session/delete`, may be started, and no chat here has the
  session open. Agent-listed and local rows both have it. An agent used only by
  an older version offers it after its next start or listing.
- Two questions come one after the other: `Delete '<label>' at <agent>?` with
  `Continue…`, then `Really delete '<label>'? This cannot be undone.` with the
  session id and `Delete for good`. `Keep session` or Escape ends either one. The
  last question has the buttons in the other order, so a double click deletes
  nothing. Only the second answer sends `agents/delete-session`.
- The host starts the agent on a connection of its own, checks the capability
  again and sends `session/delete`. The row says `Deleting…` and cannot be opened
  meanwhile. Then the row goes in every tab, with the local entry, the unsent
  text and the sent messages of that session (**Search earlier messages**).
  Files in the project stay as they are. **Forget Session** keeps the sent
  messages.
- When it fails, the row says why. When the agent ends or does not answer within
  a minute after the request, the row says that the deletion is **not confirmed**:
  refresh to see if the session is still there.
- A chat of another program with the same session is not detected.

### Explicit reopening

- Clicking (or Enter on) a session row sends one `agents/open-session` naming
  the exact agent, folder and session id. The host checks it is a current row,
  derives the method from the agent's persisted capabilities — **load** when it
  advertises `loadSession`, otherwise **resume** when it advertises
  `sessionResume` — and never takes the method from the client.
- The opening tab shows the `Loading session…` overlay with the session's label
  and **Cancel loading** (Escape also cancels). Cancelling restores the previous
  state and adds the notice `Load cancelled`. Pressing **Cancel loading** before the
  load request exists is a no-op. A reload during the load keeps the overlay,
  but only the connection that started the load can cancel it.
- **One process per session.** A session already open in this project is
  focused, not reopened; a second tab that opens it joins the same chat. Opening
  a different session starts one new agent process and sends one load or resume
  request.
- Outcomes are always visible:

| Outcome | What you see |
|---|---|
| Opened or already open | The chat is shown in the opening tab |
| Resume-only agent | The session resumes (never loads) and the transcript shows the earlier-messages-unavailable notice |
| Agent asks for sign-in during the load | The chat is kept and the shared sign-in card is presented |
| Load failed after the session was established | The retained, rolled-back chat stays inspectable and no longer claims the session |
| Agent left the catalog | `That agent is no longer configured.` |
| Access withdrawn | `Discovery access for this agent is no longer granted.` |
| Agent cannot reopen | `This agent cannot reopen that session.` |
| Agent says the session does not exist | `This session no longer exists on the agent side. It was removed from local history.` |
| Any other failure | `Could not open the session. Start a new chat.` |
| Row no longer current | `That session is no longer shown here.` |

- Nothing opens automatically: not at start, not at restart, not on
  expansion. A reopened parent restores no child session and replays no
  prompt; the parent-recovery frames described under **Subagents** apply.

### What a restart restores

The server keeps these versioned (`version: 1`) documents under the application
state root, each keyed by project id and never written inside a project
repository:

| File | Holds | Bound |
|---|---|---|
| `history.json` | Session metadata per project, agent and entry (id, folder, title, first prompt, times, pinned) | 50 entries per agent, pinned ones always kept; title and first prompt capped at 120 UTF-16 code units; FIFO |
| `session-capabilities.json` | Each agent's last advertised session capabilities | one record per agent |
| `session-options.json` | The last session options snapshot per agent | one record per agent |
| `session-commands.json` | Each agent's last advertised slash commands | one record per agent |
| `prompt-history.json` | Texts of sent messages, unless `promptHistory` is `off` | 300 per project, 10,000 characters each |
| `unsent.json` | Texts of drafts and waiting messages, unless `keepUnsent` is `off` | 100 entries and 1,000,000 characters per project |
| `saved-prompts.json` | Prompts the user saved under a name, for all projects | 200, 100,000 characters each |
| `permission-rules.json` | "Always allow" rules: project, agent definition fingerprint, directory, and the command with its raw input fields | 500, 4,000 characters of raw input each |

History writes are debounced by 1 s (trailing); every document is written by one
in-process FIFO through a same-directory temp file, `fsync` and atomic rename.
A session is recorded in `history.json` when its first prompt is sent (direct or
queued), not when its turn ends. A graceful shutdown flushes them after chats
have closed; an abrupt kill can lose at most the last
second of history metadata. A malformed or unsupported-version document is an
explicit error with no write path. No transcript, answer, environment value,
token or operation id is ever stored in them, and message texts only in
`prompt-history.json`, `unsent.json` and `saved-prompts.json`. The exception is a
rule in `permission-rules.json`: it keeps the command as the card showed it, with
any environment values the agent put into the request.

After a restart the tree restores history metadata, session capabilities,
session options, slash commands and the durable discovery consent, every agent
row starts collapsed, and nothing spawns at bind. It does **not** restore
drafts, upload bytes, queues, failed or stopped work, discovery operations
(every earlier operation id is unknown), tab contexts, chats or cards.
Expanding is explicit and starts one new child. Forgetting a project through
`POST /api/projects/forget` drops that project's namespace from all five
documents (after the forget succeeded, before the response).

### Build, start and the history evidence

```bash
npm ci
npm run build:standalone  # server, web app and terminal client
npm run start:web      # node dist/server/main.js; prints the loopback URL
```

Set `SCHALTPULT_STATE_DIR` to an absolute directory to keep the four
documents somewhere known (see **Saved projects and the application state
root**). To run the history evidence:

```bash
npm run build:vscode
npm run test:webapp -- test/browser/webapp/historyDiscovery.spec.ts \
  test/browser/webapp/historyRowActions.spec.ts \
  test/browser/webapp/historyRestart.spec.ts \
  test/browser/webapp/historyWorkload.spec.ts
node scripts/tsc-test.mjs
./node_modules/.bin/mocha --no-config --timeout 300000 dist-test/test/serverHistoryWorkload.test.js
```

The workload prints `PHASE57_WORKLOAD` JSON lines (latency p50/p95/max, request
counts, process and operation counts back at baseline). Its budgets are literal
in the tests: p95 of at most 500 ms for load-more and focus, and at most
5000 ms for an expansion.

**Filter.** The box above the agents, or letters typed in the list, leave the
entries whose own name, agent or project has these words. Only listed sessions
are searched; folded agents are not, and `Load more…` stays. `Enter` opens the
first match, `Esc` shows everything again.

**Non-claims.** There is no search of sessions that the agent has not listed, no cross-host sharing of history, and no
folder picker in the browser. There is no automatic restart, restore or replay.
The installed-VSIX smoke and real-agent interoperability are not part of the
automated evidence. The workload commands above cover history discovery only;
they are not the full multi-root, multi-project, multi-tab soak. Evidence is
Linux Chromium headless; Windows, native-editor and assistive-technology
behavior is not claimed.

## Consent and agent definitions

- The management surface is the **Agent definitions** drawer, opened from the
  header's agent icon or the narrow strip. It is separate from Settings and
  from the Projects drawer.
- Agent definitions come from the standalone config (`SCHALTPULT_CONFIG`, default
  `~/.config/schaltpult/agents.json`) or per-project overrides. The same
  literal-argv rule applies: no shell, empty arguments and quotes preserved.
- **Global layer.** `agents.json` stays the flat `name → agent definition` map you can
  hand-edit; no envelope or migration is required. The editor writes that same
  shape. Invalid sibling entries are preserved raw; the merged catalog
  is never written into your file.
  The server looks at the file every second, so an edit by hand counts at once:
  for the next chat, and in every open view. An open chat keeps the connection
  it has. While the file cannot be read, the last good definitions stay in use
  and a message says so; a single invalid entry is left out. A changed command,
  argument or environment asks for approval again, as after a save.
- **Project overrides.** Whole-definition replacements live in the versioned
  `configuration.json` under the state root, keyed by persisted project id.
  Overrides never merge fields with the global layer: the highest
  defining layer wins as a whole. The management surface always shows the
  effective value and its scope (`Global`, `This project`), and
  exposes the other layers on demand.
- **Protocol.** The agent definition editor sets `protocol` to `v1`, `v2`, or
  `auto`; a missing value means `v1`. `auto` tries ACP v2 first, reconnects
  once with ACP v1 when the agent only speaks v1, and caches the negotiated
  version for that launch definition. The form always writes the selected
  value, and a later form save keeps it.
- **Hidden options.** `hiddenOptions` is an array of session option ids hidden
  from the chat's session-options UI for that agent. An id matches a
  configuration option's `id` exactly; the literal id `"mode"` hides the mode
  selector for agents that use legacy `modes`. Unknown ids are harmless. This
  is display-only: the aggregate keeps the full option list, so set-config
  handling, persisted per-agent values and the pre-session prefill are
  unchanged — a value picked before hiding (for example `busy_prompt=steer`)
  keeps applying invisibly. Changing `hiddenOptions` takes effect in open chats
  of that agent without reconnecting. The editor shows the options the agent
  has advertised as checkboxes (display name and id) plus a free-text field
  for ids not currently known (comma or newline separated). A common use is
  hiding an agent's own busy-send option (for example the `busy_prompt` id) when
  schaltpult already owns busy-send behavior through `busySendMode`; set
  `"hiddenOptions": ["busy_prompt"]` on that agent definition. In VS Code, edit
  `schaltpult.agents` in `settings.json` (the schema documents the field).
- **Revisions and stale writes.** Each stored entry carries a content-derived
  `entryRevision`; a save or removal submits the revision it was edited from.
  A mismatch writes nothing and returns the current value, defining scope and
  `entryRevision`. The editor keeps your values, shows the returned current
  value beside them, and resolves only through an explicit **Apply mine with
  current revision** or **Use current**. This is the `stale` review: no
  automatic overwrite and no silent form replacement on a broadcast.
- **Removal.** **Remove override** deletes only the project entry, keeps every
  live process running, reveals the global agent definition or nothing, and revokes the
  removed override's exact grant. **Remove agent** states the scope and the
  affected project/chat set, re-asks if that set changed, retires only that
  set, and then removes the entry. A global removal affects only projects that
  inherit the global agent definition; a project with its own override keeps running.
  Grants are revoked only for the removed exact `(name, command, args, env)` tuple;
  re-adding the same agent definition later requires a fresh consent.
- **Durable consent.** Grants live in the versioned `consent.json` under the
  state root, keyed by project id and the exact `(agent, command, args, env)`
  tuple, with a `grantedAt` audit timestamp. Environment is part of the
  identity as its sorted key names and a SHA-256 digest of the sorted
  key/value pairs; values are never stored in clear. A launch awaits the
  durable write before it reports a grant as persisted; a failed write refuses
  the launch. Grants survive a server restart, so a granted tuple launches
  again without re-asking.
- **Environment visibility.** Env values are shown and edited (key/value rows)
  only in the **authorized management surface**. The ordinary agent list, the
  consent card, diagnostics and logs never carry them. The management read is
  a session-bound direct response; broadcasts strip env from every entry and
  layer.
- Activating an agent definition requires **explicit project-scoped consent** for the exact
  `(name, command, args, env)` tuple. Changing the command, any argument or the
  environment re-asks; changing only `protocol` or `displayName` does not.
- Consent and authorization are separate gates. A valid cookie alone spawns
  nothing.
- The selected working directory is canonicalized once and displayed; a
  different selection cannot retarget a running process.
- The consent card shows the literal argv and the OS-privilege warning: the
  agent runs under its user account and credentials.

## Approval, inactivity and logging settings

The **Settings** view is a dedicated surface reachable from the welcome screen
and from a live chat. It groups the behavioral keys under **Permissions**,
**Chat** and **Logging**, named exactly as their VS Code counterparts
minus the `schaltpult.` prefix: `autoApprovePermissions` (`ask` | `allowAll`,
shipped default `ask`), `busySendMode` (`queue` | `sendNow`, shipped default
`queue`), `promptHistory` and `keepUnsent` (`save` | `off`, shipped default `save`),
`inactivityWarningSeconds` (numeric seconds, shipped default `300`)
and `logLevel` (`error` | `warn` | `info` | `debug`, shipped default `info`).
It does not manage agent definitions; those live in the dedicated **Agent
management** drawer, reachable from the header and the narrow strip. That
drawer follows the current selection: global definitions on the welcome
surface, and the selected project's effective definitions when a project is
open. The **Projects** drawer is the project catalog and setup surface only.
The same six shared settings are offered in the terminal client's **Server
settings** menu page (`docs/TUI.md`, **Server settings**): one row per setting
with its effective value and layer, a **Global** / **This project** scope
switch, and change or removal in the selected scope. Both clients share the
keys, frames, save/remove commands, revision check and edit/conflict logic in
`src/client/settingsEdits.ts`. A new setting needs only its catalog key and its
`SETTINGS_META` entry (with a required `section`); both clients take their
rows and the shared `SETTINGS_ORDER` from them, so neither keeps its own key
list.

- **Two durable layers.** The **global** layer is the versioned
  `settings.json` (`{ "version": 1, "settings": { ... } }`) beside the global
  `agents.json` in `SCHALTPULT_CONFIG` (default `~/.config/schaltpult/`).
  **Project overrides** use the same per-key whole-value entries in the
  `settings` section of `configuration.json` under the state root. Both files
  keep the durable-write discipline and explicit error state described above.
  `settings.json` never holds agent definitions and `agents.json` stays agent-definitions-only.
- **Precedence inspection.** The control shows what the selected scope stores
  itself, or `Not set, inherits …` when it stores nothing. A line below names
  the effective value when another scope defines it, and the info button lists
  every layer (`Default`, `Global`, `This project`). The same resolver output the server applies is what the view renders;
  the browser never derives a policy.
- **Explicit save and stale review.** Each stored key carries a content-derived
  revision. A save or removal submits the revision it was edited from; a
  mismatch writes nothing and returns the current value, scope and revision.
  The view keeps your draft beside the returned value and resolves only through
  **Apply mine with current revision** or **Use current**. A settings broadcast
  updates the facts but never replaces an unfinished draft; it shows a
  settings-changed notice with **Use current** instead. The terminal client
  reports the same stale answer and broadcast with the same choices and keeps
  the draft as well.
- **Invalid input and `0`.** The inactivity field is pre-validated in the view
  with the same bounds as the server — a whole number of seconds between `0`
  and `86400`. Invalid input is refused visibly and sends no command. `0` is a
  valid stored value meaning **disabled**, distinct from an absent key
  (inherit/default). A stored invalid or corrupt value falls back to the
  documented `300`-second default with a diagnostic.
- **Removal means inheritance.** **Remove stored value** deletes the selected
  layer's entry (a project removal restores global inheritance, a global
  removal the shipped default). It is never a write of `0` or any other value.
- **Live, scope-correct application.** A write publishes a versioned
  `settings/effective` snapshot with the changed keys. A project write reaches
  only that project; a global write reaches only projects whose defining scope
  for that key is global, so a project override shields both its view and its
  live inactivity watchdog. Watchdogs re-derive the threshold on the next
  evaluation while preserving elapsed progress. Settings survive a server
  restart; `settings.json` and `configuration.json` are both durable.
  An edit of `settings.json` by hand counts at once too, with the same rule for
  a broken file. An edit of `configuration.json` by hand needs a restart.
- **Busy-send default.** `busySendMode` selects Enter's busy-send mode on live
  ACP v2 chats while busy: `queue` (default) holds the message until the turn
  ends; `sendNow` sends at once, and the agent decides whether to insert it
  into the current work or hold it. The composer's send-action button offers
  the other mode (`Send now` or `Queue`) and sends the current draft with it;
  Alt+Enter does the same from the keyboard. On ACP v1 or unknown protocol the
  control is hidden and messages always queue. It is never inferred from agent
  options and never sent to the agent. A setting change re-pushes the default
  to open chats without a reload.
- **Log level.** `logLevel` is global-only: one process-wide server log cannot
  follow projects that disagree. The **Logging** section's **Log level** row
  stays visible in project context but offers only the Global scope; a
  project-scoped save or remove is refused and a hand-written project value is
  ignored with a warning diagnostic. The four
  levels filter the server's stderr log, not the diagnostics ring or drawer
  (whose entries and All/Errors/Stderr/Lifecycle filter are unchanged); traffic
  logging is governed separately by `logTraffic`. The level applies once
  `settings.json` loads, and immediately after a global save, a removal or an
  edit by hand; lines emitted before
  settings load can still appear at `info`. At the default, stderr is quieter
  than before and each line is prefixed with its timestamp and level. Error
  lines and the level-change line (`log level set to <level>`) are always
  written. The level is not synchronized with VS Code's `schaltpult.logLevel`.
- **From the warning card.** The inactivity warning's **Warning settings**
  action opens this Settings view; the browser consumes the intent locally and
  never forwards it to the server.
- **Receipt-time approval.** Permission requests snapshot the effective policy
  when they are registered; changing a setting or the chat toggle afterwards
  affects only subsequent requests and never settles a pending card. An
  effective durable `allowAll` wins over the per-chat toggle (the both-on rule)
  and the settled-card provenance names the durable layer
  (`Auto-approval enabled by Settings (global)` / `(this project)`); the toggle
  alone names `Auto-approval enabled for this chat`.
- **Always-allow rules (D-76, D-77).** Between "ask" and "allow all": a
  permission card offers **Always allow…** when the request can have a rule. It
  first shows in full what the rule covers; **Save rule and allow** then allows
  this request and saves the rule. There are two kinds:
  - *Read and search in this project*: the request's kind is read or search, it
    names at least one file, and every file exists and is, with symlinks
    followed, inside the chat's directory. A path in the raw input that leads
    outside, or that is not certain (`..`, `~`, a variable, a link that leads
    nowhere), asks. Paths, patterns and line numbers may differ from request to
    request; every other raw input field has to be equal.
  - *This exact command*: the request's kind is execute and the raw input names
    one command, as text or as a list. The command, the working directory, the
    tool name and every other raw input field have to be equal. There are no
    prefixes and no wildcards, and nothing is trimmed.

  Only the raw input fields `description` and `timeout` are ignored. Titles and
  descriptions never count. A rule belongs to one project and to one agent
  definition: its name, command, arguments and environment. It answers with the
  agent's one "allow once" option, never with a lasting permission, and asks when
  there is none. The settled card says **Allowed by your rule** and names it.
  Subagents follow the same rules, with their own working directory. **Settings**
  lists the open project's rules under **Always allowed**, each with **Remove**,
  which counts from the next request. A list that cannot be read means no rules,
  and Settings says so.

  *What a rule is not:* a sandbox. The kind, the command and the files are what
  the agent reports. The agent runs as you and could report something else, and
  what a command does can change while its text stays the same: `npm test` runs
  whatever `package.json` says. Rules save clicks.
- **Temporary root-chat override.** The **Auto-approve permission requests in this chat** toggle
  emits an authority-validated intent. The fact lives once on the owning root
  chat aggregate: every tab of that chat mirrors it, descendant sessions
  inherit it, and it is never written to `settings.json` or
  `configuration.json`. Turning it off drops the override; a server restart
  never restores it. It applies from the next request onward. The control is
  shown on a pending permission card; it is not a separate header button, and
  the options panel is exposed in the standalone webapp: its opener is the
  status bar's **Session options** control, the panel shares one Model
  combobox with the status bar, and an on/off option is a checkbox in both
  (`src/webview/optionControl.ts`).
- **Elicitations stay explicit.** Allow-all never answers a form or URL card;
  those settle only through an explicit Send/Confirm or Open.

## Chat workflow

- First send creates exactly one lazy ACP session; the transcript streams
  incrementally through the shared reducer (thoughts, plans, Markdown, tool
  rows, unicode and validated inline images).
- Permission requests are mandatory and blocking: answer each card explicitly.
  The settled card is an immutable audit record.
- **Stop turn** applies to the captured turn — a delayed cancel for turn 1 can
  never affect turn 2. Cancelling persists until the agent's actual settlement.
- **Stop and close chat** is scoped, revalidates live consequences, and asks for
  confirmation. Each tab keeps its own unsent draft as explicitly recoverable
  work; it is never auto-submitted and never transferred to another chat.
- Optional root interactions (form and URL elicitations) are advertised and
  settle explicitly; see **Optional interactions** below. Subagent-owned
  permissions, forms and URLs are answered under the typed original owner,
  once across tabs; see **Subagents** below.
- Refresh or reconnect installs a complete server snapshot plus its live tail;
  the rendered projection equals the live one, and a locally newer draft is
  never overwritten.
- **Forking.** Fork actions appear when the agent advertises `session/fork`
  and the session can be replayed (v1 `loadSession`; v2 replay-capable
  resume), and the chat is ready, established and idle. **Fork chat** in the
  chat-head View menu copies the whole chat into a new chat with its
  own agent process. Message rows the agent anchors with `cursor_update` offer
  **Edit in new chat** beside a prompt (the prompt returns in the new chat's
  composer, above any text already typed there; attachments are not carried
  over) or **Fork from here** under a reply (copies through that reply). An
  unplaced or unknown anchor shows no action; a cursor rejected with `-32602`
  is no longer offered. A chat whose agent announced no positions has only
  whole-chat **Fork chat**. While one fork is in flight, another request is
  refused. The forked session id is closed on the source connection when
  `session/close` is advertised, and the copy opens through the normal replay.
- **Going back to a prompt (ACP v2).** With an agent that supports `session/rewind`,
  user prompts whose cursor offers rewind show **Edit here**. The row asks
  inline before sending anything (`Remove this message and everything after
  it? This can't be undone. Files changed since then stay as they are.`, with a
  sentence added when the prompt has attachments; **Remove and edit** /
  **Cancel**). Confirming stops running work, pauses a waiting queue, shows
  `Going back…` until the agent answers, holds new sends and refuses a second
  rewind; `session_rewound` (or an agent answer without it) removes the prompt
  and everything after it, including tools, terminals, settled cards, image
  budget and affected cursors. The removed prompt returns to the composer above
  any typed text; attachments are not carried over, files are not restored,
  and queued prompts stay paused. An agent-initiated `session_rewound` is
  applied once too. A failed rewind keeps the chat and the offer; a cursor
  rejected with `-32602` loses only its rewind offer (it may still offer fork).
  Subagents first announced after the position go too, with their own subagents.
  A position this chat does not hold makes it load the transcript again.
  Every tab viewing the chat sees the same result.
- **Background tasks (ACP v2).** The agent's `state_update.background` list is
  joined with live facts and shown as a `N background tasks` indicator in the
  chat header and status bar. The indicator opens a list of the reported tool
  calls, terminals, subagents and unknown items in the agent's order, with
  kind, name and status. Selecting a row unfolds and scrolls to its timeline
  row or terminal, or opens its subagent view; **Stop** appears where the item
  advertises cancellation (a subagent is stopped from its own view, not from
  this list). Changes update the open list live, and it closes with the last
  item. Chats cards show the count. Closing a chat with background
  work asks first, names how many tasks are still running, and asks again only
  for work that is new; a listed tool call stays live and stoppable when a
  turn is stopped or the session is reopened.
- **Model favorites.** Starring a model emits one intent; the star changes only
  after the host confirms the durable write, and a favorite never selects the
  model or closes the list. Favorites are per saved project and per agent:
  every tab of that project sees the same set, another project never does, and
  a server restart preserves them. A stored favorite the agent no longer
  advertises renders no row and reappears when it is advertised again. A failed
  write shows a local `Favorite not saved` state and is never reported as
  saved.
- **Display-mode visibility.** The last Reasoning / Tool calls toggle cycle is
  the starting mode of every new scope, chat, mount, tab and reload: the browser
  shell stores it per browser (`localStorage`, `schaltpult.displayModes`), and
  another tab follows a change without a reload. A scope the user cycled keeps
  that mode while it is mounted and differs from the starting mode; a chat
  switch, a reload or a new tab starts from the stored cycle. The choice never
  changes host facts. An
  explicitly disclosed row wins over the mode, and hiding tool calls still
  surfaces a failed hidden call as `Tool call failed: <title>`.

## Sign-in

The web app does not advertise terminal authentication on v1 or v2: it has no
terminal, and adding one would need `node-pty` (D-49). If an agent lists a
terminal-type method anyway, it is manual guidance only — never
executed by the browser — and only agent-type methods can run. A supported
agent method authenticates on the owning connection, and every tab viewing that
chat sees the same flow: one tab answers, all tabs follow. A single agent
method may start automatically; with several methods the card waits for an
explicit pick.

- **Account.** For an agent that reports its status or accepts sign-out, the View
  menu shows the account with `Sign in to the agent…` or `Sign out of the agent…`; sign-out asks first. An
  agent that reports that the user is signed out gets the sign-in card at once,
  but no method starts until one is picked, and `Cancel sign-in` closes the card.
  A failed method keeps the card and the chat. Account names, emails and
  organizations stay out of logs and captured traffic.
- **No method listed.** An agent whose only login needs a terminal may list no
  method here. The card then says to sign in with the agent's own command-line
  tool; `Reconnect` starts a new connection, which picks the sign-in up or asks
  again.
- **Reconnect refused until sign-in.** When the agent refuses to start during a
  reconnect until the user signs in, the chat keeps its transcript, draft and
  queue and shows the same manual card, also for an agent with agent-type
  methods: they need a running connection. After signing in outside the app,
  `Reconnect` restores the same session.
- **Explicit retry.** `Retry sign-in` re-runs a method; `Retry establishment`
  re-runs only an establishment the host retained (a gated historical open or
  reconnect restore). An explicit retry never replays a failed prompt, and a
  prompt-gated error that retained nothing offers no establishment retry.
- **Cancel and dismiss.** `Cancel sign-in` keeps the chat, transcript and
  draft; the card returns to a retryable state. `Dismiss sign-in` leaves a
  chat-local `Sign-in required.` row whose `Sign in` action reopens the same
  flow.
- **Manual sign-in for terminal methods.** Terminal-type methods are never
  executed by the browser; they render manual guidance. The card names the
  configured executable, the appended method arguments, the chat's absolute
  working directory and the agent-definition-plus-method environment overlays (method
  values win). Values sit behind an explicit disclosure, and only those
  overlays are shown — never the shell environment. The browser cannot run or
  observe the external process, so acknowledgement is never exit success; the
  next establishment attempt is the only confirmation. The copy block uses
  POSIX single-quote syntax, so Windows users must adapt it.
- **Copy and link outcomes.** `Copy instructions` reports `Instructions
  copied.` only after the clipboard write resolves, otherwise `Copy failed —
  select the instructions and copy them manually.` URL opening keeps the
  gesture-bound opener and reports blocked openings as failures; neither
  action claims success without the browser API confirming it. The clipboard
  requires a secure context: loopback is trustworthy, a plain-HTTP
  network-exposed bind is not, and copying reports failure there.

## Optional interactions (forms and URLs)

The standalone browser advertises `clientCapabilities.elicitation` as
`{ form: {}, url: {} }` — both delivered modes together, never one alone. The
`--elicit form,url` launch flag is an evidence seam that can advertise a
subset for a single run; the shipped default stays both. The native VSIX
profile is unchanged.

- **Form mode.** Supported primitive fields map to checkbox, number (with
  min/max), single select and multi-select controls; declared defaults
  pre-populate them. The host validates every answer before settlement and
  rebuilds it from primitives. A form with four or more mixed fields shows a
  two-step **You are sending:** review (the same threshold as the native
  surface); **Back** preserves the entered values. Each field shows its title and
  its description, because agents put the question into one or the other; what an
  option means stands below it. Every form offers explicit
  **Send**, **Decline** and **Cancel**.
- **Several questions.** When every question is a choice, optionally followed by a
  text field for an answer of one's own, each gets a tab, marked as required
  (`*`), answered (`✓`) or to correct (`!`). The arrow keys change the tab. The
  buttons count for the whole form, and a refused **Send** goes to the first tab
  with an error. Any other form stays on one page. VS Code does the same, and
  the terminal client shows one question at a time.
- **Unsupported forms.** A required property with no renderable control keeps
  the supported fields visible but inert, names the gap in a notice, and
  disables **Send**; **Decline** and **Cancel** stay available. A schema with
  no renderable field at all renders Decline/Cancel only and is never
  auto-cancelled. Invalid or forged accepted content settles the request
  cancelled exactly once with a visible audit.
- **URL mode.** The full URL is rendered as inert text with the host
  emphasized and the URL in the title; nothing is prefetched. Only `http` and
  `https` targets can be opened; non-https, Punycode, userinfo and IP-literal
  hosts show an advisory warning that does not by itself disable **Open**.
- **Gesture-bound opening.** **Open in browser** calls `window.open` inside the
  click gesture and severs the opener with `handle.opener = null` in the same
  task. A blocked or failed open shows an inline failure, keeps the card
  pending, re-enables **Open** for a retry without a reload, and sends **no
  acceptance**. Acceptance is only sent after a real handle is returned.
- **Acceptance is not completion.** A settled URL accept reads **Opened** and
  **Waiting for the website to finish**; the agent's `elicitation/complete`
  flips it to **Interaction finished**. Completion is matched by the opaque
  `elicitationId` on the original owning connection; unknown or repeated ids
  are ignored.
- **Tab-local form values.** In-progress values are retained per connection
  across host pushes, cleared when the card settles, and reset to declared
  defaults by a page refresh. A pending request itself remains reachable and
  answerable after a refresh. Values are never shared between tabs; the
  exactly-once tracker settles the first valid answer and every tab then sees
  the frozen audit.
- **Child and unknown interactions.** Child-owned forms and URLs are explicit
  cards in the displayed child's transcript and never auto-answer. Unsupported
  child elicitations and unknown modes remain explicit cancellations: one
  frozen cancelled audit, never a hang and never a second response.
- **No auto-approval.** The permission auto-approve toggle never answers an
  elicitation. Forms settle only through an explicit Send/Confirm and URLs only
  through an explicit open.

## Live health and recovery

- **A stalled card is attention, not a verdict.** While a turn is running, the
  host publishes a possibly stalled fact after the configured inactivity
  threshold (`300 s` by default; `0` disables) when no accepted agent progress
  arrives. The browser renders the shared card sentence verbatim —
  `No agent activity for <N>s (inactivity warning after <M>s). The agent may
  still be working — this is not proof of a problem.` — and the Chats
  card carries the same fact as one line. Time spent waiting for your input or
  sign-in is not counted, and an auth or setup state is never a running turn, so
  neither publishes the fact; a live chat with accepted progress shows nothing.
- **Observe-only.** Health never cancels the turn, stops the chat, spawns a
  process or replays a prompt. It never becomes an attention rank, a badge, a
  `needs input` count or part of Next input; a healthy, stale-generation or
  foreign frame removes the card and the line with no notice and no reserved
  space.
- **Restart and reconnect are explicit.** The stalled card's `Restart the agent…` and the
  Chats menu's `Restart the agent…` open the shared confirmation
  (`Restart <agent> in <cwd>? The running turn stops immediately.`); only
  `Restart now` retires the captured generation. A crash keeps the
  `⚠ Agent process exited unexpectedly` row with its `Reconnect` button; no
  crash ever respawns on its own and no prompt is replayed. A reconnect that
  cannot start the agent returns to that crashed state with the transcript,
  draft and queue kept, and `Reconnect` can be tried again.
- **Dismiss.** The warning card's × hides it for the current stalled turn and
  emits no command; a later stall shows it again.
- **Same-chat restore keeps your work.** A restart or crash-row reconnect starts
  a replacement process under the current effective agent definition and existing
  consent, then restores the prior session through that connection's advertised
  `session/resume` (or `session/load`). The transcript, this tab's draft, the
  queue and failed work are retained. While the binding is
  `restoration-required`, the retained transcript stays mounted and the host
  suppresses the retiring generation's operations — no empty flash and no
  replayed op. On the terminal binding one fresh snapshot is installed in
  place: resume yields the same rows, load replaces the retained rows once, and
  a rollback yields the pre-restore rows once. No row is duplicated, including
  the crash row, and no prompt is replayed.
- **Outcomes are explicit.** A failed restore keeps the transcript and shows the
  shared `restore-failed` card (`Could not restore this session with <agent> in
  <cwd>. Your displayed chat has been kept, but the agent context is not
  restored.`) with `Reconnect and restore` or `Retry opening this session`. A
  session the agent no longer has shows the `gone` card (`This session is no
  longer available. Start a new session to continue.`); an agent without
  load/resume shows the `unsupported` card (`This agent cannot restore the
  previous session. Start a new session to continue with new agent context.`).
  Neither offers a retry. A sign-in requirement is the shipped auth card, never
  a recovery card.
- **A fresh context is explicit.** `Start a new session` first opens the in-chat
  confirmation (`Start a new session with <agent> in <cwd>? The previous agent
  context will not carry over. Your unsent message will be kept.`) with
  `Keep this chat`. Only the confirmed `Start a new session` creates a new chat
  with the same agent and directory; the old chat and transcript remain,
  nothing is auto-sent, and this tab's unsent draft moves only after the host
  reports the new chat started. A refusal posts one notice (`Could not start a
  new session: <reason>. Your unsent message is still in this chat.`) and
  leaves the draft in the old chat.
- **The per-tab confirmation rule.** A restart lease belongs to the connection
  that opened it: another tab sees no confirmation, cannot confirm or cancel
  it, and may arm its own for the same chat. The first confirm wins; the other
  card withdraws silently, and a later confirm yields one `That restart
  confirmation is no longer valid. Nothing was restarted.` notice. A new-session
  confirmation is likewise owned per connection: a stale choice yields `That
  new-session confirmation is no longer valid. Nothing was created.` and
  creates nothing.
- **`chat/reconnect` restores the same chat in both hosts.** The shared
  renderer emits the same command in both hosts, and both map it to the
  same-chat restore above — the chat, transcript, session, cwd and
  queue stay put. A consent-required refusal shows the consent card for the
  current definition; once granted the same chat reconnects.

## Stop and recovery

- Stopped work is retained **outside** the live chat membership. Recovery is
  explicit: the retained text is copied into your composer and the private
  record released; discard is also explicit.
- Recovered text is unsent text, not restored agent context. It never auto-sends
  and never continues the agent.
- Retained text survives a page reload and a reconnect as the server-owned
  record in the tab context; it does **not** survive a full server restart.
  Durable storage covers configuration, consent and behavioral settings, not
  stopped work.

## Diagnostics

- The shell-owned **Diagnostics** drawer works from the welcome screen, a failed
  launch and a live chat. It shows the authorized project's launch, handshake,
  stderr and crash events. An open drawer reads its entries and the traffic
  state again after a reconnect.
- Entries are sanitized: argv/env values, credentials and raw settings never
  appear; hostile output is rendered as inert text under the served CSP.
- Opening the drawer and pressing `Escape` closes it and restores focus to the
  toggle.

## Notifications

**Notifications** in the Settings drawer is off by default and applies to one
browser. When it is on, the browser shows a desktop notification with the chat's
title when an agent finishes, fails or needs an answer while
the page is not in front. A click opens the chat. Browsers offer notifications
only on localhost or over HTTPS.

**Play a sound for the same news** is a switch of its own. It needs no
permission and works on a plain-HTTP address, where browsers offer no
notifications. A browser plays it only after a click or key in the page.

The title of the page begins with the number of waiting questions, as in
`(2) Schaltpult`, so a tab in the background shows them.

The notifications cover the chats of all projects. With more than one project
the text names the project, and a click switches to it if needed. Several tabs
show one notification for the same event. A project that appears for the first
time reports nothing old. An event during a switch of project can be missed; the
bell and the pane are right afterwards.

## Appearance

- **Theme.** **Catppuccin Mocha** (dark) is the default. **Settings →
  Appearance** offers six built-in palettes — Catppuccin Mocha, Catppuccin
  Macchiato, Catppuccin Frappé and Catppuccin Latte, plus Tokyo Night and
  Tokyo Night Day — and **System**,
  which follows `prefers-color-scheme` live. System maps a dark OS scheme to
  the chosen dark theme (default Catppuccin Mocha) and a light one to the
  chosen light theme (default Catppuccin Latte); the two selects appear when
  System is chosen. The
  choice is stored per browser in `localStorage["schaltpult.theme"]`
  (`schaltpult.theme.dark` / `schaltpult.theme.light` hold the System mapping) and applied by
  the document's inlined, nonce-carrying bootstrap, so a reload paints the
  chosen palette before the stylesheet. Choosing Catppuccin Mocha removes the
  key.
  Published palettes are shipped unmodified; only blend roles no palette
  publishes (`*-soft`, diff beds, shadows, scrim) are derived from their
  swatches.
- **Density.** One switch for the whole page, drawers and dialogs included.
  **Compact** is the default. **Dense** has less space, smaller secondary text
  and lower bars and controls, and drops decoration: rounded corners, shadows,
  hover and entrance motion, and separators inside a surface. Selection and
  warnings get a thin outline there. **Extra dense** goes on from Dense: one flat
  surface without boxes, fills or meters, no gap between the rows of a turn,
  buttons as words in brackets and `>` before a prompt. Icons stay. Above 600px
  with a mouse, every line there is as high as its text: 12px body text, rows
  and controls from 18px, a chat in the list on two lines, an empty message box
  of one line, and no key hint below it. Touch screens keep larger controls.
  **Comfortable** adds space in the same
  places. No density hides a fact or a state. Dense makes no control lower than
  24px, keeps the header icon buttons at 32px, and changes no control height at
  600px and below. The choice is stored per browser in
  `localStorage["schaltpult.density"]`; it is not a server-backed setting. All
  values are tokens in `src/webview/standalone/density.css`; the rules of Extra
  dense are in `extraDense.css`.
- **Command palette.** `Ctrl+K` / `⌘K`, or the header's search icon, opens it.
  Sources: saved projects (opens the project), open chats (activates the
  chat), "New chat with <agent>" (launcher preselected), the Files,
  Projects, Settings, Agent definitions and Diagnostics panels, Keyboard
  shortcuts, every theme and
  Theme: System. Typing filters by subsequence match with the matched characters
  marked; `↑`/`↓`
  move, `Enter` runs the active entry, `Escape` closes and restores focus.
- **Fonts.** Two Latin variable faces ship as static assets: **Inter var**
  (`/fonts/inter.woff2`) and **JetBrains Mono** (`/fonts/mono.woff2`). Both are
  served publicly and immutably — they load before the session exchange — and
  the document CSP carries `font-src 'self'`. Without either, the page falls
  back to the system UI and mono faces.

## Visual regression

- `test/browser/webapp/visual.spec.ts` captures six states — first load, the
  Projects drawer, the launcher, a completed chat turn, the expanded edit diff
  and the Files panel — in four parameterisations: Mocha/Latte × 1440×900 /
  390×844. It runs in the normal webapp suite and uses the deterministic
  `test/browser/webapp/support/visualAgent.ts`, a frozen Playwright clock, a
  seeded project id and a fixed project basename.
- Baselines are **kept local and uncommitted**. The spec skips cleanly when a
  baseline file is absent, so a checkout without them stays green; a normal run
  never writes one. The comparison allows `maxDiffPixelRatio: 0.01`, disables
  animations and hides the caret. Absolute temp paths, the agent's executable,
  relative "last opened" labels and the elapsed clock are masked.
- To regenerate them, run:

  ```sh
  npx playwright test -c config/playwright.webapp.config.ts test/browser/webapp/visual.spec.ts --update-snapshots
  ```

  Then run the spec three times without `--update-snapshots`; all three must
  pass. Baselines live in
  `test/browser/webapp/visual.spec.ts-snapshots/` (untracked). They are Linux
  Chromium captures with the bundled Inter/JetBrains Mono faces; copy the
  directory when moving to another checkout.

## Limitations and non-claims

- Several projects can run concurrently in separate tabs; a handed-over tab
  context is fenced read-only by the newer connection. One tab still hosts
  exactly one project.
- Elicitation cards are chat-owned facts shared by every tab that views the
  chat: the pending request stays answerable from any of them, and a
  duplicated tab carries the same pending request with its own partial values.
  Partial values, drafts and scroll position survive a refresh and a reconnect,
  and tab handover fences the older connection read-only (see **Reconnect,
  resume and receipts**).
- Two server processes sharing one state root are **unsupported**: the catalog
  and the `configuration.json` / `consent.json` documents have no cross-process
  file lock. Run one server per application state root.
- No remote/multi-user access or per-user accounts (the optional password gate
  is one shared operator credential), no standalone telemetry, no child-owned uploads
  (a child byte intent is refused; child transcripts, requests, cancel and
  navigation are supported) and no project-tree uploads, no editor actions.
- A page close is **not** a clean shutdown signal. Use `Ctrl+C`/SIGTERM on the
  server to retire owners; the server logs a truthful confirmed/unconfirmed
  result.
- Linux Chromium conformance does not establish Windows, native-editor or
  assistive-technology behavior. The catalog write makes no Windows/macOS
  atomicity or power-loss durability claim. Windows and assistive-technology
  behavior are not claimed.
- Sign-in copy text and manual instructions use POSIX single-quote syntax; they
  are not shell-agnostic and Windows users must adapt them.
- The clipboard is available only in a secure context. Loopback counts;
  a plain-HTTP bind to a network address does not, and copying reports
  `Copy failed` there rather than a false success.
- The history filter covers listed sessions only; there is
  no cross-host sharing and no folder picker in the browser. A restart restores
  metadata only and never reopens, replays or restarts anything (see **History**).
- Several live roots now share one project runtime; unrelated roots keep
  streaming while one is selected, renamed, searched or stopped. Only the
  selected root's transcript reaches the Chat mount.
