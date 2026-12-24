// `permission-rules.json` in the state directory (0600): the "always allow"
// rules of every project. The rules are in chat/permissionRules.ts; writes stop
// with the directory's reset-all latch.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPermissionRules, type PermissionRules } from "../chat/permissionRules.js";
import { serializeJsonDocument } from "../storage/jsonDocumentCodec.js";
import type { Log } from "../util/log.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "./agentDefinitionStoreSupport.js";

export const PERMISSION_RULES_FILE = "permission-rules.json";

export function createPermissionRulesStore(options: { stateDir: StateDirInput; log: Log }): PermissionRules {
  const resolved = normalizeStateDir(options.stateDir);
  const directory = (): string => {
    if (!resolved.ok) throw new Error(resolved.detail);
    return resolved.stateDir;
  };
  return createPermissionRules({
    load() {
      let text: string;
      try {
        text = readFileSync(join(directory(), PERMISSION_RULES_FILE), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
        throw error;
      }
      return JSON.parse(text) as unknown;
    },
    save: document => writeAtomicFile(directory(), PERMISSION_RULES_FILE, serializeJsonDocument(document)),
  }, options.log);
}
