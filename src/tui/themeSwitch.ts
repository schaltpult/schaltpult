// Choosing a theme. The background and the usual text colour are the
// terminal's own: it is asked to change them, and to say whether it did. A
// light theme's text on a dark background could not be read.

import type { TerminalColors } from "@earendil-works/pi-tui";
import { hexChannels, THEMES, type ThemeId } from "../presentation/themes.js";
import type { SearchingTui } from "./searchingTui.js";
import type { Theme } from "./theme.js";

const ANSWER_MS = 3_000;
/** Per channel; terminals round. */
const TOLERANCE = 3;

export type ThemeSwitch = {
  /** Undefined: the terminal's own colours. */
  choose(id: ThemeId | undefined): void;
  /** This terminal kept its background, so no theme is used. */
  refused(): boolean;
};

export function createThemeSwitch(tui: SearchingTui, theme: Theme, onRefused: () => void): ThemeSwitch {
  let wanted: ThemeId | undefined;
  let refused = false;

  function show(id: ThemeId | undefined): void {
    const tokens = THEMES.find(entry => entry.id === id)?.tokens;
    theme.use(tokens);
    tui.setScreenColors(tokens === undefined ? undefined : { text: tokens.text, background: tokens.surface });
    tui.invalidate();
    tui.requestRender(true);
  }

  const isBackground = (id: ThemeId, { background }: TerminalColors): boolean => {
    if (background === undefined) return false;
    const [r, g, b] = hexChannels(THEMES.find(entry => entry.id === id)!.tokens.surface);
    return Math.abs(background.r - r) <= TOLERANCE && Math.abs(background.g - g) <= TOLERANCE && Math.abs(background.b - b) <= TOLERANCE;
  };

  return {
    choose(id) {
      wanted = id;
      refused = false;
      if (!theme.colored) return;
      show(id);
      if (id === undefined) return;
      const session = tui.screenSession;
      const judge = (colors: TerminalColors): void => {
        // Another choice, or another program had the terminal meanwhile and got the answer.
        if (wanted !== id || tui.screenSession !== session) return;
        const right = isBackground(id, colors);
        if (right !== refused) return;
        refused = !right;
        show(right ? id : undefined);
        if (refused) onRefused();
      };
      void tui.queryTerminalColors({ timeoutMs: ANSWER_MS, onLateReply: judge }).then(judge);
    },
    refused: () => refused,
  };
}
