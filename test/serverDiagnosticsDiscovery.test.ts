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

  it("attributes launch, stderr and crash entries to the operation", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, discovery({ kind: "launch", executable: "/bin/agent", argCount: 2, cwd: "/ws" }));
    diagnostics.record(PROJECT, discovery({ kind: "stderr", text: "boom" }));
    diagnostics.record(PROJECT, discovery({ kind: "crash", outcome: "exit code=3 signal=none", text: "fatal" }));
    const entries = diagnostics.read(PROJECT)?.entries ?? [];
    assert.deepEqual(entries.map(entry => entry.kind), ["launch", "stderr", "crash"]);
    assert.ok(entries.every(entry => entry.operationId === "op-1" && entry.agentName === "fixture"));
    assert.equal(entries.some(entry => entry.chatId !== undefined), false);
  });

  it("sanitizes attribution so a hostile agent name cannot forge a second entry", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, discovery({
      kind: "discovery-setup",
      outcome: "consent-required",
    }, { operationId: "op\nforged", agentName: "evil\n{\"kind\":\"error\"}\u0007" }));
    const entries = diagnostics.read(PROJECT)?.entries ?? [];
    assert.equal(entries.length, 1, "a newline must never create a second record");
    const [entry] = entries;
    assert.ok(entry);
    assert.equal(entry.operationId, "op\\nforged");
    assert.equal(entry.agentName, "evil\\n{\"kind\":\"error\"}\uFFFD");
    assert.equal(entry.kind, "discovery-setup");
  });

  it("writes discovery entries into the project bucket only, never a chat bucket", () => {
    const diagnostics = ring();
    diagnostics.record(PROJECT, discovery({ kind: "discovery-setup", outcome: "started" }));
    assert.equal(diagnostics.read(PROJECT)?.entries.length, 1);
    assert.deepEqual(diagnostics.read(PROJECT, "chat-1")?.entries ?? [], []);
    assert.deepEqual(diagnostics.read(PROJECT, "chat-2")?.entries ?? [], []);
  });
});
