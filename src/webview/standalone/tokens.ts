// Design tokens and contrast pairs of the standalone sheet. Split from
// standaloneStyles.ts, which composes it; the themes' colours are in
// src/presentation/themes.ts. The website imports this file: no .css imports here.

import { MOCHA, THEMES, type ColorToken, type ThemeDefinition } from "../../presentation/themes.js";

/** Scheme-neutral type, space, radius and motion values. Exported for the
 * website, whose Head override (website/src/components/Head.astro) emits the
 * same tokens as the app. */
export const SCALE = {
  "font-sans": '"Inter var", system-ui, -apple-system, "Segoe UI", sans-serif',
  "font-mono": '"JetBrains Mono", ui-monospace, "SFMono-Regular", Menlo, monospace',
  "text-xs": "11.5px",
  "text-sm": "12.5px",
  "text-md": "14px",
  "text-lg": "16px",
  "text-xl": "20px",
  leading: "1.55",
  "leading-tight": "1.3",
  1: "4px",
  2: "8px",
  3: "12px",
  4: "16px",
  5: "20px",
  6: "24px",
  8: "32px",
  "radius-sm": "6px",
  "radius-md": "8px",
  "radius-lg": "12px",
  "radius-pill": "999px",
  ease: "cubic-bezier(.2, .7, .2, 1)",
  fast: "120ms",
  med: "200ms",
} as const;

/** Every foreground/background pair the standalone surfaces use, with the
 * WCAG minimum: 4.5:1 for text, 3:1 for boundaries, focus rings and icons. */
export const PAIRS: ReadonlyArray<readonly [ColorToken, ColorToken, number]> = [
  ["text", "bg", 4.5],
  ["text", "surface", 4.5],
  ["text", "surface-2", 4.5],
  ["text-2", "bg", 4.5],
  ["text-2", "surface", 4.5],
  ["text-2", "surface-2", 4.5],
  ["text-2", "thought-bg", 4.5],
  ["text-3", "bg", 4.5],
  ["text-3", "surface", 4.5],
  ["text-3", "thought-bg", 4.5],
  // Selection and badges sit on accent-soft; list/row hover sits on surface-2
  // (surface-3 is reserved for pressed states and carries no text pairs).
  ["text", "accent-soft", 4.5],
  ["text-2", "accent-soft", 4.5],
  ["on-accent", "accent", 4.5],
  ["on-accent", "warn", 4.5],
  ["accent-text", "surface", 4.5],
  ["accent-text", "accent-soft", 4.5],
  ["warn-text", "surface", 4.5],
  ["warn-text", "warn-soft", 4.5],
  ["ok", "surface", 4.5],
  ["ok", "ok-soft", 4.5],
  ["bad", "surface", 4.5],
  ["bad", "bad-soft", 4.5],
  ["info", "surface", 4.5],
  ["info", "info-soft", 4.5],
  ["diff-add-fg", "diff-add-bg", 4.5],
  ["diff-del-fg", "diff-del-bg", 4.5],
  ["border-strong", "bg", 3],
  ["border-strong", "surface", 3],
  ["border-strong", "thought-bg", 3],
  ["focus", "bg", 3],
  ["focus", "surface", 3],
  ["focus", "surface-2", 3],
];

const decl = (tokens: Readonly<Record<string, string>>): string =>
  Object.entries(tokens).map(([name, value]) => `--acp-${name}: ${value};`).join(" ");

const themeBlock = (theme: ThemeDefinition): string =>
  `:root[data-theme="${theme.id}"] { color-scheme: ${theme.scheme}; ${decl(theme.tokens)} }`;

/** The design-token layer the browser owns. Mocha applies unconditionally
 * (the attribute-less default); every other built-in theme applies through
 * `data-theme="<id>"`, resolved before first paint by server.ts. */
export const STANDALONE_DESIGN_TOKENS = `
  /* The two bundled Latin variable faces (font-src 'self'); system fallbacks
     come from --acp-font-sans / --acp-font-mono. */
  @font-face {
    font-family: "Inter var";
    font-style: normal;
    font-weight: 100 900;
    font-display: swap;
    src: url("/fonts/inter.woff2") format("woff2");
  }
  @font-face {
    font-family: "JetBrains Mono";
    font-style: normal;
    font-weight: 100 800;
    font-display: swap;
    src: url("/fonts/mono.woff2") format("woff2");
  }
  :root {
    color-scheme: dark;
    ${decl(MOCHA)}
    ${decl(SCALE)}
  }
  ${THEMES.filter(theme => theme.id !== "mocha").map(themeBlock).join("\n")}
  @media (prefers-reduced-motion: reduce) {
    :root { --acp-fast: 0ms; --acp-med: 0ms; }
  }
`;
