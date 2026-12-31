// The shared setting list: one catalog-derived order for both clients, rows
// only for keys the server sent, and the terminal editor chosen by metadata.

import assert from "node:assert/strict";
import type { ServerFrameOf } from "../src/wire/standaloneFrames.js";
import type { SettingsFacts, SettingsValueFacts } from "../src/client/settingsEdits.js";
import { SETTINGS_KEYS, type SettingsKey } from "../src/domain/settingsCatalog.js";
import { SETTINGS_META, SETTINGS_ORDER, SETTINGS_SECTIONS } from "../src/presentation/settingsView.js";
import { createServerSettings } from "../src/tui/serverSettings.js";
import { serverSettingsPage } from "../src/tui/serverSettingsPage.js";
import { createTheme } from "../src/tui/theme.js";
import { projection, setup } from "./support/settingsDrawerHarness.js";
import { tuiClientStub } from "./support/tuiStubs.js";

function factsFor(keys: readonly SettingsKey[]): SettingsFacts {
  const settings = Object.fromEntries(keys.map(key => {
    const value: SettingsValueFacts = {
      value: SETTINGS_META[key].default,
      scope: "default",
      entryRevision: null,
      layers: {},
    };
    return [key, value];
  }));
  return { revision: "rev-1", settings: settings as Record<SettingsKey, SettingsValueFacts> };
}

function webappWith(keys: readonly SettingsKey[]) {
  const h = setup();
  const settings = Object.fromEntries(keys.map(key => [key, projection({ value: SETTINGS_META[key].default })]));
  h.feature.handleMessage({ t: "settings/management", projectId: "p1", revision: "rev-1", settings });
  h.feature.open();
  return h;
}

function terminalPage(keys: readonly SettingsKey[]) {
  const settings = createServerSettings({
    post: () => true,
    live: () => true,
    projectId: () => "p1",
    tell: () => {},
    changed: () => {},
  });
  settings.frames.get("settings/management")!.handle({
    t: "settings/management", projectId: "p1", revision: "rev-1", settings: factsFor(keys).settings,
  } as unknown as ServerFrameOf<"settings/management">);
  return serverSettingsPage(tuiClientStub({ serverSettings: settings }), createTheme({}), { back: () => {} });
}

function terminalRows(keys: readonly SettingsKey[]): readonly string[] {
  return terminalPage(keys).entries()
    .filter(entry => entry.id.startsWith("setting:"))
    .map(entry => entry.id.slice("setting:".length));
}

describe("shared setting list", () => {
  it("has every catalog key exactly once, ordered by section", () => {
    assert.equal(SETTINGS_ORDER.length, SETTINGS_KEYS.length);
    assert.equal(new Set(SETTINGS_ORDER).size, SETTINGS_ORDER.length);
    assert.deepEqual([...SETTINGS_ORDER].sort(), [...SETTINGS_KEYS].sort());
    const order = SETTINGS_ORDER.map(key => SETTINGS_SECTIONS.indexOf(SETTINGS_META[key].section));
    assert.ok(
      order.every((at, index) => at >= 0 && (index === 0 || at >= order[index - 1]!)),
      "sections run in the shared order",
    );
  });

  it("the web app renders one row per listed setting in the shared order and skips missing facts", () => {
    const h = webappWith(SETTINGS_ORDER);
    assert.deepEqual(h.rows().map(row => row.dataset.key), [...SETTINGS_ORDER]);
    for (const section of SETTINGS_SECTIONS) {
      const sectionElement = h.root().querySelectorAll(`#settings-${section}`)[0]!;
      const sectionRows = sectionElement.querySelectorAll("li").filter(row => row.classList.contains("settings-row"));
      assert.deepEqual(
        sectionRows.map(row => row.dataset.key),
        SETTINGS_ORDER.filter(key => SETTINGS_META[key].section === section),
      );
    }

    const missing = SETTINGS_ORDER.find(key => SETTINGS_META[key].section === "permissions") ?? SETTINGS_ORDER[0]!;
    const partial = webappWith(SETTINGS_ORDER.filter(key => key !== missing));
    assert.deepEqual(partial.rows().map(row => row.dataset.key), SETTINGS_ORDER.filter(key => key !== missing));
    assert.equal(
      partial.root().querySelectorAll("#settings-permissions")[0]!.hidden,
      false,
      "an empty Permissions section stays visible",
    );

    const loggingKeys = new Set(SETTINGS_ORDER.filter(key => SETTINGS_META[key].section === "logging"));
    const noLogging = webappWith(SETTINGS_ORDER.filter(key => !loggingKeys.has(key)));
    assert.equal(
      noLogging.root().querySelectorAll("#settings-logging")[0]!.hidden,
      true,
      "Logging hides when no logging key has facts",
    );
    assert.equal(noLogging.root().querySelectorAll("#settings-conversation")[0]!.hidden, false);
  });

  it("the terminal page lists one row per listed setting and skips missing facts", () => {
    assert.deepEqual(terminalRows(SETTINGS_ORDER), [...SETTINGS_ORDER]);
    const missing = SETTINGS_ORDER.find(key => SETTINGS_META[key].section === "conversation") ?? SETTINGS_ORDER[0]!;
    const partial = SETTINGS_ORDER.filter(key => key !== missing);
    assert.deepEqual(terminalRows(partial), partial);
  });

  it("the terminal page chooses the editor from metadata, not from the key", () => {
    const page = terminalPage(SETTINGS_ORDER);
    for (const key of SETTINGS_ORDER) {
      const detail = page.entries().find(entry => entry.id === `setting:${key}`)!.open!();
      const ids = detail.entries().map(entry => entry.id);
      const choices = SETTINGS_META[key].options !== undefined;
      assert.equal(ids.includes("change"), !choices, `${key} text editor`);
      assert.equal(ids.some(id => id.startsWith("value:")), choices, `${key} choices`);
    }
  });
});
