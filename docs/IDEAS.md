# Ideas

Features that were considered and not built. Nothing here is planned or decided.

## Diagrams and formulas in replies

Draw fenced `mermaid` blocks and `$$...$$`, `\[...\]`, `\(...\)` formulas in the
web app and the VS Code chat. The terminal client keeps the source.

- **Not built because:** it needs new dependencies (`mermaid`, `katex`).
  *(User decision 2026-12-24.)*
- Barely ever used by most agents in their replies.
- Mermaid does occur in Markdown files, so a preview in the Files region is
  probably the better first use.
- Load the libraries only when a message needs them, from the package and never
  from a CDN.
- Draw only complete blocks. Keep the source one click away, and show it when
  drawing fails. Copy still copies the source.
- No single `$` as a formula mark: prices and shell variables use it.
- Agent output is untrusted: mermaid in `strict` or `sandbox` mode, KaTeX with
  `trust: false`, size limits, and no weaker CSP.

## Push notifications and installable web app

Tell the user on the phone that an agent needs an answer, finished or failed,
also with the browser closed.

- **Not built because:** it needs a new dependency (`web-push`).
  *(User decision 2026-12-24.)*
- Browsers allow it only over HTTPS or on localhost. The server speaks plain
  HTTP, so a phone over WireGuard also needs an HTTPS reverse proxy.
- Messages go through the browser vendor's push service, encrypted. The text
  carries no titles, project names or message content (as in D-65).
- Opt-in per browser. Not sent while the chat is in view.
- The server posts to an address the browser gives it: accept known push
  services only and follow no redirects.
- The service worker handles push and clicks only and caches nothing, so no old
  app stays after an update.

## Syntax highlighting

Colour comments, strings, numbers and keywords in code blocks, diffs and the
Files region, in all three clients.

- **Not built because:** it needs a new dependency. *(2026-12-24.)*
- **Suggested library: Prism** (`prismjs`). `Prism.tokenize` returns the pieces
  directly, so no HTML has to be taken apart and the terminal client can use the
  same result. It has no dependencies of its own; 15 common languages are about
  18 KB gzipped.
- **The issue with Prism: upkeep.** The last stable release is 1.30.0 from March
  2025, and version 2 is still an alpha. Check its state again before starting,
  and use it from one shared module only, so it can be replaced.
- Alternatives: highlight.js is well maintained and also a single package
  (28 KB), but it returns HTML that must be converted first. Shiki is the most
  accurate, but brings 45 packages (226 KB). Lezer needs a package per language
  (168 KB for fewer languages).
- Use the language of the code fence or the file extension; do not guess.
- Colour a block when it is complete, and leave very large ones plain. A diff
  hunk that starts inside a long comment or string can get wrong colours.
- The decision log excludes highlighting in the Files region; change that entry
  when this is built.

## Open in editor (web app)

Open a file from a path, the Files region or "Review changes" in the user's
editor at the line, through a link such as `vscode://file/<path>:<line>`.

- **Not built because:** it mostly fails with a sandboxed server, which is the
  recommended setup. The editor must reach the file under the same path. In a
  container or VM it does not, or it opens another file that has the same path.
  *(User decision 2026-12-24.)*
- It works without a sandbox, or with a folder shared under the same path.
- If users ask for it, build only VS Code over SSH: it opens and saves the file
  on the server. Someone with that setup can also run the VS Code extension
  there, which opens files already.
- Saving needs nothing from the web app, because the editor has the real file.
  The Files region would need a reload, and "Review changes" would not show the
  user's edits.
- Off by default and saved per browser. Refuse `javascript:`, `data:`, `file:`
  and similar link patterns.

## Continue with another agent

"Continue with…" opens a new chat with another agent and puts the conversation,
or a chosen part of it, into the message box. *(Suggested 2026-12-25.)*

- Nothing is sent by itself; the user edits and sends the text.
- "Save as Markdown" has most of the formatting. It leaves out tool output,
  which the other agent may need; long chats need a limit or a choice.
- The text goes to another provider. Say so before it is sent.

## Review by a second agent

Send the reported changes from "Review changes" to another agent, and take its
comments back as line comments to accept or drop. *(Suggested 2026-12-25.)*

- Builds on "Continue with another agent". A first version only opens the chat
  with the changes in the message box.
- Matching free text to lines is the hard part.
- "Review changes" does not hold what commands and subagents changed (D-62).

## New chat in its own worktree

Create a git worktree and start the agent there, so that several agents work on
one repository without overwriting each other. *(Suggested 2026-12-25.)*

- Schaltpult only reads git's files today and starts no git process. That needs
  a new decision.
- To decide: where worktrees are kept, who removes them, and what happens to
  uncommitted work in them.
- Consent, permission rules and history belong to a directory, so each worktree
  begins without them.

## More directories for a chat

Let the agent work in a second folder too, such as a shared library.
*(Suggested 2026-12-25.)*

- ACP has `additionalDirectories`. The capability is read, but nothing is sent.
- The user has to approve each folder. "Always allow" rules cover the project
  only (D-76) and must not grow with it.
- The decision log excludes multi-folder projects; change that entry when this
  is built.

## Undo single changes in "Review changes"

- **Better not:** the page shows what tools reported, not what is on the disk
  (D-62). An undo could damage newer edits. *(2026-12-25.)*

## Unread mark for chats of other projects

Chats of other projects never show the unread mark `*` in the chat list, so
unseen output there goes unnoticed. *(Suggested 2026-12-27.)*

- The project feed leaves out the read state on purpose (`projectCardOf` in
  `src/agentOverview/projectFeed.ts`), so this needs a decision and a change
  to the feed.

## Server settings in the terminal client

Show and change the shared server settings (send while busy, permission
approval, inactivity warning, saved messages, unsent messages, log level) in
the terminal client too. *(Suggested 2026-12-27.)*

- Today the terminal client reads the settings from the server but offers only
  the two message-saving toggles. Send while busy is visible only as the
  composer hint while an agent works, and changing it means using the web app
  or editing `settings.json` by hand.
- Use the same keys, scope switch (global, this project) and frames as the web
  app, and the shared `src/client/settingsEdits.ts` so the two clients do not
  drift.
- A menu page, like the agent options page, fits the terminal client better
  than a new screen: one row per setting, showing the effective value and the
  layer it comes from.
- Write through the same save and remove commands with the stored revision, so
  a change from another client is reported instead of overwritten.

## One name for each command in every surface

The same command is named differently in the web app, VS Code and the
terminal client, and many names exist only as inline strings in one surface.
*(Suggested 2026-12-27.)*

- Some names come from shared copy (`SEND_LATER_COPY`, `REVIEW_COPY`,
  `cardActions`), but others are written per surface (`chatMenu.ts`,
  `chatActions.ts`, `overviewComponent.ts`) and drift: "Restart conversation…"
  vs "Restart the agent…", "Cancel turn" vs "Stop this turn", "Stop and close
  conversation" vs "Stop and close this chat…", "Your previous message" vs
  "Go to your message before", "Write in an editor tab…" vs "Write in your
  editor…".
- The ellipsis is inconsistent too: "Save as Markdown…" carries it in the
  shared copy, "Review changes" does not (the terminal menu appends `…`, the
  web app does not), and the terminal menu shows "Send later…" for the web
  app's "Send later".
- Build it as a string database rather than a names table: one host-neutral
  catalog of ids to text with named parameters, covering command names and
  view copy (the `src/presentation/*Copy.ts` modules today). Surfaces look
  strings up by id; no inline user-visible text in `chatMenu.ts`,
  `chatActions.ts` or `overviewComponent.ts`. The message catalog
  (`src/messages/catalog/`) keeps its message-center entries as it is.
- Strings take parameters instead of being concatenated, and carry no
  punctuation belonging to one surface: each surface adds the ellipsis for
  commands that open a dialog, key hints and counts. Accessible names
  (`aria-label`, `title`) use the same ids.
- Stable ids and named parameters make a later translation a locale table
  behind the catalog, without touching any surface. Avoid English word order
  in code (today `${AUTO_CONTINUE.label}…` and similar joins would have to be
  rebuilt as parameterized strings).
- Share order and availability as well: the same command in the same place in
  the web app's View menu and the terminal menu, and one `cardActions` list for
  cards. Deliberate wording (the terminal's "this chat") stays a named override
  as in `displayedChatActions`, never a copied string.
- Decide the noun for the thing itself: the web app says "conversation", the
  terminal says "chat", and some card actions say "agent" for the same live
  root.

## Links in the terminal open on a click

The terminal client captures the mouse for its own clicks, the wheel and drag
selection, so a plain click on an OSC 8 link never reaches the terminal; most
terminals want `Shift` or `Ctrl` with the click. Clicking a link therefore does
nothing, while `Shift`+click opens it. *(Suggested 2026-12-27.)*

- **Not built because:** `Shift`+click already opens links in the terminal and
  the client must keep capturing the mouse. Opening through `openUrl` would
  only work on a local desktop and must skip the sign-in links (D-79), so
  links would behave differently by link and environment. The **Mouse**
  paragraph in `docs/TUI.md` now says `Shift` or `Ctrl`+click instead.
  *(User decision 2026-12-28.)*
- `docs/TUI.md` said both that links open with a click (under **Mouse**) and,
  under **Continue in the browser**, that the captured mouse makes most
  terminals want `Shift` or `Ctrl`. The first sentence was wrong for any
  terminal that hands mouse events to the client.
- This is a wiring gap, not new hit-testing: pi-tui's `TuiAltScreen` takes an
  `openUrl` option and already finds the OSC 8 link under a primary click
  (`getOsc8LinkAtColumn`, only when the click was not a drag); without it the
  click is only a selection. `SearchingTui` in `src/tui/app.ts` does not pass
  it. Hand it `options.openBrowser` (the desktop opener from `src/tui/main.ts`,
  absent over SSH and without a display) behind the `isAllowedUrl` filter (the
  shared Markdown links also carry `mailto:` and `file:`).
- Sign-in links must not open this way: `desktopOpener` spawns the opener as
  `spawn(opener, [url])`, so the URL is in `ps` and `/proc/<pid>/cmdline`,
  readable by other local users (D-79). The "Continue in the browser" URLs
  carry the one-time token; leave those to copy (or `Shift`+click in the
  terminal), and open only ordinary answer and question links.
- Where there is no opener (SSH, no display), the click cannot open a browser
  on the user's machine: `openUrl` stays unset, a plain click remains a
  selection, and `Shift`+click still opens the link through the terminal.
- Keep mouse capture on: dragging still selects and copies text, and clicks
  elsewhere keep working.

## Collapsible sections in the left and right panes

The left and right panes of the web app and the terminal client stack several
parts, and each one is either always shown or hidden as a whole. Let each part
fold to its heading so the rest gets the room. *(Suggested 2026-12-28.)*

- Right pane: "This chat" has Context, Plan usage, Plan, Running and Queued,
  one model (`src/client/chatSidebar.ts`) drawn by `chatSidebarView.ts` in the
  web app and `sidebarView.ts` in the terminal. Make each heading a
  disclosure. While folded the heading keeps its fact (`42%`, `2 of 4`, the
  count, the queue total), and warnings stay visible: "Nearly full" on
  Context and "Needs input" on Running must not disappear with the body.
- Left pane: in the web app the rail stacks Agents/history above Running
  agents with a resizable split (`shellRegions.ts`); fold either region to its
  header, keeping the header's controls (search, new) reachable. In the
  terminal, fold the blocks of the left column the same way; `F8` still hides
  the Agents pane as a whole.
- Folding is view state only, kept per client like the other view choices
  (browser storage for the web app, `tui-view.json` for the terminal), not in
  the server or per chat. It changes nothing in the shared model, snapshots
  or search.
- Headings are real disclosure controls: a button or clickable row with
  `aria-expanded` and keyboard access (`Enter`/`Space` in the web app, a click
  or `Enter` on the heading in the terminal), never pointer-only.
- Default is expanded as today; empty sections stay omitted, as they already
  are. Folding all sections is allowed.

## Finished tasks keep the terminal's "needs you" status

After a task finishes, the terminal client can keep telling the terminal
through OSC 7501 that the program is `blocked` ("needs your answer") instead
of `done` or `idle`. *(Suggested 2026-12-28.)*

- The status is built in `src/tui/programStatus.ts`: `programStatus` returns
  `blocked` while any card has `asks` or `signIn`, ahead of `done` and `idle`.
  `statusOf` takes `asks` from `chatAsks(card)` and from children with
  `asks: true` and not `historical`.
- A finished turn, an answered request or a finished subagent must not leave
  `asks` true; until it is cleared, the `done` state from `createFinishedTurns`
  and `idle` are never reached.
- Check with a test that turns on OSC 7501 in the virtual terminal: answer a
  request, let the turn finish, and assert the written status becomes `done`
  (and `idle` after a key), not `blocked`; repeat for a subagent that waits and
  then finishes and for a card of another project.

## Forget projects that still exist

The Projects drawer offers **Forget** only for a saved project whose folder is
missing, and `POST /api/projects/forget` refuses every row whose directory is
still there as `project-in-use`. Let the user forget a saved project while its
folder exists too. *(Suggested 2026-12-28.)*

- Drop the "missing only" rule in `recentProjectsView.ts` (`record.directory
  !== "available"`) and in `projects.ts` (`forget` checks
  `canonicalDirectoryState(...) === "available"`). A live runtime, a connected
  tab or a chat that uses the project stays `409 project-in-use`: that is
  "in use", not merely present on disk.
- Forgetting always asks first in the confirmation dialog (`confirmDialog`
  with `forgetProjectCopy`), for an existing folder too. Its text must say
  that the folder and the agent's own sessions stay as they are, what else
  stays (agent definitions, settings, consents, favourites, permission
  rules), and that adding the folder again starts a fresh entry without the
  forgotten history, sessions and saved messages.
- Show the refusal where the row's other failures go ("Project in use — stop
  its work first"), and keep the Current row's Forget disabled or absent with
  that reason while it is open.
- Update `docs/WEBAPP.md` and `docs/WIRE-PROTOCOL.md` (both say missing rows
  only) and the tests that pin the rule: `serverProjectForgetHistory.test.ts`,
  `serverProjectsApi.test.ts`, `projects.spec.ts`.
