// The built-in themes of the web app and the terminal client: colours only.
//
// Catppuccin Mocha, Latte, Macchiato and Frappé (catppuccin/palette 1.8.0, MIT)
// and Tokyo Night plus Tokyo Night Day (folke/tokyonight.nvim v4.14.1,
// Apache-2.0). Published swatches are copied verbatim; only roles no published
// palette has (`*-soft`, `diff-*-bg`, `thought-bg`, shadows, scrim) are blended
// from them.

/** Catppuccin Mocha, the standalone default. Every hex color is a canonical
 * Mocha swatch except the `*-soft` and `diff-*-bg` blends; the scrim, the
 * inset ring and the shadows are derived alpha values. */
export const MOCHA = {
  bg: "#181825",
  surface: "#1e1e2e",
  "surface-2": "#313244",
  "surface-3": "#45475a",
  "thought-bg": "#262636",
  border: "#45475a",
  "border-strong": "#6c7086",
  text: "#cdd6f4",
  "text-2": "#a6adc8",
  "text-3": "#9399b2",
  accent: "#fab387",
  "accent-hover": "#fcc5a3",
  "accent-text": "#fab387",
  focus: "#fab387",
  "accent-soft": "#41363c",
  "on-accent": "#11111b",
  warn: "#f9e2af",
  "warn-text": "#f9e2af",
  "warn-soft": "#3d3940",
  ok: "#a6e3a1",
  "ok-soft": "#313a3e",
  bad: "#f38ba8",
  "bad-soft": "#3c2d3f",
  info: "#89b4fa",
  "info-soft": "#2d334b",
  "diff-add-bg": "#313a3e",
  "diff-add-fg": "#a6e3a1",
  "diff-del-bg": "#3c2d3f",
  "diff-del-fg": "#f38ba8",
  "shadow-color": "rgb(0 0 0 / 0.35)",
  "shadow-1": "0 1px 2px rgb(0 0 0 / 0.35)",
  "shadow-2": "0 2px 8px rgb(0 0 0 / 0.45)",
  "shadow-3": "0 12px 32px rgb(0 0 0 / 0.6)",
  scrim: "rgb(17 17 27 / 0.55)",
  "ring-inset": "rgb(17 17 27 / .35)",
} as const;

/** Catppuccin Latte, opt-in through `:root[data-theme="latte"]`. Canonical
 * swatches, with three documented swaps: surface-2 uses crust so text-2 keeps
 * 4.5:1, and text-3 uses subtext1 (subtext0 fails on base); border-strong uses
 * overlay2. The signal text variants (accent-text, warn-text, ok, bad, info,
 * diff-add-fg, diff-del-fg) are darkened at the same hue because the canonical
 * swatches fail 4.5:1 on Latte's light surfaces. */
export const LATTE: Record<keyof typeof MOCHA, string> = {
  bg: "#e6e9ef",
  surface: "#eff1f5",
  "surface-2": "#dce0e8",
  "surface-3": "#bcc0cc",
  "thought-bg": "#e5e7ee",
  border: "#bcc0cc",
  "border-strong": "#7c7f93",
  text: "#4c4f69",
  "text-2": "#5c5f77",
  "text-3": "#5c5f77",
  accent: "#fe640b",
  "accent-hover": "#fe640b",
  "accent-text": "#aa4407",
  focus: "#aa4407",
  "accent-soft": "#f6dccb",
  "on-accent": "#11111b",
  warn: "#df8e1d",
  "warn-text": "#8a5a0f",
  "warn-soft": "#f1e3cb",
  ok: "#2d751e",
  "ok-soft": "#d9ead3",
  bad: "#bd0e33",
  "bad-soft": "#f3d0d8",
  info: "#0a54e7",
  "info-soft": "#d3def7",
  "diff-add-bg": "#d9ead3",
  "diff-add-fg": "#2d751e",
  "diff-del-bg": "#f3d0d8",
  "diff-del-fg": "#b00d30",
  "shadow-color": "rgb(76 79 105 / 0.08)",
  "shadow-1": "0 1px 2px rgb(76 79 105 / 0.08)",
  "shadow-2": "0 2px 8px rgb(76 79 105 / 0.12)",
  "shadow-3": "0 12px 32px rgb(76 79 105 / 0.18)",
  scrim: "rgb(76 79 105 / 0.28)",
  "ring-inset": "rgb(17 17 27 / .35)",
};

export type ColorToken = keyof typeof MOCHA;

type ThemeScheme = "dark" | "light";
export type ThemeId = "mocha" | "macchiato" | "frappe" | "latte" | "tokyo-night" | "tokyo-day";

export type ThemeTokens = Readonly<Record<ColorToken, string>>;

export interface ThemeDefinition {
  id: ThemeId;
  label: string;
  scheme: ThemeScheme;
  tokens: Record<ColorToken, string>;
}

export const hexChannels = (hex: string): [number, number, number] => [
  Number.parseInt(hex.slice(1, 3), 16),
  Number.parseInt(hex.slice(3, 5), 16),
  Number.parseInt(hex.slice(5, 7), 16),
];

const hexOf = (channels: readonly number[]): string =>
  `#${channels.map(channel => channel.toString(16).padStart(2, "0")).join("")}`;

/** `weight` is the share of `foreground`; 0 keeps the background untouched. */
const blend = (foreground: string, background: string, weight: number): string => {
  const fg = hexChannels(foreground);
  const bg = hexChannels(background);
  return hexOf(fg.map((channel, index) => Math.round(channel * weight + bg[index]! * (1 - weight))));
};

const rgbChannels = (hex: string): string => hexChannels(hex).join(" ");

/** A role source: published swatches only. Derived roles are added by
 * `palette()`. */
interface PaletteSource {
  scheme: ThemeScheme;
  bg: string;
  surface: string;
  surface2: string;
  surface3: string;
  border: string;
  borderStrong: string;
  text: string;
  text2: string;
  text3: string;
  accent: string;
  accentText: string;
  focus: string;
  onAccent: string;
  warn: string;
  warnText: string;
  ok: string;
  bad: string;
  info: string;
}

/** Fills the roles no palette publishes: soft signals, the inline-diff beds,
 * the raised "thinking" surface, shadows and the scrim. Published swatches
 * pass through untouched (the round-2 decision: no contrast tuning). */
function palette(source: PaletteSource): Record<ColorToken, string> {
  const soft = (color: string, weight: number) => blend(color, source.surface, weight);
  const shadow = (darkAlpha: number, lightAlpha: number): string =>
    source.scheme === "dark"
      ? `rgb(0 0 0 / ${darkAlpha})`
      : `rgb(${rgbChannels(source.text)} / ${lightAlpha})`;
  const okSoft = soft(source.ok, 0.14);
  const badSoft = soft(source.bad, 0.14);
  return {
    bg: source.bg,
    surface: source.surface,
    "surface-2": source.surface2,
    "surface-3": source.surface3,
    "thought-bg": blend(source.text, source.surface, 0.05),
    border: source.border,
    "border-strong": source.borderStrong,
    text: source.text,
    "text-2": source.text2,
    "text-3": source.text3,
    accent: source.accent,
    "accent-hover": source.accent,
    "accent-text": source.accentText,
    focus: source.focus,
    "accent-soft": soft(source.accent, 0.16),
    "on-accent": source.onAccent,
    warn: source.warn,
    "warn-text": source.warnText,
    "warn-soft": soft(source.warn, 0.14),
    ok: source.ok,
    "ok-soft": okSoft,
    bad: source.bad,
    "bad-soft": badSoft,
    info: source.info,
    "info-soft": soft(source.info, 0.14),
    "diff-add-bg": okSoft,
    "diff-add-fg": source.ok,
    "diff-del-bg": badSoft,
    "diff-del-fg": source.bad,
    "shadow-color": shadow(0.35, 0.08),
    "shadow-1": `0 1px 2px ${shadow(0.35, 0.08)}`,
    "shadow-2": `0 2px 8px ${shadow(0.45, 0.12)}`,
    "shadow-3": `0 12px 32px ${shadow(0.6, 0.18)}`,
    scrim: source.scheme === "dark" ? `rgb(${rgbChannels(source.onAccent)} / 0.55)` : `rgb(${rgbChannels(source.text)} / 0.28)`,
    "ring-inset": `rgb(${rgbChannels(source.onAccent)} / .35)`,
  };
}

/** Catppuccin Macchiato. Source: catppuccin/palette 1.8.0 (MIT),
 * palette.json `macchiato`. */
const MACCHIATO_SOURCE: PaletteSource = {
  scheme: "dark",
  bg: "#1e2030", surface: "#24273a", surface2: "#363a4f", surface3: "#494d64",
  border: "#494d64", borderStrong: "#6e738d",
  text: "#cad3f5", text2: "#a5adcb", text3: "#939ab7",
  accent: "#f5a97f", accentText: "#f5a97f", focus: "#f5a97f", onAccent: "#181926",
  warn: "#eed49f", warnText: "#eed49f", ok: "#a6da95", bad: "#ed8796", info: "#8aadf4",
};

/** Catppuccin Frappé. Source: catppuccin/palette 1.8.0 (MIT),
 * palette.json `frappe`. */
const FRAPPE_SOURCE: PaletteSource = {
  scheme: "dark",
  bg: "#292c3c", surface: "#303446", surface2: "#414559", surface3: "#51576d",
  border: "#51576d", borderStrong: "#737994",
  text: "#c6d0f5", text2: "#a5adce", text3: "#949cbb",
  accent: "#ef9f76", accentText: "#ef9f76", focus: "#ef9f76", onAccent: "#232634",
  warn: "#e5c890", warnText: "#e5c890", ok: "#a6d189", bad: "#e78284", info: "#8caaee",
};

/** Tokyo Night (night style). Source: folke/tokyonight.nvim v4.14.1
 * (Apache-2.0), extras/lua/tokyonight_night.lua; the night style extends the
 * storm palette with its own three background swatches. */
const TOKYO_NIGHT_SOURCE: PaletteSource = {
  scheme: "dark",
  bg: "#16161e", surface: "#1a1b26", surface2: "#292e42", surface3: "#3b4261",
  border: "#292e42", borderStrong: "#737aa2",
  text: "#c0caf5", text2: "#a9b1d6", text3: "#737aa2",
  accent: "#ff9e64", accentText: "#ff9e64", focus: "#ff9e64", onAccent: "#0c0e14",
  warn: "#e0af68", warnText: "#e0af68", ok: "#9ece6a", bad: "#f7768e", info: "#7aa2f7",
};

/** Tokyo Night Day. Source: folke/tokyonight.nvim v4.14.1 (Apache-2.0),
 * extras/lua/tokyonight_day.lua (the generated day style). `bad` is that
 * style's error swatch (red1), which also reads better than its plain red. */
const TOKYO_DAY_SOURCE: PaletteSource = {
  scheme: "light",
  bg: "#d0d5e3", surface: "#e1e2e7", surface2: "#c4c8da", surface3: "#a1a6c5",
  border: "#b4b5b9", borderStrong: "#68709a",
  text: "#3760bf", text2: "#6172b0", text3: "#6172b0",
  accent: "#b15c00", accentText: "#b15c00", focus: "#b15c00", onAccent: "#e1e2e7",
  warn: "#8c6c3e", warnText: "#8c6c3e", ok: "#587539", bad: "#c64343", info: "#2e7de9",
};

/** Ordered built-in themes. Mocha is the attribute-less `:root` default and
 * the only theme without a `data-theme` block. */
export const THEMES: readonly ThemeDefinition[] = [
  { id: "mocha", label: "Catppuccin Mocha", scheme: "dark", tokens: MOCHA },
  { id: "macchiato", label: "Catppuccin Macchiato", scheme: "dark", tokens: palette(MACCHIATO_SOURCE) },
  { id: "frappe", label: "Catppuccin Frappé", scheme: "dark", tokens: palette(FRAPPE_SOURCE) },
  { id: "latte", label: "Catppuccin Latte", scheme: "light", tokens: LATTE },
  { id: "tokyo-night", label: "Tokyo Night", scheme: "dark", tokens: palette(TOKYO_NIGHT_SOURCE) },
  { id: "tokyo-day", label: "Tokyo Night Day", scheme: "light", tokens: palette(TOKYO_DAY_SOURCE) },
];

export const isThemeId = (value: unknown): value is ThemeId => THEMES.some(theme => theme.id === value);
