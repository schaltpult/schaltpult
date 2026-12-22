import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "mocha";
import {
  archiveEntry,
  archiveListing,
  assertFreshEntry,
  assertVsixExists,
  vsixPath,
  vsixVersion,
} from "./support/vsixArchive.js";

/**
 * Archive freshness gate (plan 01-21 D-15 / T-1-36; widened 06.2-29 T03/T04).
 *
 * Archive identity is manifest-derived; inspection is portable (unzip on
 * POSIX, PowerShell/.NET ZIP on Windows) so the same gate runs in the native
 * Windows release job. Compares packaged host renderer AND Windows bridge
 * bytes against fresh dist/ artifacts.
 *
 * Archive assertions run ONLY when ACP_VERIFY_PACKAGE=1: ordinary unit runs
 * face a deliberately stale pre-package archive, so the comparison is
 * explicitly skipped (reported pending by mocha) — never reported as a pass.
 */

const ROOT = join(__dirname, "..", "..");
const gated = process.env.ACP_VERIFY_PACKAGE === "1" ? it : it.skip;

const RUNTIME_ASSETS = [
  { entry: "extension/dist/extension.js", fresh: "dist/extension.js", label: "host bundle" },
  { entry: "extension/dist/webview.js", fresh: "dist/webview.js", label: "renderer bundle" },
  {
    entry: "extension/dist/src/webview/agentOverview.js",
    fresh: "dist/src/webview/agentOverview.js",
    label: "overview renderer",
  },
  {
    entry: "extension/dist/processTree/windowsBridge.ps1",
    fresh: "dist/processTree/windowsBridge.ps1",
    label: "Windows process-tree bridge",
  },
];

describe("package freshness", () => {
  it("derives the archive identity from the current build counter", () => {
    const manifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
    assert.equal(vsixPath(), join(ROOT, "artifacts", `${manifest.name}-${vsixVersion()}.vsix`));
  });

  it("has freshly built dist bundles to compare against", () => {
    for (const bundle of RUNTIME_ASSETS.map(({ fresh }) => fresh)) {
      assert.ok(existsSync(join(ROOT, bundle)), `missing build output: ${bundle}`);
    }
  });

  // T-06.2-47: each shipped asset must be stale-detectable.
  for (const { label } of RUNTIME_ASSETS) {
    it(`detects a stale packaged ${label} by byte comparison`, () => {
      const fresh = Buffer.from("fresh-bytes-0629");
      assert.throws(
        () => assertFreshEntry(Buffer.from("stale-bytes"), fresh, label),
        /differs from fresh build/,
      );
      assertFreshEntry(fresh, fresh, label);
    });
  }

  gated("archive exists and contains all four runtime assets", () => {
    const vsix = vsixPath();
    assertVsixExists(vsix);
    const entries = archiveListing(vsix);
    for (const { entry } of RUNTIME_ASSETS) {
      assert.ok(entries.includes(entry), `archive missing entry: ${entry}`);
    }
  });

  for (const asset of RUNTIME_ASSETS) {
    gated(`packaged ${asset.label} bytes equal the fresh build`, () => {
      const vsix = vsixPath();
      assertVsixExists(vsix);
      assertFreshEntry(
        archiveEntry(vsix, asset.entry),
        readFileSync(join(ROOT, asset.fresh)),
        asset.label,
      );
    });
  }

  gated("manifest ships no default agent and ^1.125 engine", () => {
    const manifest = JSON.parse(archiveEntry(vsixPath(), "extension/package.json").toString("utf8"));
    assert.equal(manifest.engines.vscode, "^1.125.0");
    const prop = manifest.contributes.configuration.properties["schaltpult.agents"];
    assert.equal("default" in prop, false, "schaltpult.agents must not ship a default catalog");
    assert.equal(prop.default, undefined);
  });

  // 40-16-01 (T-40-SC): the standalone build targets and their server-only
  // dependencies must never ride the native archive. The assertion runs only
  // against the freshly packaged artifact (ACP_VERIFY_PACKAGE=1), never a
  // commented string or an environment claim.
  gated("archive excludes standalone outputs and server-only dependencies", () => {
    const entries = archiveListing(vsixPath());
    for (const entry of entries) {
      assert.ok(!entry.startsWith("extension/dist/server/"), `standalone server output packaged: ${entry}`);
      assert.ok(!entry.startsWith("extension/dist/webapp/"), `standalone webapp output packaged: ${entry}`);
      assert.ok(!entry.startsWith("extension/website/"), `website packaged: ${entry}`);
      assert.ok(!/(^|\/)node_modules\/(ws|bufferutil|utf-8-validate)\//.test(entry), `server-only dependency packaged: ${entry}`);
    }
  });

  gated("archive ships the native Windows process-tree bridge alongside the four runtime assets", () => {
    const entries = archiveListing(vsixPath());
    assert.ok(entries.includes("extension/dist/processTree/windowsBridge.ps1"), "native bridge missing from archive");
    assert.ok(entries.includes("extension/dist/extension.js"), "native host bundle missing from archive");
    assert.ok(entries.includes("extension/dist/webview.js"), "native renderer missing from archive");
  });
});
