// The host-composed auth card DTO. The standalone
// browser never advertises or executes terminal authentication,
// so terminal methods become truthful manual guidance: the configured
// executable, the literal agent definition + method argv, the absolute cwd, and only the
// agent definition + method env overlays. The renderer displays and copies these inert
// literals; it never composes, shell-quotes or executes them.

import type { AuthMethodView } from "../connection/initializeTypes.js";
import type {
  AuthCardMessage,
  AuthManualEnvView,
  AuthManualMethodView,
} from "../wire/protocol.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { StandaloneAuthDescription } from "./standaloneAuth.js";
import { authMethodsView } from "../wire/authMethodsView.js";

/** Host inputs for the manual block. `agentDefinition()` is the ACTIVE launch agent definition
 * (never the stale captured one); `cwd` is the chat's absolute directory. */
export type AuthCardChat = {
  agentDefinition(): AgentDefinition;
  /** The chat's absolute working directory ("" when the host has none). */
  cwd: string;
};

/** POSIX single-quote: wrap, close-escape-reopen an inner quote, and render an
 * empty value as `''`. The block is POSIX syntax — the card never claims it is
 * shell-agnostic. */
function quote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

/** POSIX name for `export NAME=…`: an env name is interpolated unquoted into
 * the copy-and-run block, so an agent-supplied name that is not an identifier
 * makes the whole block uncomposable. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Effective overlays in stable order: agent definition entries in their declared order
 * (an overridden entry stays in place with source "method"), then method-only
 * entries. Only these overlays — never the shell environment or PATH. */
function mergeOverlays(
  agentDefinition: Record<string, string> | undefined,
  method: Record<string, string> | undefined,
): AuthManualEnvView[] {
  const merged = new Map<string, AuthManualEnvView>();
  for (const [name, value] of Object.entries(agentDefinition ?? {})) {
    merged.set(name, { name, value, source: "agentDefinition" });
  }
  for (const [name, value] of Object.entries(method ?? {})) {
    merged.set(name, { name, value, source: "method" });
  }
  return [...merged.values()];
}

/** One deterministic block: cd, one export per effective overlay, then the
 * quoted executable and each quoted literal arg. */
function composeCopyText(
  cwd: string,
  env: readonly AuthManualEnvView[],
  executable: string,
  args: readonly string[],
): string {
  const lines = [`cd ${quote(cwd)}`];
  for (const entry of env) lines.push(`export ${entry.name}=${quote(entry.value)}`);
  lines.push([executable, ...args].map(quote).join(" "));
  return lines.join("\n");
}

function manualMethod(method: AuthMethodView, chat: AuthCardChat): AuthManualMethodView {
  const base: AuthManualMethodView = {
    id: method.id,
    name: method.name,
    ...(method.description !== undefined ? { description: method.description } : {}),
  };
  const agentDefinition = chat.agentDefinition();
  // No truthful block without a launch agent definition and an absolute cwd: keep the
  // method entry, omit the executable/args/cwd/env/copyText block entirely.
  if (agentDefinition.command.length === 0 || chat.cwd.length === 0) return base;
  const env = mergeOverlays(agentDefinition.env, method.env);
  const args = [...(agentDefinition.args ?? []), ...(method.args ?? [])];
  // An env name that cannot be exported safely means there is no truthful
  // runnable block; keep the inert guidance and omit copyText entirely.
  const composable = env.every((entry) => ENV_NAME.test(entry.name));
  return {
    ...base,
    executable: agentDefinition.command,
    args,
    cwd: chat.cwd,
    env,
    ...(composable ? { copyText: composeCopyText(chat.cwd, env, agentDefinition.command, args) } : {}),
  };
}

/** Pure DTO builder: agent methods are the only selectable/executable path,
 * terminal methods are manual guidance, and retention is read from the live
 * projection the flow just recomputed. */
export function buildAuthCard(
  chatId: string,
  flow: StandaloneAuthDescription | undefined,
  chat: AuthCardChat,
): AuthCardMessage {
  if (flow === undefined) return { t: "auth", chatId, state: "none", methods: [] };
  const methods = authMethodsView(flow.methods);
  const manualMethods = flow.terminalMethods.map((method) => manualMethod(method, chat));
  return {
    t: "auth",
    chatId,
    state: flow.state,
    methods,
    ...(manualMethods.length > 0 ? { manualMethods } : {}),
    retainedEstablishment: flow.retainedEstablishment,
    ...(flow.failure !== undefined ? { failure: flow.failure } : {}),
  };
}
