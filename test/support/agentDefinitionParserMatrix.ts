// D-7 characterisation matrix: one input table, each agent-definition caller's
// exact observable outcome. The golden file is generated from the pre-split
// functions; the migration must reproduce it byte for byte (key order included).

import type {
  AgentManagementEnvironment,
  AgentManagementRepository,
  AgentManagementView,
} from "../../src/vscode/agentManagementController.js";
import { createAgentManagementController } from "../../src/vscode/agentManagementController.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";
import { agentDefinitionToManagementForm } from "../../src/discovery/agentConfig.js";
import { getCatalog } from "../../src/discovery/catalog.js";
import { validateAgentDefinitionEntry } from "../../src/server/agentDefinitionStoreSupport.js";
import { noopLog } from "../../src/util/log.js";
import { createRecordingLog } from "./recordingLog.js";

export type ParserCaller = "catalog" | "management" | "store" | "controller";
export type ParserRow = { id: string; input: unknown };

export const PARSER_CALLERS: readonly ParserCaller[] = [
  "catalog",
  "management",
  "store",
  "controller",
];

const FAULT_VALUES: Record<string, Record<string, unknown>> = {
  command: { command: 1 },
  args: { args: "not-an-array" },
  env: { env: 5 },
  displayName: { displayName: 1 },
  protocol: { protocol: "v9" },
};

function pairRows(): ParserRow[] {
  const fields = Object.keys(FAULT_VALUES);
  const rows: ParserRow[] = [];
  for (let i = 0; i < fields.length; i++) {
    for (let j = i + 1; j < fields.length; j++) {
      const a = fields[i];
      const b = fields[j];
      rows.push({ id: `faults ${a}+${b}`, input: { ...FAULT_VALUES[a], ...FAULT_VALUES[b] } });
      rows.push({ id: `faults ${b}+${a}`, input: { ...FAULT_VALUES[b], ...FAULT_VALUES[a] } });
    }
  }
  return rows;
}

export const PARSER_ROWS: readonly ParserRow[] = [
  // command
  { id: "valid minimal", input: { command: "c" } },
  {
    id: "valid full",
    input: { command: "c", args: ["--a"], env: { A: "1" }, displayName: "D", protocol: "v2" },
  },
  { id: "command missing", input: { args: ["a"] } },
  { id: "command empty", input: { command: "" } },
  { id: "command non-string", input: { command: 1 } },
  // non-object entries
  { id: "entry string", input: "not-an-object" },
  { id: "entry null", input: null },
  { id: "entry array", input: ["nope"] },
  { id: "entry number", input: 42 },
  // args
  { id: "args empty", input: { command: "c", args: [] } },
  { id: "args strings", input: { command: "c", args: ["a"] } },
  { id: "args number element", input: { command: "c", args: [1] } },
  { id: "args null element", input: { command: "c", args: ["a", null] } },
  { id: "args string", input: { command: "c", args: "a" } },
  { id: "args null", input: { command: "c", args: null } },
  // env
  { id: "env empty", input: { command: "c", env: {} } },
  { id: "env string values", input: { command: "c", env: { A: "1" } } },
  { id: "env number value", input: { command: "c", env: { A: 1 } } },
  { id: "env array", input: { command: "c", env: [] } },
  { id: "env null", input: { command: "c", env: null } },
  { id: "env string", input: { command: "c", env: "x" } },
  // displayName
  { id: "displayName string", input: { command: "c", displayName: "D" } },
  { id: "displayName empty", input: { command: "c", displayName: "" } },
  { id: "displayName number", input: { command: "c", displayName: 1 } },
  { id: "displayName null", input: { command: "c", displayName: null } },
  // protocol
  { id: "protocol v1", input: { command: "c", protocol: "v1" } },
  { id: "protocol v2", input: { command: "c", protocol: "v2" } },
  { id: "protocol auto", input: { command: "c", protocol: "auto" } },
  { id: "protocol v3", input: { command: "c", protocol: "v3" } },
  { id: "protocol number", input: { command: "c", protocol: 1 } },
  { id: "protocol null", input: { command: "c", protocol: null } },
  // unknown keys, including prototype-shaped names as own data keys
  { id: "unknown keys", input: { command: "c", extra: 1, nested: { a: 1 } } },
  {
    id: "own __proto__ unknown key",
    input: JSON.parse('{"command":"c","__proto__":{"command":"evil"}}') as unknown,
  },
  { id: "constructor unknown key", input: { command: "c", constructor: { command: "evil" } } },
  {
    id: "only own __proto__ key",
    input: JSON.parse('{"__proto__":{"command":"evil"}}') as unknown,
  },
  // several faults at once: every field pair in both insertion orders
  ...pairRows(),
  // env's value-kind fault has a second diagnostic; pin it against args
  { id: "faults env-values+args", input: { command: "c", env: { A: 1 }, args: [1] } },
  { id: "faults args+env-values", input: { command: "c", args: [1], env: { A: 1 } } },
  { id: "faults all", input: { command: 1, args: "a", env: 5, displayName: 1, protocol: "v9" } },
  {
    id: "faults all command missing",
    input: { args: "a", env: 5, displayName: 1, protocol: "v9" },
  },
];

/** undefined survives encoding so a caller outcome cannot silently lose a key. */
function encode(value: unknown): unknown {
  if (value === undefined) return { $undefined: true };
  if (Array.isArray(value)) return Array.from(value, encode);
  if (typeof value === "object" && value !== null) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) out[key] = encode((value as Record<string, unknown>)[key]);
    return out;
  }
  return value;
}

function capture(fn: () => unknown): string {
  try {
    return JSON.stringify(encode(fn()));
  } catch (error) {
    return JSON.stringify({
      threw: error instanceof Error ? error.constructor.name : String(error),
    });
  }
}

function catalogOutcome(input: unknown): unknown {
  const recording = createRecordingLog();
  const catalog = getCatalog({ agents: { x: input } }, recording.log);
  return { catalog, logs: recording.lines() };
}

/** The edit-prefill path, through the real controller and its narrow ports. */
function controllerOutcome(input: unknown): unknown {
  const formCalls: unknown[] = [];
  const infos: Array<{ code: string; params?: unknown }> = [];
  const noop = (): void => {};
  const repo: AgentManagementRepository = {};
  const env: AgentManagementEnvironment = {
    catalogEntry: (name) => ({ name, agentDefinition: input as AgentDefinition }),
    catalogHasName: () => false,
    liveChatsOf: () => 0,
    teardownAgentChats: async () => ({ closedIds: [], failedIds: [], shownChatId: "" }),
    confirm: async () => false,
    panelVisible: () => true,
    event: noop,
    info: ((code: string, params?: unknown) => {
      infos.push({ code, params });
    }) as unknown as import("../../src/messages/catalog.js").CommandNotice,
  };
  const view: AgentManagementView = {
    openFormView: (prefill, exactArgs, editing) => {
      formCalls.push({ prefill, exactArgs, editing });
    },
    repushFormErrors: noop,
    repushOverrideConfirm: noop,
    beginTransitioning: () => 0,
    currentEpoch: () => 0,
    repushWriteError: noop,
    showWelcome: noop,
    refreshWelcome: noop,
    afterRemoval: noop,
    notify: noop,
    log: noopLog,
  };
  createAgentManagementController(repo, env, view).editAgent("x");
  return { formCalls, infos };
}

const OUTCOMES: Record<ParserCaller, (input: unknown) => string> = {
  catalog: (input) => capture(() => catalogOutcome(input)),
  management: (input) => capture(() => agentDefinitionToManagementForm(input)),
  store: (input) => capture(() => validateAgentDefinitionEntry("x", input)),
  controller: (input) => capture(() => controllerOutcome(input)),
};

/** One row's outcome: the encoded JSON text, key order and omitted keys pinned. */
export function outcomeOf(caller: ParserCaller, input: unknown): string {
  return OUTCOMES[caller](input);
}

export function collectOutcomes(): Record<ParserCaller, Record<string, string>> {
  const out = {} as Record<ParserCaller, Record<string, string>>;
  for (const caller of PARSER_CALLERS) {
    out[caller] = {};
    for (const row of PARSER_ROWS) out[caller][row.id] = outcomeOf(caller, row.input);
  }
  return out;
}
