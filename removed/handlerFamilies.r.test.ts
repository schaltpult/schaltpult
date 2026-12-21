// Extracted from ./handlerFamilies.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8E4 (R-1, deferred 7E): coverage proof for the command-to-handler-family
// registry. Every command the Phase 7 table can hand to attachView.dispatch
// must belong to exactly one family, the families must not overlap, and every
// family member must be a real table command. The compile-time half lives in
// src/server/handlers/index.ts (both directions are `never` checks); this test
// is the runtime half and names an unregistered command in the failure.
import assert from "node:assert/strict";
import { AUTHORITY_COMMAND_NAMES, commandSpecOf } from "../src/protocol/commandTable.js";
import { HANDLER_FAMILIES } from "../src/server/handlers/index.js";

type Family = (typeof HANDLER_FAMILIES)[number];

const familyCommandNames = (family: Family): readonly string[] => family.commands;

function registeredCommands(families: readonly Family[]): string[] {
  return families.flatMap(family => [...familyCommandNames(family)]);
}

function missingFamilyCommands(commands: readonly string[], families: readonly Family[]): string[] {
  const registered = new Set(registeredCommands(families));
  return commands.filter(command => !registered.has(command));
}

describe("handler family registry (8E4)", () => {

  it("keeps the families pairwise disjoint", () => {
    for (const [index, leftFamily] of HANDLER_FAMILIES.entries()) {
      const left = new Set(familyCommandNames(leftFamily));
      for (const rightFamily of HANDLER_FAMILIES.slice(index + 1)) {
        const overlap = familyCommandNames(rightFamily).filter(command => left.has(command));
        assert.deepEqual(
          overlap,
          [],
          `${leftFamily.key} and ${rightFamily.key} both register [${overlap.join(", ")}]`,
        );
      }
    }
  });

  it("names an unregistered table command in the failure", () => {
    const missing = missingFamilyCommands(
      [...AUTHORITY_COMMAND_NAMES, "future/unregistered"],
      HANDLER_FAMILIES,
    );
    assert.deepEqual(missing, ["future/unregistered"]);
  });

  it("keeps every family tuple member a real table command", () => {
    for (const family of HANDLER_FAMILIES) {
      for (const command of familyCommandNames(family)) {
        assert.notEqual(
          commandSpecOf(command),
          undefined,
          `${family.key}: ${command} is not a Phase 7 table command`,
        );
      }
    }
  });
});
