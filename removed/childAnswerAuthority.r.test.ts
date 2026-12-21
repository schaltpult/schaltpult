// Extracted from ./childAnswerAuthority.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-06 (SUB-06, T-56-15/T-56-16): the child answer authority matrix and the
// pending strip's child rows. Pure: one strict validator call per row against
// host facts, no server, no DOM beyond the shared fake DOM for the controller.
//
// Every refusal row must be a verdict refusal (zero dispatch → zero protocol
// frame, zero mutation); the accepted row of each answer variant must carry the
// typed original owner including the child id.
import assert from "node:assert/strict";
import { buildRootSnapshot } from "../src/agentOverview/rootsProjection.js";
import { projectPendingStrip } from "../src/agentOverview/pendingStrip.js";
import { Element as FakeElementBase } from "./support/fakeDom.js";
import { root } from "./support/rootFacts.js";

// --- reachable attention: the pending strip's child rows --------------------

function child(childId: string, title: string, overrides: Record<string, unknown> = {}) {
  return {
    childId,
    title,
    workStateTag: "running",
    errorTag: false,
    unread: false,
    needsInput: true,
    cancelPermitted: true,
    depth: 1,
    ancestorTitles: [],
    ancestorIds: [],
    hidden: false,
    ...overrides,
  };
}

function snapshot() {
  return buildRootSnapshot({
    roots: [
      root("presented", {
        sessionTitle: "Presented",
        children: [
          child("kid-1", "Researcher", { stateLabel: "Running" }),
          child("kid-2", "Silent", { stateLabel: "Running", hidden: true }),
          child("kid-3", "Idle One", { needsInput: false, stateLabel: "Idle" }),
          child("ig:kid-4", "Inactive subagents (1)", { hidden: true, idleGroup: { groupId: "ig:kid-4", label: "Inactive subagents (1)", count: 1 } }),
        ] as never,
      }),
      root("other", { ordinal: 2, sessionTitle: "Other", pendingRequests: [{ kind: "permission" }] }),
    ],
    selection: { t: "none" },
  });
}

describe("pending strip child rows (56-06)", () => {

  it("keeps the root-only output byte-identical when the argument is absent", () => {
    const before = projectPendingStrip(snapshot(), "presented");
    assert.deepEqual(before.rows, [
      { chatId: "other", title: "Other", agentDisplayName: "Nobs", kind: "permission", requestCount: 1, summary: "Permission request" },
    ]);
    assert.equal(before.overflow, false);
  });
});
