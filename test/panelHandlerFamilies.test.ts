// P-6: the panel's intent-handler families (src/vscode/handlers/*) must not overlap.
// `createPanel` spreads them into one INTENT_HANDLERS map; a command claimed by two
// families would let the later spread silently win, and the map's `satisfies` clause
// cannot see that. The compile-time half (`Disjoint`) fails the build; the runtime
// half names the shared command and checks each tuple against the intent surface.
import assert from "node:assert/strict";
import { ALLOWED_COMMANDS } from "../src/wire/intentValidator.js";
import {
  CHAT_COMMANDS, CHILD_COMMANDS, COMPOSER_COMMANDS, MESSAGE_COMMANDS, RECOVERY_COMMANDS, TOOL_COMMANDS, UI_COMMANDS,
  WEBVIEW_COMMANDS, WELCOME_COMMANDS,
} from "../src/vscode/handlers/families.js";
import type { Disjoint } from "../src/vscode/handlers/types.js";

const composerRecovery: Disjoint<typeof COMPOSER_COMMANDS, typeof RECOVERY_COMMANDS> = true;
const composerWelcome: Disjoint<typeof COMPOSER_COMMANDS, typeof WELCOME_COMMANDS> = true;
const recoveryWelcome: Disjoint<typeof RECOVERY_COMMANDS, typeof WELCOME_COMMANDS> = true;
void composerRecovery;
void composerWelcome;
void recoveryWelcome;

describe("panel handler families (P-6)", () => {
  const families: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["composer", COMPOSER_COMMANDS],
    ["recovery", RECOVERY_COMMANDS],
    ["welcome", WELCOME_COMMANDS],
    ["chat", CHAT_COMMANDS],
    ["tool", TOOL_COMMANDS],
    ["child", CHILD_COMMANDS],
    ["ui", UI_COMMANDS],
    ["message", MESSAGE_COMMANDS],
    ["webview", WEBVIEW_COMMANDS],
  ];

  it("no command belongs to two families, and no tuple repeats a command", () => {
    const owner = new Map<string, string>();
    for (const [name, commands] of families) {
      for (const command of commands) {
        const previous = owner.get(command);
        assert.equal(previous, undefined, `${command} is claimed by both ${previous} and ${name}`);
        owner.set(command, name);
      }
    }
  });

  it("every family command is a real panel intent command", () => {
    const allowed: ReadonlySet<string> = new Set(ALLOWED_COMMANDS);
    for (const [name, commands] of families) {
      for (const command of commands) assert.ok(allowed.has(command), `${name}: ${command} is not an intent command`);
    }
  });

  it("the families together cover exactly the intent surface (the spread table keeps its key set)", () => {
    const claimed = new Set<string>(families.flatMap(([, commands]) => commands));
    assert.deepEqual([...claimed].sort(), [...ALLOWED_COMMANDS].sort());
  });
});
