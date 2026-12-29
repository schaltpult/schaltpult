// The server's pre-paint theme bootstrap and the webapp's runtime appearance
// store share one set of keys and defaults (presentation/themeBootstrap.ts).

import assert from "node:assert/strict";
import vm from "node:vm";
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
  readTheme,
  resolveTheme,
  type AppearanceStorage,
} from "../src/webapp/appearance.js";
import {
  DEFAULT_DARK_THEME as BOOT_DEFAULT_DARK,
  DEFAULT_LIGHT_THEME as BOOT_DEFAULT_LIGHT,
  DEFAULT_THEME as BOOT_DEFAULT,
  THEME_DARK_STORAGE_KEY as BOOT_DARK_KEY,
  THEME_LIGHT_STORAGE_KEY as BOOT_LIGHT_KEY,
  THEME_STORAGE_KEY as BOOT_KEY,
  themeBootstrapScript,
} from "../src/presentation/themeBootstrap.js";
import { THEMES } from "../src/presentation/themes.js";

function memoryStorage(initial: Record<string, string> = {}): AppearanceStorage {
  const entries = new Map(Object.entries(initial));
  return {
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: (key) => { entries.delete(key); },
  };
}

type BootOutcome = { theme: string | undefined; dataset: Record<string, string | undefined> };

function runBootstrap(stored: Record<string, string>, prefersDark: boolean): BootOutcome {
  const dataset: Record<string, string | undefined> = {};
  const context = {
    localStorage: { getItem: (key: string) => stored[key] ?? null },
    window: { matchMedia: () => ({ matches: prefersDark }) },
    document: { documentElement: { dataset } },
  };
  vm.runInNewContext(themeBootstrapScript(THEMES.map((theme) => theme.id)), context);
  return { theme: dataset.theme, dataset };
}

describe("theme bootstrap shares appearance's constants", () => {
  it("exports the same keys and defaults as webapp/appearance", () => {
    assert.equal(BOOT_KEY, THEME_STORAGE_KEY);
    assert.equal(BOOT_DARK_KEY, THEME_DARK_STORAGE_KEY);
    assert.equal(BOOT_LIGHT_KEY, THEME_LIGHT_STORAGE_KEY);
    assert.equal(BOOT_DEFAULT, DEFAULT_THEME);
    assert.equal(BOOT_DEFAULT_DARK, DEFAULT_DARK_THEME);
    assert.equal(BOOT_DEFAULT_LIGHT, DEFAULT_LIGHT_THEME);
  });

  it("interpolates the passed theme ids and defaults into the exact script", () => {
    const script = themeBootstrapScript(THEMES.map((theme) => theme.id));
    assert.equal(
      script,
      'try{var t=localStorage.getItem("schaltpult.theme"),d=localStorage.getItem("schaltpult.theme.dark"),l=localStorage.getItem("schaltpult.theme.light"),ids=["mocha","macchiato","frappe","latte","tokyo-night","tokyo-day"];var pick=function(v,f){return ids.indexOf(v)<0?f:v};var dark=!!(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);var id=t==="system"?(dark?pick(d,"mocha"):pick(l,"latte")):pick(t,"mocha");if(id!=="mocha")document.documentElement.dataset.theme=id}catch{}',
    );
  });

  it("applies the stored theme and deletes the attribute for the default, like applyTheme", () => {
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "latte" }, false).theme, "latte");
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: DEFAULT_THEME }, false).theme, undefined);
    assert.equal(runBootstrap({}, false).theme, undefined);
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "unknown" }, false).theme, undefined);
  });

  it("resolves System through the stored mapping and defaults", () => {
    // Mocha is attribute-less: a resolved default leaves dataset.theme unset.
    const attribute = (theme: string): string | undefined => theme === DEFAULT_THEME ? undefined : theme;
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "system" }, true).theme, attribute(DEFAULT_DARK_THEME));
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "system" }, false).theme, attribute(DEFAULT_LIGHT_THEME));
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "system", [THEME_DARK_STORAGE_KEY]: "tokyo-night" }, true).theme, "tokyo-night");
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "system", [THEME_LIGHT_STORAGE_KEY]: "tokyo-day" }, false).theme, "tokyo-day");
    // Unknown mappings fall back to the defaults exactly as readThemeMapping/resolveTheme do.
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: "system", [THEME_DARK_STORAGE_KEY]: "nope" });
    const resolved = resolveTheme(readTheme(storage), { dark: DEFAULT_DARK_THEME, light: DEFAULT_LIGHT_THEME }, true);
    assert.equal(runBootstrap({ [THEME_STORAGE_KEY]: "system", [THEME_DARK_STORAGE_KEY]: "nope" }, true).theme, attribute(resolved));
  });
});
