// Reading one file of the project for the menu and the file view.

import { framesOf, type ShellFrames } from "../client/frameHandler.js";
import type { FilesEntryView } from "../files/contract.js";
import { refusalSentence } from "../files/refusalCopy.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import { createAnswerQueue } from "./request.js";

type FileFrame = Extract<HostMessage, { t: "files/listing" | "files/content" | "files/refused" }>;
export type ProjectFile = { readonly text: string } | { readonly refused: string };

export type FileRequests = {
  readonly frames: ShellFrames;
  listFiles(path: string): Promise<readonly FilesEntryView[]>;
  readFile(path: string): Promise<ProjectFile>;
  close(): void;
};

export function createFileRequests(deps: {
  live(): boolean;
  post(message: ClientCommand): void;
}): FileRequests {
  const queue = createAnswerQueue<{ request: "list" | "read"; path: string }, FileFrame, FileFrame>({
    keyOf: ({ request, path }) => `${request}:${path}`,
    share: true,
    send: ({ request, path }) => deps.post(request === "list" ? { command: "files/list", path } : { command: "files/read", path }),
    answerOf: frame => {
      const request = frame.t === "files/refused" ? frame.request : frame.t === "files/listing" ? "list" : "read";
      return {
        where: key => frame.path === undefined ? key.startsWith(`${request}:`) : key === `${request}:${frame.path}`,
        value: frame,
      };
    },
  });
  const frames = framesOf("late", queue.settle, ["files/listing", "files/content", "files/refused"]);

  function askFiles(request: "list" | "read", path: string): Promise<FileFrame | undefined> {
    if (!deps.live()) return Promise.resolve(undefined);
    return queue.ask({ request, path });
  }

  async function listFiles(path: string): Promise<readonly FilesEntryView[]> {
    const frame = await askFiles("list", path);
    return frame?.t === "files/listing" ? frame.entries : [];
  }

  async function readFile(path: string): Promise<ProjectFile> {
    const frame = await askFiles("read", path);
    if (frame?.t === "files/content") return { text: frame.text };
    return { refused: frame?.t === "files/refused" ? refusalSentence(frame.reason, "read", path) : "The connection was lost." };
  }

  return { frames, listFiles, readFile, close: queue.close };
}
