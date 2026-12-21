// 4G: command sentences go to the panel's bar while it is open, and keep the
// native info/error notification otherwise. Pure module: every seam is injected.

import assert from "node:assert/strict";
import { createPanelNoticePort } from "../src/vscode/panelNotices.js";
import type { NativeMessagePort } from "../src/vscode/nativeMessages.js";
import type { Failure } from "../src/messages/failure.js";

type Raised = { code: string; scope: unknown; params?: unknown; opts?: unknown };

function fixture(options: { open: boolean; diagnose?: (outcome: string, detail: string) => number } = { open: true }) {
  const raised: Raised[] = [];
  const nativeCalls: Array<{ severity: "info" | "error"; text: string }> = [];
  const diagnosed: Array<{ outcome: string; detail: string }> = [];
  const center = {
    raise: (code: string, scope: unknown, params?: unknown, opts?: unknown) => {
      raised.push({ code, scope, params, opts });
      return { key: `${code}:app` };
    },
  };
  const native: NativeMessagePort = {
    show: () => false,
    notifyOutsidePanel: (severity, text) => { nativeCalls.push({ severity, text }); },
  };
  const port = createPanelNoticePort({
    panelOpen: () => options.open,
    center: center as never,
    native,
    diagnose: (outcome, detail) => {
      diagnosed.push({ outcome, detail });
      return options.diagnose === undefined ? 7 : options.diagnose(outcome, detail);
    },
  });
  return { port, raised, nativeCalls, diagnosed };
}

const FAILURE_COPY = "Couldn't copy the session ID to the clipboard.";

describe("panel notices (4G)", () => {
  it("an open panel takes the catalog sentence into the bar as an app message", () => {
    const f = fixture({ open: true });
    f.port.notify("chats.none-open");
    assert.deepEqual(f.raised, [{ code: "chats.none-open", scope: { kind: "app" }, params: undefined, opts: undefined }]);
    assert.deepEqual(f.nativeCalls, []);
  });

  it("a closed panel keeps the native info notification with the same sentence", () => {
    const f = fixture({ open: false });
    f.port.notify("chats.none-open");
    assert.deepEqual(f.nativeCalls, [{ severity: "info", text: "No open chats." }]);
    assert.deepEqual(f.raised, [], "no bar entry waits for a panel that is not there");
  });

  it("the native fallback resolves parametrised copy and uses the catalog tone", () => {
    const f = fixture({ open: false });
    f.port.notify("agents.remove-failed", { agent: "demo-agent", reason: "denied" });
    f.port.notify("log.traffic-disabled");
    assert.deepEqual(f.nativeCalls.map(call => call.severity), ["error", "info"], "a warning has no native form");
    assert.equal(f.nativeCalls[0]!.text, 'Removing "demo-agent" failed: denied');
    assert.ok(f.nativeCalls[1]!.text.startsWith("Traffic logging is disabled."));
  });

  it("a failure with technical detail is logged once and raised with its diagnostic ref", () => {
    const f = fixture({ open: true });
    const failure: Failure = { code: "history.copy-failed", cause: new Error("denied") };
    f.port.reportFailure(failure);
    assert.deepEqual(f.diagnosed, [{ outcome: "history.copy-failed", detail: "denied" }]);
    assert.deepEqual(f.raised, [{
      code: "history.copy-failed",
      scope: { kind: "app" },
      params: undefined,
      opts: { diagnosticRef: 7 },
    }]);
  });

  it("a closed panel reports the failure natively, without a bar entry", () => {
    const f = fixture({ open: false });
    f.port.reportFailure({ code: "history.copy-failed" });
    assert.deepEqual(f.nativeCalls, [{ severity: "error", text: FAILURE_COPY }]);
    assert.deepEqual(f.diagnosed, [], "no detail, no log line");
  });

  it("an informational refusal keeps the info tone in both paths", () => {
    const open = fixture({ open: true });
    open.port.reportFailure({ code: "history.forget-stale" });
    assert.equal(open.raised[0]!.code, "history.forget-stale");

    const closed = fixture({ open: false });
    closed.port.reportFailure({ code: "history.forget-stale" });
    assert.deepEqual(closed.nativeCalls, [{
      severity: "info",
      text: "That session is no longer in local history for the selected folder.",
    }]);
  });

  it("the failure's own params and key reach the center", () => {
    const f = fixture({ open: true });
    f.port.reportFailure({
      code: "agents.remove-failed",
      params: { agent: "demo-agent", reason: "denied" },
      key: "agents.remove:demo-agent",
    });
    assert.deepEqual(f.raised[0], {
      code: "agents.remove-failed",
      scope: { kind: "app" },
      params: { agent: "demo-agent", reason: "denied" },
      opts: { key: "agents.remove:demo-agent" },
    });
  });
});
