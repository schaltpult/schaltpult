// The consent view frame, built once for both hosts. Pure: no DOM, no vscode,
// no server imports. `envKeys` lists the definition's env names, sorted, never
// its values.

import type { HostMessage } from "../wire/protocol.js";
import { CONSENT_LOCAL_CODE_WARNING, CONSENT_NPX_NOTE } from "../discovery/consent.js";
import type { ConsentLaunchTuple } from "../storage/consentIdentity.js";

export type ConsentViewFrame = Extract<HostMessage, { t: "view"; view: "consent" }>;

export type ConsentViewInput = {
  chatId: string;
  agentName: string;
  /** Host-resolved display name: the server prefers the live catalog entry, the panel its entry. */
  displayName: string;
  /** The definition being consented to (the pending identity, not the live catalog tuple). */
  agentDefinition: ConsentLaunchTuple;
  /** Standalone only: the canonical project directory the launch will use. */
  cwd?: string;
};

export function consentViewFrame(input: ConsentViewInput): ConsentViewFrame {
  const { agentDefinition } = input;
  return {
    t: "view",
    view: "consent",
    chatId: input.chatId,
    agentName: input.agentName,
    displayName: input.displayName,
    command: agentDefinition.command,
    args: [...(agentDefinition.args ?? [])],
    envKeys: Object.keys(agentDefinition.env ?? {}).sort(),
    localCodeWarning: CONSENT_LOCAL_CODE_WARNING,
    npxNote: agentDefinition.command === "npx" ? CONSENT_NPX_NOTE : null,
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
  };
}
