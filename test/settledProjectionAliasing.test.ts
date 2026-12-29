// S13-F11: the settled-card projections copy nested arrays/objects, so mutating
// the host records after projection cannot alias into a posted message.

import assert from "node:assert/strict";
import { projectSettledElicitations, projectSettledPermissions } from "../src/wire/interactionPresenter.js";
import type { AnsweredElicitation, AnsweredPermission } from "../src/wire/interactionTypes.js";

const child = () => ({
  childId: "c1",
  childSessionId: "s-child",
  label: "Child",
  rootChatId: "r1",
  rootSessionId: "s-root",
  generation: 1,
});

describe("settled interaction projections keep their no-alias invariant (S13-F11)", () => {
  it("settled permissions copy options, locations and child after projection", () => {
    const source: AnsweredPermission = {
      interactionId: "i1",
      title: "Run",
      toolKind: "execute",
      rawInput: "{}",
      locations: [{ path: "/w/a.ts", line: 2 }],
      options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      chosenOptionId: "allow",
      autoPicked: false,
      child: child(),
      outcome: "answered",
    };
    const [out] = projectSettledPermissions([source]);
    assert.deepEqual(out, source);

    source.options[0]!.name = "Mutated";
    source.options.push({ optionId: "reject", name: "Reject", kind: "reject_once" });
    source.locations![0]!.path = "/w/mutated.ts";
    source.child!.childId = "mutated";
    source.child!.generation = 99;

    assert.deepEqual(out.options, [{ optionId: "allow", name: "Allow", kind: "allow_once" }]);
    assert.deepEqual(out.locations, [{ path: "/w/a.ts", line: 2 }]);
    assert.deepEqual(out.child, { ...child(), childId: "c1", generation: 1 });
  });

  it("settled elicitations copy the child record after projection", () => {
    const source: AnsweredElicitation = {
      kind: "elicitation",
      interactionId: "e1",
      mode: "form",
      message: "Answer",
      outcome: "accept",
      finished: true,
      child: child(),
    };
    const [out] = projectSettledElicitations([source]);
    assert.equal(out.interactionId, "e1");

    source.child!.childId = "mutated";
    source.child!.generation = 99;
    assert.equal((out as { child?: { childId: string; generation: number } }).child?.childId, "c1");
    assert.equal((out as { child?: { childId: string; generation: number } }).child?.generation, 1);
  });
});
