// Without a theme, colours are the terminal's own 16, so they follow a light or
// dark profile without asking. Nothing relies on colour alone: every state also
// has a word or a symbol, and NO_COLOR leaves only bold, dim and reverse.

import { getCapabilities, type MarkdownTheme } from "@earendil-works/pi-tui";
import { hexChannels, type ColorToken, type ThemeTokens } from "../presentation/themes.js";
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
  /** Lines between and around panes. */
  readonly border: Style;
  /** The row the keyboard is on. */
  readonly selected: Style;
  readonly added: Style;
  readonly removed: Style;
  readonly accent: Style;
  readonly success: Style;
  readonly warning: Style;
  readonly error: Style;
  readonly markdown: MarkdownTheme;
  /** False with NO_COLOR: themes have no effect. */
  readonly colored: boolean;
  /** Take these colours from now on, or the terminal's own. Whoever has drawn text draws it again. */
  use(tokens: ThemeTokens | undefined): void;
};

const sgr = (open: number | string, close: number): Style => text => text === "" ? "" : `\x1b[${open}m${text}\x1b[${close}m`;
const plain: Style = text => text;

/** The levels of the 6x6x6 cube in the 256-colour table. */
const CUBE = [0, 95, 135, 175, 215, 255];

/** The nearest of the 256 colours: the cube or the greys. */
export function nearest256(hex: string): number {
  const channels = hexChannels(hex);
  const distance = (other: readonly number[]): number => other.reduce((sum, value, index) => sum + (value - channels[index]!) ** 2, 0);
  const steps = channels.map(value => CUBE.reduce((best, level, index) => Math.abs(level - value) < Math.abs(CUBE[best]! - value) ? index : best, 0));
  const grey = Math.max(0, Math.min(23, Math.round((channels.reduce((sum, value) => sum + value, 0) / 3 - 8) / 10)));
  return distance(Array<number>(3).fill(8 + grey * 10)) < distance(steps.map(step => CUBE[step]!))
    ? 232 + grey : 16 + 36 * steps[0]! + 6 * steps[1]! + steps[2]!;
}

export function createTheme(env: NodeJS.ProcessEnv, colors: ThemeColors = {}, trueColor = getCapabilities().trueColor): Theme {
  const colored = env.NO_COLOR === undefined || env.NO_COLOR === "";
  let tokens: ThemeTokens | undefined;
  /** Text inside that ends its own colour goes back to this one. */
  const paint = (code: string | number): Style => {
    const open = `\x1b[${code}m`;
    return text => text === "" ? "" : `${open}${text.replaceAll("\x1b[39m", open)}\x1b[39m`;
  };
  const hexCode = (hex: string): string => trueColor ? `38;2;${hexChannels(hex).join(";")}` : `38;5;${nearest256(hex)}`;
  /** The user's own choice, then the theme, then the terminal. */
  const foreground = (name: keyof ThemeColors, role: "accent-text" | "ok" | "warn-text" | "bad"): Style => {
    if (!colored) return plain;
    const chosen = colors[name];
    const usual = paint(typeof chosen === "number" ? `38;5;${chosen}` : COLOR_NAMES[chosen ?? USUAL[name]] ?? 39);
    return text => (chosen === undefined && tokens !== undefined ? paint(hexCode(tokens[role])) : usual)(text);
  };
  const bold = sgr(1, 22);
  const faint = sgr(2, 22);
  const dim: Style = text => (tokens === undefined ? faint : paint(hexCode(tokens["text-3"])))(text);
  const accent = foreground("accent", "accent-text");
  const success = foreground("success", "ok");
  const error = foreground("error", "bad");
  const reverse = sgr(7, 27);
  const onBed = (role: ColorToken): Style => sgr(hexCode(tokens![role]).replace("38;", "48;"), 49);
  const warning = foreground("warning", "warn-text");
  return {
    bold,
    dim,
    accent,
    warning,
    colored,
    use(next) { tokens = colored ? next : undefined; },
    reverse,
    success,
    error,
    border: text => (tokens === undefined ? faint : paint(hexCode(tokens.border)))(text),
    selected: text => tokens === undefined ? reverse(text) : onBed("surface-2")(bold(text)),
    added: text => tokens === undefined ? success(text) : onBed("diff-add-bg")(success(text)),
    removed: text => tokens === undefined ? error(text) : onBed("diff-del-bg")(error(text)),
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
