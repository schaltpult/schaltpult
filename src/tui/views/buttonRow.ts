// Buttons in one line of text, for the lists that offer actions on their rows.

import { visibleWidth } from "@earendil-works/pi-tui";
import type { QueueAction } from "../../presentation/queueActions.js";
import type { Theme } from "../theme.js";

const GAP = "  ";

export type ButtonSpot = { readonly from: number; readonly to: number; /** Which of the labels. */ readonly at: number };

/** `from`: the column of the first one. `chosen`: the one Enter would press. */
export function buttonRow(theme: Theme, labels: readonly string[], from: number, chosen?: number): { readonly text: string; readonly spots: readonly ButtonSpot[] } {
  let next = from;
  const spots = labels.map((label, at): ButtonSpot => {
    const spot = { from: next, to: next + visibleWidth(label), at };
    next = spot.to + GAP.length;
    return spot;
  });
  return { text: labels.map((label, at) => at === chosen ? theme.selected(label) : theme.accent(label)).join(GAP), spots };
}

export const buttonAt = (spots: readonly ButtonSpot[], x: number): number | undefined => spots.find(({ from, to }) => x >= from && x < to)?.at;

/** In the terminal the whole queue has a list of its own, too. */
export type QueueButton = Omit<QueueAction, "run"> & { readonly run: QueueAction["run"] | { readonly manage: true } };
export const MANAGE_QUEUE: QueueButton = { label: "Manage", run: { manage: true } };

/** The columns of the buttons, with the gap before each. */
export const buttonsWidth = (buttons: readonly QueueButton[]): number => buttons.reduce((sum, { label }) => sum + GAP.length + visibleWidth(label), 0);
