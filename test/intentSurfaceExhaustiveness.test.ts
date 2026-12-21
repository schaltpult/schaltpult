// FIX-23 (T-30-02-02): the declaration-level drift checks the compiler
// cannot see. Dispatch and validator exhaustiveness is compile-pinned:
// a dropped dispatch case fails typecheck at the assertUnhandled never-sink,
// a stray command fails the switch discriminant (TS2678), and union drift
// fails the validators' CommandsMatch. Independent `as const` tuples can
// still hide duplicates and cross-surface collisions — those are runtime
// checked here. Pure node — no DOM, no child processes, no timers.
import assert from "node:assert/strict";
import { PANEL_COMMANDS, AGENTS_COMMANDS, OVERVIEW_COMMANDS } from "../src/protocol/intentSurface.js";

type Surface = "panel" | "agentsView" | "agentOverview";

describe("intent surface declaration (FIX-23)", () => {
  it("no surface declares a duplicate command", () => {
    for (const [surface, commands] of [
      ["panel", PANEL_COMMANDS],
      ["agentsView", AGENTS_COMMANDS],
      ["agentOverview", OVERVIEW_COMMANDS],
    ] as const) {
      assert.strictEqual(new Set(commands).size, commands.length, `[${surface}] duplicate entries in the declaration`);
    }
  });

  it("surfaces do not collide: every command is declared on exactly one surface", () => {
    const seen = new Map<string, Surface>();
    for (const [surface, commands] of [
      ["panel", PANEL_COMMANDS],
      ["agentsView", AGENTS_COMMANDS],
      ["agentOverview", OVERVIEW_COMMANDS],
    ] as const) {
      for (const c of commands) {
        assert.ok(!seen.has(c), `command ${c} declared on both ${seen.get(c)} and ${surface}`);
        seen.set(c, surface);
      }
    }
  });

  it("surfaces do not collide: every command is declared on exactly one surface", () => {
    const seen = new Map<string, Surface>();
    for (const [surface, commands] of [
      ["panel", PANEL_COMMANDS],
      ["agentsView", AGENTS_COMMANDS],
      ["agentOverview", OVERVIEW_COMMANDS],
    ] as const) {
      for (const c of commands) {
        assert.ok(!seen.has(c), `command ${c} declared on both ${seen.get(c)} and ${surface}`);
        seen.set(c, surface);
      }
    }
  });
});
