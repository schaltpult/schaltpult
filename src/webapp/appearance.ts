// Appearance choices
// are per-browser presentation state, never server-backed settings. The theme
// is also read by the served document's pre-paint bootstrap (server.ts), so the
// keys, the stored values and the applied attribute live here as the one
// source of truth.

import { THEMES, type ThemeId } from "../webview/standalone/tokens.js";

export type ThemeChoice = ThemeId | "system";
export type DensityChoice = "compact" | "comfortable";

export interface ThemeMapping {
  /** Theme used when the OS reports a dark color scheme and System is chosen. */
  dark: ThemeId;
  /** Theme used when the OS reports a light color scheme and System is chosen. */
  light: ThemeId;
}

const SYSTEM_THEME_CHOICE = "system" as const;

/** Mocha is the default regardless of the OS setting, so it is never stored. */
export const THEME_STORAGE_KEY = "schaltpult.theme";
export const THEME_DARK_STORAGE_KEY = "schaltpult.theme.dark";
export const THEME_LIGHT_STORAGE_KEY = "schaltpult.theme.light";
export const DEFAULT_THEME: ThemeId = "mocha";
export const DEFAULT_DARK_THEME: ThemeId = "mocha";
export const DEFAULT_LIGHT_THEME: ThemeId = "latte";

/** Compact is today's geometry, so only Comfortable is stored. */
export const DENSITY_STORAGE_KEY = "schaltpult.density";
const DENSITY_STORED_COMFORTABLE = "comfortable";

const THEME_IDS: ReadonlySet<string> = new Set(THEMES.map(theme => theme.id));

export function isThemeId(value: string | null | undefined): value is ThemeId {
  return value !== null && value !== undefined && THEME_IDS.has(value);
}

/** The subset of `Storage` this module touches. A missing or hostile storage
 * (private mode, a disabled cookie jar) degrades to the defaults. */
export type AppearanceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function browserStorage(): AppearanceStorage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function read(storage: AppearanceStorage | undefined, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: AppearanceStorage | undefined, key: string, value: string | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    /* storage is a hint only */
  }
}

function readThemeId(storage: AppearanceStorage | undefined, key: string, fallback: ThemeId): ThemeId {
  const value = read(storage, key);
  return isThemeId(value) ? value : fallback;
}

/** Absent or unknown values fall back to Mocha; a stored "latte" from the
 * first appearance stage still resolves to Latte. */
export function readTheme(storage: AppearanceStorage | undefined): ThemeChoice {
  const value = read(storage, THEME_STORAGE_KEY);
  return value === SYSTEM_THEME_CHOICE || isThemeId(value) ? value : DEFAULT_THEME;
}

/** Mocha is stored as the absence of the key, so the served bootstrap never
 * has to know a default value; every other choice is stored by id. */
export function writeTheme(storage: AppearanceStorage | undefined, theme: ThemeChoice): void {
  write(storage, THEME_STORAGE_KEY, theme === DEFAULT_THEME ? null : theme);
}

export function readThemeMapping(storage: AppearanceStorage | undefined): ThemeMapping {
  return {
    dark: readThemeId(storage, THEME_DARK_STORAGE_KEY, DEFAULT_DARK_THEME),
    light: readThemeId(storage, THEME_LIGHT_STORAGE_KEY, DEFAULT_LIGHT_THEME),
  };
}

/** The System mapping defaults are not stored, so a theme update can move
 * them without rewriting every browser's preferences. */
export function writeThemeMapping(storage: AppearanceStorage | undefined, mapping: ThemeMapping): void {
  write(storage, THEME_DARK_STORAGE_KEY, mapping.dark === DEFAULT_DARK_THEME ? null : mapping.dark);
  write(storage, THEME_LIGHT_STORAGE_KEY, mapping.light === DEFAULT_LIGHT_THEME ? null : mapping.light);
}

/** System is resolved at apply time; every other choice is its own id. */
export function resolveTheme(choice: ThemeChoice, mapping: ThemeMapping, prefersDark: boolean): ThemeId {
  if (choice !== SYSTEM_THEME_CHOICE) return choice;
  return prefersDark ? mapping.dark : mapping.light;
}

/** The CSS applies a theme through `:root[data-theme="<id>"]`; Mocha is the
 * attribute-less default. */
export function applyTheme(documentElement: HTMLElement, theme: ThemeId): void {
  if (theme === DEFAULT_THEME) delete documentElement.dataset.theme;
  else documentElement.dataset.theme = theme;
}

export function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

/** Calls back when the OS color scheme changes, so System stays live without
 * a reload. Returns the unsubscribe function. */
export function watchSystemTheme(onChange: (prefersDark: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  const listener = (event: MediaQueryListEvent): void => onChange(event.matches);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

export function readDensity(storage: AppearanceStorage | undefined): DensityChoice {
  return read(storage, DENSITY_STORAGE_KEY) === DENSITY_STORED_COMFORTABLE ? "comfortable" : "compact";
}

export function writeDensity(storage: AppearanceStorage | undefined, density: DensityChoice): void {
  write(storage, DENSITY_STORAGE_KEY, density === "comfortable" ? DENSITY_STORED_COMFORTABLE : null);
}

/** The density tokens hang off `#app[data-density]`; the attribute is always
 * explicit, compact included. */
export function applyDensity(appRoot: HTMLElement, density: DensityChoice): void {
  appRoot.dataset.density = density;
}
