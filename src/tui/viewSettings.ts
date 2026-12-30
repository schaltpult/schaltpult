// What the user chose about this client's own screen, kept on this computer.

import { parseDisplayModes, type DisplayModeChoice } from "../wire/displayModes.js";
import { DEFAULT_OTHER_SUBAGENTS, parseOtherSubagents, type OtherSubagents } from "../agentOverview/agentGroups.js";
import { parseFolds, serializeFolds } from "../client/folds.js";
import { isThemeId, type ThemeId } from "../presentation/themes.js";
import { fieldsOf } from "../util/guards.js";
import { openJsonFile } from "../util/jsonFile.js";

export type ViewSettings = DisplayModeChoice & {
  readonly agentsHidden: boolean;
  /** Sizes the user dragged; absent: the client chooses. */
  readonly columnWidth?: number;
  readonly agentsHeight?: number;
  /** "This chat" beside the conversation; absent: while there is a plan or something runs. */
  readonly sidebar?: "shown" | "hidden";
  readonly sidebarWidth?: number;
  /** Say nothing while the terminal is in the background. */
  readonly quiet?: boolean;
  /** Always begin with the list of projects. */
  readonly askProject?: boolean;
  /** Subagents in other projects; absent: the default. */
  readonly otherSubagents?: OtherSubagents;
  /** False: the lists have no scrollbar, and the chat only while it scrolls. */
  readonly scrollbars?: boolean;
  /** Fewer empty lines and labels in the chat, and one line per entry in the lists. */
  readonly dense?: boolean;
  /** Absent: the terminal's own colours. */
  readonly theme?: ThemeId | undefined;
  /** Absent: grouped by topic; "flat" is the one long list. */
  readonly menuLayout?: "flat" | "hierarchical";
  /** Where the user was, for the next start. */
  readonly last?: LastPlace;
  /** Folded sections of "This chat" and the left panes; absent: none. */
  readonly folds?: readonly string[];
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

function parse(raw: unknown): ViewSettings {
  const { agentsHidden, columnWidth, agentsHeight, sidebar, sidebarWidth, quiet, askProject, otherSubagents, scrollbars, dense, theme, menuLayout, last, folds } = fieldsOf(raw);
  const place = parseLast(last);
  const folded = parseFolds(folds);
  return {
    ...parseDisplayModes(raw),
    agentsHidden: agentsHidden === true,
    ...(isSize(columnWidth) ? { columnWidth } : {}),
    ...(isSize(agentsHeight) ? { agentsHeight } : {}),
    ...(sidebar === "shown" || sidebar === "hidden" ? { sidebar } : {}),
    ...(isSize(sidebarWidth) ? { sidebarWidth } : {}),
    ...(quiet === true ? { quiet } : {}),
    ...(askProject === true ? { askProject } : {}),
    ...(parseOtherSubagents(otherSubagents) === DEFAULT_OTHER_SUBAGENTS ? {} : { otherSubagents: parseOtherSubagents(otherSubagents) }),
    ...(scrollbars === false ? { scrollbars } : {}),
    ...(dense === true ? { dense } : {}),
    ...(isThemeId(theme) ? { theme } : {}),
    ...(menuLayout === "flat" || menuLayout === "hierarchical" ? { menuLayout } : {}),
    ...(place === undefined ? {} : { last: place }),
    ...(folded.size === 0 ? {} : { folds: serializeFolds(folded) }),
  };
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
  const file = await openJsonFile<ViewSettings>({
    path,
    empty: () => DEFAULTS,
    parse,
    failed,
  });
  return {
    current: () => file.current(),
    set(change, save = true) {
      file.change(current => ({ ...current, ...change }), save);
    },
    clear() {
      file.change(() => undefined);
    },
    saved: () => file.saved(),
  };
}
