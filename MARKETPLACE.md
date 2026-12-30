# Schaltpult

Agent Client Protocol client for VS Code: run AI coding agents as Schaltpult
chat sessions inside the editor. Agents speak ACP over stdio and run as local
child processes.

The same chat core is also available as a standalone web app in a local
browser — see [schaltpult.github.io](https://schaltpult.github.io/).

**Run Schaltpult and the agents it spawns inside a sandbox — ideally a
dedicated virtual machine.** The extension spawns real agent processes that
run locally under your user account and credentials. Also, keep backups. This
is good practice for any agents. You've been warned.

## Screenshots

Watch the [VS Code demo video](https://schaltpult.github.io/marketplace/vscode-demo.webm).

![Schaltpult chat in the VS Code sidebar](https://schaltpult.github.io/marketplace/vscode-chat.png)

*A full agent turn — plan, tool calls, diff and answer — next to your code.*

![Reviewing an agent's edit in the VS Code diff editor](https://schaltpult.github.io/marketplace/vscode-diff.png)

*Agent edits appear as tool calls; **Review diff** opens them in the native VS Code diff editor.*

![Schaltpult chat in an editor tab](https://schaltpult.github.io/marketplace/vscode-editor-tab.png)

*Open Chat in Editor moves the chat into a full-width editor tab that splits and moves like any other editor.*

## Get started

Requires VS Code `^1.125.0`.

1. Open the **Schaltpult** view in the Activity Bar.
2. Define at least one agent: run **Schaltpult: Add Agent Definition** from
   the Command Palette, or set `schaltpult.agents` in your settings. For
   example:

   ```json
   "schaltpult.agents": {
     "my-agent": { "command": "my-agent", "args": ["--acp"] }
   }
   ```

   The agent must speak ACP over stdio.
3. Pick an agent card, accept the consent prompt, choose a working directory,
   and chat.
4. Optional: **Schaltpult: Open Chat in Editor** (or the button in the Chat
   view title) moves the chat into an editor tab; **Schaltpult: Move Chat to
   Sidebar** (or closing the tab) moves it back. It is the same chat either
   way: the messages, running turns and drafts carry over, and the location
   is remembered per workspace. Set `schaltpult.defaultChatLocation` to
   `sidebar` (default) or `editor` to pick where chats open in workspaces with
   no remembered location.

## What the extension does

- **Agent definitions.** `schaltpult.agents` maps names to `command` +
  `args`, passed as a literal argument array (`shell: false`); empty
  arguments, quotes and whitespace are preserved. The first launch of each
  `(name, command, args, env)` identity asks for explicit consent; changing the
  command, arguments or environment asks again.
- **Permissions.** `schaltpult.autoApprovePermissions: "ask"` (default) shows
  the agent's permission requests as cards you answer explicitly.
  `allowAll` auto-answers with the agent's first allow option and records an
  audit card.
- **Sign-in and account.** Agents that advertise authentication get a sign-in
  card, including terminal sign-in launched in a VS Code terminal; added
  arguments and environment variables are shown for approval first, with a
  warning for variables such as `PATH` or `NODE_OPTIONS`. The chat's View menu
  shows the agent's account and offers **Sign in to the agent…** or **Sign out
  of the agent…** (sign-out asks first). Account details and sign-in environment
  values stay out of logs and captured traffic.
- **Fork and rewind.** Fork the whole chat into a new chat with its own
  agent process, edit a prompt in a new chat, or branch from a reply when the
  agent offers fork positions. With an ACP v2 agent that supports rewind, **Edit
  here** on a prompt asks first, removes it and everything after it in the chat,
  and returns it to the composer; files changed since then stay as they are and
  attachments are not carried over.
- **Background tasks.** On ACP v2, the `N background tasks` indicator lists
  work the agent reports outside the turn with status, navigation to its row,
  terminal or subagent, and **Stop** where the agent offers it. Overview cards
  show the count, and closing a chat with running tasks asks first.
- **History and recovery.** Session metadata is persisted via VS Code
  workspace state; transcripts are not. A session is recorded when its first
  prompt is sent, and reopening a past session restores it through
  `session/resume` (or `session/load`) on the agent. Rows marked *session gone*
  mean the agent no longer knows that session.
- **Inactivity warning.** After `schaltpult.inactivityWarningSeconds`
  (default 300) without meaningful agent activity, the chat shows a possibly
  stalled warning with **Stop turn** and **Restart the agent…**. It is observe-only:
  only your explicit action cancels or restarts.
- **Display, logging and privacy.** `schaltpult.responseReasoningDisplay` and
  `schaltpult.responseToolCallDisplay` set the starting Reasoning / Tool
  calls display mode. `schaltpult.logLevel` controls the **Schaltpult**
  output channel; the opt-in `schaltpult.logTraffic` logs every JSON-RPC
  frame, including message content, to the **Schaltpult Traffic** channel.

## Documentation

The standalone web app, tutorials, the full settings and commands reference,
configuration, troubleshooting and the security model live at
**[schaltpult.github.io](https://schaltpult.github.io/)**.

- [Getting started](https://schaltpult.github.io/getting-started/)
- [VS Code tutorial](https://schaltpult.github.io/tutorials/vscode/)
- [VS Code settings and commands](https://schaltpult.github.io/reference/vscode/)
- [Configuration](https://schaltpult.github.io/reference/configuration/)
- [ACP support](https://schaltpult.github.io/reference/acp-support/)
- [Security and sandboxing](https://schaltpult.github.io/security/)
- [Troubleshooting](https://schaltpult.github.io/guides/troubleshooting/)

## Links

- [Repository](https://github.com/schaltpult/schaltpult)
- [Website](https://schaltpult.github.io/)
