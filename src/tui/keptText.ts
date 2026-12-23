// Unsent message texts that outlive their chat or this process: a stopped chat
// takes its draft with it, and a server started by this client ends with it.
// They stay on this computer, in a file only the user can read.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fieldsOf, isPlainObject } from "../util/guards.js";

const MAX_TEXTS = 50;

export type KeptText = {
  readonly id: string;
  /** The project's directory. */
  readonly project: string;
  readonly title: string;
  readonly text: string;
  readonly at: number;
};

export type KeptTexts = {
  list(project: string): readonly KeptText[];
  keep(entry: Omit<KeptText, "id" | "at">): void;
  remove(id: string): void;
  clear(): void;
  /** Every change so far is on disk. */
  saved(): Promise<void>;
};

function parse(raw: string): KeptText[] {
  const { texts } = fieldsOf(JSON.parse(raw));
  if (!Array.isArray(texts)) return [];
  return texts.filter((entry: unknown): entry is KeptText => isPlainObject(entry)
    && typeof entry.id === "string" && typeof entry.project === "string" && typeof entry.title === "string"
    && typeof entry.text === "string" && typeof entry.at === "number");
}

/** `path` undefined: kept as long as the process. */
export async function openKeptTexts(path?: string, failed: (error: unknown) => void = () => {}): Promise<KeptTexts> {
  let writing: Promise<void> = Promise.resolve();
  const read = async (): Promise<KeptText[]> => {
    if (path === undefined) return [];
    try {
      return parse(await readFile(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(error);
      return [];
    }
  };
  let texts = await read();

  /** Another client may have written since: apply the change to its list. */
  function change(apply: (list: KeptText[]) => KeptText[]): void {
    texts = apply(texts).slice(-MAX_TEXTS);
    if (path === undefined) return;
    writing = writing.then(async () => {
      const next = apply(await read()).slice(-MAX_TEXTS);
      if (next.length === 0) return rm(path, { force: true });
      await mkdir(dirname(path), { recursive: true, mode: 0o700 });
      const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
      await writeFile(temporary, JSON.stringify({ texts: next }), { mode: 0o600 });
      await rename(temporary, path);
    }).catch(failed);
  }

  return {
    list: project => texts.filter(entry => entry.project === project).reverse(),
    keep(entry) {
      if (entry.text.trim() === "") return;
      const kept: KeptText = { ...entry, id: randomBytes(8).toString("hex"), at: Date.now() };
      change(list => [...list.filter(other => other.project !== kept.project || other.text !== kept.text), kept]);
    },
    remove: id => change(list => list.filter(entry => entry.id !== id)),
    clear: () => change(() => []),
    saved: () => writing,
  };
}
