// `saved-prompts.json` in the state directory: the saved prompts of the
// standalone server, one list for all projects. The rules are in
// chat/savedPrompts.ts; writes stop with the directory's reset-all latch.

import { join } from "node:path";
import { createSavedPrompts, SAVED_PROMPTS_VERSION, type SavedPrompts } from "../chat/savedPrompts.js";
import { readJsonDocument, serializeJsonDocument } from "../storage/jsonDocumentCodec.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "./agentDefinitionStoreSupport.js";

export const SAVED_PROMPTS_FILE = "saved-prompts.json";

export function createSavedPromptsStore(options: { stateDir: StateDirInput }): SavedPrompts {
  const resolved = normalizeStateDir(options.stateDir);
  const directory = (): string => {
    if (!resolved.ok) throw new Error(resolved.detail);
    return resolved.stateDir;
  };
  return createSavedPrompts({
    async load() {
      const read = await readJsonDocument(join(directory(), SAVED_PROMPTS_FILE), { versions: [SAVED_PROMPTS_VERSION], label: "saved prompts" });
      if (read.status === "error") throw new Error(read.detail);
      return read.status === "ready" ? read.document : undefined;
    },
    save: document => writeAtomicFile(directory(), SAVED_PROMPTS_FILE, serializeJsonDocument(document)),
  });
}
