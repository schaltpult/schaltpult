// `permission-rules.json` in the state directory (0600): the "always allow"
// rules of every project. The rules are in chat/permissionRules.ts; writes stop
// with the directory's reset-all latch.

import { join } from "node:path";
import { createPermissionRules, PERMISSION_RULES_VERSION, type PermissionRules } from "../chat/permissionRules.js";
import { readJsonDocumentSync, serializeJsonDocument } from "../storage/jsonDocumentCodec.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "../storage/atomicDocumentFile.js";
import type { Log } from "../util/log.js";

const PERMISSION_RULES_FILE = "permission-rules.json";

export function createPermissionRulesStore(options: { stateDir: StateDirInput; log: Log }): PermissionRules {
  const resolved = normalizeStateDir(options.stateDir);
  const directory = (): string => {
    if (!resolved.ok) throw new Error(resolved.detail);
    return resolved.stateDir;
  };
  return createPermissionRules({
    load() {
      const read = readJsonDocumentSync(join(directory(), PERMISSION_RULES_FILE), {
        versions: [PERMISSION_RULES_VERSION],
        label: "permission rules",
      });
      if (read.status === "error") throw new Error(read.detail);
      return read.status === "ready" ? read.document : undefined;
    },
    save: document => writeAtomicFile(directory(), PERMISSION_RULES_FILE, serializeJsonDocument(document)),
  }, options.log);
}
