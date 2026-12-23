// Phase 7C1: facts of the command table itself. The authority behaviour is
// pinned by test/commandTableEquality.test.ts and the commandAuthority suites;
// this file pins the table's shape, derivations and surface partition.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTHORITY_COMMAND_NAMES,
  AUTHORITY_COMMANDS,
  CHILD_OWNED_AUTHORITY_COMMANDS,
  CHILD_PERMITTED_COMMANDS,
  CLAIM_VS_BOUND_CARVE_OUTS,
  COMMAND_TABLE,
  CONNECTION_LEVEL_COMMANDS,
  NATIVE_ONLY_COMMANDS,
  OVERVIEW_AUTHORITY_COMMANDS,
  commandSpecOf,
  isProjectOptional,
  type TargetKind,
} from "../src/protocol/commandTable.js";
import { PANEL_COMMANDS } from "../src/protocol/intentSurface.js";
import { CHILD_PERMITTED_OPERATIONS } from "../src/subagents/restrictedActions.js";
import type { CommandTarget } from "../src/server/authority/types.js";

const ROOT = join(__dirname, "..", "..");
const SURFACE_FIXTURE = join(ROOT, "test", "fixtures", "commandSurface.json");

type SurfaceFixture = {
  expectedDifferences: { surface: string; commands: string[] }[];
};

const surfaceFixture = JSON.parse(readFileSync(SURFACE_FIXTURE, "utf8")) as SurfaceFixture;

// The table's target kind union must be exactly the authorizer's typed target
// kinds; a new CommandTarget branch without a table kind is a compile error.
type TargetKindsMatch = [TargetKind] extends [CommandTarget["kind"]]
  ? [CommandTarget["kind"]] extends [TargetKind]
    ? true
    : never
  : never;
const targetKindsMatch: TargetKindsMatch = true;
void targetKindsMatch;

const sorted = (values: Iterable<string>): string[] => [...values].sort();
const commandsWithSurface = (surface: "browser" | "both"): string[] =>
  AUTHORITY_COMMAND_NAMES.filter(name => COMMAND_TABLE[name].surface === surface).sort();

describe("command table shape (7C1)", () => {
  it("declares exactly the authority commands, once each", () => {
    assert.equal(AUTHORITY_COMMAND_NAMES.length, 114);
    assert.equal(new Set(AUTHORITY_COMMAND_NAMES).size, 114);
    assert.deepEqual(sorted(AUTHORITY_COMMAND_NAMES), sorted(AUTHORITY_COMMANDS));
    for (const name of AUTHORITY_COMMAND_NAMES) {
      assert.equal(commandSpecOf(name)?.target, COMMAND_TABLE[name].target);
    }
    assert.equal(commandSpecOf("chat/unknown"), undefined);
    assert.equal(commandSpecOf("__proto__"), undefined);
  });

  it("keeps claim-vs-bound carve-outs to project-optional or connection-level read routes", () => {
    for (const name of AUTHORITY_COMMAND_NAMES) {
      const spec = commandSpecOf(name)!;
      if (spec.claimVsBound !== true) continue;
      assert.ok(
        spec.project.kind === "optional" || spec.project.kind === "connection-level",
        `${name} answers its own claim refusal without a project-optional route`,
      );
    }
  });

  it("derives each child set exactly once, with no overlap", () => {
    const permitted = new Set(CHILD_PERMITTED_COMMANDS);
    const owned = new Set(CHILD_OWNED_AUTHORITY_COMMANDS);
    const overview = new Set(OVERVIEW_AUTHORITY_COMMANDS);
    for (const name of [...permitted]) assert.equal(owned.has(name), false, `${name} is both permitted and owned`);
    for (const name of [...overview]) {
      assert.equal(permitted.has(name), false, `${name} is both overview and permitted`);
      assert.equal(owned.has(name), false, `${name} is both overview and owned`);
    }
    assert.deepEqual(sorted(CHILD_PERMITTED_OPERATIONS), sorted(permitted));
    assert.equal(permitted.size, 4);
    assert.equal(owned.size, 8);
    assert.equal(overview.size, 13);
  });

  it("derives each set from its own table predicate", () => {
    const expect = (predicate: (name: string) => boolean): string[] =>
      AUTHORITY_COMMAND_NAMES.filter(predicate).sort();
    assert.deepEqual(sorted(CONNECTION_LEVEL_COMMANDS), expect(n => commandSpecOf(n)!.project.kind === "connection-level"));
    assert.deepEqual(sorted(CLAIM_VS_BOUND_CARVE_OUTS), expect(n => commandSpecOf(n)!.claimVsBound === true));
    assert.deepEqual(sorted(CHILD_OWNED_AUTHORITY_COMMANDS), expect(n => commandSpecOf(n)!.child === "authority-owned"));
    assert.deepEqual(sorted(OVERVIEW_AUTHORITY_COMMANDS), expect(n => commandSpecOf(n)!.child === "overview"));
    assert.deepEqual(sorted(CHILD_PERMITTED_COMMANDS), expect(n => commandSpecOf(n)!.child === "permitted"));
    for (const set of [CONNECTION_LEVEL_COMMANDS, CLAIM_VS_BOUND_CARVE_OUTS, CHILD_OWNED_AUTHORITY_COMMANDS, OVERVIEW_AUTHORITY_COMMANDS, CHILD_PERMITTED_COMMANDS]) {
      for (const name of set) assert.ok(AUTHORITY_COMMANDS.has(name), `${name} is derived outside the authority set`);
    }
  });

  it("gives every project rule exactly its project-optional answer", () => {
    for (const name of AUTHORITY_COMMAND_NAMES) {
      const rule = COMMAND_TABLE[name].project;
      for (const scope of [undefined, "global", "project"] as const) {
        const expected = rule.kind === "optional"
          || (rule.kind === "optional-when-scope" && scope === rule.scope);
        assert.equal(isProjectOptional(name, scope), expected, `${name} scope=${String(scope)}`);
      }
    }
    assert.equal(isProjectOptional("not/a-command", "global"), false);
    assert.equal(isProjectOptional("agent-form/back", undefined), false);
  });
});

describe("command table surface partition (7C1)", () => {
  const browserOnly = commandsWithSurface("browser");
  const both = commandsWithSurface("both");
  const nativeOnly = sorted(Object.keys(NATIVE_ONLY_COMMANDS));
  const native = sorted([...both, ...nativeOnly]);

  it("reproduces PANEL_COMMANDS as shared + native-only", () => {
    assert.deepEqual(native, [...PANEL_COMMANDS].sort());
    for (const name of nativeOnly) assert.equal(commandSpecOf(name), undefined, `${name} must not be an authority command`);
    for (const name of both) assert.ok(PANEL_COMMANDS.includes(name as (typeof PANEL_COMMANDS)[number]), `${name} is marked both but absent from PANEL_COMMANDS`);
  });
});
