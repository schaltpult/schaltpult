// Colours are the terminal's own 16, so they follow a light or dark profile
// without asking. Nothing relies on colour alone: every state also has a word
// or a symbol, and NO_COLOR leaves only bold, dim and reverse.

import type { MarkdownTheme } from "@earendil-works/pi-tui";
import { isAllowedUrl } from "../util/safeUrl.js";

type Style = (text: string) => string;

/** The colours a user can choose. */
export const THEME_COLORS = ["accent", "success", "warning", "error"] as const;
export type ThemeColors = { readonly [Name in (typeof THEME_COLORS)[number]]?: string | number };
export const COLOR_NAMES: Readonly<Record<string, number>> = {
  default: 39, black: 30, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, white: 37,
  "bright-black": 90, "bright-red": 91, "bright-green": 92, "bright-yellow": 93, "bright-blue": 94, "bright-magenta": 95, "bright-cyan": 96, "bright-white": 97,
};
const USUAL = { accent: "cyan", success: "green", warning: "yellow", error: "red" } as const;

export type Theme = {
  readonly bold: Style;
  readonly dim: Style;
  readonly reverse: Style;
  readonly accent: Style;
  readonly success: Style;
  readonly warning: Style;
  readonly error: Style;
  readonly markdown: MarkdownTheme;
};

const sgr = (open: number | string, close: number): Style => text => text === "" ? "" : `\x1b[${open}m${text}\x1b[${close}m`;
const plain: Style = text => text;

export function createTheme(env: NodeJS.ProcessEnv, colors: ThemeColors = {}): Theme {
  const color = env.NO_COLOR === undefined || env.NO_COLOR === "";
  const foreground = (name: keyof ThemeColors): Style => {
    const chosen = colors[name] ?? USUAL[name];
    return color ? sgr(typeof chosen === "number" ? `38;5;${chosen}` : COLOR_NAMES[chosen] ?? 39, 39) : plain;
  };
  const bold = sgr(1, 22);
  const dim = sgr(2, 22);
  const accent = foreground("accent");
  const warning = foreground("warning");
  return {
    bold,
    dim,
    accent,
    warning,
    reverse: sgr(7, 27),
    success: foreground("success"),
    error: foreground("error"),
    markdown: {
      heading: text => bold(accent(text)),
      link: accent,
      linkUrl: dim,
      code: warning,
      codeBlock: plain,
      codeBlockBorder: dim,
      quote: plain,
      quoteBorder: dim,
      hr: dim,
      listBullet: accent,
      bold,
      italic: sgr(3, 23),
      strikethrough: sgr(9, 29),
      underline: sgr(4, 24),
      resolveLink: href => isAllowedUrl(href) ? href : undefined,
      // The target is always readable: a link's text is the agent's claim.
      showLinkUrls: true,
    },
  };
}
