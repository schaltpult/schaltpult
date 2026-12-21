import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "mocha";

/**
 * Contract test for the T05 current onboarding and acceptance docs.
 */

const CURRENT = readFileSync(join(__dirname, "..", "..", "docs", "ACCEPTANCE-CURRENT.md"), "utf8");
const README_DOC = readFileSync(join(__dirname, "..", "..", "README.md"), "utf8");
const TROUBLESHOOT = readFileSync(join(__dirname, "..", "..", "docs", "TROUBLESHOOTING.md"), "utf8");

describe("T05 current onboarding and acceptance docs", () => {
  it("README documents execution location, literal argv, consent and privacy", () => {
    for (const token of [
      "Local execution by default",
      "shell: false",
      "schaltpult.agents",
      "schaltpult.logTraffic",
      "Schaltpult Traffic",
      "consent",
      "session/resume",
      "session/load",
      "metadata only",
      "no restart transcript store",
      "Schaltpult: Choose History Folder",
    ]) {
      assert.ok(README_DOC.includes(token), `README missing token: ${token}`);
    }
  });

  it("README carries the shipped nobs agent definition and history/recovery semantics", () => {
    assert.ok(README_DOC.includes("nobs --acp"), "shipped nobs agent definition missing");
    assert.ok(
      README_DOC.includes("defaultWorkingDirectory"),
      "history folder re-scope behavior missing",
    );
    assert.ok(
      README_DOC.includes("retry") && README_DOC.includes("new session"),
      "recovery choices missing",
    );
    assert.ok(
      README_DOC.includes("Node ≥ 24") && README_DOC.includes("^1.125"),
      "development vs runtime baseline separation missing",
    );
  });

  it("README keeps contributor harness and child-cleanup rules without guessing identity", () => {
    assert.ok(
      README_DOC.includes("test/support/fakeDom.ts"),
      "shared-DOM contributor rule missing",
    );
    assert.ok(
      README_DOC.includes("exit: true") && README_DOC.includes("leaked handle"),
      "setup-failure child cleanup / no forced exit rule missing",
    );
    assert.ok(
      !README_DOC.includes("example.invalid"),
      "README must not promote the placeholder repository URL as canonical",
    );
  });

  it("TROUBLESHOOTING covers the ten named failure classes", () => {
    for (const heading of [
      "## Agent fails to spawn",
      "## Protocol handshake failures",
      "## Authentication",
      "## Restore/recovery states",
      "## History folder problems",
      "## Agent options / mode / model",
      "## Webview/browser problems",
      "## Install/packaging problems",
    ]) {
      assert.ok(TROUBLESHOOT.includes(heading), `troubleshooting missing: ${heading}`);
    }
    for (const token of [
      "ENOENT", // spawn/PATH
      "schaltpult.logTraffic", // traffic debugging
      "Escape", // auth method pick cancel
      "Session gone", // unsupported/gone restore
      "defaultWorkingDirectory", // stale folder
      "Developer: Reload Webviews", // browser/view failure
      "install-vsix.sh", // installer failure
      "Schaltpult: Refresh Sessions",
    ]) {
      assert.ok(TROUBLESHOOT.includes(token), `troubleshooting missing token: ${token}`);
    }
  });

  it("ACCEPTANCE-CURRENT references actual commands/DTOs and links historical evidence", () => {
    for (const token of [
      "ACP_VERIFY_PACKAGE=1",
      "npm run test:vscode-webview",
      "session/resume",
      "schaltpult.autoApprovePermissions",
      "Schaltpult: Set Agent Mode",
      "ACCEPTANCE-PHASE1.md",
      "ACCEPTANCE-PHASE2.md",
    ]) {
      assert.ok(CURRENT.includes(token), `current acceptance missing token: ${token}`);
    }
  });

  it("ACCEPTANCE-CURRENT keeps native/editor/AT/Memento/CI gates explicitly pending (D-11)", () => {
    const gates = CURRENT.slice(CURRENT.indexOf("## Pending external gates"));
    for (const gate of [
      "Native Windows process/bridge",
      "Live VS Code editor",
      "Screen reader",
      "Real Memento durability",
      "Configured release runners",
    ]) {
      assert.ok(gates.includes(gate), `missing pending gate: ${gate}`);
      const row = gates.split("\n").find((l) => l.includes(gate));
      assert.ok(
        row && row.includes("**pending**"),
        `${gate} row must stay pending until a human records an outcome`,
      );
    }
    // Each gate row names a non-empty owner and concrete steps column content.
    for (const l of gates.split("\n")) {
      if (l.startsWith("| ") && l.includes("| user |")) {
        const cells = l.split("|").map((c) => c.trim());
        assert.ok(cells.length >= 6 && cells[3] !== "", "gate rows must carry steps");
      }
    }
    assert.ok(
      CURRENT.includes("no human run recorded yet"),
      "sign-off must start pending — no unobserved pass",
    );
  });

  it("records the dated 06.1 visual discharge without closing broader external gates", () => {
    assert.ok(
      CURRENT.includes("Phase 06.1 visual verification was discharged"),
      "06.1 visual acceptance must reflect its recorded outcome",
    );
    assert.ok(
      CURRENT.includes("2026-10-04 Phase 06.3 D-08/D-09") && CURRENT.includes("06.3-UAT.md"),
      "visual discharge must cite the dated UAT evidence",
    );
    assert.ok(
      CURRENT.includes("does not automatically close"),
      "the scoped visual pass must not imply broader external acceptance",
    );
  });

  it("distinguishes load replay from resume context without an earlier transcript", () => {
    const row = CURRENT.split("\n").find((line) => line.startsWith("| C-08 |"));
    assert.ok(row, "session reopen acceptance row must exist");
    assert.ok(row.includes("`session/load` replays earlier transcript"));
    assert.ok(row.includes("`session/resume` restores context with an empty transcript"));
    assert.ok(row.includes("Earlier messages unavailable"));
  });
});
