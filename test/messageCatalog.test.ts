import { strict as assert } from "node:assert";
import { CATALOG, messageText } from "../src/messages/catalog.js";
import type { CatalogParams } from "../src/messages/catalog.js";
import type { MessageCode } from "../src/messages/model.js";

/** Sample params per code that takes any; fixed sentences take none. */
const SAMPLE_PARAMS: { [C in MessageCode]?: CatalogParams[C] } = {
  "recovery.confirm-new-session": { agent: "Claude", cwd: "/work" },
  "recovery.open-failed": { agent: "Claude", cwd: "/work" },
  "recovery.restore-failed": { agent: "Claude", cwd: "/work" },
  "tab.created": { title: "Chat A" },
  "tab.renamed": { title: "Chat A" },
  "tab.answered": { title: "Chat A" },
  "tab.stopped": { title: "Chat A" },
  "tab.ended-with-title": { title: "Chat A" },
  "turn.stalled": { secondsSinceProgress: 450, thresholdSeconds: 300 },
  "duplicate.failed": { reason: "boom" },
  "delivery.uncertain": { count: 2 },
  "queue.cleared-next": { count: 2 },
  "delivery.failed": { reason: undefined, restored: false },
  "stop.conversation-stopped": { cleared: 1, hasFailed: false },
  "stop.successor": { title: "Chat A", successor: "Chat B" },
  "stop.successor-launcher": { title: "Chat A" },
  "prompt.failed": { detail: "boom" },
  "prompt.not-sent": { agent: "Claude" },
  "prompt.uncertain": { agent: "Claude" },
  "stop.unknown": { reason: "weird" },
  "agent.notice": { agent: "Claude", title: "MCP server unavailable" },
  "option.rejected": { optionName: "Mode", reason: "boom" },
  "favorite.not-saved": { reason: "disk full" },
  "permission-rule.not-saved": { reason: "disk full" },
  "session.open-failed": { reason: "boom" },
  "session.restore-failed": { reason: "boom" },
  "session.title-not-stored": { reason: "boom" },
  "session.fork-failed": { reason: "boom" },
  "session.rewind-failed": { reason: "boom" },
  "auth.signed-out": undefined,
  "auth.sign-out-failed": { reason: "boom" },
  "session.rewound-unplaced": undefined,
  "chat.stop-close-failed": { title: "Chat A" },
  "agents.edit-not-found": { agent: "Claude" },
  "agents.edit-bad-args": { agent: "Claude" },
  "agents.added": { name: "Claude", scope: "user settings" },
  "agents.saved": { name: "Claude", scope: "user settings" },
  "agents.remove-not-found": { agent: "Claude" },
  "agents.save-failed": { agent: "Claude", reason: "denied" },
  "agents.remove-failed": { agent: "Claude", reason: "denied" },
  "agents.removed": { agent: "Claude", scope: "user settings" },
  "agent.auth-required": { agent: "Claude" },
  "agent.session-gone": { agent: "Claude" },
  "agent.rejected-request": { agent: "Claude" },
  "agent.quota-exceeded": { agent: "Claude" },
  "agent.quota-warning": { agent: "Claude", limit: "5-hour limit", reached: false, percent: 85 },
  "agent.unsupported": { agent: "Claude", operation: "changing options" },
  "agent.protocol-mismatch": { agent: "Claude" },
  "agent.error": { agent: "Claude" },
  "files.refused": { reason: "missing", request: "read", path: "gone.txt" },
  "history.delete-refused": { reason: "Close this chat first." },
  "history.delete-failed": { reason: "The session was not deleted." },
  "captured.copy-failed": undefined,
  "attachment.not-added": { kind: "file", reason: "not audio" },
  "attachment.upload-cap": { kind: "file", via: "file", max: 20 },
  "attachment.unknown": { count: 1 },
  "restart.confirm": { agent: "Claude", cwd: "/work" },
  "auth.card": { state: "waiting-pick" },
  "child.recovery": { text: "This subagent's transcript is unavailable." },
  "launch.failed": { reason: "boom" },
  "continue.failed": { reason: "boom" },
  "continue.cut": { limit: 90000 },
  "continue.draft-exists": { limit: 100000 },
  "configuration.missing-agent-definition": { agent: "Claude" },
  "configuration.file-problem": { file: "agents.json" },
  "launch.already-starting": { agent: "Claude" },
  "consent.not-saved": { reason: "disk full" },
  "overview.announcement": { text: "No chat needs input." },
  "boundary.failure": { text: "Something went wrong." },
  "project.refused": { reason: "open request failed" },
  "recovery.reconnect-failed": { reason: "boom" },
  "recovery.restart-failed": { reason: "boom" },
  "recovery.retry-failed": { reason: "boom" },
  "recovery.restart-refused": { reason: "Reconnect refused: chat c is no longer live." },
  "recovery.new-session-failed": { reason: "boom" },
  "timeline.record": { text: "prompt failed: boom" },
};

describe("message catalog", () => {
  const codes = Object.keys(CATALOG) as MessageCode[];

  it("returns a non-empty string for every code", () => {
    for (const code of codes) {
      const params = SAMPLE_PARAMS[code];
      const text = (messageText as (c: MessageCode, p?: unknown) => string)(code, params);
      assert.equal(typeof text, "string", code);
      assert.ok(text.length > 0, `${code} produced empty text`);
    }
  });

  it("never lets a success message stick", () => {
    for (const code of codes) {
      if (CATALOG[code].severity === "success") assert.notEqual(CATALOG[code].lifetime, "sticky", code);
    }
  });

  it("interpolates params into parametrised sentences", () => {
    assert.equal(messageText("tab.renamed", { title: "X" }), "Renamed in another tab: X.");
    assert.ok(messageText("prompt.failed", { detail: "boom" }).endsWith("boom"));
    assert.equal(messageText("recovery.restart-stale"), "That restart confirmation is no longer valid. Nothing was restarted.");
    assert.equal(messageText("recovery.new-session-stale"), "That new-session confirmation is no longer valid. Nothing was created.");
    assert.equal(
      messageText("recovery.new-session-failed", { reason: 'launch consent is required for "stall"' }),
      'Could not start a new session: launch consent is required for "stall". Your unsent message is still in this chat.',
    );
  });
});
