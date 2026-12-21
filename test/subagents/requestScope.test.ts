// 19-03 (ASSOC-02, TREE-02): router-aware request scope — one choke point in
// registerAgentRequestHandlers' validateScope. Announced-child requests are
// admitted and tracked against that child; unannounced session-scoped
// requests fail closed (-32602, no card, no tracked request) and bump the
// per-root diagnostic record. Connection-scoped requests (no sessionId) keep
// their existing handling.

import assert from "node:assert/strict";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture, waitFor } from "../support/sessionTreeHarness.js";

const CHILD_OPTIONS = [
  { optionId: "allow", name: "Allow", kind: "allow_once" as const },
  { optionId: "deny", name: "Deny", kind: "reject_once" as const },
];

function childPermission(sessionId: string, toolCallId: string): RequestPermissionRequest {
  return {
    sessionId,
    toolCall: { toolCallId, title: "Child tool", kind: "execute", status: "pending" },
    options: CHILD_OPTIONS,
  };
}

async function announced(fixture: Awaited<ReturnType<typeof makeTreeFixture>>) {
  await fixture.chat.start();
  await fixture.chat.prompt("root turn"); // session s1
  fixture.mock.announceSubagent("s1", "child-1");
  await waitFor(() => fixture.chat.childNodes().length === 1, "child announcement");
}

describe("subagents/requestScope (19-03, ASSOC-02)", () => {
  it("a requestPermission with an announced child's sessionId is admitted and tracked under that child", async () => {
    const f = makeTreeFixture();
    try {
      await announced(f);
      const answer = f.mock.requestPermission(childPermission("child-1", "tc-1"));
      await waitFor(() => f.chat.pendingInteractions().length === 1, "child permission card");
      // Admitted-and-tracked: resolving through the existing tracker settles it.
      const card = f.chat.pendingInteractions()[0]!;
      assert.equal(f.chat.resolveInteraction(card.interactionId, {
        outcome: { outcome: "selected", optionId: "allow" },
      }), true);
      assert.deepEqual(await answer, { outcome: { outcome: "selected", optionId: "allow" } });
      assert.equal(f.chat.pendingInteractions().length, 0);
    } finally {
      await f.dispose();
    }
  });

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

  it("numeric request ids on the child path stay distinct: resolving one leaves the other pending", async () => {
    const f = makeTreeFixture();
    try {
      await announced(f);
      const first = f.mock.requestPermission(childPermission("child-1", "tc-a"));
      const second = f.mock.requestPermission(childPermission("child-1", "tc-b"));
      await waitFor(() => f.chat.pendingInteractions().length === 2, "two child cards");
      const cards = f.chat.pendingInteractions();
      assert.equal(f.chat.resolveInteraction(cards[0]!.interactionId, {
        outcome: { outcome: "selected", optionId: "deny" },
      }), true);
      assert.equal(f.chat.pendingInteractions().length, 1, "exactly one settled");
      assert.deepEqual(await first, { outcome: { outcome: "selected", optionId: "deny" } });
      // The second stays answerable independent of the first.
      f.chat.resolveInteraction(f.chat.pendingInteractions()[0]!.interactionId, {
        outcome: { outcome: "selected", optionId: "allow" },
      });
      assert.deepEqual(await second, { outcome: { outcome: "selected", optionId: "allow" } });
    } finally {
      await f.dispose();
    }
  });
});
