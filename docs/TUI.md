# Terminal client

The terminal client (`schaltpult-tui`) shows the **same** agent chats as the
standalone web app in a terminal. It is a client of the standalone server
(`docs/WEBAPP.md`), not a third host: it spawns no agents and stores no chats.
A browser and any number of terminal clients can use one server at the same
time, and each sees what the others do.

This document specifies the terminal client and its observable behaviour. The
server's side (projects, chats, consent, receipts, history, reset) is specified
in `docs/WEBAPP.md`. The user guide is on the website
(`website/src/content/docs/guides/tui.mdx`).
The server↔client wire contract shared with the web app is specified in
`docs/WIRE-PROTOCOL.md`.

**Run it sandboxed.** The server that the client starts spawns real agent
processes under your user account and credentials. Run the client, the server
and the agents inside a sandbox, ideally a dedicated virtual machine,
especially for untrusted repositories or agents.

## Baseline

- **Node ≥ 24** is recommended, as for the server; **Bun ≥ 1.5** is supported
  through the packaged launcher `bin/schaltpult-tui`.
- **Platforms.** The package is the same for every platform. Only Linux is
  tested. macOS is expected to work but is untested; on Windows use WSL2.
- An interactive terminal of at least 40 columns by 10 rows. Below that the
  client asks for a larger window. The chat list is docked from 90 columns;
  in a narrower terminal `F2` opens it in a window of its own, and `F8` the
  saved sessions page of the menu.
- The screen is drawn with `@earendil-works/pi-tui` (exact version pin), on the
  alternate screen with mouse capture.
- Automated tests run the client against a real server and real test agents in
  an emulated terminal, and as a real process on a pseudo-terminal. By hand it
  was tried in zellij only.

## Checkout, build, package and start

```bash
npm ci
npm run build:standalone   # server, web app and terminal client
npm run start:tui          # same as: node dist/tui/main.js
npm run package:standalone # artifacts/schaltpult-standalone-<version>.tar.gz
```

The package holds the client, the server, the web app that the server serves,
and the launchers `bin/schaltpult-tui` and `bin/schaltpult-web`. They use Node,
or Bun when Node is not installed; `--node` or `--bun` chooses one.
`bin/schaltpult-tui` takes the options below, too, and can be linked into a
directory on `PATH`. No build step is needed after extracting the package.

Under Bun the launchers turn off loading `bunfig.toml`, which can run code, and
`.env` from the current directory, which may be an untrusted project.

| Option or variable | Meaning |
|---|---|
| `--server <url>` | Connect to this server, over `http://` or `https://` (an HTTPS reverse proxy). Only the address: a login link is refused as an argument, because other users can read process arguments. |
| `--project <dir>` | Open this directory without asking. A relative path is resolved here for a local server and by the server for a remote one. |
| `--choose` | Begin with the list of projects, not where you were the last time. |
| `--host <addr>`, `--port <n>` | Address and port of the server that the client starts (default `127.0.0.1` and a free port), as for the standalone server. `0.0.0.0` opens it to the network over plain HTTP; the client says so. |
| `--auth-file <path>` | Password file of the server that the client starts. `--set-auth` creates it. |
| `--set-auth` | Ask for a username and password, write the password file and exit. It is the server's own `--set-auth` ([WEBAPP.md](WEBAPP.md#optional-password-sign-in)) and takes `--auth-file`, `--public-origin <url>` (an [HTTPS reverse proxy](WEBAPP.md#behind-an-https-reverse-proxy) in front; repeatable), `--allowed-host <host:port>` and `--force`. A server reads the file when it starts. |
| `--add-public-origin <url>`, `--remove-public-origin <url>` | Change the addresses in an existing password file, keep the password and exit. Repeatable; only `--auth-file` goes with them. |
| `--config <path>` | Agent definitions for the server that the client starts. This, `--host`, `--port` and `--auth-file` are refused with `--server`, and when a running server is joined. |
| `-h`, `--help` | Print the options and exit. |
| `SCHALTPULT_LOGIN_URL` | A login link printed by the server. It is removed from the environment before any child process starts. |
| `SCHALTPULT_STATE_DIR` | The application state root, as for the server. |
| `VISUAL`, `EDITOR` | The editor for messages, project files and the settings file (default `vi`). |
| `NO_COLOR` | No colours. Every state also has a word or a symbol. |

Exit codes: `0` after a requested quit or a signal, `1` after a failure, `2` for
wrong options or no interactive terminal.

## Which server it uses

Without `--server` and `SCHALTPULT_LOGIN_URL`:

1. **Join.** The client reads `server.json` in the state root (mode `0600`). If
   that server answers, both sides prove that they know the key in the file,
   and the client is signed in without a login. Neither side sends the key.
2. **Refuse.** If the server in the file exists but does not answer, the client
   ends with a sentence. It does not start a second server beside it, because
   two servers on one state root can overwrite each other's chats.
3. **Start its own.** Otherwise it starts `dist/server/main.js`, with the runtime
   it runs on itself, on `127.0.0.1` with a free port and signs in with the one-time token, which it
   reads from the server's output and never logs. Only one client at a time does
   this (`tui-start.lock` in the state root); another one that starts meanwhile
   waits and then joins the new server.

**Quit, but keep the server running** in the menu leaves the client's own server
and its agents running. The next client joins it, and **Stop the server and
quit…** in its menu stops it, for every client. That entry is there for each
server of the same user on this computer.

Otherwise a server that the client started ends with the client, also when the
client is killed: the server watches an IPC channel and retires its agents when it
closes. Quitting first names the number of running chats and of scheduled
messages that will not be sent on time. A joined or remote
server keeps running.

With `--server` the client asks for a user name and password, or for a login
link. The password is not shown while it is typed. Session cookie, password and
token are kept in memory only.

**The connection is plain HTTP** unless the address is `https://`, as offered
by a server behind an HTTPS reverse proxy with `--public-origin` ([WEBAPP.md](WEBAPP.md#behind-an-https-reverse-proxy)).
For a plain HTTP server on another computer use an SSH tunnel or a VPN; the
rules in `docs/WEBAPP.md` (**Authorization**) apply.

## Projects

The client lists the server's saved projects and offers the current directory
and another path. In a project, `F3` or a click on the top line opens the list of
projects below that line. "Add project…" there asks for the path of a directory,
saves it as a project and opens it; a refused path is asked again, and `Esc`
returns to the project you came from. "Another directory…" leads back to the start page, from
where `Esc` returns to the project. Chats keep running. One client shows one project at a time. Coming back to a
project shows the chat and the drafts you left there, as long as the client and
the server run. A draft that the server no longer has is among the unsent texts,
or comes back when you open its session again (see "Unsent text").

"Forget project…" on the start page, or right-clicking a saved project there,
forgets a saved project whether or not its folder still exists. The `F3` menu
offers the same on another saved project. It asks first with the same question
as the web app: the folder and the agents' own sessions stay as they are, as do
the project's agent definitions (with their environment values), settings,
consents, favourites and permission rules; adding the folder again starts a
fresh entry without the forgotten history, sessions and saved messages. The
project open in this client is shown as in use and cannot be forgotten, and a
project used by a live runtime, tab or chat answers "Project in use — stop its
work first".

The client starts in the project and chat of the last time on the same server
(kept in `tui-view.json`). If the current directory is itself a saved project of
this computer's server, that project opens instead. `--choose` shows the list
once; "This terminal client" in the menu turns reopening off.

The server runs a chat in the directory of its project. "In another project or
directory" at the end of the `F4` list therefore opens that directory as a
project and then offers its agents.

## Screen

From top to bottom: the project line, the Agents pane over the chat list (left)
and the chat (right), one message line, one status line.

- **Project line.** The open project, its git branch (`detached at <commit>`
  without one) and its directory. The branch is read again every five seconds.
  Commits ahead and behind and the number of changed files stand behind it.
- **Agents.** Every agent of the project. Choosing one shows or hides its saved
  sessions and "New chat"; choosing a session opens it. With more saved projects
  the pane has a header for each, by name, with `open` at the open one. `Enter`
  or a click unfolds a project and lists its agents and sessions; a folded row
  shows `▸` and an unfolded one `▾`. Opening one goes to that project and
  leaves the pane as it is. `F8` hides the whole pane, its heading too, and
  keeps the fold for when it comes back.
  Its heading, `Agents (type to filter)`, folds the pane with `Enter` or a
  click (`▾` open, `▸` folded) and keeps the focus on it. Typing in a folded
  pane unfolds it and filters with the same letter; the filter survives folding.
  `Up` from the first row reaches the heading, `Down` goes back to the first row.
  The border below it and the one beside the chat can be dragged; a double click
  restores the automatic size (32 columns; as many lines as there are rows, at
  most half of the column). Drags stop where 18 columns, 40 columns of chat or
  two lines of a pane would be lost. The choice, the sizes and the folds are
  kept in `tui-view.json` in the state root and removed by the reset.
- **Chat list.** State and agent per chat (the agent before the title from 40
  columns on, otherwise below it), an empty line between two chats, the directory when it is
  not that of the project, unread mark `*`, pinned
  chats first (`Pinned` in the second line), and the
  chat's subagents below it. The unread mark is shown for chats and listed
  active subagents of other projects too, from the shared read state of their
  project; it clears when the chat is read there, in any client. `>` marks the
  open entry. A group of idle
  subagents is one row that opens and closes. When another project has a live
  chat too, the list has a header per project. `Enter` or a click folds it, and
  its `▸` or `▾` shows which; `Ctrl+F` or a click on its `+` starts a chat there.
  Choosing a chat of another
  project goes to that project and chat. `F9` finds the chats of all projects.
  "This terminal client" in the menu chooses whether all active subagents of
  other projects are listed, or only those that wait for you.
  Its heading, `Chats (F9: find)`, folds the whole chat list with `Enter` or a
  click (`▾` open, `▸` folded), the same way as the Agents pane.
  While either pane is folded the border between them is hidden and the other
  pane takes the freed height; with both folded both headings stay and the
  rest of the column goes to the chat. The stored Agents height is kept and
  comes back when the pane is unfolded. In the narrow terminal the Chats
  window ignores the Chats fold: it has no heading to toggle and always shows
  the rows.
- **Chat.** Title and facts (state, agent, context use, cost), the transcript,
  the question panel, queued messages, the message box.
- **Message line.** The most important message of this project; `F5`,
  "Messages" lists all with their details and actions. Without a message it says
  how many chats and subagents wait in other projects; "Go to the next chat that
  needs input" in the menu visits all that wait, in every project.
  "Mark all read", in the menu and in the context menu of a chat, is there while
  a chat or subagent of this project is unread (`*`). It clears the marks of this
  client and this project's shared marks in other projects' chat lists; chats
  of other projects are not touched.
- **Status line.** Connection, chats that need input, working chats, keys.

The transcript follows new text until you scroll up. `End` follows again.
Going back to a chat returns to the place where you were reading, as long as the
client runs.

Tools, diffs and thoughts are one line each; a running thought and a failed tool
are open. A row that folds shows `▸` folded and `▾` unfolded. Two or more
finished tool calls in a row fold into one line with their
number, changed lines and kinds, as in the web app; a click opens and closes it,
and so does a search that finds text inside. "Show" does not fold them. A click
opens or closes one row, `F6` all of them. A context compaction is one line too;
its summary stays folded until you open it. The menu's "Display of reasoning" and
"Display of tool calls" choose Auto-collapse, Collapsed, Show or Hide with the
meaning of the web app; `Alt+T` and `Alt+R` go to the next one. A difference is
that a choice counts for every chat of this client. It is kept in
`tui-view.json`. A failed tool is never hidden. Diffs are shown as far as the
server sends them.

A chat counts as read after a key press or a wheel turn while the terminal has
the focus and the chat is in front, not merely because text was drawn.

"New since you left" stands before the first row that arrived while the terminal
was in the background or another chat was open. When something is countable it
reads "Since you left: …" with turns finished (a finished turn whose unseen part
has only tool rows counts too), failed tools, open questions and permission
requests; zero counts are left out, and a request that was answered no longer
counts. It gives no count of changed files: tool calls do not report what
commands and subagents change (D-100). Changing the line keeps the reading
place. The line stays until you leave the chat, send a message, or go away
again and miss something new.

When the first unseen place is above the view, a quiet `Back to last seen` line
sits above the message box — only while there is room for it and a transcript
line, and without taking a row when it is not shown. Clicking it scrolls the
place to the top (the `Since you left` line above the row while the marker is
still there) and puts focus in the transcript. The chat menu also has **Back to
last seen** beside "previous message" while that line would be shown. It follows
the shared rule in `src/presentation/backToLastSeen.ts`: the row is remembered
per chat only in this client, nothing is stored or sent, and using the line
marks nothing read or unread by itself. It goes away when the place comes into
view, you send a message, leave the chat, or the row no longer exists; output
while present does not bring it back, and a new first-unseen row after being
away again does. A hidden or folded row leads to the nearest shown row as the
marker does. No key is added; `Shift+Up` already stops at the new-text line.

## Keys

| Key | Action |
|---|---|
| `F1` | Show or hide the help |
| `F2`, `Ctrl+P` | Go to the chat list |
| `F9` | Find a chat or subagent by name, agent or directory |
| `F8` | Show or hide the Agents pane; the fold is kept while it is hidden |
| `F3`, `Ctrl+O` | Choose another project |
| `F4`, `Ctrl+N` | Start a new chat |
| `F5` | Menu |
| `F6` | Show or hide details |
| `Alt+T`, `Alt+R` | Next display of tool calls, of reasoning |
| `F7` | Go to the next chat that needs an answer, in any project |
| `Tab` | Move between message box, question, chat list and agents |
| `Enter` | Send, choose the selected entry, or fold or unfold a heading in the left panes |
| `Alt+Enter`, `Ctrl+J` | New line in the message |
| `Alt+S` | While the agent works: send now instead of queue, or the reverse |
| `Ctrl+V` | Attach the image in the clipboard |
| `/`, `@` | Complete an agent command, a project file |
| `Shift+Up`, `Shift+Down` | Go to your message before or after, or to "New since you left" |
| `Alt+J` | List your messages in this chat; `Enter` goes to one |
| `Ctrl+R` | Search what you sent before, in any chat of the project |
| `Alt+E` | Write the message in your editor |
| `Alt+O` | Model and other options of this chat |
| `Alt+M` | What you can do with the selected chat, agent or session; the same as a right click on it. Elsewhere: with the open chat |
| `F10`, `Alt+I` | Show or hide "This chat": context use, plan, running work and queued messages |
| `Up` | In a list: the heading from the first row; in an empty message box: earlier messages |
| `PgUp`, `PgDn`, `Ctrl+Home`, `End` | Scroll |
| `F12`, `Alt+K`, `Ctrl+Shift+F` | Find a text in this chat, also in folded tools and thoughts; `Enter`, `Shift+Enter`: next, previous match |
| Letters in a menu, in "Find a chat" or in the Agents pane | Show only the entries with these words; `Ctrl+U` empties the filter, in the Agents pane also `Esc` |
| `Ctrl+F` in the list of models | Make the model a favourite, or no longer |
| `Esc` | Close the top window; leave a subagent; twice: stop the turn |
| `Ctrl+C` | Empty the message box; twice when it is empty or not shown: quit |

The function keys come first because zellij and tmux setups take many `Ctrl`
keys. All of them are defined in `src/tui/keymap.ts`, from which the help and
the status line are drawn.

**zellij** uses `Alt+I`, `Alt+J`, `Alt+K` and `Alt+O` itself, except in its locked
mode (`Ctrl+G`). Use `F10` and `F12` there; your messages (`Alt+J`) and the
options (`Alt+O`) are also in the menu, `F5`.

### Find in this chat

`F12`, `Alt+K` or the menu opens a search box over the transcript. While it is open,
tools and thoughts whose folded part holds the text are unfolded. When it closes,
those on the screen stay open and the others fold again. What a display mode
hides is not searched. Many terminals cannot send `Ctrl+Shift+F`, or use it
themselves.

### This chat

A pane at the right with the context use and cost (a warning from 80 % on), the
usage limits of the account where the agent reports them, the agent's latest plan with its progress, and what runs: subagents and background
work. From 140 columns on it stands beside the chat and comes by itself
while there is a plan or something runs. `F10`, `Alt+I`, or "Sidebar: context, plan,
running and queued work" in the menu (`F5`), hides it, or shows it also without either. In a narrower
terminal the key opens it in a window; its headings fold there too, the same
as beside the conversation.

**Uncommitted changes** stands last where git is available: up to ten files that
differ from the last commit, in the whole project and whoever changed them.
`Enter` or a click opens the lines of one, and `Esc` then leads to the list of
all. Worktrees that differ stand below them and open that list. Without changes
the heading says "none", and "not available" when git could
not read the project. Changes alone do not make the pane come by itself.

Each heading (Context, Plan usage, Queued, Plan, Running, Uncommitted changes) folds with `Enter` or
a click and shows `▾` while open or `▸` while folded; its fact stays, and a
warning stands on the heading only while folded. A click on the plan's lines or
on running work goes to it in the chat, or opens the subagent; **Stop**
is there where the agent offers it. The Plan heading itself only folds; its
lines still open the plan. With the keyboard: `Tab` to the pane, `Up` and
`Down`, then `Enter` to toggle a heading or go to an entry, or `S` to stop. The
border can be dragged, and a double click restores its 34 columns. The choice,
the width and the folded sections are kept in `tui-view.json`. While Queued is
folded, the waiting messages stand above the message box again with their
buttons. In a subagent's view, context and plan are the subagent's, and only
subagents are listed as running.

### Filter of the Agents pane

Go there with `Tab` and type. A session is found by its own name and by the
names of its agent and project, which stay above it. Folded projects and agents
are not searched, and neither are sessions the agent has not listed yet; its
"Load more…" stays for that reason. The filter stays while you open a session,
also one of another project. Typing in a folded Agents pane unfolds it first,
and the same letter goes into the filter; folding keeps the filter for when
the pane unfolds.

### Scrollbars

A list, a file or a chat that is longer than its place has a scrollbar at the
right edge; click or drag it. The mouse wheel scrolls without changing the
selected entry, and the next arrow key goes on from that entry. "This terminal
client" in the menu turns the scrollbars off; the chat then shows its own only
while it scrolls.

### Dense

"This terminal client", then "Dense" in the menu fits more on the screen. It is
off until you choose it. In the chat only your own messages have an empty line
above them. `>` marks them, answers have no "Agent" line, a note stands beside
its label, and "copy" stands after the last line of a message. Empty lines
inside an answer stay. The chat list and the Agents pane have no empty lines and
one line per entry; what does not fit beside the name keeps its second line. The
choice counts at once and is kept in `tui-view.json`.

### Themes

"This terminal client", then "Theme…" in the menu offers the web app's themes:
Catppuccin Mocha, Macchiato, Frappé and Latte, Tokyo Night and Tokyo Night Day.
A choice shows at once and is kept in `tui-view.json`. Without one, the client
uses the terminal's own colours. Besides text it colours borders, the selected
row, and added and removed lines.

A theme also changes the terminal's background and usual text colour while the
client has the screen. They go back when it quits, crashes or opens your editor;
only a hard kill leaves them, and `reset` or a new terminal then helps. A
terminal that does not change its background keeps its own colours, and the
client says so. Without 24-bit colour the nearest of 256 colours are used.

### Your own keys and colours

"Keys: show and change" in the menu lists every action with its first and other
keys. Choose one, then "First key" or "Second key", and press the new key; it
counts at once. A key that another action has is taken from it only after a
question, and never when it is the only one there. "Use the usual keys" takes
your choice back, for one action or for all. Keys marked "fixed" cannot be
changed.

The choices are in `tui-settings.json` in the state root, which can also be
written by hand; "This terminal client" in the menu opens it in your editor.
Keys count when the editor ends, colours from the next start.

```json
{
  "keys": { "menu": "ctrl+g", "find": ["f11", "alt+w"] },
  "colors": { "accent": "blue", "error": 208 }
}
```

- **Actions:** `help`, `chats`, `find`, `agents`, `newChat`, `menu`, `rowMenu`,
  `options`, `sidebar`, `details`, `toolDisplay`, `reasoningDisplay`, `nextInput`, `projects`, `focus`, `sendOther`,
  `pasteImage`, `close`, `quit`, `previousMessage`, `nextMessage`,
  `ownMessages`, `findInChat`, `earlierMessages`, `writeInEditor`, `follow`,
  `lineUp`, `lineDown`. An action in the file has only the keys given there.
- **Keys:** function keys, keys with `ctrl`, `alt` or `super`, and `shift` with
  an arrow or paging key. Keys that type text, and those that quit or close, are
  refused for other actions.
- **Colours:** `accent`, `success`, `warning`, `error`; a name of the
  terminal's 16 colours (`blue`, `bright-blue`, `default`) or a number from 0 to
  255. They count before those of a theme. `NO_COLOR` wins over both.
- An entry that cannot be used is named at the start and in the log, and the
  usual value stays. The reset keeps this file.

## Mouse

A click opens a chat, a menu entry or a tool row, answers a question and
presses a key named in the status line. The wheel scrolls the transcript or
moves in a list. Dragging selects text and copies it with OSC 52 on release, if
the terminal allows that. A link opens with `Shift` or `Ctrl` and a click:
this client captures the mouse. Most terminals keep their own selection on
`Shift`+drag.

A right click on a row opens a menu at the pointer. `Esc` or a click beside it
closes it.

- **Chat:** the actions of the web app's `…` menu: rename, mark as unread, pin,
  cancel the turn, restart, stop and close, a new chat with its agent, and the
  next chat that needs input. The chat need not be open. A chat of another
  project can only be opened.
- **Agent:** a new chat; in the open project also edit and remove its definition.
- **Saved session:** open, copy its id, forget it, and delete it at the agent,
  where that is possible. Deleting asks twice, with "Keep session" selected.
- **Subagent, project header:** open it; start a chat in the project or fold it.

Some terminals keep the right button for a menu of their own; use `Alt+M` there.

## Chat workflow

- **Start.** `F4` lists the project's agents. The first start of an agent
  definition shows its exact command, arguments and environment names and needs
  consent, as in the web app. `Esc` declines.
- **Send.** The text stays in the box until the server has accepted it. While
  the agent works, `Enter` queues; the menu lists and removes queued messages, and
  sends one now where the agent takes messages during a turn. A message on its
  way stays above the box as "Sending now", "Sent, waiting for the agent" or
  "Sends next" until the agent has it.
- **Send later.** The menu entry asks when: `20m`, `2h`, `18:30` or
  `tomorrow 8:00`. The message then waits under "Queued messages", where you can
  send it now, change its time or text, or cancel it. The server must keep
  running and the chat must stay open: a server that this client started ends
  with it. The rules are the web app's, see `docs/WEBAPP.md` (**Send later**).
  A text of several lines is changed in your editor.
- **After a usage limit** a line above the message box says when it resets. The
  menu entry **Continue …** sends a message then, and **Continue by itself after
  a usage limit** does so without asking. See `docs/WEBAPP.md` (**After a
  usage limit**).
- **Write in your editor.** `Alt+E` opens the text of the message box in the
  editor, through a private temporary file that is removed afterwards. Closing
  the editor puts the text back into the box; nothing is sent.
- **After a finished turn** one line gives its time and tool calls. See `docs/WEBAPP.md` (**The line after a finished turn**).
- **Earlier messages.** `Ctrl+R` searches what was sent in this project from any
  client. `Enter` puts one into the box without sending it. See
  `docs/WEBAPP.md` (**Search earlier messages**) for what is saved; **Server
  settings** in the menu has **Saved messages** to turn it off and remove the
  saved ones.
- **Saved prompts** in the menu keeps texts under a name on the server, for every
  project and client. Choosing one adds it to the message.
- **Always allow…** below the answers of a permission request shows in full what
  a rule would cover, then saves it and allows the request. **Always allowed** in
  the menu lists the project's rules and removes them. The rules are those of
  `docs/WEBAPP.md` (**Always-allow rules**).
- **Session options.** The line below the message box shows the model and the
  other options the agent named. Click one to choose another value. `Alt+O` or
  `/options` opens all of them on one page: Enter unfolds the values below an
  option, and letters find a value of any option. Enter switches an on/off
  option directly, also in the menu.
  `/model` opens the list of models, filtered as you type; `/model opus` starts
  with that filter. These two commands stay in the client, also when the agent
  has a command of the same name; until the agent named its options they go to it.
- **Agent definitions** in the menu adds, edits and removes agents, for this
  project or for all. **Add agent…** also stands in the list of a new chat.
  `Esc` keeps what was typed. A definition that another client changed meanwhile
  is never overwritten without a question, and removing a global one first
  names the chats that stop. Environment values are shown in the form, not in
  the list.
- **Quote in message** in the menu lists the answers and their paragraphs, and
  adds the chosen one as a quote.
- **Context window.** A line above the message box says when it is nearly full;
  the menu then offers a new chat and the agent's own command to shorten it.
- **Pin** keeps a chat at the top of the list, in every client.
- **Mark this chat as unread** keeps a chat marked until it is opened again;
  other projects' chat lists show that mark too.
- **Waiting chats** are counted in the title of the terminal, as in
  `(2) Schaltpult`.
- **Attach.** By path (relative to the project, absolute, or with `~`) or from
  the clipboard, where the agent takes files. The limits are the server's:
  8 MiB for an image, 2 MiB for another file, 20 MiB in all. On a local
  desktop the clipboard is read with `wl-paste` or `xclip`. Elsewhere, and where
  that program is missing, the client asks the terminal itself (OSC 5522, the
  clipboard protocol of kitty), so `Ctrl+V` attaches an image over SSH too. The
  terminal may ask you for permission; only a PNG is requested, and only when
  you press the key. A multiplexer usually does not pass the protocol on.
  A file is not attached when you leave the chat before it is read.
- **Review changes.** The menu lists every file the chat's tools reported as
  changed, with counts; `Enter` shows all edits of one, `n` and `p` go to the
  next and previous file. `Up` and `Down` choose a line, `Shift` with them
  several, and `Enter` comments on them; the list of files then offers to put
  all comments into the message. See `docs/WEBAPP.md` (**Review changes**) for what is
  included.
- **Uncommitted changes.** The menu lists every file of the project that differs
  from the last commit, whoever changed it, with the same keys as **Review
  changes**. Files of linked worktrees follow, with the name of theirs. See
  `docs/WEBAPP.md` (**Uncommitted changes**).
- **Worktrees.** The menu makes a git worktree for the chat, tells the agent to
  work there and removes those that are done. See `docs/WEBAPP.md`
  (**Worktrees**).
- **Copy.** Click `copy` beside a speaker, or beside the input or output of an
  open tool. "Copy from this chat" in the menu lists answers, their code blocks,
  your messages and tool texts, newest first. Texts that the server did not keep
  whole are not offered. Copying uses OSC 52; terminal control characters are
  removed.
- **Save as Markdown** writes the messages, with one line per tool, to a new file
  on this computer (mode `0600`). An existing file is never overwritten.
- **Continue with another agent.** When the chat has messages, **Continue with…**
  in the menu lists the other agents of the project. Choosing one asks whether
  the new chat gets the **Whole chat** or the **Last 20 messages**; the dialog
  says that sending gives the text to that agent and its provider, that tool
  input and output are left out, and that nothing is sent by itself. The text
  goes into the new chat's message box before any text already typed there, one
  empty line apart, with the cursor kept in the typed text and attachments
  kept, and the source chat stays open and unchanged. When the two together
  exceed the 100,000-character limit, the typed text stays unchanged and the
  terminal says why. Over 90,000 characters (the limit leaves room to write) the
  beginning is left out and the new chat says so. Consent is asked as for any
  new chat; declining or a failed start returns to the source chat.
- **Favourites.** A click on `☆` or `Ctrl+F` in the list of models makes one a
  favourite. Favourites come first and are shared with the web app.
- **Links.** Links in answers, in the agent's question to open a website and to
  the browser are terminal links (OSC 8) in every terminal, http and https only.
  The address is always in view. `PI_HYPERLINKS=0` turns them off. Tool output,
  diffs and files stay as they came.
- **Continue in the browser.** The menu entry shows a link to the chat in the web
  app and copies it on request (OSC 52). In a terminal with links (OSC 8) you can
  open it with a click; because this client captures the mouse, most terminals
  want `Shift` or `Ctrl` with it. The link signs one browser in without a
  password, once and for 5 minutes, so do not share it. A server on the network
  gets one link for each address where other devices reach it. The server refuses to
  load the page from a link on another website: there, paste it into the address
  bar. With a server on `127.0.0.1` it works only on that computer; a server
  that this client started stops when you quit, unless you keep it running. The
  client does not start the browser itself, because other users can read process
  arguments.
- **Options.** Model, mode and the agent's other options are in the menu.
  Automatic approval applies to one chat and is shown as a warning.
- **Fork and rewind.** Where the agent offers it: fork the whole chat, fork at
  one message, or go back before one of your messages (ACP v2 only). Going back asks first;
  the message returns to the box. Changed files stay as they are.
- **Rename**, **sign in**, **sign out**, **restart** and **stop** are in the
  menu. Stopping asks first when work or unsent text would be lost.

### Questions from the agent

Permission requests, forms, links, sign-in and failed work appear in a panel
above the message box. The panel does not take the keyboard while you type;
`Tab` goes to it. For 0.4 seconds after a new question appears it ignores
`Enter` and clicks, so that a key meant for something else does not answer it.

Nothing is cut silently: the panel counts hidden lines, and the answers stay
visible below a long text.

The panel has a frame with its keys in the lower edge, or a bar at the left where
there are fewer than 44 columns. One question with choices takes a number (`1` to
`9`) or `Enter` as the answer. Where several choices are allowed, a number or
`Space` ticks one and `Enter` sends. The last line takes an answer of your own,
where the agent offers a field for one. `d` declines and `c` cancels, except in a
text field; a click on the word does the same.

A form with several questions shows one at a time, with a line of all of them on
top: `*` is a required one without an answer, `✓` an answered one, `!` one to
correct. `Left` and `Right` go to another question, except in a text field, and
so does "Next question". An answer goes on to the next question; after the last
one all answers are listed, and only "Confirm" there sends them. Declining and
cancelling count for all of them.

### Unsent text

Drafts are kept per chat while the client runs. The draft of a chat that is
stopped, and all drafts at the end of the client, are saved in
`tui-unsent.json` in the state root (mode `0600`, the newest 50 texts). The menu
entry "Unsent texts" puts one back, copies or discards it. Several clients can
use the file at the same time.

The server also saves drafts and queued messages of open chats (see
`docs/WEBAPP.md`, **Unsent messages over a restart**). They come back when you
open the session again: the draft in the message box, the queue paused. So this
client keeps no copy of a draft that its own server saves when it stops, and
removes its copy of a text that comes back into the message box. A server that
keeps running does not offer drafts again, so after **Quit, but keep the server
running** they are in `tui-unsent.json`. **Server settings**, **Unsent
messages** in the menu turns the server's saving off; then all drafts go to
`tui-unsent.json` as before.

### Server settings

**Server settings** in the menu (under **Server & agent setup**) shows and
changes the shared server settings: Send while busy, Permission approval,
Inactivity warning, Saved messages, Unsent messages and Log level. It is one
menu page with one row per setting; each row shows what the selected scope
stores (or `Not set, inherits …`) and, below it, the effective value and the
layer it comes from (`Default`, `Global` or `This project`). The **Scope** row
switches between **Global** and **This project**; it starts at **This project**
when the menu opens. Log level is global only, and its row says so. A new
shared setting comes from its catalog key and `SETTINGS_META` entry (required
`section`, optional terminal `notice`), whose shared `SETTINGS_ORDER` gives
both clients the same rows and order without a key list of their own.

Enter on a setting opens its page. A setting with fixed values offers them
directly; the current one is marked `●`. Inactivity warning has
**Change value…**, which asks for a whole number of seconds from 0 to 86400
(0 disables the warning). Typing in that dialog changes nothing until
**Save**: **Cancel** or `Esc` drops the typed text, and the page shows the
stored or inherited value again with no changed notice. Saving unchanged text
does nothing too, compared with the value the dialog opened with. Invalid
input and an offline or refused save stay in the dialog with the reason and
keep the typed text. A draft that was sent but refused stays on its page as
not saved, with **Discard unsaved value** to drop it unless a conflict offers
its own choices. A scope that stores a value of its own offers **Remove
stored value from …**; removing deletes that layer's entry, so the value is
inherited again or falls back to the shipped default. It never writes 0 or
another value. The Saved messages page says saved messages can contain
secrets, and the Unsent messages page says saved drafts and queued messages
can contain secrets.

Saves and removals use the web app's keys, frames and commands
(`settings/save`, `settings/remove`) with the stored revision, through the
same logic in `src/client/settingsEdits.ts` as the web app
(`docs/WEBAPP.md`, **Approval, inactivity and logging settings**). The
inactivity dialog saves against the revision it opened with, so a broadcast or
a lost and restored connection while it is open cannot overwrite a later
change: the answer is a stale conflict showing the current value. A change
made by another client meanwhile is never overwritten: a settings broadcast
keeps your unsaved draft and shows **Use current**; a stale save or removal is
refused, shows the current value and the layer's revision, and offers **Apply
mine with current revision** or **Use current**. Saved messages and Unsent
messages are the same two server settings as in the web app; there are no
separate message-saving toggles in the terminal client.

### Signed-in devices

**Signed-in devices** in the menu lists the browsers and terminals that are signed
in to the server, and signs one out after a question. It is the list of the web
app's settings ([WEBAPP.md](WEBAPP.md#optional-password-sign-in)).

## Subagents

Open a subagent from the chat list or from "Background tasks" in the menu. Its
view is read-only and has no message box; its permission requests can be
answered. The menu goes to its parents and stops it, where the agent allows
that. `Esc` returns to the chat.

## History

The Agents pane opens saved sessions. "Saved sessions" in the menu lists the sessions of every agent of the project:
open, copy the session id, load more, and forget. An agent that needs consent or
a sign-in first says so in its row. What is listed and what "forget" and "delete" remove is
specified in `docs/WEBAPP.md` (**History**).

## Files

"Files" in the menu browses the project as the server allows it and
shows a file read-only with line numbers. `e` opens the file in the editor. It
is offered only without `--server`, because a remote server's files are not
here. The client gives the terminal to the editor and takes it back afterwards.

## Reset settings and state

The menu entry removes the server's settings, agent definitions and stored
state for all projects, exactly like the web app, after the same typed phrase.
It also removes the saved unsent texts and the last place. Then the client

- stops a server that it started and starts a fresh one, or
- waits up to 20 seconds for another server to restart and signs in again.

## Connection loss

The client reconnects by itself, keeps the text in the box and shows the state
in the status line. A message that was on its way is marked as not confirmed
until the server says whether it arrived. After the session has ended it asks
for a sign-in. If the server that it started dies, the client ends with a
sentence.

## Untrusted text

Agent output, titles, paths and server sentences can contain terminal control
sequences. All of it passes `src/tui/sanitize.ts` before it is drawn: control
characters, escape sequences and characters that reorder text are removed. In
commands, addresses and permission requests they are written out instead (for
example `\u001b`), so that nothing you decide on is hidden.

Links are opened only for allowed address types, after you choose them, with
`xdg-open` (`open` on macOS) on a local desktop; otherwise the address is shown.

## Status for the terminal

Terminals that support the Program Status Protocol (OSC 7501) are told
what the chats of all projects do; the first that is true counts:

- `blocked`: a question or a permission request is open that you are not looking
  at, or a chat needs a sign-in. Nothing else.
- `working`: an agent works.
- `error`, `done`: a turn failed or ended, and you have not pressed a key or come
  back to the window since.
- `idle`: anything else, also after you stopped a turn yourself.

The number in the title of the terminal counts the chats with a question or a
sign-in. The message holds a count of chats, never titles or questions.
The status is removed on exit. `PI_PROGRAM_STATUS=1` sends it without asking the
terminal, `0` never sends it.

## Notifications

While the terminal is in the background, the client rings the bell and sends a
desktop notification (OSC 9) when an agent of any project finishes, fails
or needs an answer. At the end of a turn there is no bell in a terminal that
supports the protocol above: it shows the end itself. It says what happened, whether that was in another project,
or how many chats have news, never a title or the name of a project. This needs a terminal that reports its focus; a multiplexer may pass on
only the bell. "This terminal client" in the menu turns it off.

## Log and exit

The log of the client and of the server that it started is `tui.log` in the
state root (default `~/.local/state/schaltpult/`, mode `0600`). It contains no
login link, cookie or password.

On a quit, a signal or a failure the client restores the terminal and leaves
only its last sentence in the shell, not the transcript.

## Code and verification

`src/tui/` holds only presentation, terminal and transport glue. Connection,
chat state, submission and formatting are shared with the web app in
`src/client/`, `src/presentation/` and `src/wire/`.

| Test file | Covers |
|---|---|
| `test/tuiApp.test.ts` | Start, sign-in, projects, reading a chat, reconnect |
| `test/tuiChat.test.ts` | Writing, questions, options, stop, failures |
| `test/tuiMenu.test.ts` | Menu, mouse, subagents, sessions, forks, files, unsent text |
| `test/tuiComforts.test.ts` | Jumping, editor, earlier messages, pins, Markdown, new text, notifications, last place |
| `test/tuiTheme.test.ts` | Themes: colours, choice, giving the terminal its colours back |
| `test/tuiRowMenu.test.ts` | Context menus of chats, agents and sessions |
| `test/tuiAgents.test.ts` | Agent definitions: add, edit, conflict with another client, removal |
| `test/tuiMessageComforts.test.ts` | Saved prompts, quotes, comments on changes, unread mark, what came while away |
| `test/tuiServerSettings.test.ts` | Server settings: rows, scope switch, change and remove, invalid input and Cancel, conflict with another client, stale save after reconnect, secrets notices |
| `test/settingsEdits.test.ts` | Shared settings controller: revisions, offline and invalid refusals, echoes, frames |
| `test/tuiClipboard.test.ts` | The clipboard image over OSC 5522: support, chunks, stalled packets, refusals |
| `test/tuiProcess.test.ts` | Real process: exit paths, own and joined server, reset |
| `test/tuiSanitize.test.ts`, `test/tuiOptions.test.ts`, `test/tuiSettings.test.ts`, `test/tuiShared.test.ts` | Text cleaning, options, shared modules |

## Limitations and non-claims

- Not available: diagnostics, appearance, tab duplication and the command
  palette. Use the web app. The shared server settings are in the menu
  (**Server settings**); VS Code's own settings stay in VS Code.
- Agent definitions: hidden options, raw JSON and values with line breaks or
  control characters can be changed only in the web app. They stay as they are
  when another field is saved.
- OSC 5522 was tested against its specification, not with a real kitty.
- Themes were tested with an emulated terminal, not with each real one.
- Images are shown as text. Files cannot be dropped on the terminal.
- The client speaks HTTPS only to a reverse proxy that terminates TLS; the server itself speaks plain HTTP.
- A client that joined the server of another terminal client loses it when that
  client quits. Start it again to continue.
- A server from a version without `server.json` cannot be found; use
  `--server`.
- Screen readers were not tested, and no claim is made for them.
- Not yet tried with a production agent or over SSH.
