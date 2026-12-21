// 48-06 (TAB-01/TAB-02, UI-SPEC §7): the pending-request strip's pure row
// projection — one row per live root this tab is not viewing that holds an
// unsettled permission or form request, in card order.

import assert from "node:assert/strict";
import { buildRootSnapshot } from "../src/agentOverview/rootsProjection.js";
import { projectPendingStrip } from "../src/agentOverview/pendingStrip.js";
import { root } from "./support/rootFacts.js";

/** A, B, C, D hold qualifying requests; E is URL-only and F holds none. */
function snapshot() {
  return buildRootSnapshot({
    roots: [
      root("presented", {
        agentDisplayName: "Demo Agent",
        sessionTitle: "Presented",
        pendingRequests: [{ kind: "permission" }],
      }),
      root("a", { ordinal: 2, sessionTitle: "Alpha", pendingRequests: [{ kind: "permission" }] }),
      root("b", { ordinal: 3, sessionTitle: "Beta", pendingRequests: [{ kind: "elicitation-form" }] }),
      root("c", {
        ordinal: 4,
        sessionTitle: "Gamma",
        pendingRequests: [{ kind: "permission" }, { kind: "elicitation-form" }],
      }),
      root("d", {
        ordinal: 5,
        sessionTitle: "Delta",
        pendingRequests: [{ kind: "permission" }, { kind: "permission" }],
      }),
      root("e", { ordinal: 6, sessionTitle: "Epsilon", pendingRequests: [{ kind: "elicitation-url" }] }),
      root("f", { ordinal: 7, sessionTitle: "Zeta" }),
    ],
    selection: { t: "none" },
  });
}

describe("projectPendingStrip (48-06)", () => {
  it("lists one row per other root holding a permission or form request, in card order", () => {
    const { rows } = projectPendingStrip(snapshot(), "presented");
    assert.deepEqual(rows.map((row) => row.chatId), ["a", "b", "c", "d"]);
    assert.deepEqual(rows.map((row) => row.summary), [
      "Permission request",
      "Form request",
      "2 requests",
      "2 requests",
    ]);
  });

  it("carries kind, request count, title and agent display name only", () => {
    const { rows } = projectPendingStrip(snapshot(), "presented");
    assert.deepEqual(rows, [
      { chatId: "a", title: "Alpha", agentDisplayName: "Demo Agent", kind: "permission", requestCount: 1, summary: "Permission request" },
      { chatId: "b", title: "Beta", agentDisplayName: "Demo Agent", kind: "elicitation-form", requestCount: 1, summary: "Form request" },
      { chatId: "c", title: "Gamma", agentDisplayName: "Demo Agent", kind: "mixed", requestCount: 2, summary: "2 requests" },
      { chatId: "d", title: "Delta", agentDisplayName: "Demo Agent", kind: "permission", requestCount: 2, summary: "2 requests" },
    ]);
  });

  it("treats an undefined presented root (launcher) as presenting nothing", () => {
    const { rows } = projectPendingStrip(snapshot(), undefined);
    assert.deepEqual(rows.map((row) => row.chatId), ["presented", "a", "b", "c", "d"]);
  });

  it("reports overflow only beyond two rows", () => {
    const snapshotWith = (count: number) =>
      buildRootSnapshot({
        roots: ["one", "two", "three"].slice(0, count).map((chatId, index) =>
          root(chatId, { ordinal: index + 1, pendingRequests: [{ kind: "permission" }] })),
        selection: { t: "none" },
      });
    assert.equal(projectPendingStrip(snapshotWith(0), undefined).overflow, false);
    assert.equal(projectPendingStrip(snapshotWith(2), undefined).overflow, false);
    assert.equal(projectPendingStrip(snapshotWith(3), undefined).overflow, true);
  });

  it("emits no row for a URL-only root or an empty snapshot", () => {
    const onlyUrl = buildRootSnapshot({
      roots: [root("url", { pendingRequests: [{ kind: "elicitation-url" }] })],
      selection: { t: "none" },
    });
    assert.deepEqual(projectPendingStrip(onlyUrl, undefined).rows, []);
    assert.deepEqual(
      projectPendingStrip(buildRootSnapshot({ roots: [], selection: { t: "none" } }), undefined),
      { rows: [], overflow: false },
    );
  });
});
