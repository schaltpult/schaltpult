// 19-03 (ASSOC-02, TREE-02): router-aware request scope — one choke point in
// registerAgentRequestHandlers' validateScope. Announced-child requests are
// admitted and tracked against that child; unannounced session-scoped
// requests fail closed (-32602, no card, no tracked request) and bump the
// per-root diagnostic record. Connection-scoped requests (no sessionId) keep
// their existing handling.

import assert from "node:assert/strict";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";
import { permissionRequest } from "../support/sessionUpdates.js";

function childPermission(sessionId: string, toolCallId: string) {
  return permissionRequest(sessionId, {
    toolCall: { toolCallId, title: "Child tool", kind: "execute", status: "pending" },
  });
}

async function announced(fixture: Awaited<ReturnType<typeof makeTreeFixture>>) {
  await fixture.chat.start();
  await fixture.chat.prompt("root turn"); // session s1
  fixture.mock.announceSubagent("s1", "child-1");
  await waitFor(() => fixture.chat.childNodes().length === 1, "child announcement");
}

describe("subagents/requestScope (19-03, ASSOC-02)", () => {

  it("the same request with an unannounced sessionId throws -32602: no card, no tracked request, diagnostic bumped", async () => {
    const f = makeTreeFixture();
    try {
      await announced(f);
      await assert.rejects(
        () => f.mock.requestPermission(childPermission("ghost", "tc-1")),
        (error: { code?: number }) => error.code === -32602,
      );
      await waitFor(() => (f.chat.treeDiagnostics()["unannounced-request"]?.count ?? 0) >= 1, "diagnostic bump");
      assert.equal(f.chat.pendingInteractions().length, 0, "no actionable card");
      assert.equal(f.chat.answeredPermissions().length, 0, "no audit record");
    } finally {
      await f.dispose();
    }
  });
});
