// Extracted from ./requestScope.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 19-03 (ASSOC-02, TREE-02): router-aware request scope — one choke point in
// registerAgentRequestHandlers' validateScope. Announced-child requests are
// admitted and tracked against that child; unannounced session-scoped
// requests fail closed (-32602, no card, no tracked request) and bump the
// per-root diagnostic record. Connection-scoped requests (no sessionId) keep
// their existing handling.

import assert from "node:assert/strict";
import type { RequestPermissionRequest } from "@agentclientprotocol/sdk/unstable";
import { makeTreeFixture } from "../support/sessionTreeHarness.js";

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

describe("subagents/requestScope (19-03, ASSOC-02)", () => {

  it("request-only state (no session yet): session-scoped requests fail closed exactly as before; retired generations fail closed", async () => {
    const f = makeTreeFixture();
    try {
      await f.chat.start(); // no session/new yet → request-only
      // Session-scoped under request-only → -32602 (existing semantics kept).
      await assert.rejects(
        () => f.mock.requestPermission(childPermission("any-session", "tc-2")),
        (error: { code?: number }) => error.code === -32602,
      );
      assert.equal(f.chat.pendingInteractions().length, 0);
      // Retired/request-only scope states keep their semantics — pinned by
      // test/agentRequestScope.test.ts (unchanged by this plan).
    } finally {
      await f.dispose();
    }
  });
});
