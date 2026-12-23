// "Write in an editor tab": the message of a chat as a file in memory. Saving
// it puts the text into the message box; nothing is written to disk and
// nothing is sent. The editor API stays in extension.ts, so this is testable.

export const MESSAGE_FILE_SCHEME = "schaltpult-message";

export type MessageFileStat = { readonly mtime: number; readonly size: number };

export type MessageFiles = {
  /** Offer this text; returns the path to open. */
  put(chatId: string, name: string, text: string): string;
  read(path: string): Uint8Array | undefined;
  stat(path: string): MessageFileStat | undefined;
  /** Why the text could not be taken, or undefined when the box has it. */
  write(path: string, content: Uint8Array): string | undefined;
  /** The tab was closed. */
  drop(path: string): void;
};

export function createMessageFiles(deps: {
  save(chatId: string, text: string): "saved" | "closed" | "too-long";
  now?(): number;
}): MessageFiles {
  const now = deps.now ?? Date.now;
  const files = new Map<string, { chatId: string; content: Uint8Array; mtime: number }>();
  return {
    put(chatId, name, text) {
      const path = `/${encodeURIComponent(chatId)}/${name}`;
      files.set(path, { chatId, content: new TextEncoder().encode(text), mtime: Math.max(now(), (files.get(path)?.mtime ?? 0) + 1) });
      return path;
    },
    read: path => files.get(path)?.content,
    stat(path) {
      const file = files.get(path);
      return file && { mtime: file.mtime, size: file.content.byteLength };
    },
    write(path, content) {
      const file = files.get(path);
      if (file === undefined) return "This message is no longer open.";
      // Editors end a file with a line break; a message needs none.
      const outcome = deps.save(file.chatId, new TextDecoder().decode(content).replace(/\r\n/g, "\n").replace(/\n$/, ""));
      if (outcome === "closed") return "The chat of this message is closed.";
      if (outcome === "too-long") return "The message is too long: at most 100,000 characters.";
      file.content = content;
      file.mtime = Math.max(now(), file.mtime + 1);
      return undefined;
    },
    drop: path => { files.delete(path); },
  };
}
