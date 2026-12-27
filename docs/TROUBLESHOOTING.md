# Troubleshooting — Schaltpult

Current, command-accurate guidance for the shipped workflows. Historical phase
evidence is not rewritten by this document.

## Agent fails to spawn / "spawn ENOENT"

- The `command` in your `schaltpult.agents` agent definition is resolved from VS Code's
  environment, not an interactive login shell. A command installed via a
  version manager (nvm, mise, …) may be missing when VS Code was launched from
  the desktop.
- **PATH check:** start VS Code from a terminal (`code .`) so the shell PATH is
  inherited, or use an absolute path in the agent definition:

  ```json
  "schaltpult.agents": { "demo-agent": { "command": "/home/you/.local/bin/demo-agent", "args": ["--acp"] } }
  ```

- Arguments are a literal array — never quote or escape them as a shell string.
  An empty argument is the string `""`, not an omitted one.

## Logs on disk (VS Code)

VS Code and VSCodium write every extension output channel to a plain-text file
on disk, even when the Output panel is closed, and an extension cannot turn that
off. This includes **Schaltpult** and, with `schaltpult.logTraffic` enabled,
**Schaltpult Traffic**, whose files hold full messages (prompts and agent
answers) and cause continuous disk writes while agents stream. Turning the
setting off does not delete files already written. Lines below the chosen
`schaltpult.logLevel` are never written. To find the files, run **Developer:
Open Extension Logs Folder**; the output channel files are in the sibling
`output_logging_*` folder of the same `exthost` folder. The web server instead
logs to stderr, and its traffic capture is held in memory only (a bounded ring
per project, never persisted).

## Protocol handshake failures

- The agent must speak ACP over stdio and be started with its ACP mode/flag
  (commonly `--acp`). Launching it without that flag produces an immediate
  protocol/framing error.
- If a chat hangs at initialization, `Schaltpult: Show Protocol Traffic` (after opting
  in to `schaltpult.logTraffic`) shows the raw JSON-RPC frames in both directions.
- A mismatched ACP SDK version can reject `initialize`; check the agent's
  `agentInfo` version in the traffic log.

## Discovery failures / missing agents

- When diagnosing a failed discovery or a missing agent/session listing, select
  the `debug` log level: the discovery agent's stderr is mirrored at `debug`
  only and is hidden at the default `info`, so the cause may not appear in the
  log. In VS Code set `schaltpult.logLevel` to `debug`; in the web app set
  **Logging → Log level** to `Debug` in Settings (global only; it filters the
  server's stderr log). Set it back to `info` afterwards — `debug` also emits
  per-event traces and raw agent output. At `info` a chat logs only milestones:
  the startup line, `agent ready` (agent name and version, ACP version, duration), `session ready` (mode, session ID,
  duration), `reconnect started`, `authentication required`, `chat closed` with
  its duration and a notice when closing waits for leftover child processes. A
  crashed agent (exit code or signal), a chat that fails to start and a failed
  turn appear as `error` or `warn` lines, without the agent's stderr. Per chat
  `debug` also logs the lifecycle
  (grep `chat=<id>`): process spawned, initialize and negotiated protocol,
  recognised agent capabilities, applied session options, prompt submitted and
  sent (block counts and types only, never text) or why it was not sent, time to
  the first response, each tool call's ID, kind, status and duration (never its
  title or arguments), turn ended with outcome, duration and counts, permission
  requests and answers, and chat opened/closed with the close reason, whether
  `session/close` was sent, and whether closing waits for leftover child
  processes of the agent. `wire` lines show every protocol message by method,
  ID, size and duration, with the ACP session ID (a run of streamed chunks is
  one summary line); at `initialize` they also show the capabilities that client
  and agent advertise. `ui:`, `command:`, `http:`, `message:` and `settings:`
  lines show what the app was asked to do. The agent's own stderr is included at `debug`
  with launch secrets removed, but the agent decides what it writes there, so
  check the log before sharing it. Failed discovery listings themselves
  are still logged once as `error` lines at every level.

## Authentication

- **Terminal sign-in:** the sign-in terminal is revealed and focused when the
  agent requests terminal authentication; complete (or cancel) the flow there
  and use the auth card's **Return to chat** action to go back to the owning
  conversation. If you closed the terminal, cancel the sign-in state in the
  chat and retry.
- **Reconnect asks for sign-in:** the chat stays open. In VS Code, complete the
  terminal sign-in and the chat reconnects by itself. Without a sign-in card, or
  in the web app, sign in with the agent's own command-line tool, then choose
  **Reconnect**.
- **"Authentication required" while opening history:** the chat keeps the
  original session-open intent; after sign-in the retained open is retried
  once automatically — the same session is reopened rather than silently
  starting a new one. If that fails, choose **Retry opening this session**.
- **Chat sign-in methods:** the chat's auth card lists the advertised methods;
  with one runnable method the flow starts immediately, with several it waits
  for a pick.
- **Discovery-tree sign-in:** a native Quick Pick lists the advertised methods;
  `Escape` cancels cleanly. Discovery-tree authentication is scoped to the
  agent + history folder, separate from chat authentication.

## Restore/recovery states

- **"Session gone"** — the agent no longer knows that session (fresh agent
  process, cleared state). The card reads `This session is no longer available.
  Start a new session to continue.` and offers **Start a new session** (with
  confirmation) only.
- **Unsupported restore** — the replacement connection advertises neither
  `session/load` nor `session/resume`; the chat says so explicitly and offers
  **Start a new session**, with no retry.
- **Failed restore / failed historical open** — the previous context is kept on
  screen. A failed historical open offers **Retry opening this session**; a
  failed restore offers **Reconnect and restore**; both also offer **Start a
  new session**. Uncertain prompts are never replayed automatically; an unsent
  draft is preserved where recovery is safe.
- After a VS Code restart there is no stored transcript: metadata only was
  persisted, and reopening re-establishes the session through the agent.

## The web app server does not start: "already uses"

Another Schaltpult server uses the same state directory. Use or stop that one,
or set `SCHALTPULT_STATE_DIR` to another absolute directory. On Windows, or when
the message says so, a lock left by a crashed server may have to be deleted by
hand: `server.lock` in the state directory.

## History folder problems

- **Stale folder / rows from another folder:** rows always carry the folder they
  were listed from. Changing `schaltpult.defaultWorkingDirectory` (or the workspace
  folders) retires the old listing; if the tree looks stale, use
  `Schaltpult: Refresh Sessions`.
- **Same-basename folders:** hover a row for the full path tooltip — agent rows
  name the history folder and session rows their folder, so two folders named
  `src` are distinguishable.
- `Schaltpult: Forget Session` removes **metadata only** (never agent-side state) and is
  available from the Agents view rows, not the Command Palette. To remove the
  agent's own record, use **Delete Session at the Agent…** on the row.

## Agent options / mode / model

- Options cards follow the agent's advertised modes/models; if the agent does not
  advertise them, the card is not shown — that is the protocol contract, not a bug.
- A failed option write rolls back to the current effective value and reports
  the failure instead of half-applying.

## Webview/browser problems

- If the panel renders blank or controls misbehave, reload the webview
  (`Developer: Reload Webviews`) — this re-creates the view and replays the
  current host state (drafts restored per chat); it does not re-issue protocol
  RPCs.
- Slash completion (`/`) requires the agent to have advertised commands (the
  last advertised list seeds fresh chats); with an empty advertised list the
  composer shows a hint instead.

## Install/packaging problems

- `Extensions: Install from VSIX` requires the version in the VSIX to differ from
  the installed one for some hosts; if the install silently no-ops, run
  `npm run package` again — it takes the next build version from `.vsix-version`.
- The manual `scripts/install-vsix.sh` path stages and validates the replacement (manifest,
  bundles) **before** removing the previous installation; if it fails, the prior
  installation is preserved — check its log output for the failing step.
- Development tooling (packaging via `@vscode/vsce`) requires Node ≥ 24 even
  though the extension itself targets VS Code ≥ 1.125. See `docs/RELEASE.md`.
