# Decision log

Distilled on 2026-12-18 from the planning archive (`.planning/`: milestone and
phase `CONTEXT` files, `PROJECT.md`, `ROADMAP.md`, `RETROSPECTIVE.md`,
`research/*`, and milestone requirements). This is a record of durable product,
architecture, protocol and delivery choices, not a plan archive.

**Planning scope caveat:** the planning archive runs through v2.3 (shipped
2026-12-02) and targeted ACP v1. Later protocol work (for example ACP v2 Preview
support recorded in `docs/SUBAGENTS-SPEC-V2.md`) is outside these records.

**Source tags:** `v1 P1`, `v1.1 P14`, `v2.0 P18`, `v2.1 P25`, `v2.2 P36`,
`v2.3 P40` mean the `CONTEXT` file of that milestone's phase. `PROJECT`,
`ROADMAP`, `MILESTONES`, `RETROSPECTIVE`, `STATE`, `research/*` and
`v2.3 REQ` mean the top-level planning files.

Status: all entries are active unless listed under **Superseded decisions**.

## 1. Product and host boundary

- **D-01 — Concurrent chats are the core product contract.** Multiple agent
  chats run simultaneously; switching, selecting or viewing another chat never
  pauses, serializes or cancels a turn and never destroys state. Global modal
  dialogs are forbidden; chat-scoped inline confirmations are allowed. *(Why:
  the core value is working across several chats without interruption.)
  Source: PROJECT, v1 P1, v1 P2, v1 P6.3.*
- **D-02 — The host owns all state; views are stateless renderers.** Hosts own
  chats, timelines, process lifecycle, projections and all user-facing derived
  labels. Webviews receive host-computed snapshots/ops and emit validated
  intents; they never parse wire data, make policy decisions or derive host
  facts. *(Why: one authority path prevents view drift and spoofing.) Source:
  v1 P2, v1 P4, v1 P13, v2.0 P19, v2.0 P21, v2.2 P36, RETROSPECTIVE.*
- **D-03 — One agent process per root chat; `chatId` is the conversation
  identity.** Chat switching is a presentation operation (normally zero ACP
  navigation calls); the raw agent session ID never becomes a UI key or command
  target. *(Why: isolation and lossless switching.) Source: PROJECT, v1 P1,
  v1 P2, v2.3 P47, v2.3 P57.*
- **D-04 — One shared application core, two hosts.** The standalone browser app
  is a second delivery target, not a second client: it shares the host-neutral
  application core, projections, validators and plain-DOM components with the
  VSIX, and the VSIX remains independently runnable. Sharing is behavioural via
  explicit ports and contracts, not by importing host-specific modules. Build
  gates keep Node/server/SDK code out of the browser graph and `vscode` out of
  the server graph; server dependencies stay out of the VSIX. Source: v2.3 P40,
  research/ARCHITECTURE, research/STACK, research/SUMMARY, PROJECT.*
- **D-05 — The overview is the single live-conversation surface.** The native
  sidebar stacks Agents, Chats and Chat, which keeps Chats next to the chat it
  controls. The web app's rail uses the same order (Agents above Chats); a
  round 3 swap was undone on 2026-12-23. The Chats overview is the sole
  navigation and attention surface for live conversations
  (one card per root, prominent state precedence, unread/attention rollups).
  It replaced the in-panel chat tab strip and welcome pseudo-tabs.
  Browser-level project tabs are a different concept (D-16). Source: v1 P4,
  v1 P6.3, v1 P13, v2.3 P47.*
- **D-06 — Host differences are explicit, named policies.** VS Code keeps its
  native editor, settings, trust, telemetry and platform behaviour. Standalone
  differences (local auth, contained file reads and the project file browser,
  per-project favorites, independent tab contexts, upload-byte handles and
  retained stopped/failed work) are explicit, named host rules, never silently
  copied implementations. Source: PROJECT, research/ARCHITECTURE, v2.2 P39,
  v2.3 P50, v2.3 P52, v2.3 P53.*
- **D-07 — No frontend framework or custom UI stack.** Keep strict TypeScript,
  plain DOM, existing webpack bundles, VS Code theme variables (no hard-coded
  colours), text-plus-colour state (never glyph-only), ARIA/keyboard access and
  reduced-motion support; renderer tests use one shared fake-DOM harness.
  Source: v1 P4, v1 P6.3, v1 P12, v1 P13, research/STACK.*

## 2. Protocol, authority, consent and security

- **D-08 — The ACP boundary is isolated behind one typed adapter.** Protocol
  traffic goes through the pinned SDK and explicit typed parsers/validators
  with serialized fixtures; there is no second service layer, no browser ACP
  runtime and no unchecked wire casts. *(Why: protocol drift and malformed
  frames stay contained at one boundary.) Source: v2.0 P18,
  research/ARCHITECTURE, research/STACK.*
- **D-09 — Advertise and render only what is truthfully supported.** Capabilities
  are advertised only after their complete contract passes (subagents
  explicitly; optional features may be withheld until then). Unsupported
  requests, malformed forms, unknown update variants and unavailable features
  settle/display visibly and explicitly — never hang, never silently drop.
  Source: v1 P5, v1 P6, v2.0 P24, v2.1 P25, v2.3 P43, v2.3 P56, v2.3 P57.*
- **D-10 — Every command passes one fail-closed host authority gate.** Commands
  carry runtime authority fields (project/connection, chat/root, child,
  generation, captured turn, request/interaction identity) and are revalidated
  against live ownership at entry. Stale, forged or cross-tab ids are inert;
  hiding controls is not authorization. Source: v2.0 P20, v2.3 P40, v2.3 P47,
  v2.3 P49, v2.3 P51, research/ARCHITECTURE.*
- **D-11 — Standalone access is local-session auth, not a user account system.**
  Bind `127.0.0.1`; `start:web` prints a one-time bootstrap URL whose fragment
  token is exchanged for an `HttpOnly; SameSite=Strict` cookie; one in-memory
  session exists per server runtime; Host and Origin are checked strictly with
  no CORS; unauthorized/wrong-origin requests are refused before dispatch.
  Session possession grants no launch authority. Extended by D-46: optional
  single-operator password gate, bounded session set, still no per-user
  accounts. Source: v2.3 P40, PROJECT.*
- **D-12 — Consent is project-scoped and tied to the exact recipe.** Consent is
  keyed by project identity plus the exact `(name, command, args, env)` tuple
  (sorted env key names and a SHA-256 digest of the sorted key/value pairs;
  values are never stored in clear); changing the recipe or environment
  requires fresh consent; removal revokes the exact tuple grant. The exact
  argv is shown in a collapsed escaped preview and is never written to logs.
  Holding a session, selecting a project or possessing a token is never
  consent to spawn. Source: v1 P1, v1 P3, v2.2 P36, v2.3 P40, v2.3 P42;
  amended 2026-12-18 (`318dd041`) to include the launch environment.*
- **D-13 — Durable configuration is layered, versioned and outside repos.**
  Global recipes stay in a flat hand-editable `agents.json`; durable project
  overrides and consent live in separate versioned state-root documents keyed
  by opaque `projectId` (not path). Whole-recipe replacement, no field merge;
  serialized atomic writes with compare-and-commit; unreadable/future-version
  documents are explicit errors, never silently reset. No application state is
  written inside a user repository. Source: v2.3 P41, v2.3 P42, v2.3 P44,
  v2.3 P50, v2.3 P57.*
- **D-14 — Approval policy is receipt-time, permission-only and auditable.**
  Policy is `ask` or `allowAll` with layers global → project, plus a
  non-persistent per-chat override (shared across tabs, inherited by children).
  Each request snapshots its effective policy and provenance at receipt;
  elicit/URL requests are never auto-answered; answers settle exactly once and
  produce immutable audit cards stating whether Settings or the chat enabled
  auto-approval. Source: v1 P5, v2.0 P20, v2.2 P36, v2.3 P40, v2.3 P44.*
- **D-15 — Local security is explicit, not an OS sandbox.** Files read only stay
  contained to the resolved project directory; rendered content is inert
  `textContent` under CSP; traffic capture is default-off per server start,
  opt-in per runtime, classified and redacted, never persisted; diagnostic
  reports exclude argv, environment values and credentials; the client exposes
  no agent-invoked fs/terminal service. Source: PROJECT, research/PITFALLS,
  v2.3 P40, v2.3 P45, v2.3 P53, v2.3 P55.*
- **D-46 — Optional single-operator password sign-in, still not a multi-user
  account system.** `npm run set-webapp-auth` writes `~/.config/schaltpult/auth.json`
  (or `--auth-file`, mode `0600`, `version: 1`, scrypt hash only, ≥16-character
  password or generated 128-bit value, optional `allowedHosts`); config is file
  only — no env/argv password, so secrets cannot leak into spawned agents.
  Inert unless configured; the single-use token URL stays alongside it. Password
  sign-in enables `POST /api/session/password` and makes `GET /api/session`
  always return `loginMethods`. Sessions are a bounded in-memory set (up to 16,
  oldest evicted) and survive reset-all restart through the handoff together
  with the validated credential; `POST /api/logout` remains a global sign-out
  that also revokes the token and closes sockets, after which the password can
  sign in again. Optional `allowedHosts` (canonical `host:port`, requires an
  explicit `--port` on non-loopback binds) replaces the port-only `Host`
  check on every route to close DNS rebinding; without it, network binds warn
  and rely on a strong password plus
  a per-client capped exponential delay keyed by the remote socket address
  (0, 1, 2, 4, 8, then 30 s; reset on success; bounded idle-expiring map; no
  persistent lockout; restart resets), so one client's failures cannot lock
  out another. The server stays plain HTTP:
  password sign-in is for loopback, VPN or SSH-forwarded ports, never a public
  port; no multi-user accounts, password reset, session TTL UI, TLS termination
  or logout button UI. Source: `temp/user-pw-auth-proposal.md` §8 (confirmed
  decisions), 2026-12-18.*
- **D-48 — The agent's sign-in is shown and ended per connection, in both
  hosts.** `auth/status` is asked after `initialize` and again after a sign-in or
  sign-out, only from an agent that advertises it; `auth/status_update` replaces
  the snapshot; unknown states read as `unknown`. The View menu shows the account
  with "Sign in…" or "Sign out…" (v1 needs `auth.logout`; on v2 a non-empty
  `authMethods` is enough). An agent that reports `unauthenticated` gets the
  sign-in card before a request fails, but no method starts by itself and closing
  or failing that card never closes the chat. Sign-out asks first, because the
  agent may end running sessions, and does not raise the card again. Accounts are
  display only: name, email and organization are not logged and are removed from
  captured traffic. In VS Code a terminal sign-in shows the arguments and
  variables the agent adds and waits for approval, with a warning for variables
  such as `PATH` or `NODE_OPTIONS`. Source: 2026-12-22 user decision.*
- **D-49 — Terminal sign-in does not run in the web app, because it needs
  `node-pty`.** Running an agent's interactive login from the browser needs a real
  pseudo-terminal on the server. Node has none built in, so it would take
  `node-pty`, a native module that has to be compiled or shipped per platform and
  Node version, plus a browser terminal and input, resize and cleanup handling.
  That cost is not accepted for a step the user can do in their own terminal. The
  web app therefore does not advertise `auth.terminal` on v1 or v2 (v2 claimed it
  before). If an agent lists a terminal method anyway, the card shows the command
  to copy. Consequence: an agent that offers only terminal sign-in may list no
  method in the web app (Claude's ACP adapter 0.119.0 does this). The card then says
  to sign in with the agent's own CLI and offers Reconnect. Source: 2026-12-22 user
  decision.*

## 3. Runtime state, lifecycle and persistence

- **D-16 — Shared project facts and per-tab view contexts are separate
  ownership domains.** A `ProjectRuntime` owns chats, processes, config,
  consent, history documents, shared requests, queues and projections. Each tab
  (view context) owns only selection, focus/navigation epoch, draft, viewport,
  partial form values and read/unread watermarks. Another tab never moves this
  tab, overwrites its input or shares unfinished work. Source: v2.3 P40,
  v2.3 P48, research/ARCHITECTURE, PARITY-BASELINE.*
- **D-17 — A project runtime may own many roots; navigation is presentation
  only.** Switching, renaming, searching, expanding and "Next needing input"
  use host facts and zero ACP calls; the host selects, the renderer cannot.
  Root identity is host-minted; stale snapshots/epochs are ignored. Source:
  PROJECT, v2.3 P47, v2.3 P48, v2.3 P57.*
- **D-18 — Tab duplication is an explicit server-ticket operation.** The app's
  Duplicate uses a one-use, expiring, source-bound clone ticket copying only
  selection, viewport, draft and still-valid partial values; credentials,
  leases, transients and retained stopped work are never copied. Native browser
  Duplicate is best-effort (fresh context, may only re-present the selection).
  Source: v2.3 P48.*
- **D-19 — Refresh/reconnect continuation is per tab and runtime-scoped.** A
  random resume token lives in `sessionStorage`, with a `pagehide` beacon;
  reconnecting installs a revisioned snapshot base plus buffered newer ops; a
  locally newer draft wins; superseded connections are fenced read-only;
  reconnect uses bounded backoff and stops on authorization failure. No
  transcript or uploaded bytes survive a full server restart; the texts of
  drafts and queues do since D-73.
  Source: v2.3 P41, v2.3 P47, v2.3 P49, v2.3 P52.*
- **D-20 — Submissions have identity and explicit receipts.** Every send receives
  a host-minted `actionId` and immutable captured payload, ordered by server
  acceptance; outcomes distinguish `accepted`, `sent`, `failed` and `uncertain`.
  Uncertain delivery is never reported as success and never auto-retried;
  identical text with a new id is a new submission; stale ids are inert.
  Source: v2.3 P49, v2.3 P51.*
- **D-47 — Input is queued as one chat-owned FIFO; Send now is explicit.**
  (Supersedes D-21.) Typing during a turn is allowed and enqueued by default;
  queued work drains only when the chat is idle, one item per turn settlement,
  on v1 and v2 alike (a failure before insertion lets the next item try
  immediately); a non-empty FIFO keeps the chat busy, so a new queue
  submission joins its back. On ACP v2 the user may explicitly choose Send now:
  it bypasses the FIFO and sends at once while the
  agent decides whether to insert or hold it; if a session/prompt request is
  already in flight it waits as a next row above the queued rows (not counted;
  sent as soon as the request settles, before queued work). The mode is never
  inferred from timing, text or agent options. The busy-send control is a send
  action: the user setting `busySendMode` (`queue` by default, or
  `sendNow`) selects Enter's mode while the control is shown, and the control
  (with Alt+Enter) sends the current draft with the other mode; it is hidden on
  v1/unknown (a stale busy v1 send-now is accepted as a queue submission). A user Stop of
  the running turn keeps every queued row and next row and pauses them: nothing
  drains (neither next nor queued rows) until the user chooses Send queued
  (next rows first, then the idle-gated queue) or Discard (clears every queued
  and next row), or the store empties; a message sent while paused joins the
  back of the paused FIFO, while Send now still sends without resuming the
  queue. A chat that is still connecting (first start or reconnect) counts as
  busy: a send made then joins the queue and is delivered once the chat is
  ready, never refused as "not ready" (user decision, 2026-12-19); a chat
  waiting for sign-in or in an error state still refuses.
  There is no reordering, and only scheduled rows can be edited (D-74); in the
  standalone app ordering is server-owned so tabs agree; the mode does not
  survive a full server restart, the texts of queued and next rows do, paused
  (D-73). Source: temp/queue-steer-functional-spec.md §12 (stage 2
  decisions), 2026-12-19.*
  *Amended 2026-12-26 (user request): on v2 a queued row can be sent now; it
  overtakes the others, which keep their order. A message into a running turn is
  never called steering before the agent inserted it, and it does not end the
  agent's open reasoning row.*
- **D-22 — Retained work has one owner and explicit recovery.** A draft transfers
  to a chat-owned submission/failed item only at acceptance; failed and
  uncertain sends retain full text/attachments/reason as shared recoverable
  work. Recover/Discard is idempotent, single-winner and establishes the
  destination before consuming the source; a non-empty newer draft requires
  explicit Replace/Append/Cancel. Stopped work is retained explicitly, never
  auto-sent or replayed, and recovery stays bound to the origin chat. Source:
  v1 P2, v1 P5, v2.3 P51.*
- **D-23 — Health observation never actuates.** The inactivity/stall watchdog
  only reports a warnable fact (default 300 s, `0` disables; waits for user
  input do not count); it never cancels, kills, restarts or replays. Crashes
  and recovery are explicit user actions. Source: v1 P8, v2.3 P52.*
- **D-24 — Recovery is explicit and same-chat in both hosts.** A restart or
  crash reconnect retires only the captured generation, reuses current recipe
  and existing consent, restores the session via advertised `session/load` or
  `session/resume` with rollback, and retains transcript, draft, queue and
  failed work. The VSIX and the browser both map `chat/reconnect` to this
  same-chat restore (the VSIX shows the consent card again when the definition
  changed). "Start a new session" requires explicit confirmation and preserves
  the draft until creation succeeds. A reconnect that cannot start the agent,
  or that the agent refuses until the user signs in, never closes the chat: it
  rests in the crashed state or at the sign-in card, and the next launch restores
  the same session. Source: v1 P2, v1 P6, v2.3 P52; amended 2026-12-18
  (`77f9fe40`) for VSIX same-chat reconnect and 2026-12-23 (`60560752`,
  `2b057401`) for failed reconnects.*
- **D-25 — Process ownership and cancellation are tracked and generation-scoped.**
  Owned process trees/groups are terminated through the tracked POSIX/Windows
  bridge with bounded teardown. Cancel targets one captured turn/generation
  exactly once and reports "Cancelling…" until settlement; cancel-turn and
  close-chat are distinct; no speculative ancestor cancellation cascade.
  Source: v1 P2, v1 P4, v2.0 P20, v2.1 P28, v2.3 P40.*

## 4. Interaction model

- **D-26 — Cards are inline, chat-scoped and explicit.** Consent, permission,
  elicitation/URL and recovery/restart confirmations render inline (no global
  modal), require an explicit Send/Confirm/Open/Answer action, settle exactly
  once and never auto-answer. Partial form values are tab-local and invalidated
  on settlement; Escape is scoped so it never cancels another chat. Source:
  v1 P1, v1 P5, v2.0 P20, v2.2 P38, v2.3 P40, v2.3 P43, v2.3 P48.*
- **D-27 — The timeline is host-normalized and contract-pinned.** There is one
  timeline item per user turn, including a plan item whose complete entry list
  is replaced on updates; item timestamps/ids are host-owned and replay
  byte-consistently; metadata boundaries close anonymous text runs; unknown
  content/variants produce visible labelled rows, never silent drops. Source:
  v1 P1, v1 P4, v1 P5, v2.1 P25, v2.1 P27.*
- **D-28 — The reader controls scroll position and read state.** A detached
  reader is never snapped back; pinning applies only near the bottom; a
  deliberate return-to-latest control carries a quiet "New activity below" cue;
  first-unseen placement precedes anchor/bottom; hidden→visible reveal scrolls
  once; read acknowledgements are monotonic, revision-scoped, visibility-gated
  and never clear newer or child content. Source: v1 P4, v1 P6, v2.1 P34,
  v2.2 P37, v2.2 P38, v2.3 P48.*
- **D-29 — The composer explains state from host facts only.** A visible status
  line derives solely from host `ComposerState` (working / waiting for answer /
  cancelling / recovery-blocked), with no timers, percentages or stalls
  inferred; actions stay with the owning recovery card. Source: v2.2 P36.*
- **D-30 — One shared model-picker pattern; controls are explicit and
  host-backed.** Models use one editable, keyboard/ARIA-complete combobox with
  substring filtering, a pinned Current row and explicit empty state; selecting
  reuses the existing optimistic option command and rollback, with no new
  option protocol. Favorites are host-authoritative (workspace-scoped in VSIX,
  persisted per project in the browser). Reasoning/tool visibility toggles are
  view-only and not persisted. Source: v2.1 P33, v2.2 P39, v2.3 P50.*
- **D-31 — Attention and next-input reuse host selection.** Root cards show one
  state and unread dot; overview counts/next-input send an untargeted intent and
  the host selects; reveal never steals focus or changes ownership. Child rows
  roll up attention without conflating levels; idle groups require observed
  whole-subtree idle evidence. Source: v1 P6.3, v1 P7, v1 P8, v2.0 P21,
  v2.0 P22, v2.1 P26, v2.1 P32, v2.2 P38.*
- **D-32 — Compact responsive shell and accessibility are fixed floors.** Chat
  uses a compact native-like layout with bottom-anchored composer and bottom
  status bar; state text never collapses, text-plus-colour always holds, no
  global hotkey collisions; controls remain reachable at narrow widths with no
  page-level horizontal overflow. Source: v1 P4, v1 P6.1, v1 P6.3, v1 P12,
  v2.2 P38.*
- **D-33 — Browser gestures are truthful and never infer success.** URL opening
  happens inside the click gesture and is host-validated before acceptance;
  opened/blocked and accepted/completed are distinct; clipboard failures are
  reported; manual terminal sign-in instructions are never reported as
  success; no prefetch and no prompt replay. Source: v2.3 P43, v2.3 P46,
  research/PARITY-BASELINE.*
- **D-34 — User-facing vocabulary and copy follow the three concepts.**
  "Conversation" is the workflow unit, "session" is agent history/IDs, "agent
  recipe" is configuration. Copy must not imply false capability, local
  transcript recovery or success it cannot prove; host owns all displayed
  strings. Source: v2.2 P38, v2.3 P43, v2.3 P46, v2.3 P55.*

## 5. Subagents

- **D-35 — Children are restricted session nodes of their root, not processes
  or chats.** No child process, no child registry entry and no direct promotion;
  routing is generation-owned by root plus live child session ID, while
  navigation uses a host-minted `childId`. Only cancellation (when the grant
  permits) and request answers are child mutations; host authorization rejects
  everything else. Source: v2.0 P19, v2.0 P20, v2.0 P21, v2.3 P56.*
- **D-36 — Child inspection is restricted, shared and non-inventive.** A child
  view omits forbidden controls, issues zero ACP navigation calls and keeps a
  parent-assignment context; requests reuse the root's interaction machinery
  with policy snapshotted at receipt; unread and attention roll up without
  conflating levels; historical or unavailable children stay labelled read-only
  with no silent redirect. Cost/usage is per session, never summed. Source:
  v2.0 P21, v2.0 P22, v2.0 P23, v2.0 P24, v2.3 P56.*
- **D-37 — Observation never fabricates child state; recovery is
  parent-mediated.** Silence, sibling endings or root completion never infer
  work transitions; unknown states are preserved as unknown; no local child
  transcript store exists; restore is request-only where applicable and
  reconciles by original generation/owner. Advertising `subagents` waits for
  the complete contract. Source: v2.0 P19, v2.0 P23, v2.0 P24, v2.3 P56.*

## 6. Files, diffs, uploads and history

- **D-38 — Project file browsing is contained and read-only.** The containment
  root is the saved project's canonical directory, verified at use including
  symlink targets; clients send only relative paths/bounded ids; files render as
  inert text. Tab-local navigation hints are revalidated on restore; there is no
  editing, save, rename, delete, watch, search, syntax highlighting or
  project-tree Attach. Source: v2.3 P53.*
- **D-39 — Captured diffs and tool details come from a host store, never disk.**
  Captured bodies are bounded host-owned opaque tokens; the host re-reads the
  live stored item at dispatch and never substitutes current disk contents;
  truncated content is visibly marked and partial copy disabled; raw detail is
  host-escaped and capped. Source: v2.3 P54.* The token-based diff viewer was
  removed on 2026-12-26: the diff is drawn in the tool row from the item itself,
  and tokens remain for copying raw input and output.
- **D-40 — Files, images, audio and pasted bytes are host-owned and validated.**
  Hosts own file access, byte/base64 storage, magic-byte sniffing, size/cost
  caps and prompt construction; rejected items are labelled visibly, never
  silently dropped. Browser uploads use host-minted opaque handles following the
  single-owner chain; URI-only file-manager paste is refused (picker
  alternative), unrepresentable sends refuse whole and preserve the draft;
  there is no cross-restart byte durability and no new byte LRU/TTL. Source:
  v1 P9, v1 P9.1, v1.1 P14, v1.1 P15, v2.3 P40, v2.3 P55.*
- **D-41 — History is metadata-only and reopening is explicit.** Versioned
  per-project documents store session metadata, capabilities and options, never
  transcripts or message content. Discovery starts only on expansion with
  consent; agent-listed history is exclusive when available, local metadata is a
  fallback and prunes only after a complete error-free canonical-folder sweep;
  Forget affects local metadata only (deleting at the agent: D-86). Reopening reuses a live owner (never a
  second process), uses advertised load/resume, and restart restores approved
  metadata only — never sessions, drafts, queues, bytes or automatic actions.
  Source: v2.3 P41, v2.3 P57.*

## 7. Verification and delivery

- **D-42 — Evidence layers are fixed.** Pure host-neutral modules and shared
  fake-DOM tests prove structure; SDK mock agents prove protocol, races and
  leaks; real server + real Chromium Playwright suites prove browser behaviour;
  installed-VSIX and real-agent checks remain manual evidence. No suite fakes
  what another layer is responsible for. Source: v1 P1, v1 P6.2, v1 P10,
  v2.3 REQ, research/SUMMARY, research/PITFALLS.*
- **D-43 — Unperformed evidence stays visibly pending.** A pending manual,
  platform or external check is never closed by an automated pass; capability
  flips wait for their named contract gates; evidence carries revision and
  artifact identity. Source: PROJECT, v2.3 P24, v2.3 P56, v2.3 P57,
  v2.3 REQ, RETROSPECTIVE.*
- **D-44 — Test hygiene is part of the contract.** Never add Mocha `--exit`; a
  leaked child makes the owning test fail and must be killed if later setup
  throws; renderer tests use the shared fake-DOM harness; soak budgets are
  frozen (a miss fails, it is not renegotiated). Source: v1 P10, v2.3 P49.1,
  research/PITFALLS.*
- **D-45 — Delivery proceeds by bounded outcome slices with a parity floor.**
  Extract shared modules only with their first consuming workflow; keep
  behaviour-preserving refactors separate from semantic changes; prove behaviour
  across both hosts through their adapters; every phase keeps the continuing
  gates (typecheck, unit, package freshness, boundary checks, affected
  real-browser/process-ownership and VSIX smoke evidence). Source: v2.3 REQ,
  v2.3 P40, research/SUMMARY, RETROSPECTIVE.*

## 8. Terminal client

Decided 2026-12-23. Specification: `docs/TUI.md`.

- **D-50 — The terminal client is a client of the standalone server, not a
  third host.** It starts no agents and stores no chats; one client is one
  "tab" for the server. A browser and terminal clients share the same live
  chats. This leaves D-04's two hosts unchanged. *(Why: one owner for agents
  and state; a second owner would need its own persistence, consent and
  recovery.) Source: 2026-12-23 terminal client plan.*
- **D-51 — Terminal client in TypeScript on pi-tui, exactly pinned.**
  Considered and not chosen: Ink, OpenTUI (needs Bun) and Ratatui (Rust). Only
  `src/tui/` imports pi-tui, and only the alternate screen is used. *(Why: Node
  only, and connection, chat model and formatting are reused from the web app
  instead of written again; a chat list beside a transcript needs a fixed
  viewport.) Source: 2026-12-23 terminal client plan.*
- **D-52 — Shared browser and terminal logic lives in `src/client/`.**
  Connection, frame order, receipts, submission and the chat model have no DOM,
  `vscode`, Node or pi-tui imports and get platform pieces as ports. *(Why: the
  code reuse rule; two copies of reconnect and receipt handling would drift.)
  Source: 2026-12-23 terminal client plan.*
- **D-53 — Without a target the client joins the running server, else starts
  its own.** It never starts a second server beside one that exists but does
  not answer. It stops only a server that it started, warns when chats still
  run, and that server cannot outlive it. *(Why: works without setup, and two
  servers on one state root overwrite each other's chats.) Source: 2026-12-23
  terminal client plan.*
- **D-54 — Same-user sign-in by a key file.** `server.json` in the state root
  (mode `0600`) holds the address and a random key; both sides prove that they
  know the key and neither sends it. For other servers: password first, or a
  login link, which is refused as a process argument. *(Why: no login where the
  user already owns the state files, without exposing a credential to other
  users or to a process that took over the port.) Source: 2026-12-23 terminal
  client plan.*
- **D-55 — Remote text reaches the terminal only through one sanitizer.**
  Escape sequences, control and reordering characters are removed; in commands,
  addresses and permission requests they are written out instead. Hidden lines
  of a request are counted, never dropped silently. *(Why: agent output could
  otherwise write the clipboard or repaint a permission prompt.) Source:
  2026-12-23 terminal client plan.*
- **D-56 — A new question in the terminal never takes the keyboard.** `Tab`
  goes to it, and it ignores `Enter` and clicks for 0.4 s after it appears.
  *(Why: a key meant for the message box must not approve a command.) Source:
  2026-12-23 terminal client plan.*
- **D-57 — Function keys first; everything else in one menu; mouse optional.**
  Keys are defined in one table and are not configurable. *(Why: zellij and
  tmux setups take many `Ctrl` and `Alt` keys.) Source: 2026-12-23 terminal
  client plan.*
- **D-58 — Unsent text of ended chats is saved on the client's computer.**
  `tui-unsent.json`, mode `0600`, the newest 50 texts, removed by a reset.
  *(Why: server-side drafts belong to one connection and end with it.) Source:
  2026-12-23 terminal client plan.* Since D-73 the client's own server saves
  the drafts of open chats; the client keeps no second copy of those.
- **D-59 — Terminal client scope: own tarball with the server, HTTP only.** Settings, agent definitions, diagnostics, appearance, tab duplication
  and the command palette stay in the web app. (Agent definitions came later, see
  D-80; the shared server settings came later, see D-99.) The client reports only chat
  counts to the terminal (OSC 7501); clipboard access through the terminal (OSC
  5522) came later, see D-68. *(Why: cover daily chat work first; test only what is
  claimed.) Source: 2026-12-23 terminal client plan.* The original limit to
  Linux is dropped: one tarball for every platform, tested on Linux only.
  *(User decision 2026-12-23.)* The own tarball is gone since D-105.
- **D-60 — The terminal client docks an Agents pane above the chat list.** Like
  the VS Code side bar: agents, their saved sessions and "New chat". Shown by
  default; `F8` hides it. Its borders drag with the mouse. Visibility and sizes
  are kept on the client's computer (`tui-view.json`), not on the server,
  because they depend on the terminal. *(User decision 2026-12-23.)*
- **D-61 — Display modes of the terminal client count for all its chats.** The
  modes and their meaning are the web app's (`src/wire/displayModes.ts`), but
  the web app keeps a choice per chat and scope. One choice is enough where
  `F6` and a click change what is open right now. It is kept in
  `tui-view.json`. *(2026-12-23.)*
- **D-62 — "Review changes" shows what tools reported, not a Git diff.** One
  page per chat in all three clients, from one module
  (`src/presentation/changeReview.ts`). It lists the diffs of the transcript's
  tools by file and leaves out failed tools. Changes made by shell commands or
  subagents are missing, and the page says so. A Git diff would include them,
  but also the user's own edits, and needs a repository. *(User decision
  2026-12-23.)*
- **D-63 — Sent messages are saved for a search, on by default.** One list per
  project, shared by its clients, at most 300 texts. `promptHistory: off` stops
  it and removes the saved ones. *(Why: the search is of no use unless earlier
  messages are there; the texts can hold secrets, so the off switch deletes.)
  Source: user request 2026-12-23.*
- **D-64 — A pin belongs to the session, not to a client.** It is kept in the
  session history and survives the history's limit. *Source: user request
  2026-12-23.*
- **D-65 — Notifications: on in the terminal, opt-in in browser and VS Code.**
  The terminal sends a bell and a sentence without titles, and only in the
  background. *(Why: a browser needs a permission, and VS Code shows its own
  attention marks.) Source: user request 2026-12-23.*
- **D-66 — Only the terminal client reopens the last project and chat.** The web
  app already restores its tab, and a VS Code window is bound to its folder.
  *Source: user request 2026-12-23.*
- **D-67 — Keys and colours of the terminal client are a hand-written file.**
  `tui-settings.json` in the state root; bad entries are named and skipped, and
  the reset keeps it. *(Why: the user wrote it; the client did not.) Source: user
  request 2026-12-23.*
- **D-68 — Without a local desktop, the clipboard image comes from the terminal
  (OSC 5522).** Asked only on `Ctrl+V` or the menu entry, for a PNG. The paste
  mode of the protocol stays off and copying stays OSC 52. *(Why: it works over
  SSH; the paste mode would change every text paste.) Source: user request
  2026-12-23.*
- **D-69 — Your messages in the open chat are a list, on `Alt+J` in every
  client.** It reads the rows on the screen, so it asks the server nothing. The
  keys for the previous and next message stay as they were. *Source: user
  request 2026-12-24.*
- **D-70 — The line after a finished turn is derived, not a transcript row.**
  Clients count the tools from the rows; the host adds only the time, on the
  turn's last row. No count of changed files: tools do not report what commands
  and subagents change, and the disk does not say who changed a file. Replayed history has no time. Text alone gets the line
  from 30 seconds on. *(Why: a row would count as unread, move fork points and be
  exported.) Source: user request 2026-12-24.*
- **D-71 — One table holds the keys of the chat and the web app.** Handlers match
  from `src/webview/shortcuts.ts`, and the list behind `?` is written from it.
  Usual keys of lists and menus (arrows, Home, End) are not in it. VS Code has no
  such list: its few chat keys are in the tooltips of the View menu. *Source:
  user request 2026-12-24.*
- **D-73 — Drafts and queues survive a restart, as text, and never send
  themselves.** This reverses parts of D-19, D-47 and the "No automatic
  continuity" non-goal; no agent starts and no prompt is sent by itself after a
  restart. A session's draft goes into the message box when the session is
  opened again, never over a text there, and its queue comes back paused. Texts
  of a chat that never got a session are offered in the next new chat of the
  same agent and directory. Attachments are not saved; a row says how many are
  missing. A prompt leaves the saved copy before the agent gets it, so a crash
  can lose one but never send one twice. Kept in the state root (`0600`) or in
  VS Code's workspace storage, never in the repository or a log. `keepUnsent`
  is on by default; `off` removes what is saved. *(Why: the texts can hold
  secrets, so as with D-63 the off switch deletes.) Source: user request
  2026-12-24.*
- **D-74 — "Send later" needs a running host and an open chat, and says so.**
  The client sends an absolute instant and the host's clock decides. A scheduled
  row does not hold up the queue; when due it is sent to an idle chat, and joins
  the queue of a busy or paused one. Closing the chat discards it like a queued
  row. *(Why: a scheduler that starts agents would break the rule that only the
  user starts one.) Source: user request 2026-12-24.*
- **D-75 — A scheduled message the host could not send in time is held.** After a
  restart always, and when it is more than 15 minutes late, for example because
  the computer slept. The row says why and waits for "Send now" or a new time.
  *(Why: a message written for one moment can be wrong hours later.) Source: user
  request 2026-12-24.*
- **D-76 — "Always allow" rules compare exact data and ask when in doubt.** Two
  kinds only: reads and searches whose files are all inside the project, and one
  exact command. No prefixes, wildcards, normalising or trimming; titles and
  descriptions never count; every raw input field but `description` and `timeout`
  is part of the rule. The offer and the check are one function over the frame as
  the agent sent it, because the SDK drops fields and locations it does not know.
  A match gives the agent's one `allow_once` answer, never `allow_always`.
  *(Why: a rule that matches too much is far worse than one that matches too
  little.) Source: user request 2026-12-24.*
- **D-77 — Rules are the user's, visible and outside the repository.** Only a
  confirmed action on a permission card makes one, after it showed in full what it
  covers. A rule is bound to the project and to the agent definition as consent
  is; a changed definition ends it. Rules are listed with Remove, go with Reset,
  and a list that cannot be read means no rules. They are no sandbox: the agent
  runs as the user and reports the command and the files itself. *(Why: a
  repository must not be able to grant itself permissions.) Source: user request
  2026-12-24.*

- **D-78 — The terminal client's server outlives it only on request.** Amends
  D-53: a menu entry releases it; a crash or a kill still stops it. A joined
  server is stopped by a signal to the process that just proved the key, not by
  an HTTP route, so a browser session cannot do it. *(Why: chats go on in the
  browser, and no server stays by accident.) Source: user request 2026-12-24.*
- **D-79 — The client shows a sign-in link and does not open the browser.** Other
  users can read process arguments, and the server refuses page loads from
  another site or a file. *Source: user decision 2026-12-24.*
- **D-80 — The terminal client manages agent definitions.** It adds, edits and
  removes them with the rules and words of the web app, which both take from
  `src/presentation/agentManagement.ts`. Hidden options and raw JSON stay in the
  web app: they are rarely needed. *Source: user decision 2026-12-24.*
- **D-81 — "Find in this chat" searches folded parts, on `Alt+K` in every
  client.** One rule (`src/presentation/findInChat.ts`) says which rows hold a
  text. The browser's `Ctrl+F` stays the browser's. The web app and VS Code go
  from row to row and unfold one at a time; the terminal keeps pi-tui's search
  box, which reads drawn lines, and unfolds all matching rows while it is open.
  Rows a display mode hides stay hidden. *(Why: most text of a chat is in folded
  tools, which neither search could see.) Source: user request 2026-12-25.*
- **D-82 — "This chat" stands beside the conversation in the terminal and the
  web app, with context, plan, running work and queued messages only.** `src/client/chatSidebar.ts`
  works out the content from the chat feed and the chat's card; each client only
  draws it. The web app shares the right column between it and Files, never a
  fourth column; since 2026-12-27 it opens by default with the first conversation
  on a wide window while the conversation keeps at least 560 px beside it, and
  otherwise stays closed until the user opens it. The terminal shows it unasked
  only while there is something to follow. No list of edited
  files: without git it would miss what commands changed. (Since D-104 git
  gives one.) No MCP servers, which
  agents do not report, and no language servers. VS Code has its own places for
  this. Since 2026-12-27 it lists the messages that wait, and then the area
  above the message box does not; the buttons stand in the sidebar in both.
  Offers and messages on their way to the agent stay above the message box. *(Why: plan and background work scroll away or hide in menus.) Source:
  user decisions 2026-12-25.*
- **D-83 — An on/off session option is a list of On and Off inside the client.**
  `src/domain/acpProjection.ts` gives it the values `"true"` and `"false"` and a
  mark; only the ACP peers turn them into booleans, on v1 and v2. Views draw it
  as a checkbox or switch. *(Why: checks, optimistic picks, picks before the
  session and the saved snapshot stay one path.) Source: user request
  2026-12-25.*
- **D-84 — One list of actions for a conversation in every client.**
  `src/agentOverview/cardActions.ts` gives the order, the labels and what is
  permitted, for the `…` menu of the web app and VS Code and for the terminal
  client's context menu. The latter opens with a right click or `Alt+M`. *(Why:
  the same words everywhere, and some terminals keep the right button.) Source:
  user request 2026-12-25.*
- **D-85 — A theme of the terminal client changes the terminal's own colours.**
  `src/presentation/themes.ts` holds the palettes for every client. The terminal
  is asked for the background and text colour (OSC 10, 11) and then which ones it
  has; when they are not the theme's, its own colours stay. *(Why: no cell needs
  painting, and light text colours never land on a dark background.) Source: user
  request 2026-12-25.*

- **D-86 — Deleting a session at the agent asks twice.** Two questions with
  different words, "keep" selected or in the place of the last click; only the
  second answer sends anything. Not offered while a chat here has the session
  open. An agent that does not answer leaves the result "not confirmed", never
  "deleted" or "failed". *(Why: it cannot be undone, and Forget looks similar.)
  Source: user request 2026-12-25.*
- **D-87 — A chat goes on after a usage limit only when the user says so,** by a
  click or in advance for one chat: only short limits (reset within 24 hours), or
  any. Off by default, no default for all chats, and gone when the chat closes;
  after three limits in a row it asks again. Only
  the error code `-32003` counts, never its text. The offer becomes a scheduled
  row (D-74, D-75), so it can be seen, edited and cancelled, and the queue waits
  until then. On v1 the error ends the turn like a stop reason, because v1 has
  one answer for the whole turn. *(Why: work nobody watches spends the new
  window.) Source: user requests 2026-12-26 and 2026-12-27.*

- **D-88 — One server per state directory.** The second one refuses to start.
  *(Why: each server writes whole documents from memory, so two of them undo each
  other's changes, a withdrawn consent included.) Source: user decision 2026-12-26.*
- **D-89 — A consent that cannot be saved is withdrawn, in every host.** *(Why:
  one rule; a consent that ends with the process is not what the user agreed to.)
  Source: user decision 2026-12-26.*
- **D-90 — Usage limits are shown as the agent reports them** (`quota/status`),
  in the sidebar below the context. Nothing is worked out or read from texts. A
  limit without a value is left out, and an agent without the capability shows
  nothing. One warning in the chat for each limit and window. *(Why: the numbers
  belong to the account, and a wrong one is worse than none.) Source: user
  request 2026-12-27.*
- **D-91 — A question form shows the title and the description of each field,
  without a rule for single agents.** Some agents put the question into the one,
  some into the other. Several questions get a page each, sent and declined
  together. *Source: user request 2026-12-27.*
- **D-92 — The terminal is told `blocked` only for an open question, permission
  request or sign-in.** An agent's word that it waits is not enough. The end of a
  turn is `done`, or `error`, until the user is back, without a bell. *(Why:
  terminals call the user for `blocked` and for a bell.) Source: user decision
  2026-12-27.*
- **D-93 — A request ends with the work that asked it, when that is certain.**
  The end of an ACP v1 turn cancels what the main chat asked during it. On v2, and
  for every subagent, idle alone proves nothing, because background work may still
  wait: a request ends only when its session said `requires_action`, went idle
  without running again, and had asked exactly one thing since its work began. A
  website to open is never ended this way. *(Why: an agent that forgets to
  withdraw a request left the chat waiting for ever; a wrong cancel would refuse
  work that goes on.) Source: user decision 2026-12-29.*

- **D-94 — One catalog of command names and shared UI terms; the entity is chat, and the surface owns the ellipsis.** `src/presentation/commandCopy.ts` is the only place where command names and shared terms and their labels, tooltips, accessible names, questions, confirm and cancel buttons, progress texts and panel titles are written. `src/messages/catalog/` keeps notifications, errors and recovery sentences and quotes command names from the catalog; one-off hints stay beside their code. The entity is **chat** in labels and help texts, a child is a **subagent**, **agent** is the process, definition or account, and **session** is the agent-side persisted session; "conversation" stays only for the content. Catalog strings contain no `…` except progress text: a surface appends it with `withEllipsis` only when the command needs a value, choice or confirmation first, never for a command that opens a page or panel or for confirm buttons, accessible names, placeholders or titles. Sentence case everywhere except the VS Code palette, whose static Title Case titles live in `package.json` under `"category": "Schaltpult"` and are checked against the catalog; `test/commandLiteralCopy.test.ts` rejects copies of catalog strings, also templates and copies in different capitalisation, in `src/` and in the generator scripts. An accessible name contains the visible label. *(Why: the same command had different names in the web app, VS Code and the terminal, and baked ellipses and copied strings drifted.) Source: user request 2026-12-29.*

- **D-95 — The sections of "This chat" fold individually, and a folded Queued section returns its messages above the message box.** Context, Plan usage, Queued, Plan and Running each keep a heading with their fact; while folded, the heading also carries its warning ("Nearly full", a limit warning, "Held", "Needs input") because the body is gone. `src/client/folds.ts` stores the folded ids as a plain set: `context`, `quota`, `queue`, `plan`, `running` (and `agents`, `chats` for the left panes); an absent id is expanded, corrupt storage folds nothing. Headings come once from `src/client/chatSidebar.ts` for both clients. The web app keeps the set in one localStorage key (`schaltpult.folds`) and reads it again before each write so another tab keeps its folds; the terminal keeps it in `tui-view.json` and leaves the field out when empty. A folded Queued section still has waiting messages, so they are shown above the message box again with their buttons, never twice: a folded section must not make a message unreachable. In the terminal each heading is an entry (▾/▸) reached with `Up`/`Down`; `Enter` or a click toggles it, and the Plan heading now only toggles while its body lines still open the plan. *(Why: long chats push the parts the user still wants out of sight, and a folded section must not hide work that waits for them.) Source: user request 2026-12-29.*

- **D-96 — Quiet tree-row disclosures fold the left panes too, in both clients; the narrow overlays and drawers keep their panes open.** What can be folded is the sections of "This chat" (Context, Plan usage, Queued, Plan, Running) and the left panes: **Agents** and **Chats/Running agents** (`agents` and `chats` in `src/client/folds.ts`, sharing the one stored set with the sections). In the web app, a heading is a borderless native button inside its `h3`/`h2` whose whole row is the hit area: small muted chevron on the left (rotated with the expanded state), semibold label, right-aligned fact, amber warning only while folded, subtle row tint on hover and an inset focus-visible ring; the accessible name is exactly the section label, not the fact or warning. The left-pane headings keep the `.region-head` height, typography and hairline with no new background band; Filter and New stay beside the toggles and work while a pane is folded, and the `#shell-rail` grid gives each fold state its own row template so a hidden split never moves a pane, with the stored `agentsHeight` untouched so unfolding restores the previous split. While a pane's filter is open the pane shows its rows; the saved fold does not change, and closing the filter restores it (D-102). In the terminal, a left-pane heading is a separate focus position above the `ListView` rows (never a row, so filtering, paging and selection stay row-only), reached with `Up` from the first row and toggled with `Enter` or a click; typing in a folded Agents pane unfolds it and then filters, with an existing filter kept through folding; `F8` still hides the whole Agents pane including its heading while keeping its fold; a folded pane is one line, the other pane takes the freed height, the border between them is hidden, and the stored `agentsHeight` is kept. In the narrow web drawer the folds of Agents and Running agents are ignored and no toggle is shown, so opening "Running agents" never shows only a heading; in the terminal narrow Chats overlay the `chats` fold is ignored with no toggle likewise, while sections in the narrow "This chat" overlay stay foldable. A folded Queued section still lists its waiting messages above the message box with their buttons, never twice, so folding cannot make waiting work unreachable and the terminal's Plan heading only toggles while its body lines still open the plan. *(Why: the quiet disclosure reads as part of the heading rather than a boxed button, and narrow drawers have no second pane to give space to while folding could hide the content the drawer was opened for.) Source: user request 2026-12-29.*

- **D-97 — Node is the main runtime; Bun is supported for the server and the terminal client through the packaged launchers.** `bin/schaltpult-tui` and `bin/schaltpult-web` take Node, or Bun when Node is not installed; the `-node` and `-bun` variants take only that runtime (since D-105 the options `--node` and `--bun`). Under Bun they pass `--no-env-file --config=/dev/null`, and the terminal client starts its own server with the same flags (`src/util/runtime.ts`). Raw `bun …/main.js` commands are not documented. Builds, packaging, the typecheck, the browser suites and the VS Code extension stay on Node; the Bun CI job runs `test:unit:bun`. *(Why: Bun loads `bunfig.toml`, whose `preload` runs code, and `.env` from the current directory before our code starts, and that directory can be an untrusted project; the extension never runs on Bun.) Source: user request 2026-12-30.*

- **D-98 — The unread mark of chats of other projects comes from the project feed, backed by one read state per project.** The feed carries one `unread` flag per live chat and listed active subagent; it still carries no transcript, prompt, draft or message content, and publishes only when a flag flips, not for streamed chunks. Every project runtime owns a shared read state (`createSharedReadStates`, using the same `createReadStates` rules as the per-tab model, runtime-local): appends mark unseen; an acknowledged read, opening, writing in the chat or **Mark all read** in any connection of that project updates it too, so the mark clears in another client or tab as well, while the open project's own per-tab read state stays as it was. **Mark as unread** and **Mark all read** keep their open-project scope and update that shared state, so what they change stays in step with what is shown; **Mark all read** never clears another project's chats. Finished chats leave the feed and keep no lasting mark (X-11). *(Why: chats of other projects never showed unseen output; the feed had left read state out on purpose.) Source: user request 2026-12-30.*

- **D-99 — The terminal client edits the shared server settings on one menu page, with the web app's logic.** **Server settings** in the terminal menu lists the six shared settings (send while busy, permission approval, inactivity warning, saved messages, unsent messages, log level), one row each showing the value the selected scope stores, the effective value and the layer it comes from. A **Scope** row switches between global and this project (this project by default); log level stays global only. Enter opens one setting to change it or remove the selected scope's stored value (which restores inheritance; never a write of 0). Both the web app and the terminal client use the same keys, frames (`settings/management`, `settings/effective`, `settings/saved`, `settings/removed`, `settings/rejected`), save/remove commands with the stored revision, and the shared edit, validation, conflict and broadcast handling in `src/client/settingsEdits.ts`; the old terminal message-saving toggles are replaced by the **Saved messages** and **Unsent messages** rows. Invalid values and refused or offline saves stay in the dialog with the reason and keep the typed input; Cancel or Escape drops typed text without a draft or changed notice, and unchanged text compares with the value the dialog opened with. A server-refused save keeps the draft: a stale answer names the current value and offers **Apply mine with current revision** or **Use current**, and a page without a conflict offers **Discard unsaved value**. Saves send the revision the dialog opened with, so a broadcast or a reconnect while it is open ends in the normal stale conflict instead of overwriting; an already unsaved draft survives a broadcast with **Use current**. The Saved messages and Unsent messages pages say saved messages, drafts and queued messages can contain secrets; another client's change is never overwritten. A new setting enters both clients from its catalog key and `SETTINGS_META` entry (required `section`, optional terminal `notice`); the shared `SETTINGS_ORDER` and both pages' rows derive from them, with no key list in either client. *(Why: the terminal showed only the two message-saving toggles and changing the other settings needed the web app or a hand-edited file; one shared controller keeps both clients from drifting.) Source: user request 2026-12-30.*
- **D-100 — The "Since you left" summary is one line at the first-unseen mark, derived from the rows and the open requests already pushed; a "Back to last seen" link returns to that place from further down.** The summary counts finished turns, failed tools, and the open questions and permission requests as they are now (an answered request is not open); zero counts are left out, and when nothing is countable the existing new-text line stays. A tool row makes a turn active, so a finished turn whose unseen part has only tool rows counts too; a tool with a reported diff adds nothing about files. It gives no count of changed files: tool calls do not report file changes reliably, because commands and subagents change files too and without git nobody knows what changed. One shared module (`src/presentation/awaySummary.ts`) words it for the web app, VS Code and the terminal client, and each host draws it at its existing new-text line: the server read state's first-unseen snapshot for the web app, the window's unread marker for VS Code, and the client's own unread line for the terminal. A view without a new-text line (a subagent transcript or a mount without one) gets no summary. The line is not stored, sends nothing to the agent and moves neither the scroll position nor focus; it is never a live region and goes away with the new-text line. When the first unseen place is above the view — including at the end after long unseen output — a quiet **Back to last seen** link returns to it, with the new-text line above the row while that marker is still there; the rule, when the link is shown and what it leads to, lives in `src/presentation/backToLastSeen.ts` and each view supplies its geometry (the webview and VS Code mount it beside Jump to latest, the terminal as a bottom line only when there is room and in the chat menu beside previous message). The client remembers only the row per chat, in memory, never stored or sent, so the link survives the new-text line being acknowledged; using it marks nothing read or unread by itself. It goes away when the place comes into view (by the link or scrolling), a message is sent in this chat, the chat is left or the row no longer exists; new output while present does not bring it back, and a new first-unseen row after being away again does. A hidden or folded remembered row leads to the nearest shown row as the marker does; no link is shown when nothing unseen arrived or when the unseen text fits in the view, and after using it Jump to latest returns to the end and following new output stays off until then. *(Why: answer what happened while away from facts the client already has, without a model call, a second read-state mechanism or a new transcript row, and let the reader return to where they last read after going to the end; a file count would claim more than is known.) Source: user request 2026-12-30; no file count: user decision 2026-12-30; Back to last seen: user request 2026-12-30.*

- **D-101 — "Continue with…" opens a new chat with another agent of the project and puts the chat, whole or only its last 20 messages, into that chat's message box; nothing is sent by itself.** The command name is **Continue with** (surfaces add the ellipsis as a choice follows) and the page title is **Continue with another agent**. The agent list excludes the source chat's agent; the same project and working directory are kept. The text is built once in `src/presentation/continueWith.ts` from the **Save as Markdown** body and heading: both sides' messages, plans, notices and one line per tool, with tool input and output, reasoning, logs and compaction summaries left out; the page or dialog says so and says that sending gives the conversation to the chosen agent and its provider. "Last 20 messages" keeps the newest 20 user/agent messages and says so in the text. The text is capped at 90,000 characters, derived from the 100,000-character draft cap minus 10,000 characters of room to write; when longer, its beginning is left out, the text carries the cut note, and the new chat gets a warning row (`continue.cut`), with the limit formatted the same in both. The conversation joins any text already in the new chat's message box by one shared rule (`joinContinueDraft` in `src/domain/continueWith.ts`): conversation first, one empty line, then the user's text, with the caret kept in that text (at its end when there was none) and attachments kept; the `"continue"` draft frame carries the conversation alone and the webview or terminal joins it with its local text and reports the joined draft like any edit. When together they exceed the 100,000-character limit, the user's text stays unchanged, the conversation is not inserted, and the new chat says why (`continue.draft-exists`, with the limit as a parameter): a warning row in the web app and VS Code, a tell notice in the terminal. The original chat stays open and unchanged. The new chat uses the normal consent flow: the pending consent carries the source chat and text across accept, decline and reconnect; declining or a failed start returns to the source chat, and a failed start raises `continue.failed` on the source chat (`continue.no-messages`, `continue.same-agent` and the missing-agent notice cover refused plans). The rules, text and join live in `src/domain/continueWith.ts`, `src/presentation/continueWith.ts` and `src/application/continueWith.ts`; the web app and VS Code share the overlay panel (`src/webview/continueWithPanel.ts`) and the View menu action, VS Code starts through `panelChatStart` and its chat handler family, the server handles `chat/continue-options` and `chat/continue-with` in the composer family, and the terminal uses the same text with a chat menu page. `continue-options` is a new host answer frame carrying the other agents' names and display names; `draft-recovered` gains the source `"continue"` carrying the conversation alone. *(Why: carry a conversation to another agent without copy/paste or auto-sending, keep one formatting and limit for every client, leave room to write beside the conversation, and never risk a user's draft or original chat.) Source: user request 2026-12-30; open choices (last 20 messages, limit the draft cap minus 10,000 characters with the beginning left out, join before typed text and keep it on overflow) decided to fit the existing draft cap and DECISION-LOG consent and draft rules; review follow-up 2026-12-30.*
- **D-102 — Agents and Chats have one filter in the web app: a funnel in the heading shows the box, and the rows are hidden in place.** The former chat search with its own result rows is gone. The box stays while it has words, so a shortened list never looks like all of it; typing on a row opens it. The VS Code Agents view keeps its box always visible. *(Why: found rows keep their menus and folds, and the button saves a line in each pane; the magnifier already means the command palette.) Source: user request 2026-12-30.*

- **D-103 — Git runs on the server, only to read, and only where the user has approved an agent.** For the counts in the header and "Uncommitted changes" (web app and terminal; VS Code has Source Control). It is the installed git on the real repository, as VS Code does it: an approved agent can already run programs as the user, so filters of the repository may run; its fsmonitor may not. `git diff` is not used, because it can write the index; the committed version comes from `git cat-file` and is compared in Schaltpult. Without git, or when it fails, the branch stays and no number is guessed. "Review changes" keeps showing what tools reported (D-62): git cannot tell the agent's edits from the user's. *(User decision 2026-12-30.)*

- **D-104 — "This chat" ends with the uncommitted changes of the project.** This replaces "No list of edited files" of D-82, whose reason was that there was no git. At most ten files, worked out from the status the header already asks for, without line counts, because those need every file read; choosing one opens "Uncommitted changes" at it. The section says that it is about the whole project, since two chats of a project show the same list. Without changes the heading stays and says "none", unlike the other sections: that is an answer, and a missing section would look like missing git; when git could not read the project it says "not available". It does not make the terminal's pane come by itself: most projects have changes nearly always. *(User request 2026-12-30.)*

- **D-105 — One standalone package for the web app and the terminal client: `schaltpult-standalone-<version>.tar.gz`, with two commands.** `bin/schaltpult-web` and `bin/schaltpult-tui` take `--node` or `--bun`, which replace the `-node` and `-bun` launchers of D-97; a chosen runtime that is missing is an error, never a switch to the other. The old packages and commands went in the same release, without a transition. `npm run build:standalone` replaces `build:tui` and builds the web app too, because the client's server serves it; `build:webapp` stays as the shorter build for the browser tests. *(Why: the terminal client's tarball held all of the other one already. Not plain `schaltpult-<version>.tar.gz`: GitHub gives the source code of a release that name.) Source: user decisions 2026-12-30.*

- **D-106 — A running server sends the web app it was started with, and clients compare builds.** `main.js` is read once at the start. The server names its build on every response (`x-schaltpult-build`, a hash of `src/` and the locked dependencies), and a page or terminal client of another build shows one message that can be dismissed. A side without an id is not compared. *(Why: a build replaced the web app below a running server, and the two did not match.) Source: user request 2026-12-31.*

- **D-107 — "Uncommitted changes" includes the linked worktrees of the repository.** Agents work there and usually commit, so each is compared with the commit where it left the project's branch: commits and uncommitted changes make one list of files. Found with `git worktree list`, read with commands that write nothing (D-103). A listed folder is read only when git says that it belongs to the same repository; it can lie outside the project's directory. Clones are left out: git does not know them, and any folder with a repository could be one. A worktree without a difference is not shown. The counts in the header stay those of the project. *(User request 2026-12-31.)*

- **D-108 — A chat works in a worktree because its message says so; the chat stays in the project.** The page **Worktrees** (web app and terminal) makes `.worktrees/<branch>` inside the project's directory, puts the instructions into the message box and names a chat without messages after the branch. *(Why: it is the same for every agent. An agent whose sandbox is its directory, such as nobs, can use git only when the repository is in there too; started in the worktree itself, every git command fails. History, consent and permission rules stay those of the project.)* The price: only the instructions keep the agent in the worktree, and the page says so. This widens D-103 by two commands that write, `git worktree add` and `git worktree remove`, only when the user asks and never with force. Removing keeps the branch, and a worktree without a branch is not removed, because its commits could be lost. `.worktrees` ignores itself with a `.gitignore` of its own. There is no merge button: the user or the agent merges. *(User request 2026-12-31.)*

- **D-109 — A reverse proxy is named by its public address; `X-Forwarded-*` is not read.** `publicOrigin` in `auth.json` (`--set-auth --public-origin https://…`) admits exactly that `Host` with that `https` `Origin`, on every bind, and closes the port-only `Host` match of a network bind. Forwarded headers can be sent by any client, also by a page that uses DNS rebinding, so they would need a list of trusted proxies. Cost: behind a proxy all clients share one sign-in delay. `publicOrigin` can be a list, because one machine can have a name at home and another address in a VPN; `Host` and `Origin` must name the same entry. There is no "accept every origin": the `Origin` check is what keeps another port or subdomain of the same site, which gets the `SameSite` cookie, from driving the agents. *(User decision 2026-12-31; list: user request 2027-01-01.)*

- **D-110 — A web page without a place of its own opens the project opened last, on any client, and its latest live chat.** Before, a new tab, a phone or a restarted server showed the list of projects with a hint, and reopening was explicit. The terminal client goes on where it was, so the two showed different projects on one server. Only a project is opened, as by a click: no agent starts, no session is reopened and consent stays as it was. `/?choose` begins with the list. *(User decision 2026-12-31.)*
- **D-111 — The left pane of the web app can be hidden as a whole, and showing it pushes the chat.** It never lies over the chat, and no strip of icons stays: the pane has a ✕, and while it is hidden the chat has a button left of its title, and the bell counts what waits. The choice belongs to the browser (`localStorage`), as a tablet and a desk want different ones. Phones keep their tabs. *(User decision 2026-12-31.)*
- **D-112 — Each sign-in can be seen and ended, and each server has its own cookie name.** "Signed-in devices" is the last part of the web app's settings and a page of the terminal menu; both use one client module and one set of words. A device is what it says it is (`User-Agent`); no network address is shown, because behind a proxy all are the same. Ending a sign-in closes its sockets and voids the links it made. The sign-in of the terminal clients on the server's computer has no **Sign out**: they come back by their key file. A browser that signs in again keeps its entry and gets a new secret. This changes "no logout button" of D-46: one device, also your own, can be signed out; there is still no button for all. The cookie name comes from the computer's name and the state directory, because one server runs per state directory (D-88), a port is not known behind a proxy, and a random name would leave an old cookie in the browser after every restart. `--add-public-origin` and `--remove-public-origin` change `auth.json` without asking for a password: who can run them can edit the file. *(User request 2027-01-01.)*

## 9. Several projects in one client

The full contract and the stages are in `docs/CROSS-PROJECT-SPEC.md`. It applies
to the web app and the terminal client; VS Code shows one workspace. All entries:
*2026-12-23.*

- **X-1, X-2: always grouped by project.** One pane without a mode shows the
  open project and every project with a live chat. A mode would hide the agent
  that waits.
- **X-3: other chats can only be opened.** Every other action needs the switch,
  so a command always runs in the project its connection is bound to.
- **X-4: the web app switches without loading the page.** First it reloaded.
  Now it ends its app and starts a new one in the same page. A new app cannot
  show anything of the old project, while a reset feature by feature could
  forget one. The reload stays as the way out when the new app cannot start.
- **The old app hands over what is the same in every project.** Without it, a
  slow connection showed "No project selected" and panes that jumped. The rows
  handed over are display only.
- **X-5: attention covers all projects.** Bell, count, "Next needing input",
  notifications and terminal status.
- **X-6: state kept across a switch stays in memory.** Nothing about it is
  written to disk.
- **X-7: the Agents pane covers all saved projects.** It first stayed on the
  open project; two panes with different scopes next to each other were
  confusing. Agents are still managed in the open project only. A switch keeps
  its order, folds and session lists: the user has just clicked there.
- **One more connection per unfolded project.** A connection stays bound to one
  project; a second one that may only browse agents keeps that rule, where a
  connection for several projects would have weakened every check that uses it.
- **X-8: groups stay in name order.** The open project is marked, not moved, so
  nothing jumps in the Running agents pane.
- **X-9: subagents of other projects.** A count and those that wait, or all
  active ones; the user chooses.
- **X-10: search covers all projects,** also in the palette and the TUI's finder.
- **X-11: no lasting mark on finished chats elsewhere** in this version.
- **X-12: a project opens where it was left,** or on its start page.
- **X-13: no setting hides other projects.** Whoever shares the screen can fold
  a group.
- **X-14: each group offers a new chat in its project.**
- **X-15: the Agents pane has a filter in every client**, by the words of an
  entry and of its agent and project. It searches what is listed and never
  starts an agent or loads a page.
- **X-16: the terminal client has scrollbars**, on by default and switched in its
  menu. The wheel moves the view and leaves the selection.
- **Both clients name project, directory and git branch at the top.** The server
  reads git's files and starts no process; clients ask every five seconds instead
  of the server watching directories nobody looks at.
- **`tab/release` is answered by the close of the socket.** Both clients send it
  last, so everything before it is handled, and a quick return is not taken for
  a duplicated tab. *(2026-12-23.)*

## Non-goals and deferred boundaries

- **Standalone v2.3 explicitly excludes:** remote/LAN or multi-user serving,
  cross-host live sharing/config sync, multi-folder projects, offline
  transcripts, file editing, project-tree Attach, an embedded terminal,
  agent-invoked client fs/terminal services, new protocol features, container
  distribution, standalone telemetry and browser validation beyond
  Linux/Chromium. Agent processes run with the user's OS privileges. *(Source:
  PROJECT, research/SUMMARY, v2.3 REQ.)*
- **No automatic continuity:** no automatic agent startup, automatic prompt
  replay, automatic reconnect to an old generation, auto-restore of chats after
  restart, or persistent uploaded bytes across server restart. The texts of
  drafts and queues are kept (D-73), but nothing is sent by itself: a message
  scheduled with "Send later" (D-74) is held after a restart.
  *(Source: v1 P2, v2.3 P49, v2.3 P52, v2.3 P57; changed by the user
  2026-12-24.)*
- **No child control beyond restricted observation:** no child process, direct
  child prompting/mutation, child transcript store, per-child policy overrides
  or speculative ancestor cancellation cascade. *(Source: v2.0 P19, v2.0 P20,
  v2.3 P56.)*
- **Deferred backlog:** `999.1` agent-invoked services and `999.2` image-heavy
  switch-paint optimization under the 500 ms ceiling. *(Source: ROADMAP,
  PROJECT.)*
- **Deferred inside v2.3:** persisted per-chat approval policy, cross-restart
  recovery, remote/multi-user features, URLs/permission auto-approval, and
  child upload/navigation beyond the eventual restriction contract. *(Source:
  v2.3 P44, v2.3 P52, v2.3 P55, v2.3 P56.)*

## Superseded decisions

- **Environment excluded from consent identity → launch consent covers the
  environment (D-12).** The launch consent identity now includes the agent
  definition's env (key names and a digest of the values); changing env
  re-asks. *(v1 P1 → `318dd041`, 2026-12-18.)*
- **VSIX teardown on reconnect → same-chat restore in both hosts (D-24).**
  `chat/reconnect` restores the same conversation, cwd, session and queue in
  the VSIX as well as the browser, with the consent card for a changed
  definition. *(v2.3 P52 → `77f9fe40`, 2026-12-18.)*
- **Strict FIFO only → explicit Send now (D-21 → D-47).** D-21 queued all
  input during a turn with no steering; D-47 keeps the FIFO as the default and
  adds an explicit per-submission ACP v2 Send now plus the Stop pause.
  *(v1.1 P17, v2.3 P51 → 2026-12-19 queue/send-now spec.)*
- **In-panel chat tabs → Running agents overview.** The v1 tab strip,
  open-chats welcome rows and welcome pseudo-tabs were removed once the
  Running agents overview became the single live-conversation navigation and
  attention surface. *(v1 P4 → v1 P6.3, v1 P13.)*
- **Queue failure handling → recoverable shared work.** v1.1 dropped a failed
  queued item and moved to the next; v2.3 retains failed/uncertain submissions
  as chat-owned recoverable work and shares the FIFO across tabs. *(v1.1 P17 →
  v2.3 P51.)*
- **Uncertain delivery tombstone → full payload retention.** Phase 49's
  tombstone-after-delivery was amended by Phase 51 so uncertain sends keep their
  complete payload for recovery. *(v2.3 P49 → v2.3 P51.)*
- **Native browser duplicate full copy → explicit app ticket.** Full-copy tab
  duplication is the app's server-minted one-use ticket; native browser
  duplicate is best-effort selection/re-presentation only. *(v2.3 P48.)*
- **Partial forms across refresh.** v2.3 P43 kept partial values strictly
  tab-local; P49 later allowed *valid* partial values to be re-projected on
  same-tab resume while still forbidding cross-tab sharing. *(v2.3 P43 → v2.3
  P49.)*

## Known open boundaries at v2.3 close

- EVID-03 full multi-root/multi-project/multi-tab soak remained pending; v2.3
  closed by owner override without a milestone audit. *(v2.3 REQ, PROJECT,
  MILESTONES.)*
- One pending todo remained: "New conversation from a subagent view is refused"
  (recorded 2026-12-01). *(STATE, todos.)*
- Accepted debt included the composer-reason reflow pending a UI-SPEC amendment,
  favorite-star keyboard/AT gap, and pre-existing browser/test flakes.
  *(research/PITFALLS, v2.3 REQ, STATE.)*
