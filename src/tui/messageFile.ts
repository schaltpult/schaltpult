// The message box in the user's own editor, by way of a file only they can read.

import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** The text as the editor left it. An editor adds a last line end; it is not
 * part of the message. */
export async function editText(text: string, edit: (path: string) => Promise<void>): Promise<string> {
  const directory = await mkdtemp(join(process.env.XDG_RUNTIME_DIR || tmpdir(), "schaltpult-"));
  try {
    const path = join(directory, "message.md");
    await writeFile(path, text, { mode: 0o600 });
    await edit(path);
    const edited = await readFile(path, "utf8");
    return text.endsWith("\n") ? edited : edited.replace(/\r?\n$/, "");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
