// The diagnostics drawer derives filter category, level chip label and tone
// from one kind+outcome predicate. Real feature module on the shared fake DOM.
import assert from "node:assert/strict";
import { createDiagnosticsFeature } from "../src/webapp/features/diagnosticsFeature.js";
import { Element, minimalContext } from "./support/fakeDom.js";

function boot() {
  const env = minimalContext();
  const previous = (globalThis as { document?: unknown }).document;
  (globalThis as { document?: unknown }).document = env.context.document;
  const drawerHome = new Element("div");
  const sent: Array<Record<string, unknown>> = [];
  const feature = createDiagnosticsFeature({
    shell: { regions: { diagnosticsToggle: new Element("button") }, registerDrawer: () => undefined },
    drawerHome,
    browserActions: {},
    session: { selection: { kind: "absent" } },
    recentRecords: () => [],
    lastOverviewSnapshot: () => undefined,
    postToHost: (message: Record<string, unknown>) => { sent.push(message); },
    socketOpen: () => true,
  } as never);
  feature.mount();
  return {
    feature,
    drawerHome,
    sent,
    restore: () => { (globalThis as { document?: unknown }).document = previous; },
  };
}

const entry = (seq: number, kind: string, outcome: string | undefined, extra: Record<string, unknown> = {}) => ({
  seq,
  at: "2026-12-10T10:00:00.000Z",
  projectId: "p",
  kind,
  ...(outcome === undefined ? {} : { outcome }),
  detail: "d",
  text: "t",
  ...extra,
});
const frame = (entries: unknown[]) => ({ t: "diagnostics", projectId: "p", entries, truncated: { project: 0, chat: 0 } });

type Row = {
  kind: string;
  outcome: string | undefined;
  category: "errors" | "stderr" | "lifecycle";
  label: string;
  tone: string | undefined;
};

const ROWS: Row[] = [
  { kind: "handshake", outcome: "initialize-failed", category: "errors", label: "Handshake", tone: "bad" },
  { kind: "discovery-handshake", outcome: "initialize-failed", category: "errors", label: "Discovery", tone: "bad" },
  { kind: "discovery-listing", outcome: "error", category: "errors", label: "Discovery", tone: "bad" },
  { kind: "discovery-listing", outcome: "auth-required", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-setup", outcome: "unknown-agent", category: "errors", label: "Discovery", tone: "bad" },
  { kind: "handshake", outcome: "version-fallback", category: "lifecycle", label: "Handshake", tone: undefined },
  { kind: "discovery-handshake", outcome: "version-fallback", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-handshake", outcome: "initialized", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-setup", outcome: "started", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-setup", outcome: "consent-required", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-setup", outcome: "cancelled", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-listing", outcome: "complete", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-listing", outcome: "cancelled", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "discovery-setup", outcome: "some-unknown-outcome", category: "lifecycle", label: "Discovery", tone: undefined },
  { kind: "handshake", outcome: undefined, category: "lifecycle", label: "Handshake", tone: undefined },
  { kind: "error", outcome: "failed", category: "errors", label: "Error", tone: "bad" },
  { kind: "crash", outcome: "exit code=3", category: "errors", label: "Crash", tone: "bad" },
  { kind: "stderr", outcome: "line", category: "stderr", label: "stderr", tone: "warn" },
  { kind: "launch", outcome: "launched", category: "lifecycle", label: "Launch", tone: "info" },
  { kind: "lifecycle", outcome: "initialized", category: "lifecycle", label: "Lifecycle", tone: "info" },
  { kind: "event", outcome: "plain", category: "lifecycle", label: "Event", tone: undefined },
];

describe("diagnostics presentation predicate", () => {
  it("derives filter category, chip label and tone from kind and outcome", () => {
    const t = boot();
    try {
      t.feature.open();
      t.feature.handleDiagnosticsMessage(frame(ROWS.map((row, index) => entry(
        index + 1,
        row.kind,
        row.outcome,
        row.kind === "launch" ? { executable: "/agent", argCount: 1, cwd: "/work" } : {},
      ))));
      const items = t.drawerHome.querySelectorAll("[data-role='diagnostic-entry']");
      assert.equal(items.length, ROWS.length);
      for (const [index, row] of ROWS.entries()) {
        const item = items[index]!;
        const chip = item.querySelector("[data-role='diagnostic-level']")!;
        const label = `${row.kind}/${String(row.outcome)}`;
        assert.equal(item.dataset.filter, row.category, `${label} category`);
        assert.equal(chip.textContent, row.label, `${label} label`);
        assert.equal(chip.dataset.tone, row.tone, `${label} tone`);
      }
    } finally {
      t.restore();
    }
  });

  it("an auth-required listing entry stays lifecycle, not an error", () => {
    const t = boot();
    try {
      t.feature.open();
      t.feature.handleDiagnosticsMessage(frame([entry(1, "discovery-listing", "auth-required", { detail: "sign in" })]));
      const items = t.drawerHome.querySelectorAll("[data-role='diagnostic-entry']");
      assert.equal(items.length, 1);
      assert.equal(items[0]!.dataset.filter, "lifecycle");
      const chip = items[0]!.querySelector("[data-role='diagnostic-level']")!;
      assert.equal(chip.textContent, "Discovery");
      assert.equal(chip.dataset.tone, undefined);
      const buttons = t.drawerHome.querySelectorAll("[data-role='diagnostics-filter']");
      const errorsButton = buttons.find((button) => button.dataset.filter === "errors");
      assert.ok(errorsButton);
      errorsButton.click();
      assert.equal(items[0]!.hidden, true, "the Errors filter hides it");
    } finally {
      t.restore();
    }
  });

  it("the Errors filter hides lifecycle and stderr rows and shows failure rows", () => {
    const t = boot();
    try {
      t.feature.open();
      t.feature.handleDiagnosticsMessage(frame([
        entry(1, "handshake", "initialize-failed", { detail: "boom" }),
        entry(2, "handshake", "version-fallback", { detail: "v1 reply" }),
        entry(3, "discovery-setup", "consent-required"),
        entry(4, "discovery-listing", "error", { detail: "nope" }),
        entry(5, "discovery-setup", "unknown-agent"),
        entry(6, "discovery-handshake", "initialize-failed", { detail: "died" }),
        entry(7, "stderr", "", { text: "noise" }),
        entry(8, "lifecycle", "initialized"),
      ]));
      const buttons = t.drawerHome.querySelectorAll("[data-role='diagnostics-filter']");
      const errorsButton = buttons.find((button) => button.dataset.filter === "errors");
      assert.ok(errorsButton);
      errorsButton.click();
      const items = t.drawerHome.querySelectorAll("[data-role='diagnostic-entry']");
      assert.deepEqual(items.map((item) => item.hidden), [false, true, true, false, false, false, true, true]);
    } finally {
      t.restore();
    }
  });
});
