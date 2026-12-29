// Shared paths and definition builder for the fixture agents the real-server
// and browser suites launch. Each agent has one role:
// - INSTALLED_SMOKE_AGENT: general installed-style agent (permissions, forms, launch)
// - RECEIPT_SMOKE_AGENT: receipts/queue/failed-work agent (refuse, close, release markers)
// - HISTORY_AGENT: history/discovery listing, load and resume
// - UPLOAD_SMOKE_AGENT: attachment upload agent
// - SUBAGENT_SMOKE_AGENT: agent that announces nested children

import { join } from "node:path";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";

const script = (path: string): string => join(process.cwd(), path);

export const INSTALLED_SMOKE_AGENT = script("test/support/installedSmokeAgent.ts");
/** Alias kept for suites that predate the explicit INSTALLED name. */
export const SMOKE_AGENT = INSTALLED_SMOKE_AGENT;
export const RECEIPT_SMOKE_AGENT = script("test/browser/webapp/support/receiptSmokeAgent.ts");
export const HISTORY_AGENT = script("test/support/historyAgent.ts");
export const UPLOAD_SMOKE_AGENT = script("test/browser/webapp/support/uploadSmokeAgent.ts");
export const SUBAGENT_SMOKE_AGENT = script("test/browser/webapp/support/subagentSmokeAgent.ts");

export type SmokeAgentDefinitionOptions = {
  /** Agent script; defaults to INSTALLED_SMOKE_AGENT. */
  script?: string;
  /** Complete argv after the node binary; defaults to `[script]`. */
  args?: string[];
  displayName?: string;
  env?: Record<string, string>;
  /** Additional definition fields (e.g. hiddenOptions). */
  extra?: Partial<AgentDefinition>;
};

/** A fixture agent definition launched with this process's Node binary. */
export function smokeAgentDefinition(options: SmokeAgentDefinitionOptions = {}): AgentDefinition {
  return {
    command: process.execPath,
    args: options.args ?? [options.script ?? INSTALLED_SMOKE_AGENT],
    ...(options.displayName === undefined ? {} : { displayName: options.displayName }),
    ...(options.env === undefined ? {} : { env: options.env }),
    ...(options.extra ?? {}),
  };
}
