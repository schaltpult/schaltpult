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

## Review by a second agent

Send the reported changes from "Review changes" to another agent, and take its
comments back as line comments to accept or drop. *(Suggested 2026-12-25.)*

- Builds on **Continue with…**. A first version only opens the chat with the
  changes in the message box.
- Matching free text to lines is the hard part.
- "Review changes" does not hold what commands and subagents changed (D-62).

## New chat in its own worktree

Create a git worktree and start the agent there, so that several agents work on
one repository without overwriting each other. *(Suggested 2026-12-25.)*

- Schaltpult runs git only to read (D-103). Creating a worktree needs a new
  decision.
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

## Blanks in saved prompts

A saved prompt may contain named blanks, such as
`Review {{file}} for {{concern}}`. Choosing it asks for the values and puts the
finished text into the message box. *(Suggested 2026-12-30.)*

- Saved prompts are plain text today (`src/chat/savedPrompts.ts`). Finding and
  filling the blanks belongs in one shared module for all three clients.
- Nothing is sent by itself; the user edits and sends the text.
- To decide: how a prompt keeps a literal `{{...}}`, which template languages
  use too, and whether prompts saved before this keep theirs unchanged.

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

## Rewind removes child sessions announced after the cursor

ACP v2 says `session_rewound` also removes each child session whose first
`subagent_update` arrived after the cursor, with its descendants; a child
announced before the cursor stays. Schaltpult removes only root timeline rows
today, so subagents started by the removed history stay in the subagent tree.
*(Noted 2026-12-30.)*

- `applyRewound` in `src/chat/forkRewind.ts` cuts the timeline and invalidates
  cursors; `historyCut` re-anchors interactions and clears record messages.
  Nothing touches the `subagents` tree.
- Needs each child's first-announcement position relative to the timeline so
  only children announced after the cursor are pruned, and re-announcing a
  removed child must work.
- Also: when a `session_rewound` cursor cannot be placed, the RFD says the
  Client SHOULD request a full replay; today it only warns
  (`session.rewound-unplaced`).

## The reading position is sometimes lost after a refresh

`test/browser/webapp/reconnectRestore.spec.ts:28` ("a refresh restores the
server-held draft, partial form and viewport from the stored token") fails now
and then, also when it runs alone. The draft and the form come back, but the row
that was on top of the view before the refresh is not in view 5 s later.
*(Noted 2026-12-30.)*

- Seen once in the full web app suite and in 1 of 3 runs alone; then in 1 of 12
  runs on `d7d9df00` and in 0 of 12 with the pane
  filter (`ae171f7b`). The cause is not known.
- Find out first whether the test or the app is wrong. The transcript has 500
  images, so rows can still change height after the position is restored. The
  test also waits for any new `chat/anchor` frame, not for one that names the
  row it reads afterwards.
- If the app is wrong, a user loses their place in a long chat after a refresh.

## The web app opened from the terminal is sometimes old or broken

Opening the browser link from the terminal client sometimes shows an old or a
broken web app. *(User report 2026-12-30: the client was started after the build,
then "Continue in the browser". Not reproduced yet.)*

- Probably not the browser's cache: the page and `main.js` are sent with
  `no-store`.
- Possible cause, but not when the client started its own server after the build:
  the server reads `dist/webapp/main.js` from disk for every
  request (`src/server/staticRoutes.ts`), but its own code is the one it was
  started with. After a build, a server that still runs, also one kept running
  after quitting or joined by the client, sends a new web app that does not match
  it. While a build writes the file, it can be missing or incomplete.
- Another cause until 2026-12-30: `build:tui` left an old web app beside a new
  server. `build:standalone` builds both.
- Every start takes another port, and to the browser that is another site: theme,
  density, folds and the open right column are kept per address, so the web app
  comes up with its defaults and can look like an older one. A fixed port
  (`--port`) avoids that.
- The session cookie has one name for all ports of a host. Signing in to a new
  server replaces the cookie of an older one, whose open tabs then stop working.
- Nothing compares the builds today. Give the server and the web app one build
  id, and say so on the page and in the terminal client when they differ: restart
  the server, or reload the page. The same check helps a tab that stays open
  across a restart, and a client that joins an older server.
- Or read `main.js` once at the start, so that a running server always sends the
  web app it was started with.
- To find out first: does it also happen with the package, where no build changes
  the files, and what does "broken" look like (blank page, missing buttons, an
  error)?
