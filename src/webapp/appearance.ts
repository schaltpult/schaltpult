// Appearance choices are per-browser presentation state, never server-backed
// settings. The theme keys and defaults live in presentation/themeBootstrap.ts
// so the served document's pre-paint script and this runtime store share one
// source of truth; the applied attribute rule lives here.

import { isThemeId, type ThemeId } from "../presentation/themes.js";
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME,
  SYSTEM_THEME_CHOICE,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "../presentation/themeBootstrap.js";
import { safeGet, safeRemove, safeSet } from "./safeStorage.js";

export {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
} from "../presentation/themeBootstrap.js";

export type ThemeChoice = ThemeId | "system";
export type DensityChoice = "extra-dense" | "dense" | "compact" | "comfortable";

export interface ThemeMapping {
  /** Theme used when the OS reports a dark color scheme and System is chosen. */
  dark: ThemeId;
  /** Theme used when the OS reports a light color scheme and System is chosen. */
  light: ThemeId;
}

/** Compact is the default and is stored as the absence of the key. */
export const DENSITY_STORAGE_KEY = "schaltpult.density";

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
  return safeGet(storage, key);
}

function write(storage: AppearanceStorage | undefined, key: string, value: string | null): void {
  if (value === null) safeRemove(storage, key);
  else safeSet(storage, key, value);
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
  const value = read(storage, DENSITY_STORAGE_KEY);
  return value === "extra-dense" || value === "dense" || value === "comfortable" ? value : "compact";
}

export function writeDensity(storage: AppearanceStorage | undefined, density: DensityChoice): void {
  write(storage, DENSITY_STORAGE_KEY, density === "compact" ? null : density);
}

/** The density tokens hang off `#app[data-density]`; the attribute is always
 * explicit, compact included. */
export function applyDensity(appRoot: HTMLElement, density: DensityChoice): void {
  appRoot.dataset.density = density;
}
