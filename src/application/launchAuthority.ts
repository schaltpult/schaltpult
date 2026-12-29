// The one launch authority: whether the current effective catalog and the
// consent store allow launching (or reconnecting to) an agent. Host-neutral;
// both the command layer and the chat service consult this gate.

import { entryFor, type CatalogEntry } from "../discovery/catalog.js";
import type { ConsentStore } from "../discovery/consent.js";
import { missingAgentDefinitionReconnectMessage } from "../messages/missingAgentDefinition.js";

export type LaunchTarget =
  | { kind: "unknown-agent" }
  /** The current definition has no consent grant: the host shows the consent card. */
  | { kind: "consent-required"; entry: CatalogEntry }
  | { kind: "granted"; entry: CatalogEntry };

export type ReconnectRefusalReason = "unknown-chat" | "missing-agent-definition" | "consent-required";

export type ReconnectRefusal = {
  reason: ReconnectRefusalReason;
  /** The sentence both hosts show when a restart/reconnect is refused. */
  message: string;
  /** For `consent-required`: the current effective definition to consent to. */
  entry?: CatalogEntry;
};

/** The current effective definition for an agent name, nothing more. */
export function launchEntryOf(
  catalog: readonly CatalogEntry[],
  agentName: string,
): CatalogEntry | undefined {
  return entryFor(catalog, agentName);
}

/** The single catalog + consent gate for a launch. */
export function resolveLaunchTarget(
  catalog: readonly CatalogEntry[],
  consent: Pick<ConsentStore, "has">,
  agentName: string,
): LaunchTarget {
  const entry = launchEntryOf(catalog, agentName);
  if (entry === undefined) return { kind: "unknown-agent" };
  return consent.has(entry.name, entry.agentDefinition)
    ? { kind: "granted", entry }
    : { kind: "consent-required", entry };
}

const NO_CONSENT: Pick<ConsentStore, "has"> = { has: () => false };

function reconnectConsentMessage(agentName: string): string {
  return `Reconnect refused: the current agent definition for "${agentName}" has not been consented. Launch it again to review the command and grant consent.`;
}

/** Why a reconnect cannot launch; undefined when the launch authority grants it.
 * An absent agent name is the unknown-chat case, so callers with no registry
 * entry share the same sentence. */
export function reconnectRefusalOf(
  chatId: string,
  agentName: string | undefined,
  catalog: readonly CatalogEntry[] = [],
  consent: Pick<ConsentStore, "has"> = NO_CONSENT,
): ReconnectRefusal | undefined {
  if (agentName === undefined) {
    return { reason: "unknown-chat", message: `Reconnect refused: chat ${chatId} is no longer live.` };
  }
  const target = resolveLaunchTarget(catalog, consent, agentName);
  switch (target.kind) {
    case "unknown-agent":
      return { reason: "missing-agent-definition", message: missingAgentDefinitionReconnectMessage(agentName) };
    case "consent-required":
      return { reason: "consent-required", message: reconnectConsentMessage(agentName), entry: target.entry };
    case "granted":
      return undefined;
  }
}
