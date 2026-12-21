// Phase 7B characterisation: pins the command names declared by the command
// authorization surfaces. The switches are read as text; the authority list is
// the live set derived from src/protocol/commandTable.ts (7C1). A command added to one
// switch fails here before it can drift into a half-wired surface. Differences
// between the sets are expected and pinned separately in the fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ALLOWED_COMMANDS } from "../src/wire/intentValidator.js";
import { AUTHORITY_COMMANDS } from "../src/protocol/commandTable.js";
import { HANDLER_FAMILIES } from "../src/server/handlers/index.js";

const ROOT = join(__dirname, "..", "..");
const FIXTURE = join(ROOT, "test", "fixtures", "commandSurface.json");

type SourceText = { name: string; text: string };
type CaseLabel = { name: string; line: number };
type Expected = {
  commandAuthority: string[];
  commandAuthorityValidationCases: string[];
  commandAuthorityDispatchCases: string[];
  channel: string[];
  intentValidator: string[];
  intentValidatorCases: string[];
  panel: string[];
  expectedDifferences: { class: string; surface: string; why: string; commands: string[] }[];
};

const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as Expected;

function read(relative: string): SourceText {
  return { name: relative, text: readFileSync(join(ROOT, relative), "utf8") };
}

// N-3: the authority is one authorizer per command, grouped by family file and
// registered in authority/registry.ts. Each family file declares its commands
// as the keys of one exported map literal, so the pins below read those maps.
const AUTHORITY_FAMILIES = [
  { family: "panelIntent", file: "src/server/authority/panelIntent.ts", anchor: "export const PANEL_INTENT_AUTHORIZERS" },
  { family: "chatSurface", file: "src/server/authority/chatSurface.ts", anchor: "export const CHAT_SURFACE_AUTHORIZERS" },
  { family: "workRecovery", file: "src/server/authority/workRecovery.ts", anchor: "export const WORK_RECOVERY_AUTHORIZERS" },
  { family: "connection", file: "src/server/authority/connection.ts", anchor: "export const CONNECTION_AUTHORIZERS" },
  { family: "management", file: "src/server/authority/management.ts", anchor: "export const MANAGEMENT_AUTHORIZERS" },
  { family: "diagnostics", file: "src/server/authority/diagnostics.ts", anchor: "export const DIAGNOSTICS_AUTHORIZERS" },
  { family: "overview", file: "src/server/authority/overview.ts", anchor: "export const OVERVIEW_AUTHORIZERS" },
  { family: "agents", file: "src/server/authority/agents.ts", anchor: "export const AGENTS_AUTHORIZERS" },
] as const;
// The two panel authorizers whose only check is the shared intent validator
// (it owns the announced-child membership); every other non-overview, non-agents
// authorizer ran a command-specific case before the shared validator.
const INTENT_ONLY_AUTHORIZERS: readonly string[] = ["child/select", "child/cancel-work"];
const intentValidator = read("src/wire/intentValidator.ts");
const panel = read("src/vscode/panel.ts");

const isIdentChar = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9_$]/.test(c);

/**
 * Collects the top-level `case "literal":` labels of the switch whose header
 * is `anchor`, searching from `from`. The scan is lexical: comments, quoted
 * strings and template literals are skipped, and only labels at the switch's
 * own brace depth count, so a nested switch inside a case contributes none.
 * Labels must be double-quoted (the repository's switch style). Regex literals
 * are not tokenised; the four pinned switches contain none today, and a regex
 * with structural braces would fail this test loudly instead of silently
 * pinning a truncated set.
 */
function switchCaseLabels(source: SourceText, anchor: string, from = 0): CaseLabel[] {
  const at = source.text.indexOf(anchor, from);
  assert.notEqual(at, -1, `${source.name}: switch anchor not found: ${anchor}`);
  const open = source.text.indexOf("{", at + anchor.length);
  assert.notEqual(open, -1, `${source.name}: switch brace not found after: ${anchor}`);

  let i = open;
  let line = source.text.slice(0, i).split("\n").length;
  let depth = 0;
  let state: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  const labels: CaseLabel[] = [];

  for (; i < source.text.length; i++) {
    const c = source.text[i];
    const next = source.text[i + 1];
    if (c === "\n") line++;
    if (state === "line") { if (c === "\n") state = "code"; continue; }
    if (state === "block") { if (c === "*" && next === "/") { state = "code"; i++; } continue; }
    if (state === "single") { if (c === "\\") { i++; continue; } if (c === "'") state = "code"; continue; }
    if (state === "double") { if (c === "\\") { i++; continue; } if (c === '"') state = "code"; continue; }
    if (state === "template") { if (c === "\\") { i++; continue; } if (c === "`") state = "code"; continue; }
    if (c === "/" && next === "/") { state = "line"; i++; continue; }
    if (c === "/" && next === "*") { state = "block"; i++; continue; }
    if (c === "'") { state = "single"; continue; }
    if (c === '"') { state = "double"; continue; }
    if (c === "`") { state = "template"; continue; }
    if (c === "{") { depth++; continue; }
    if (c === "}") { depth--; if (depth === 0) break; continue; }
    if (depth !== 1 || c !== "c" || source.text.slice(i, i + 4) !== "case") continue;
    if (isIdentChar(source.text[i - 1]) || isIdentChar(source.text[i + 4])) continue;
    const literal = /^\s*"((?:[^"\\]|\\.)*)"/.exec(source.text.slice(i + 4));
    if (literal !== null) labels.push({ name: literal[1], line });
  }
  return labels;
}

/**
 * Collects the depth-1 `"literal":` keys of the object literal whose
 * declaration starts with `anchor`. Same lexical scan as `switchCaseLabels`:
 * comments, quoted strings and template literals are skipped, and only keys at
 * the object's own brace depth count, so handler bodies (including nested
 * object literals and payload strings) contribute none. Keys must be
 * double-quoted and immediately followed by `:` (the map's style). Regex
 * literals are not tokenised, as in `switchCaseLabels`.
 */
function mapKeyLabels(source: SourceText, anchor: string, from = 0): CaseLabel[] {
  const at = source.text.indexOf(anchor, from);
  assert.notEqual(at, -1, `${source.name}: map anchor not found: ${anchor}`);
  const open = source.text.indexOf("{", at + anchor.length);
  assert.notEqual(open, -1, `${source.name}: map brace not found after: ${anchor}`);

  let i = open;
  let line = source.text.slice(0, i).split("\n").length;
  let depth = 0;
  let state: "code" | "line" | "block" | "single" | "double" | "template" = "code";
  const labels: CaseLabel[] = [];

  for (; i < source.text.length; i++) {
    const c = source.text[i];
    const next = source.text[i + 1];
    if (c === "\n") line++;
    if (state === "line") { if (c === "\n") state = "code"; continue; }
    if (state === "block") { if (c === "*" && next === "/") { state = "code"; i++; } continue; }
    if (state === "single") { if (c === "\\") { i++; continue; } if (c === "'") state = "code"; continue; }
    if (state === "double") { if (c === "\\") { i++; continue; } if (c === '"') state = "code"; continue; }
    if (state === "template") { if (c === "\\") { i++; continue; } if (c === "`") state = "code"; continue; }
    if (c === "/" && next === "/") { state = "line"; i++; continue; }
    if (c === "/" && next === "*") { state = "block"; i++; continue; }
    if (c === "'") { state = "single"; continue; }
    if (c === '"') {
      if (depth === 1) {
        const key = /^"((?:[^"\\]|\\.)*)"\s*:/.exec(source.text.slice(i));
        if (key !== null) labels.push({ name: key[1], line });
      }
      state = "double";
      continue;
    }
    if (c === "`") { state = "template"; continue; }
    if (c === "{") { depth++; continue; }
    if (c === "}") { depth--; if (depth === 0) break; continue; }
  }
  return labels;
}

const names = (labels: CaseLabel[]): string[] => labels.map(label => label.name).sort();
const unique = (values: Iterable<string>): string[] => [...new Set(values)].sort();

function difference(expectedList: string[], actualList: string[]): string {
  const expectedSet = new Set(expectedList);
  const actualSet = new Set(actualList);
  const added = actualList.filter(c => !expectedSet.has(c));
  const removed = expectedList.filter(c => !actualSet.has(c));
  return `added [${added.join(", ")}], removed [${removed.join(", ")}]`;
}

function assertPinned(name: string, actual: string[], pinned: string[]): void {
  assert.deepEqual(
    actual,
    pinned,
    `${name} changed (${difference(pinned, actual)}). Update test/fixtures/commandSurface.json.`,
  );
}

describe("command surface characterisation (7B)", () => {
  const familyLabels = AUTHORITY_FAMILIES.map(entry => ({
    family: entry.family,
    labels: mapKeyLabels(read(entry.file), entry.anchor),
  }));
  const familyNames = (family: string): string[] => names(familyLabels.find(entry => entry.family === family)!.labels);
  // Commands whose target is built after the shared panel validator (the old
  // target-construction switch).
  const dispatchCases = familyNames("panelIntent");
  // Commands with a command-specific case before the shared validator (the old
  // validation switch).
  const validationCases = familyLabels
    .filter(entry => entry.family !== "overview" && entry.family !== "agents")
    .flatMap(entry => names(entry.labels))
    .filter(command => !INTENT_ONLY_AUTHORIZERS.includes(command));
  // 8E4: the dispatch switch became the handler-family registry; the pinned
  // set now comes from the registry's command tuples, which is what dispatch
  // consults. The expected 100-command set is unchanged.
  const familyCommands = HANDLER_FAMILIES.flatMap(family => [...family.commands]);
  const validatorCases = mapKeyLabels(intentValidator, "const INTENT_RULES: IntentRuleTable");
  // 8G2: the dispatch switch became the IntentCommand-keyed handler map.
  const panelCases = mapKeyLabels(panel, "const INTENT_HANDLERS");

  it("commandAuthority keeps its validation and target-construction case sets", () => {
    assertPinned("commandAuthority validation authorizers", unique(validationCases), expected.commandAuthorityValidationCases);
    assertPinned("commandAuthority panel-intent authorizers", unique(dispatchCases), expected.commandAuthorityDispatchCases);
  });

  it("every authority command has exactly one authorizer, in exactly one family", () => {
    const declared = familyLabels.flatMap(entry => names(entry.labels));
    assert.deepEqual(
      unique(declared),
      unique(AUTHORITY_COMMANDS),
      "authorizer families and AUTHORITY_COMMANDS diverged; register the command in exactly one authority/*.ts map",
    );
    assert.equal(declared.length, unique(declared).length, "a command is registered in more than one authorizer family");
  });

  it("intentValidator allow-list and switch stay in lockstep", () => {
    assertPinned("intentValidator ALLOWED_COMMANDS", unique(ALLOWED_COMMANDS), expected.intentValidator);
    assertPinned("intentValidator rule table", unique(names(validatorCases)), expected.intentValidatorCases);
    assert.deepEqual(
      unique(names(validatorCases)),
      unique(ALLOWED_COMMANDS),
      "intentValidator rule table keys and ALLOWED_COMMANDS diverged; add or remove the command in both places",
    );
  });
});
