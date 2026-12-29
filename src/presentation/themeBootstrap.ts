// The per-browser theme storage contract shared by the webapp's runtime store
// (webapp/appearance.ts) and the served document's pre-paint bootstrap
// (server.ts). No DOM or host imports: both sides embed or consume this.

import type { ThemeId } from "./themes.js";

/** Stored when "System" is chosen; resolved at apply time. */
export const SYSTEM_THEME_CHOICE = "system" as const;

/** Mocha is the default regardless of the OS setting, so it is never stored. */
export const THEME_STORAGE_KEY = "schaltpult.theme";
export const THEME_DARK_STORAGE_KEY = "schaltpult.theme.dark";
export const THEME_LIGHT_STORAGE_KEY = "schaltpult.theme.light";
export const DEFAULT_THEME: ThemeId = "mocha";
export const DEFAULT_DARK_THEME: ThemeId = "mocha";
export const DEFAULT_LIGHT_THEME: ThemeId = "latte";

const quoted = (value: string): string => JSON.stringify(value);

/**
 * The inline script that reaches the root element before the stylesheet
 * paints. It mirrors appearance.ts: Mocha is the attribute-less default
 * (`dataset.theme` deleted when the resolved id equals DEFAULT_THEME), every
 * other id is written; unknown stored values fall back to the defaults.
 */
export function themeBootstrapScript(themeIds: readonly string[]): string {
  const ids = JSON.stringify(themeIds);
  const theme = quoted(THEME_STORAGE_KEY);
  const darkKey = quoted(THEME_DARK_STORAGE_KEY);
  const lightKey = quoted(THEME_LIGHT_STORAGE_KEY);
  const system = quoted(SYSTEM_THEME_CHOICE);
  const defaultTheme = quoted(DEFAULT_THEME);
  const defaultDark = quoted(DEFAULT_DARK_THEME);
  const defaultLight = quoted(DEFAULT_LIGHT_THEME);
  return `try{var t=localStorage.getItem(${theme}),d=localStorage.getItem(${darkKey}),l=localStorage.getItem(${lightKey}),ids=${ids};var pick=function(v,f){return ids.indexOf(v)<0?f:v};var dark=!!(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);var id=t===${system}?(dark?pick(d,${defaultDark}):pick(l,${defaultLight})):pick(t,${defaultTheme});if(id!==${defaultTheme})document.documentElement.dataset.theme=id}catch{}`;
}
