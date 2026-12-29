## General rules
* Toolcalling: AVOID piping toolcall output into tail, instead redirect output into a file using mktemp then read that so that you can access all output when needed
* Maximise code reuse between the VS Code extension and the web app. Write domain logic (command handling, validation, state transitions, fact projection, formatting) once in a host-neutral module (`src/application/`, `src/chat/`, `src/presentation/`, shared wire contracts). Each host (`src/vscode/`, `src/server/` + `src/webapp/`) keeps only presentation, transport and platform glue. Before adding or changing behaviour in one host, check whether the other host has the same logic, and extend the shared code instead of copying it. When the hosts must behave differently, make the difference an explicit, named option, never a silently diverging copy.

## Source layout

`src/extension.ts` is the VS Code entry. Everything else is grouped by role; webpack boundary gates and `test/clientBoundary.test.ts` enforce the import rules.

- `src/vscode/` — VS Code host. The only code that imports `vscode` or calls `acquireVsCodeApi`. `nativeMessages.ts` is the only place that calls `vscode.window.show*Message`.
- `src/wire/` — host<->view wire contracts, imported by both sides. No DOM, `vscode` or node imports.
- `src/webview/` — UI that runs in any web view. Must not import host-only modules. Styles are `.css` files imported as text; the `*Styles.ts` and `standalone/*.ts` modules beside them only compose the sheets (the order is behaviour) and generate tokens and button selectors.
- `src/client/` — client core shared by every remote client of the standalone server; hosts supply `ports.ts`. No DOM, Node, `vscode` or terminal imports. In `frameRouter.ts` the stage order is behaviour. `chatModel.ts` is the one place that applies a host frame to the displayed chat.
- `src/tui/` — terminal client (pi-tui, Node). Every remote string goes through `sanitize.ts` before it is drawn. Must not import `src/server/`, `src/vscode/`, `src/webview/` or `src/webapp/`.
- `src/server/` — standalone server; `src/webapp/` — its browser app, one `features/*Feature.ts` per surface.
- `src/messages/` — message model, catalog, typed failures and raisers; the pure placement rules are in `src/presentation/messagePlacement.ts`.
- `src/chat/` — chat aggregate, prompt queue, turn state, history, restoration.
- `src/connection/` — agent spawn, transport, lifecycle, auth; `src/discovery/` — agent catalog, config, consent; `src/protocol/` — command table and intent surface; `src/util/` — leaf helpers.

## References

- `reference/acp/` — key ACP documentation; `reference/README.md` maps each file to its upstream URL.
- `docs/DECISION-LOG.md` — distilled product and architecture decisions.

## Test

Every test is P (priority: fast, deterministic, core), E (exhaustive: slow, real child/server, long timeouts, Playwright, variants), or R (remove candidate: never delete without user approval). `test/test-tiers.json` holds the classification and counts.

| Command | Covers | When |
| --- | --- | --- |
| `npm run test:unit:priority` | P mocha | while iterating, after each change |
| `npm run test:unit:exhaustive` | P+E mocha including all TUI tests, no browser | final check; includes priority, so do not run both in sequence |
| `npm run test:exhaustive` | `test:unit:exhaustive` (so also the TUI tests) + `test:webapp` | before commit/PR/release |
| `npm run test:webapp` | Playwright web app suite | web app changes |
| `npm run test:vscode` | Playwright renderer/webview suite | webview changes |
| `npm run test:tui` | terminal client only (`test/tui*.test.ts`), a subset of `test:unit:exhaustive`; `npm run build:tui` builds `dist/tui` and its server | TUI changes |
| `npm run test:unit:all` | all mocha including R | CI |
| `npm run test:unit:removable` | R mocha | reviewing R tests |
| `npm run test:soak` | soak suite; serial, never parallelize | long-running behaviour |
| `npm run test:full` | `test:unit:all`, `test:vscode`, `test:webapp`, `test:soak` | everything |
| `npm run test:manifest:check` | fails on a stale manifest or unclassified test | after adding or renaming tests |

Run whole suites through npm. Invoke mocha or playwright directly ONLY for subsets, with 4 workers where parallel.

Running individual test files: `config/.mocharc.cjs` pins `spec` to the whole `dist-test/**` tree, so `npx mocha <file>` silently runs the ENTIRE suite. Compile first (`node scripts/tsc-test.mjs`), then bypass the config:
`node scripts/with-tmp.mjs npx mocha --no-config --timeout 10000 --require dist-test/test/support/processGuard.js dist-test/test/<name>.test.js [...]`
Add `--grep "<title>"` for one test. Also put `node scripts/with-tmp.mjs` before a direct `npx playwright test`: it deletes the temporary directories that tests leave behind (`/tmp` can be in memory). Never loop a bare `npx mocha <file>` for flake checks. Never `pkill -f mocha` blindly: it can kill your own shell; check `ps` and kill by PID.

New tests: MUST classify in `test/test-tiers.json` (file + full title → P/E/R; default E, P only with a good reason), then run `node scripts/test-tiers.mjs manifest`.

## Test suite hangs after the summary

If mocha prints `N passing` and never exits, an open handle remains. Usually a fixture spawned a real child, a later setup step threw, and the test's `finally { dispose() }` never ran.

- A fixture that spawns a child MUST kill that child when any later setup step throws (pattern: `startReal` in `test/stderrLifecycle.test.ts`).
- Renderer tests MUST use the shared harness `test/support/fakeDom.ts`, never a private `Element` stub: stubs drift from the real renderer surface and throw inside fixtures. `TypeError: <element>.<method> is not a function` inside `evalmachine` means the fake DOM lacks a method: extend `fakeDom.ts`.
- Do not add `exit: true` / `--exit` to mocha config. It hides the leak instead of fixing it.
- To find the leak, run with a reporter that prints `process._getActiveHandles()` on `runner.on("end")`. It shows as `ChildProcess` entries with `killed=false`, plus their stdio pipes.
