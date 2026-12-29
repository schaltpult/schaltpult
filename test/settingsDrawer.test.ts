// Item 12: the settings drawer render/save/undo/reset/layers behaviour.
import assert from "node:assert/strict";
import { Element, textOf } from "./support/fakeDom.js";
import { DEFAULT_SETTINGS, plain, projection, saved, setup, type SettingsKey } from "./support/settingsDrawerHarness.js";

describe("settings drawer (item 12, compiled feature via shared fakeDom)", () => {
  it("disables This project and defaults to Global without a project", () => {
    const h = setup(false);
    h.sendFacts({}, null);
    h.feature.open();

    assert.equal(h.scopeRadio("global").getAttribute("aria-checked"), "true");
    assert.equal(h.scopeRadio("project").disabled, true);
    h.changeSelect("busySendMode", "sendNow");
    const save = h.saves()[0];
    assert.equal(save?.scope, "global");
  });

  it("changing a select sends settings/save immediately with the top scope", () => {
    const h = setup();
    h.sendFacts({
      busySendMode: projection({
        value: "queue",
        scope: "global",
        layers: { global: { value: "queue", revision: "r-global" }, project: { value: "queue", revision: "r-project" } },
      }),
    });
    h.feature.open();

    // Default scope This project → project save with the project revision.
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "project",
      key: "autoApprovePermissions",
      value: "allowAll",
      expectedRevision: null,
    });

    // Switch to Global; the next select saves globally with the global revision.
    h.scopeRadio("global").click();
    assert.equal(h.scopeRadio("global").getAttribute("aria-checked"), "true");
    assert.equal(h.scopeRadio("project").getAttribute("aria-checked"), "false");
    h.changeSelect("busySendMode", "sendNow");
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "global",
      key: "busySendMode",
      value: "sendNow",
      expectedRevision: "r-global",
    });
  });

  it("number inputs save on Enter or blur when valid and show validation under the row", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();

    h.typeNumber("inactivityWarningSeconds", "abc");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.equal(h.saves().length, 0, "invalid input is never persisted");
    const invalid = h.row("inactivityWarningSeconds").querySelectorAll("[data-role='settings-invalid']")[0]!;
    assert.equal(invalid.hidden, false);
    assert.match(invalid.textContent, /whole number between 0 and 86400/);

    h.typeNumber("inactivityWarningSeconds", "120");
    assert.equal(invalid.hidden, true, "a fresh edit clears the validation message");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "project",
      key: "inactivityWarningSeconds",
      value: 120,
      expectedRevision: null,
    });

    // Blur submits a changed valid value; blur on an unchanged input does not.
    const h2 = setup();
    h2.sendFacts({});
    h2.feature.open();
    h2.value("inactivityWarningSeconds").dispatch("blur");
    assert.equal(h2.saves().length, 0);
    h2.typeNumber("inactivityWarningSeconds", "0");
    h2.value("inactivityWarningSeconds").dispatch("blur");
    assert.deepEqual(plain(h2.saves().at(-1)), {
      command: "settings/save",
      scope: "project",
      key: "inactivityWarningSeconds",
      value: 0,
      expectedRevision: null,
    });
  });

  it("shows Saved + Undo for 5 s on the injected clock; Undo restores the previous stored value", () => {
    const h = setup();
    h.sendFacts({
      busySendMode: projection({
        value: "queue",
        scope: "global",
        layers: { global: { value: "queue", revision: "r-global" } },
      }),
    });
    h.feature.open();
    h.scopeRadio("global").click();
    h.changeSelect("busySendMode", "sendNow");
    assert.equal(h.saves().length, 1);

    saved(h, "busySendMode", "global", "r-saved");
    const status = (): Element => h.rowStatus("busySendMode");
    assert.equal(status().hidden, false);
    assert.match(textOf(status()), /Saved/);
    const undo = h.undo("busySendMode");
    assert.ok(undo, "Undo renders beside Saved");
    assert.equal(undo!.textContent, "Undo");

    // Still visible just before 5 s; gone at 5 s.
    h.clock.advance(4999);
    assert.equal(status().hidden, false);
    h.clock.advance(1);
    assert.equal(status().hidden, true, "the inline notice expires after 5 s");
    assert.equal(h.clock.pending(), 0);

    // A second save: Undo before the timer fires restores the previous stored value.
    h.sendFacts({
      busySendMode: projection({
        value: "sendNow",
        scope: "global",
        layers: { global: { value: "sendNow", revision: "r-saved" } },
      }),
    });
    h.changeSelect("busySendMode", "queue");
    saved(h, "busySendMode", "global", "r-next");
    h.undo("busySendMode").click();
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "global",
      key: "busySendMode",
      value: "sendNow",
      expectedRevision: "r-next",
    });
    assert.equal(status().hidden, true, "Undo clears the notice");
    assert.equal(h.clock.pending(), 0, "Undo clears the expiry timer");
  });

  it("Undo removes the stored value when the scope had none before the save", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    h.scopeRadio("global").click();
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "global",
      key: "autoApprovePermissions",
      value: "allowAll",
      expectedRevision: null,
    });
    saved(h, "autoApprovePermissions", "global", "r-auto");
    h.undo("autoApprovePermissions").click();
    assert.deepEqual(plain(h.removes().at(-1)), {
      command: "settings/remove",
      scope: "global",
      key: "autoApprovePermissions",
      expectedRevision: "r-auto",
    });
    // The undo's own saved/removed frames never create a new Undo notice.
    h.feature.handleMessage({ t: "settings/removed", scope: "global", key: "autoApprovePermissions", entryRevision: null, revision: "rev-3" });
    assert.equal(h.rowStatus("autoApprovePermissions").hidden, true);
  });

  it("Reset appears only when the active scope has a stored value and removes through settings/remove", () => {
    const h = setup();
    h.sendFacts({
      inactivityWarningSeconds: projection({
        value: 60,
        scope: "global",
        layers: { global: { value: 60, revision: "r-inactive" } },
      }),
      logLevel: projection({
        value: "debug",
        scope: "global",
        layers: { global: { value: "debug", revision: "r-log" } },
      }),
    });
    h.feature.open();

    const resetOf = (key: SettingsKey): Element[] => {
      const reset = h.reset(key);
      return reset === undefined ? [] : [reset];
    };
    // Default scope This project: no project layer → no Reset; global layer → effective line.
    assert.equal(resetOf("inactivityWarningSeconds").length, 0);
    assert.equal(
      h.effective("inactivityWarningSeconds")?.textContent,
      "Effective: 60 seconds (from Global)",
    );
    // logLevel is authored globally even while the switch is This project.
    assert.equal(resetOf("logLevel").length, 1);
    assert.equal(h.effective("logLevel"), undefined);

    // Switching to Global reveals the stored inactivity value's Reset only.
    h.scopeRadio("global").click();
    assert.equal(resetOf("inactivityWarningSeconds").length, 1);
    assert.equal(resetOf("busySendMode").length, 0);
    resetOf("inactivityWarningSeconds")[0]!.click();
    assert.deepEqual(plain(h.removes().at(-1)), {
      command: "settings/remove",
      scope: "global",
      key: "inactivityWarningSeconds",
      expectedRevision: "r-inactive",
    });
  });

  it("shows the effective line only for a different layer and puts the full layer list in the info button", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "allowAll",
        scope: "project",
        entryRevision: "r-p",
        layers: {
          global: { value: "ask", revision: "r-g" },
          project: { value: "allowAll", revision: "r-p" },
        },
      }),
    });
    h.feature.open();

    assert.equal(h.effective("autoApprovePermissions"), undefined, "selected project defines the value");
    const info = h.layersInfo("autoApprovePermissions");
    const describedBy = info.getAttribute("aria-describedby");
    assert.ok(describedBy, "the info button is described by the layer text");
    const desc = h.root().find(el => el.id === describedBy)!;
    assert.ok(desc, "the aria-describedby target exists");
    const layersText = desc.textContent;
    assert.equal(info.tag, "button", "the info control is keyboard-focusable");
    assert.equal(info.title, layersText, "title carries the same layer text");
    assert.match(layersText, /Default: Ask \(shipped\)/);
    assert.match(layersText, /Global: Ask/);
    assert.match(layersText, /This project: Allow all/);

    // Switching to Global makes the project layer effective → the muted line appears.
    h.scopeRadio("global").click();
    assert.equal(
      h.effective("autoApprovePermissions")?.textContent,
      "Effective: Allow all (from This project)",
    );
  });

  it("shows the selected scope's own value, or what it inherits", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "ask",
        scope: "project",
        layers: { global: { value: "allowAll", revision: "r-g" }, project: { value: "ask", revision: "r-p" } },
      }),
      busySendMode: projection({ value: "sendNow", scope: "global", layers: { global: { value: "sendNow", revision: "r-b" } } }),
    });
    h.feature.open();
    const shown = (key: SettingsKey): string => {
      const select = h.value(key);
      return textOf(select.children.find(option => option.value === select.value)!);
    };

    assert.equal(shown("autoApprovePermissions"), "Ask");
    assert.equal(shown("busySendMode"), "Not set, inherits Send now");
    assert.equal(h.value("inactivityWarningSeconds").value, "");
    assert.equal(h.value("inactivityWarningSeconds").placeholder, "Not set, inherits 300 seconds");

    h.scopeRadio("global").click();
    assert.equal(shown("autoApprovePermissions"), "Allow all", "the project's Ask is not the global value");
    assert.equal(shown("busySendMode"), "Send now");
  });

  it("an unfinished edit belongs to the scope it was made in", () => {
    const h = setup();
    h.sendFacts({ inactivityWarningSeconds: projection({ value: 60, scope: "global", layers: { global: { value: 60, revision: "r-g" } } }) });
    h.feature.open();
    h.typeNumber("inactivityWarningSeconds", "120");
    h.scopeRadio("global").click();
    assert.equal(h.value("inactivityWarningSeconds").value, "60");
    h.scopeRadio("project").click();
    assert.equal(h.value("inactivityWarningSeconds").value, "120");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save", scope: "project", key: "inactivityWarningSeconds", value: 120, expectedRevision: null,
    });
  });

  it("an unfinished edit of one project is never shown or saved in another", () => {
    const h = setup();
    h.sendFacts({ ...DEFAULT_SETTINGS });
    h.feature.open();
    h.typeNumber("inactivityWarningSeconds", "77");
    h.session.selection = { kind: "present", projectId: "p2", canonicalDir: "/work/p2" };
    h.sendFacts({ ...DEFAULT_SETTINGS }, "p2");
    assert.equal(h.value("inactivityWarningSeconds").value, "", "the other project has no value of its own");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.deepEqual(h.saves(), []);
    h.session.selection = { kind: "present", projectId: "p1", canonicalDir: "/work/p1" };
    h.sendFacts({ ...DEFAULT_SETTINGS });
    assert.equal(h.value("inactivityWarningSeconds").value, "77", "it waits where it was made");
  });

  it("an edit made while a save is in flight survives the reply and saves with the reply's revision", () => {
    const h = setup();
    h.sendFacts({
      inactivityWarningSeconds: projection({
        value: 60,
        scope: "global",
        layers: { global: { value: 60, revision: "r-old" } },
      }),
    });
    h.feature.open();
    h.scopeRadio("global").click();
    h.typeNumber("inactivityWarningSeconds", "120");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.equal(h.saves().length, 1);
    assert.equal(h.saves()[0]!.expectedRevision, "r-old");

    // A newer edit arrives while the first save is still unanswered.
    h.typeNumber("inactivityWarningSeconds", "240");

    saved(h, "inactivityWarningSeconds", "global", "r-saved");
    h.feature.handleMessage({
      t: "settings/effective",
      projectId: "p1",
      revision: "rev-2",
      settings: {
        ...DEFAULT_SETTINGS,
        inactivityWarningSeconds: projection({
          value: 120,
          scope: "global",
          layers: { global: { value: 120, revision: "r-saved" } },
        }),
      },
      changed: ["inactivityWarningSeconds"],
    });
    assert.equal(h.value("inactivityWarningSeconds").value, "240", "the newer draft survives the broadcast");
    assert.equal(
      h.root().querySelectorAll("#settings-notice")[0]!.hidden,
      true,
      "our own save is not reported as another tab's change",
    );

    h.sendFacts({
      inactivityWarningSeconds: projection({
        value: 120,
        scope: "global",
        layers: { global: { value: 120, revision: "r-saved" } },
      }),
    });
    assert.equal(h.value("inactivityWarningSeconds").value, "240", "the newer draft survives the read");

    h.value("inactivityWarningSeconds").dispatch("blur");
    assert.equal(h.saves().length, 2, "the retained draft can be saved");
    assert.deepEqual(plain(h.saves()[1]), {
      command: "settings/save",
      scope: "global",
      key: "inactivityWarningSeconds",
      value: 240,
      expectedRevision: "r-saved",
    });
  });

  it("a commit made while a save is in flight is sent after the reply", () => {
    const h = setup();
    h.sendFacts({
      inactivityWarningSeconds: projection({
        value: 60,
        scope: "global",
        layers: { global: { value: 60, revision: "r-old" } },
      }),
    });
    h.feature.open();
    h.scopeRadio("global").click();
    h.typeNumber("inactivityWarningSeconds", "120");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    h.typeNumber("inactivityWarningSeconds", "240");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.equal(h.saves().length, 1, "no second save while the first is in flight");

    saved(h, "inactivityWarningSeconds", "global", "r-saved");
    assert.equal(h.saves().length, 2, "the newer commit follows the reply");
    assert.deepEqual(plain(h.saves()[1]), {
      command: "settings/save",
      scope: "global",
      key: "inactivityWarningSeconds",
      value: 240,
      expectedRevision: "r-saved",
    });
    saved(h, "inactivityWarningSeconds", "global", "r-saved-2");
    assert.equal(h.saves().length, 2, "the newer commit is sent once");
  });

  it("resetTransient releases in-flight and dirty drafts so a reopened drawer shows server facts", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 1);

    h.feature.resetTransient();
    assert.notEqual(h.status().dataset.result, "pending", "no pending status remains");
    // The facts read on reopen replace the abandoned edit.
    h.sendFacts({ autoApprovePermissions: projection({ value: "ask" }) });
    assert.equal(h.value("autoApprovePermissions").value, "", "the server value renders: not set");
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 2, "the key can be saved again");
  });
});
