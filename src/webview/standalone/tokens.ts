// Design tokens, contrast pairs and the VS Code token remap of the standalone
// sheet. Split from standaloneStyles.ts, which composes it; the themes'
// colours are in src/presentation/themes.ts.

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

/** Maps the shared renderer's `--vscode-*` references onto the design tokens,
 * so the shared sheets pick up the browser palette without being edited. The
 * standalone sheet is the only consumer; the VSIX keeps its editor theme. */
export const STANDALONE_TOKENS = `
  :root {
    --vscode-font-family: var(--acp-font-sans);
    --vscode-editor-font-family: var(--acp-font-mono);
    --vscode-font-size: 14px;
    --vscode-ui-font-size1: 15px;
    --vscode-ui-font-size2: 12px;
    --vscode-foreground: var(--acp-text);
    --vscode-descriptionForeground: var(--acp-text-2);
    --vscode-panel-border: var(--acp-border);
    --vscode-panel-background: var(--acp-surface);
    --vscode-editor-background: var(--acp-surface);
    --vscode-editorWidget-background: var(--acp-surface-2);
    --vscode-editorWidget-border: var(--acp-border-strong);
    --vscode-input-background: var(--acp-surface);
    --vscode-input-foreground: var(--acp-text);
    --vscode-input-border: var(--acp-border);
    --vscode-button-background: var(--acp-accent);
    --vscode-button-foreground: var(--acp-on-accent);
    --vscode-button-hoverBackground: var(--acp-accent-hover);
    --vscode-button-secondaryBackground: var(--acp-surface);
    --vscode-button-secondaryForeground: var(--acp-text);
    --vscode-dropdown-background: var(--acp-surface);
    --vscode-dropdown-foreground: var(--acp-text);
    --vscode-dropdown-border: var(--acp-border);
    --vscode-focusBorder: var(--acp-focus);
    --vscode-list-hoverBackground: var(--acp-surface-2);
    --vscode-list-activeSelectionBackground: var(--acp-accent-soft);
    --vscode-list-activeSelectionForeground: var(--acp-text);
    --vscode-list-inactiveSelectionBackground: var(--acp-surface-2);
    --vscode-list-warningForeground: var(--acp-warn-text);
    --vscode-textLink-foreground: var(--acp-info);
    --vscode-textCodeBlock-background: var(--acp-surface-2);
    --vscode-badge-background: var(--acp-accent-soft);
    --vscode-badge-foreground: var(--acp-text);
    --vscode-inputValidation-warningBorder: var(--acp-warn);
    --vscode-inputValidation-errorBorder: var(--acp-bad);
    --vscode-inputValidation-errorBackground: var(--acp-bad-soft);
    --vscode-inputValidation-warningBackground: var(--acp-warn-soft);
    --vscode-inputValidation-infoBackground: var(--acp-info-soft);
    --vscode-editorInfo-foreground: var(--acp-info);
    --vscode-sideBar-background: var(--acp-surface-2);
    --vscode-editorWarning-foreground: var(--acp-warn-text);
    --vscode-charts-yellow: var(--acp-warn-text);
    --vscode-editorError-foreground: var(--acp-bad);
    --vscode-errorForeground: var(--acp-bad);
    --vscode-testing-iconPassed: var(--acp-ok);
    --vscode-testing-iconFailed: var(--acp-bad);
    --vscode-activityBarBadge-background: var(--acp-accent);
    --vscode-menu-background: var(--acp-surface);
    --vscode-widget-shadow: var(--acp-shadow-color);
    /* 47-08 (UI-SPEC §3): shell geometry is declared once, here. */
    --shell-header-height: 44px;
    --shell-rail-width: 300px;
    --shell-rail-min: 240px;
    --shell-rail-max: 1600px;
    --shell-region-min: 160px;
    --shell-separator-size: 8px;
    --shell-strip-width: 48px;
    /* Round 3 mobile tab bar: 56px of taps plus the device's bottom inset. */
    --shell-tab-bar-height: calc(56px + env(safe-area-inset-bottom, 0px));
    --shell-chat-min: 240px;
    --shell-drawer-width: 420px;
    /* 53-04 (UI-SPEC §3/§6.2): the Files column geometry, declared once. */
    --shell-files-width: 360px;
    --shell-files-min: 240px;
    --shell-files-max: 1600px;
    --shell-files-tree-max: 240px;
    --shell-badge-radius: 999px;
    /* The scrim is a colour, not geometry: each palette names its own. */
    --shell-scrim: var(--acp-scrim);
    /* 48-11 (UI-SPEC §3/§7.4): two 40px strip rows plus the first row's
       border, then the list scrolls. */
    --shell-request-row: 40px;
    --shell-request-list-max: 84px;
    /* 49-15 (UI-SPEC §3/§10.5): exactly three 40px rejected-work rows; the list
       scrolls after three, so the heading and the Restore column never move. */
    --shell-rejected-list-max: 120px;
    /* 51-07 (UI-SPEC §3/§7.2): three derived collapsed failed-work rows at each
       breakpoint — 3 × 40px above 480px, 3 × 120px at ≤480px. */
    --shell-failed-list-max: 120px;
    --shell-failed-list-max-narrow: 360px;
  }
  [hidden] { display: none !important; }
  /* 46-05: browser auth card — manual guidance, disclosures and copy status.
     The VSIX keeps PANEL_STYLES only, so its terminal-waiting card is untouched. */
  [data-role="auth-card"] .auth-title { font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  [data-role="auth-card"] .auth-title-failure,
  [data-role="auth-card"] .auth-guidance-failure { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="auth-card"] .auth-guidance { margin: var(--acp-1) 0; line-height: 1.5; overflow-wrap: anywhere; }
  [data-role="auth-card"] .auth-manual-group { margin-top: var(--acp-4); }
  [data-role="auth-card"] .auth-manual-heading { font-weight: 600; line-height: 1.3; color: var(--vscode-list-warningForeground); }
  [data-role="auth-card"] .auth-manual { margin-top: var(--acp-2); }
  [data-role="auth-card"] .auth-manual-name { font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  [data-role="auth-card"] .auth-manual-desc { font-size: var(--vscode-ui-font-size2); line-height: 1.4; color: var(--vscode-descriptionForeground); }
  [data-role="auth-card"] .auth-manual-guidance { margin: var(--acp-1) 0; font-size: var(--vscode-ui-font-size2); line-height: 1.4; color: var(--vscode-descriptionForeground); }
  [data-role="auth-card"] .auth-region { margin: var(--acp-1) 0 var(--acp-2); }
  [data-role="auth-card"] .auth-field-label,
  [data-role="auth-card"] .auth-env-caption { font-size: var(--vscode-ui-font-size2); line-height: 1.4; color: var(--vscode-descriptionForeground); }
  [data-role="auth-card"] .auth-value,
  [data-role="auth-card"] .auth-args li,
  [data-role="auth-card"] .auth-env-list li { font-family: var(--vscode-editor-font-family); font-size: var(--vscode-ui-font-size2); line-height: 1.5; overflow-wrap: anywhere; }
  [data-role="auth-card"] .auth-args,
  [data-role="auth-card"] .auth-env-list { margin: var(--acp-1) 0; padding-inline-start: var(--acp-5); }
  [data-role="auth-card"] .auth-args-none,
  [data-role="auth-card"] .auth-env-none { font-size: var(--vscode-ui-font-size2); line-height: 1.4; color: var(--vscode-descriptionForeground); }
  [data-role="auth-card"] [data-role="auth-status"] { margin: var(--acp-1) 0; line-height: 1.5; overflow-wrap: anywhere; }
  [data-role="auth-card"] [data-role="auth-status"][data-result="failed"] { color: var(--vscode-inputValidation-errorBorder); }
  [data-role="auth-required-row"] { display: flex; flex-wrap: wrap; gap: var(--acp-2); align-items: center; margin: 6px 0; }
  /* 47-08 (41 B-01..B-06, W-01..W-15): the Projects drawer is a real section,
     recents rows are cards, badges are chips and actions wrap at 320/375. */
  #projects-shell { overflow-y: auto; overflow-x: hidden; }
  #projects-heading, #configuration-heading { margin: 0; font-size: var(--acp-text-lg); font-weight: 600;
    line-height: 1.3; }
  #projects-link:hover, #projects-link:focus-visible { text-decoration: underline; }
  #recents-loading, #project-message, #canonical-dir { margin: 0; overflow-wrap: anywhere; }
  #canonical-dir { font-family: var(--vscode-editor-font-family); font-size: 12px; color: var(--vscode-descriptionForeground); }
  .recents-empty-title { margin: 0; font-size: var(--acp-text-xl); font-weight: 600; overflow-wrap: anywhere; }
  .recents-empty-body { margin: var(--acp-1) 0 0; font-size: 12px; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  .recents-name { grid-column: 1 / -1; font-size: var(--acp-text-md); font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
  .recents-path { grid-column: 1 / -1; font-family: var(--vscode-editor-font-family); font-size: 12px; line-height: 1.5; color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; word-break: break-word; }
  .recents-last-opened { grid-column: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  #recents [data-badge] { grid-column: 2; justify-self: end; align-self: start; padding: 2px var(--acp-2); border-radius: var(--shell-badge-radius); border: 1px solid transparent; font-size: 12px; line-height: 1.4; white-space: nowrap; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
  #recents [data-badge="missing"] { background: transparent; color: var(--vscode-list-warningForeground); border-color: var(--vscode-inputValidation-warningBorder); }
  /* .open-recent / .open-in-new-tab / .forget-project: STANDALONE_COMPONENTS. */
  .recents-hint { grid-column: 1 / -1; margin: 0; font-size: 12px; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  #recents li[data-project-id][data-highlight="true"],
  #recents li[data-project-id][data-preselected="true"],
  #recents li[data-project-id][data-current="true"] { border-left: 2px solid var(--vscode-focusBorder); }
  #catalog-error, #configuration-raw-refusal { margin: 0; color: var(--vscode-inputValidation-errorBorder);
    overflow-wrap: anywhere; }
  /* 47-08 (42 B-01..B-10, W-01..W-18): agent definition rows/status/inputs in the drawer. */
  #configuration-shell { min-width: 0; }
  #configuration-panel { display: grid; gap: var(--acp-2); padding: var(--acp-4); border: 1px solid var(--vscode-panel-border); border-radius: var(--acp-radius-md); background: var(--vscode-panel-background); min-width: 0; }
  #configuration-form-title { margin: 0; font-size: var(--acp-text-md); font-weight: 600; line-height: 1.3; }
  #configuration-status { margin: 0; }
  #configuration-status[data-result="refused"], #configuration-status[data-result="stale"], #configuration-status[data-result="partial"] { color: var(--vscode-inputValidation-errorBorder); }
  #configuration-status[data-result="saved"], #configuration-status[data-result="removed"], #configuration-status[data-result="current"] { color: var(--vscode-textLink-foreground); }
  #configuration-status[data-result="pending"] { color: var(--vscode-descriptionForeground); }
  #configuration-empty { margin: 0; color: var(--vscode-descriptionForeground); }
  #configuration-agent-definitions { list-style: none; margin: 0; padding: 0; display: grid; gap: var(--acp-2); min-width: 0; }
  #configuration-agent-definitions[hidden] { display: none; }
  .configuration-row { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: var(--acp-1) var(--acp-2); padding: var(--acp-2) 0; border-top: 1px solid var(--vscode-panel-border); list-style: none; min-width: 0; }
  .configuration-row:first-child { border-top: 0; padding-top: 0; }
  .configuration-scope-badge { justify-self: start; align-self: start; padding: 2px var(--acp-2); border-radius: var(--shell-badge-radius); background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 12px; line-height: 1.4; white-space: nowrap; }
  .configuration-scope-badge[data-scope="project"] { border: 1px solid var(--vscode-focusBorder); }
  .configuration-summary { min-width: 0; font-size: var(--acp-text-md); line-height: 1.5; overflow-wrap: anywhere; }
  .configuration-lossy { grid-column: 1 / -1; margin: 0; font-size: 12px; line-height: 1.4; color: var(--vscode-list-warningForeground); overflow-wrap: anywhere; }
  /* .configuration-row / #configuration-form / #configuration-removal buttons:
     STANDALONE_COMPONENTS. */
  .configuration-layers { grid-column: 1 / -1; }
  .configuration-layers summary { min-height: 32px; display: flex; align-items: center; cursor: pointer; }
  .configuration-layers ul { margin: var(--acp-1) 0; padding-inline-start: var(--acp-5); overflow-wrap: anywhere; }
  #configuration-form { display: grid; gap: var(--acp-2); max-width: 640px; min-width: 0; }
  #configuration-form label { font-size: var(--acp-text-sm); font-weight: 500; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  .configuration-hint { margin: 0; font-size: 12px; line-height: 1.4; color: var(--vscode-descriptionForeground); }
  #configuration-form input[type="text"], #configuration-form select,
  #configuration-env input { min-width: 0; }
  #configuration-args .arg-rows { display: flex; flex-direction: column; gap: var(--acp-2); max-height: 40vh; overflow-y: auto; }
  #configuration-args textarea.arg-input { width: 100%; box-sizing: border-box; resize: vertical; min-height: 32px;
    white-space: pre-wrap; overflow-wrap: anywhere; }
  #configuration-args .arg-row-head { display: flex; align-items: center; gap: var(--acp-2); }
  #configuration-env .env-row, #configuration-form [data-role="configuration-env-row"] { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: var(--acp-2); }
  #configuration-preview { margin: 0; font-family: var(--vscode-editor-font-family); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
  #configuration-raw { width: 100%; box-sizing: border-box; min-height: 8em;
    font-family: var(--vscode-editor-font-family); font-size: 12px; line-height: 1.5; overflow-wrap: anywhere; }
  #configuration-notice, #configuration-store-notice, #configuration-conflict, #configuration-removal {
    padding: var(--acp-2) var(--acp-3); border: 1px solid var(--vscode-inputValidation-warningBorder);
    border-radius: var(--acp-radius-md); overflow-wrap: anywhere; }
  #configuration-removal { display: grid; gap: var(--acp-2); }
  #configuration-notice:empty, #configuration-store-notice:empty, #configuration-conflict:empty { display: none; }
`;
