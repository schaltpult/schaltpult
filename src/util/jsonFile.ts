// One JSON file on this computer changed by its own content from disk: each
// change reads the file, applies the change and replaces it through a
// temporary name. A damaged file is reported and reads empty so later saves
// still land.

import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type JsonFile<T> = {
  /** The document this instance last read or applied. */
  current(): T;
  /** Apply a change to what is on disk; `undefined` removes the file. */
  change(apply: (current: T) => T | undefined, save?: boolean): void;
  /** Every change so far is on disk. */
  saved(): Promise<void>;
};

/** `path` undefined: kept as long as the process. */
export async function openJsonFile<T>(options: {
  path: string | undefined;
  /** The document when the file is absent or damaged. */
  empty(): T;
  /** Parse the JSON content; a damaged document may throw. */
  parse(raw: unknown): T;
  failed?(error: unknown): void;
}): Promise<JsonFile<T>> {
  const { path, empty, parse, failed = () => {} } = options;
  const read = async (): Promise<T> => {
    if (path === undefined) return empty();
    try {
      return parse(JSON.parse(await readFile(path, "utf8")) as unknown);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(error);
      return empty();
    }
  };
  let value = (await read()) as T;
  let writing: Promise<void> = Promise.resolve();
  return {
    current: () => value,
    change(apply, save = true) {
      const next = apply(value);
      value = next === undefined ? empty() : next;
      if (!save || path === undefined) return;
      writing = writing.then(async () => {
        const onDisk = (await read()) as T;
        const result = apply(onDisk);
        if (result === undefined) return rm(path, { force: true });
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const temporary = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
        await writeFile(temporary, JSON.stringify(result), { mode: 0o600 });
        await rename(temporary, path);
      }).catch(failed);
    },
    saved: () => writing,
  };
}
