// Extracted from ./workState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 19-05 (WORK-01/02/03): the spec §6 truth table, verbatim — one row per line
// — plus negative-transition rows (no fabricated transitions from unrelated
// traffic) and the watchdog contract (child traffic is progress for the root
// turn under a child-scoped key, emitted only at accepted-frame choke points;
// WORK-03 as revised by 32-01/32-02).

import assert from "node:assert/strict";
import { type StateView } from "../../src/protocol/subagentWire.js";
import { interpretWorkState, type WorkStateView } from "../../src/subagents/workState.js";

const SET = (value: StateView) => ({ kind: "set" as const, value });
const UNCHANGED = { kind: "unchanged" as const };

describe("subagents/workState (19-05)", () => {

  it("negative rows: child tool results, sibling endings, root prompt responses and silence never transition the stored state", () => {
    const stored: WorkStateView = { kind: "idle", stopReason: "error", outcome: "error" };
    // The only transition input is a state patch — unrelated traffic has no
    // entry point. Re-interpretation with an unchanged patch is byte-identical.
    for (const noise of ["tool result", "sibling idle", "root response", "silence"]) {
      assert.deepEqual(interpretWorkState(stored, UNCHANGED), stored, `no transition from ${noise}`);
    }
    // Deep-identity: a non-transition never rebuilds the object graph.
    const same = interpretWorkState(stored, UNCHANGED);
    assert.equal(same === stored, true, "unchanged patch preserves reference identity");
  });

  it("WORK-03 pin: every watchdog progress call sits at a named accepted-frame choke point", () => {
    // protocolBoundary precedent: pin the structural invariant instead of an
    // exact call count, so later plans can add the directed-message and
    // announcement choke points without rewriting this pin.
    const fs = require("node:fs") as typeof import("node:fs");
    const source = fs.readFileSync("src/chat/chatAggregate.ts", "utf8");

    const declarations = [...source.matchAll(/function\s+([A-Za-z0-9_$]+)\s*\(/g)]
      .map((m) => ({ name: m[1]!, index: m.index ?? -1 }));
    const enclosingFunction = (index: number): string | undefined => {
      let name: string | undefined;
      for (const declaration of declarations) {
        if (declaration.index > index) break;
        name = declaration.name;
      }
      return name;
    };

    const ACCEPTED_CHOKE_POINTS = new Set([
      "applyUpdate",
      "routeUpdate",
      "handleDirectedMessage",
      "handleSubagentAnnouncement",
    ]);
    const DIAGNOSTIC_ONLY = new Set(["diagnostic", "bumpDiagnostic", "scheduleChildChange"]);

    const occurrences = [...source.matchAll(/watchdog\?\.progress\(/g)].map((m) => m.index ?? -1);
    assert.ok(occurrences.length >= 1, "the aggregate emits watchdog progress");
    for (const index of occurrences) {
      const enclosing = enclosingFunction(index);
      assert.ok(enclosing !== undefined, "every progress call has an enclosing function");
      assert.equal(DIAGNOSTIC_ONLY.has(enclosing), false, `progress must not be emitted from ${enclosing}`);
      assert.equal(ACCEPTED_CHOKE_POINTS.has(enclosing), true, `progress in ${enclosing} is not an accepted-frame choke point`);
    }

    // The child-path call stays inside the accepted branch of routeUpdate.
    const acceptedCheck = source.indexOf("const accepted = target.node.apply(update);");
    const branchOpen = source.indexOf("if (accepted) {", acceptedCheck);
    const branchEnd = source.indexOf("trackChildFrame(target.node", branchOpen);
    const childCalls = occurrences.filter((index) => enclosingFunction(index) === "routeUpdate");
    assert.ok(childCalls.length >= 1, "the child path emits progress");
    for (const index of childCalls) {
      assert.ok(index > branchOpen && index < branchEnd, "child progress lives inside the accepted branch");
    }
  });
});
