## General rules
* Toolcalling: AVOID piping toolcall output into tail, instead redirect output into a file using mktemp then read that so that you can access all output when eeded
* Maximise code reuse between the VS Code extension and the web app. Write domain logic (command handling, validation, state transitions, fact projection, formatting) once in a host-neutral module (`src/application/`, `src/chat/`, `src/presentation/`, shared wire contracts). Each host (`src/vscode/`, `src/server/` + `src/webapp/`) keeps only presentation, transport and platform glue. Before adding or changing behaviour in one host, check whether the other host has the same logic, and extend the shared code instead of copying it. When the hosts must behave differently, make the difference an explicit, named option, never a silently diverging copy.

## Source layout

`src/extension.ts` is the VS Code entry (webpack). Everything else is grouped by role:

- `src/vscode/` — the only code that imports `vscode` or calls `acquireVsCodeApi`: panel host (`panel.ts`), webview bootstraps (`main.ts`, `nativeEntry.ts`, `overviewEntry.ts`, `agentsEntry.ts`), content providers; `chatSurface.ts` (sidebar view / editor tab adapter) and `chatLocation.ts` (where the one chat surface lives: remembered location, tab lifecycle, `schaltpult.chatInEditor` key).
- `src/wire/` — the host<->view wire contracts, neutral to both sides: `protocol.ts` (frames), `intentValidator.ts`, `panelState.ts` (display store), `interactionPresenter.ts`. No DOM, no `vscode`, no node imports. Host code and the webview graph may both import it; the webpack WebviewBoundary gate bans host-only modules from the webview graph.
- `src/webview/` — UI that runs in any web view: `chatMount.ts` plus `authCard.ts`, `childShell.ts`, `chatShell.ts`; the host<->view contracts live in `src/wire/`.
- `src/client/` — the client core every remote client of the standalone server shares: connection and reconnect, ordered frame pipeline (`frameRouter.ts`: the stage order is behaviour), resume, receipts, revisions, read acks, navigation, and the displayed chat's facts (`chatModel.ts`: one place applies a host frame; the DOM mount and the terminal both use it). Hosts supply `ports.ts`. No DOM, Node, `vscode` or terminal imports (`test/clientBoundary.test.ts`).
- `src/tui/` — the terminal client (pi-tui, Node): `main.ts` (process), `app.ts` (screens, keys, quit), `client.ts` (the `src/client/` core with Node ports), `ownServer.ts`, `views/`. Every remote string goes through `sanitize.ts` before it is drawn. The webpack TuiBoundary gate bans `src/server/`, `src/vscode/`, `src/webview/` and `src/webapp/` from its bundle.
- `src/webapp/` — the standalone browser app: `entry.ts` boots `createApp` in `main.ts`; one `features/*Feature.ts` per surface.
- `src/messages/` — message model, catalog, host center, typed failures, dispatcher boundary and the per-domain raisers; `src/presentation/messagePlacement.ts` holds the pure placement rules; `src/vscode/nativeMessages.ts` is the only place that calls `vscode.window.show*Message`.
- `src/chat/` chat aggregate, registry, prompt delivery/queue, turn state, history store, `chatRestoration.ts` (load, resume and reconnect), `submission.ts` (a message on its way and its one settlement), `forkRewind.ts`, `promptSchedule.ts` (scheduled messages, continue after a usage limit); `src/connection/` spawn, transport, connection, lifecycle, auth; `src/discovery/` agent catalog, config, consent, listing; `src/protocol/` command table and intent surface; `src/util/` leaf helpers.
- Other directories (`application/`, `host/`, `server/`, `timeline/`, `subagents/`, `agentOverview/`, `agentsView/`, `sessionTree/`, `storage/`, `files/`, `attachments/`, `processTree/`, `presentation/`, `domain/`) are unchanged.

## References
Key ACP documentation is in`reference/acp/` — `reference/README.md` maps each file to its upstream URL.
Distilled product and architecture decisions: `docs/DECISION-LOG.md`.

## Test
Every test is P (priority: fast, deterministic, core), E (exhaustive: slow, real child/server, long timeouts, Playwright, variants), or R (remove candidate, needs human review). R is empty since its tests were archived in `removed/`; see `removed/README.md`. Current counts live in `test/test-tiers.json`; do not duplicate them here.

- `npm run test:unit:priority` — P-only mocha, parallel; run after every change.
- `npm run test:unit:exhaustive` — P+E mocha, no browser, parallel.
- `npm run test:exhaustive` — `test:unit:exhaustive` + `test:webapp`; run before commit/PR/release.
- `npm run test:unit:all` — full mocha including R (CI); `test:unit` no longer exists.
- `npm run test:unit:removable` — R-only mocha, `--reporter list`.
- `npm run test:webapp` — Playwright webapp suite (4 workers).
- `npm run test:tui` — the terminal client's tests only (`test/tui*.test.ts`; part of `test:unit:exhaustive`): a virtual terminal (`test/support/virtualTerminal.ts`) against a real isolated server, and the real process on a pseudo-terminal. `npm run build:tui` builds `dist/tui` and the server it starts.
- `npm run test:vscode` — Playwright renderer/webview suite: budget gate alone at 1 worker, then the rest at 4 workers (its pre-step runs `npm run build:vscode`, and `test:webapp`'s runs `build:webapp`; webpack's filesystem cache in `node_modules/.cache/webpack` makes an unchanged rebuild take about a second).
- `npm run test:soak` — soak suite (serial; never parallelize); `npm run test:full` — everything above.
- `npm run test:manifest:check` — fails if the manifest is stale or a test is unclassified.

ONLY invoke mocha or playwright directy when targetting subsets of the test suite if you want to run the entire suite, run using npm. Aim for 4 workers for both. Do not run test:unit:priority and test:unit:exhaustive in sequence as exhaustive covers all of priority!

Running individual test files: `config/.mocharc.json` pins `spec` to the whole `dist-test/**` tree, so `npx mocha <file>` silently runs the ENTIRE suite (including R). Compile first (`node scripts/tsc-test.mjs`), then bypass the config:
`npx mocha --no-config --timeout 10000 --require dist-test/test/support/processGuard.js dist-test/test/<name>.test.js [...]`
Put `node scripts/with-tmp.mjs` before a direct `npx mocha` or `npx playwright test`, as the npm scripts do: tests leave directories in the temporary directory, and this deletes them after the run (`/tmp` can be in memory). Add `--grep "<title>"` for one test. Never loop a bare `npx mocha <file>` for flake checks. Never `pkill -f mocha` blindly: it can kill your own shell; check `ps` and kill by PID.

Pieces: `test/test-tiers.json` (runtime file+title → bucket), `scripts/test-tiers.mjs` (manifest/install/archive), `config/.mocharc.tiers.cjs` (loads only files holding a selected key; base settings in `config/.mocharc.tiers.json`) + `scripts/mocha-test-tiers.cjs` (per-test filter). `config/.mocharc.json` remains the full run.

New tests: MUST classify in `test/test-tiers.json` (file + full title → P/E/R), then run `node scripts/test-tiers.mjs manifest`. New tests default to E (but if there is a good reason can be P) and `test:manifest:check` fails until they are classified.

R tests are review candidates: do not delete them without user approval. `node scripts/test-tiers.mjs archive --bucket R` is a dry run; `--apply` moves whole R-only files to `removed/`.

## RED evidence records

`gsd_run check tdd-red-evidence <record.json>` parses the record's `output` field as a test report. Use mocha's JUnit reporter: `--reporter xunit --reporter-option output=<file>`, then put the file's XML into `output`. Mocha's TAP reporter emits raw failure text and stack traces as non-TAP data, so every TAP record ends in `INVALID_RED (invalid_record)`. JUnit `targetTest` identities are `<classname>#<name>`.

## Test suite error mode: summary printed, process never exits

Mocha runs without `exit: true` (`config/.mocharc.json`). A clean run ends by itself. If the suite prints the summary (`N passing`) and then hangs, the Node event loop still holds an open handle. In this repo the handle is usually a leaked child process:

1. A fixture spawns a real child that does not exit on its own (e.g. `node -e "process.stdin.resume()"`).
2. A setup step after the spawn throws (e.g. a renderer regression).
3. The test never receives the fixture, so its `finally { dispose() }` does not run.
4. The child stays alive. Mocha waits for it forever.

Requirements:
- A fixture that spawns a child MUST kill that child when any later setup step throws (pattern: `startReal` in `test/stderrLifecycle.test.ts`).
- Renderer tests MUST use the shared harness `test/support/fakeDom.ts`. Do not write a private `Element` stub: private stubs drift from the real renderer surface, and the drift throws inside fixtures (the known trigger of this error mode).
- Do not add `exit: true` / `--exit` to mocha config. It hides the leak instead of fixing it.

To find the leaked handle, run the suite with a reporter that prints `process._getActiveHandles()` on `runner.on("end")`. A leak shows as `ChildProcess` entries with `killed=false`, plus their stdio pipes. A test that fails with `TypeError: <element>.<method> is not a function` inside `evalmachine` means the fake DOM lacks a method the compiled webview bundle calls — extend `test/support/fakeDom.ts`, never a local stub.
