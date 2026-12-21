// 8E4 (R-1, deferred 7E): one-time preservation proof for the old delegating
// dispatch switch. The fixture was generated from the committed switch text
// before the registry replaced it (temp/work/_nobs/logs/8E4/extract-old-dispatch.mjs)
// and freezes command -> old handler variable. This test maps each old handler
// variable to its family key explicitly and proves the registry routes every
// command to the same module, with no extra and no missing command.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { HANDLER_FAMILIES, familyOf, type HandlerFamilyKey } from "../src/server/handlers/index.js";

const fixture = JSON.parse(
  readFileSync(join(__dirname, "..", "..", "test", "fixtures", "handlerFamilies.json"), "utf8"),
) as Record<string, string>;

const FAMILY_BY_HANDLER: Record<string, HandlerFamilyKey> = {
  launchConsentHandlers: "launchConsent",
  settingsHandlers: "settings",
  filesCapturedHandlers: "filesCaptured",
  configurationHandlers: "configuration",
  diagnosticsHandlers: "diagnostics",
  chatComposerHandlers: "chatComposer",
  chatTurnRecoveryHandlers: "chatTurnRecovery",
  chatInteractionsHandlers: "chatInteractions",
  chatStopHandlers: "chatStop",
  receiptsHandlers: "receipts",
  overviewRootsHandlers: "overviewRoots",
  subagentControlHandlers: "subagentControl",
  agentsDiscoveryHandlers: "agentsDiscovery",
  failedStopHandlers: "failedStop",
  tabHandlers: "tab",
  messagesHandlers: "messages",
};

const EXPECTED_FAMILY_COUNTS = {
  launchConsent: 3,
  settings: 3,
  filesCaptured: 8,
  configuration: 6,
  diagnostics: 6,
  chatComposer: 12,
  chatTurnRecovery: 13,
  chatInteractions: 10,
  chatStop: 4,
  receipts: 3,
  overviewRoots: 11,
  subagentControl: 3,
  agentsDiscovery: 9,
  failedStop: 6,
  tab: 3,
  messages: 2,
} satisfies Record<HandlerFamilyKey, number>;

describe("handler family registry preserves the old dispatch (8E4)", () => {
  const frozenCommands = Object.keys(fixture).sort();

  it("freezes the old switch's command labels", () => {
    assert.equal(frozenCommands.length, 102, "the old delegating switch had 100 command labels; 3A added message/dismiss and message/action");
    for (const command of frozenCommands) {
      assert.ok(AUTHORITY_COMMANDS.has(command), `${command} is not in the authority table`);
    }
  });

  it("maps every frozen command to the family of its old handler variable", () => {
    for (const command of frozenCommands) {
      const handlerVariable = fixture[command];
      assert.ok(handlerVariable !== undefined, `${command} has no old handler variable`);
      const expected = FAMILY_BY_HANDLER[handlerVariable];
      assert.ok(expected !== undefined, `${command}: unknown old handler variable ${handlerVariable}`);
      assert.equal(familyOf(command), expected, `${command} moved away from ${handlerVariable}`);
    }
  });

  it("registers no command beyond the frozen old switch", () => {
    const registered = HANDLER_FAMILIES.flatMap(family => [...family.commands]);
    const extra = registered.filter(command => fixture[command] === undefined);
    assert.deepEqual(extra, [], `new commands without an old-switch counterpart: ${extra.join(", ")}`);
    assert.deepEqual(
      [...new Set(registered)].sort(),
      frozenCommands,
      "the registry's command set differs from the frozen switch",
    );
  });

  it("keeps the old per-family command counts", () => {
    const actual = Object.fromEntries(HANDLER_FAMILIES.map(family => [family.key, family.commands.length]));
    assert.deepEqual(actual, EXPECTED_FAMILY_COUNTS);
  });
});
