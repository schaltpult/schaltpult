# Runtimes: Node and Bun

**Node 24 or newer is the main runtime.** Bun 1.5 or newer is supported for
running the standalone server and the terminal client, through the packaged
launchers. Everything else uses Node. The decision is D-97 in
[DECISION-LOG.md](DECISION-LOG.md).

## Who runs on what

| Part | Node | Bun |
|---|---|---|
| Standalone server (web app) | yes, recommended | yes, through a launcher |
| Terminal client | yes, recommended | yes, through a launcher |
| VS Code extension | runs in the extension host of VS Code | no |
| Web app and web views | run in the browser or in VS Code, on neither | |
| Builds (webpack), packaging, typecheck, website | yes | no |

Both runtimes run the same JavaScript bundles; there is no separate Bun build.
Agents are programs of their own: the runtime of Schaltpult does not decide what
an agent runs on.

## Launchers in the standalone package

`bin/schaltpult-web` starts the server, `bin/schaltpult-tui` the terminal client.

| Option | Runtime |
|---|---|
| none | Node, or Bun when Node is not installed |
| `--node` | Node only |
| `--bun` | Bun only |

- The option can stand at any place. The launcher takes it out and passes all
  other arguments on unchanged, for example
  `bin/schaltpult-web --bun --host 127.0.0.1 --port 8080`. `main.js` itself does
  not know it: there the runtime is already chosen.
- Both options together are an error (exit 2).
- A launcher looks for `node` and `bun` on `PATH`. It does not check their
  version. Without the chosen runtime, or without any, it says what it needs and
  exits with 127; it never takes the other one instead.
- They are POSIX `sh` scripts and can be linked into a directory on `PATH`. On
  Windows use WSL2.
- `scripts/lib/launcher.mjs` generates both.

From a checkout, `npm run start:web` and `npm run start:tui` use Node.

## Processes that Schaltpult starts itself

- The terminal client starts its own server with the runtime it runs on. When it
  joins a server that already runs, the two may use different runtimes.
- After **reset**, the server starts itself again with the same runtime and the
  same runtime flags.

The startup log line of the server names the runtime, for example
`runtime=node v24.1.0` or `runtime=bun 1.5.0`.

## Why Bun needs flags

Bun reads `bunfig.toml` and `.env` from the current directory before it runs our
code. `preload` in `bunfig.toml` runs any script, and `.env` can set variables
such as `SCHALTPULT_CONFIG`. The current directory is often the user's project,
which may be untrusted. Node reads neither file by itself.

The launchers therefore start Bun with `--no-env-file --config=/dev/null`, and
the terminal client passes the same flags to its server
(`isolatedRuntimeArgs` in `src/util/runtime.ts`). Do not start `main.js` with a
plain `bun`: our code cannot undo what Bun loaded before it.

New code that starts one of our own scripts with `process.execPath` must add
`isolatedRuntimeArgs()`, or keep `process.execArgv` as the restart does.

## Tests

| Tests | Node | Bun |
|---|---|---|
| All unit tests, soak | yes | no |
| Server, terminal client and process unit tests | yes, as part of all unit tests | yes, `test:unit:bun` |
| Browser suites (`test:webapp`, `test:vscode`) | yes | no |

- `npm run …` uses Node. `bun --bun run test:unit:bun` uses Bun; without `--bun`
  the script would run on Node.
- `config/.mocharc.bun.cjs` lists the unit tests for Bun by file name. New files
  named `server*`, `tui*`, `client*`, `ws*`, `process*` or `spawn*` are included;
  add others there when they cover code that runs on Bun.
- `scripts/mocha-runtime-gate.cjs` skips files under Bun that parse TypeScript
  sources, because that parser needs Node internals. Keep such checks in a file
  of their own, so that they do not take other tests with them.
- `config/bunMochaPreload.cjs` lets parallel mocha workers start under Bun.
- No push runs these tests. The GitHub workflow **Release Validation** has jobs
  for Node (`release-linux`, `release-windows`) and for Bun (`release-linux-bun`,
  which runs `test:unit:bun`), and it is started by hand. GitLab (`origin`) runs
  no CI. Before a commit or release, run `npm run test:exhaustive` and
  `bun --bun run test:unit:bun` locally. See [RELEASE.md](RELEASE.md).
