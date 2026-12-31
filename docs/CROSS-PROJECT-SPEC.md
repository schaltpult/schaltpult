# Running agents across projects — specification

- **Status:** Stages 1 to 6 implemented
- **Date:** 2026-12-23
- **Hosts:** standalone server, web app, terminal client (TUI)
- **Out of scope:** the VS Code extension. Its behavior and rendered output
  MUST NOT change.

The words MUST, MUST NOT, SHOULD and MAY describe the intended contract.
All product questions raised so far are decided (section 1).

## 1. Goal

One look shows every running agent on a server, whatever its project. One
action opens any of them.

Today a client shows the chats of one project. The server already runs any
number of projects at once (`src/server/projects.ts`), but the other projects
are visible only as a count of live chats in the Projects list.

### Decided

| # | Decision |
| --- | --- |
| X-1 | The Running agents pane is always grouped by project. There is no "this project / all projects" mode. |
| X-2 | A group exists for the open project and for every project with at least one live chat. |
| X-3 | A chat of another project can only be opened from the pane. All other actions need the switch first. |
| X-4 | The web app switches without loading the page again (Stage 5). Stages 1 to 4 reloaded the page; 6.2 describes that, and the reload stays as the way out when the new app cannot start. |
| X-5 | Bell and pending count, "Next needing input", desktop notifications and the TUI's terminal status cover all projects. |
| X-6 | State kept across a switch stays in memory (server tab context, `sessionStorage`, process memory). None of it is written to disk. |
| X-7 | The Agents/history pane covers all saved projects, grouped like the Running agents pane (Stage 6). Stages 1 to 5 kept it on the open project. |
| X-8 | Groups stay in name order. The open project is marked, not moved. |
| X-9 | The user chooses how subagents of other projects are shown: a count plus those that wait (default), or all active ones. |
| X-10 | Search, command palette and the TUI's finder cover all projects. |
| X-11 | A finished chat of another project gets no lasting mark in this version. |
| X-12 | Opening a project from the Projects list returns to its last chat, or to its start page if there is none. |
| X-13 | There is no setting that hides other projects. |
| X-14 | Each group header offers "New chat in this project". |

### Not goals

- Chats of two projects side by side in one tab or terminal.
- Commands to a project the connection is not bound to.
- Agents on other servers, or agents run by the VS Code extension.
- Drafts that survive a server restart.

## 2. Terms

- **Open project:** the project the connection is bound to
  (`conn.boundProjectId`).
- **Other project:** any other project on the same server.
- **Project feed:** the new read-only stream about live chats of all projects.
- **Switch:** the client leaves the open project and opens another one, with a
  target chat.

A chat is identified by `(projectId, chatId)` everywhere in this feature. A
`chatId` alone MUST NOT be used as a key, tag or lookup across projects: each
project mints its own ids, so two projects can use the same one.

## 3. Invariants

1. One connection is bound to one project. A bound connection never commands
   another project. `validateCommandAuthority` keeps refusing that.
2. The project feed never creates a runtime, activates an application, starts
   an agent, or changes any project's state.
3. The feed carries no prompt text, transcript, request content, draft, URL or
   raw agent session id. Its only read fact is one `unread` flag per chat and
   listed active subagent, from that project's shared read state.
4. The open project is always drawn from its own overview snapshot, never from
   the feed. The feed is only for other projects.
5. Switching stops nothing: no chat, turn, request or agent process.
6. VS Code output stays identical. Grouping is an explicit option of the shared
   renderer that the extension does not pass.

## 4. Project feed (server)

### 4.1 Availability

The server advertises the feature in its `session/status` frame:

```ts
{ type: "session/status", status: "authorized", runtimeId, tabId,
  features?: readonly string[] }   // contains "project-feed"
```

A client MUST subscribe only when the feature is advertised. A client talking
to an older server shows the open project alone, as today. An older client
never subscribes and never receives a feed frame.

### 4.2 Commands

| Command | Target | Effect |
| --- | --- | --- |
| `projects/feed-subscribe` | connection | Starts the feed and answers with a full snapshot |
| `projects/feed-unsubscribe` | connection | Stops the feed |

Both are connection-level commands in `src/protocol/commandTable.ts`: they
carry no project claim and work before and after a project is bound. A second
subscribe sends a new full snapshot and creates no second subscription. The
subscription ends with the connection, so a client subscribes again after every
reconnect.

### 4.3 Frame

```ts
type ProjectFeedFrame = {
  t: "projects/feed";
  /** Rises within one connection; starts again on a new one. */
  rev: number;
  groups: readonly ProjectGroup[];
};

type ProjectGroup = {
  projectId: string;
  name: string;          // the catalog's display name
  directory: string;     // canonicalDir
  cards: readonly ProjectCard[];
};

type ProjectCard = {
  chatId: string;
  title: string;
  agentDisplayName: string;
  primary: CardPrimaryState;
  detail?: string;
  lastActivityAt?: number;
  queued?: number;
  background?: number;
  pinned?: true;
  /** Unread in its project's shared read state; absent = read. */
  unread?: true;
  /** "Possibly stalled", without the turn identity. */
  stalled?: true;
  /** Requests waiting in the root chat; kinds only. */
  pendingRequests?: readonly ("permission" | "elicitation-form" | "elicitation-url")[];
  /** Subagents that run or wait for an answer; absent = none. */
  activeChildren?: readonly ProjectChildRow[];
};

type ProjectChildRow = {
  childId: string;
  title: string;
  stateLabel?: string;
  needsInput: boolean;
  /** Unread in its project's shared read state; absent = read. */
  unread?: true;
  /** 1 = direct child of the root chat. */
  depth: number;
};
```

Rules:

- Every frame is a full snapshot. There are no deltas in this version.
- `groups` contains exactly the projects with at least one live chat, the open
  project included. The client leaves out its own open project (invariant 4).
  Filtering in the client avoids a race while a connection binds.
- Groups are sorted by name (case-insensitive), then directory. Cards keep the
  order of the existing overview: pinned first, then creation order.
- `title` follows the existing precedence: user, session, history,
  `Chat N`.
- `detail` uses the same browser wording as today's snapshot.
- `activeChildren` holds only subagents that run or wait, in announcement order.
  Idle and historical ones are left out. If an ancestor is left out, `depth`
  counts only the ancestors that are in the list. The server always sends the
  full active list and does not know the display choice (7.3); the client
  derives the count and filters the rows.
- **One unread flag, shared by the project.** Each project runtime owns one
  read state (`createSharedReadStates`, the same `createReadStates` rules as
  the per-tab model): appends mark a chat or subagent unseen, reading it in any
  connection of that project (acknowledgment, open, write or **Mark all read**)
  updates the same state, so the feed's flag appears on unseen output and clears
  when read in another client or tab. **Mark as unread** and **Mark all read**
  stay scoped to the open project and update that state. Only the flag crosses
  the feed; drafts, content and the open project's per-tab read state do not.
  The feed publishes on a flag flip, never for every streamed chunk.
- **No "stopping" from other tabs.** That is per-connection state today. A chat
  that is ending may show its last state until it leaves the feed.

The types live in `src/agentOverview/` as a browser-safe contract, without
runtime imports.

### 4.4 Building it

- `rootFacts()` in `src/server/rootsPresentation.ts` mixes shared facts with
  per-connection state (unread, draft, stopping). The shared part moves into one
  function used by both the overview snapshot and the feed. The existing
  snapshot MUST stay byte-identical.
- One feed source per server builds the snapshot once and shares it between
  subscribers. It does no work while nobody is subscribed.
- `ProjectRuntimes` gets a listener for "an application was activated". The
  source needs it because `application()` is undefined until the first launch.
- For each active runtime the source listens to `application.facts`,
  `onTitleChange` and the pin/history store.
- Transcript appends alone MUST NOT cause a frame.
- Changes are coalesced: at most one frame per 250 ms, with the last change
  always sent. An unchanged snapshot is not sent. `createCoalescedPublisher`
  already offers coalescing and deduplication.
- A project whose facts throw is left out of that frame and logged. It MUST NOT
  stop the feed for the others.

### 4.5 Authorization and privacy

The feed needs the same authorized session as the socket itself. The server has
one user, and that user can already open every saved project, so the feed grants
no new access.

It does show titles of one project while another is on the screen, for example
while sharing it. There is no setting for that (X-13). A collapsed group hides
its chat titles, but its name and state stay visible.

## 5. Naming the target chat

A resumed connection shows the surface its tab context recorded, which is the
chat that project showed **last**. `restoreChatId` is only a fallback for an
unknown token. Neither opens the chat the user just chose.

`webview/ready` therefore gets two optional fields:

```ts
openChatId?: string;    // same shape rule as mountedChatId
openChildId?: string;   // only together with openChatId
```

- The server binds the project and resolves the resume token as today. The
  context's draft, read state and scroll positions are restored.
- If `openChatId` is live in the bound project, it is presented **instead of**
  the recorded surface, and becomes the recorded surface. The old surface MUST
  NOT be shown first: that would flash the wrong chat and could mark it read.
- An unfinished launch or consent card recorded in that context is not
  cancelled by the switch.
- If `openChildId` is no longer available, the root chat opens with the
  existing recovery notice.
- If the chat ended meanwhile, the recorded surface is presented and the client
  says `That chat is no longer open.`
- The fields are used once. A reconnect sends `mountedChatId` as today.

## 6. Switching

### 6.1 Shared rules

Each client has one switch function:

```ts
type SwitchTarget = {
  projectId: string;
  chatId?: string;
  childId?: string;
  /** Open the launcher of that project. */
  launcher?: true;
};
switchProject(target: SwitchTarget): void;
```

The pane, the finder, notifications, "Next needing input" and the Projects list
all go through it. No caller reloads or reconnects by itself.

1. A target in the open project is not a switch. It uses `overview/activate` or
   `overview/select-child` as today.
2. A switch needs a live connection. Otherwise the control is inert, like every
   other command. This also protects text typed while offline, which only this
   page holds.
3. Before leaving, the client sends what is still pending: the composer draft
   and the debounced scroll position.
4. Work that would be lost needs a confirmation (6.4).
5. While a switch is running, further switch requests are ignored.
6. If the project cannot be opened (`project-missing`, `unknown-project`), the
   client stays where it is and says why. The client MUST therefore call
   `POST /api/projects/open` **before** it leaves the old project.

### 6.2 Web app: reload

1. Check rule 2 and the confirmation, then open the project over HTTP.
2. Flush the scroll position. The draft is sent with every change.
3. Write a one-time record to `sessionStorage`:
   `schaltpult.switchTarget = { v: 1, projectId, chatId?, childId? }`.
   Stage 3 adds `launcher?`.
4. Send `tab/release` (6.3), wait for the close, then reload the page.
5. At boot, read and **delete** the record before anything else uses it. It wins
   over `lastProject` and `lastChat`.
6. Restore the project through the normal refresh path, with the stored token
   for that project and `openChatId`.
7. Put the keyboard focus into the composer, or on the pane's row if the chat
   cannot be written to.

A record that is malformed or names an unknown project is dropped, and the
normal refresh path runs. A boot with `?project=`, a login token or a clone
ticket ignores and deletes the record.

If `sessionStorage` cannot be written, the app MUST NOT reload. It says so and
names the new tab (6.5) as the way.

The boot SHOULD show the shell in its loading state at once, with the target
project's name, so the switch does not look like a page error.

**What survives**

| State | Kept by | Change |
| --- | --- | --- |
| Drafts, scroll, read state, valid half-filled forms, attached files | Server tab context, by token | none |
| Token per project (up to 16) | `sessionStorage`, `src/client/resumeToken.ts` | none |
| Unconfirmed sends | `sessionStorage`, looked up after resume | none |
| Rail sizes, drawer | `sessionStorage` | none |
| Files view: selected file, open folders, scroll | `sessionStorage`, one project only | one entry per project, at most 16, oldest dropped |
| Collapsed groups | — | new, 7.4 |

A context can still be evicted: the server keeps 32 disconnected contexts and
about one million characters per project. The existing eviction message covers
that.

### 6.3 TUI

The TUI already ends one client and starts another. Three things change:

1. **Keep the token.** `createTuiClient` makes a new memory store each time, so
   the token is lost and the next visit starts with a fresh context. The store
   moves up to `app.ts` and is kept per server for the life of the process.
   Coming back then restores drafts and read state.
2. **Release before returning.** If the server still counts the old connection
   as live, it treats a quick return as a duplicated tab and gives it an empty
   context. A new command `tab/release` is sent last on the old socket. The
   server detaches the context and closes the socket; the close is the answer. Because it
   follows the draft on the same socket, the draft is always stored first. The
   client opens the next connection after the close, or after one second.
3. **Unsent texts.** `leaveChat` copies every draft to the kept texts because
   the server used to forget them. That copy stays as a safety net. When the
   resumed context returns the same text for the same chat, the copy is removed.
   Otherwise every switch would announce "unsent texts are kept".

Quitting the TUI works as today.

### 6.4 Confirmation

The switch asks only for work it would really lose:

| Situation | Behavior |
| --- | --- |
| Unsaved edits in agent management or settings | Ask: `Discard unsaved changes and switch project?` |
| A file is still uploading | No question; the server handles it before `tab/release` |
| Draft, queue, running turn, open request | No question; nothing is lost |
| Text in the launcher that was not started | No question; it is not kept |

### 6.5 New tab (web app)

Ctrl/Cmd-click and middle-click on a chat of another project open
`/?project=<id>&chat=<chatId>` in a new tab. The current tab stays as it is.

`chat` is a new parameter. Both parameters are removed from the address at boot,
as `project` is today. If the chat is live, the tab opens it directly: this
starts no agent. Otherwise the tab shows the project and says that the
chat is no longer open.

### 6.6 Projects list

Rows of other projects currently offer **Open** only while the tab holds no
chat. With the switch they always offer it, and it opens that project where the
tab last left it: the last chat, or the start page if there is none (X-12).
**Open in new tab** stays.

The text "switching requires a new tab" and the lock on the directory form go
away.

## 7. Running agents pane

### 7.1 Layout

```text
RUNNING AGENTS                     2 need input
▾ nobs                                     2
    Sandbox escape tests     needs input
    Release notes            working
▾ schaltpult   (open)                      3
    Fix reconnect flake      working
      └ test-runner          running
    Review auth flow         needs input
    Docs pass                ready
▸ website                         1 · working
```

- **Order:** groups are sorted by name and never move because of activity or
  because of a switch. The open project is marked, not moved.
- **One group only:** if the open project is the only group, no group header is
  drawn, and the pane looks as it does today.
- **Header:** name, number of chats and, when it applies, `needs input`. A
  collapsed group also shows its most urgent state, in this order: needs input
  or sign-in, failed, working, ready.
- **Same names:** groups with equal names also show the part of the path that
  tells them apart (`disambiguateDirectories` exists for this).
- **Counts line:** `needs input` counts all groups. The other counts are for all
  groups too, so the line matches what the pane shows.
- **Open project without chats:** its group shows the existing empty text.
- **No project open yet** (start page): the pane shows all groups from the feed.

### 7.2 Rows

| | Open project | Other project |
| --- | --- | --- |
| Source | overview snapshot | project feed |
| Click / Enter | show the chat | switch, then show the chat |
| Menu, rename, pin, cancel, stop | as today | not drawn |
| Subagents | full tree | the user's choice, 7.3 |
| Unread mark | as today | the same mark, from the project's shared read state |
| Draft mark | as today | none |

Controls that cannot work are left out, not disabled. The row's accessible name
says that it opens another project:
`Release notes, working, project nobs. Opens the project.`

The group header has one action besides collapsing: **New chat in this
project**, which switches with `launcher: true`. It is visible without hover.

### 7.3 Subagents of other projects

The setting **Subagents in other projects** has two values:

| Value | Shown under a chat of another project |
| --- | --- |
| `Count and waiting` (default) | The number of active subagents, and one row for each that waits for an answer |
| `All active` | One row for each active subagent, indented by depth |

- It is a preference of the client, not of a project. The web app keeps it in
  `localStorage` next to its other appearance choices and offers it in
  Settings. The TUI keeps it in `tui-view.json` and offers it in the menu under
  "This terminal client".
- A change applies at once, without a new request to the server.
- An unknown stored value means the default. Reset-all removes the setting.
- Choosing a subagent row switches to its project and opens that subagent.
- The open project always shows its full tree, whatever the setting.

### 7.4 Collapsing

- Groups start expanded.
- The state is kept per client: `sessionStorage` in the web app, process memory
  in the TUI.
- Opening a chat in a collapsed group expands it.
- A group that disappears and returns keeps its state for the session.

### 7.5 Updates and staleness

- Rows are patched in place by `(projectId, chatId)`. Focus, scroll position and
  an open rename field survive every feed frame.
- While the connection is not live, groups of other projects stay visible, are
  marked as not current and cannot be opened.
- When the focused row disappears, the focus goes to the next row in the group,
  then the previous one, then the group header.

### 7.6 Keyboard and accessibility

- **Web app:** each group is a labelled group with a real button as header
  (`aria-expanded`). Arrow keys move across group borders; Left and Right
  collapse and expand on a header.
- **TUI:** headers are list rows. Enter toggles them. Existing keys for the list
  do not change.
- States are never shown by color alone.
- A new request in another project is announced once, politely, with the
  project's name.
- Narrow screens use the same groups inside the existing drawer or overlay.

### 7.7 Search

The filter of the Chats pane, the command palette and the TUI's finder search all
groups. Results of other projects show the project name and switch when chosen.
Results in the open project come first when the match is equal.

## 8. Attention

### 8.1 Bell and pending strip

- The bell counts waiting chats and subagents in all projects.
- The web app's pending strip lists the open project first, then the others,
  each with the project name. Its existing limit applies to the whole list.
- The TUI's message line says how many wait elsewhere, for example
  `2 waiting in other projects`. A message of the open project has priority.

### 8.2 Next needing input

1. If nothing waits in other projects, `overview/next-input` runs exactly as
   today.
2. Otherwise the client builds one list: waiting chats of the open project, then
   those of the other groups in pane order. It opens the entry after the one
   displayed now, and wraps at the end.
3. An entry in another project is a switch. Nothing is answered automatically.
4. With an empty list the existing `No chat needs input.` is shown.

After a switch the open project is a different one, so "open project first"
would jump back and forth between two projects. The round therefore remembers
the entries it visited, across the switch, until all were seen or an entry is
answered.

### 8.3 Desktop notifications

- The existing opt-in (web app) and menu setting (TUI) decide for all projects.
- `createChatEventWatcher` keeps comparing snapshots, but by
  `(projectId, chatId)`. A chat seen for the first time reports nothing.
- **Web app:** the text names the project. The tag becomes
  `schaltpult:<projectId>:<chatId>`, so several tabs still produce one
  notification. A click focuses the tab and switches if needed.
- **TUI:** still never a title and also no project name, because a desktop shows
  notifications to anyone who looks. The text may say `in another project`.
- An event that happens during the reload itself can be missed. The bell and the
  pane are right again after the reload.

### 8.4 TUI terminal status (OSC 7501)

`programStatus` receives the chats of all projects. `blocked` wins over
`working`, `working` over `idle`, in any project. The message stays a count.

## 9. Where the code goes

| Part | Place |
| --- | --- |
| Feed contract, merging feed and overview, group order, counts, collapsed summary, next-input round | `src/agentOverview/` (pure, shared) |
| Feed subscription, revision check, `openChatId`, release | `src/client/` |
| Event watcher keyed by project | `src/presentation/chatEvents.ts` |
| Feed source, commands, activation listener | `src/server/` |
| Group headers in the overview renderer, as an explicit option | `src/webview/overviewComponent.ts`, `overviewCards.ts` |
| Reload switch, target record, confirmation, `?chat=` | `src/webapp/` |
| Client change, shared store, list rows, status line | `src/tui/` |

The web app and the TUI MUST use the same merged model:

```ts
type AgentGroupsModel = {
  groups: readonly {
    projectId: string; name: string; directoryHint?: string;
    open: boolean; collapsed: boolean;
    summary: { chats: number; waiting: number; state?: CardPrimaryState };
    rows: readonly (
      | { kind: "own"; card: CardSummary }
      | { kind: "other"; card: ProjectCard }
    )[];
  }[];
  /** False: draw no group headers. */
  showHeaders: boolean;
  waiting: number;
  /** False while disconnected. */
  current: boolean;
};
```

Everything from an agent or a path is text, never markup. The TUI passes it
through `sanitize.ts`.

## 10. Stages

Each stage is usable and testable without the next one.

### Stage 1 — Switch
`openChatId`, the web app's reload switch, `tab/release` and the TUI's kept
token, files hint per project, confirmation, Projects list.

Done when:
- A → B → A restores draft, scroll position, chat and files view in the web app,
  and draft and chat in the TUI.
- The same holds when the switches follow each other as fast as possible.
- Switching while an agent streams loses no output and stops nothing.
- The chosen chat is the first one shown, and the previously shown chat of that
  project does not become read.
- A missing project leaves the client where it was.

### Stage 2 — Feed
Feature flag, commands, frame, source, shared facts function.

Done when:
- Two projects with equal `chatId`s stay separate.
- Subscribing creates no runtime and starts no process.
- Streaming text alone produces no frame, and bursts produce at most one per
  250 ms.
- The existing overview snapshot is unchanged, and old client/new server and new
  client/old server both work.

### Stage 3 — Grouped pane
Merged model, both renderers, collapsing, the subagent setting, search, new tab with `?chat=`.

Done when:
- One project only: no group header in either client.
- Both values of the subagent setting work in both clients and survive a
  restart of the client.
- VS Code's rendered output is unchanged.
- Focus and an open rename field survive feed frames.
- The pane is usable by keyboard, at 320 px, and in a narrow terminal.

### Stage 4 — Attention
Bell, strip, next needing input, notifications, terminal status.

Done when:
- "Next needing input" visits every waiting chat in three projects once before
  it repeats.
- Two tabs on different projects produce one notification per event.
- A project that appears for the first time causes no old notifications.

### Stage 5 — Web app without reload
Replaces the last step of `switchProject`; no caller changes. The tab ends its
app and starts a new one in the same document (`src/webapp/page.ts`), so no
feature has to know how to forget a project. Everything that would outlive an
app (listeners on the page, timers, answers, the socket, elements outside the
shell) goes through `src/webapp/appScope.ts` and ends with it. The new app reads
the target record and the tokens as after a page load. The browser keeps the old
picture until the first content of the new project, for 300 ms at most.

The old app hands the new one what does not depend on the project: the groups,
the saved projects, the recent ones, the scroll positions of the rail, and the
name of the target (`Handover` in `src/webapp/page.ts`). On a slow connection
only the chat pane therefore changes: it says "Opening <chat>…", never that no
project or chat is selected, and the side panes keep their rows. Handed-over
rows are shown until the server sends its own; they authorize nothing.

Requirements: the page gets a real teardown of everything that belongs to a
project (chat view, receipts, pending authority, drafts, revisions, agents list,
overview, failed work, files, configuration, diagnostics, local messages). Late
frames of the old socket are dropped by identity of the socket. A test MUST
prove that no text of project A is in the DOM after the switch to B.

### Stage 6 — Agents of every project
The Agents pane can be filtered in every client: letters typed in the list, or in
the box above it (web app, VS Code), leave the entries whose own name, agent or
project has these words. The rule is `src/presentation/treeFilter.ts`. The web app
and the terminal client keep the filter in a switch. Folded entries and sessions
that are not listed yet are not searched; "Load more…" stays.

The Agents pane lists every saved project of the server by name. The open one is
marked, not moved, and unfolded; the others start folded. Unfolding another project lists its
agents, and expanding an agent lists its saved sessions there, with the same
consent and sign-in as in the project itself. Opening a session, or starting a
chat, creates the chat in that project and then switches to it. Adding, changing
and removing agents needs the switch first (X-3).

- A connection is bound to one project (I-1), so each unfolded project gets a
  second, **browsing** connection. It opens with `agents/browse {browse:
  projectId}`; the server offers it as the feature `agents-browse`. An older
  server lists the open project alone.
- A browsing connection may send `agents/*` commands and `tab/release`, and
  receives `agents*` frames, nothing else. It shows no chat, has no tab context
  to resume and does not count as a use of the project ("last opened" stays).
- The server answers `agents/browsing`, `agents/browse-refused {reason}` or,
  after a session was opened, `agents/opened {projectId, chatId}`. The client
  then switches to that chat by the normal rules of section 6.
- **A switch leaves the pane as it is:** the order, what is unfolded, the expanded
  agents and their sessions, and in the TUI the selected row. The next client
  gets this in memory (`AgentsMemory`). The server keeps a listing per
  connection, so the new connections expand the same agents again; until each
  list is there, its last rows stay (`src/client/agentsKeeper.ts`). Pages behind
  "Load more" are loaded again, too. In the TUI the old screen stays until the
  new one is there and takes no input. The project that was left stays unfolded.
- Folding a project closes its connection and ends its listings. A lost
  connection is tried again after 0.5, 1, 2 and 4 seconds.
- Client core: `src/client/agentProjects.ts`. Web app:
  `src/webapp/features/agentProjectsFeature.ts`. TUI: `src/tui/agentRows.ts`.

**Where am I.** Both clients name the open project, its directory and its git
branch at the top. The TUI's top line opens a list of the projects, with a click
or `F3`. The branch comes from `GET /api/projects/<id>/branch`, which reads
git's own files and starts no process; a client asks every five seconds and
after a switch (`src/client/projectBranch.ts`), because an agent can change it at
any time. The counts behind it come from `GET /api/projects/<id>/git`, which does
run git (D-103, `src/client/projectGit.ts`).

### Tests and documents
- New tests are classified in `test/test-tiers.json`. The merged model, the
  next-input round and the target record are pure and can be P. Server, browser
  and terminal tests are E.
- After Stage 1: update "One project per tab" and "Concurrent projects and
  isolation" in `docs/WEBAPP.md`, and "Projects" in `docs/TUI.md`.
- After Stages 3 and 4: update the Running agents, notification and terminal
  status sections of both.
- Record X-1 to X-14 in `docs/DECISION-LOG.md` when Stage 1 is merged.

## 11. To revisit after use

- **Finished mark (X-11).** Live chats and listed active subagents of another
  project now show the shared unread flag (D-98). A finished chat still leaves
  the list and keeps no lasting mark, so it is noticed only through the
  notification and its state `ready`. If that is not enough, the next step is a
  mark per client, kept in memory until the chat is opened there. It needs no
  server change.
