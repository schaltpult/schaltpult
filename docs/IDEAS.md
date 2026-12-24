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
