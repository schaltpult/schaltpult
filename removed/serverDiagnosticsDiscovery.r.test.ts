// Extracted from ./serverDiagnosticsDiscovery.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 45-02 (LOG-02, T-45-04/T-45-05): the diagnostics ring's discovery scope.
// Attribution is sanitized exactly like entry text, discovery entries land in
// the owning project's bucket only, and the chat projection stays byte-stable.
import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { createDiagnostics, type DiscoveryDiagnosticBody, type DiscoveryDiagnosticInput } from "../src/server/diagnostics.js";

const AT = new Date("2026-01-01T00:00:00.000Z");
const PROJECT = "project-a";

const ring = () => createDiagnostics({ now: () => AT });

const discovery = (
  body: DiscoveryDiagnosticBody,
  scope: { operationId?: string; agentName?: string } = {},
): DiscoveryDiagnosticInput => ({ operationId: scope.operationId ?? "op-1", agentName: scope.agentName ?? "fixture", ...body });

describe("discovery diagnostics scope (45-02)", () => {
  it("carries operationId and agentName on setup, handshake and listing entries", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, discovery({ kind: "discovery-setup", outcome: "started" }));
    diagnostics.record(PROJECT, discovery({ kind: "discovery-handshake", outcome: "initialized" }));
    diagnostics.record(PROJECT, discovery({ kind: "discovery-listing", outcome: "error", detail: "session/list missing" }));

    const entries = diagnostics.read(PROJECT)?.entries ?? [];
    assert.deepEqual(entries.map(entry => entry.kind), ["discovery-setup", "discovery-handshake", "discovery-listing"]);
    for (const entry of entries) {
      assert.equal(entry.operationId, "op-1");
      assert.equal(entry.agentName, "fixture");
    }
  });

  it("a foreign project read returns nothing at all", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, discovery({ kind: "discovery-listing", outcome: "complete" }));
    assert.equal(diagnostics.read("project-b"), undefined);
    assert.equal(diagnostics.read("project-b", "chat-1"), undefined);
  });

  it("the drop counter covers discovery entries exactly like chat entries", () => {
    const diagnostics = createDiagnostics({ projectLimit: 2, now: () => AT });
    for (let i = 0; i < 3; i++) diagnostics.record(PROJECT, discovery({ kind: "discovery-setup", outcome: `attempt-${i}` }));
    const snapshot = diagnostics.read(PROJECT);
    assert.equal(snapshot?.entries.length, 2);
    assert.equal(snapshot?.truncated.project, 1);
    assert.equal(snapshot?.truncated.chat, 0);
  });

  it("existing chat entry bytes are unchanged", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, { kind: "launch", executable: "/bin/agent", argCount: 2, cwd: "/ws", chatId: "c1" });
    diagnostics.record(PROJECT, { kind: "lifecycle", outcome: "initialized" });
    diagnostics.record(PROJECT, { kind: "handshake", outcome: "ok", detail: "ready" });
    diagnostics.record(PROJECT, { kind: "error", outcome: "boom" });
    diagnostics.record(PROJECT, { kind: "stderr", text: "line\nbreak" });
    diagnostics.record(PROJECT, { kind: "crash", outcome: "exit code=3", text: "fatal" });
    const expected = [
      { seq: 1, at: AT.toISOString(), projectId: PROJECT, chatId: "c1", kind: "launch", executable: "/bin/agent", argCount: 2, cwd: "/ws" },
      { seq: 2, at: AT.toISOString(), projectId: PROJECT, kind: "lifecycle", outcome: "initialized" },
      { seq: 3, at: AT.toISOString(), projectId: PROJECT, kind: "handshake", outcome: "ok", detail: "ready" },
      { seq: 4, at: AT.toISOString(), projectId: PROJECT, kind: "error", outcome: "boom", detail: "" },
      { seq: 5, at: AT.toISOString(), projectId: PROJECT, kind: "stderr", text: "line\\nbreak" },
      { seq: 6, at: AT.toISOString(), projectId: PROJECT, kind: "crash", outcome: "exit code=3", text: "fatal" },
    ];
    assert.equal(JSON.stringify(diagnostics.read(PROJECT)?.entries), JSON.stringify(expected));
    assert.equal(JSON.stringify(diagnostics.read(PROJECT, "c1")?.entries), JSON.stringify([expected[0]]));
  });
});
