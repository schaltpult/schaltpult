# Wire protocol — standalone server ↔ web app and terminal client

The standalone server (`src/server/`) speaks one wire protocol to both the
browser app (`src/webapp/`) and the terminal client (`src/tui/`). Both are
clients of the same shared client core in `src/client/`; they differ only in
their platform ports (`src/client/ports.ts`) and their rendered surfaces.
There is no separate TUI dialect: every frame and command below crosses the
same socket for both clients.

The VS Code extension is **not** a client of this protocol. It uses the
in-process panel/webview message channel. `src/wire/protocol.ts` holds the
shared host→view DTO union for both; variants marked *native-only* below are
never emitted by the standalone server.

**Source of truth.** This document describes the contract implemented by:

| Area | Module |
| --- | --- |
| Host→client frame DTOs | `src/wire/protocol.ts`, `src/agentOverview/contract.ts`, `src/agentsView/contract.ts`, `src/files/contract.ts`, `src/agentOverview/projectFeed.ts` |
| Command names and facts | `src/protocol/commandTable.ts`, `src/protocol/intentSurface.ts` |
| Shared intent validation | `src/wire/intentValidator.ts`, `src/agentsView/intentValidator.ts`, `src/agentOverview/overviewIntentValidator.ts` |
| Server authority and dispatch | `src/server/commandAuthority.ts`, `src/server/authority/*`, `src/server/handlers/*` |
| Transport and HTTP routes | `src/server/server.ts`, `src/server/channel.ts`, `src/server/projectRoutes.ts`, `src/server/authorize.ts`, `src/server/auth.ts`, `src/server/sessionCookie.ts` |
| Session bootstrap and local join | `src/util/localServer.ts`, `src/server/localServerRecord.ts`, `src/tui/api.ts`, `src/tui/nodePorts.ts` |
| Client pipeline | `src/client/connection.ts`, `src/client/frameRouter.ts`, `src/client/tabLifecycle.ts`, `src/client/commandBridge.ts`, `src/client/receipts.ts`, `src/client/revisionHandoff.ts` |

Behavioural and product rules (what the user sees) are in `docs/WEBAPP.md` and
`docs/TUI.md`; this document specifies the bytes and state transitions.

---

## 1. Transport

### 1.1 Surfaces

- **HTTP** on the server origin (`http://<host>:<port>`): static app assets,
  session/login routes, project routes, and the pagehide beacon.
- **One WebSocket per client connection** at `ws://<origin>/api/stream`. The
  upgrade is authorized by the same session cookie and origin checks as HTTP
  routes. A browser tab and each TUI client connection open their own socket.
- Plain HTTP only. There is no TLS termination, no `X-Forwarded-*` support and
  no CORS/preflight surface. The server speaks HTTP/1.1.

### 1.2 Request authorization

Every HTTP request and WebSocket upgrade runs `authorize()` before routing.

1. Duplicate `Host`, `Origin`, `Sec-Fetch-Site` or `Cookie` headers → `403`.
2. `Host` must be a parseable `host[:port]` (port 80 when absent). With the
   default loopback bind, the host must be a loopback name and the port must
   match the listening port. A non-loopback bind matches the port (or the
   explicit `allowedHosts` entries plus loopback). Otherwise → `403`.
3. `Origin`, when present, must equal `http://<canonical host:port>` (port 80
   may be omitted). A non-GET request without `Origin` → `403`. A WebSocket
   upgrade without `Origin` → `403`.
4. `Sec-Fetch-Site`, when present, must be `same-origin`, except an
   address-bar navigation (`GET /`, `Sec-Fetch-Site: none`,
   `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document`).
5. A duplicate session cookie of this server → `403`. Cookies of other servers are ignored.

Route access levels:

| Access | Requirement |
| --- | --- |
| `public` | No cookie. Static app assets and fonts only. |
| `bootstrap` | Steps 1–5 above, no session required. Login routes and the local-key join. |
| `session` | Steps 1–5 plus exactly one valid session cookie; otherwise `401`. |

Routing matches the exact `METHOD` and pathname; query strings are ignored.
Unknown routes answer `404 {"error":"not found"}`. Every HTTP response (not the
WebSocket upgrade rejection lines) carries `x-schaltpult-runtime: <tag>`, a
one-way tag of the server start's `runtimeId`, so a client can tell a
restarted server process from the dying one (reset-all uses it).

### 1.3 Session cookie

- Name: `schaltpult_session_<12 hex digits>`, different for each computer and state
  directory and the same after a restart. A client keeps the cookie that the
  server set.
- `Set-Cookie: schaltpult_session_<…>=<secret>; HttpOnly; SameSite=Strict; Path=/`.
- Cleared with `Max-Age=0`.
- Secret values are 32 random bytes, base64url (43 characters). Up to 16
  in-memory sessions exist; the oldest is evicted beyond that and its
  sockets are closed with `1008`. There is no
  time-based expiry.
- A logout revokes every session and the bootstrap token and closes every
  socket with code `1008`. A full server stop/start loses the in-memory set.

### 1.4 HTTP routes

| Route | Access | Request body | Response |
| --- | --- | --- | --- |
| `GET /` | public | — | HTML shell (CSP with per-request nonce, inline theme bootstrap). |
| `GET /main.js`, `/styles.css`, `/favicon.svg`, `/fonts/inter.woff2`, `/fonts/mono.woff2` | public | — | Static assets. |
| `GET /api/session` | bootstrap | — | Checks the cookie only: `200 {"ok":true,"loginMethods":[...]}` or `401 {"error":"unauthorized","loginMethods":[...]}`. `loginMethods` is always present (`["password"]` when password sign-in is configured, `[]` otherwise). |
| `POST /api/session` | bootstrap | Strict JSON `{"token":"<bootstrap token>"}`, body ≤ 4096 bytes. | Exchanges the one-time bootstrap token (printed in the startup URL fragment) for a session cookie: `200 {"ok":true}` + `Set-Cookie`. Invalid/used/revoked token → `401`. |
| `POST /api/session/password` | bootstrap | Strict JSON `{"username","password"}` (content type validated), body ≤ 4096 bytes. Registered only when a credential is configured. | `200 {"ok":true}` + `Set-Cookie`; wrong credentials `401`; bad request `400`; throttled `429 {"error":"rate-limited","retryAfterMs":<n>}`. The throttle is keyed by the TCP peer address (IPv6: its /64 network), never `X-Forwarded-For`; more than two password checks at the same time answer `429` too. |
| `POST /api/session/local` | bootstrap | Strict JSON `{"nonce":"<43 b64url>","proof":"<base64url>"}`, body ≤ 1024 bytes. | Same-user join through `server.json`: verifies the HMAC proof described in §1.5, sets a shared local session cookie, answers `200 {"ok":true,"proof":"<server proof>"}`; otherwise `401`. |
| `POST /api/session/link` | session | — | A one-time token for another browser: `200 {"token":"<43 b64url>","expiresInMs":300000,"origins":[...]}`. `origins` are the addresses where other computers reach the server, empty on loopback. `POST /api/session` accepts it once until it expires, a logout or a restart. At most 8 are open; a new one replaces the oldest. |
| `GET /api/devices` | session | — | `{"devices":[{"id","userAgent","local","current","connected","signedInAt","lastActiveAt"}]}`; times in ms since 1970. `id` names the sign-in and is no secret. `local` is the sign-in that all clients of `POST /api/session/local` share. |
| `POST /api/devices/sign-out` | session | JSON `{"id":"<id>"}`, body ≤ 256 bytes. | Ends one sign-in, its sockets (`1008`) and the unused links it made: the remaining `{"devices":[...]}`, also when it was gone already. For the asking device: clears the cookie, `{"devices":[]}`. The local sign-in → `409 {"error":"local-device"}`. |
| `POST /api/logout` | session | — | Revokes every session and the bootstrap token, closes all sockets (`1008`), clears the cookie, `200 {"ok":true}`. |
| `GET /api/projects` | session | — | `{"catalog": <catalog state>, "projects": [...]}`; each saved project carries `directory` state, `selected`, `active`, `liveChats`. |
| `POST /api/projects/select` | session | Strict JSON `{"directory":"<absolute path>"}`, body ≤ 4096 bytes. | Adds or reopens a saved project: `{"projectId","canonicalDir","existed"}`. Invalid path/dir → `400 {"error":"<reason>"}`; catalog failure → `500`. |
| `POST /api/projects/open` | session | Strict JSON `{"projectId":"<id>"}`, body ≤ 4096 bytes. | Reopens a saved project by id: project record (`projectId`, `displayName`, `chosenPath`, `canonicalDir`, `createdAt`, `lastOpenedAt`, `persisted`, optional `diagnostic`). `404 unknown-project`, `409 project-missing`, `500` otherwise. |
| `POST /api/projects/forget` | session | Strict JSON `{"projectId":"<id>"}`, body ≤ 4096 bytes. | Forgets a saved project whether or not its directory exists: `{"ok":true}` (optionally `"historyDropped":false`). `404 unknown-project`, `409 project-in-use` while a live runtime, tab, chat or agent listing uses it, `500`. |
| `GET /api/projects/<id>/catalog` | session | — | Read-only agent catalog projection for a saved project: `{"projectId","canonicalDir","entries","source","store","diagnostics"}`. No runtime is created. |
| `GET /api/projects/<id>/configuration` | session | — | Authorized management projection: same shape plus `env` values and `advertisedOptions`. Read-only. |
| `GET /api/projects/<id>/branch` | session | — | `{"branch":"<name>","detached":<bool>}` or `{"branch":null}` outside a git repository. |
| `GET /api/projects/<id>/git` | session | — | `{"state":"ready","changed":<n>,"files":[{"path","kind","oldPath"?}],"ahead"?,"behind"?}` (at most 1,000 files), or `{"state":"unavailable"\|"refused"\|"failed"}`. Can be some seconds old. |
| `GET /api/projects/<id>/changes` | session | — | The same states; `ready` has at most 300 files, each with `hunks` or a `note` that says why there are no lines. Read anew on every request. |
| `POST /api/tab/pagehide` | session | Strict JSON `{"projectId","token","tabId"?}`, body ≤ 256 bytes; `token` matches `^[A-Za-z0-9_-]{22}$`, `tabId` ≤ 64 chars. | Marks the named tab context resumable. Answers `204` for any well-formed body (known and unknown tokens alike — never an existence oracle); malformed → `400`. |

`GET /api/projects/<id>/catalog|configuration|branch` answer `404` for an
unknown or invalid id and `405` for any other method, and never create a
runtime.

### 1.5 Local-key sign-in (`server.json`)

A server started with `--announce-local` writes `server.json` into the state
root (mode `0600`, owned by the user, removed on shutdown):

```json
{ "version": 1, "origin": "http://127.0.0.1:<port>", "key": "<43 b64url>" }
```

The TUI reads the file, generates a fresh 32-byte `nonce`, and POSTs to
`/api/session/local`:

```
proof = HMAC-SHA256(key, "client\n" + origin + "\n" + nonce)   // base64url
```

The server verifies the proof, sets a session cookie and answers with
`proof = HMAC-SHA256(key, "server\n" + origin + "\n" + nonce)`. The client
accepts the session only after checking the server proof. Neither side sends
the key itself, and because `origin` is inside the proof, a proof cannot be
relayed to another server. `origin` is the server's own origin string.

### 1.6 WebSocket upgrade and close codes

- URL must be exactly `/api/stream`.
- `Origin` must be present and pass `authorize(..., "session")`. Rejected
  upgrades end the socket with `HTTP/1.1 401 Unauthorized` or
  `HTTP/1.1 403 Forbidden` (or `404` for another path).
- Text frames are UTF-8 JSON. Binary frames and JSON values that are not plain
  objects close the socket with `1008 "Invalid message"`. Invalid JSON closes
  with `1008 "Invalid message"`.
- `1008` is also the server's authorization revocation close
  (`ws.close(1008, "Unauthorized")`). Clients treat any `1008` close as
  terminal unauthorized, not as a reconnect trigger.
- WebSocket `maxPayload` is 128 MiB (`src/server/channel.ts`).

### 1.7 Size limits

| Limit | Value | Source |
| --- | --- | --- |
| WebSocket frame payload | 128 MiB | `src/server/channel.ts` |
| Prompt frame (text + encoded attachments) | 32 MiB default | `MAX_PROMPT_FRAME_BYTES`, `src/attachments/promptBudget.ts` |
| `chat/send` text | 100 000 characters | `src/wire/intentRules/chat.ts` |
| Attachments per chat / per send intent | 20 / 20 | `src/attachments/attachmentDraft.ts`, `src/wire/intentRules/limits.ts` |
| Pasted-image / client-file base64 | 11 200 000 characters each | `src/wire/intentRules/limits.ts` |
| `files/read` file | 1 MiB, 20 000 lines | `src/files/contract.ts` |
| HTTP login/project bodies | 4096 bytes (pagehide 256, local sign-in 1024) | `src/server/server.ts`, `src/server/projectRoutes.ts` |
| Disconnected tab contexts per project | 32 | `src/server/tabContext.ts` |
| Retained tab-context characters per project | 1 000 000 | `src/server/tabContext.ts` |
| Remembered evicted tokens per project | 256 | `src/server/tabContext.ts` |

---

## 2. Message envelopes

### 2.1 Client → server: command envelopes

Every client message is one JSON object with a string `command`:

```json
{
  "command": "chat/send",
  "projectId": "p_abc123",
  "tabId": "0f3a…",
  "chatId": "chat-…",
  "text": "Hello",
  "actionId": "6a1e…"
}
```

Server-authority fields may ride alongside the command's own intent fields:

| Field | Meaning |
| --- | --- |
| `command` | Command name from the authority command table; the only universally allowed key. |
| `projectId` | Claimed project authority. Required, optional or forbidden depending on the command (§4.2). |
| `tabId` | This connection's tab identity from `session/status`. When present it must equal the connection's own `tabId`; required by `captured/*`. |
| `resumeToken` | Stored tab-context token. Accepted on `webview/ready` only; 22 base64url characters. |
| `mountedChatId` | The chat this page already has mounted (the resumed context installs it in place instead of posting `view show-chat`). Accepted on `webview/ready`. |
| `openChatId`, `openChildId` | Chat/child to show instead of the tab's recorded surface after a project switch. Accepted on `webview/ready`. |
| `restoreChatId`, `reloadRestore` | Refresh restore hints. Accepted on `webview/ready`. |
| `chatId` | Chat target for chat-scoped commands. |
| `requestId` | Typed owner id of a pending permission/elicitation card (`string` or `number`; the type is preserved, never coerced). |
| `generation` | Live chat generation. When present, a stale value refuses the command. |
| `turnToken` | Captured turn identity for cancellation targeting (`chat/cancel-turn`, `chat/stop`, `chat/dismiss-health`). |
| `actionId` | Client-minted submission identity (1–128 chars of `[A-Za-z0-9_-]`) carried by `chat/send`; the key of submission receipts. |
| `recordId`, `recoveryId`, `itemId`, `resolution`, `expectedRevision` | Identity fields for retained-work / failed-work / settings/configuration compare-and-set commands. |
| `childId` | Child target, allowed only for child-permitted operations and authority-owned child claims (§4.2). |

`AUTHORITY_KEYS` in `src/server/authority/payloads.ts` is the exact list
stripped before the shared intent validator. Every command's authorizer then
applies a strict key check (unknown key → refusal). There are no client-side
anonymous extra fields: the UI must send only documented keys.

### 2.2 Server → client: frames

The **first frame** on every accepted `/api/stream` socket is:

```json
{ "type": "session/status", "status": "authorized", "runtimeId": "…", "tabId": "…",
  "features": ["project-feed", "agents-browse"] }
```

- This is the only frame without a `t` field. Clients treat it as the
  authorization fact and send their first command after receiving it.
- `runtimeId` is an opaque per-server-start fact (never persisted client-side
  and never accepted from a client).
- `tabId` is this connection's 16-hex-character identity.
- `features` lists optional server capabilities the client may use:
  `project-feed` and `agents-browse`. A client MUST check the advertised
  feature before subscribing/browsing; an absent feature means an older server.

Every later server frame is a JSON object with a string `t` tag:

```json
{ "t": "view", "view": "show-chat", "chatId": "chat-1", "cwd": "/work/repo" }
```

- The client's frame boundary is shallow (`src/client/frameDecoder.ts`): any
  plain object with a string `t` is a frame; the union's field rules are
  documentation, not a client-side validator. Handlers check the fields they
  read and ignore unknown frames and unknown extra fields.
- A frame handler that throws closes that client's socket (the client logs the
  error and reconnects through the normal machine).
- Ordinary outgoing frames are gated by the connection lease and mode: only an
  `active` connection receives them, and a connection in Agents-browse mode
  (`agents/browse`) receives only `t` frames starting with `agents`. The
  initial `session/status`, the direct `tab/superseded` handover frame and the
  `app/reset-done` broadcast are sent directly.
- **No request/response ids.** Commands are instructions; results arrive as
  typed frames. Connection-scoped answers (marked *connection* below) go only
  to the acting socket; shared facts are re-projected per connection and only
  sent to connections that are presenting or bound to the project.

### 2.3 Ordering and pipeline

Frames on one socket are delivered and processed in arrival order. The shared
client core runs every inbound frame through the ordered stage pipeline in
`src/client/frameRouter.ts`; stage order is behavior:

1. tab-lifecycle frames (`tab/*`, `resync-failed`) — consumed whole
2. `agents` snapshots — feed the Agents listeners, stop
3. `overview` snapshots — feed the rail roots, stop
4. host MessageCenter frames (`message/set`, `message/clear`, `messages`) — stop
5. `interactions` focus noting (continue)
6. early shell frames (`stop/*`, receipt frames, reset frames, …) — stop
7. notice reset/awaiting-input/launcher-starting/no-chat handling
8. view presentation (`view` frames)
9. `unseen` filter
10. revision handoff (`snapshot` / `op` duplicate-drop and gap detection)
11. late shell frames (`files/*`, `chat-prompts`, `settings/*`, failed-work)
12. forward to the chat renderer
13. base-install detection (marks the connection live)
14. read-ack rendered-revision observation
15. `interactions` focus apply
16. strip focus

Unknown `t` values fall through and are ignored. A `view show-chat` and the
`snapshot` that follows it are one installation; the base-install detection
accepts `view show-chat|show-child|welcome|consent`, `stop/stopped`,
`stop/ended`, and a root `snapshot` for the currently displayed chat.

Where the server builds a snapshot while live operations are arriving, it
holds those ops until the snapshot is posted and drops any op whose `rev` is
`<=` the snapshot's base `rev` (`createSnapshotDelivery`). Shared projections
(`overview`, `agents`) and the project feed are coalesced before sending.

---

## 3. Connection lifecycle

### 3.1 Handshake

```
Client                                            Server
  │ GET /api/session / POST /api/session   ───────▶ │ (cookie established)
  │                                                  │
  │ WS upgrade /api/stream (Origin, Cookie) ───────▶ │ authorize
  │ ◀─────────────────────────────────────────────── │ {type:"session/status",
  │                                                  │   status:"authorized",
  │                                                  │   runtimeId, tabId, features}
  │                                                  │
  │ (clone tab) {command:"tab/clone", ticket} ─────▶ │
  │ ◀─────────────────────────────────────────────── │ tab/cloned → bind →
  │                                                  │ tab/resume → view/snapshot…
  │                                                  │
  │ (normal tab, after HTTP /api/projects/open or    │
  │  reconnect) {command:"webview/ready", projectId, │
  │  resumeToken?, mountedChatId?, restoreChatId?,   │
  │  openChatId?, openChildId?, reloadRestore?} ───▶ │ binds project, resolves
  │ ◀─────────────────────────────────────────────── │ tab context:
  │                                                  │ tab/resume (one per bind)
  │ ◀─────────────────────────────────────────────── │ view show-chat|show-child|
  │                                                  │ welcome|consent + snapshot
  │                                                  │ + meta tail / tab/restore
```

A client does not send commands before `session/status`. The browser applies
the boot fragment token once per document, checks `/api/session`, opens the
socket, and sends `webview/ready` after its HTTP project restore. A reconnect
sends `webview/ready` again with the stored `resumeToken` and the mounted chat.

### 3.2 Project binding

- A connection has **one project**. It binds on its first authoritative
  project-scoped command (`webview/ready`, a project-scoped command, or
  `agents/browse`). Binding is permanent for the connection.
- A command for a different known project is refused (`connection bound to
  another project`); it never rebinds. The browser switches projects by
  sending `tab/release`, closing the socket and loading the page with the new
  project.
- `agents/browse` binds the connection in browse mode: it acquires the
  project's runtime, sets `browsing`, posts `agents/browsing`, and from then on
  the connection only receives `agents*` frames and only accepts `agents/*`
  commands (plus `tab/release`).
- `unbindProject` exists only internally when a connection that holds no
  conversation follows a selection to another project during `webview/ready`.
- Connection-level commands (`agents/browse`, `projects/feed-subscribe`,
  `projects/feed-unsubscribe`, `tab/clone`) make no project claim;
  `webview/ready` is connection-targeted with an optional project claim that
  names the project to bind. `tab/duplicate` and `tab/release` are
  project-bound.
- `tab/release` is last on a connection: the server detaches this connection
  from its tab context, frees the lease and closes the socket (`1000
  "Released"`). The tab context itself survives for a later resume.

### 3.3 Connection lease and handover

The server keeps one lease per socket:

| Lease | Meaning |
| --- | --- |
| `active` | Normal; frames and commands flow. |
| `disconnected` | Socket closed or released; the lease is freed only — live chats and processes keep running. |
| `superseded` | A newer connection took over this socket's tab context; terminal fence. |

When a new connection resumes a tab context whose old owner is still attached
(permitted only with a recorded pagehide beacon or a dead owner — see §3.4),
the server calls the old owner's `notifySuperseded()`:

1. It raises the `tab.superseded` message for the old tab.
2. It sends `{ "t": "tab/superseded" }` directly (bypassing the lease gate).
3. It flips the lease to `superseded` in the same synchronous step, cancels
   pending deliveries and tears down every subscription.

The old socket stays open but every later frame and command is fenced. The
client marks the connection terminal (`superseded`), stops reconnecting and
keeps its last facts.

On socket close (`endConnection`) the server frees only the lease, drops
connection-scoped state and detaches the tab context (`detach`); the tab
context's chats, drafts, read state and retained work survive.

### 3.4 Tab context and resume token

Each bound tab context is an opaque server record addressed by a 22-character
base64url token (128 random bits). It stores, per project:

- the `ViewContext`: selection, drafts (with revision), viewport anchors,
  partial form values, display-store facts;
- read state, seen chats, retained stopped-work record ids, and the recorded
  surface (`launcher`, `chat {chatId, title?, childId?}`, `stopped`, `consent`);
- an in-flight launch attempt and its outcome.

It holds no credentials and no chat/agent ownership; chats, turns and
processes belong to the project runtime.

**Resume decision** (`decideResume` in `src/server/tabResume.ts`), evaluated
on the first bind that presents a token in `webview/ready`:

| Inputs | Decision |
| --- | --- |
| token was evicted from the store | `fresh` with reason `evicted` |
| token unknown or claims another project | `fresh` with reason `unknown` (a foreign claim never discloses even eviction) |
| beacon recorded after the last attach, or no live owner | `resume` |
| known, project matches, live owner, no beacon | `fresh` with reason `duplicate` |

The reply is exactly one `tab/resume` frame per bind:

```json
{ "t": "tab/resume", "status": "resumed" | "fresh", "token": "<new or kept token>",
  "reason": "unknown" | "duplicate" | "evicted" }
```

`reason` is present only for `fresh`. The client writes the returned `token`
into its resume storage (replacing the old one). A fresh context sends no
`tab/restore` and never restores the old draft. A `resumed` context restores
the recorded surface and finishes with the in-place install (§3.5).

**Pagehide beacon.** On `pagehide`, the browser sends `tabId` (optional, equal
to `ownTabId()`), `projectId` and the stored token to `POST /api/tab/pagehide`.
The store records the beacon only if the context exists and the beacon's
`tabId` matches a live owner (a late beacon from a replaced page cannot mark a
context a newer owner holds). The next `attach` consumes the beacon. A
beaconless live owner is a native browser duplicate and produces a fresh
context rather than a takeover.

**Eviction.** A detached context is evicted when detached contexts exceed 32
or total retained characters exceed 1,000,000; order is least-recently-
detached, then oldest, then token. Evicted tokens are remembered (up to 256)
so a later resume answers `evicted` once. That fresh bind raises the
`tab.evicted` tab message for the connection.

**Tab ended / resync failure.**

- `tab/ended` `{chatId, title}`: the selected root ended while this tab was
  away; the client shows the ended surface named by `title` and never picks a
  successor.
- `resync-failed` `{chatId}`: a silent resync found no fresh root snapshot
  pair; the connection becomes `stale` (last transcript visible, read-only,
  page reload is the only recovery).

### 3.5 `webview/ready` semantics

`webview/ready` is the only handshake that may present a resume token. Its
result depends on the fields:

1. **Bind project.** If `projectId` names a known project, bind (or, for a
   connection with no held conversation, rebind). A connection that already
   holds another project's conversation is refused and logged.
2. **`openChatId` (with optional `openChildId`).** Present that live chat (and
   child) instead of the recorded surface. If it is gone, fall back to the
   normal bind presentation below and send `restore.origin-gone`. If the
   context resumed, follow with the `receipts` push.
3. **Resumed context (no `openChatId`).** Rehydrate the recorded surface:
   - recorded `chat`: if `mountedChatId` equals it, install in place
     (`presentResumedChat`): no new `view show-chat`; the snapshot (with saved
     viewport) plus the meta tail plus a final `tab/restore {chatId, draft?,
     draftRevision, anchorItemId?, pinned?}`. Otherwise present it with a full
     `view show-chat`.
   - recorded `childId`: revalidate against the live/retained tree and
     re-present the child, or send the child recovery notice.
   - recorded `consent`: re-post the consent view if the pending identity still
     matches the live catalog and is unconsented; otherwise launcher.
   - recorded `stopped` + `seen`: re-post `stop/stopped` (and failed work) on
     the stopped surface.
   - recorded `chat`/`stopped` no longer live: `tab/ended` plus the ended
     surface and `stop/stopped`.
   - launcher: `view welcome`.
   Then send one `receipts` push for the context.
4. **`restoreChatId` (no resumed context).** If live, present it; if unknown,
   send the `chat.previous-not-live` notice (a refused restore never rebinds).
5. **`reloadRestore` with no restore and no resume.** Present the launcher
   (a token-only reload that resolved fresh must not auto-present the project's
   latest chat).
6. **Otherwise.** Present the runtime's focused chat when this connection
   already has one, or the latest live chat of the project; if the tab was on
   the launcher/consent surface, re-present that; otherwise post `view welcome`.

A `webview/ready` for a connection that already displays a child keeps that
child (`restored: true` on the re-presented child). A connection bound to
another project can never restore or present into the new one.

### 3.6 Tab duplication / clone ticket

1. Source tab sends `tab/duplicate` (project-bound). The server captures the
   selected chat's selection, viewport, draft, pending root partial forms and
   attachment display facts; it does **not** copy retained work, unread state,
   credentials, receipts or leases.
2. Source receives one of:
   - `tab/clone-ticket {ticket, expiresAt}` — a one-use ticket, default
     60-second lifetime;
   - `tab/clone-result {outcome:"failed", reason?}` on mint failure.
3. The duplicate opens a new tab with the ticket in its fragment and sends
   `tab/clone {ticket}` as its first authoritative command. The server
   consumes the ticket synchronously before applying state:
   - `tab/clone-refused {reason: "used"|"expired"|"foreign"}` to the consumer;
   - on success: `tab/cloned {projectId, canonicalDir}` (the client adopts the
     project and writes the token only afterwards), then the connection binds
     the project (producing `tab/resume` and the presentation) and copies the
     payload facts.
   - the source receives `tab/clone-result {outcome:"cloned"}` once the clone
     is applied; a consumed ticket whose project runtime no longer exists
     answers the source `tab/clone-result {outcome:"failed"}`; an unconsumed
     ticket expiry sends `tab/clone-expired` to the source. A used/expired/
     foreign ticket answers only the consumer with `tab/clone-refused`.
4. A clone never carries a project claim; the ticket is its only authority.
   A replayed ticket is `used`, not a second clone.

### 3.7 Reset-all

`app/reset-all` is outside the authority command table and is handled before
dispatch:

```json
{ "command": "app/reset-all", "phrase": "Yes, I want  to reset" }
```

- Validation is shape-only (`phrase` is the only allowed key) in
  `validateAppResetIntent`; the server then re-checks the phrase with exact
  character equality (`RESET_PHRASE` in `src/wire/resetPhrase.ts`, two spaces
  between `want` and `to`).
- Refusals answer `{ "t": "app/reset-refused", "reason": "phrase mismatch" |
  "reset in progress" | "reset unavailable" }` on the acting connection.
- Once accepted, the server enters a single-flight reset: persistence latch →
  drain writes → quiesce chats/discovery → delete named files → broadcast →
  restart/stop. While active, every other incoming command/frame is dropped
  (the quiesce gate), except reset requests.
- The outcome broadcast is sent to every open socket:

```json
{ "t": "app/reset-done", "ok": true, "failures": [{"path","reason"}],
  "initiator": true, "runtime": "<old process runtime tag>" }
```

`initiator` is true only for the socket that sent the command (it shows the
failure dialog). `runtime` is the old process's tag; the restarted server's
`x-schaltpult-runtime` header differs. Clients clear browser keys/local state
and probe until a server with a different runtime tag answers (browser probes
`GET /api/session` every 500 ms for 15 s, TUI polls the same header through
`waitForRestart`). The token, sessions and credential are handed over to the
restarted process in memory, so open tabs reconnect without re-login. If the
restart fails, the wrapper logs the reason and exits with
`RESET_STOPPED_EXIT_CODE` (76); a client whose probe deadline expires shows
that the server has stopped.

---

## 4. Command authority

### 4.1 Validation chain

`validateCommandAuthority` (`src/server/commandAuthority.ts`) runs before any
handler:

1. Envelope is a plain object with string `command`; it must be in
   `AUTHORITY_COMMANDS` (`src/protocol/commandTable.ts`) — unknown commands are
   refused.
2. If the envelope names a child target, the command must be a child-permitted
   operation (see §4.2); otherwise refused before any lease/project check.
3. Connection lease must be `active`.
4. A present `tabId` must equal this connection's `tabId`.
5. A browse-mode connection accepts only `agents/*` (plus `tab/release`) and
   nothing until its project is bound.
6. Project claim checks (§4.2) and the one-project binding rule.
7. The command's own authorizer (`src/server/authority/registry.ts`) checks its
   live membership/generation/token/request-owner facts, parses and validates
   its strict payload, and runs the shared intent validator where applicable
   (panel intents: `validatePanelIntent`; overview: `validateOverviewIntent`;
   agents: `validateAgentsIntent`).
8. Only an accepted verdict reaches dispatch (`src/server/handlers/index.ts`).

All checks are fail-closed. A refusal has no effect and is logged with a
structured reason; refusal reasons and logs carry the command and bounded
identity fields only (`describeUiCommand` in `src/wire/intentTrace.ts`), never
prompt text, file paths or tokens.

### 4.2 Project claims and child targeting

Each command table entry declares:

- **target**: `project`, `connection`, `consent`, `chat`, `turn`, `answer`,
  `elicitation`, `stopped-work`, `configuration`, `settings`, `traffic`,
  `report`, `diagnostics`, `auth`, `read`, `duplicate`, `clone`, `release`,
  `resync`, `receipt`, `failed-work`, `files`;
- **project rule**: `required` (missing claim refuses), `optional` (may run
  without a project), `connection-level` (no project claim), or
  `optional-when-scope` (`scope === "global"` only);
- **claimVsBound** carve-out: read-only commands (`webview/ready`,
  `diagnostics/read`, `traffic/read`, `report/read`) that answer their own
  refusal for a forged/foreign claim instead of the generic refusal;
- **child rule**: `permitted`, `authority-owned`, `overview` (§ below).

**Child targets.** A `childId` is admissible only for:

- child-permitted operations: `child/select`, `child/cancel-work`,
  `chat/permission-answer`, `chat/elicitation-answer`;
- authority-owned child claims whose `childId` must equal the host's own
  displayed-child fact: `captured/*`, `chat/partial-form`, `child/viewport`,
  `chat/url-open-result`, `roots/ack`;
- the overview family (`overview/select-child`, `overview/toggle-expand`,
  `overview/toggle-idle-group`, `overview/*`), whose membership is validated by
  `validateOverviewIntent`.

`chat/send` is not a child-permitted operation. A child-targeted `chat/send`
carrying attachment ids is refused before the shared validator with the
attachment refusal; a child-targeted send without attachments is refused by
the shared child-target gate. A child-owned answer must carry the exact child
owner of the pending card; a root-shaped answer for a child card is refused.

### 4.3 Strict keys

Every validator rejects the first key it does not know:

- panel intents: `PANEL_ALLOWED_KEYS` in `src/wire/intentValidator.ts`;
- overview intents: `src/agentOverview/overviewKeys.ts` and the overview
  validator;
- agents intents: `src/agentsView/intentValidator.ts`;
- authority-only commands: per-command `*_KEYS` in
  `src/server/authority/payloads.ts`.

The rejection reason is `unexpected field: <key>` (or the authority form
`<command> has unknown key "<key>"`). There is no permissive "ignore extra
fields" path.

### 4.4 Refusals and answers

There is no generic error frame. A refused command is answered, when the
client would otherwise wait, by the command family's own typed frame (all
connection-scoped unless noted):

| Command family | Refusal / answer |
| --- | --- |
| `chat/send` | `submission-refused {chatId, actionId, reason, ids?}`; optionally `prompt-error` for `action-conflict` (`draft` restores text). |
| `chat/attach-paste-uri` | `attachment-refused {chatId, reason:"uri-only"}`. |
| `chat/attach-remove` (old runtime) | `attachment-refused {chatId, reason:"old-runtime", ids:[id]}`. |
| `files/read`, `files/list` | `files/refused {projectId, request, path?, reason}`. |
| `captured/body`, `captured/copy` (and malformed handles) | `captured/refused {projectId, chatId, childId?, toolCallId, reason, field}`. |
| `captured/copy-result` (malformed) | `captured/copy-outcome {chatId, childId?, toolCallId, field, outcome:"failed"}`. |
| `tab/clone` | `tab/clone-refused {reason}`. |
| `tab/duplicate` (mint failure) | `tab/clone-result {outcome:"failed"}`. |
| `overview/activate` for a stale chat | `notice {code:"chat.previous-not-live", text}`. |
| `agents/*` | A fresh `agents` snapshot plus a row status when the envelope names an agent; `agents/open-session` refusal also posts the `open-session` notice. |
| `chat/cancel-load` refusal | Fresh `agents` snapshot. |
| `recovery/new-session-confirm` stale | `notice` (stale action). |
| `files/*`, diagnostics, traffic, report, settings, system errors | Field-scoped or project-scoped `message/*` entries via the host MessageCenter, or an explicit refusal frame (`diagnostics`, `traffic`, `report` carry `refused`/`reason`/`failed` fields). |

Refusal answers that carry ids echo only bounded values from the envelope,
never paths, names or text. Commands that are dropped silently on refusal are
those with no waiting client state (e.g. `chat/draft`, viewport/anchor
updates, `chat/partial-form`, `chat/auto-approve-toggle`).

### 4.5 Identity fields

| Field | Scope | Rule |
| --- | --- | --- |
| `projectId` | envelope | Claim against live project registry; binding immovable after first bind. |
| `chatId` | envelope | Host-minted id (`^chat-[A-Za-z0-9-]{1,64}$` where shape-checked); must belong to the bound project. |
| `generation` | envelope | Live connection/chat generation; stale value refuses `chat/*` identity commands and answers. |
| `turnToken` | envelope | Captured turn token for cancel/stop/health dismissal; travels with `generation` where required. |
| `requestId` | envelope | Typed original owner of a pending permission/elicitation card; combined with `interactionId`, optional `childId`, and `generation` must match one live pending card. |
| `actionId` | envelope | Submission receipt key; an id from another tab context is indistinguishable from unknown (never a credential). |
| `itemId` / `recoveryId` | envelope | Chat-owned failed-work row identity for `failed/*`. |
| `recordId` | envelope | Retained stopped-work record identity for `stop/recover\|discard`. |
| `expectedRevision` | envelope | Compare-and-set for settings/configuration writes; `null` means "expect absent" where accepted. |
| `tabId` | envelope | Connection identity; must equal this connection's `tabId`. |

### 4.6 Command catalogue

The authoritative names, target kinds and rules are
`COMMAND_TABLE` in `src/protocol/commandTable.ts`. The standalone authority
accepts every name below from any authorized connection (browser app or TUI);
each client surface sends the subset it renders. Native-only command names
listed in
`NATIVE_ONLY_COMMANDS` (`agent-form/*`, `welcome/add-agent`,
`welcome/change-folder`, `welcome/remove-confirm`, `welcome/remove-cancel`,
`welcome/launcher-cancel`, `chat/save-markdown`,
`chat/edit-message`, `chat/new-chat`, `chat/popup-state`, `chat/open-inactivity-settings`,
`chat/url-open`, `chat/auth-return`,
`tool/copy-raw`, `tool/review-diff`, `ui/composer-height`,
`ui/display-mode`) are **not** accepted by the standalone authority; the
browser shell consumes them locally or translates them before sending
(`tool/copy-raw` becomes `captured/body`).

#### Connection, tab and discovery

| Command | Target | Notes |
| --- | --- | --- |
| `webview/ready` | connection | Handshake (§3.5): `projectId?`, `resumeToken?`, `mountedChatId?`, `restoreChatId?`, `reloadRestore?`, `openChatId?`, `openChildId?`. |
| `tab/duplicate` | project | Mints a clone ticket from this tab context. |
| `tab/clone` | clone | Connection-level consume of a ticket (`ticket`). |
| `tab/release` | project | Detaches this connection from its tab context (the context survives), frees the lease and closes the socket (`1000 "Released"`); last command. |
| `projects/feed-subscribe` / `projects/feed-unsubscribe` | connection | Toggle the cross-project feed; subscribe answers with a full `projects/feed` snapshot. |
| `agents/browse` | connection | Makes this connection the Agents pane of `browse` (project id); browse-mode fence applies. |
| `agents/toggle-expand`, `agents/refresh`, `agents/load-more`, `agents/retry`, `agents/copy-result`, `agents/forget-session`, `agents/delete-session`, `agents/open-session`, `agents/consent`, `agents/authenticate` | project | Agents-pane actions; row identity (`agentName`, `sessionId`, `cwd`, …) per `src/agentsView/intentValidator.ts`. |

#### Launch, consent and config

| Command | Target | Notes |
| --- | --- | --- |
| `welcome/click` | project | Starts a chat (`name`, `startId`, optional `cwdDir`/`chatId`); first launch performs the consent flow. |
| `consent/accept`, `consent/decline` | consent | Answers the pending consent card (`chatId`). |
| `configuration/read` | configuration | Management projection read; project-optional. |
| `configuration/agent-definition-save` | configuration | `scope`, `name`, `agentDefinition`, `expectedRevision`; project-optional only for `scope:"global"`. |
| `configuration/agent-definition-remove` | configuration | `scope`, `name`, `expectedRevision`. |
| `configuration/agent-remove-plan`, `configuration/agent-remove-confirm`, `configuration/agent-remove-cancel` | configuration | Two-step removal plan/confirm/cancel. |
| `settings/read`, `settings/save`, `settings/remove` | settings | Durable behavioral settings; project-optional when `scope:"global"`; writes carry `scope`, `key`, `value`/`expectedRevision`. |
| `settings/permission-rules`, `settings/permission-rule-remove {id}` | settings | Read the project's "always allow" rules, or remove one; a project is required. Each answers connection-only with `permission-rules`. No command creates a rule: only an answer with `remember` does. |
| `diagnostics/read` | diagnostics | Project-optional read; optional `chatId` filter. |
| `traffic/read`, `traffic/enable`, `traffic/disable`, `traffic/clear` | traffic | `read` project-optional; mutations require a project; `enable` requires `acknowledge`. |
| `report/read` | report | Project-optional sanitized report. |

#### Sessions, turns, controls

| Command | Target | Notes |
| --- | --- | --- |
| `chat/send` | chat | `text` (≤100 000 chars), `attachmentIds?` (≤20), `mode?` (`"queue"` default or `"send-now"`), `sendAt?` (epoch ms: send later), `actionId` (authority field). Empty text allowed only with attachments. |
| `chat/draft` | chat | `text`; per-tab host-owned draft (the server owns the revision). |
| `chat/attach-client-file`, `chat/attach-paste-image`, `chat/attach-paste-uri`, `chat/attach-remove` | chat | Upload/remove draft bytes (`bytesBase64`, `name`/`fileName`, `mimeType`/`mime`, `uri`, `attachmentId`). |
| `chat/queue-remove`, `chat/queue-clear`, `chat/queue-resume`, `chat/queue-show` | chat | FIFO edits; `queue-show` takes `id` and answers connection-only with `queued-prompt-text`. |
| `chat/queue-update {id, text?, sendAt?}`, `chat/queue-send {id}` | chat | Change a scheduled row (at least one of `text` and `sendAt`), or send a scheduled row now; on ACP v2 `queue-send` also takes a queued row. |
| `chat/limit-continue {sendAt?}`, `chat/limit-dismiss` | chat | Answer the offer after a usage limit. `sendAt` is needed when the offer has no `continueAt`. |
| `chat/prompts` | chat | Earlier prompts search; answers connection-only with `chat-prompts`. |
| `chat/list-files {path}` | chat | One directory below the chat's own, for completing `@path`; answers connection-only with `chat-files`. |
| `chat/saved-prompts`, `chat/saved-prompt-set {name, text}`, `chat/saved-prompt-remove {name}` | chat | Read or change the named prompts of all projects; each answers connection-only with `saved-prompts`. |
| `chat/option-select`, `chat/option-favorite` | chat | Session option/model favorites (`configId`, `value`, `favorite`). |
| `chat/anchor` | chat | Viewport report (`anchorItemId`, `pinned`). |
| `chat/auto-approve-toggle` | chat | `enabled`; temporary memory-only override. |
| `chat/cancel-turn`, `chat/stop` | turn | Cancel the captured turn (`generation?`, `turnToken?`); `stop` requests retiring the conversation. |
| `chat/close-stop`, `chat/close-keep` | chat | Answer the stop/close confirmation. |
| `chat/cancel-load` | chat | Cancel this connection's in-flight session open. |
| `chat/reconnect` | chat | Manual reconnect of a crashed/signing-in chat. |
| `chat/fork`, `chat/rewind` | chat | Fork the whole session or at `rowId`; rewind to `rowId`. |
| `recovery/retry`, `recovery/new-session`, `recovery/new-session-confirm`, `recovery/new-session-cancel`, `recovery/restart-request`, `recovery/restart-confirm`, `recovery/restart-cancel` | chat | Recovery card actions (`generation` optional/required per authorizer). |
| `chat/dismiss-health` | chat | Dismiss the inactivity warning for this turn (`generation`, `turnToken` together when present). |
| `chat/resync` | resync | Silent re-presentation request for the presented root (`chatId` only). |

#### Overview and navigation

| Command | Target | Notes |
| --- | --- | --- |
| `overview/activate` | chat (overview child) | Present an existing root (`chatId`). |
| `overview/select-child` | chat (overview child) | Present a child (`chatId`, `childId`). |
| `overview/toggle-expand`, `overview/toggle-idle-group` | chat (overview child) | Per-connection disclosure state. |
| `overview/rename`, `overview/pin` | chat (overview child) | Rename/pin a root (shared fact). |
| `overview/mark-unread` | chat (overview child) | Keep a root unread until it is opened, written in or marked read with all others; acks do not clear it. Also sets the project's shared feed flag for that chat. |
| `overview/mark-all-read` | project (overview child) | Clear every unread root and child of this connection and of the project's shared feed state up to now; an `unseen` frame with `firstUnseen: null` follows for each root that had a marker. Other projects' chats are never touched. |
| `overview/close-request`, `overview/close-confirm`, `overview/close-cancel` | chat (overview child) | Card-local close confirmation. |
| `overview/start`, `overview/next-input` | connection (overview child) | Project-optional launcher / jump to the next chat needing input. |
| `overview/restart-request`, `overview/cancel-turn` | chat (overview child) | Overview variants routed into the recovery/stop families. |
| `roots/ack` | read (authority-owned child) | Read acknowledgment: `chatId`, `revision`, optional `childId` (§5.2). |
| `child/select` | chat (child-permitted) | Show a child (`childId`) or return to the root (omit `childId`). |
| `child/cancel-work` | chat (child-permitted) | Cancel the announced child's work. |
| `child/viewport` | chat (authority-owned child) | Child viewport report (`childId`, `anchorItemId?`, `pinned`). |
| `directed/open` | chat | Open a linked directed message counterpart (`chatId`, `messageId`). |
| `message/dismiss`, `message/action` | project | Host MessageCenter intents (`key`, optional `episode`; `actionId`). |

#### Interactions, answers, auth and tools

| Command | Target | Notes |
| --- | --- | --- |
| `chat/permission-answer` | answer (child-permitted) | `chatId`, `interactionId`, `optionId`, `requestId`, `generation`, optional `childId`, optional `remember: true`: also save the rule the card offers. Refused, and the card stays open, when the card has no `rule` or `optionId` is not the rule's. |
| `chat/elicitation-answer` | answer (child-permitted) | `chatId`, `interactionId`, `action`, optional `content`, `requestId`, `generation`, optional `childId`. |
| `chat/url-open-result` | elicitation (authority-owned child) | Browser reports its own URL open: `chatId`, `interactionId`, `generation`, `outcome: "opened"\|"blocked"\|"failed"`, optional `childId`, `reason`. Only `opened` accepts the card; others log and leave it pending. |
| `chat/partial-form` | chat (authority-owned child) | Tab-local partial form values (`interactionId`, `values`, optional `childId`). |
| `chat/auth-pick`, `chat/auth-cancel`, `chat/auth-retry`, `chat/auth-dismiss`, `chat/auth-open`, `chat/auth-sign-in`, `chat/auth-sign-out` | chat/auth/chat | Agent sign-in flow actions; `chat/auth-pick` takes `methodId`; `auth-retry`/`auth-open` are browser-only. |
| `tool/open-location` | chat | Consumed locally by the browser shell (opens the Files panel); the server authority still accepts the shared intent. |
| `tool/cancel-item` | chat | Stop one advertised tool call/terminal (v2). |

#### Submissions, receipts and retained work

| Command | Target | Notes |
| --- | --- | --- |
| `receipt/read` | receipt | Look up one submission outcome by `actionId`; answers `receipt` or `receipt-absent`. |
| `receipt/ack` | receipt | Acknowledge a settled outcome (tombstones it; `accepted` is not acked). |
| `receipt/restore` | receipt | Restore a rejected submission's text into this tab's composer. |
| `failed/recover`, `failed/discard`, `failed/retry` | failed-work | Chat-owned failed-work rows (`itemId`, `recoveryId`, optional `resolution`, `expectedRevision`). |
| `failed/recovery-state` | failed-work | Re-read the chat's recovery/retry state. |
| `stop/recover`, `stop/discard` | stopped-work | Legacy retained stopped-work record (`recordId`, optional `resolution`: `"overwrite"`). |

#### Files and captured bodies

| Command | Target | Notes |
| --- | --- | --- |
| `files/list` | files | Contained project directory listing (`path`, project-relative). |
| `files/read` | files | Contained file read (`path`, optional `line`). |
| `captured/body` | chat (authority-owned child) | Request a captured raw body (`toolCallId`, `field: "input"\|"output"`, optional `childId`). |
| `captured/copy` | chat (authority-owned child) | Ask the host to retain copy text for this page (`token`, `toolCallId`, `field`, optional `childId`). |
| `captured/copy-result` | chat (authority-owned child) | The page's clipboard verdict (`toolCallId`, `field`, `outcome: "copied"\|"failed"\|"no-adapter"`, optional `childId`); never carries text. |

#### Special

| Command | Notes |
| --- | --- |
| `app/reset-all` | Not in the authority table; see §3.7. |

---

## 5. Host → client frames

All frames below are JSON objects with `t`. Field lists are summary; the
canonical shapes are `src/wire/protocol.ts` and the referenced contract
modules. Frames marked **native-only** are shared DTOs that the standalone
server never sends (`reveal`,
`close/confirm`, `remove/confirm-card`, `view add-form`). The client shell
also delivers host-shaped frames locally without a server round-trip:
`submission-state`, `attachments-unavailable`, `draft-recovered`,
`display-defaults`, and local `url-open-result` failures.

### 5.1 Handshake and tab lifecycle

| Frame | Meaning |
| --- | --- |
| `{type:"session/status", status:"authorized", runtimeId, tabId, features}` | Only non-`t` frame; §2.2. |
| `tab/resume {status:"resumed"\|"fresh", token, reason?}` | Answer to a project bind; §3.4. |
| `tab/superseded` | Handover fence; terminal for this connection. |
| `tab/restore {chatId, draft?, draftRevision, anchorItemId?, pinned?}` | In-place resume install's last frame (carries this context's draft and viewport); also sent when a session replacement/open moves a draft into a newly confirmed chat. |
| `tab/ended {chatId, title}` | Selected root ended while this tab was away. |
| `resync-failed {chatId}` | Silent resync found no fresh root. |
| `tab/clone-ticket {ticket, expiresAt}` | Source tab's one-use duplicate ticket. |
| `tab/clone-result {outcome:"cloned"\|"failed", reason?}` | Source tab's mint/consume outcome. |
| `tab/clone-expired` | Unconsumed ticket expired (source only). |
| `tab/clone-refused {reason:"used"\|"expired"\|"foreign"}` | Consumer refusal. |
| `tab/cloned {projectId, canonicalDir}` | Consumer adopted the ticket's project; sent before the bind and `tab/resume`. |

### 5.2 View and presentation

| Frame | Meaning |
| --- | --- |
| `view` `{view:"show-chat", chatId, cwd, startId?, draft?, anchorItemId?, pinned?, showUnseenMarker?, usage?, bannerTitle?, autoApprove?, availableCommands?, sessionOptions?, modelFavorites?, loadInProgress?, loadLabel?, composerHeight?, header?, displayDefaults?}` | Full presentation of a live root; the complete capability set rides the same frame so a reload needs no second round-trip. |
| `view` `{view:"show-child", chatId, childId, cwd, draft:null, unavailable?, restored?, ...ChildFactsView}` | Restricted child transcript; no composer/draft/queue/options. |
| `view` `{view:"welcome", catalog, recentAgent?, prefill?}` | Launcher surface (`catalog` is `{name, displayName}[]`). |
| `view` `{view:"consent", chatId, agentName, displayName, command, args, envKeys, cwd?, localCodeWarning, npxNote}` | Launch consent card; `envKeys` are sorted key names, values never cross. |
| `child-facts {chatId, childId, ...ChildFactsView}` | Live child strip patch (only changed values; never timeline/composer fields). |
| `child-recovery {chatId, childId, kind, text}` | Host-composed child recovery banner; `kind:"none"` clears. |
| `snapshot {chatId, childId?, rev, items, firstUnseenItemId?, anchorItemId?, pinned?}` | Transcript base for a root or child revision space. |
| `op {chatId, childId?, rev, op:{kind:"append"\|"patch"\|"remove", item?, id?, patch?}}` | One transcript operation. Two optional row fields mark turns: `turnMs` (host-measured duration, on the last row of a turn of at least one second that began with a prompt; never on replayed rows) and `joined: true` (a `user` row sent into a turn already running). |
| `unseen {chatId, firstUnseen:{itemId, revision}\|null}` | This connection's first-unseen item changed. |
| `session-meta {chatId, bannerTitle, usage, availableCommands?, sessionOptions?, autoApprove?, header?, displayDefaults?}` | Live metadata refresh for the presented chat. |
| `display-defaults {displayDefaults}` | Starting display modes changed; in the standalone clients this is shell-local. |
| `model-favorites {chatId, favorites}` | Per-agent model favorite values for the chat. |
| `turn {chatId, phase, ready, stateWord?, backgroundText?, backgroundItems?, identity?:{generation,turnToken}\|null, sendNowOffered?, sendNowDefault?, forkOffered?, account?}` | Turn/lifecycle state. `identity` is the captured cancel target. |
| `background {chatId, text, items?}` | Background-work count changed without moving the turn. |
| `load/overlay {chatId, up, label?}` | Load overlay for a session open/restore. |
| `option-error {chatId, optionName, reason}` | One option RPC failed; the panel rolls back via state replay. |
| `recovery {chatId, kind:"open-failed"\|"restore-failed"\|"unsupported"\|"gone"\|"none", agentName, agentDisplayName, cwd, confirmNewSession?}` | Recovery card state. |
| `restart {chatId, agentName, agentDisplayName, cwd, confirmRestart?}` | Restart confirmation lease (present only while armed). |
| `turn-health {chatId, health:{thresholdSeconds,secondsSinceProgress}\|null, dismissed}` | Observe-only inactivity warning. |
| `auth {chatId, state, methods, manualMethods?, retainedEstablishment?, failure?}` | Inline auth card (`state:"none"` dismisses; `manualMethods` are inert guidance). |
| `chat-attachments {chatId, supported, attachments, imageUnsupported?, notices?}` | Composer attachment projection; `supported:null` means capability unknown. |
| `queued-prompts {chatId, count, items, lastDelta?, paused?, live?, sendNowOffered?, sendNowDefault?}` | Full queue state push (snapshot tails omit `live`; live pushes set it). |
| `queued-prompt-text {chatId, id, status:"present", text}` or `{…, status:"absent"}` | Connection-only answer to `chat/queue-show`. |
| `chat-prompts {chatId, prompts, saving}` | Connection-only answer to `chat/prompts`. |
| `chat-files {chatId, path, entries}` | Connection-only answer to `chat/list-files`; empty for a directory that cannot be listed. |
| `saved-prompts {chatId, prompts, problem?}` | Connection-only answer to the three `chat/saved-prompt*` commands; `problem` says why nothing changed. |
| `permission-rules {projectId, rules, problem?}` | Connection-only answer to the two `settings/permission-rule*` commands, also sent after a rule was saved with an answer. Each rule is `{id, title, lines}`: what it compares, in words. `problem` says why nothing changed or why no rule applies. |
| `prompt-error {chatId, reason, draft}` | Prompt rejection; the draft to restore. |
| `chat/auto-approve {chatId, enabled}` | Echo of the temporary auto-approve toggle (current shared clients read `autoApprove` from `interactions`/`session-meta`). |

### 5.3 Interactions and answers

| Frame | Meaning |
| --- | --- |
| `interactions {chatId, interactions, partialForms?, settled?, settledElicitations?, generation?, autoApprove?}` | Full pending/settled card state push. `interactions` mixes permission and elicitation cards; `generation` is the owning connection generation echoed by answers. |
| `url-open-result {chatId, interactionId, ok, reason?}` | Native-only result frame (the standalone client delivers its own local failure). |
| `open-location-result {chatId, toolCallId?, interactionId?, locationIndex, path, ok, reason?}` | Native-only result frame. |
| `prompt-error` | See above. |
| `interactions` card shapes | `PendingInteractionCard` (`kind:"permission"` or `"elicitation"`), `SettledPermissionCard`, `SettledElicitationCard` in `src/wire/protocol.ts`. |

### 5.4 Submissions, receipts and failed work

| Frame | Meaning |
| --- | --- |
| `receipt {chatId, actionId, outcome:"accepted"\|"sent"\|"failed"\|"uncertain", reason?, restored?, failedWork?}` | One submission's outcome: `accepted` follows a fresh acceptance, then exactly one settled outcome (`sent`/`failed`/`uncertain`). |
| `receipts {receipts, rejected}` | Connection-only resume push of this tab context's unacknowledged receipts and rejected rows. |
| `receipt-absent {chatId, actionId}` | Connection-only answer to `receipt/read` for an unknown/foreign/evicted id. |
| `receipt-restored {chatId, actionId, text}` | Connection-only: text was restored into this tab's composer. |
| `receipt-restore-refused {chatId, actionId, reason:"draft-newer"\|"not-presented"\|"origin-ended"}` | Connection-only refusal. |
| `submission-refused {chatId, actionId, reason, ids?}` | Connection-only authority/dispatch refusal of a send; no queue/draft consumption. |
| `attachment-refused {chatId, reason:"uri-only"\|"old-runtime"\|"unavailable", ids?}` | Connection-scoped attachment refusal; bounded ids only. |
| `failed-work {chatId, rows, live?, inserted?, retry?}` | Chat-owned failed-work rows (full state; `live` marks a live push, `inserted` names one new row; `retry` only when host-gated open). |
| `failed-work-outcome {chatId, recoveryId, kind, itemId?, destination?, recordId?, text?, resolution?, destinationRevision?, reason?}` | Connection-only answer to a `failed/*` action (`recovered`/`discarded`/`retried`/`pending`/`conflict`/`failed`/`unknown`/`refused`). |
| Local: `submission-state {chatId, state}` | Delivered by the client shell to its mounted composer, never host-posted. |
| Local: `attachments-unavailable {chatId, ids, reason}` | Mark displayed chips unavailable locally. |
| Local: `draft-recovered {chatId, text, source?}` | Shell placed recovered text in the composer. |

### 5.5 Stop and retained work

| Frame | Meaning |
| --- | --- |
| `stop/decision {chatId, status, capture, consequences}` | Stop requires confirmation; `consequences` are host sentences. |
| `stop/decision-expired {chatId}` | The confirmation is no longer pending (another tab chose Keep). |
| `stop/stopped {chatId, recordId: string\|null, draft:{kind:"present"\|"absent"}, transcriptItems, clearedQueued?, clearedNext?, failedWork?}` | This connection's stop settled; truthful counts captured before retirement; `recordId` is null when this tab retained no record. |
| `stop/ended {chatId, clearedQueued?, clearedNext?, failedWork?}` | Another tab stopped a root this connection displays. |
| `stop/unconfirmed {chatId, reason}` | Stop teardown could not be confirmed. |
| `stop/recovered {recordId, text, revision}` | Retained work restored into the composer/draft. |
| `stop/conflict {recordId}` | Restore conflicted with a newer draft; offer overwrite. |
| `stop/bytes-unavailable {recordId}` | Retained record has no held attachment bytes. |
| `stop/no-work {recordId}` | Retained record has no recoverable text. |
| `stop/discarded {recordId}` | Retained record discarded. |

### 5.6 Captured bodies and files

| Frame | Meaning |
| --- | --- |
| `captured/answer {projectId, chatId, childId?, toolCallId, token, field:"input"\|"output"}` | Answer to `captured/body`; an opaque handle, no body text. |
| `captured/refused {projectId, chatId, childId?, toolCallId, reason, field}` | Typed refusal (`missing`/`truncated`/`unavailable`/`stale`/`child-scope-unavailable`). |
| `captured/copy-text {token, chatId, childId?, toolCallId, field, text}` | Connection-only host-retained raw body for the page clipboard bridge. |
| `captured/copy-outcome {chatId, childId?, toolCallId, field, outcome:"copied"\|"missing"\|"no-adapter"\|"failed"}` | Host-confirmed copy verdict. |
| `files/listing {projectId, path, entries}` | Directory listing; every path is project-relative, `/`-separated. |
| `files/content {projectId, path, text, lineCount}` | Whole contained file (`text` is inert). |
| `files/refused {projectId, request:"list"\|"read", path?, reason}` | Typed refusal; `reason` is a `FilesRefusal` code. |
| `files/open {projectId, path, line?}` | Server asks the client to open a stored transcript location (the client then issues `files/read`). |

### 5.7 Overview, Agents and project feed

| Frame | Meaning |
| --- | --- |
| `overview {snapshot: OverviewSnapshot}` | Per-connection roots/attention snapshot (`overviewRev`, `selection`, `cards`, `counts`, `confirmations?`, `emptyBody?`, `surface?`). Full snapshot; coalesced. |
| `agents {snapshot: AgentsSnapshot}` | Per-connection Agents pane snapshot (`rev`, `rows`, `focusedRowId`, `permittedActions?`). Full snapshot; coalesced. |
| `agents/browsing {projectId}` | Browse connection is bound and receives `agents` frames of this project. |
| `agents/browse-refused {reason}` | Browse acquisition refused. |
| `agents/opened {projectId, chatId}` | A session chosen from the browse pane is now a chat of that project. |
| `projects/feed {rev, groups}` | Cross-project live chat feed; full state, sorted groups; coalesced (≤1 per 250 ms); carries no transcripts, prompts, drafts, links, or raw session ids. Its only read fact is one `unread` flag per chat and listed active subagent from that project's shared read state. A frame follows a change, including a flip of that flag; streamed chunks alone never cause one. |

### 5.8 Configuration, settings, diagnostics and messages

| Frame | Meaning |
| --- | --- |
| `configuration/management {projectId, revision, entries, advertisedOptions?, source?, store?, diagnostics?}` | Authorized management read (includes env; read-only). |
| `configuration/effective {projectId, revision, entries, changed, advertisedOptions?}` | Broadcast effective catalog snapshot (env omitted). |
| `configuration/saved {name, scope, entryRevision, revision}` | Definition saved. |
| `configuration/removed {name, scope, entryRevision, revision, revealed, grantsRevoked, revokeFailures?}` | Definition override removed. |
| `configuration/rejected {operation:"save"\|"remove", name, reason, scope, entryRevision, revision, current, diagnostic?}` | Save/remove refused. |
| `configuration/removal-plan {projectId, plan}` | Answer to `configuration/agent-remove-plan`. |
| `configuration/removal-refused {projectId, name, scope, reason}` | Plan or re-check refused. |
| `configuration/removal-inert {name}` | Confirm with no pending plan. |
| `configuration/removal-renewed {name, plan}` | Plan changed; confirm again. |
| `configuration/removal-cancelled` | Plan cancelled. |
| `configuration/removal-partial {name, scope, stage, reason, survivors, closed, entryRemoved, grantsRevoked, processesStopped?}` | Retirement or write failed. |
| `configuration/removal-complete {name, scope, closed, revealed, revoked, revokeFailures?}` | Removal completed. |
| `configuration/missing-agent-definition {projectId, name, reason, hint}` | Launch refused because the definition vanished. |
| `settings/management {projectId, revision, settings}` | Authorized settings read. |
| `settings/effective {projectId, revision, settings, changed}` | Broadcast settings snapshot. |
| `settings/saved {scope, key, entryRevision, revision}`, `settings/removed {…}` | Write success. |
| `settings/rejected {operation, scope, key, reason, entryRevision, revision, current, diagnostic?}` | Write refused (CAS or validation). |
| `diagnostics {projectId, entries, truncated, limits, refused?, reason?}` | Diagnostics read answer. |
| `traffic {projectId, enabled, lines, dropped, bound, refused?}` | Traffic ring read/manage answer. |
| `report {…, refused?, failed?}` | Sanitized report answer. |
| `notice {code, text, chatId?, childId?, tone?}` | One host sentence keyed by a `MessageCode` (catalog supplies severity/lifetime); chat-scoped rows announce once. |
| `messages {list}` | Full host MessageCenter snapshot for this tab; replaces host-owned entries. |
| `message/set {message}` | One host message raised/replaced by key. |
| `message/clear {key}` | One host message withdrawn. |

### 5.9 Native-only shared frames

These appear in `src/wire/protocol.ts` for the VS Code panel and are not
emitted by the standalone server: `reveal`, `close/confirm`, `remove/confirm-card`, `view add-form`,
`open-location-result`, `url-open-result` (the server settles the URL card from
the `chat/url-open-result` command instead).

---

## 6. Chat protocol details

### 6.1 Presentation and snapshot order

A root presentation posts frames in this order:

1. `view show-chat` (full capability tail: usage, title/header, options,
   commands, favorites, auto-approve, load overlay, draft, viewport, unseen
   marker, defaults).
2. `snapshot {chatId, rev, items, firstUnseenItemId}` — base revision.
3. `turn {…}` replay.
4. `interactions {…}` full card state.
5. `auth {…}` full auth card state.
6. Meta tail: `session-meta`, `model-favorites`, `queued-prompts`,
   `failed-work`, `recovery`, `restart`, `chat-attachments`, `turn-health`.
7. `roots` projection updates (`overview`), `agents` snapshot as shared facts
   change.

A child presentation (`view show-child`) posts its own `snapshot` with
`childId` and the child's own `interactions`; it has no composer tail.

### 6.2 Transcript revisions and resync

- `snapshot` installs a base revision for the scope (root `chatId`, or
  `(chatId, childId)` for a child). `op` applies only the next revision.
- Each root and each child has an independent revision space. A duplicate or
  older `op` is dropped. A gap (`rev > base + 1`) is never forwarded: the
  client sends one `chat/resync {chatId}` for a root gap, or one
  `child/select {chatId, childId}` re-presentation for the displayed child,
  and drops further gap frames until a new snapshot installs the base.
- `snapshot` + subsequent ops are delivered atomically per presentation
  (`createSnapshotDelivery`): ops emitted while the snapshot is being built
  are queued and filtered against the snapshot's base revision.
- `unseen` is per connection: `roots/ack {chatId, revision, childId?}`
  acknowledges the rendered revision (never beyond the live timeline, only
  for the presented chat/child). The server answers a root ack that changes
  the marker with a new `unseen {chatId, firstUnseen}`; a child ack updates
  only that child's slot.

### 6.3 Submission flow

1. The client mints `actionId` (sanitized 1–128 chars) and sends `chat/send`
   with `text`, optional `attachmentIds`, optional `mode` (`queue` default,
   `send-now`), `chatId`, `projectId`, `tabId`.
2. `chat/send` is accepted synchronously:
   - `accepted` receipt is posted immediately (delivery pending), the tab's
     `Sending…` status is raised, the draft is cleared, and bytes transfer to
     the submission owner.
   - If the send is queued/next (busy turn), no settled receipt is posted for
     the queueing itself; queue state arrives as `queued-prompts` (with
     `lastDelta` and `live: true`).
3. Exactly one settled outcome follows for a delivered send:
   - `sent` → `receipt {outcome:"sent"}` (no line; transcript row is the
     record). The client acknowledges it with `receipt/ack`.
   - `failed` → `receipt {outcome:"failed", failedWork:true}` if it became a
     failed-work row; failed work is represented by `failed-work` and its
     rows; the client never acks a `failedWork` settle.
   - `uncertain` → `receipt {outcome:"uncertain", failedWork:true}` (terminal;
     represented in Failed to send).
   - `failed` without a failed-work row: `receipt {outcome:"failed", reason?}`.
     `reason` is host-fixed copy; `restored: true` marks a failure whose text
     the host already put back, otherwise the rejected row stays and
     `receipt/restore` puts the text into this tab's composer.
4. Host refusals before acceptance answer `submission-refused {chatId,
   actionId, reason, ids?}` (connection-only) and create no queue/draft change.
5. On resume, the server pushes `receipts {receipts, rejected}` for this tab
   context; the client looks up any locally remembered action ids not present
   with `receipt/read`, and acks recovered `sent` outcomes with `receipt/ack`.
   `receipt-absent` is the answer for unknown/foreign/evicted ids.
6. `receipt/restore` is the only restore path for rejected work: the host
   checks the origin is presented and the composer has no newer draft, then
   answers `receipt-restored {chatId, actionId, text}` or
   `receipt-restore-refused {reason}`. Restore never resends a prompt.

### 6.4 Queue semantics

`queued-prompts` is a full-state push (`items: QueuedPromptView[]`, bounded
preview only, count, `lastDelta`, `paused`, `live`, send-now facts). The
server rejects queue edits for unknown/foreign ids. `chat/queue-show` never
broadcasts: it answers only the requesting connection with
`queued-prompt-text {status:"present", text}` or `status:"absent"`.

A message sent with `sendAt` is a row with `state: "scheduled"` and its `sendAt`;
it is not in `count`. The host's clock decides. `held: "late"` (more than 15
minutes late) or `held: "restart"` means that the host does not send it by itself.
`missingAttachments` on any row counts attachments that did not survive a
restart. The deltas are `scheduled`, `schedule-changed`, `schedule-late` and
`schedule-removed`.

`limit {resetsAt?, continueAt?}` (epoch ms) is the offer to go on after a usage
limit. The host keeps the text and decides the time; a taken offer becomes a
scheduled row.

### 6.5 Interaction answers

- `interactions` carries the full pending set, settled audit records, partial
  form values for this connection, and the root's `generation`.
- An answer must carry `requestId` (typed original owner), `interactionId`,
  `generation` and the child owner when the card is child-owned. The server
  re-reads the live pending card and accepts only an exact owner match; a
  mismatched/forged answer is refused and never forwarded to the agent.
- Exactly one answer commits. Settlement pushes a new `interactions` state
  (settled audit) to bound views; other tabs get a project-scoped notice when
  another tab answered.
- `chat/url-open-result` does not accept a URL card on `blocked`/`failed`; only
  `outcome:"opened"` settles it. `chat/partial-form` writes only this
  connection's view context and is cleared on settlement/cancel/retire.

### 6.6 Failed work vs retained stopped work

- **Failed work** is chat-owned and keyed by `itemId`; `failed-work` rows
  carry `outcome`, `reason`, optional `bytesUnavailable`. Recovery actions
  (`failed/recover`, `failed/discard`, `failed/retry`) answer connection-only
  with `failed-work-outcome {recoveryId, kind, …}`; `destination` is always
  this connection's own draft or retained slot, never a client-supplied
  target.
- **Retained stopped work** belongs to the tab context (survives refresh but
  not server restart and is not cloned). `stop/recover`/`stop/discard` use
  `recordId` and answer `stop/recovered` / `stop/conflict` /
  `stop/bytes-unavailable` / `stop/no-work` / `stop/discarded`.

### 6.7 Recovery, restart and health facts

- `recovery` is host-computed from the chat's session binding; `kind:"none"`
  dismisses the card. `confirmNewSession` rides the frame only while the
  inline context-loss confirmation is armed (host-owned, consumed once by
  `recovery/new-session-confirm`).
- `restart` carries `confirmRestart: true` only while a restart confirmation
  lease is armed for a running/never-settling turn; a frame without it
  withdraws the offer. The lease belongs to this connection; a displaced tab
  cannot confirm another tab's arming.
- `turn-health` is observe-only; `health: null` or `dismissed: true` hides the
  warning. Dismissal targets the captured `generation`/`turnToken`.

### 6.8 Child scope

- A child view is the owning root's `chatId` plus a `childId`; the view has no
  composer, attachments, queue or options.
- Only the displayed child receives `child-facts`/`child-recovery` patches.
  `child-facts` is diffed; a structural `unavailable` flip re-presents the
  child view instead of patching.
- Root-owned recovery/restart/health facts are dropped on entering a child.
- Child answers/commands must name the child owner; the host's own displayed
  child is authority for captured bodies and viewport/partial-form facts.

---

## 7. Reconnect and client state machine

The reconnecting machine lives in `src/client/reconnect.ts` and is shared by
both clients.

- States: `connecting` → `live`, with non-live branches `reconnecting`
  (transient), `superseded` (terminal), `stale` (terminal), `offline`
  (terminal until reload).
- A transient close reconnects with bounded backoff: 250 → 500 → 1000 → 2000
  → 4000 ms, then held at 4000 ms; attempts are unbounded. One
  `Reconnecting…` line appears after 250 ms of continuous non-live state and
  clears on install or terminal state.
- Close code `1008` → `offline` / `unauthorized`; no retry.
- A close before a first base install → `offline` (no retry if nothing was
  ever installed).
- On a close while reconnecting, the client probes `GET /api/session` (3 s
  timeout). A 401/403 ends the episode as unauthorized; a network failure is
  inconclusive and the probe retries before backoff resumes. After three
  consecutive probe failures the unreachable copy is shown, but retries
  continue.
- A connect attempt is complete when a base installs (`noteConnectionInstalled`
  in `src/client/connection.ts`): `view show-chat|show-child|welcome|consent`,
  `stop/stopped`, `stop/ended`, or a root `snapshot` for the displayed chat.
- On reconnect, the client:
  1. reopens the socket (server sends a new `session/status` with a **new**
     `tabId`),
  2. sends `webview/ready` again with the bound `projectId`, stored
     `resumeToken`, and `mountedChatId` when a chat is mounted,
  3. receives `tab/resume` (resumed/fresh) and either an in-place resume tail
     ending in `tab/restore` or a fresh `view show-chat` + `snapshot`,
  4. drains the queued `receipts` push, restores the draft (a locally newer
     draft wins and is re-sent as one `chat/draft`), and continues.
- Reconnect never replays a user command (prompt, answer, cancel, stop) and
  never triggers an ACP call; `chat/resync` is the only silent recovery
  request.
- Terminal `stale`: the last transcript stays visible read-only; recovery needs a
  fresh connection (browser page reload, TUI reopens the project). Terminal
  `superseded`: `tab/superseded`, read-only, no reconnect.

---

## 8. Terminal client specifics

The TUI is a Node process that uses the same client core over Node ports
(`src/tui/nodePorts.ts`):

- **Transport.** `createServerLink(origin)` uses `fetch` for HTTP and the `ws`
  package for `/api/stream`, always sending `Origin: <origin>` and the stored
  session cookie. Missing cookies or fetch/HTTP failures are
  ordinary non-live states. TUI never speaks HTTPS.
- **Resume storage.** `createMemoryStore()` keeps resume tokens and pending
  action ids in memory for the process lifetime. A reconnect within the same
  process resumes its tab context; a new process starts fresh (no
  `sessionStorage`). The TUI still sends `webview/ready` on every socket, with
  the project and any in-memory token.
- **Sign-in.** The same `/api/session`, `/api/session/password` and
  `/api/session/local` routes as the browser. A login link is accepted only
  via `SCHALTPULT_LOGIN_URL` or an interactive prompt, never as an argument.
  The TUI's "own server" mode spawns `dist/server/main.js --host 127.0.0.1
  --port 0`, or the given `--host` and `--port`, on an IPC channel, parses the startup login link from stdout, and
  posts it to `/api/session`; the server exits when the IPC channel closes.
  After `schaltpult/keep` on that channel, answered with `schaltpult/kept`, it
  keeps running. A client that joined stops a server with `SIGTERM` to the
  `pid` in `server.json`, after the server proved the key again.
- **Join.** Reads `server.json` from the state root (regular file, mode
  `0600`, owned by the user, `version: 1`), runs the HMAC proof exchange in
  §1.5, and joins the existing server with a session cookie. If the file names
  a server that does not answer, the TUI refuses to start a second server.
- **Project selection.** Each TUI client connection is one server tab for one
  project; choosing another project disposes the client (sending `tab/release`)
  and creates the next. The project list is read over HTTP `GET /api/projects`
  and the agent list over `GET /api/projects/<id>/catalog`; all chat traffic
  uses the same WS frames/commands.
- **Features.** The TUI uses the shared feature-gated subscribe flows
  (`projects/feed-subscribe` when `project-feed` is advertised, separate
  `agents/browse` connections for the other projects' Agents panes), the same
  receipts/resume/tab lifecycle, and the same `app/reset-all` reset
  choreography (waiting for a changed `x-schaltpult-runtime` tag).
- **Local-only commands.** As in the browser shell, commands whose effect is
  terminal UI only (`chat/popup-state`, `chat/open-inactivity-settings`,
  `overview/local-ui`, `ui/composer-height`, `ui/display-mode`,
  `tool/open-location`, display defaults) are consumed locally and never sent
  to the server.
- Terminal text sanitization (`src/tui/sanitize.ts`) is a rendering rule, not a
  wire rule.

---

## 9. Compatibility rules

- There is no protocol-version negotiation between server and client. The
  server advertises optional capabilities as strings in the `features` field
  of the `session/status` frame; clients MUST gate `projects/feed-subscribe`
  on `project-feed` and `agents/browse` on `agents-browse`.
- Frames are additive: clients ignore unknown `t` values and unknown fields;
  the server does not require a client to acknowledge frames. New frames must
  be tolerated by older clients (ignore) and new optional fields by older
  servers (omit).
- Commands are strict: a client MUST NOT send unknown keys; the server refuses
  a command whose key set differs from the authorizer's declared keys. A new
  client feature that needs a new command or key requires a server that knows
  it — feature-gate the UI or accept the refusal frame.
- A command name absent from the authority table is refused; a command known
  only to the native panel (`NATIVE_ONLY_COMMANDS`) is refused on this wire.
- Refusal reasons are host-owned copy codes; clients display received frames
  and never render wire text as authority. Raw paths, prompt text, attachment
  bytes, model secrets and agent output only cross in the specific frames and
  payloads documented above (files, captured bodies, `chat/send` text, auth
  card manual guidance), never in logs or refusal reasons.
