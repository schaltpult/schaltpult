// What the user chose about this client's own screen, kept on this computer.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { parseDisplayModes, type DisplayModeChoice } from "../wire/displayModes.js";
import { fieldsOf } from "../util/guards.js";

export type ViewSettings = DisplayModeChoice & {
  readonly agentsHidden: boolean;
  /** Sizes the user dragged; absent: the client chooses. */
  readonly columnWidth?: number;
  readonly agentsHeight?: number;
  /** Say nothing while the terminal is in the background. */
  readonly quiet?: boolean;
  /** Always begin with the list of projects. */
  readonly askProject?: boolean;
  /** Where the user was, for the next start. */
  readonly last?: LastPlace;
};
export type LastPlace = {
  /** The address of the server; absent: the one of this computer. */
  readonly server?: string;
  readonly directory: string;
  readonly chatId?: string;
};
const DEFAULTS: ViewSettings = { agentsHidden: false };
const isSize = (value: unknown): value is number => Number.isInteger(value) && (value as number) > 0;

function parseLast(raw: unknown): LastPlace | undefined {
  const { server, directory, chatId } = fieldsOf(raw);
  if (typeof directory !== "string") return undefined;
  return { directory, ...(typeof server === "string" ? { server } : {}), ...(typeof chatId === "string" ? { chatId } : {}) };
}

export type ViewSettingsStore = {
  current(): ViewSettings;
  /** `save` false: for now, as during a drag. */
  set(change: Partial<ViewSettings>, save?: boolean): void;
  clear(): void;
  /** Every change so far is on disk. */
  saved(): Promise<void>;
};

/** `path` undefined: kept as long as the process. */
export async function openViewSettings(path?: string, failed: (error: unknown) => void = () => {}): Promise<ViewSettingsStore> {
  let settings = DEFAULTS;
  let writing: Promise<void> = Promise.resolve();
  if (path !== undefined) {
    try {
      const raw: unknown = JSON.parse(await readFile(path, "utf8"));
      const { agentsHidden, columnWidth, agentsHeight, quiet, askProject, last } = fieldsOf(raw);
      const place = parseLast(last);
      settings = {
        ...parseDisplayModes(raw),
        agentsHidden: agentsHidden === true,
        ...(isSize(columnWidth) ? { columnWidth } : {}),
        ...(isSize(agentsHeight) ? { agentsHeight } : {}),
        ...(quiet === true ? { quiet } : {}),
        ...(askProject === true ? { askProject } : {}),
        ...(place === undefined ? {} : { last: place }),
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") failed(error);
    }
  }
  const store = (step: (file: string) => Promise<void>): void => {
    if (path !== undefined) writing = writing.then(() => step(path)).catch(failed);
  };
  return {
    current: () => settings,
    set(change, save = true) {
      const next = { ...settings, ...change };
      settings = next;
      if (!save) return;
      store(async file => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(file, JSON.stringify(next), { mode: 0o600 });
      });
    },
    clear() {
      settings = DEFAULTS;
      store(file => rm(file, { force: true }));
    },
    saved: () => writing,
  };
}
