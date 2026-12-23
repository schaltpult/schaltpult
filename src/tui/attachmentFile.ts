// A file of this computer for the next message.

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, resolve } from "node:path";
import { MAX_CLIENT_IMAGE_BYTES } from "../attachments/limits.js";

const REASONS: Readonly<Record<string, string>> = {
  ENOENT: "there is no such file.", EACCES: "the file may not be read.", EISDIR: "this is a directory.",
};

/** The server applies the exact limit per kind; this one only spares the transfer. */
export async function readForAttachment(typed: string, directory: string): Promise<{ name: string; bytes: Buffer }> {
  const text = typed.trim().replace(/^(['"])(.*)\1$/, "$2").replace(/^~(?=\/|$)/, homedir());
  if (text === "") throw new Error("no path was given.");
  const path = resolve(directory, text);
  try {
    // One handle for check and read, and no wait on a pipe that nobody writes.
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const facts = await file.stat();
      if (!facts.isFile()) throw new Error("this is not a file.");
      if (facts.size > MAX_CLIENT_IMAGE_BYTES) throw new Error("the file is larger than 8 MB.");
      if (facts.size === 0) throw new Error("the file is empty.");
      return { name: basename(path), bytes: await file.readFile() };
    } finally {
      await file.close();
    }
  } catch (error) {
    throw new Error(REASONS[(error as NodeJS.ErrnoException).code ?? ""] ?? (error as Error).message);
  }
}
