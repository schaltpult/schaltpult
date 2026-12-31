# VS Code extension

The VS Code extension runs the **same** agent chats as the standalone web app,
inside VS Code webview views and an optional chat editor tab. It is the native
delivery target (the VSIX); the browser app (`docs/WEBAPP.md`) is an additional
delivery target. Both surfaces share the application core, projections,
validators and plain-DOM UI components; this document specifies the VS Code
host and its observable behaviour. Browser-only mechanisms — saved projects,
per-tab contexts, clone tickets, submission receipts, the shared upload-byte
handle store and the project files region — are specified in `docs/WEBAPP.md`.

**Run it sandboxed.** The extension spawns real agent child processes on your
machine under your user account and credentials. Run VS Code and the agents it
spawns inside a sandbox — ideally a dedicated virtual machine — especially for
untrusted repositories or agents. A VS Code workspace is not a security
boundary; an agent can read and modify files and execute commands with your OS
permissions.

## Baseline

- **Node ≥ 24** for the development and packaging toolchain (`devEngines`).
  The extension itself targets **VS Code ≥ 1.125** (`engines.vscode`); the two
  baselines are separate.
- The extension runs as an ordinary extension-host extension in each workspace
  window. It speaks ACP over stdio to local child processes only: there is no
  remote transport, no agent-invoked client filesystem or terminal service, no
  client-provided MCP server configuration, and no client terminal methods.
- Process ownership terminates tracked process trees through the POSIX
  process-group path and a packaged Windows PowerShell bridge
  (`processTree/windowsBridge.ps1`, present in the VSIX). The documented
  release-validation workflow defines Linux and native-Windows jobs, but this
  repository has no runner configured against it, so those jobs are a
  procedure rather than executed CI evidence (`docs/RELEASE.md`). Renderer
  tests run in headless Chromium; the installed-editor smoke is a separate
  manual check (`docs/RELEASE.md`).
- Workspace trust is required. The manifest declares
  `capabilities.untrustedWorkspaces.supported: false`, so VS Code does not load
  the extension in Restricted Mode; in addition, the chat and discovery spawn
  adapters refuse to spawn when `vscode.workspace.isTrusted` is false
  (`Workspace is not trusted — agent process spawn refused.`).

## Checkout, build, package and install

```bash
npm ci
npm run typecheck
npm run build:vscode
npm run package
```

`build:vscode` runs four webpack configurations: the extension host
(`dist/extension.js`), the chat webview (`dist/webview.js`), the Chats
view (`dist/src/webview/agentOverview.js`) and the Agents view
(`dist/src/webview/agentsView.js`).

`npm run package` builds and then runs `scripts/package-vsix.mjs`. Packaging
takes the next `<major>.<minor>.<build>` version from the gitignored
`.vsix-version` counter (restarting with a new minor and never falling behind
the manifest patch), writes the counter, and runs
`vsce package <version> --no-dependencies --no-update-package-json`; the
artifact is `artifacts/schaltpult-<version>.vsix` and `package.json` keeps its committed
version. Install it with **Extensions: Install from VSIX**.

`scripts/install-vsix.sh` installs into a server-side VSCodium extension host: an
explicit VSIX path is installed as-is; otherwise it rebuilds from the source
checkout when the VSIX is missing or older than its inputs, locates the
server-side CLI before a desktop one, and stages and validates the replacement
(manifest identity, required bundles) before removing the previous installation.
See `docs/RELEASE.md`.

## Activation and lifecycle

- The extension activates from a contributed view and from a restored chat tab
  (`onWebviewPanel:schaltpult.chat.panel`). Activation resolves the packaged
  version first and fails loudly if it is missing.
- Two output channels are created: **Schaltpult** and **Schaltpult Traffic**.
  The version banner `Schaltpult <version>` is always written to **Schaltpult**,
  then one activation line (VS Code version, Node version, platform-arch,
  remote name or `none`, log level). At `debug` the activation line also records
  whether the workspace is trusted and the workspace-folder count, and a
  settings line records agent names and the scalar setting values — never agent
  commands, arguments or environment values.
- VS Code built-in telemetry is wired through `vscode.env.createTelemetryLogger`
  with a no-op sender: the v1 extension ships no remote telemetry backend and
  the VS Code telemetry level is honoured by the logger. Usage events are
  `activation`, `connect_start`, `connect_end` (duration), `disconnect`,
  `spawn_mechanism`, `agent_error`, `permission_requested` (request id),
  `permission_responded` (outcome), `message_sent`, `agent_added`,
  `agent_edited`, `agent_removed`, `log_command` and `traffic_command`; payloads
  stay enums, counts and durations — never prompt text, environment values or
  file contents.
- Window reload or extension deactivation runs one bounded shutdown (3 s
  budget; a reentrant deactivate joins the same completion). Every acquired
  process owner is killed synchronously; discovery is disposed; open chats close
  under the `shutdown` reason (`session/close` is not awaited for shutdown —
  process-tree kill is authoritative); the versioned workspace stores and
  consent are flushed; an expired budget force-kills remaining owners. Closing
  one chat interactively is unaffected by this path and does send the optional
  `session/close` when the connection advertises it (5 s limit).

## Views and layout

The **Schaltpult** Activity Bar container holds three webview views:

| View | View id | Role |
|---|---|---|
| **Agents** | `schaltpult-sessions` | Agent rows and per-agent history/discovery |
| **Chats** | `schaltpult.overview.view` | Live-chat cards, navigation and attention |
| **Chat** | `schaltpult.chat.view` | The chat surface, welcome/launcher, consent, agent forms, child view |

The Chat view is hidden while the chat lives in an editor tab (`when:
!schaltpult.chatInEditor`); there is exactly one chat surface at a time.

All three documents are CSP-restricted, nonce-carried webviews
(`default-src 'none'; script-src 'nonce-…'; style-src 'nonce-…'; img-src data:`)
with `localResourceRoots` limited to the extension directory. Webviews are not
allowed to retain their hidden context: a hidden or recreated document is
rebuilt from host state. The Agents and Chats views receive
snapshot-only frames; the Chat view receives host-projected view frames, a
snapshot on presentation and incremental ops; persisted resolve state is never
trusted. Every view→host message is
validated fail-closed against live host facts before any effect (view name,
chat/child membership, displayed target, pending interactions, close/restart
leases, loading overlay, auth flow and form transients); unknown commands and
stale ids are dropped with a log line and change nothing. The host replays the
current view and a fresh snapshot on `webview/ready` and on becoming visible.
The renderer's own disclosure state (open tool rows, raw disclosures) is
view-only and not persisted, so a recreated document resets to defaults; host
drafts, attachments, scroll anchors and still-valid partial form values are
restored by the replay.

### Agents view

One label per configured agent (display name); the row description is the
short history-folder name and the tooltip names the full history folder.
Expansion state lives host-side. Expanding a row starts one agent-listed
listing for the current effective history folder; collapsing it releases that
listing. The tier-2 rows follow the shared session-tree model:

| Situation | Rows under the agent |
|---|---|
| No history folder resolved | `Choose a history folder to list sessions` (opens the folder picker) |
| Agent advertises listing, consent not granted | `Grant access…` (opens the consent card in Chat) |
| Agent advertises listing and consent is granted | Live rows, or `Loading…` while the first page loads; `No sessions for this folder` when empty; `Load more…` / `Loading more…` while a next cursor exists; `Couldn't load history` on a failed first page (retry refreshes the agent) |
| Listing answered `authentication required` | `Authentication required` (opens the discovery sign-in Quick Pick) |
| No listing, but load/resume advertised, or capabilities unknown with local entries | Local metadata rows |
| Capabilities known, no listing, no load/resume | `History unavailable` |
| Capabilities unknown and no local entries | `No history yet` |

Session rows show the title, else the first prompt, else `Session <first 8 of
the id>` (60-code-unit cap with one `…`), with ` (open in Chat)` while that
session is open. The description is the relative activity time plus
` — Earlier messages unavailable` for a resume-only agent or ` — Cannot reopen`
for an agent that can neither load nor resume. Tooltips carry the agent
display name, session id, folder, last-active time, source (`Source:
Agent-listed history` or `Source: Local history`) and the reopen limitation.
Rows preserve the agent's page order.

Row actions and the view-title overflow use native host commands:

- **Open session** — clicking a row sends the host-validated open action (see
  **History**).
- **Refresh** / **Refresh Sessions** — refreshes the named agent, or every
  live-source branch when invoked without a row; it releases and re-starts the
  listing on the current folder.
- **Choose History Folder** — native folder picker; sets the explicit history
  folder override.
- **Copy Session ID** — writes the full session id to the VS Code clipboard
  (silent on success). A rejected write surfaces the error notice rather than
  claiming success.
- **Forget Session** — local-source rows only, through a native non-modal
  confirmation (`Forget '<label>' from local history? The agent's own record is
  not deleted.`; buttons `Forget` and `Cancel`). It removes the one local
  metadata entry, sends no `session/delete`, and never stops a live chat. A
  stale or live row is refused with its own notice.
- **Delete session at the agent…** — only when the agent offers it and the
  session is not open in Chat. Two questions in the row itself, then the agent
  deletes its own record, and the messages sent in the session leave **Search
  earlier messages**. A failure is a message. The rules are in
  `docs/WEBAPP.md` (**Delete a session at the agent**).
- **Edit agent** / **Remove agent** — agent definition flows (see **Agent
  definitions and consent**).
- **Grant access / Authenticate** — the consent card lives in the Chat panel
  and discovery sign-in uses a native Quick Pick (see **History**).

### Chats view

The view renders the shared overview card list (compact layout) from one
host-owned coordinator snapshot stream: one card per live root chat
with its title, agent, directory, state word, pending-request state, unread
dot, queued count and nested child rows. Cards are ordered by attention
(needs-input / sign-in, then crash/recovery, then unread, then creation order).
Every card action — activate, New chat, Find chat, Next needing
input, rename, Stop turn, Restart the agent…, Stop and close chat
/ Keep open, child selection, child expansion/idle-group disclosure and child
stop — is an allow-listed intent revalidated against the live coordinator.
Selection, navigation, rename, Find and next-input never issue an ACP
navigation call or spawn a process; cancel and restart are explicit actions.

The view description shows `1 needs input` or `<n> need input` while the count is non-zero. The
view-title button **Go to Next Chat Needing Input** is visible only
while that count is non-zero (`schaltpult.overviewNextInput`); invoking it with
no owner raises `No chat needs input.` and never answers a request.
**Mark all read** beside the counts is visible while a chat or child is
unread, and clears the marks of this window only.
**Find Chat** and the `Schaltpult: Switch Chat` Quick Pick share the
same attention ranking; the Quick Pick lists roots and known children (child
detail names the root and ancestors). Escape in overview-local UI (menu, rename
input, inline close confirmation) is consumed by the renderer and the global
cancel binding yields through `schaltpult.overviewLocalUi`.

### Chat view and the unified launcher

The Chat view hosts the shared chat renderer:

- The welcome/launcher surface lists agent cards, offers **Change folder…**
  through the native folder picker, and starts with **consent → working
  directory → chat**. **New Chat** (palette, overview view title,
  Agents view title) opens the same launcher, prefilled from the current
  chat or the most recent matching agent; cancelling returns to the
  previous chat and creates no card.
- The consent card covers the view while an existing chat keeps running
  underneath; Decline restores the covered chat's view or returns to welcome.
  The add/edit agent form is rendered in the same surface.
- A chat shows the shared banner, timeline, composer, status bar, option
  panel, slash completion, queue strip, permission/elicitation cards, auth
  card, recovery cards, inactivity warning, child strip and child view.
  The banner's **View options** menu carries the Reasoning and Tool calls
  display modes, **Review changes** (every file the chat's tools changed, with
  a **Review diff** editor per edit; see `docs/WEBAPP.md`), your previous and
  next message (`Alt+Up`, `Alt+Down`), **Your messages in this chat** (`Alt+J`,
  a list to go to one), **Find in this chat** (`Alt+K`), **Search earlier messages**, **Save as
  Markdown** (VS Code's save dialog), **Write in an editor tab** (saving the tab
  puts the text into the message box; nothing goes to disk), **Saved prompts**, **Fork chat** while the agent offers one, and the **Agent
  account** section when the agent reports status or accepts sign-out.
- **Continue with…** in the View options menu opens a new chat with another
  agent of the workspace and puts the chat, whole or only its last 20 messages,
  into that chat's message box. The page names the agent and says that sending
  gives the conversation to it and its provider, that tool input and output are
  left out, and that the text is capped at 90,000 characters (leaving room in
  the 100,000-character message box to write; the beginning is left out and
  both the text and the new chat say so). The conversation is put before any
  text already typed in the new chat, one empty line apart, with the cursor
  kept in that text and attachments kept; when the two together exceed the
  100,000-character limit, the typed text stays unchanged and the new chat says
  why. Starting the new chat asks the normal consent card; declining or a
  failed start returns to the source chat, which stays open and unchanged.
  Nothing is sent by itself. See `docs/WEBAPP.md`.
- **After a finished turn** one line gives its time and tool calls. See
  `docs/WEBAPP.md`.
- **Add to chat.** The context menu of the editor adds the selection with its
  file and line numbers, or the file; the explorer adds the selected files; the
  light bulb at a problem has **Add to Schaltpult chat**. Each goes below what
  is in the message box of the open chat, and nothing is sent. Paths are
  relative to the chat's directory.
- **Always allow…** on a permission card shows in full what a rule would cover,
  then saves it and allows the request. **Schaltpult: Always Allowed**
  lists the workspace's rules and removes them. What a rule compares, and what it
  does not protect from, is in `docs/WEBAPP.md` (**Always-allow rules**). VS Code
  keeps the rules in its workspace storage, apart from those of a standalone
  server; Reset removes them.
- `@` completes files, a selection in the transcript can be quoted, diff lines
  can be commented on, a notice says when the context window is nearly full,
  and a line says when the agent compacted its context. All five work as `docs/WEBAPP.md` describes. Saved prompts are kept in VS
  Code's global storage, apart from those of a standalone server.
- Chat confirmations are inline, chat-scoped cards (consent, stop and close,
  recovery, restart, overwrite/removal confirmation on the welcome surface).
  Native confirmations are non-modal notifications; global modals are reserved
  for the deliberate About sheet and the reset failure report.
- The sidebar Chat view carries a VS Code badge with the current count of
  error and warning host messages (`Messages: 1 error, 2 warnings`); the badge
  is absent at zero and is not available while the chat is in an editor tab.

### Chat in an editor tab

**Open Chat in Editor** (also the Chat view title button) moves the chat into
an editor tab in the active group titled **Schaltpult Chat**, with the light
and dark Schaltpult icon. **Move Chat to Sidebar** (also the editor tab's title
button), or the tab's own close button, moves it back. There is always exactly
one chat surface: the messages, running turns, processes and drafts carry
over, and the location is remembered per workspace in
`workspaceState["schaltpult.chatLocation"]`. In a workspace with no remembered
location, `schaltpult.defaultChatLocation` (`sidebar`, the default, or
`editor`) decides: resolving the Chat view or revealing the chat uses that
surface.

- The `schaltpult.chatInEditor` context key hides the sidebar Chat view while a
  tab is attached. Resolving the sidebar view while the tab owns the chat
  yields a placeholder document (`The chat is open in an editor tab.`) with
  scripts disabled. A late or racing sidebar resolve never creates a second
  chat surface.
- A restored tab is adopted through the panel serializer and re-attaches as
  the one surface; a duplicate restored tab is disposed. Leftover unrestored
  Schaltpult chat tabs are closed when a new tab opens; tabs of other view
  types are untouched. A restored tab's serializer state supplies the composer
  height when the host has no scalar yet (clamped to 90–400 px).
- After activation with a remembered editor location, the sidebar stays hidden
  for a 4-second grace period while VS Code restores the tab. If no tab
  arrives, the sidebar is shown; the remembered location stays `editor`, and a
  later reveal focuses the already-visible sidebar instead of opening a tab.
  With `schaltpult.defaultChatLocation` set to `editor`, the Chat view opens a
  new tab instead, without taking focus.
- Closing the tab with its X shows the chat in the sidebar without taking
  focus, until the window is reloaded. It clears the remembered location, so
  `schaltpult.defaultChatLocation` decides in the next window; only **Move Chat
  to Sidebar** remembers the sidebar. Window shutdown or extension disposal is not treated as the user
  closing the tab and leaves the location unchanged. A failed tab creation
  falls back to the sidebar, logs an error and remembers nothing.
- The chat tab has no retained hidden context: showing it again replays the
  current view and a fresh snapshot. The one-shot scroll reveal waits for the
  new document's `webview/ready` after that replay; the retained sidebar
  document reveals after its visibility replay. A visibility-only change
  replays; a focus change does not.

## Settings

All settings live under the `schaltpult` section and use VS Code's own
configuration layering (user/profile, workspace, workspace folder).

| Setting | Default | Behaviour |
|---|---|---|
| `schaltpult.agents` | — (no shipped default) | Agent definitions: name → `{ command, args?, env?, displayName?, protocol?, hiddenOptions? }`. Literal argv, no shell. `protocol` is `v1`, `v2` or `auto` (default `v1`). `hiddenOptions` hides session option ids from that agent's options UI (display only). |
| `schaltpult.defaultWorkingDirectory` | `""` | Default working directory for agent sessions. Empty: sole workspace folder, picker on multi-root, native folder dialog when no workspace folder is open. |
| `schaltpult.defaultChatLocation` | `sidebar` | Where the chat opens in a workspace with no remembered location: `sidebar` shows the Chat view in the side bar; `editor` opens an editor tab. **Open Chat in Editor** and **Move Chat to Sidebar** remember the location for that workspace; closing the tab shows the chat in the sidebar only until the window is reloaded. Changing the setting applies immediately without taking focus and overrides the workspace's remembered location. Malformed values fall back to `sidebar`. |
| `schaltpult.logTraffic` | `false` | Log every JSON-RPC frame in both directions to **Schaltpult Traffic**. Frames can include sensitive content. |
| `schaltpult.autoApprovePermissions` | `ask` | `ask` renders a card per request; `allowAll` auto-answers with the agent's first allow option and records an audit card. A per-chat toggle can override it for one chat. |
| `schaltpult.busySendMode` | `queue` | Busy-send mode on ACP v2 while busy: `queue` holds until the turn ends; `sendNow` sends immediately and lets the agent decide to insert or hold. The send-action button and Alt+Enter send with the other mode. Hidden on ACP v1/unknown, where messages always queue. |
| `schaltpult.promptHistory` | `save` | Whether sent messages are kept in this workspace's storage for **Search earlier messages**: the newest 300, at most 10,000 characters each. They can contain secrets. `off` also removes the saved ones. |
| `schaltpult.keepUnsent` | `save` | Whether drafts and waiting messages are kept in this workspace's storage, so that they survive a restart. Only text. They can contain secrets. `off` also removes the saved ones. |
| `schaltpult.notifyWhenFinished` | `false` | Show a notification when an agent finishes or fails while its chat is not in front. |
| `schaltpult.inactivityWarningSeconds` | `300` | Seconds without meaningful activity before the Chat shows the inactivity warning. Not an ACP deadline. `0` disables it; malformed values fall back to 300 with a diagnostic. |
| `schaltpult.responseReasoningDisplay` | `auto` | Starting reasoning display mode in each chat: `auto`, `collapsed`, `show` or `hide`. The banner toggle wins for that chat and the last toggle is remembered. Malformed values fall back to `auto`. |
| `schaltpult.responseToolCallDisplay` | `auto` | Same modes for tool calls. With `hide`, a failed call keeps its failure notice. |
| `schaltpult.logLevel` | `info` | Least severe level written to the **Schaltpult** output channel: `error`, `warn`, `info` or `debug`. Window scope. **Schaltpult Traffic** is controlled separately by `logTraffic`. Malformed values fall back to `info` with a diagnostic. |

The standalone server's shared settings (`settings.json` beside the global
`agents.json`, and the `settings` section of a project's `configuration.json`,
which the web app and the terminal client's **Server settings** page edit with
one shared controller) are separate from these: the extension neither reads
nor synchronises them, and they never change the VS Code settings below.

Effective values are read through the merged `getConfiguration("schaltpult")`
value at use time; `inspect` is used only to name the defining layer. Agent
writes choose the folder, workspace or user target from the scope plan; a
workspace-folder or workspace `autoApprovePermissions` value is reported as the
project layer, otherwise the global layer.

Settings changes apply live, without a reload, through the configuration-change
listener: `logTraffic` toggles the traffic channel, `logLevel` re-levels the log
channel immediately, an edited display setting resets that slot of the last
toggle choice and re-seeds open views, an `agents` change re-reads the catalog
and pushes it live while invalidating applicable discovery listings,
`inactivityWarningSeconds` re-evaluates the watchdog, `busySendMode` re-pushes
the composer default, and `defaultWorkingDirectory` runs the same history-folder
transition as an explicit folder choice; `defaultChatLocation` applies the new
default immediately without taking focus and replaces the workspace's remembered
location. During reset-all these reactions are quiesced.

### Approval, inactivity and logging

- **Receipt-time approval.** Each permission request snapshots the effective
  policy when it is registered; a later setting or toggle change affects only
  subsequent requests. The effective policy is `ask` or `allowAll`; an effective
  `allowAll` wins over the per-chat toggle and its audit card names the layer
  (`Auto-approval enabled by Settings (global)` or `Auto-approval enabled by
  Settings (this project)`). The per-chat **Auto-approve permission requests in this chat** toggle
  is non-persistent, lives on the root chat, is inherited by children and is
  audited as `Auto-approval enabled for this chat`. Elicitations and
  URL cards are never auto-answered.
- **Inactivity warning.** After the threshold without meaningful agent progress
  in a running turn, the Chat shows the **possibly stalled** card with
  **Stop turn** and **Restart the agent…** actions, and the Chats card carries
  the same fact as one line. Progress is accepted agent messages, tool calls
  and updates, plan changes and usage changes for the live session. Time
  waiting for input or sign-in is not counted, nor are an idle chat, setup or
  auth states. Expiry alone never acts; it is never attention or a badge.
  **Dismiss** hides the card for that stalled turn. **Warning settings** opens
  VS Code settings filtered to `@id:schaltpult.inactivityWarningSeconds`.
- **Logging.** **Schaltpult** holds the level-filtered client log; **Schaltpult
  Traffic** holds direction-tagged JSON-RPC frames only while `logTraffic` is
  enabled. `Schaltpult: Show Protocol Traffic` asks for confirmation before
  enabling (`Traffic logging is disabled. Enabling it logs every JSON-RPC frame
  — frames can include sensitive content (prompts, file contents,
  credentials).`, button `Enable & Show`); when already enabled it reveals the
  channel. Note that VS Code writes every output channel to disk even when the
  panel is closed; turning `logTraffic` off stops capture but does not delete
  files already written. **Schaltpult: Show Log** reveals the client channel.
  **Details** on a host message opens the channel that holds the corresponding
  numbered error line (`error #N`). The web app's log level and traffic capture
  are independent and never synchronized with VS Code.

## Agent definitions and consent

- The catalog is `schaltpult.agents` from the effective configuration layers (precedence follows VS Code's
  workspace-folder → workspace → user order, whole-entry replacement, no
  field merge across entries). Definitions pass `command` + `args` as a literal
  argument array (`shell: false`); empty arguments, quotes and whitespace are
  preserved. Invalid entries are reported to the log and do not silently
  corrupt valid siblings. `protocol: auto` tries ACP v2 first, falls back once
  to ACP v1 on a v1 reply, and caches the negotiated version per launch-definition
  fingerprint (command, args, env key names and configured protocol; env values
  never enter the fingerprint). `hiddenOptions` is display-only and takes
  effect in open chats of that agent without reconnecting.
- **Adding and editing.** **Add Agent Definition** / **Edit Agent Definition** open the
  in-panel form: name, display name, command, one argument per line and ACP
  protocol (`v1`/`v2`/`auto`). Validation errors stay inline in the form. An
  overwrite of an existing name from another layer raises the override
  confirmation card. **Override & save** saves what the form shows then, and
  asks again when the name was changed to another existing one; **Cancel**
  removes only the question. A successful save reports the target scope (`user
  settings`, `workspace settings`, `folder settings`). The form has no
  environment or `hiddenOptions` control: those fields are edited in
  `settings.json` (`schaltpult.agents`) and are preserved across a form edit;
  renaming an agent folds the old key's deletion into the same write.
- **Removing.** **Remove agent** is a row action; the palette entry is
  **Remove Agent Definition**. An entry is removed from its defining scope after confirmation,
  stating the affected live chats and stopping them through the normal
  teardown before the settings write. All of them are closed, also when one does
  not stop; the entry then stays, and a message says how many did not stop.
  Cleared queued messages are counted in a message. If the shown chat, or a subagent of it,
  was one of them, the nearest chat of another agent is shown, else the welcome
  view. An open form stays.
  A stale confirmation or a write failure is reported and never half-applied.
- **Consent.** The first launch of an exact `(agent, command, args, env)`
  identity shows the inline consent card in the Chat surface: the exact argv
  (escaped), the local-code warning (`This agent runs local code on your
  machine: it can read and modify files and execute commands in the chosen
  working directory.`), the `npx` note for `npx` definitions, the sorted
  environment variable **names** (values never shown), and Accept/Decline. The
  stored identity records the command, arguments, environment key names and a
  SHA-256 digest of the sorted key/value pairs; values are never stored in
  clear. Changing the command, arguments or environment re-asks; changing only
  `protocol` or `displayName` does not. The grant is written durably to
  `workspaceState["consentedAgents"]` (versioned exact-identity records) before
  the launch proceeds; a failed durable write refuses the launch. Decline
  records nothing and restores the covered chat or welcome view. A definition
  changed while the card was open withdraws the grant (`The agent definition
  changed since the consent card was shown — consent again to launch the
  updated command.`). Consent is per workspace and is separate from any
  history-listing consent gate: listing an agent that advertises
  `session/list` also requires the stored grant.
- **Working directory.** Precedence for a new chat: explicit directory from the
  launcher → `schaltpult.defaultWorkingDirectory` → sole workspace folder →
  multi-root workspace folder picker → native folder dialog when no folder is
  open. Cancelling any picker aborts chat creation. The chosen directory is
  fixed for the chat's lifetime.

## History

The Agents view lists saved sessions for the effective history folder and
reopens one only on request. The effective folder is, in order: the explicit
folder choice (override), else a non-empty `schaltpult.defaultWorkingDirectory`,
else the sole workspace folder, else none. Every effective-folder change —
explicit choice, settings edit, workspace-folder event — revokes the old
listings synchronously, bumps the folder generation, and refreshes eligible
expanded branches. A listing is bound to its folder and agent-definition
identity; a stale folder's events or rows never appear under the new folder.

- **Discovery.** Expanding an agent row starts at most one listing for that
  agent on the current folder, and only when the agent advertises
  `session/list`, its cached capabilities are known, consent is granted, and
  the folder is resolved. Listing requires a spawn, so without consent the row
  offers `Grant access…` (which opens the panel's consent card); the first
  chat initialization of an agent also refreshes the capability cache and can
  start a listing for an expanded branch. **Load more…** continues the same
  connection with an opaque cursor; the host validates that the row's folder
  is still current and that a live slot still owns the target. A complete,
  error-free listing sweep prunes local entries for that agent and folder that
  the agent no longer lists; live sessions are protected. Refresh releases the
  existing listing and starts a new one from the first page.
- **Discovery sign-in.** When a listing answers `authentication required` the
  tree shows `Authentication required`. Activating it opens a native Quick Pick
  listing the agent's advertised methods (label, description, detail). An
  agent-type method calls `authenticate` on the listing's own connection and
  retries the listing on that same connection. A terminal-type method relaunches
  the configured agent in a VS Code terminal named `<displayName> (sign in)` in
  the folder, revealed and focused, with the definition's arguments followed by
  the method's arguments, and environment precedence shell < definition < method; a method
  that adds arguments or variables asks for confirmation first (see
  **Sign-in**). Exit code 0 retires the captured branch and restarts the
  current target once, while a non-zero exit or close logs the failure and
  leaves the actionable auth state. A terminal that cannot be created is
  reported in a native error notification. Discovery sign-in is separate from chat
  sign-in and never focuses or creates a chat. Environment values are never
  logged.
- **Copy Session ID and Forget Session** are described under **Agents view**.
- **Opening a session.** Clicking a session row sends a host-validated open for
  its exact agent, folder and session id; the host checks that the row is
  still current (same folder, live listing or local metadata, and agent
  consent), and derives the method from cached capabilities: **load** when the
  agent can replay, otherwise **resume** when it advertises resume, otherwise
  the row is refused (`This agent can list sessions but cannot reopen them.`).
  A session already open in this window is focused instead of reopened (one
  process per session). Otherwise one chat is reserved and one load or resume
  request is sent; reservation deduplicates rapid/concurrent opens of the same
  session. While opening, the Chat shows the `Loading session…` overlay with
  the session label and **Cancel loading** (Escape also cancels; cancelling
  restores the previous state and notices `Load cancelled`).
- **Outcomes** are notices in the Chat/panel or native bar when the panel is
  closed: a session that the agent no longer has removes its local entry and
  reports `This session no longer exists on the agent side. It was removed from
  local history.`; an agent left unconfigured reports `That agent is no longer
  configured.`; a stale row reports `That session is no longer shown here.`; an
  unsupported reopen reports `This agent can list sessions but cannot reopen
  them.`; a failed open reports the shared session-open failure sentence. A
  revoked consent opens the consent flow and, once granted, repeats the same
  open. A load or resume that requires sign-in keeps the chat and shows the
  auth card. A load that failed after the session was established keeps the
  rolled-back chat inspectable without claiming the session.
- **Recording.** A session is added to local history when its first prompt is
  sent (direct or queued), not when the turn ends, and the store is flushed on
  shutdown after open chats have closed.
- **Nothing opens automatically**: not at activation, not on expansion, not
  after a window reload.

### What the window stores

The window keeps the following versioned documents in VS Code storage. Nothing
is written inside a repository.

| Store | Key | Contents |
|---|---|---|
| workspaceState | `schaltpult.history` | Session metadata per agent and folder: session id, folder, title, first prompt, timestamps. At most 50 entries per agent, newest kept; pinned ones always kept; title and first prompt capped at 120 UTF-16 code units. Metadata only — never a transcript or message body. |
| workspaceState | `schaltpult.capabilityCache` | Last advertised session capabilities per agent, plus the negotiated ACP protocol version per launch-definition fingerprint (version 2; a version 1 payload reads as no protocol known). |
| workspaceState | `schaltpult.optionsCache` | Last session options snapshot per agent, keyed to the launch-definition fingerprint captured with it. |
| workspaceState | `schaltpult.commandsCache` | Last advertised slash commands per agent. |
| workspaceState | `schaltpult.promptHistory` | Texts of sent messages, unless the setting is `off`. |
| workspaceState | `schaltpult.unsent` | Texts of drafts and of queued and scheduled messages, unless `keepUnsent` is `off`. |
| workspaceState | `schaltpult.modelFavorites` | Agent-scoped model favorites (per agent and config id). |
| workspaceState | `schaltpult.messageDismissals` | Dismissed host messages (`key`, episode, expiry). |
| workspaceState | `schaltpult.chatLocation` | `sidebar` or `editor`. |
| workspaceState | `consentedAgents` | Exact consent identities (agent, command, args, env key names + env digest). |
| globalState | `schaltpult.displayModes` | Last Reasoning / Tool calls toggle cycle (user-level, resolved under the display settings). |

History metadata writes are debounced by 1 s (trailing) and go through one
in-process FIFO writer; shutdown flushes them. Malformed or unknown-version
documents read as empty/ignored rather than crashing; the next-successful
write repairs them. After a window reload, history metadata, cached
capabilities/options/commands, consent, favorites and settings restore; open
chats, transcripts, drafts, queues, pending cards and discovery operations do
not — reopening a session re-establishes it through the agent's load/resume.

## Chat workflow

- **Parallel chats.** Every chat is a live root with its own agent
  process, turn, pending interactions and transcript. Starting another
  chat never replaces the previous one. Switching chats (overview card,
  palette, Quick Pick, history row) is presentation-only: it sends no
  `session/new`, `session/load`, `session/resume`, prompt or cancel, and never
  pauses the previous turn.
- **Titles.** User rename > agent session title > historical metadata title >
  `Chat N` (creation-order ordinal). Rename commits through the shared
  rename path and sends `session/set_title` when the agent advertises it (a
  connection that died retries on the next established session).
- **Prompts and streaming.** First send creates exactly one lazy ACP session;
  updates stream incrementally through the shared timeline reducer. Cancelling
  a turn targets the captured turn identity and cannot affect a successor turn;
  it persists as `Cancelling…` until the agent settles. A crashed/closed
  pre-session chat cleans itself up and returns its owner to welcome.
- **Busy sends and the queue.** While a chat is busy (running a turn, a
  non-empty FIFO, or a connecting chat waiting to become ready), a send is
  accepted into that chat's single FIFO in acceptance order; nothing is
  rejected as "not ready". A chat waiting for sign-in or in an error state
  refuses. A queued row is not dequeued while a turn is active; it drains one
  item per turn settlement (a failure before insertion lets the next item try
  immediately). On ACP v2 with the composer send-action control visible,
  `busySendMode` selects Enter's mode and the button (and Alt+Enter) sends the
  current draft in the other mode. **Send now** bypasses the FIFO (or waits as
  a next row when a prompt request is already in flight, ahead of queued work);
  a stale send-now reaching a busy v1 chat becomes a queue submission. While that
  mode is offered, each queued row has **Send now** too. A user
  stop keeps queued and next rows and pauses draining; **Send queued** resumes
  (next rows first, then the queue) and **Discard** clears them. The queued
  count shown on every surface is waiting-only. When a chat is stopped or
  closed, its queued and next rows are cleared with a visible notice naming the
  count.
- **Send later.** The clock button beside Send schedules the message for a time;
  it waits under **Scheduled** in the queue area. VS Code must keep running and
  the chat must stay open. The rules are the web app's: see `docs/WEBAPP.md`
  (**Send later**).
- **After a usage limit.** The queue area says when it resets and offers to
  continue then. See `docs/WEBAPP.md` (**After a usage limit**).
- **After a restart.** Drafts and waiting messages come back as text when the
  session is opened again: the draft in the message box, the queue paused,
  scheduled messages held. Nothing is sent by itself. See `docs/WEBAPP.md`
  (**Unsent messages over a restart**); VS Code keeps them in the workspace
  storage, and the setting is `schaltpult.keepUnsent`.
- **Failed sends.** A send refused by the host keeps the text in the composer.
  An accepted send that fails definitely restores the text and attachments and
  marks per-attachment send errors; a delivery outcome that may have reached
  the agent is never restored (the echo row stays and a warning notice is
  appended, with no automatic retry). Attachment-only sends whose attachment
  ids do not resolve are refused without shipping an empty prompt.
- **Drafts.** Draft text and attachment drafts are host-owned per chat and
  rendered as composer state; they survive chat switches and webview reloads
  and are cleared only at accepted send or when the chat closes. There is no
  cross-window or cross-restart draft store. Closing a chat destroys its draft
  and attachments (the native destructive stop policy); a draft typed between
  the confirmation card and Stop renews the confirmation.
- **Session options, commands, favorites.** Session options come from the
  captured view, or the per-agent options cache before the first capture.
  A list of values is a combobox, an on/off option a checkbox.
  `Schaltpult: Set Agent Mode` / `Set Agent Model` open a Quick Pick over the
  focused chat's picker values and share the in-pane option state machine
  (failure rolls back and surfaces a field error; hidden options produce the
  hidden-session/hidden-model notice). Slash completion is seeded from the
  per-agent commands cache before the first live advertisement. Model
  favorites are host-authoritative, workspace-scoped and keyed by agent:
  starring changes only after the durable write; a failed write surfaces
  `Favorite not saved` and never echoes as saved; favorites never select a
  model or close the list.
- **Display modes.** The starting Reasoning / Tool calls mode of every new
  scope is the last toggle cycle (`globalState["schaltpult.displayModes"]`) if
  present, else the corresponding `schaltpult.response*Display` setting, else
  `auto`; editing a setting clears that slot's last cycle. The banner toggle
  wins for the scope while mounted; hiding tool calls still surfaces a failed
  hidden call as `Tool call failed: <title>`; explicitly disclosed rows win
  over the mode.
- **Stop and close.** Every stop entry point (**Stop and Close Chat**, overview card
  close, agent removal and the panel's `chat/stop` / `chat/close-stop`
  intents) uses the same chat-scoped guard. With no running turn,
  pending requests (a subagent's included), queued
  rows, background tasks or unsent draft the close proceeds directly; otherwise
  an inline chat-scoped card with **Stop and close** / **Keep open** decides. It
  names what would be lost: `This chat has a running turn or an unsent draft.`,
  `<n> request(s) are still waiting for your answer.` beside an idle turn,
  `<n> queued prompt(s) will be lost.` and `<n> background task(s) are still
  running.` Confirming revalidates the live
  consequences; a changed consequence set renews the card. On confirm the
  overview card shows `Stopping`, the chat retires once (queue cleared with a
  notice, attachments dropped, focus moved to the next surviving chat,
  else the preceding one, else the launcher), and teardown failure is reported
  honestly (`Stop and close failed for <title> — the agent process may still be
  running.`). The outcome names the successor (`Stopped <title>. Showing
  <successor>.` or `Stopped <title>. No other chat is open; showing the
  new-chat launcher.`).
- **Close and process ownership.** An explicit close retires the root's process
  tree (`session/close` when advertised, then transport close, then tracked
  tree kill). Children never get their own process or `session/close`; closing
  the root retires the whole tree and settles child requests. There is no
  automatic process restart.
- **Forking.** Fork actions appear when the agent advertises `session/fork`
  and the session can be replayed (v1 `loadSession`; v2 replay-capable
  resume), and the chat is ready, established and idle. **Fork chat** in the
  View options menu copies the whole chat into a new chat with its own
  agent process. Message rows the agent anchors with `cursor_update` offer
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
- **Background tasks (ACP v2).** The agent's `state_update.background` list is
  joined with live facts and shown as a `N background tasks` indicator in the
  banner and status bar. The indicator opens a list of the reported tool
  calls, terminals, subagents and unknown items in the agent's order, with
  kind, name and status. Selecting a row unfolds and scrolls to its timeline
  row or terminal, or opens its subagent view; **Stop** appears where the item
  advertises cancellation (a subagent is stopped from its own view, not from
  this list). Changes update the open list live, and it closes with the last
  item. Chats cards show the count. Closing a chat with background
  work asks first, names how many tasks are still running, and asks again only
  for work that is new; a listed tool call stays live and stoppable when a
  turn is stopped or the session is reopened.

## Files, diffs, locations and attachments

- **Open location.** Activating a tool or permission-card location sends
  bounded ids (`chatId`, `toolCallId` or `interactionId`, index) — never a
  path. The host reads the stored location from the displayed scope (root chat
  or displayed child), resolves it against the chat's captured working
  directory (with home expansion for `~`), checks existence host-side, and
  opens a read-only captured snapshot document under the `acp-location:`
  scheme with the detected language id, non-preview so successive opens keep
  their tabs, and the cursor placed on the requested 1-based line. The capture
  is taken at open time and held in a host-memory token map for the extension's
  lifetime; the original file is never edited. Every failure becomes an inline
  open-location failure push with a reason; it is never a silent no-op or a
  modal.
- **Review diff.** The diff viewer is a native `vscode.diff` over the
  `acp-diff:` provider, populated from the host's read-only captured tool diff
  and never by handing text across the webview. Captured old/new text is held
  under opaque tokens in a bounded (100-entry, oldest-evicted) map; a new file
  (`oldText: null`) opens the new side alone. For a v2 structured patch diff
  the host reverse-applies the captured patch to the current on-disk file
  (regular file, ≤ 10 MiB) to reconstruct the old side, so those two sides
  depend on that read; a truncated or invalid patch, a non-single-modify
  patch, or a failed reverse application is logged and not offered. The diff
  tab title is `<basename> (agent edit)` and opens as preview. Truncated
  captured diffs are refused with a log line.
- **Copy raw details.** Raw input/output are capped at 100 KB at capture; a
  truncated field is not copied. Copy writes the stored text through the host
  clipboard (`vscode.env.clipboard.writeText`) and never through webview
  clipboard APIs.
- **Tool cancel.** A v2 tool/terminal row's Cancel sends one advertised cancel
  for that item only while the capability is still advertised; a refusal is
  surfaced on the row (`This item can no longer be stopped.`) and never changes
  item state locally.
- **No project file tree.** The VSIX has no read-only project browser region
  and no editor-actions surface; file access from chat is the captured
  open-location snapshot and the captured diff above. The agent's own tools
  remain the only writers.
- **Attachments.** The shared composer's **Attach files** control opens a hidden
  multi-select file input in the webview. Client-side size pre-gating rejects
  an oversize pick before reading (`<name> is larger than 2 MB and was not
  added.` / the 8 MB image variant); accepted files are read in the webview
  and sent
  once as base64 bytes (`chat/attach-client-file` with the filename and an
  untrusted declared MIME) — no path or URI crosses the wire. The host decodes
  the bytes once, recomputes the size from the buffer, resolves the kind from
  the sanitized basename plus declared MIME (only magic-byte-sniffable image
  types resolve as images; other image types resolve as plain files), enforces
  the caps and sniffs image (PNG/JPEG/GIF/WebP) and audio magic bytes; nothing
  is retained on rejection, and host rejection reasons are reported visibly
  through the message bar (one entry per rejected file in a batch). Caps: 20
  attachments per chat, 2 MiB per file, 8 MiB per image, 20 MiB of held bytes
  per chat, and the same 20-attachment intent-validation bound. A pasted image arrives as raw bytes (`chat/attach-paste-image`) or
  as a copied `file://` URI that the host parses, stats (≤ 8 MB) and reads
  itself (`chat/attach-paste-uri`); any other scheme or read failure is a
  visible rejection, and accepted pasted bytes then follow the same sniff and
  caps path.
- **Send representation.** Every composer attachment is byte-bearing and has no
  trusted filesystem URI. At send time the host re-checks the caps and the
  connection's advertised prompt capabilities: an image requires
  `promptImage`, audio requires `promptAudio` and is re-sniffed, and a text
  file requires `embeddedContext` and a fatal UTF-8 decode, then becomes an
  embedded text block under a display-only `attachment://<id>/<name>` URI. A
  byte attachment never degrades to a `resource_link`: if any held attachment
  cannot be represented (unsupported kind, sniff/decode failure, missing
  capability, per-file or total budget) the whole send is refused before any
  prompt, the draft text and chips stay in place, and the failed chip carries
  its error.
- **Child scope.** Child-owned locations resolve under the child's own or
  inherited receipt-time directory. Child work has no byte path of its own: an
  attach or paste that names a child is refused (`This action is not available
  for a subagent.`).

## Sign-in

The native client advertises terminal authentication
(`clientCapabilities.auth.terminal`) on ACP v1 and v2, so both agent-type and
terminal-type methods are runnable. A chat auth flow is created when an RPC or
turn reports `authentication required` (or a retained establishment needs it),
and the auth card lists the advertised methods. With exactly one runnable
method such a flow starts it immediately; with several it waits for an explicit
pick. A repeated auth-required notification while a flow already exists is
ignored — the existing flow stays the authority for that chat.

- **Offered card.** When an agent that advertises `auth/status` reports
  `unauthenticated`, the chat offers the sign-in card before a request fails.
  No method starts by itself on an offered card; **Cancel sign-in** closes only
  the card, and a failed method keeps the card and the chat. When a request
  then really fails with auth-required, the offered card becomes that request's
  card. `auth/status` is asked after `initialize` and after sign-in or
  sign-out; `auth/status_update` replaces the whole snapshot, and an unknown
  state reads as unknown.
- **Account and sign-out.** While the agent advertises authentication status or
  accepts logout, the View options menu shows an **Agent account** section:
  the state (`Signed in`, `Not signed in`, `No sign-in needed`, `Sign-in
  status unknown`), the accounts in use (display only), **Sign in to the agent…** when
  signed out and a method exists, and **Sign out of the agent…** when logout is available
  (v1 `auth.logout`; on v2 a non-empty `authMethods` list). Sign-out asks first
  (`Sign out of the agent? It may end chats that are already running.`,
  **Stay signed in** / **Sign out**), reports `Signed out of the agent.` or
  `Could not sign out: <reason>.`, and does not raise the offered card again.
  Account names, emails and organizations are never logged and are removed
  from captured traffic.

- **Agent-type method.** `authenticate(methodId)` runs on the chat's own
  connection; success issues at most one guarded automatic retry of the
  retained establishment (never a prompt replay, never `session/new`).
- **Terminal-type method.** The host creates a VS Code terminal named
  `<displayName> (sign in)` with the chat's working directory, `shellPath` =
  configured command, `shellArgs` = definition args followed by the method's
  args, and environment precedence shell < definition < method. The terminal is
  revealed with `Terminal.show()` (which focuses it). Closing it with exit code
  0 marks authentication succeeded and reconnects the same chat; the auth
  card's **Return to chat** action reveals and focuses the owning chat
  (`chat/auth-return`). A non-zero exit or terminated terminal is an auth
  failure. Environment values are never logged.
- **Terminal launch review.** Before a terminal sign-in — chat or discovery —
  that adds arguments or environment variables runs, the host confirms
  (`Run <agent> in a terminal to sign in with “<method>”?`, **Run in
  terminal**). The dialog lists the added arguments and added environment
  variables as escaped literals; names that can change which programs run or
  which servers are trusted, such as `PATH`, `NODE_OPTIONS`, `LD_PRELOAD` or
  `SSL_CERT_FILE`, add a warning. Declining runs nothing and returns the card
  to the method pick; cancelling while the question is open launches nothing.
- **Reconnect refused until sign-in.** When the agent refuses to start during a
  reconnect until the user signs in, the chat stays open with its transcript,
  draft and queue. The refused process is gone, so only a terminal-type method
  can run; after it exits 0 the chat reconnects and restores the same session.
  An agent that lists no terminal method shows no card: the chat rests in the
  crashed state, and **Reconnect** works once the user has signed in with the
  agent's own command-line tool. A retry relaunches the agent through the same
  definition and consent checks as **Reconnect**.
- **Failure and cancel.** A cancelled or failed chat auth flow disposes its
  terminal and retires the flow; the chat is closed unless it retains an
  establishment (a historical open, or a chat waiting to be restored), in which
  case it stays open with its transcript and a recovery card for an explicit
  retry. `cancel` while merely waiting for a pick retires the flow without
  closing the chat. Discovery-tree sign-in is a separate controller and never
  touches chat flows (see **History**).
- If the agent advertises no auth methods, the error is surfaced plainly
  without a card loop.

## Optional interactions (forms and URLs)

The native client advertises `clientCapabilities.elicitation` as
`{ form: {}, url: {} }` — both modes together — and handles them in the shared
interaction cards on ACP v1 and v2.

- **Form mode.** Supported primitive schema fields render as checkbox, number
  (with bounds), single select and multi-select controls; declared defaults
  pre-populate them. The host re-validates every answer and rebuilds it from
  primitives before settlement; forged or invalid accepted content settles
  cancelled exactly once with a visible audit. A form with four or more fields
  and at least one control other than a checkbox or select shows the two-step
  **You are sending:** review; **Back** preserves the values. Every form
  offers explicit **Send**, **Decline** and **Cancel**.
- **Unsupported forms.** A required field with no renderable control keeps the
  supported fields visible but inert, names the gap and disables Send; Decline
  and Cancel remain. A schema with no renderable field at all shows
  Decline/Cancel only and is never auto-cancelled.
- **URL mode.** The full URL is rendered as inert text with the host
  emphasized and the URL in the title; nothing is prefetched. Only `http` and
  `https` targets are opened; non-https, Punycode, userinfo and IP-literal
  hosts show an advisory warning that does not disable **Open**. **Open**
  calls `vscode.env.openExternal` host-side; accept settles only when the
  opener resolves true. A failed or blocked open shows an inline failure, keeps
  the card pending and sends no acceptance.
- **Acceptance is not completion.** A settled URL accept shows **Opened** /
  **Waiting for the website to finish**; the agent's `elicitation/complete`
  flips it to **Interaction finished**. Completion is matched by opaque
  `elicitationId` on the owning connection.
- **Child and unknown interactions.** Child-owned forms and URLs are explicit
  cards in the displayed child's transcript and never auto-answer. Unlike the
  standalone browser (which auto-cancels unknown modes), the native client
  registers an unadvertised/unknown-mode elicitation request and keeps it
  tracked as a fallback card so it settles visibly. No auto-approval toggle
  ever answers an elicitation.

## Subagents

The native host advertises the `subagents` capability on ACP v1 (the v2
baseline carries no client marker) and projects announced child sessions from
the shared subagent tree — no second store, no second transport, no child
process and no child chat.

- Child rows appear nested under their root card in announcement order, with
  inactive children grouped under `Inactive subagents (n)`, the same parent
  rollup sentence, ancestor context and attention rollup as the shared model.
  Child rows are reachable from the Chats view, the Switch Chat Quick
  Pick and the Chat breadcrumb.
- Selecting a child replaces the Chat surface with the restricted child view
  (`Subagent · <title>`, ancestor breadcrumb, pinned assignment notice
  `This subagent's work is assigned by <parentTitle>.`). It shows the child's
  own timeline, state, usage/cost and pending requests; it has no composer,
  queue, draft, attach, rename, close, reconnect or prompt-setter control, and
  child commands are refused with `This action is not available for a
  subagent.`
- Child permissions, forms and URL elicitations are answered on their own
  cards once across the host; child cancellation goes through the shared
  observed-work confirmation (`Stop this subagent's work?`, **Stop
  work** / **Keep working**) and never cascades to descendants. Closing the
  root retires the tree once. Child location reads use the child's
  receipt-time directory, and captured tool items resolve under the displayed
  child's own scope. The shared child-copy contract and exact
  sentences are in `docs/WEBAPP.md` (**Subagents**) and
  `docs/SUBAGENTS-SPEC-V2.md`; only the browser's tab-local mechanisms do not
  apply here.

## Live health and recovery

- **Inactivity/stall health** is observe-only (see **Settings**): it publishes a
  warning card and a Chats line, never an attention rank, badge,
  cancel, restart, prompt replay or process spawn.
- **Crash.** A crashed agent keeps its transcript in a `Crashed` card with the
  shared `⚠ Agent process exited unexpectedly` row and its **Reconnect**
  button. No crash ever respawns on its own.
- **Restart the agent…** (stalled card or Chats menu) arms the
  shared confirmation (`Restart <agent> in <cwd>? The running turn stops
  immediately.`); only **Restart now** retires the captured generation. Arming
  revalidates current launch authority first (current agent definition and
  consent); a refusal shows one error and arms nothing. Confirm revalidates
  the captured generation. A stale or repeated confirmation restarts nothing
  and says so; a restart that fails posts the reason instead.
- **Reconnect** (`chat/reconnect`, crash row **Reconnect**) restores the same
  chat: it uses the current effective agent definition and existing consent
  (showing the consent card for the updated definition when needed), then
  reconnects the same chat through the shared guarded reconnect, preserving
  cwd, session id, transcript, queued rows and the draft, and restores the
  session through the connection's advertised `session/load` or
  `session/resume`. It never starts a new chat, never opens the folder picker
  and never replays a prompt. A failure is reported with one visible notice;
  an agent that cannot be started leaves the chat in the crashed state with its
  transcript, draft and queue, so **Reconnect** can be tried again. An agent
  that needs sign-in first is described under **Sign-in**.
- **Recovery cards.** The Chat shows the shared `restore-failed`, `gone`,
  `unsupported`, `Sign-in required` and **Start a new session** states.
  `recovery/retry` re-issues the retained establishment with the load overlay
  and **Cancel loading**; `recovery/new-session` arms the in-chat confirmation
  (`Start a new session with <agent> in <cwd>? The previous agent context will
  not carry over. Your unsent message will be kept.`, **Keep this chat**), and
  only the confirmed action creates the new chat with the same agent and
  directory. The old chat and transcript remain, nothing is auto-sent, and the
  draft moves only after the new chat is created and holding the view; a
  refusal posts `Could not start a new session: <reason>. Your unsent message
  is still in this chat.`; a stale confirmation posts `That new-session
  confirmation is no longer valid. Nothing was created.` A restored chat never
  restores child sessions and replays no prompt.

## Attention, unread and notifications

- **Unread** is a host-owned per-chat presentation fact. A chat becomes unread
  when content or a request arrives while it is not displayed in a visible
  Chat, also when it is the selected chat and the panel is hidden; the
  overview card shows an unread dot, and the first display replays the
  first-unseen marker position for the transcript scroll. That line carries the
  same "Since you left: …" summary as the web app and the terminal client when
  there is something to count (turns finished, failed tools, open questions and
  permission requests, also when a finished turn's unseen part has only tool
  rows), worded once in the shared module; it gives no count of changed files
  (D-100); changing it keeps the reader's scroll position and it is never a
  live region. While the first unseen place is above the view, the transcript's
  quiet **Back to last seen** control sits beside **Jump to latest** and
  follows the same shared rule: it returns to the marker and first unseen row
  (focusing the row from the keyboard), remembers the row only in the webview
  per chat without storing or sending it, and disappears when the place is
  reached, a message is sent, the chat is left or the row is gone; both
  controls are suppressed together and never overlap. No new key is added.
  Displaying a root never clears a child's unread; a displayed child clears only
  its own. Because there is one chat surface per window, read state is not split
  across tabs.
- **Attention ranking** orders overview cards and the Switch/Stop Quick Picks:
  needs-input / sign-in > crash / recovery > unread > other, creation order
  within a group. The root's own unresolved requests and descendants' requests
  both make it a Next-input owner; **Go to Next Chat Needing Input**
  reveals the owner without answering. A revealed target is revalidated against
  the live tree before presentation.
- **Attention toast.** One outstanding `window.showInformationMessage` toast per
  chat and attention episode, with the **Open chat** action.
  Its copy names only the chat identity and a snapshot count
  (`<title>: <n> request(s) need your answer`; sign-in variants `<title>:
  sign-in required` / `<title>: sign-in required — <n> request(s) waiting`).
  Bursts never stack or replace a toast; dismissal suppresses that episode
  (a new episode offers again after the outstanding promise settles). **Open
  chat** revalidates the live owner and reveals the owning root or
  child view: the root when it asks itself, else the subagent that asks. Presenter failure is logged, never treated as dismissal; when no
  Chat surface can be reached, requests are retained or cancelled only through
  the shared reachability rule.
- **Host messages.** Sticky/transient messages live in the host MessageCenter
  and render in the Chat message bar. A message marked `needsAction` that the
  panel cannot show (panel hidden, or another chat displayed) also raises a
  native notification once per key and episode (never for success; buttons
  carry the message's own actions plus **Open chat** for chat-scoped
  messages). Dismissals are persisted in
  `workspaceState["schaltpult.messageDismissals"]`. A command sentence raised
  from the Agents/Chats views or the palette shows in the bar while
  the panel is open, otherwise as a native info/error notification with the
  same catalog copy.

## Diagnostics and logging

- **Schaltpult** output channel: the level-filtered client log (default
  `info`, window-scoped). Each activation writes the version banner and
  activation facts. Milestones (agent ready, session ready, reconnect,
  authentication required, chat closed with duration, leftover child-process
  notices) are logged at `info`; `debug` adds the lifecycle, `wire`, `ui:`,
  `command:` and `settings:` traces and the agent's stderr with launch secrets
  redacted. `logLevel` filters this channel live; errors and level changes are
  always written. VS Code also writes the channel to disk.
- **Schaltpult Traffic** output channel: full JSON-RPC frames in both
  directions, only while `schaltpult.logTraffic` is true; opening it asks for
  confirmation first when logging is disabled. It is separate from `logLevel`.
  Captured traffic can include prompts, file contents and credentials; turning
  logging off stops capture but does not remove files already written.
- **Schaltpult: Debug Agent Definitions** builds a sanitized JSON report — platform,
  arch, PATH directories, workspace folders (name, path), the inspected
  `schaltpult.agents` layers, the catalog, last reported agent info and
  negotiated protocol records — and opens it as an untitled JSON document. It is
  an allow-listed projection only (no argument or environment values, no raw
  settings, no credentials), writes nothing to disk and logs one line.
- **Schaltpult: About** opens a modal information sheet with the display name,
  build version and license, and a **View License** action that opens the
  packaged `LICENSE.txt` (or the checkout `LICENSE`) as an untitled plaintext
  document.
- **Command failures** are typed failures raised through the message center (or
  the native notice when no panel is open) with one numbered error line in the
  log (`panel: error #N (...) ...`); **Details** reveals the log channel.
  Throws inside a command handler become an unexpected-failure message and are
  never silent.
- **Schaltpult: Settings** opens VS Code's Settings editor filtered to this
  extension (`@ext:<extension id>`); the inactivity card's **Warning settings**
  opens it filtered to `@id:schaltpult.inactivityWarningSeconds`.

## Reset settings and state

**Schaltpult: Reset Settings and State…** (Agents view overflow, sorted
last) is the single destructive maintenance command. It requires typing the
exact phrase `Yes, I want  to reset` (two spaces between `want` and `to`,
character-for-character; no trimming or case folding) in a non-focused-out
input box. An empty or different value keeps the prompt open; dismissing it
cancels and mutates nothing, and a later invocation prompts again. While the
prompt is open, a second invocation does not open a second prompt. Once
accepted, the command commits — it has no programmatic bypass (arguments are
ignored) and no step failure prevents the reload:

1. all live stores are latched one-way (history, capability cache, options
   cache, model favorites, commands cache, consent, message dismissals, chat
   location, display modes) and pending durable writes are drained;
2. configuration handlers are quiesced for the rest of the activation;
3. every contributed `schaltpult.*` setting is removed from the user/global and
   workspace layers wherever it is defined; the folder layer is cleared only
   for folder-capable scopes (all current keys are window-scoped, so none); a
   remote window repeats one global removal at most twice when a second
   user-level value remains; language-overridable language values are cleared;
   policy-locked values are reported as skips, not failures;
4. every key in `workspaceState` and `globalState` is cleared;
5. the live webview document is asked to clear its persisted renderer state
   (`setState(undefined)`) and must acknowledge within 1 s; unavailable or
   timed-out webview state is skipped with a note;
6. any failure is reported in a modal error naming the failed surfaces and
   stating that the window will reload; a skipped policy value is not a
   failure;
7. the window reloads (`Developer: Reload Window`). A failed reload is shown in
   a modal error. Open chats and running turns end because the window reloads.

The reset copy states that user settings of the current profile (and, in a
remote window, on the remote) and this workspace's settings are removed, that
this workspace's stored state and the profile-wide display modes are removed,
and that other workspaces and profiles are unaffected.

## Commands and keybindings

All contributed commands are prefixed `Schaltpult:` in the Command Palette.

| Command id | Title |
|---|---|
| `schaltpult.showLog` | Schaltpult: Show Log |
| `schaltpult.showTraffic` | Schaltpult: Show Protocol Traffic |
| `schaltpult.resetAll` | Schaltpult: Reset Settings and State… |
| `schaltpult.about` | Schaltpult: About |
| `schaltpult.openSettings` | Schaltpult: Settings |
| `schaltpult.permissionRules` | Schaltpult: Always Allowed |
| `schaltpult.connectToAgent` | Schaltpult: Connect to Agent |
| `schaltpult.addAgent` | Schaltpult: Add Agent Definition |
| `schaltpult.removeAgent` | Schaltpult: Remove Agent Definition |
| `schaltpult.editAgent` | Schaltpult: Edit Agent Definition |
| `schaltpult.debugAgentsConfig` | Schaltpult: Debug Agent Definitions |
| `schaltpult.newConversation` | Schaltpult: New Chat |
| `schaltpult.switchChat` | Schaltpult: Switch Chat |
| `schaltpult.cancelCurrentTurn` | Schaltpult: Stop Turn |
| `schaltpult.stopChat` | Schaltpult: Stop and Close Chat |
| `schaltpult.openChatPanel` | Schaltpult: Open Chat Panel |
| `schaltpult.openChatInEditor` | Schaltpult: Open Chat in Editor |
| `schaltpult.moveChatToSidebar` | Schaltpult: Move Chat to Sidebar |
| `schaltpult.setAgentMode` | Schaltpult: Set Agent Mode |
| `schaltpult.setAgentModel` | Schaltpult: Set Agent Model |
| `schaltpult.chooseHistoryFolder` | Schaltpult: Choose History Folder |
| `schaltpult.copySessionId` | Schaltpult: Copy Session ID |
| `schaltpult.forgetSession` | Schaltpult: Forget Session |
| `schaltpult.loadMoreSessions` | Schaltpult: Load More Sessions |
| `schaltpult.refreshSessions` | Schaltpult: Refresh Sessions |
| `schaltpult.overview.newConversation` | Schaltpult: New Chat from Overview |
| `schaltpult.overview.findConversation` | Schaltpult: Find Chat |
| `schaltpult.overview.nextInput` | Schaltpult: Go to Next Chat Needing Input |

The palette hides `editAgent`, `copySessionId`, `forgetSession`,
`loadMoreSessions`, `overview.newConversation`, `overview.findConversation` and
`debugAgentsConfig`; `openChatInEditor` and `moveChatToSidebar` are shown only
according to the chat location. Internal commands not contributed to the
palette route validated view/command inputs: `schaltpult.openSession`,
`schaltpult.grantAgentAccess` and `schaltpult.treeAuthenticate`.

View-title menus: Agents carries **New Chat**, **Refresh Sessions**,
**Add Agent Definition**, **About**, **Settings**, **Debug Agent Definitions**,
**Choose History Folder** and the trailing **Reset Settings and State…**;
Chats carries **New Chat from Overview**, **Find Chat** and
**Go to Next Chat Needing Input** (only while a chat needs input); Chat
carries **Open Chat in Editor**; the chat
editor tab's title carries **Move Chat to Sidebar** while it is active.

The single keybinding is <kbd>Escape</kbd> → **Stop Turn**, active
only while a turn is in progress, the chat webview holds keyboard focus, and no
renderer popup, load overlay or overview-local UI is open. The renderer consumes
Escape locally first for open popups/menus and for **Cancel loading** over the load
overlay.

## Appearance, accessibility and shared UI

- The views use the shared plain-DOM components and VS Code theme tokens
  (`--vscode-*`); there are no hard-coded theme palettes or bundled fonts in the
  VS Code surfaces. State is always conveyed by text as well as colour, focus
  outlines use `--vscode-focusBorder`, interactive targets follow the shared
  minimum sizes, forced colours and `prefers-reduced-motion` are honoured, and
  the composer/status bar keep their bottom anchor at narrow widths.
- Presentation string ownership stays host-side: the webviews render host-built
  snapshots/frames and emit validated intents; they never parse wire data or
  choose policy. The shared Chat renderer is the same component as the
  browser's, with host presentation capabilities chosen per host (native
  captured diff review; the browser's upload-byte, receipt and failed-work
  surfaces are not enabled in the VS Code shell).
- The unified launcher, agent form, consent card, auth card, permission cards,
  elicitation forms, queue strip, recovery cards, child view and status bar are
  the same shared components as the standalone web app; their copy contracts
  are listed in `docs/WEBAPP.md`.

## Verification

- `npm run test:unit:priority` (fast P tier) after every change,
  `npm run test:unit:exhaustive` for P+E, and `npm run test:unit:all` for the
  full suite (see `AGENTS.md`; tier manifest in `test/test-tiers.json`).
  Renderer tests use the one shared fake-DOM harness. Packaging freshness is
  checked with `ACP_VERIFY_PACKAGE=1 npm run test:unit:all`, which byte-compares
  the packaged host (`extension.js`), renderer (`webview.js`) and Windows
  bridge against the working tree; the installer preservation suite runs in the
  same gate.
- `npm run test:vscode` first builds the webviews and runs the Playwright
  renderer/webview suites (the soak-budget configuration first, then the rest);
  see `AGENTS.md` for how to target subsets.
- The documented release-validation workflow defines the Linux and
  native-Windows job chains, including the packaged-byte freshness gate and the
  Chrome webview specs. Without a configured runner those jobs are the release
  procedure, not executed CI evidence.
- Installed-editor verification is a separate manual gate: a fresh VSIX must
  install and run without the standalone server (consent, chat streaming,
  parallel switching, permissions, cancellation and stop/teardown). Record the
  editor version, revision, artifact hash and observations; automated passes
  do not establish this gate.

## Limitations and non-claims

- **One window, one chat surface.** Each window has its own extension host,
  registry and chats; `workspaceState` is per workspace. There are no saved
  projects, no multiple project tabs, no concurrent per-window views of one
  project, no clone-ticket tab duplication, no per-tab drafts or scroll
  contexts, and no cross-host sharing of settings, history, favorites or
  consent with the standalone web app.
- **No transcripts, no durable work.** Session metadata, cached capabilities,
  options and commands, consent, favorites, display modes, message dismissals
  and the chat location are persisted; transcripts, drafts, attachments, the
  prompt queue, stopped work, failed sends and discovery operations are not.
  A window reload or extension restart restores metadata only and never
  auto-opens, auto-replays or auto-spawns. There is no retained stopped-work
  surface, no chat-owned failed-work inbox and no cross-tab submission receipt
  system; failed sends behave as described under **Chat workflow**.
- **No project browser.** The VSIX has no read-only project files region, no
  chat Attach from a file tree, no file editing or saving from Webview content,
  and no repository-wide source-control view. Captured location snapshots and
  captured diffs are read-only views, not the file editor's own document.
- **No client-side privileged services.** The client never advertises
  `fs.readTextFile`/`fs.writeTextFile`, client `terminal/*` or MCP server
  configuration.
  Agent file access and edits are the agent's own tools. The extension is not an
  OS sandbox: agents run with the user's OS permissions.
- **No automatic continuity.** There is no automatic agent startup, prompt
  replay, reconnect to an old generation, session restore after a window
  reload, or retained replay of a prompt/answer; `shutdown` skips the optional
  graceful close RPC, and every explicit stop/close is chat-scoped.
- **Telemetry and diagnostics.** Telemetry is the built-in VS Code logger with a
  no-op sender (no remote backend); traffic capture is default off and, when
  enabled, is written to VS Code's output-channel log files on disk. Turning
  logging off does not delete files already written.
- **Negotiation and capability gaps** are the shared ones documented in
  `docs/ACP-FEATURE-MATRIX.md` (for example no client
  filesystem or terminal methods and no MCP server configuration;
  unknown/unsupported updates render as visible diagnostic rows rather than
  being dropped). The browser-only project file browser and cross-tab
  upload-handle store are absent by design.
- **Evidence limits.** Automated renderer tests run in Chromium; the
  release-validation workflow definitions are not executed CI evidence without
  a configured runner; an installed-editor smoke, native Windows validation of
  the final artifact and assistive-technology behaviour remain pending until
  recorded by an operator (`docs/RELEASE.md`). This document does not claim
  those results.
