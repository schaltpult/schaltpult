// 8E4 (R-1, deferred 7E): coverage proof for the command-to-handler-family
// registry. Every command the Phase 7 table can hand to attachView.dispatch
// must belong to exactly one family, the families must not overlap, and every
// family member must be a real table command. The compile-time half lives in
// src/server/handlers/index.ts (both directions are `never` checks); this test
// is the runtime half and names an unregistered command in the failure.
import assert from "node:assert/strict";
import { AUTHORITY_COMMAND_NAMES, AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { HANDLER_FAMILIES, familyOf } from "../src/server/handlers/index.js";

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
  // Decision recorded for this test: attachView.dispatch is entered only with
  // an AuthorizedCommand built from COMMAND_TABLE. The validation and refusal
  // paths before the switch (including the malformed files/captured answers)
  // never produce one, so the dispatchable set is exactly the table's commands.
  // The old delegating switch had the same set as its 100 case labels.
  const dispatchable: readonly string[] = AUTHORITY_COMMAND_NAMES;

  it("routes every Phase 7 table command to exactly one family", () => {
    const owner = new Map<string, string>();
    for (const family of HANDLER_FAMILIES) {
      for (const command of familyCommandNames(family)) {
        const previous = owner.get(command);
        assert.equal(
          previous,
          undefined,
          `${command} is registered by both ${previous} and ${family.key}`,
        );
        owner.set(command, family.key);
      }
    }
    const missing = missingFamilyCommands(dispatchable, HANDLER_FAMILIES);
    assert.deepEqual(
      missing,
      [],
      `commands in the Phase 7 table without a handler family: ${missing.join(", ")}`,
    );
    const extra = [...owner.keys()].filter(command => !AUTHORITY_COMMANDS.has(command));
    assert.deepEqual(
      extra,
      [],
      `registered family commands outside the Phase 7 table: ${extra.join(", ")}`,
    );
    assert.equal(owner.size, dispatchable.length, "registry and table sizes differ");
  });

  it("resolves every registered command and rejects unknown names", () => {
    for (const family of HANDLER_FAMILIES) {
      for (const command of familyCommandNames(family)) {
        assert.equal(familyOf(command), family.key, `${command} does not route to ${family.key}`);
      }
    }
    assert.equal(familyOf("future/unregistered"), undefined);
  });
});
