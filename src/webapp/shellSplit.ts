// Pure splitter geometry for the browser shell. No DOM, no storage and
// no intents — the shell feeds decoded/stepped pixels back through CSS custom
// properties. Preferences are untrusted hints: every value is clamped here.

import { FILES_DEFAULT_WIDTH } from "../files/contract.js";
import { CHAT_MIN, SEPARATOR_SIZE } from "./splitMetrics.js";
import { createSplitterModel, isSplitterResetKey, splitterStepSize } from "./splitterModel.js";
import {
  clampFilesWidth, clampFilesWidthStatic, filesLayoutMode, stepFiles,
  type FilesLayoutMode,
} from "./filesState.js";

export type ShellSizes = {
  /** Kept while the rail is hidden, and used again when it is shown. */
  railWidth: number;
  railHidden: boolean;
  /** null = 50/50 rail split (the default). */
  agentsHeight: number | null;
  /** The Files column preference; clamped against the viewport on apply. */
  filesWidth: number;
  filesOpen: boolean;
};

/** The resolved Files layout for one viewport state. */
type FilesShellState = { mode: FilesLayoutMode; width: number };

export const RAIL_DEFAULT = 300;
export const RAIL_MIN = 240;
export const RAIL_MAX = 1600;
export const REGION_MIN = 160;
/** The chat width the right column leaves beside itself before opening by default. */
export const RIGHT_DEFAULT_MIN_CHAT = 560;

const RAIL_MODEL = createSplitterModel({
  min: RAIL_MIN,
  max: RAIL_MAX,
  default: RAIL_DEFAULT,
  reserved: [CHAT_MIN, SEPARATOR_SIZE],
  direction: "left",
});

function finiteNumber(raw: string | null): number | undefined {
  if (raw === null || raw.trim() === "") return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

/** The hard 240–1600 bound, used while the viewport is not yet known. */
export function clampRailWidthStatic(pref: number): number {
  return RAIL_MODEL.clampStatic(pref);
}

/** Viewport-aware clamp: Chat keeps at least 240px plus the 8px separator. */
export function clampRailWidth(pref: number, viewportWidth: number): number {
  return RAIL_MODEL.clamp(pref, RAIL_MODEL.available(viewportWidth));
}

/** What the rail takes of the window: nothing while it is hidden. */
export function railSpace(sizes: Pick<ShellSizes, "railWidth" | "railHidden">, viewportWidth: number): number {
  return sizes.railHidden ? 0 : clampRailWidth(sizes.railWidth, viewportWidth);
}

/**
 * Rail split preference. A rail shorter than two region minimums + separator
 * cannot honour both bounds: it gives each region half the rail and the rail
 * itself scrolls.
 *
 * Kept hand-written: the model's default is a constant, this one is half the
 * rail, and a short rail has its own branch.
 */
export function clampAgentsHeight(pref: number | null, railHeight: number): number {
  const available = railHeight - SEPARATOR_SIZE;
  if (railHeight < REGION_MIN * 2 + SEPARATOR_SIZE) return Math.max(0, Math.floor(available / 2));
  const upper = Math.max(REGION_MIN, railHeight - REGION_MIN - SEPARATOR_SIZE);
  const requested = pref === null || !Number.isFinite(pref) ? available / 2 : pref;
  return Math.min(Math.max(REGION_MIN, requested), upper);
}

export function decodeSizes(rawRail: string | null, rawSplit: string | null): ShellSizes {
  const rail = finiteNumber(rawRail);
  const split = finiteNumber(rawSplit);
  return {
    railWidth: rail === undefined ? RAIL_DEFAULT : clampRailWidthStatic(rail),
    railHidden: false,
    agentsHeight: split === undefined ? null : Math.max(REGION_MIN, split),
    filesWidth: FILES_DEFAULT_WIDTH,
    filesOpen: false,
  };
}

/** Files geometry is owned by filesState; this composes it for the shell. */
export function filesShellState(
  sizes: Pick<ShellSizes, "filesWidth" | "filesOpen">,
  viewportWidth: number,
  railWidth: number,
): FilesShellState {
  return {
    mode: filesLayoutMode(sizes.filesOpen, viewportWidth, railWidth),
    width: clampFilesWidth(sizes.filesWidth, viewportWidth, railWidth),
  };
}

/** The right column opens by default only while the chat keeps a readable width beside it. */
export function rightColumnOpensByDefault(
  sizes: Pick<ShellSizes, "railWidth" | "railHidden" | "filesWidth">,
  viewportWidth: number,
): boolean {
  const railWidth = railSpace(sizes, viewportWidth);
  const filesWidth = clampFilesWidth(sizes.filesWidth, viewportWidth, railWidth);
  return viewportWidth - railWidth - filesWidth - SEPARATOR_SIZE * 2 >= RIGHT_DEFAULT_MIN_CHAT;
}

/** Separator keys route through filesState.stepFiles. */
export function stepShellFiles(current: number, key: string, shift: boolean): number {
  return stepFiles(clampFilesWidthStatic(current), key, shift);
}

/** Arrow step is ±8px, Shift+Arrow ±32px. Reset keys return the 300px default. */
export function stepRail(current: number, key: string, shift: boolean): number {
  return RAIL_MODEL.step(current, key, shift);
}

/**
 * Vertical split step. Agents sits above the split: ArrowDown grows it, ArrowUp
 * grows Running; reset
 * keys return the 50/50 block size for this rail height. Only the step
 * arithmetic is shared; the bound depends on the rail height.
 */
export function stepSplit(current: number, key: string, shift: boolean, railHeight: number): number {
  if (isSplitterResetKey(key)) return clampAgentsHeight(null, railHeight);
  const step = splitterStepSize(shift);
  if (key === "ArrowUp") return clampAgentsHeight(current - step, railHeight);
  if (key === "ArrowDown") return clampAgentsHeight(current + step, railHeight);
  return current;
}
