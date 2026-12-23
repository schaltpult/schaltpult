// Unsent message texts that outlive their chat or this process: a stopped chat
// takes its draft with it, and a server started by this client ends with it.
// They stay on this computer, in a file only the user can read.

import { randomBytes } from "node:crypto";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { openJsonFile } from "../util/jsonFile.js";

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

type KeptFile = { texts: KeptText[] };

function parse(raw: unknown): KeptFile {
  const { texts } = fieldsOf(raw);
  if (!Array.isArray(texts)) return { texts: [] };
  return {
    texts: texts.filter((entry: unknown): entry is KeptText => isPlainObject(entry)
      && typeof entry.id === "string" && typeof entry.project === "string" && typeof entry.title === "string"
      && typeof entry.text === "string" && typeof entry.at === "number"),
  };
}

/** `path` undefined: kept as long as the process. */
export async function openKeptTexts(path?: string, failed: (error: unknown) => void = () => {}): Promise<KeptTexts> {
  const file = await openJsonFile<KeptFile>({
    path,
    empty: () => ({ texts: [] }),
    parse,
    failed,
  });
  return {
    list: project => file.current().texts.filter(entry => entry.project === project).reverse(),
    keep(entry) {
      if (entry.text.trim() === "") return;
      const kept: KeptText = { ...entry, id: randomBytes(8).toString("hex"), at: Date.now() };
      file.change(({ texts }) => ({
        texts: [...texts.filter(other => other.project !== kept.project || other.text !== kept.text), kept].slice(-MAX_TEXTS),
      }));
    },
    remove(id) {
      file.change(({ texts }) => {
        const next = texts.filter(entry => entry.id !== id).slice(-MAX_TEXTS);
        return next.length === 0 ? undefined : { texts: next };
      });
    },
    clear: () => file.change(() => undefined),
    saved: () => file.saved(),
  };
}
