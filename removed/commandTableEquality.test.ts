// Phase 7C1: the command table must reproduce every set it replaces. The
// fixture is frozen from HEAD before the migration; these assertions are the
// per-set equality gate from docs/COMMAND-TABLE-DESIGN.md guarantee 1.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENTS_AUTHORITY_COMMANDS,
  AUTHORITY_COMMANDS,
  CHILD_OWNED_AUTHORITY_COMMANDS,
  CLAIM_VS_BOUND_CARVE_OUTS,
  CONNECTION_LEVEL_COMMANDS,
  OVERVIEW_AUTHORITY_COMMANDS,
  isProjectOptional,
  AUTHORITY_COMMANDS as AUTHORITY_COMMANDS_FROM_SERVER,
} from "../src/protocol/commandTable.js";
import { PANEL_COMMANDS } from "../src/protocol/intentSurface.js";
import { CHILD_PERMITTED_OPERATIONS } from "../src/subagents/restrictedActions.js";

const ROOT = join(__dirname, "..", "..");
const FIXTURE = join(ROOT, "test", "fixtures", "commandSets.json");

type Fixture = {
  authorityCommands: string[];
  connectionLevelCommands: string[];
  claimVsBoundCarveOuts: string[];
  projectOptional: {
    scopes: string[];
    commands: string[];
    optionalByCommand: Record<string, string[]>;
  };
  childOwnedAuthorityCommands: string[];
  overviewAuthorityCommands: string[];
  agentsAuthorityCommands: string[];
  childPermittedOperations: string[];
  surface: { browserOnly: string[]; both: string[]; nativeOnly: string[] };
};

const fixture = JSON.parse(readFileSync(FIXTURE, "utf8")) as Fixture;

const sorted = (values: Iterable<string>): string[] => [...values].sort();

function difference(expected: string[], actual: string[]): string {
  const expectedSet = new Set(expected);
  const actualSet = new Set(actual);
  return `added [${actual.filter(c => !expectedSet.has(c)).join(", ")}], removed [${expected.filter(c => !actualSet.has(c)).join(", ")}]`;
}

function assertMembership(name: string, actual: Iterable<string>, expected: string[]): void {
  const values = sorted(actual);
  assert.deepEqual(values, expected, `${name} changed (${difference(expected, values)})`);
}

const scopeValue = (label: string): unknown => (label === "undefined" ? undefined : label);

describe("command table equality with the pre-migration command sets (7C1)", () => {
  it("AUTHORITY_COMMANDS is exactly the frozen membership", () => {
    assertMembership("AUTHORITY_COMMANDS", AUTHORITY_COMMANDS, fixture.authorityCommands);
    assertMembership(
      "server/commandAuthority re-exported AUTHORITY_COMMANDS",
      AUTHORITY_COMMANDS_FROM_SERVER,
      fixture.authorityCommands,
    );
  });

  it("CONNECTION_LEVEL_COMMANDS is exactly the frozen membership", () => {
    assertMembership("CONNECTION_LEVEL_COMMANDS", CONNECTION_LEVEL_COMMANDS, fixture.connectionLevelCommands);
  });

  it("CLAIM_VS_BOUND_CARVE_OUTS is exactly the frozen membership", () => {
    assertMembership("CLAIM_VS_BOUND_CARVE_OUTS", CLAIM_VS_BOUND_CARVE_OUTS, fixture.claimVsBoundCarveOuts);
  });

  it("CHILD_OWNED_AUTHORITY_COMMANDS is exactly the frozen membership", () => {
    assertMembership("CHILD_OWNED_AUTHORITY_COMMANDS", CHILD_OWNED_AUTHORITY_COMMANDS, fixture.childOwnedAuthorityCommands);
  });

  it("OVERVIEW_AUTHORITY_COMMANDS is exactly the frozen membership", () => {
    assertMembership("OVERVIEW_AUTHORITY_COMMANDS", OVERVIEW_AUTHORITY_COMMANDS, fixture.overviewAuthorityCommands);
  });

  it("AGENTS_AUTHORITY_COMMANDS is exactly the frozen membership", () => {
    assertMembership("AGENTS_AUTHORITY_COMMANDS", AGENTS_AUTHORITY_COMMANDS, fixture.agentsAuthorityCommands);
  });

  it("CHILD_PERMITTED_OPERATIONS is exactly the frozen membership", () => {
    assertMembership("CHILD_PERMITTED_OPERATIONS", CHILD_PERMITTED_OPERATIONS, fixture.childPermittedOperations);
  });

  it("the project-optional decision matches every command and scope", () => {
    const mismatches: string[] = [];
    for (const command of fixture.projectOptional.commands) {
      const optional = fixture.projectOptional.optionalByCommand[command] ?? [];
      for (const label of fixture.projectOptional.scopes) {
        const actual = isProjectOptional(command, scopeValue(label));
        const expected = optional.includes(label);
        if (actual !== expected) mismatches.push(`${command} scope=${label}: expected ${expected}, got ${actual}`);
      }
    }
    assert.deepEqual(mismatches, []);
  });

  it("the surface partition reproduces PANEL_COMMANDS", () => {
    const authority = new Set(AUTHORITY_COMMANDS);
    const panel = new Set<string>(PANEL_COMMANDS);
    const browserOnly = sorted([...authority].filter(c => !panel.has(c)));
    const both = sorted([...authority].filter(c => panel.has(c)));
    const nativeOnly = sorted([...panel].filter(c => !authority.has(c)));
    assert.deepEqual(browserOnly, fixture.surface.browserOnly);
    assert.deepEqual(both, fixture.surface.both);
    assert.deepEqual(nativeOnly, fixture.surface.nativeOnly);
    assert.deepEqual(sorted([...panel]), sorted([...both, ...nativeOnly]), "native surface must equal PANEL_COMMANDS");
  });
});
