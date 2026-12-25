# Changelog

All notable changes to Schaltpult are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.13.0] - 2026-12-25

### Added

- **Find in this chat** (`Alt+K`, or the menu) in the web app and VS Code:
  searches messages, tools and reasoning, goes from match to match and unfolds
  what a match is folded in.
- **This chat**, a pane beside the conversation in the web app and the terminal
  client: context use and cost, the agent's plan with its progress, and running
  subagents and background work, with **Stop** where the agent offers it. A click
  goes to the plan, the tool or the subagent. `Alt+I` shows and hides it. The
  terminal shows it by itself from 140 columns on while there is a plan or
  something runs; the web app has it as a tab beside Files.
- Terminal client: the transcript search also finds text in folded tools and
  thoughts, has the keys `F12` and `Alt+K` beside `Ctrl+Shift+F`, and is in the
  menu.
- Terminal client: `F10` also shows and hides "This chat", because zellij uses
  `Alt+I` and `Alt+K` itself. 
- On/off options of an agent, such as a fast mode, are shown and can be switched
  in every client: a checkbox beside the other session options, and in the
  terminal client an entry that `Enter` switches. They work with ACP v1 and v2.
- Terminal client: a right click, or `Alt+M`, on a chat, agent or saved session
  opens a menu with what can be done with it, such as rename, pin or stop a chat
  that is not open, or edit and remove an agent.
- Terminal client: the web app's six themes, with text and background colours,
  under "This terminal client" in the menu. The terminal's own colours stay the
  default.

### Changed

- Going back to an earlier message (**Edit here**) now needs an agent that uses
  ACP v2. The protocol dropped it from v1. Forking still works with both.
- Updated the ACP SDK to 2.16.1 and the Markdown parser to 18.4.4.

### Fixed

- Terminal client: `Ctrl+C` in the external editor no longer closes the client
  now and then.
- An agent that reports token counts no longer adds an "Unsupported update"
  warning to the chat.
- Web app and VS Code: in a browser without its own scroll anchoring, the line
  after a finished turn no longer moves the text you are reading when it comes
  in above it.
- Terminal client: while the transcript search is open, an update of the chat no
  longer moves the keys to the message box, and `Esc` closes the search instead
  of asking to stop the agent.

## [0.12.0] - 2026-12-25

### Fixed

- Terminal client: a draft is offered again after quitting with "keep the server running".
- Terminal client: quitting warns about scheduled messages that will not be sent on time.
- Review changes: a comment draft follows the selected lines and carries over to another line or file instead of being lost.
- Send later: editing a message that is due after tomorrow shows its date, and it keeps its day when only the time changes.
- Commands and addresses shown for a decision write out every invisible character.
- A crash or a second reconnect while the history is loading keeps the earlier transcript instead of leaving an empty chat; a session whose load failed is loaded again on **Reconnect**.
- A cancelled or failed load no longer leaves the old session's title, usage and commands in the chat.
- Subagents: a running one no longer looks inactive after a reconnect, earlier ones stay listed when a new one starts, and nothing is listed below a collapsed parent.
- ACP v2: images in a message that the agent sends or replaces as a whole are shown as images instead of the text "[image]", and such messages count as progress, so there is no false inactivity warning.
- Content of a type Schaltpult does not know shows a label with its type, also in streamed messages.
- Agent forms: a number you emptied stays empty instead of returning to its default or cancelling the question.
- Errors and warnings of the running turn stay in the message bar when you answer a question.
- Messages of only spaces or line breaks are not sent.
- **Save as Markdown** includes plans that the agent wrote as Markdown.
- A chat whose first message was stopped while its session was being set up appears in the history after the next message.
- Model and option lists scroll with the arrow keys and keep their position when they are redrawn.
- VS Code: with `schaltpult.defaultChatLocation` set to `editor`, the chat opens in a tab again when VS Code did not restore the earlier tab, instead of staying in the sidebar.
- VS Code: closing the chat tab moves the chat to the sidebar only until the window is reloaded; it no longer overrides `schaltpult.defaultChatLocation` for the workspace. Only **Move Chat to Sidebar** is remembered. In a workspace where you closed the tab with an earlier version, run **Open Chat in Editor** once.
- Review changes: a comment you are typing keeps the focus when the agent changes the same file.
- Web app: agent management recovers from a lost connection and keeps the typed values, and **Use current** reports a value it cannot use.
- Web app: an open Diagnostics drawer loads again after a reconnect.
- Web app: opening a place in a file on a narrow window keeps the line mark.
- Terminal client: opening another chat just before or during a connection loss no longer blocks the reconnect; actions on undelivered messages say that they need the connection.
- Terminal client: the menu offers a restart only when the agent can be restarted.
- VS Code: a restart that fails gives the reason.
- VS Code: **Open conversation** on a notification goes to the subagent that asks, and a question that arrives while the chat is hidden marks it unread.
- VS Code: removing an agent goes on to another open chat instead of the welcome page and ends the agent's session listing process.
- VS Code: messages about a closed chat use the title you gave it.

## [0.11.0] - 2026-12-24

### Added

- **Continue in the browser…** in the terminal menu gives a link that shows
  the chat in the web app, to click or copy. It signs one browser in and works
  for 5 minutes.
- **Quit, but keep the server running** in the terminal menu; the next client
  joins the server, and can stop it from the menu.
- `--host`, `--port` and `--auth-file` in the terminal client for the server it
  starts, as in the standalone server.
- **Agent definitions…** in the terminal menu adds, edits and removes agents,
  for one project or for all; **Add agent…** also stands in the list of a new
  chat.
- The terminal shows the model and the other **session options below the message
  box**, like the other clients. Click one to change it, or press `Alt+O`
  (`/options`) for all of them on one page, where Enter unfolds an option's
  values and typing finds a value of any option. `/model` opens the models;
  `/model opus` filters.
- Links in answers and in the question to open a website are terminal links
  (OSC 8) in every terminal.

### Changed

- Slash commands are listed by alphabet, in all clients; the best matches still
  come first. The key names at the bottom of the terminal go by key number.
- Starting the server on a non-loopback address prints a warning on stderr that
  it is reachable from the network.

### Fixed

- A sign-in link from the terminal client opens the project also when no chat is
  open there.
- Terminal client: a second quick click on a button, a menu or list entry, the
  first line or the key bar was ignored.
- Web app: **Add agent** changed the save scope back to **This project** when
  **Global** was chosen first. The message after saving now names the scope.

## [0.10.0] - 2026-12-24

### Added

- Complete file paths with `@` in the web app and VS Code.
- Add the editor selection, files or problems to the chat from VS Code.
- Comment on lines in **Review changes** and send the notes with the message.
- Quote an answer in a reply; saved prompts.
- **Always allow…** on a permission card: a rule for reads and searches in the
  project or for one exact command, listed with **Remove** in the web app
  settings, a VS Code command and the terminal menu.
- Warn when the context use is about 80% full.
- "While you were away" summary on the unread marker, and marking a chat as
  unread.
- Chat counts in the page and terminal title, and an optional sound in the web
  app.
- Icon and name in the web app header, sign-in form and start page.
- **Send later** schedules a message for a time you choose, in all clients,
  while the server runs and the chat stays open; a message that is more than
  15 minutes late or comes back after a restart is held.
- Drafts and waiting messages survive a restart: opening the session again puts
  the draft in the message box and the queue back paused, and nothing is sent
  by itself. The `keepUnsent` setting turns this off and removes what is saved.
- **Your messages** list (`Alt+J`) in the open chat, in every client.
- A line after a finished turn gives its duration and tool call count.
- Keyboard shortcuts overview behind `?` in the web app.

### Changed

- Streamed text updates once per drawn frame, so fast output no longer blocks
  clicks or switching chats.

### Fixed

- Terminal client: the reading place returns to the same text when "New since
  you left" appears or goes.
- The line after a finished turn stays in place when the next turn begins.

## [0.9.1] - 2026-12-23

### Added

- Terminal client: **Add project…** in the project list; it asks for the path at
  once, asks again when the path is refused, and Esc returns to the project.

### Changed

- Website tutorial, guide and FAQ explain adding a project from the terminal
  client and that chats of all projects are visible at once.

## [0.9.0] - 2026-12-23

### Added

- Supervise chats across several projects at once in the web app and terminal
  client: chats grouped under project headers, opening another project's chat,
  and starting a chat from its project header.
- Agents pane over all projects, listing every project's saved sessions, with a
  filter in the web app, VS Code and terminal client.
- Web app: change the project without reloading the page.
- Returning to a project restores the chat, draft and reading place you left
  (web app and terminal client).
- Attention across all projects: bell, pending-request strip, **Next needing
  input**, notifications and terminal status cover every project.
- Terminal client: project line with git branch, project menu, scrollbars, and
  mouse wheel scrolling without moving the selection.
- Web app: git branch in the header.
- Website tutorials, screenshots and videos cover several projects.

### Fixed

- Terminal client: F7 jumps to a waiting chat in any project, and an agent
  chosen for a new chat starts only in its project.
- Terminal client: text over the size limit stays in the message box and only
  the draft sent to the server is shortened.
- Web app: the password form still appears after changing project, and the chat
  pane takes no input while leaving a project.
- A reconnecting client no longer repeats "Sending…" while the agent works.
- Repositories in Git's reftable format show no branch instead of an invalid
  branch name; a project whose directory is gone can be forgotten once nothing
  is running.

## [0.8.1] - 2026-12-23

### Added

- New chat faders icon, with a PNG icon for the VS Code Marketplace.
- Demo videos on the front page, including a tour of one live chat on the
  browser, phone and terminal client.
- Prompt search shows when an agent is waiting and survives a lost connection.

### Changed

- Terminal client: unsent text is kept across a chat switch, and a command that
  cannot be sent while offline says so.
- An option pick whose answer was lost with the connection no longer stays
  pending after reconnecting (web app too).
- Terminal client package works on any platform (Node 24; tested on Linux,
  expected on macOS, use WSL2 on Windows).

### Fixed

- Token counts near one million show "1m" instead of "1000k".
- Saving a chat as Markdown no longer puts headings inside tool lists.
- Terminal thumbnails on the website are cropped at the pane edge without
  cutting content.

## [0.8.0] - 2026-12-23

### Added

- Terminal client: chat in the terminal, with subagents, saved sessions, forks,
  files, attachments and reset; starts its own server or joins one that already
  runs.
- Terminal client: Agents pane, draggable borders, reading place, find, copy,
  favourites, display modes, and starting chats in another project or directory.
- Chat comforts in the web app, VS Code and terminal client: jump between your
  messages, search earlier messages, pin chats, save a chat as Markdown, mark
  new text, and notify when an agent is done; VS Code and terminal can write
  messages in an editor.
- **Review changes**: every file a chat changed, in the web app, VS Code and
  terminal client.
- Paste clipboard images into the terminal client, also over SSH.
- Website redesign: landing page, docs, gallery and terminal client tutorial.

### Changed

- The web app lists Agents above Running agents, as VS Code does.

### Fixed

- Terminal client: Ctrl+C in the external editor no longer quits the client or
  its server; two clients can no longer start two servers on the same state.
- Terminal client: a new question ignores stray input for a moment; completion
  offers only folders that were listed.
- Focus stays on the restart confirmation when redrawn, and Tab can leave a
  View menu that scrolls.

## [0.7] - 2026-12-23

### Added

- VS Code: `schaltpult.defaultChatLocation` chooses whether the chat opens in the
  sidebar or an editor tab.
- Website ACP support page, and guides for accounts, fork, rewind and background
  tasks.

### Removed

- Web app: the launcher's ineffective Change control for the working directory;
  the directory is shown as plain text.

### Fixed

- Reconnects that fail or need sign-in keep the chat, with its transcript, draft
  and queued prompts; a cancelled or failed terminal sign-in no longer closes
  it.
- Agent crashes and errors while finding agents report the exit code and error
  output promptly; a rejected cancel or a failing web app handler no longer
  stops the server.
- Fork and rewind keep all rows and images of a prompt over several lines; a
  reconnect clears stale background tasks and offers fork and rewind again.
- Slash commands list the exact name first; clicking a focused option or model
  field opens its list again; an unreadable attachment is named while the other
  files still attach.
- An unticked required checkbox is sent as a no instead of an error; options
  show their descriptions; a list cut after 100 options says so.
- HTML in agent text is shown as plain text; stray empty code blocks are gone;
  long agent error output shows only its newest 2000 characters.
- Attachments stay with queued sends; closing a chat with queued prompts or
  background tasks asks first, and the card counts them.
- Stop and consent cards stay with their own chat; a lost connection during
  reset says the result is unknown; a setting edited during a save keeps the
  newer value.
- A session load no longer takes you away from the chat you switched to; a
  refused slash command keeps its text; a prompt cancelled before it is sent
  no longer blocks the next queued prompt.
- VS Code: renaming an agent updates the right settings scope; forgetting a
  session matches its agent and folder; a sign-in method picked while finding
  agents matches the method, and agents with ACP v2 or auto protocol show their
  protocol version.

## [0.6] - 2026-12-22

### Added

- Fork a chat: continue from a reply in a new chat, or edit a prompt in a new
  chat.
- Rewind a chat to an earlier prompt and edit it in place; the removed prompt
  returns to the message box.
- Background tasks: list the agent's background tasks with status, jump to the
  terminal and Stop where offered, in VS Code and the web app; overview cards
  count them and closing a chat with running tasks asks first.
- Agent account: see the signed-in account and sign in or sign out from the View
  menu; a sign-in card when the agent reports signed out; VS Code shows the
  arguments and variables a terminal sign-in adds, with a warning for `PATH` or
  `NODE_OPTIONS`.
- ACP agent configuration guide on the website.

### Fixed

- Session history is written when the first prompt is sent, so shutting down
  during a long first turn no longer loses the chat.
- Files and text attached during a turn survive its end or failure; messages
  with only attachments no longer include an empty text block.
- An agent that exits with code 0 leaves the chat recoverable with Reconnect;
  cancel, retry and launch races no longer switch the tab to another chat.
- Windows: large input to an agent is split so it stays under the helper's line
  limit; older ACP v1 agents that omit agent details are accepted.
- Shift+Enter in the slash popup inserts a newline; tool output counts as
  progress for the stalled-turn warning; auto-approve prefers a one-time allow
  over a permanent one.
- A line in the terminal transcript stays until something overwrites it;
  subagents follow later changes to an inherited working directory.

## [0.5.0] - 2026-12-21

### Added

- First public release: VS Code extension and standalone web app sharing one
  chat core for running ACP agents as chat sessions.
- Agents configured by exact command and arguments, explicit launch consent,
  permission cards or auto-approve with audit, and working-directory choice.
- Session history with resume or replay, sign-in states, stalled-turn warning,
  and explicit recovery choices.
- Web app: loopback server with optional single-operator password gate, multiple
  tabs per project, shared queue, read-only project files, reconnect with resume,
  and phone-width layout.
- VS Code: chat in the sidebar or an editor tab, display modes, traffic log, and
  inactivity warning settings.

[Unreleased]: https://github.com/schaltpult/schaltpult/compare/0.13.0...main
[0.13.0]: https://github.com/schaltpult/schaltpult/compare/0.12.0...0.13.0
[0.12.0]: https://github.com/schaltpult/schaltpult/compare/0.11.0...0.12.0
[0.11.0]: https://github.com/schaltpult/schaltpult/compare/0.10.0...0.11.0
[0.10.0]: https://github.com/schaltpult/schaltpult/compare/0.9.1...0.10.0
[0.9.1]: https://github.com/schaltpult/schaltpult/compare/0.9.0...0.9.1
[0.9.0]: https://github.com/schaltpult/schaltpult/compare/0.8.1...0.9.0
[0.8.1]: https://github.com/schaltpult/schaltpult/compare/0.8.0...0.8.1
[0.8.0]: https://github.com/schaltpult/schaltpult/compare/0.7...0.8.0
[0.7]: https://github.com/schaltpult/schaltpult/compare/0.6...0.7
[0.6]: https://github.com/schaltpult/schaltpult/compare/0.5.0...0.6
[0.5.0]: https://github.com/schaltpult/schaltpult/releases/tag/0.5.0
