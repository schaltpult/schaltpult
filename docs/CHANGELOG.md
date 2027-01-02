# Changelog

All notable changes to Schaltpult are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project (loosely) adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.21.0] - 2027-01-02

### Changed

- Updated the Markdown parser to 18.4.5, the terminal client's rendering
  library to 1.12, the bundled fonts to 6.0.3, and the build, test and website
  tools to their current versions. The security advisories in the build and
  website dependencies are fixed.

## [0.20.0] - 2027-01-02

### Added

- Web app and terminal client: "Signed-in devices" (in Settings, and in the
  terminal menu) lists the browsers and terminals that are signed in to the
  server and signs one of them out at once.
- `--add-public-origin <url>` and `--remove-public-origin <url>` change the
  addresses in the password file and keep the password.
- Web app and terminal client: `--set-auth` takes `--public-origin` several
  times, for a server that browsers reach under more than one HTTPS address, such
  as a name at home and an address in a VPN. Versions before this one do not
  start with an `auth.json` that holds more than one.
- Web app: when the server refuses a request because of its address, its log names
  the address it received and the ones it accepts.
- Terminal client: `--server`, `SCHALTPULT_LOGIN_URL` and a pasted login link
  accept `https://` addresses of an HTTPS reverse proxy (`--public-origin`).
  Sign-in, the session cookie and the WebSocket work through it.

### Fixed

- Web app: signing in to a second server on the same host name no longer signs
  the tabs of the first one out. Each server has its own cookie name now.
- Web app: when a 17th device signs in, the oldest one is disconnected at once;
  its open page stayed connected until the next reconnect.
- Web app: on phones the header no longer scrolls away with the page while the
  browser's bars are shown. The document now follows the visible viewport, not
  the space behind the bars.
- Worktrees: `@{-1}` and other ref names git expands are refused as branch
  names, and a failed add no longer deletes another branch.
- Worktrees: git before 2.36 (no `worktree list -z`) lists worktrees, and a
  failed list is reported instead of looking like none.
- Worktrees: the new worktree is reported even when the displayed list is
  limited to 20 or times out; removing one looks through all worktrees.
- Worktrees: a failing post-checkout hook counts the worktree as created and
  shows git's warning in the terminal client and the web app.
- A subagent announced right after a plan or message row that is removed later
  goes with a rewind to before that prompt; permission cards follow the row before
  the removed one.
- Terminal client: creating or removing a worktree while the list is loading
  waits for the load instead of doing nothing and losing the typed branch name.

## [0.19.0] - 2026-12-31

### Changed

- Web app: a new tab, another device or a restarted server opens the project that
  was opened last, in the browser or the terminal, with its latest running chat.
  `/?choose` begins with the list of projects.
- Web app: the server sends the app's script compressed (gzip) to browsers that
  accept it, about 0.6 MB instead of 2.4 MB, and
  browsers keep it and load it again only when it changed.
- Web app and terminal client: the server keeps sending the web app it was
  started with, also after a later build. Restart it to use a new build.

### Added

- Web app: the agents and chats at the left can be hidden, which gives their place
  to the chat: with their ✕ or `Alt+L`. A button left of the chat's title
  brings them back. The browser remembers it; the bell still counts the chats that wait.
- Terminal client: `--set-auth` asks for a username and password and writes the
  password file for sign-in in a browser, as the server's `--set-auth` does.
- Web app: `--set-auth --public-origin <url>` names the address of an HTTPS
  reverse proxy, so password sign-in works behind one without changed headers.
  The website has a tutorial with Caddy.
- Web app and terminal client: "Worktrees" makes a git worktree with a branch of
  its own, puts the instructions for the agent into the message box, and removes
  worktrees that are done. It never forces anything and keeps the branch.
- Web app and terminal client: "Uncommitted changes" and "This chat" also show
  the linked git worktrees of the project, with their commits and changed files.
- Web app and terminal client: a message says when the page or the terminal
  client comes from another build than the server.

### Fixed

- Web app and terminal client: "This chat" shows the new name of a chat at once
  after it was renamed.
- Web app: on phones and tablets the page no longer slides up under the browser's
  bars, which hid the header and left empty space below the message bar.
- Web app: a refresh right after scrolling keeps the new place; it went back to
  the place before.
- Going back to an earlier message (ACP v2) also removes the subagents that were
  started after it, with their own subagents.
- When an agent goes back to a position the chat does not know, the chat loads
  its transcript again, where it only told you to reopen it. It still does so
  while the agent works or waits for an answer.

## [0.18.0] - 2026-12-31

### Added

- Web app and terminal client: the header shows commits ahead and behind and the
  number of changed files behind the git branch (`main ↑2 ↓1 · 5 changed`), and
  **Uncommitted changes** lists every file of the project that differs from the
  last commit, with its lines, whoever changed it. Comments on lines go into
  the message as in **Review changes**. The web app's Files tree marks these
  files, and "This chat" lists the first ten, or says "none"; choosing one opens its lines. Read only. It needs git and an approved agent in the project; without
  them everything looks as before.
- Web app, VS Code and terminal client: **Continue with…** in a chat's View
  menu (the chat menu in the terminal) opens a new chat with another agent of
  the project and puts the conversation into its message box, whole or only the
  last 20 messages. The panel or dialog names the chosen agent and says that
  sending gives the conversation to it and its provider, that tool input and
  output are left out (each tool is one line), that nothing is sent by itself,
  and that the text is capped at 90,000 characters (leaving room to write in
  the 100,000-character message box). The text uses the **Save as Markdown**
  formatting; when it is cut from the beginning, the text and a warning row in
  the new chat say so. Text already typed in the new chat is kept: the
  conversation goes before it, one empty line apart, with the cursor kept in
  the typed text and attachments kept; when together they would exceed the
  100,000-character limit, the typed text stays unchanged and the new chat says
  why. The source chat stays open and unchanged. Starting the new chat uses the
  normal consent card; declining or a failed start returns to the source chat,
  and a failed start reports why there.
- Web app and terminal client: chats and listed active subagents of other
  projects show the unread mark (`*` in the terminal, a semibold title and
  **New activity** in the web app) when unseen output arrives. It goes away
  when the chat is read in any tab or client of its project. The project feed
  carries only that flag, still no transcript, prompt, draft or message
  content, and updates only when the flag changes.
- Web app, VS Code and terminal client: the line where new text begins says
  what happened since you left — turns finished (a finished turn whose unseen
  part has only tool rows counts too), failed tools, open questions and
  permission requests. Zero counts are left out, answered requests no longer
  count, the line keeps the reading place when it changes and is not a live
  region, and it is worded once in the shared summary module.
- Web app, VS Code and terminal client: while the first unseen place is above
  the view — also at the end after long unseen output — a quiet **Back to last
  seen** link returns to the first row unseen when you came to the chat, with
  the `Since you left` line above it while that marker is still there. It
  remembers only the row in the open client per chat, nothing is stored or
  sent, and the link outlives the new-text line being acknowledged. It goes
  away when the place comes into view, a message is sent, the chat is left or
  the row disappears; output while present does not bring it back. After using
  the link, Jump to latest leads back to the end and following new output stays
  off until then. The terminal also lists it in the chat menu beside previous
  message, only while the line would be shown. Both controls never overlap
  each other, the composer or text at phone width and in dense display modes.
- Terminal client: **Server settings** in the menu shows and changes the shared
  server settings — send while busy, permission approval, inactivity warning,
  saved messages, unsent messages and log level — one row per setting with its
  effective value and layer, a **Global** / **This project** scope switch, and
  change or removal of the selected scope's value. Saves and removals use the
  web app's keys, frames and stored revision; a change by another client is
  reported and never overwritten. The value dialog writes nothing until Save,
  so Cancel or Escape drops typed text, invalid or offline input stays in the
  dialog, a server-refused save keeps its draft with **Discard unsaved value**
  when no conflict is shown, and a broadcast or reconnect while the dialog is
  open ends in a stale conflict. The Saved messages and Unsent messages pages
  say saved texts can contain secrets. The two old message-saving toggles are
  replaced by the shared page.

### Changed

- One download for the web app and the terminal client:
  `schaltpult-standalone-<version>.tar.gz` replaces `schaltpult-webapp-…` and
  `schaltpult-tui-…`. It unpacks into a folder of its own, with
  `bin/schaltpult-web` and `bin/schaltpult-tui`. **Update links and scripts.**
- The options `--node` and `--bun` of both commands replace the commands ending
  in `-node` and `-bun`. Without either, it is still Node, or Bun when Node is
  not installed.
- From a checkout, `npm run build:standalone` builds the server, the web app and
  the terminal client; it replaces `build:tui`, which left an old web app in
  place. `package:standalone` replaces `package:webapp` and `package:tui`.
- Web app, VS Code and terminal client: the new-text line's `1 file changed`
  is removed. Tool calls do not report file changes reliably — commands and
  subagents change files too, and without git nobody knows — so a count would
  claim more than is known; it is not replaced by another claim about files.
- Web app and terminal client: **Mark as unread** and **Mark all read** of a
  project also update the unread marks its chats show in other projects' chat
  lists. **Mark all read** still covers only the open project and never clears
  another project's chats.
- Web app and terminal client: the server settings edit state, validation,
  save/remove commands, revision compare-and-set, conflict handling and
  settings frames live once in `src/client/settingsEdits.ts`, shared by the
  web app's Settings drawer and the terminal client's **Server settings** page.
  The web app's behaviour is unchanged.
- Web app and terminal client: a saved project can be forgotten also while its
  folder exists; before, **Forget** was offered only for a project whose folder
  was gone. The terminal client has **Forget project** on the start page, by
  right click and in the `F3` menu. Both ask first and say that the folder and
  the agents' own sessions stay, as do the project's agent definitions (with
  their environment values), its settings, consents, favourites and permission
  rules, and that adding the folder again starts a fresh entry without the
  forgotten history, sessions and saved messages. A project used by a live
  runtime, tab, chat or agent listing answers "Project in use — stop its work
  first"; the project open in the client is shown as in use.
- Web app: **Agents** and **Chats** share one filter, shown by the funnel
  button in a heading or opened by typing in a row. Rows that do not match are
  hidden in place; a matching chat keeps its menu and subagents, and other
  projects are filtered in their groups. The chat search with its own result
  rows and its count is gone. While a filter is open, a folded pane shows its
  rows without changing the saved fold, and the fold returns when the filter
  closes.
- Web app: the group of the open project is marked **Current** instead of
  **Open** in **Agents** and **Chats**, and an agent row no longer shows
  whether it is Global or of this project.

### Fixed

- Terminal client: the chat scrollbar stays thin under the pointer, like the
  other bars.

## [0.17.0] - 2026-12-30

### Added

- Web app and terminal client: the server and the terminal client also run on
  **Bun 1.5 or newer**. Node 24 or newer stays the recommended runtime.
- Web app and terminal client: the tarballs contain launchers.
  `bin/schaltpult-web` (new) and `bin/schaltpult-tui` use Node, or Bun when Node
  is not installed; the variants ending in `-node` and `-bun` use only that
  runtime. All pass their options on, for example `--host` and `--port`. Under
  Bun they keep `bunfig.toml` and `.env` of the current directory from being
  loaded, because the directory may be an untrusted project.

### Changed

- Server: the startup log line names the runtime and its version
  (`runtime=node v24.…` or `runtime=bun 1.5.…`) instead of `node=…`.
- Web app and VS Code: the live-chat pane is called **Chats**, as in the
  terminal client, instead of **Running agents**.

## [0.16.0] - 2026-12-30

### Added

- Web app and terminal client: left and right panel can be folded. Each section
  of **This chat** (Context, Plan usage, Queued, Plan and Running) folds down
  to its heading and fact, shows its warning there, and stays folded across a
  reload or restart; in the terminal, `Up`/`Down` reach a heading and `Enter`
  or a click folds or unfolds it. The left panes fold too  leaving only the heading 
  and giving the other pane the freed space, with the
  saved split restored on unfolding. 

- Web app: heading rows in **This chat** and the left panes are quiet
  disclosures — a borderless full-width button with a muted chevron, semibold
  label, right-aligned fact, hover tint and inset focus ring; the warning of a
  folded section stands in its heading row.

### Changed

- All surfaces: one catalog of command names and shared UI terms
  (`src/presentation/commandCopy.ts`). The entity is called **chat** in
  command names, labels, help texts and messages; **subagent**, **agent** and
  **session** keep their meanings. Menus and dialogs show the same names in the
  web app, VS Code and the terminal client.
- VS Code: commands sit under the **Schaltpult** category with unprefixed Title
  Case titles; stop, restart, stop-and-close, agent-definition and history
  commands use the shared names.
- Terminal client: rows that fold show `▸` folded and `▾` unfolded instead of
  `+` and `-`. Menu entries drop the ellipsis where the command only opens a
  page, and keep it where the command needs a choice or confirmation first.
- Terminal client: the **Plan** heading in **This chat** now folds and unfolds
  the plan; a click or `Enter` on the plan's lines still opens it in the chat.
- Web app and terminal client: while **Queued** is folded, the waiting
  messages appear above the message box again with their buttons, never twice.
- Web app: while **Find** is open in a folded **Running agents** pane, the
  pane expands to show the search row and results without changing the saved
  fold; closing search restores the fold.

### Fixed

- A question or permission request that an agent forgot to withdraw no longer
  keeps a finished chat or subagent at "Needs input", and the terminal at "needs
  your answer". It is cancelled when the work that asked it has ended.
- Web app: the inactivity warning card no longer runs past the right edge on a
  phone, and its settings field shows its whole text.
- Web app: changing the density keeps a reader at the end of the chat there.
- The number of waiting chats reads "1 needs input" and "2 need input". The
  terminal client said "1 need input", the agent overview "2 needs input".
- Terminal client: on/off marks in the menu have one spelling.

## [0.15.0] - 2026-12-29

### Added

- Web app: two new densities in **Settings → Appearance**. **Dense** has less
  space, smaller secondary text and no corners, shadows or motion. **Extra
  dense** also drops the boxes, the fills and the gaps between messages. Both
  apply to every surface, drawers and dialogs included.
- Terminal client: a **Dense** layout in the menu under **This terminal client**.
  Only your own messages keep an empty line above them, answers have no "Agent"
  line, and the lists have no empty lines. It is off until you choose it.
- Web app, VS Code and terminal client: **Mark all read** clears the unread
  marks of all running agents and subagents of the open project at once. It is
  there only while something is unread, and other tabs and clients keep their
  own marks.
- Web app: on a wide window, **This chat** opens beside the first conversation.
  The conversation keeps at least 560 px beside it.
- Website: new landing page and docs design, with simulated chat demos, a
  changelog page and demo videos that play on click.

### Changed

- Web app: activity times stand in one right-hand column on every agent card,
  whether or not the card has subagents or waits for an answer.
- Web app: **Comfortable** adds space on every surface, not only in lists and
  rows.
- Terminal client: questions stand in a frame. One question with choices is
  answered by a number or `Enter`; several choices are ticked by number and sent
  with `Enter`; `d` declines and `c` cancels. A form with several questions goes
  on with each answer and lists all of them before it sends.
- Terminal client: the chat list has no empty lines below subagents, one between
  two chats, and names the agent before the title where the list is at least
  40 columns wide.
- Web app and VS Code: menus stay open when the app moves focus by itself, such
  as when a start fails or a chat arrives. `Tab` closes them without returning
  focus to the button that opened them.
- Terminal client: the flat menu has the same entries as the grouped menu,
  including sign in, sign out and the usage-limit entries, and its filter also
  finds values inside chooser pages.
- Web app and VS Code: when the agent renames the session, the message box
  placeholder follows at once.
- Terminal client: the dialog with a browser sign-in link says that most
  terminals need `Shift` or `Ctrl` with a click.
- Internal: domain logic, validation, projections, persistence and formatting
  were consolidated into host-neutral modules shared by VS Code, the web app
  and the terminal client; server, webview and client internals were split by
  responsibility, timeline and subagent projections do less work on long chats,
  and agent definitions share one implementation.
- Internal: tests were split into focused files with shared fixtures,
  deterministic waits and complete teardown; browser tests and tooling scripts
  are type-checked, the website's media, agent catalogue and docs checks share
  one contract, and Windows script tooling runs npm, mocha and playwright
  through their JavaScript entry points without a shell.

### Fixed

- Web app: when the chat column is narrow, the chat actions that wrap no longer
  cover the first line of the chat.
- Costs are shown with at most three decimals, in the web app, terminal client
  and VS Code.
- Web app and VS Code: a subagent's open form or answered card no longer appears
  in the root chat; returning from a subagent restores the root's own form.
- An open tool run keeps its place when text arrives; a refused rewind gives
  back the row actions; repeated entries in **Recent messages** keep their own
  details.
- Question forms: **Back** focuses the question page that is shown.
- A queue change is announced once to screen readers.
- A pasted link to a web image stays in the message; completing a directory
  keeps the space after it; the agent form returns focus to the field or
  argument row it came from; a failed insert of review comments stays visible.
- When a stop question is asked again because the chat changed, it can be
  confirmed; an older agent list no longer changes what is permitted; after a
  pending request disappears, focus goes to the next shown request; the command
  palette marks the right characters in names with unusual capitals.
- Queued messages are sent again after sign-in and after a successful retry.
- Web app: a failed-message conflict stays open while **Replace** or **Append**
  is in flight, and several failed messages can be recovered while their chat
  opens. Each recovery has its own wait, so one without an answer no longer
  releases the others.
- Web app: after a failed start the launcher offers its first message once; an
  older pending read no longer overwrites an agent draft that was just opened;
  the Files view keeps saved scroll offsets until its first render and saves the
  content scroll position.
- A message already accepted is not sent twice when it is repeated with the same
  attachments after a reconnect; a send-now replay that the server routed
  differently is recognised as the same message; a malformed action id is
  refused before anything is sent.
- Messages and receipts that arrive with a welcome or a stopped chat after a
  reconnect are no longer dropped; a restore that waits for its chat ends when
  another chat is chosen or the activation is refused.
- An uncertain delivery withdraws the older "not yet confirmed" sentence, and a
  session option that the agent did not confirm is not remembered for the next
  chat.
- Only one server can use a state directory even when two start at the same
  time; a start that fails leaves no listener open; `--host []` is refused.
- A patch that adds or removes nothing at the end of a file gets the right
  trailing newline.
- Terminal client: control characters are removed from usage-limit names,
  change kinds and project problems before they are drawn, a click on the last
  line of a short list works, links to a message accept the same long ids as
  tool calls, projects at `/` or a drive root resolve their files, and session
  rows without a last-active time have no leading space.
- Terminal client: **Save as Markdown** names every file of a diff and never
  cuts a character pair in the suggested file name.
- An agent named like `constructor` or `__proto__` can be listed, edited and
  removed; changing the history folder no longer mixes sessions from the old
  folder into the new listing.
- Web app and VS Code: when a consent cannot be saved, the chat it covered comes
  back instead of leaving the launcher.
- VS Code: a message that needs action while no chat surface is attached is
  shown as a native notification instead of being dropped.
- Nested subagent unread marks clear when the nested subagent is opened; after
  a reconnect, a subagent replayed without a work state no longer shows as
  needing input, and a restored idle subagent can still be stopped.
- After a reconnect, the transcript no longer jumps to the end because a local
  notice is taken for its reading position.

## [0.14.0] - 2026-12-27

### Added

- The transcript shows when the agent compacts its context, with the summary it
  kept folded below, where the agent reports it.
- **Delete a session at the agent** from its row in the Agents view, in every
  client. Offered only when the agent supports it and the chat is closed. It
  cannot be undone, so two questions come first. The messages sent in it also
  leave **Search earlier messages**. **Forget** still removes only the local
  entry.
- Plans and notices from more agents: Schaltpult now tells agents on ACP v1 that
  it takes them. Such a plan keeps one row and can be Markdown; a notice appears
  in the message bar.
- A Markdown plan shows the path of its file, when the agent names one.
- A tool call that works on a subagent links to that subagent's conversation.
- A paused tool call says "paused" and no longer looks as if it were running.
- Terminal client: **Keys** in the menu lists every action with its first and
  second key and changes them: choose an action and press the new key. It counts
  at once.
- Terminal client: finished tool calls in a row fold into one line, as in the
  web app and VS Code.
- Terminal client: `Alt+T` and `Alt+R` go to the next display mode of tool calls
  and of reasoning.
- **Send now** on a message that is already queued, in every client, while the
  agent runs on ACP v2. It overtakes the messages queued before it.
- **Continue after a usage limit**, in every client. When the agent stops at a
  limit and reports it (ACP error `-32003`, for example current claude-agent-acp),
  the queue area says when it resets and offers to send a message then. Queued
  messages wait until that.
- **Continue by itself after a usage limit**, for one chat, in every client: only
  after short limits (up to 24 hours) or after any. Off by default. The waiting
  message can be changed or cancelled as before, and after three limits in a row
  the chat asks again.
- **Plan usage** in "This chat" (web app and terminal client): how much of each
  usage limit is used and when it resets, where the agent reports it, such as a
  current claude-agent-acp. Every client says once when a limit is nearly reached.
- "This chat" lists the messages that wait to be sent, with their buttons. While
  it does, they are not shown above the message box too.
- Terminal client: the buttons for waiting messages also stand above the message
  box. Where they do not fit, **Manage** opens them in a window.
- A form with several questions has a tab for each in the web app and VS Code, with
  a mark for answered and required ones. The terminal client shows one at a time;
  `Left` and `Right` go to another.
- A message that the agent took during a turn says "Added to the running turn".

### Changed

- Terminal client: a chat in the list names its directory only when it is not
  that of the open project, as in the web app.
- Web app and terminal client: an edit of `agents.json` or `settings.json` by
  hand counts at once, without a restart. A file with an error leaves the last
  good version in use, and a message says so.
- Web app server: only one server may use a state directory. A second one refuses
  to start and names the first, because each would undo the other's changes.
- An agent whose consent cannot be saved does not start, in every client. The
  consent is withdrawn.
- Web app: **Forget** on a project asks first and says what stays on the server.
- Web app: Settings shows what the selected scope stores itself, or what it
  inherits.
- VS Code: the queue of waiting messages looks and reads as in the web app.
- VS Code: removing an agent closes all its chats, also when one of them does not
  stop. The agent then stays, and a message says how many did not stop. Queued
  messages that were cleared are counted.

### Fixed

- Question forms show the question itself. Before, some agents' forms showed only
  a short title. What an option means is now visible text in the web app and VS
  Code, and a required choice is marked.
- Terminal client: closing a chat that has queued messages from the list or the
  menu shows its question. Before, it was hidden, and the key seemed to do nothing.
- Terminal client: the terminal's own status and title say that a chat needs you
  only while a question or a permission request is open that you are not looking
  at, or a sign-in is needed. The end of a turn is reported as "done" and a failed
  one as "error", and such a terminal gets no bell for them.
- Every client: the notification "The agent needs your answer" comes only for a
  question or a permission request. A sign-in has its own text.
- Reasoning stays open and keeps scrolling when you send a message during a turn.
  Before, it folded at once, and what the agent went on thinking stayed hidden.
- Web app and VS Code: the chat keeps following the newest text when the queue or
  the message box grows. Before, it stopped as if you had scrolled up. If you did
  scroll up inside a long message that is still growing, the text no longer moves.
- Terminal client: a message on its way to a busy agent stays visible above the
  message box. Before, it was shown nowhere until the agent took it.
- "Sending…" stays until its own message has arrived, also when you send another.
- An option that you change again while the first message is starting keeps the
  newer choice, and the message runs with it. Before, the older choice was sent
  last and won. If the agent refuses one choice, the others stay as they are.
- A tool call that the agent ended as cancelled says "cancelled". Before, it
  looked for good as if the agent had yet to stop it.
- After a **Stop**, "Compacting context…" no longer stays when the agent does
  not say how the compaction ended.
- An agent's image is shown when its type is written `image/jpg` or with capital
  letters.
- An agent's option whose value is empty, such as "Default", can be chosen.
- When a reconnect fails because the login has expired, the chat offers the
  sign-in. Some agents' wording made it count as a deleted session, and its
  history entry and unsent text were removed.
- Closing a chat asks first when only a subagent waits for your answer. Before,
  the chat closed at once and the question was cancelled.
- VS Code, agent form, when the name already exists: **Cancel** removes only the
  question and saves nothing, and **Override & save** saves what the form shows
  now, only over the agent that the question names.
- VS Code: a deleted session no longer comes back into the list when an older
  listing is still loading, and an open chat keeps its entry, title and pin when
  a listing that does not know it yet ends.
- VS Code: when only an environment value of an agent changes, for example
  another account, its old list of sessions goes.
- Web app and terminal client: a project that a second server or an editor added
  to `projects.json` stays when this server saves the next change.
- Password sign-in: addresses of one IPv6 network count as one client for the
  delay after wrong passwords, and only two passwords are checked at a time.
  An address that signed in before has one more check to itself, so others
  cannot keep it out.
- Web app and terminal client: when **Start a new session** on the recovery card
  fails, the old chat is shown again, and when another window closes the new
  chat, this one says so. Before, both left a chat on screen that was gone.
- Pinned chats and reopened sessions move to their place in the list at once.
- An update from the agent no longer takes the keyboard focus from the close
  question, the queue, the session options, a form or the inactivity warning,
  and no longer swallows a click on a queued message.
- Slash commands: a list closed with Escape stays closed, the chosen row stays
  in sight, and a choice with the mouse keeps the message box focused.
- A finished tool call no longer keeps its **Stop** button.
- Agents view: a click on the text of a question no longer opens the session,
  and a row folds at once also when its agent is slow to stop.
- An optional multiple choice can be left blank again after a choice is undone.
- Links to paths such as `~/../other` open the right file.
- Web app: the number in the title no longer counts questions answered in
  another window, the launcher keeps a first message that is too long and closes
  when you choose the chat behind it, and the project list is read again when
  its drawer opens.
- Terminal client: the help window and files with very long lines scroll to
  their end, and a command or file name with control characters is not offered,
  so it cannot act on the terminal.
- Terminal client: a long list of values no longer hides the name of its menu
  row, such as "Session options…".
- One very long queue of unsent messages no longer makes the saved drafts of
  other chats disappear.
- An "always allow" rule that was removed in one window and saved again in
  another counts in both.
- VS Code: no notification for permission questions that are all on screen.
- VS Code: a favorite model whose saving failed goes back to what is saved, also
  after several quick changes, and is not saved along later.
- Question forms: a slow pattern from an agent no longer blocks the page or the
  server. It is checked only on answers short enough for it, or left out, and
  some harmless ones, such as a version with an optional "v", are now checked.
- Files and diffs of a tool call open also when the agent uses a very long id.
- Terminal client: changing a key keeps the permissions of the settings file,
  and **Stop** for a server that has just ended no longer shows an error.
- Web app and VS Code: a message over 100,000 characters is no longer cut without
  a word. The message box keeps the whole text, says how long it is, and does not
  send it until it is shorter.
- Web app: **Send later** keeps the chosen time when the message is refused.
- A pasted image file no longer leaves its path in the saved draft, and a file
  that could not be attached because the chat stopped taking input is reported.
- After an attachment is removed, the keyboard focus stays in the list.
- Web app: a failed request while the page loads, or a failed switch of project,
  no longer makes the tab forget its last chat.
- Web app: a folder typed on the start page is kept when the list of projects
  arrives, and **Reset** also resets the height of the file tree.
- VS Code: `Esc` stops a turn again after a chat disappeared from the overview
  while its menu or rename field was open.
- **Review changes**: an open file no longer folds when a sixth file changes.
- Keys and other launch values of an agent no longer appear in the reason of a
  failed message or start, or in the log lines about it.
- A damaged `configuration.json` no longer takes agents and settings from memory,
  and a new global agent no longer replaces an invalid entry of the same name.
- Web app and terminal client: a message that the server has not confirmed yet
  goes out only once when you switch chats and return, and a message in a second
  chat no longer loses track of the first.
- Web app: the first message is no longer lost when you close the launcher, and
  comes back when the start fails or is declined.
- Web app, agent form: **Save** also saves raw JSON that was typed but not applied,
  or refuses it. What you type during a save stays, and only a change of the same
  agent shows a notice.
- Web app: an unfinished edit in Settings can no longer be saved in another scope
  or project.
- Web app: a command marked in the slash list stays marked when the agent sends a
  new list, so `Enter` runs the one you chose.
- Web app: while the connection is lost, the auto-approve boxes, **Save** and
  **Remove** of saved prompts and the subagent rows are inactive, like the rest.
- ACP v2: the options of a subagent are shown. Before, the list was empty. Skills
  no longer turn into slash commands when the agent updates its commands.
- A tool call that was still open when a session is resumed without its history is
  no longer marked as done: it may still run.
- An agent's error that reads "chat is not ready" counts as a failed message.
  Before, the message went back into the queue.
- After a reconnect, an idle chat no longer offers **Send now**.
- A message that was not delivered and is sent again while another request runs
  shows its result, and a saved session that fails to open again says so.
- **Start a new session** while the connection is lost: the outcome shows when the
  connection returns, the draft moves along, and a failed start leads back to the
  old chat.
- Web app: a tab that reconnects shows the chat's usage, title, queue and recovery
  cards at once, and no longer stays on a chat that is gone.
- The list of an agent's sessions ends with an error when the agent does not start
  within 3 minutes or leaves a page unanswered for 1 minute. Before, it could load
  forever.
- Long answers of a subagent, and chats with large diffs, take less work to show.
- Text selected in an answer stays selected while the answer grows below it.
- The output of a running command follows its end only when you are there.
- The "new" marker appears also when the first unread row is hidden.
- VS Code: the **Stop chat** list offers whole chats only, and stopping a chat with
  attached files that were not sent asks first.
- VS Code: opening a subagent keeps the place where you were reading, **Next
  input** counts waiting subagents, and the message box keeps the height you set
  when the panel is opened again.
- Terminal client: an option can be set back while its change is on its way.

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

[Unreleased]: https://github.com/schaltpult/schaltpult/compare/0.21.0...main
[0.21.0]: https://github.com/schaltpult/schaltpult/compare/0.20.0...0.21.0
[0.20.0]: https://github.com/schaltpult/schaltpult/compare/0.19.0...0.20.0
[0.19.0]: https://github.com/schaltpult/schaltpult/compare/0.18.0...0.19.0
[0.18.0]: https://github.com/schaltpult/schaltpult/compare/0.17.0...0.18.0
[0.17.0]: https://github.com/schaltpult/schaltpult/compare/0.16.0...0.17.0
[0.16.0]: https://github.com/schaltpult/schaltpult/compare/0.15.0...0.16.0
[0.15.0]: https://github.com/schaltpult/schaltpult/compare/0.14.0...0.15.0
[0.14.0]: https://github.com/schaltpult/schaltpult/compare/0.13.0...0.14.0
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
