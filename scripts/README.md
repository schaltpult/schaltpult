# Scripts

Tooling for builds, packaging, the website and the opt-in verification
harnesses. Run from the repository root.

## Site assets

`node scripts/site.mjs <screenshots|videos|tutorials|all> [surface...]` builds
the needed bundles once, runs the matching Playwright generator and (for
tutorials) writes the tutorial pages. The `screenshots:*`, `videos:*`,
`tutorials:*` npm scripts are thin aliases over it. `scripts/screenshots/ensure.mjs`
invokes the dispatcher only for missing surfaces during `build:website`.
`npm run check:website` validates docs links/anchors, the VS Code reference
tables, hardcoded shot ids and generated tutorials without a browser.
`npm run website:shots` builds the site and saves visual checks to
`temp/website-shots/`.

## Packaging

- `npm run package` — build the extension and package `artifacts/schaltpult-<version>.vsix`; prints the artifact path.
- `npm run package:standalone` — build and package the server, the web app and the terminal client into `artifacts/schaltpult-standalone-<version>.tar.gz`.
- `sh scripts/install-vsix.sh [vsix]` — install into a server-side VSCodium extension host (rebuilds a checkout's default VSIX when its inputs are newer).
- `node scripts/verify-vsix.mjs readiness|final --route ROUTE` — installed-VSIX route checks.
- `node scripts/package-version.mjs` exports the shared version/artifact helpers used by packaging, `verify-vsix.mjs` and tests.

## Opt-in verification and generators

Not wired into `npm test:*`:

- `node scripts/verify-harness-cleanup.mjs` — prove the harness fixture drains a failed spec's server.
- `node scripts/verify-worker-death.mjs` — prove a killed Playwright worker orphans no server or agent.
- `node scripts/verify-vsix.mjs readiness|final --route ROUTE` — see above.
- `node scripts/acp-peer-smoke.mts --agent <path> --protocol v1|v2|auto --expect-version 1|2 [--model <model>] [--cwd <dir>] [--env KEY=VALUE]...` — peer smoke against one ACP agent.
- `node scripts/generateSessionUpdateMirror.mjs` — regenerate the frozen protocol mirrors.
- `node scripts/test-tiers.mjs report|manifest [--check] [--no-build]` — test tier manifest tooling.
- `node scripts/tsc-test.mjs` — compile `dist-test`.
- `node scripts/with-tmp.mjs <command> [args...]` — run a command with a temporary directory.
