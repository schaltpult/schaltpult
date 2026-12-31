# Schaltpult

[![One chat, three screens: started in the browser, approved on the phone and finished in the terminal](https://schaltpult.github.io/marketplace/tour-poster.png)](https://schaltpult.github.io/marketplace/tour-demo.webm)

Agent Client Protocol client — run AI coding agents as Schaltpult chat
sessions, either inside VS Code (webview views or a chat editor tab) or in a
local browser (standalone web app). Both surfaces share the chat, connection
and history core; only the delivery differs.

**Run Schaltpult and the agents it spawns inside a sandbox — ideally a
dedicated virtual machine.** Both surfaces spawn real agent processes that
run locally under your user account and credentials. Also, keep backups. This is 
good practice for any agents. You've been warned.

## VS Code extension

[![Schaltpult chat in the VS Code sidebar](https://schaltpult.github.io/marketplace/vscode-chat.png)](https://schaltpult.github.io/gallery/vscode/)

1. Install the VSIX  (VSCode Marketplace: https://marketplace.visualstudio.com/items?itemName=schaltpult-dev.schaltpult, Open VSX: https://open-vsx.org/extension/schaltpult-dev/schaltpult)
2. Open the **Schaltpult** view in the Activity Bar.
3. Define at least one agent: run **Schaltpult: Add Agent Definition** from the
   Command Palette, or set `schaltpult.agents` in your settings. For example:

   ```json
   "schaltpult.agents": {
     "my-agent": { "command": "my-agent", "args": ["--acp"] }
   }
   ```

   The agent must speak ACP over stdio.
4. Pick an agent card, accept the consent prompt, choose a working directory,
   and chat.
5. Optional: **Schaltpult: Open Chat in Editor** (or the button in the Chat view title)
   moves the chat into an editor tab; **Schaltpult: Move Chat to Sidebar** (or closing
   the tab) moves it back. It is the same chat either way: the messages, running
   turns and drafts carry over, and the location is remembered per workspace. Set
   `schaltpult.defaultChatLocation` to `sidebar` (default) or `editor` to pick where
   chats open in workspaces with no remembered location.

Full specification: `docs/VSCODE.md`.

## Standalone web app

[![Schaltpult chat in the standalone web app](https://schaltpult.github.io/marketplace/webapp-chat.png)](https://schaltpult.github.io/gallery/webapp/)

The same agent chats in a browser instead of a webview panel: a local server
serves the app over loopback HTTP + WebSocket and spawns the same agent child
processes. Full specification: `docs/WEBAPP.md`.

The same server also has a terminal client (`npm run build:standalone`, then
`npm run start:tui`). Its menu gives a link that continues the chat in the
browser, and can keep the server running after you quit. Full specification:
`docs/TUI.md`.

**All your projects in one place.** The web app and the terminal client show the
running agents of every project on the server, grouped by project, and the saved
sessions of each. One click goes to a chat in another project; the agents you
leave keep working, and your drafts wait for you. The bell and the notifications
cover all projects, so you see where an agent needs an answer.

> **Run it sandboxed.** The server spawns real agent processes under its user
> account and credentials. There are no per-user accounts; an optional
> single-operator password gate can be enabled locally. Run the web app and its
> agents inside a sandbox — ideally a dedicated virtual machine — especially
> when working on untrusted repositories or with untrusted agents.

```bash
npm run build:standalone # server, web app and terminal client
npm run set-webapp-auth # optional: prompts for a username/password, writes auth.json
npm run start:web    # prints http://127.0.0.1:<port>/#<one-time-token>
node dist/server/main.js    # same, without npm
```

Run `node dist/server/main.js --help` (or `-h`; with npm: `npm run start:web -- --help`)
to list every server option and exit without starting the server.

The standalone package (`npm run package:standalone`) holds the server, the web
app and the terminal client, already built: extract it and run
`bin/schaltpult-web` or `bin/schaltpult-tui`. They use Node, or Bun when Node is
not installed; `--node` or `--bun` chooses one. All other options go to the
program, for example `bin/schaltpult-web --port 8080`.

**Node ≥ 24** is the recommended runtime for the server and the terminal client.
**Bun ≥ 1.5** is supported through the packaged launchers, which keep Bun from
loading `bunfig.toml` and `.env` from the current directory. Working from a
checkout needs Node. Details: [docs/RUNTIME.md](docs/RUNTIME.md).

- **Loopback by default.** The server prints a URL carrying a one-time fragment
  token on stdout at startup (one line per bound address for a wildcard bind);
  the page exchanges it for a session cookie on first load. `--port`/`--host` override the bind;
  binding a non-loopback address is explicit network exposure and prints a warning on stderr.
- **Phone layout.** At widths of 600 px or less the web app collapses the rail
  to an icon strip and opens each region in a drawer. To use it from a phone,
  connect the phone and server over a VPN — **WireGuard in particular** — and
  reach the server through the tunnel. **Do not open or port-forward the
  Schaltpult port:** it has no per-user accounts and speaks plain HTTP.
- **No per-user accounts.** The token and cookie gate transport access only,
  and there are no per-user accounts or identity. An optional single-operator
  username/password gate can be enabled locally with `npm run set-webapp-auth`
  (writes `~/.config/schaltpult/auth.json`; one shared credential, still no
  per-user accounts). The server speaks plain HTTP: password sign-in is safe
  only over loopback, inside a VPN such as WireGuard, or over an SSH-forwarded
  port — the password is visible on any other network path. Anyone who can
  reach the server can drive your agents under its user account and credentials,
  so keep it bound to loopback and off public or shared-network IPs. For remote
  access, use a VPN such as WireGuard; otherwise put an authenticating reverse
  proxy in front (presenting the loopback `Host`/`Origin` the server expects —
  see **Authorization** in `docs/WEBAPP.md`) instead of exposing the server.
- **Platforms.** Developed and tested on Linux. macOS will probably work but
  is untested. On Windows, use **WSL2**: run the server and its agents inside
  WSL2 (which doubles as the recommended sandbox) and open the printed
  `127.0.0.1` URL in the Windows browser. A native Windows server is not
  recommended.
- **Agent definitions and state.** Definitions come from `SCHALTPULT_CONFIG`
  (default `~/.config/schaltpult/agents.json`) plus per-project overrides;
  saved projects, consent grants, settings and history live under the
  application state root (`SCHALTPULT_STATE_DIR`, else
  `$XDG_STATE_HOME/schaltpult`, else `~/.local/state/schaltpult`). Nothing is
  written inside a project repository.
- **Browser-only surfaces.** Multiple tabs per project (shared facts, per-tab
  input), a read-only project files region, reconnect with full-snapshot
  resume, submission receipts, a queue shared across tabs, duplicate tab, and
  retained failed/stopped work. Local execution, consent and permission
  semantics are identical to the extension.

## How execution works

- **Local execution by default.** An agent definition spawns a local child process on
  your machine (the VS Code host, or the web app server). There is no remote-execution mode;
  pointing an agent definition at a remote wrapper command is your responsibility,
  not the extension's.
- **Literal argv, no shell.** Agent definitions pass `command` + `args` as a
  literal argument array (`shell: false`) — `schaltpult.agents` in VS Code
  settings, the global/per-project `agents.json` layer in the web app.
  Example — a remote wrapper agent definition:

  ```json
  "schaltpult.agents": {
    "my-agent": { "command": "ssh", "args": ["host.example", "agent", "--acp"] }
  }
  ```

  Empty arguments (`""`), quotes, and whitespace are preserved exactly; the editor's
  argument-list editor shows each argument on its own line.
- **Consent.** The first launch of each `(name, command, args, env)` identity asks for
  explicit consent: the agent runs under your user account and credentials in the
  chosen working directory. Changing the command, arguments or environment re-asks. Updates to the
  agent do NOT trigger re-asks.
- **Permissions.** With `schaltpult.autoApprovePermissions: "ask"` (default) the agent's
  permission requests render as cards you answer explicitly. `allowAll`
  auto-answers with the agent's first allow option and records an audit card.
  In the web app the same knobs (permission handling, inactivity warning, log
  level) live in the Settings view.
- **Display modes.** In VS Code `schaltpult.responseReasoningDisplay` and
  `schaltpult.responseToolCallDisplay` (default `auto`, user-level) set the starting
  mode of the Reasoning / Tool calls toggle in every new chat; malformed values fall
  back to `auto`. A toggle you click sets that chat's mode for the session, and your last click is
  remembered (user-level) as the starting mode of new chats, across restarts.
- **Traffic privacy.** In VS Code `schaltpult.logTraffic` (default `false`, opt-in) logs every
  JSON-RPC frame — including message content — to the **Schaltpult Traffic** output
  channel. `Schaltpult: Show Log` / `Schaltpult: Show Protocol Traffic` open the log/traffic
  channels. In the web app, the opt-in traffic toggle and its views live in the
  Diagnostics drawer.
- **Log level.** In VS Code `schaltpult.logLevel` (`error` | `warn` | `info` | `debug`,
  default `info`, window scope) sets the least severe level written to the **Schaltpult**
  output channel; **Schaltpult Traffic** is controlled separately by `schaltpult.logTraffic`.
  In the web app the global `logLevel` setting (default `info`) filters the server's stderr
  log; it applies immediately after save or removal and on restart after a hand edit, and
  is not synchronized with VS Code. Error lines and level-change lines are always written
  in both hosts, as is the VS Code version banner. At the default `info`, each chat logs a
  few milestones under a `[chat=<id> generation=<n>]` prefix: one startup line per host
  (version, runtime, log level), `agent ready` (agent name and version, ACP version, duration), one `session ready`
  line per new, loaded, resumed or restored session (mode, session ID, duration),
  `reconnect started`, `authentication required`, `chat closed` with its duration, and a
  notice when closing waits for leftover child processes of the agent. A crashed agent is an
  `error` line with its exit code or signal, a chat that fails to start or reopen is one
  `error` line, and a failed turn is a `warn` line; none of them carries the agent's
  stderr or any message text. At `debug`, each chat also logs its
  lifecycle: process spawn, initialize and protocol negotiation, agent capabilities, session
  requests, applied session options, prompt submitted/sent (block counts and types only),
  time to the first response, tool calls (ID, kind, status, duration), turn ended (outcome,
  duration, counts), permission requests, and chat open/close with the close reason. It also
  logs one line per protocol message (method, ID, size, duration; streamed chunks are
  summarised), UI command, VS Code command or HTTP request, raised message, discovery step
  and settings change. Prompts, responses, tool titles and arguments are never logged; the
  agent's own stderr is, at `debug` only, with launch secrets removed.

## Chats

- **Fork and branch.** When the agent advertises `session/fork` and can replay
  a session, the chat's View menu offers **Fork chat** to copy the whole
  chat into a new chat with its own agent process. Message row actions
  copy the chat up to a point: **Edit in new chat** beside a prompt
  puts that prompt into the new chat's composer (attachments are not carried
  over), and **Fork from here** under a reply copies through that reply.
  The agent announces the positions; without announced positions the whole chat
  can still be forked when the agent supports it.
- **Go back to a prompt.** With an ACP v2 agent that advertises
  `session/rewind`, **Edit here** on a prompt asks first, stops running work,
  removes the prompt and everything after it in this chat, and puts the prompt
  back into the composer above any text already typed. Files changed since then
  stay as they are, attachments are not carried over, and a waiting queue stays
  paused. A rewind the agent makes on its own is applied too.
- **Add to chat.** In VS Code, the context menus of the editor and the explorer and
  the light bulb at a problem add a selection, files or problems to the message.
- **Background tasks.** On ACP v2, a `N background tasks` indicator opens a list
  of work the agent reports running outside the turn: tool calls, terminals
  and subagents, with name and status. Selecting a row opens its timeline row,
  terminal or subagent view; **Stop** appears where the agent offers
  cancellation. Overview cards show the count, closing a chat with running
  tasks asks first (and asks again only for new work), and a listed tool call
  stays live and stoppable after a turn ends or a session is reopened.

## Sign-in and agent account

- **Sign-in cards.** When a request reports that authentication is required, or
  an agent that reports its status says you are signed out, the chat shows its
  sign-in card. Agent-type methods run on the chat's connection. Terminal-type
  methods run in a VS Code terminal in the chat's working directory and
  reconnect the chat when login exits 0; the web app has no terminal and shows
  those methods as manual guidance. In the web app, an agent that lists no
  usable method says to sign in with its own command-line tool and offers
  **Reconnect**. A reconnect that needs sign-in, or that cannot start the agent,
  keeps the chat open with its draft and queued prompts.
- **Account and sign-out.** Agents that advertise authentication status report
  the current account and state, kept up to date. The chat's View menu shows
  the account with **Sign in to the agent…** when signed out and **Sign out of
  the agent…** when the agent accepts logout; sign-out asks first because the
  agent may end running chats. Closing or cancelling an offered sign-in card
  never closes the chat, and no method starts by itself from that card.
- **Terminal sign-in approval.** In VS Code, before a terminal sign-in that adds
  arguments or environment variables runs, the card shows what it adds and
  waits for approval; variables that can change which programs run (such as
  `PATH` or `NODE_OPTIONS`) carry a warning. Declining or cancelling runs
  nothing. Environment values and account details (names, emails,
  organizations) are never logged, and account details are removed from
  captured traffic.

## History and recovery

- Session **metadata only** (title, agent, cwd, timestamps, session ID) is
  persisted via VS Code workspace state. **Transcripts are not persisted** — there
  is no restart transcript store; after a VS Code restart, reopening a session
  re-establishes it through `session/resume` (or `session/load`) on the agent.
- A session is recorded in history when its first prompt is sent (direct or
  queued), not when its turn ends.
- The history tree lists sessions per agent **and history folder**. Use
  `Schaltpult: Choose History Folder` (also in the tree's context menu) to switch
  folders; changing `schaltpult.defaultWorkingDirectory` re-scopes the tree, and rows
  always belong to the folder they were listed from.
- **Load vs resume:** reopening a past session restores the agent-side session
  (`session/resume` keeps the existing transcript when the agent supports it;
  otherwise `session/load` replays the stored history into a fresh session view).
  Rows marked *session gone* mean the agent no longer knows that session.
- If authentication is required mid-workflow, the chat shows a sign-in state; the
  sign-in terminal is revealed and focused, and the card's **Return to chat**
  action returns you to the owning chat when sign-in completes, fails, or
  is cancelled. Failed reopens/restores offer
  explicit **retry**, **reconnect-and-restore**, or **start a new session**
  choices; an unsent draft is preserved where recovery is safe.
- In the standalone web app, the history tree is per selected project folder with
  explicit reopening after a server restart; see `docs/WEBAPP.md` (**History**).

## Inactivity warning

- After `schaltpult.inactivityWarningSeconds` (default **300**) without meaningful
  agent activity in a running turn, the Chat shows a **possibly stalled**
  warning with **Stop turn** and **Restart the agent…** actions. This is a tuning
  heuristic, **not an ACP deadline and not evidence of failure** — long silent
  computation can be perfectly healthy.
- **What counts as progress:** accepted agent messages, tool calls/updates,
  plan changes and usage changes for the live session of the owning turn.
  Duplicate no-op status/usage frames, titles, options/commands, stderr
  output, traffic logs and your typing are not progress.
- **What is not counted:** time waiting for your input (permission or
  elicitation cards), sign-in, setup, session loading, or an idle chat. A
  requested cancellation with nothing pending for you stays observable.
- **The warning is observe-only.** Expiry alone never cancels, kills,
  restarts, replays a prompt, selects a chat or settles anything — only your
  explicit Cancel (the existing idempotent cancel) or confirmed Restart
  (which names the chat) act.
- **What Restart does:** it stops the running turn, starts a fresh agent
  process for the same chat, and restores the saved session when the
  agent supports it. Your prompt is never resent. **Dismiss** hides the card
  for the current stalled turn; a later stall shows it again.
- Set the value to `0` to disable the warning. Negative or non-numeric values
  fall back to the default with a diagnostic in the Schaltpult log. Changes apply
  live, without a reload (the web app's watchdog re-derives the threshold on
  its next evaluation, keeping elapsed progress). In the web app the field is
  pre-validated to a whole number of seconds between `0` and `86400` — `0` is
  a stored value meaning *disabled*, distinct from an absent key — and a
  corrupt stored value falls back to the default with a diagnostic.
- **Where to change it:** **VS Code:** `Schaltpult: Settings` in the Agents
  view's `...` menu opens the stock Settings editor filtered to this
  extension, or use **Warning settings** on the warning card itself. **Web
  app:** the Settings view — reachable from the welcome screen, a live chat,
  or the warning card's **Warning settings** — edits the same key (minus the
  `schaltpult.` prefix) across a global layer and per-project overrides,
  showing each key's effective value and defining scope; a project override
  shields that project's chats from a later global change.

## Development

- **Node ≥ 24** is the development tooling baseline (separate from the runtime
  `engines.vscode: ^1.125`). `bun --bun run test:unit:bun` runs the server and
  terminal client unit tests under Bun.
- `npm install` · `npm run typecheck` · `npm run build:vscode` · `npm run test:unit:all` ·
  `npm run package` (VSIX) · `npm run test:vscode`
  (renderer/webview suite, run `npm run build:vscode` first).
- Standalone web app: `npm run build:standalone` · `npm run start:web` ·
  `npm run set-webapp-auth` (optional password sign-in) · `npm run test:webapp`
  (Playwright suite; its pre-step typechecks and
  builds the server + webapp).
- Website tutorials: `npm run tutorials` (or `tutorials:vscode` /
  `tutorials:webapp` / `tutorials:tui`) captures the step screenshots for VS
  Code, the web app and the terminal client and regenerates
  `website/src/content/docs/tutorials/*.mdx` from `scripts/tutorials/content.mjs`.
- Website: `npm run build:website` builds `website/dist` (generating missing
  screenshots/videos/tutorials once), `npm run build:website-incl-assets`
  regenerates every screenshot, video and tutorial surface first, and
  `npm run website:shots` saves visual checks of the built site to
  `temp/website-shots/`.
- Contributor rules live in `AGENTS.md`: renderer unit tests must use the shared
  `test/support/fakeDom.ts` harness (never private `Element` stubs), and any
  fixture that spawns a real child must kill it when later setup throws. The unit
  suite runs without forced exit — a hung summary means a leaked handle, never
  `exit: true`.

## Documentation

- Troubleshooting: `docs/TROUBLESHOOTING.md`
- VS Code extension specification: `docs/VSCODE.md`
- Standalone web app specification: `docs/WEBAPP.md`
- Terminal client specification: `docs/TUI.md`
- ACP feature matrix: `docs/ACP-FEATURE-MATRIX.md` (condensed version on the
  website: https://schaltpult.github.io/reference/acp-support/)
- Node and Bun: `docs/RUNTIME.md`
- Release/packaging guide: `docs/RELEASE.md`
