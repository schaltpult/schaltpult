// Per-agent protocol selection. Kept in a Node-free module so
// browser/webview bundles that read agent definitions do not pull in spawn.ts
// (which owns child_process). `auto` is resolved by `protocol/negotiate.ts`.

export type AgentProtocol = "v1" | "v2" | "auto";

export function isAgentProtocol(value: unknown): value is AgentProtocol {
  return value === "v1" || value === "v2" || value === "auto";
}

/** The concrete ACP version a connection speaks. */
export type ProtocolVersion = 1 | 2;

/** The outcome of negotiation: the selected version and whether a v2 probe
 * fell back to v1. Shared by `protocol/negotiate.ts` and the presentation
 * label, so neither imports the other. */
export type NegotiatedProtocol = {
  version: ProtocolVersion;
  fellBackFromV2: boolean;
};
