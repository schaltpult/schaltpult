// `chat/list-files`: one directory below the chat's own, for completing a path
// in the message box. The agent reads paths from there, so the listing starts
// there too. A directory that cannot be listed simply offers nothing.

import { realpath } from "node:fs/promises";
import type { HostMessage } from "../wire/protocol.js";
import { listProjectDirectory, type ProjectFilesIo } from "./projectFiles.js";

export async function chatFilesFrame(
  chatId: string,
  cwd: string,
  path: string,
  io?: ProjectFilesIo,
): Promise<Extract<HostMessage, { t: "chat-files" }>> {
  const root = await realpath(cwd).catch(() => undefined);
  const listed = root === undefined ? undefined : await listProjectDirectory(root, path, io);
  return { t: "chat-files", chatId, path, entries: listed?.ok === true ? listed.entries : [] };
}
