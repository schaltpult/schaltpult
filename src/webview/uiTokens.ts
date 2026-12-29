// The shared UI token set (`--ui-*`): ONE name per meaning, used by the shared
// stylesheets PANEL_STYLES, OVERVIEW_STYLES and AGENTS_STYLES. Each host maps
// the same names onto its own values; that difference is the two named maps
// below, never a second copy of the rules.
//
//   VS Code  VSCODE_UI_TOKENS   colour roles = `--vscode-*` theme variables with
//                               the fallbacks the rules used; sizes, spacing,
//                               radii, line heights = the literals the rules
//                               used; elevation none (the popup keeps the
//                               widget shadow it always had).
//   Browser  BROWSER_UI_TOKENS  colour roles = the `--acp-*` design tokens (the
//                               same values the `--vscode-*` remap in
//                               standalone/tokens.ts resolves to); sizes, spacing,
//                               radii = the same literals as VS Code, so the
//                               shared rules look as they did; the font sizes
//                               are the browser's remapped `--vscode-ui-font-*`.
//
// Groups: space (padding/margin/gap scale), radius, size (control and row
// heights), type (UI font, mono font, text sizes), leading (line heights), motion,
// elevation, and colour roles (text, border, focus, surface, accent, status).
// Overview and agents are separate webviews: each layer exports its rules
// with the VS Code block in front, so each defines every token it uses. The
// browser stylesheet takes the rule bodies and defines the block once.

/** Names without the `--ui-` prefix, grouped by meaning. */
const UI_TOKEN_GROUPS = {
  space: ["space-xxs", "space-xs", "space-sm", "space-md", "space-lg", "space-xl", "space-2xl", "space-3xl", "row-pad-y"],
  radius: ["radius-sm", "radius-md", "radius-lg", "radius-control", "radius-card", "radius-sheet", "radius-pill"],
  size: ["control-height", "control-height-sm", "control-height-md", "control-height-lg", "row-height"],
  type: ["font-ui", "font-mono", "text-xs", "text-compact", "text-note", "text-sm", "text-md", "text-base", "text-xl"],
  leading: ["leading-tight", "leading-normal", "leading-relaxed", "leading-prose", "leading-body"],
  motion: ["duration-fast", "duration-medium", "ease"],
  elevation: ["elevation-card", "elevation-raised", "elevation-popup", "elevation-modal"],
  text: ["text", "text-muted", "text-subtle", "text-selected", "text-on-accent", "text-badge", "text-button-secondary", "link"],
  border: ["border", "border-input", "border-dropdown", "border-warning", "border-error", "border-strong", "focus"],
  surface: ["surface-panel", "surface-widget", "surface-thought", "surface-sunken", "surface-warning", "surface-code", "surface-menu", "surface-input", "surface-dropdown", "surface-button-secondary", "surface-badge", "hover", "selected", "selected-neutral", "selected-edge"],
  accent: ["accent", "accent-hover", "accent-soft", "accent-text", "ring-inset"],
  status: ["error", "error-soft", "error-marker", "failed", "warning", "attention", "success", "success-soft", "info", "info-soft", "diff-add-bg", "diff-add-fg", "diff-del-bg", "diff-del-fg"],
} as const;

export type UiTokenName = (typeof UI_TOKEN_GROUPS)[keyof typeof UI_TOKEN_GROUPS][number];

export const UI_TOKEN_NAMES: readonly UiTokenName[] = Object.values(UI_TOKEN_GROUPS).flat();

/** Same literals in both hosts: the shared rules' own scale. */
const SHARED_SCALE = {
  "space-xxs": "2px",
  "space-xs": "4px",
  "space-sm": "6px",
  "space-md": "8px",
  "space-lg": "12px",
  "space-xl": "16px",
  "space-2xl": "20px",
  "space-3xl": "24px",
  "radius-card": "8px",
  "radius-sheet": "12px",
  "radius-sm": "2px",
  "radius-md": "3px",
  "radius-lg": "4px",
  "control-height": "24px",
  "control-height-sm": "20px",
  "control-height-md": "28px",
  "control-height-lg": "32px",
  "row-height": "24px",
  "text-note": "12px",
  "leading-tight": "1.3",
  "leading-normal": "1.4",
  "leading-relaxed": "1.5",
  "leading-prose": "1.6",
} as const;

const SURFACE = "var(--vscode-panel-background, var(--vscode-editor-background))";
/** A colour as a tint on the panel surface: the browser's `*-soft` roles are the colour
 * blended into the surface at this share, so the VS Code ones follow the theme too. */
const soft = (colour: string, pct: number): string => `color-mix(in srgb, ${colour} ${pct}%, ${SURFACE})`;
/** List-safe "no shadow": rules write `inset ..., var(--ui-elevation-card)`. */
const NO_SHADOW = "0 0 0 0 transparent";
const INFO = "var(--vscode-editorInfo-foreground, var(--vscode-textLink-foreground))";

/** The VS Code host: theme variables, VS Code's own fonts and base text sizes, the browser's
 * spacing, radii, line heights and motion, no shadows. */
export const VSCODE_UI_TOKENS: Readonly<Record<UiTokenName, string>> = {
  ...SHARED_SCALE,
  "font-ui": "var(--vscode-font-family)",
  "font-mono": "var(--vscode-editor-font-family, monospace)",
  "text-xs": "var(--vscode-ui-font-size2, 11px)",
  "text-compact": "var(--vscode-ui-font-size2, 11px)",
  "text-xl": "var(--vscode-ui-font-size1, 13px)",
  "leading-body": "1.55",
  "duration-fast": "120ms",
  "duration-medium": "200ms",
  ease: "cubic-bezier(.2, .7, .2, 1)",
  "surface-warning": soft("var(--ui-border-warning)", 14),
  "text-sm": "var(--vscode-ui-font-size2, 11px)",
  "text-md": "var(--vscode-ui-font-size1, 13px)",
  "text-base": "var(--vscode-font-size, 13px)",
  "radius-control": "6px",
  "radius-pill": "999px",
  "elevation-card": NO_SHADOW,
  "elevation-raised": "none",
  "elevation-popup": "0 2px 8px var(--vscode-widget-shadow)",
  "elevation-modal": "none",
  text: "var(--vscode-foreground)",
  "text-muted": "var(--vscode-descriptionForeground)",
  "text-subtle": "var(--vscode-descriptionForeground)",
  "text-selected": "var(--vscode-list-activeSelectionForeground)",
  "text-on-accent": "var(--vscode-button-foreground)",
  "text-badge": "var(--vscode-badge-foreground)",
  "text-button-secondary": "var(--vscode-button-secondaryForeground, var(--vscode-foreground))",
  link: "var(--vscode-textLink-foreground)",
  border: "var(--vscode-panel-border)",
  "border-input": "var(--vscode-input-border, var(--vscode-panel-border))",
  "border-dropdown": "var(--vscode-dropdown-border, var(--vscode-panel-border))",
  "border-warning": "var(--vscode-inputValidation-warningBorder, orange)",
  "border-error": "var(--vscode-inputValidation-errorBorder, var(--vscode-testing-iconFailed, red))",
  focus: "var(--vscode-focusBorder)",
  "surface-panel": "var(--vscode-panel-background, var(--vscode-editor-background))",
  "surface-widget": "var(--vscode-editorWidget-background, var(--vscode-editor-background))",
  "surface-sunken": "var(--vscode-list-hoverBackground)",
  "surface-thought": `color-mix(in srgb, var(--vscode-foreground) 5%, ${SURFACE})`,
  "surface-code": "var(--vscode-textCodeBlock-background)",
  "surface-menu": "var(--vscode-menu-background, var(--vscode-sideBar-background))",
  "surface-input": "var(--vscode-input-background)",
  "surface-dropdown": "var(--vscode-dropdown-background, var(--vscode-input-background))",
  "surface-button-secondary": "var(--vscode-button-secondaryBackground, var(--vscode-editorWidget-background, transparent))",
  "surface-badge": "var(--vscode-badge-background)",
  hover: "var(--vscode-list-hoverBackground)",
  selected: "var(--vscode-list-activeSelectionBackground)",
  "selected-neutral": "var(--vscode-list-inactiveSelectionBackground, var(--vscode-list-hoverBackground))",
  "selected-edge": "var(--vscode-focusBorder)",
  accent: "var(--vscode-button-background)",
  "accent-hover": "var(--vscode-button-hoverBackground, var(--vscode-button-background))",
  error: "var(--vscode-errorForeground)",
  "error-marker": "var(--vscode-editorError-foreground)",
  failed: "var(--vscode-testing-iconFailed, red)",
  warning: "var(--vscode-list-warningForeground, orange)",
  attention: "var(--vscode-charts-yellow, var(--vscode-editorWarning-foreground))",
  success: "var(--vscode-testing-iconPassed, green)",
  info: INFO,
  "error-soft": soft("var(--ui-error)", 14),
  "success-soft": soft("var(--ui-success)", 14),
  "info-soft": soft("var(--ui-info)", 14),
  "accent-soft": soft("var(--ui-accent)", 16),
  "accent-text": "var(--vscode-textLink-foreground)",
  "border-strong": "var(--vscode-editorWidget-border, var(--vscode-panel-border))",
  "ring-inset": "color-mix(in srgb, var(--vscode-button-foreground) 35%, transparent)",
  "diff-add-bg": soft("var(--ui-success)", 14),
  "diff-add-fg": "var(--ui-success)",
  "diff-del-bg": soft("var(--ui-error)", 14),
  "diff-del-fg": "var(--ui-error)",
  "row-pad-y": "0px",
};

/** The browser host: the `--acp-*` design tokens (themes included) feed the
 * same names. */
export const BROWSER_UI_TOKENS: Readonly<Record<UiTokenName, string>> = {
  ...SHARED_SCALE,
  "font-ui": "var(--acp-font-sans)",
  "font-mono": "var(--acp-font-mono)",
  "text-xs": "var(--acp-text-xs)",
  "text-compact": "var(--acp-text-sm)",
  "text-xl": "var(--acp-text-xl)",
  "leading-body": "var(--acp-leading)",
  "duration-fast": "var(--acp-fast)",
  "duration-medium": "var(--acp-med)",
  ease: "var(--acp-ease)",
  "surface-warning": "var(--acp-warn-soft)",
  "text-sm": "var(--vscode-ui-font-size2)",
  "text-md": "var(--vscode-ui-font-size1)",
  "text-base": "var(--vscode-font-size)",
  "radius-control": "var(--acp-radius-sm)",
  "radius-pill": "var(--acp-radius-pill)",
  "elevation-card": "var(--acp-shadow-1)",
  "elevation-popup": "0 2px 8px var(--acp-shadow-color)",
  "elevation-modal": "var(--acp-shadow-3)",
  text: "var(--acp-text)",
  "text-muted": "var(--acp-text-2)",
  "text-subtle": "var(--acp-text-3)",
  "text-selected": "var(--acp-text)",
  "text-on-accent": "var(--acp-on-accent)",
  "text-badge": "var(--acp-text)",
  "text-button-secondary": "var(--acp-text)",
  link: "var(--acp-info)",
  border: "var(--acp-border)",
  "border-input": "var(--acp-border)",
  "border-dropdown": "var(--acp-border)",
  "border-warning": "var(--acp-warn)",
  "border-error": "var(--acp-bad)",
  focus: "var(--acp-focus)",
  "surface-panel": "var(--acp-surface)",
  "surface-widget": "var(--acp-surface-2)",
  "surface-sunken": "var(--acp-surface-3)",
  "surface-code": "var(--acp-surface-2)",
  "surface-menu": "var(--acp-surface)",
  "surface-input": "var(--acp-surface)",
  "surface-dropdown": "var(--acp-surface)",
  "surface-button-secondary": "var(--acp-surface)",
  "surface-badge": "var(--acp-accent-soft)",
  hover: "var(--acp-surface-2)",
  selected: "var(--acp-accent-soft)",
  "selected-neutral": "var(--acp-surface-2)",
  "selected-edge": "var(--acp-border-strong)",
  accent: "var(--acp-accent)",
  "accent-hover": "var(--acp-accent-hover)",
  error: "var(--acp-bad)",
  "error-marker": "var(--acp-bad)",
  failed: "var(--acp-bad)",
  warning: "var(--acp-warn-text)",
  attention: "var(--acp-warn-text)",
  success: "var(--acp-ok)",
  info: "var(--acp-info)",
  "error-soft": "var(--acp-bad-soft)",
  "success-soft": "var(--acp-ok-soft)",
  "info-soft": "var(--acp-info-soft)",
  "accent-soft": "var(--acp-accent-soft)",
  "accent-text": "var(--acp-accent-text)",
  "border-strong": "var(--acp-border-strong)",
  "ring-inset": "var(--acp-ring-inset)",
  "surface-thought": "var(--acp-thought-bg)",
  "diff-add-bg": "var(--acp-diff-add-bg)",
  "diff-add-fg": "var(--acp-diff-add-fg)",
  "diff-del-bg": "var(--acp-diff-del-bg)",
  "diff-del-fg": "var(--acp-diff-del-fg)",
  /* standalone/density.css redefines this and the scale for Dense and Comfortable. */
  "row-pad-y": "0px",
  "elevation-raised": "var(--acp-shadow-2)",
};

/** `:root { --ui-*: ...; }` for one host's map. */
export const uiTokenBlock = (map: Readonly<Record<UiTokenName, string>>): string =>
  `:root { ${UI_TOKEN_NAMES.map(name => `--ui-${name}: ${map[name]};`).join(" ")} }\n`;

/** The VS Code block: the tokens plus the reduced-motion override the browser gets from
 * its `--acp-fast`/`--acp-med`. */
export const vscodeUiTokenBlock = (): string =>
  `${uiTokenBlock(VSCODE_UI_TOKENS)}@media (prefers-reduced-motion: reduce) { :root { --ui-duration-fast: 0ms; --ui-duration-medium: 0ms; } }\n`;
