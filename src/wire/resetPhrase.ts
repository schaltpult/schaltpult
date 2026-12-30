// Reset-all phrase and confirmation copy: the browser-safe leaf of
// src/application/resetAll.ts (the webview graph may not import application/).
// Pure: no DOM, no vscode, no node imports.

import { COMMAND_COPY } from "../presentation/commandCopy.js";

/** The short title both hosts use for the reset dialog and prompt. */
export const RESET_COPY_TITLE = COMMAND_COPY["panel.resetSettings"].title;

/** The exact phrase. TWO spaces between "want" and "to" on purpose. */
export const RESET_PHRASE = "Yes, I want  to reset";

/** Character-for-character comparison: no trimming, folding, normalization. */
export function isResetPhrase(input: unknown): boolean {
  return typeof input === "string" && input === RESET_PHRASE;
}

/** The two-space note the copy must show next to the phrase. */
const RESET_PHRASE_NOTE =
  'The phrase has two spaces between "want" and "to". Type it exactly, including capitals and punctuation.';

type ResetScopeCopy = {
  /** Short title, e.g. "Reset Schaltpult settings and state". */
  title: string;
  /** What is removed (settings + stored state), host specific. */
  removes: readonly string[];
  /** What is not affected. */
  keeps: readonly string[];
  /** What the end of the reset does to running work, host specific. */
  endsWith: readonly string[];
  /** Extra up-front warnings that must precede the phrase (e.g. server restart). */
  upFront?: readonly string[];
};

export type ResetCopy = {
  title: string;
  /** Short prompt for the quick-input widget: scope + phrase + two-space note. */
  prompt: string;
  /** Full multi-line body (dialog use). */
  body: string;
};

export function buildResetCopy(scope: ResetScopeCopy): ResetCopy {
  const upFront = scope.upFront ?? [];
  const lines = [
    ...upFront,
    ...scope.removes,
    ...scope.keeps,
    ...scope.endsWith,
  ];
  const phraseLine = `To confirm, type: ${RESET_PHRASE}`;
  return {
    title: scope.title,
    prompt: [...lines, phraseLine, RESET_PHRASE_NOTE].join(" "),
    body: [...lines, "", phraseLine, RESET_PHRASE_NOTE].join("\n"),
  };
}

/** Response header naming the serving process (a one-way tag of the per-start
 * runtime id: random, never a secret and not derived from one). `app/reset-done`
 * carries the old process's tag so a tab can tell the restarted server apart. */
export const RUNTIME_TAG_HEADER = "x-schaltpult-runtime";

/** The one web-app wire command that starts a reset (frame: { command, phrase }). */
export const APP_RESET_ALL_COMMAND = "app/reset-all";

/** A connection-level reset request: it names no project and carries only the phrase. */
export type AppResetAllCommand = { readonly command: typeof APP_RESET_ALL_COMMAND; readonly phrase: string };
