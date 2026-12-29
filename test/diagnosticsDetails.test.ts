// Messages refactor 3B, web app: "Details" on a message opens the diagnostics
// drawer at the entry the message's diagnosticRef names. The shell's onDetails
// calls the feature's focusEntry(ref, refresh); the next diagnostics frame marks
// and scrolls to the entry whose sequence matches. Real feature module on the
// shared fake DOM.
import assert from "node:assert/strict";
import { bootDiagnostics, diagnosticEntry, diagnosticsFrame } from "./support/diagnosticsFeatureHarness.js";
import { Element } from "./support/fakeDom.js";

const entriesOf = (root: Element): Element[] => root.querySelectorAll("[data-role='diagnostic-entry']");
const frame = diagnosticsFrame;
const entry = (seq: number, kind: "stderr" | "error" | "lifecycle", extra: Record<string, unknown> = {}) =>
  diagnosticEntry({ seq, kind, outcome: "o", ...extra });

describe("diagnostics drawer reads again when the connection is ready", () => {
  const ready = (feature: ReturnType<typeof bootDiagnostics>["feature"]) =>
    feature.onConnectionReady();

  it("re-reads diagnostics and traffic only while the drawer is open — never the report", () => {
    const t = bootDiagnostics();
    try {
      t.feature.open();
      assert.deepEqual(t.sent.map((m) => m.command), ["diagnostics/read", "traffic/read"]);
      ready(t.feature);
      assert.deepEqual(
        t.sent.map((m) => m.command),
        ["diagnostics/read", "traffic/read", "diagnostics/read", "traffic/read"],
        "both reads repeat on reconnect; the report stays explicit",
      );
      assert.equal(t.sent.some((m) => m.command === "report/read"), false);
      t.feature.close();
      const before = t.sent.length;
      ready(t.feature);
      assert.equal(t.sent.length, before, "a closed drawer sends nothing");
    } finally {
      t.restore();
    }
  });

  it("sends nothing until the host accepts commands", () => {
    let open = false;
    const t = bootDiagnostics({ socketOpen: () => open });
    try {
      t.feature.open();
      assert.equal(t.sent.length, 0, "the socket is not ready yet");
      ready(t.feature);
      assert.equal(t.sent.length, 0, "still closed: no read");
      open = true;
      ready(t.feature);
      assert.deepEqual(t.sent.map((m) => m.command), ["diagnostics/read", "traffic/read"]);
    } finally {
      t.restore();
    }
  });
});
describe("Details opens the diagnostics drawer at the entry (3B)", () => {
  it("marks and scrolls to the entry named by the ref once the drawer has it", () => {
    const t = bootDiagnostics();
    try {
      t.feature.open();
      assert.deepEqual(t.sent.map((m) => m.command), ["diagnostics/read", "traffic/read"]);
      t.feature.focusEntry(7, false);
      assert.equal(t.sent.length, 2, "a fresh open already asked for the ring: no second read");
      t.feature.handleDiagnosticsMessage(frame([entry(6, "stderr"), entry(7, "error"), entry(8, "lifecycle")]));
      const items = entriesOf(t.drawerHome);
      assert.deepEqual(items.map((e) => e.dataset.seq), ["6", "7", "8"]);
      assert.deepEqual(items.map((e) => e.dataset.focused), [undefined, "true", undefined]);
      assert.deepEqual(items.map((e) => e.scrollCalls.length), [0, 1, 0], "only the named entry scrolls");
      assert.equal(items[1]!.scrollCalls[0]!.block, "center");
    } finally {
      t.restore();
    }
  });

  it("an already-open drawer re-reads the ring first, and a later frame moves the mark", () => {
    const t = bootDiagnostics();
    try {
      t.feature.open();
      t.feature.handleDiagnosticsMessage(frame([entry(1, "error")]));
      const before = t.sent.length;
      t.feature.focusEntry(2, true);
      assert.equal(t.sent.length, before + 1);
      assert.equal(t.sent.at(-1)!.command, "diagnostics/read", "the fresh entry is not in the rendered list yet");
      t.feature.handleDiagnosticsMessage(frame([entry(1, "error"), entry(2, "error")]));
      assert.deepEqual(entriesOf(t.drawerHome).map((e) => e.dataset.focused), [undefined, "true"]);

      t.feature.focusEntry(1, false);
      t.feature.handleDiagnosticsMessage(frame([entry(1, "error"), entry(2, "error")]));
      assert.deepEqual(entriesOf(t.drawerHome).map((e) => e.dataset.focused), ["true", undefined]);
    } finally {
      t.restore();
    }
  });

  it("a ref the ring no longer holds says so; no ref asks for nothing", () => {
    const t = bootDiagnostics();
    try {
      t.feature.open();
      const before = t.sent.length;
      t.feature.focusEntry(undefined, true);
      assert.equal(t.sent.length, before, "no ref: no read, no mark");
      t.feature.focusEntry(99, false);
      t.feature.handleDiagnosticsMessage(frame([entry(1, "error")]));
      assert.deepEqual(entriesOf(t.drawerHome).map((e) => e.dataset.focused), [undefined]);
      const status = t.drawerHome.querySelector("[data-role='diagnostics-status']")!;
      assert.match(status.textContent, /Entry #99 is no longer in the ring\./);
    } finally {
      t.restore();
    }
  });
});
