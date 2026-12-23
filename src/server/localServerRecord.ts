// Publishes this server for clients of the same user (`src/util/localServer.ts`).

import { unlink } from "node:fs/promises";
import { join } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import { LOCAL_SERVER_FILE, readLocalServer, signInLocally, type LocalServerRecord } from "../util/localServer.js";
import { normalizeStateDir, writeAtomicFile, type StateDirInput } from "./agentDefinitionStoreSupport.js";

export type LocalAnnouncement = {
  /** A sentence for the operator, when another server already uses this state. */
  warning?: string;
  /** Remove the record, unless another server has replaced it. */
  withdraw(): Promise<void>;
};

const nothing: LocalAnnouncement = { withdraw: async () => {} };

export async function announceLocalServer(input: StateDirInput, record: LocalServerRecord): Promise<LocalAnnouncement> {
  const resolved = normalizeStateDir(input);
  if (!resolved.ok) return nothing;
  const { stateDir } = resolved;
  const other = await readLocalServer(stateDir);
  if (other !== undefined && other.key !== record.key) {
    const answer = await signInLocally(other, (path, request) => fetch(`${other.origin}${path}`, {
      method: request.method,
      redirect: "error",
      headers: { origin: other.origin, "content-type": "application/json" },
      body: JSON.stringify(request.json),
      signal: AbortSignal.timeout(request.timeoutMs),
    }));
    if (answer !== "absent") {
      return { ...nothing, warning: `Another Schaltpult server (${other.origin}) already uses ${stateDir}. Each server can overwrite the other's saved chats. Stop one of them, or give this one its own SCHALTPULT_STATE_DIR.` };
    }
  }
  try {
    await writeAtomicFile(stateDir, LOCAL_SERVER_FILE, `${JSON.stringify({ version: 1, ...record })}\n`);
  } catch (error) {
    return { ...nothing, warning: `Terminal clients cannot find this server: ${errorMessage(error)}` };
  }
  return {
    withdraw: async () => {
      if ((await readLocalServer(stateDir))?.key === record.key) await unlink(join(stateDir, LOCAL_SERVER_FILE)).catch(() => {});
    },
  };
}
