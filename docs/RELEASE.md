# Release Guide — Schaltpult

**Node tooling vs host support:** development and packaging tooling
(`@vscode/vsce` 4.x, webpack) requires **Node ≥ 24** (recorded in `devEngines`).
The standalone server and the terminal client also run on **Bun ≥ 1.5**
through the packaged launchers; the
extension itself targets **VS Code ≥ 1.125** (`engines.vscode`). These
baselines are separate and must not be conflated.

## Freshness commands (portable, run from the checkout root)

```bash
npm ci                 # lockfile-verified toolchain
npm run typecheck
npm run build:vscode
npm run test:unit:all      # full suite, natural exit — never use mocha --exit
npm run test:soak          # soak gate (serial)
npm run package            # builds, then packages artifacts/schaltpult-<build>.vsix (version from .vsix-version)
npm run package:webapp     # builds, then packages artifacts/schaltpult-webapp-<build>.tar.gz (version from .vsix-version)
npm run package:tui        # builds, then packages artifacts/schaltpult-tui-<build>.tar.gz (version from .vsix-version)
npm run package:all        # all three artifacts (VSIX, web app and terminal client tarballs)
ACP_VERIFY_PACKAGE=1 npm run test:unit:all                  # gated: packaged bytes fresh
npm run test:unit:all -- --grep "installer"                 # installer preservation suite
bun --bun run test:unit:bun                                 # server and terminal client unit tests under Bun
npm run test:vscode        # builds the webviews, then the Playwright renderer/webview suites
```

On native Windows use the PowerShell form before the final suite:
`$env:ACP_VERIFY_PACKAGE = '1'; npm run test:unit:all`.

## Platform jobs (Linux + native Windows)

`.github/workflows/release-validation.yml` defines `release-linux`,
`release-linux-bun` and `release-windows`. It runs only on GitHub and only when
started by hand (`workflow_dispatch`); no push or release tag starts it, and
`origin` (GitLab) runs no CI:

- **Linux (ubuntu-latest):** `npm ci` → typecheck → build → full unit suite →
  soak gate → package → `ACP_VERIFY_PACKAGE` freshness gate → isolated
  installer preservation suite → Playwright Chromium webview specs
  (`npm run test:vscode`) → `build:webapp` → Playwright Chromium web app specs
  (`npm run test:webapp`).
- **Linux + Bun (ubuntu-latest):** `npm ci` with Node 24 → the server and
  terminal client unit tests under Bun 1.5 (`bun --bun run test:unit:bun`).
  Everything else, including the browser suites, runs on Node in the job above.
- **Windows (windows-latest):** `npm ci` → typecheck → build → full unit suite
  → soak gate → package → freshness gate, with `ACP_VERIFY_PACKAGE=1` set in
  PowerShell (no POSIX `VAR=1 npm`) and the **full** unit suite (no `--grep`,
  so the native `windowsProcessTree.native` process-ownership assertions
  cannot be silently skipped). The freshness gate's archive inspection uses
  the PowerShell/.NET ZIP adapter on Windows.

The command matrix is pinned by `test/releaseValidation.test.ts`; changing the
workflow requires changing the contract.

**Runner requirement (non-GitHub origin):** the origin is
`git.grocodil.de:buz/acpgui.git`, not a GitHub repository. These jobs only
execute once a runner (GitHub Actions mirror or a compatible self-hosted/act
runner) is configured against the origin by the repository owner. Until then
they are the documented release procedure, not executed CI evidence.

## Bridge and isolated install gates

- The packaged VSIX must contain the Windows process-tree bridge
  (`extension/dist/processTree/windowsBridge.ps1`); the freshness gate
  byte-compares the **host (`extension.js`), chat renderer (`webview.js`),
  overview renderer (`agentOverview.js`) and Windows bridge** against the
  fresh `dist/` build. The same gated suite also rejects an archive containing
  standalone outputs (`extension/dist/server/`, `extension/dist/webapp/`), the
  website (`extension/website/`) or server-only dependencies (`ws`,
  `bufferutil`, `utf-8-validate`), and checks the shipped manifest keeps the
  `^1.125.0` engine and no shipped agent default.
- Manual `scripts/install-vsix.sh` installation stages and validates the replacement
  (manifest identity, required bundles) **before** removing any previous
  installation; every pre-promotion failure leaves the prior install intact.
  Test this only against a disposable fake home, never a real installation
  (`test/install.test.ts` runs it isolated).

## Source and hash provenance

- Build from a clean checkout at a known revision; record the source commit
  (`git rev-parse HEAD`) alongside the artifact.
- `npm run package` takes the next per-build `<major>.<minor>.<build>` version
  from the gitignored `.vsix-version` counter, writes the counter and runs
  `vsce package <version> --no-dependencies --no-update-package-json`;
  `package.json` keeps its committed version. Record the artifact hash:
  `sha256sum artifacts/schaltpult-<version>.vsix` (Windows: `Get-FileHash`).
- Installers/VSIXes are rebuilt from `npm ci` + `npm run package` at that
  revision; there is no separate artifact store. Because `.vsix-version` is
  local and gitignored, a rebuild at the same revision carries a higher build
  number — record the artifact hash alongside the version.

## Publishing a release

Pushing an annotated `X.Y.Z` tag to the public repository starts
`.github/workflows/publish-extension.yml`. It checks that the tag equals the
`package.json` version, builds the VSIX and both tarballs with
`npm run package:release` (exactly that version, no build counter), creates the
GitHub release and publishes the VSIX to the VS Code Marketplace and Open VSX.
The first line of the tag message is the release title, the rest its notes.

No token is stored: both registries use trusted publishing (OIDC). One-time
setup, by the owner of the publisher account:

- Marketplace: <https://marketplace.visualstudio.com/manage>, publisher
  `schaltpult-dev`, **Trusted Publishing**, **Create**.
- Open VSX: <https://open-vsx.org/user-settings/trusted-publishers>, namespace
  `schaltpult-dev`, extension `schaltpult`. Needs namespace ownership.

Both take owner `schaltpult`, repository `schaltpult`, workflow
`publish-extension.yml` and no environment. If a job fails, use **Re-run failed
jobs** on the run's page: whatever is already published is skipped.

## Manifest identity (publisher/repository)

The manifest currently carries a placeholder repository URL. The current origin
(`git.grocodil.de:buz/acpgui.git`) is a repository **candidate**, but the
canonical public URL and publisher identity require explicit user confirmation
before any manifest change — this guide deliberately does not guess them.
Until confirmed, publishing with a corrected identity is a user-owned step.

## State format v2 (`configuration.json`)

Project overrides moved from `records[].recipes` to `records[].agentDefinitions`.
The same v2 records carry the optional per-project `settings` whole-value
overrides. The reader accepts a v1 `recipes` key and every write emits v2; a
record that carries both keys prefers `agentDefinitions` and drops the legacy
key on rewrite. The previous binary cannot read a v2 file, so finish the
upgrade on one version before downgrading.

## Capability cache format v2 (`schaltpult.capabilityCache` / `session-capabilities.json`)

The per-agent capability cache now also stores the negotiated ACP protocol
version per agent definition fingerprint (command, args, env keys and the
configured `protocol`). Writes emit `version: 2` with the existing `agents`
dictionary plus a `protocols` dictionary; a version 1 payload is still read,
as "no version known", and is upgraded by the next write. A malformed
`protocols` entry is dropped on its own — the capability record and the rest
of the document stay readable.

## Webapp reload after the wire vocabulary change

The webapp wire now uses `configuration/agent-definition-save`,
`configuration/agent-definition-remove`, an `agentDefinition` payload and
response field, and `configuration/missing-agent-definition`. There are no
aliases or dual-emit paths: an open tab from the previous bundle must reload
after the updated server starts, or its agent panel and launcher will fail.

## AI framework integration

Not applicable: this is an ACP client speaking the Agent Client Protocol over
stdio; no AI framework, model-provider SDK or prompt-orchestration runtime is
added or required.

## Open threats / release blockers

Unresolved **high** severity security findings block release (ASVS 5.0 scoped
L1); consult the per-phase security and threat registers — every high finding
must carry a dated verified mitigation before shipping. External acceptance
gates — native
Windows, live VS Code editor, screen reader, real Memento durability, executed
CI — remain **pending** until a named human records dated outcomes;
automation here cannot substitute.
