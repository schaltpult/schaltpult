// Extracted from ./commandTable.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Phase 7C1: facts of the command table itself. The authority behaviour is
// pinned by test/commandTableEquality.test.ts and the commandAuthority suites;
// this file pins the table's shape, derivations and surface partition.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { AUTHORITY_COMMAND_NAMES, COMMAND_TABLE, NATIVE_ONLY_COMMANDS, type TargetKind } from "../src/protocol/commandTable.js";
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

const TARGET_KINDS: readonly TargetKind[] = [
  "project",
  "connection",
  "consent",
  "chat",
  "turn",
  "answer",
  "elicitation",
  "stopped-work",
  "configuration",
  "settings",
  "traffic",
  "report",
  "diagnostics",
  "auth",
  "read",
  "duplicate",
  "clone",
  "resync",
  "receipt",
  "failed-work",
  "files",
];

const sorted = (values: Iterable<string>): string[] => [...values].sort();
const commandsWithSurface = (surface: "browser" | "both"): string[] =>
  AUTHORITY_COMMAND_NAMES.filter(name => COMMAND_TABLE[name].surface === surface).sort();

describe("command table shape (7C1)", () => {

  it("uses known target kinds and exercises every one", () => {
    const known = new Set(TARGET_KINDS);
    const used = new Set<string>();
    for (const name of AUTHORITY_COMMAND_NAMES) {
      const target = COMMAND_TABLE[name].target;
      assert.ok(known.has(target), `${name} has unknown target kind ${target}`);
      used.add(target);
    }
    for (const kind of TARGET_KINDS) assert.ok(used.has(kind), `target kind ${kind} is never used`);
  });
});

describe("command table surface partition (7C1)", () => {
  const browserOnly = commandsWithSurface("browser");
  const both = commandsWithSurface("both");
  const nativeOnly = sorted(Object.keys(NATIVE_ONLY_COMMANDS));
  const native = sorted([...both, ...nativeOnly]);

  it("splits the 102 authority commands 61 browser-only / 41 shared", () => {
    const fixtureBrowserOnly = surfaceFixture.expectedDifferences.find(entry => entry.surface === "browser-only");
    const fixtureNativeOnly = surfaceFixture.expectedDifferences.find(entry => entry.surface === "native-only");
    assert.notEqual(fixtureBrowserOnly, undefined);
    assert.notEqual(fixtureNativeOnly, undefined);
    assert.equal(browserOnly.length, 61);
    assert.equal(both.length, 41);
    assert.equal(browserOnly.length, fixtureBrowserOnly!.commands.length);
    assert.equal(nativeOnly.length, 18);
    assert.equal(nativeOnly.length, fixtureNativeOnly!.commands.length);
    assert.deepEqual(browserOnly, [...fixtureBrowserOnly!.commands].sort());
    assert.deepEqual(nativeOnly, [...fixtureNativeOnly!.commands].sort());
  });
});
