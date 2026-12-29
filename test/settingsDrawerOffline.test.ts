// Item 12: the settings drawer under reconnecting sockets and dropped writes.
import assert from "node:assert/strict";
import { Element, textOf } from "./support/fakeDom.js";
import { DEFAULT_SETTINGS, plain, projection, saved, setup, type SettingsKey } from "./support/settingsDrawerHarness.js";

describe("settings drawer (item 12, compiled feature via shared fakeDom)", () => {
  it("refuses a select change while reconnecting, reverts control and draft, and saves after reconnect", () => {
    const h = setup();
    h.sendFacts({ autoApprovePermissions: projection({ value: "ask" }) });
    h.feature.open();
    assert.equal(h.value("autoApprovePermissions").value, "", "nothing is stored in this scope");

    h.setConnectionLive(false);
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 0, "no save frame while reconnecting");
    assert.equal(h.value("autoApprovePermissions").value, "", "the select reverts to not set");
    assert.equal(h.status().dataset.result, "refused");
    assert.match(textOf(h.status()), /reconnecting/i);
    assert.doesNotMatch(textOf(h.status()), /Saving/);

    // The key was never in flight and the reverted draft is no longer dirty:
    // an online change of the same key persists with the original revision.
    h.setConnectionLive(true);
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "project",
      key: "autoApprovePermissions",
      value: "allowAll",
      expectedRevision: null,
    });
    assert.equal(h.status().dataset.result, "pending");
  });

  it("keeps a typed number as unsaved while reconnecting and saves it on a later online commit", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();

    h.setConnectionLive(false);
    h.typeNumber("inactivityWarningSeconds", "120");
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.equal(h.saves().length, 0, "Enter while reconnecting posts nothing");
    assert.equal(h.value("inactivityWarningSeconds").value, "120", "the typed text stays");
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Saving/);
    h.value("inactivityWarningSeconds").dispatch("blur");
    assert.equal(h.saves().length, 0, "blur while reconnecting also posts nothing");

    h.setConnectionLive(true);
    h.value("inactivityWarningSeconds").dispatch("keydown", { key: "Enter" });
    assert.deepEqual(plain(h.saves().at(-1)), {
      command: "settings/save",
      scope: "project",
      key: "inactivityWarningSeconds",
      value: 120,
      expectedRevision: null,
    });
  });

  it("refuses Reset and Undo while reconnecting instead of wedging the key", () => {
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

    h.setConnectionLive(false);
    h.reset("busySendMode")!.click();
    assert.equal(h.removes().length, 0, "Reset posts nothing while reconnecting");
    assert.equal(h.status().dataset.result, "refused");

    h.setConnectionLive(true);
    h.changeSelect("busySendMode", "sendNow");
    assert.equal(h.saves().length, 1, "Reset did not wedge the key");
    saved(h, "busySendMode", "global", "r-saved");

    h.setConnectionLive(false);
    const undo = (): void => h.undo("busySendMode").click();
    undo();
    assert.equal(h.saves().length, 1, "Undo posts nothing while reconnecting");
    assert.equal(h.removes().length, 0);
    assert.equal(h.status().dataset.result, "refused");
    assert.equal(h.rowStatus("busySendMode").hidden, false, "Undo stays available");

    h.setConnectionLive(true);
    undo();
    assert.equal(h.saves().length, 2, "Undo works again once live");
    assert.equal(h.status().dataset.result, "pending");
  });

  it("releases a dropped save through refuseOffline so the key can be changed again", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 1);
    assert.equal(h.status().dataset.result, "pending");

    h.feature.refuseOffline({ command: "settings/save", scope: "project", key: "autoApprovePermissions", value: "allowAll" });
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Saving/);
    assert.equal(h.value("autoApprovePermissions").value, "allowAll", "the dropped edit stays visible as unsaved");

    h.changeSelect("autoApprovePermissions", "ask");
    assert.equal(h.saves().length, 2, "the key is not wedged in flight");
    assert.equal(h.status().dataset.result, "pending");
  });

  it("releases a dropped reset through refuseOffline so removal can be retried", () => {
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
    const reset = (): void => h.reset("busySendMode")!.click();
    reset();
    assert.equal(h.removes().length, 1);
    h.feature.refuseOffline({ command: "settings/remove", scope: "global", key: "busySendMode" });
    assert.equal(h.status().dataset.result, "refused");
    reset();
    assert.equal(h.removes().length, 2, "the key is not wedged in flight");
  });

  it("reopening the drawer while reconnecting shows server facts for a lost edit", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "ask",
        scope: "project",
        entryRevision: "r-a",
        layers: { project: { value: "ask", revision: "r-a" } },
      }),
    });
    h.feature.open();
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 1);

    h.feature.resetTransient();
    h.feature.close();
    h.feature.open();
    assert.equal(h.value("autoApprovePermissions").value, "ask", "the lost edit is replaced by the server fact");
  });

  it("reopening the drawer keeps a still-dirty draft", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    h.typeNumber("inactivityWarningSeconds", "120");
    h.feature.close();
    h.feature.open();
    assert.equal(h.value("inactivityWarningSeconds").value, "120", "a still-dirty draft survives the open sync");
  });

  it("a select change dropped by a closing socket reverts cleanly with the refused status", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    assert.equal(h.value("autoApprovePermissions").value, "");
    h.setRefuseOnPost(true);
    h.changeSelect("autoApprovePermissions", "allowAll");

    assert.equal(h.value("autoApprovePermissions").value, "", "the select reverts to not set");
    assert.equal(h.status().dataset.result, "refused", "the refused status survives the dropped write");
    assert.match(textOf(h.status()), /reconnecting/i);
    assert.doesNotMatch(textOf(h.status()), /Saving/);

    h.setRefuseOnPost(false);
    h.changeSelect("autoApprovePermissions", "allowAll");
    assert.equal(h.saves().length, 2, "the key is not wedged in flight");
    assert.equal(h.status().dataset.result, "pending");
  });

  it("a removal dropped by a closing socket stays refused and retryable", () => {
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
    h.setRefuseOnPost(true);
    const reset = (): void => h.reset("busySendMode")!.click();
    reset();

    assert.equal(h.removes().length, 1);
    assert.equal(h.status().dataset.result, "refused");
    assert.match(textOf(h.status()), /nothing was removed/i);
    assert.doesNotMatch(textOf(h.status()), /Removing/);

    h.setRefuseOnPost(false);
    reset();
    assert.equal(h.removes().length, 2, "the key is not wedged in flight");
    assert.equal(h.status().dataset.result, "pending");
  });
});
