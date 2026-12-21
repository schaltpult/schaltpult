// B07 regression: the manual (no-CLI) install fallback must never delete a
// working installation before the replacement archive is fully validated.
// Everything runs against a disposable fake HOME via installFixture.
import { strict as assert } from "assert";
import {
  createInstallFixture,
  InstallFixture,
  VsixEntry,
} from "./support/installFixture";
import { copyFileSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import * as path from "path";

describe("installer B07 manual fallback", function () {
  let fx: InstallFixture;
  beforeEach(() => {
    fx = createInstallFixture();
  });
  afterEach(() => {
    fx.dispose();
  });

  function seedOld(): void {
    fx.seedInstall("0.1.0", {
      "package.json": '{"version":"0.1.0"}',
      "dist/extension.js": "// old bundle\n",
    });
  }

  it("corrupt VSIX fails and leaves the previous install byte-identical", () => {
    seedOld();
    const before = fx.snapshot();
    fx.makeCorruptVsix();
    const r = fx.run();
    assert.notStrictEqual(r.status, 0, `expected failure, got exit ${r.status}`);
    assert.deepStrictEqual(fx.snapshot(), before);
  });

  it("missing manifest in archive fails and preserves the previous install", () => {
    seedOld();
    const before = fx.snapshot();
    const entries: VsixEntry[] = [
      { name: "extension/dist/extension.js", content: "// bundle\n" },
    ];
    fx.makeVsix(entries);
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before);
  });

  it("missing dist bundle fails and preserves the previous install", () => {
    seedOld();
    const before = fx.snapshot();
    fx.makeVsix([
      {
        name: "extension/package.json",
        content: JSON.stringify({ name: "schaltpult", publisher: "schaltpult-dev", version: "0.2.0" }),
      },
    ]);
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before);
  });

  it("publisher identity mismatch fails and preserves the previous install", () => {
    seedOld();
    const before = fx.snapshot();
    fx.makeVsix(fx.defaultEntries("0.2.0", "evil-publisher"));
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before);
  });

  it("valid VSIX installs with manifest-derived version and removes obsolete versions", () => {
    seedOld();
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    const r = fx.run();
    assert.strictEqual(r.status, 0, r.stderr);
    const snap = fx.snapshot();
    assert.ok(
      Object.keys(snap).some((k) => k.startsWith("schaltpult-dev.schaltpult-0.2.0/")),
      "new version directory present",
    );
    assert.ok(
      !Object.keys(snap).some((k) => k.startsWith("schaltpult-dev.schaltpult-0.1.0")),
      "obsolete 0.1.0 removed after success",
    );
  });

  it("extraction failure (injected) preserves the previous install", () => {
    seedOld();
    const before = fx.snapshot();
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.failUnzip();
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before);
  });

  it("same-version reinstall replaces content completely", () => {
    fx.seedInstall("0.2.0", {
      "package.json": '{"version":"0.2.0","stale":true}',
      "dist/extension.js": "// old same-version bundle\n",
      "stale-asset.txt": "stale\n",
    });
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    const r = fx.run();
    assert.strictEqual(r.status, 0, r.stderr);
    const snap = fx.snapshot();
    assert.ok(!("schaltpult-dev.schaltpult-0.2.0/stale-asset.txt" in snap), "stale file removed");
    assert.ok(
      "schaltpult-dev.schaltpult-0.2.0/README.md" in snap,
      "new content installed",
    );
  });

  it("failed promotion restores the same-version backup byte-identical", () => {
    const dest = fx.seedInstall("0.2.0", {
      "package.json": '{"version":"0.2.0"}',
      "dist/extension.js": "// working bundle\n",
    });
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.failMvTo(path.join(fx.extDir, "schaltpult-dev.schaltpult-0.2.0"));
    const before = fx.snapshot();
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before, "old install restored byte-identical");
    const names = Object.keys(fx.snapshot());
    assert.ok(
      !names.some((n) => n.includes(".schaltpult-stage") || n.includes(".schaltpult-backup")),
      `owned staging/backup cleaned up: ${names.join(",")}`,
    );
    assert.ok(dest.length > 0);
  });

  it("failed backup move preserves the previous install", () => {
    const dest = fx.seedInstall("0.2.0", {
      "package.json": '{"version":"0.2.0"}',
    });
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.failMvFrom(dest);
    const before = fx.snapshot();
    const r = fx.run();
    assert.notStrictEqual(r.status, 0);
    assert.deepStrictEqual(fx.snapshot(), before);
  });
});

describe("installer explicit VSIX path", function () {
  let fx: InstallFixture;
  beforeEach(() => {
    fx = createInstallFixture();
  });
  afterEach(() => {
    fx.dispose();
  });

  it("installs the named VSIX as-is even when its inputs are newer", () => {
    fx.seedInstall("0.1.0", {
      "package.json": '{"version":"0.1.0"}',
      "dist/extension.js": "// old bundle\n",
    });
    const vsix = fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.seedSourceCheckout();

    const r = fx.run(vsix);

    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(fx.npmInvocations(), [], "npm must not run");
    assert.match(r.stdout, /installing as-is \(rebuild skipped\)/);
    const snap = fx.snapshot();
    assert.ok(
      Object.keys(snap).some((k) => k.startsWith("schaltpult-dev.schaltpult-0.2.0/")),
      "the named VSIX's version is installed",
    );
    assert.ok(
      !Object.keys(snap).some((k) => k.startsWith("schaltpult-dev.schaltpult-0.1.0")),
      "obsolete version removed after success",
    );
  });

  it("still rebuilds the version-derived default VSIX when inputs are newer", () => {
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.seedSourceCheckout();

    const r = fx.runDefault();

    assert.notStrictEqual(
      r.status,
      0,
      `failing npm shim must abort the rebuild; stdout=${r.stdout} stderr=${r.stderr}`,
    );
    assert.strictEqual(fx.npmInvocations().length, 1, "npm must be invoked once");
    assert.deepStrictEqual(
      Object.keys(fx.snapshot()),
      [],
      "nothing is installed when the rebuild fails",
    );
  });
});

describe("installer rebuild inputs", function () {
  let fx: InstallFixture;
  beforeEach(() => {
    fx = createInstallFixture();
  });
  afterEach(() => {
    fx.dispose();
  });

  /** A source checkout whose default VSIX sits two hours behind `files` and
   * an hour ahead of package.json, with a failing npm shim to observe rebuilds. */
  function seedStaleCheckout(files: Record<string, Date>): string {
    const now = Date.now();
    const old = new Date(now - 3 * 3600_000);
    const vsixTime = new Date(now - 2 * 3600_000);
    fx.makeVsix(fx.defaultEntries("9.9.9"));
    const vsix = path.join(fx.sandbox, "schaltpult-9.9.9.vsix");
    copyFileSync(fx.vsixFile, vsix);
    utimesSync(vsix, vsixTime, vsixTime);
    writeFileSync(path.join(fx.sandbox, "package.json"), '{"name":"schaltpult","publisher":"schaltpult-dev","version":"9.9.9"}\n');
    utimesSync(path.join(fx.sandbox, "package.json"), old, old);
    for (const dir of ["src", "media"]) {
      mkdirSync(path.join(fx.sandbox, dir), { recursive: true });
      utimesSync(path.join(fx.sandbox, dir), old, old);
    }
    for (const [name, time] of Object.entries(files)) {
      writeFileSync(path.join(fx.sandbox, name), name.endsWith(".md") ? "# inputs\n" : "{}\n");
      utimesSync(path.join(fx.sandbox, name), time, time);
    }
    writeFileSync(
      path.join(fx.bin, "npm"),
      `#!/bin/sh\necho "$@" >> "${path.join(path.dirname(fx.bin), "npm-invocations")}"\nexit 1\n`,
      { mode: 0o755 },
    );
    return vsix;
  }

  it("rebuilds when MARKETPLACE.md is newer than the VSIX", () => {
    seedStaleCheckout({ "MARKETPLACE.md": new Date(Date.now() - 3600_000) });

    const r = fx.runDefault();

    assert.notStrictEqual(r.status, 0, "the failing npm shim aborts the rebuild");
    assert.match(r.stdout, /MARKETPLACE\.md/);
    assert.strictEqual(fx.npmInvocations().length, 1, "npm run package was invoked");
  });

  it("ignores README.md, which is not packaged", () => {
    seedStaleCheckout({ "README.md": new Date(Date.now() - 3600_000) });

    const r = fx.runDefault();

    assert.strictEqual(r.status, 0, r.stderr);
    assert.match(r.stdout, /Rebuild not needed/);
    assert.deepStrictEqual(fx.npmInvocations(), []);
  });
});

// The server's extension host resolves extensions.json at startup and deletes
// folders listed in .obsolete on its next cleanup; the fallback copies folders
// behind that bookkeeping, so it must keep both files consistent with what it
// promotes. A stale entry for a deleted folder keeps the whole host from
// starting (fs.access ENOENT in _createExtensionPathIndex).
describe("installer extension registry", function () {
  let fx: InstallFixture;
  beforeEach(() => {
    fx = createInstallFixture();
  });
  afterEach(() => {
    fx.dispose();
  });

  type RegistryEntry = { identifier: { id: string }; version: string; relativeLocation: string; location: { path: string } };
  const registryPath = () => path.join(fx.extDir, "extensions.json");
  const obsoletePath = () => path.join(fx.extDir, ".obsolete");
  function readRegistry(): RegistryEntry[] {
    return JSON.parse(readFileSync(registryPath(), "utf8"));
  }
  function acpEntries(entries: RegistryEntry[]): RegistryEntry[] {
    return entries.filter((e) => e.identifier.id === "schaltpult-dev.schaltpult");
  }
  function seedStaleRegistry(oldVersion: string): void {
    fx.seedInstall(oldVersion, { "package.json": '{"version":"' + oldVersion + '"}', "dist/extension.js": "// old bundle\n" });
    writeFileSync(
      registryPath(),
      JSON.stringify([
        { identifier: { id: "other.ext", uuid: "keep-me" }, version: "1.0.0", relativeLocation: "other.ext-1.0.0", metadata: { installedTimestamp: 1 } },
        { identifier: { id: "schaltpult-dev.schaltpult" }, version: oldVersion, relativeLocation: `schaltpult-dev.schaltpult-${oldVersion}`,
          location: { $mid: 1, path: path.join(fx.extDir, `schaltpult-dev.schaltpult-${oldVersion}`), scheme: "file" } },
      ]),
    );
  }

  it("a stale registry entry for the removed version is replaced by the installed folder", () => {
    seedStaleRegistry("0.1.0");
    fx.makeVsix(fx.defaultEntries("0.2.0"));

    const r = fx.run();

    assert.strictEqual(r.status, 0, r.stderr);
    const all = readRegistry();
    const acp = acpEntries(all);
    assert.strictEqual(acp.length, 1, "exactly one entry for the extension");
    assert.deepStrictEqual(
      { version: acp[0]!.version, relativeLocation: acp[0]!.relativeLocation, path: acp[0]!.location.path },
      { version: "0.2.0", relativeLocation: "schaltpult-dev.schaltpult-0.2.0", path: path.join(fx.extDir, "schaltpult-dev.schaltpult-0.2.0") },
      "the entry names the folder that now exists, not the deleted previous version",
    );
    assert.strictEqual(all[0]!.identifier.id, "other.ext", "unrelated entries are left alone");
    assert.ok(!existsSync(path.join(fx.extDir, "schaltpult-dev.schaltpult-0.1.0")), "the previous version folder is removed as before");
  });

  it("a fresh server without a registry gets one entry for the installed folder", () => {
    fx.makeVsix(fx.defaultEntries("0.2.0"));

    const r = fx.run();

    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(acpEntries(readRegistry()).length, 1);
  });

  it("a pending-deletion mark on the installed version is cleared; other marks survive", () => {
    writeFileSync(obsoletePath(), JSON.stringify({ "schaltpult-dev.schaltpult-0.2.0": true, "schaltpult-dev.schaltpult-0.1.0": true, "other.ext-1.0.0": true }));
    fx.makeVsix(fx.defaultEntries("0.2.0"));

    const r = fx.run();

    assert.strictEqual(r.status, 0, r.stderr);
    assert.deepStrictEqual(JSON.parse(readFileSync(obsoletePath(), "utf8")), { "other.ext-1.0.0": true });
  });

  it("the pending-deletion file is removed once nothing of ours is left in it", () => {
    writeFileSync(obsoletePath(), JSON.stringify({ "schaltpult-dev.schaltpult-0.2.0": true }));
    fx.makeVsix(fx.defaultEntries("0.2.0"));

    const r = fx.run();

    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(!existsSync(obsoletePath()), ".obsolete is deleted when it becomes empty, as the server does");
  });

  it("no JS runtime: refuses before touching the previous install", () => {
    seedStaleRegistry("0.1.0");
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    const before = fx.snapshot();
    fx.hideNode();

    const r = fx.run();

    assert.notStrictEqual(r.status, 0);
    assert.match(r.stderr, /needs node/);
    assert.deepStrictEqual(fx.snapshot(), before, "nothing on disk changed");
  });

  it("a registry write failure is reported, not swallowed", () => {
    seedStaleRegistry("0.1.0");
    fx.makeVsix(fx.defaultEntries("0.2.0"));
    fx.failNode();

    const r = fx.run();

    assert.strictEqual(r.status, 1);
    assert.match(r.stderr, /extension registry was not updated/);
    assert.ok(existsSync(path.join(fx.extDir, "schaltpult-dev.schaltpult-0.2.0")), "the folder was promoted before the registry step");
  });
});
