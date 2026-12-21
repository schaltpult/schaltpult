// UI refresh stage 7.1/7.2, round 2: the per-browser appearance store. Pure
// functions over a Storage-shaped object and a root element — no DOM globals —
// so the webapp and the served document's pre-paint bootstrap stay in step.

import assert from "node:assert/strict";
import {
  applyDensity,
  applyTheme,
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  DEFAULT_THEME,
  DENSITY_STORAGE_KEY,
  readDensity,
  readTheme,
  readThemeMapping,
  resolveTheme,
  THEME_DARK_STORAGE_KEY,
  THEME_LIGHT_STORAGE_KEY,
  THEME_STORAGE_KEY,
  writeDensity,
  writeTheme,
  writeThemeMapping,
  type AppearanceStorage,
} from "../src/webapp/appearance.js";

type MemoryStorage = AppearanceStorage & { entries: Map<string, string> };

function memoryStorage(initial: Record<string, string> = {}): MemoryStorage {
  const entries = new Map(Object.entries(initial));
  return {
    entries,
    getItem: key => entries.get(key) ?? null,
    setItem: (key, value) => { entries.set(key, value); },
    removeItem: key => { entries.delete(key); },
  };
}

function fakeRoot(): { dataset: Record<string, string | undefined> } {
  return { dataset: {} };
}

const asElement = (root: { dataset: Record<string, string | undefined> }): HTMLElement =>
  root as unknown as HTMLElement;

describe("appearance preferences (UI refresh stage 7, round 2 themes)", () => {
  it("defaults to Mocha and Compact with nothing stored", () => {
    const storage = memoryStorage();
    assert.equal(readTheme(storage), "mocha");
    assert.deepEqual(readThemeMapping(storage), { dark: "mocha", light: "latte" });
    assert.equal(readDensity(storage), "compact");
    const root = fakeRoot();
    applyTheme(asElement(root), DEFAULT_THEME);
    applyDensity(asElement(root), readDensity(storage));
    assert.equal(root.dataset.theme, undefined, "Mocha keeps the attribute absent");
    assert.equal(root.dataset.density, "compact", "compact is written explicitly for the CSS");
  });

  it("stores the theme id and removes the key when switching back to Mocha", () => {
    const storage = memoryStorage();
    writeTheme(storage, "macchiato");
    assert.equal(storage.entries.get(THEME_STORAGE_KEY), "macchiato");
    assert.equal(readTheme(storage), "macchiato");
    writeTheme(storage, "tokyo-day");
    assert.equal(readTheme(storage), "tokyo-day");
    writeTheme(storage, "mocha");
    assert.equal(storage.entries.has(THEME_STORAGE_KEY), false);
    assert.equal(readTheme(storage), DEFAULT_THEME);

    writeDensity(storage, "comfortable");
    assert.equal(storage.entries.get(DENSITY_STORAGE_KEY), "comfortable");
    assert.equal(readDensity(storage), "comfortable");
    writeDensity(storage, "compact");
    assert.equal(storage.entries.has(DENSITY_STORAGE_KEY), false);
  });

  it("stores System and its non-default dark/light mapping", () => {
    const storage = memoryStorage();
    writeTheme(storage, "system");
    assert.equal(storage.entries.get(THEME_STORAGE_KEY), "system");
    assert.equal(readTheme(storage), "system");

    writeThemeMapping(storage, { dark: "tokyo-night", light: "tokyo-day" });
    assert.deepEqual(readThemeMapping(storage), { dark: "tokyo-night", light: "tokyo-day" });
    assert.equal(storage.entries.get(THEME_DARK_STORAGE_KEY), "tokyo-night");
    assert.equal(storage.entries.get(THEME_LIGHT_STORAGE_KEY), "tokyo-day");

    writeThemeMapping(storage, { dark: DEFAULT_DARK_THEME, light: DEFAULT_LIGHT_THEME });
    assert.equal(storage.entries.has(THEME_DARK_STORAGE_KEY), false);
    assert.equal(storage.entries.has(THEME_LIGHT_STORAGE_KEY), false);
  });

  it("resolves System through the OS scheme and passes other choices through", () => {
    const mapping = { dark: "tokyo-night", light: "tokyo-day" } as const;
    assert.equal(resolveTheme("system", mapping, true), "tokyo-night");
    assert.equal(resolveTheme("system", mapping, false), "tokyo-day");
    assert.equal(resolveTheme("frappe", mapping, false), "frappe");
    assert.equal(resolveTheme("system", { dark: "mocha", light: "latte" }, true), "mocha");
  });

  it("maps a theme onto :root[data-theme] and leaves Mocha attribute-less", () => {
    const root = fakeRoot();
    applyTheme(asElement(root), "latte");
    assert.equal(root.dataset.theme, "latte");
    applyTheme(asElement(root), "tokyo-night");
    assert.equal(root.dataset.theme, "tokyo-night");
    applyTheme(asElement(root), "mocha");
    assert.equal("theme" in root.dataset, false);
  });

  it("keeps the stored Latte value from the first appearance stage working", () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: "latte" });
    assert.equal(readTheme(storage), "latte");
    const root = fakeRoot();
    applyTheme(asElement(root), "latte");
    assert.equal(root.dataset.theme, "latte");
  });

  it("treats an unknown stored value as the default", () => {
    const storage = memoryStorage({
      [THEME_STORAGE_KEY]: "solarized",
      [THEME_DARK_STORAGE_KEY]: "solarized-dark",
      [THEME_LIGHT_STORAGE_KEY]: "solarized-light",
      [DENSITY_STORAGE_KEY]: "huge",
    });
    assert.equal(readTheme(storage), "mocha");
    assert.deepEqual(readThemeMapping(storage), { dark: "mocha", light: "latte" });
    assert.equal(readDensity(storage), "compact");
  });

  it("degrades to the defaults when storage throws or is absent", () => {
    const hostile: AppearanceStorage = {
      getItem: () => { throw new Error("denied"); },
      setItem: () => { throw new Error("denied"); },
      removeItem: () => { throw new Error("denied"); },
    };
    assert.equal(readTheme(hostile), "mocha");
    assert.deepEqual(readThemeMapping(hostile), { dark: "mocha", light: "latte" });
    assert.equal(readDensity(hostile), "compact");
    assert.doesNotThrow(() => writeTheme(hostile, "frappe"));
    assert.doesNotThrow(() => writeThemeMapping(hostile, { dark: "macchiato", light: "tokyo-day" }));
    assert.doesNotThrow(() => writeDensity(hostile, "comfortable"));
    assert.equal(readTheme(undefined), "mocha");
    assert.deepEqual(readThemeMapping(undefined), { dark: "mocha", light: "latte" });
    assert.equal(readDensity(undefined), "compact");
    assert.doesNotThrow(() => writeTheme(undefined, "latte"));
  });
});
