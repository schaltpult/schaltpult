// The sanitized launch-shape projection shared by the standalone and debug
// reports: exactly {name, command, argCount, hasEnv, hasDisplayName} — no arg
// strings, no env keys or values, no raw settings.

import { isPlainObject } from "./guards.js";
import { mapValid } from "./mapValid.js";

export type LaunchShape = {
  name: string;
  command: string;
  argCount: number;
  hasEnv: boolean;
  hasDisplayName: boolean;
};

export function launchShapesOf(raw: unknown): LaunchShape[] {
  return mapValid(raw, (entry) => {
    if (!isPlainObject(entry) || typeof entry.name !== "string") return undefined;
    const agentDefinition = entry.agentDefinition;
    if (!isPlainObject(agentDefinition) || typeof agentDefinition.command !== "string") return undefined;
    return {
      name: entry.name,
      command: agentDefinition.command,
      argCount: Array.isArray(agentDefinition.args) ? agentDefinition.args.length : 0,
      hasEnv: isPlainObject(agentDefinition.env),
      hasDisplayName: typeof agentDefinition.displayName === "string",
    };
  });
}
