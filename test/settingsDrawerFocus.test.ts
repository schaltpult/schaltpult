// Item 12: the settings drawer focus restoration and conflict resolution.
import assert from "node:assert/strict";
import { Element, textOf } from "./support/fakeDom.js";
import { DEFAULT_SETTINGS, plain, projection, saved, setup, type SettingsKey } from "./support/settingsDrawerHarness.js";

describe("settings drawer (item 12, compiled feature via shared fakeDom)", () => {
  it("keeps focus on the rebuilt control of the same key after a save refresh", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    const select = h.value("busySendMode");
    select.focus();
    assert.equal(h.env.document.activeElement, select);
    h.changeSelect("busySendMode", "sendNow");
    saved(h, "busySendMode", "project", "r-saved");
    assert.equal(h.posted.at(-1)?.command, "settings/read");
    h.sendFacts({
      busySendMode: projection({
        value: "sendNow",
        scope: "project",
        entryRevision: "r-saved",
        layers: { project: { value: "sendNow", revision: "r-saved" } },
      }),
    });

    const rebuilt = h.value("busySendMode");
    assert.notEqual(rebuilt, select, "the row was rebuilt");
    assert.equal(rebuilt.value, "sendNow");
    assert.equal(h.env.document.activeElement, rebuilt, "focus follows the same key value control");
    assert.equal(rebuilt.isConnected, true);
  });

  it("keeps a focused dirty number input's draft, caret and focus across a broadcast refresh", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    const input = h.value("inactivityWarningSeconds");
    input.focus();
    input.value = "120";
    input.dispatch("input");
    input.setSelectionRange(1, 3);
    assert.equal(h.env.document.activeElement, input);

    h.feature.handleMessage({
      t: "settings/effective",
      projectId: "p1",
      revision: "rev-2",
      settings: {
        ...DEFAULT_SETTINGS,
        autoApprovePermissions: projection({ value: "allowAll", scope: "global", layers: { global: { value: "allowAll", revision: "r-a" } } }),
      },
      changed: ["autoApprovePermissions"],
    });

    const rebuilt = h.value("inactivityWarningSeconds");
    assert.notEqual(rebuilt, input, "the row was rebuilt");
    assert.equal(h.env.document.activeElement, rebuilt, "focus stays on the edited input");
    assert.equal(rebuilt.value, "120", "the dirty draft survives");
    assert.deepEqual([rebuilt.selectionStart, rebuilt.selectionEnd], [1, 3], "the caret/selection survives");
    assert.equal(h.saves().length, 0, "a refresh render never posts a save");
    assert.equal(h.status().dataset.result, "", "no blur-save status was produced");
  });

  it("restores focus to a rebuilt row action when that action still exists", () => {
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
    const info = h.layersInfo("busySendMode");
    info.focus();
    h.sendFacts({
      busySendMode: projection({
        value: "queue",
        scope: "global",
        layers: { global: { value: "queue", revision: "r-global" } },
      }),
    });
    const rebuiltInfo = h.layersInfo("busySendMode");
    assert.notEqual(rebuiltInfo, info);
    assert.equal(h.env.document.activeElement, rebuiltInfo);
  });

  it("does not steal focus when it is outside the settings rows", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    const scopeRadio = h.scopeRadio("project");
    scopeRadio.focus();
    const outside = new Element("button");
    outside.ownerDocument = h.env.document;
    h.env.root.append(outside);
    outside.focus();

    h.sendFacts({ busySendMode: projection({ value: "sendNow", scope: "project", layers: { project: { value: "sendNow", revision: "r-p" } } }) });
    assert.equal(h.env.document.activeElement, outside, "focus outside the rows is untouched");

    scopeRadio.focus();
    h.sendFacts({ busySendMode: projection({ value: "queue", scope: "project", layers: { project: { value: "queue", revision: "r-p2" } } }) });
    assert.equal(h.env.document.activeElement, scopeRadio, "the unchanged scope switch keeps focus");
  });

  it("does not focus an arbitrary control when the focused action vanishes from the rebuilt row", () => {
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
    const reset = h.reset("busySendMode")!;
    reset.focus();
    assert.equal(h.env.document.activeElement, reset);
    reset.click();
    assert.deepEqual(plain(h.removes().at(-1)), {
      command: "settings/remove",
      scope: "global",
      key: "busySendMode",
      expectedRevision: "r-global",
    });
    h.feature.handleMessage({ t: "settings/removed", scope: "global", key: "busySendMode", entryRevision: null, revision: "rev-3" });
    h.sendFacts({ busySendMode: projection({ value: "queue", scope: "default" }) });

    assert.equal(h.reset("busySendMode"), undefined, "Reset is gone");
    assert.notEqual(h.env.document.activeElement, h.value("busySendMode"), "no arbitrary jump to another control");
    assert.notEqual(h.env.document.activeElement, h.value("autoApprovePermissions"), "no jump to another row");
    assert.equal((h.env.document.activeElement as Element | null)?.isConnected ?? false, false, "the old detached control was not refocused");
  });

  it("Use current syncs the facts before applying a rejected removal", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "ask",
        scope: "project",
        entryRevision: "r-old",
        layers: { project: { value: "ask", revision: "r-old" } },
      }),
    });
    h.feature.open();
    // An unrelated dirty draft must survive the conflict resolution.
    h.typeNumber("inactivityWarningSeconds", "120");
    h.changeSelect("autoApprovePermissions", "allowAll");
    // Another tab removed the entry: the rejection carries current = null.
    h.feature.handleMessage({
      t: "settings/rejected",
      scope: "project",
      key: "autoApprovePermissions",
      operation: "save",
      reason: "not-found",
      entryRevision: null,
      current: null,
    });
    // The server facts now say the default ask (the layer is gone).
    h.sendFacts({
      autoApprovePermissions: projection({ value: "ask", scope: "default", entryRevision: null, layers: {} }),
    });
    const useCurrent = h.root().querySelectorAll("[data-role='settings-use-current']")[0]!;
    useCurrent.click();

    assert.equal(h.value("autoApprovePermissions").value, "", "the row shows the server fact, not the rejected edit");
    assert.equal(h.status().dataset.result, "current");
    assert.equal(h.value("inactivityWarningSeconds").value, "120", "another key's dirty draft survives");
  });

  it("Use current syncs the facts, then applies a newer rejection value and revision", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "ask",
        scope: "project",
        entryRevision: "r-old",
        layers: { project: { value: "ask", revision: "r-old" } },
      }),
    });
    h.feature.open();
    h.changeSelect("autoApprovePermissions", "allowAll");
    h.feature.handleMessage({
      t: "settings/rejected",
      scope: "project",
      key: "autoApprovePermissions",
      operation: "save",
      reason: "stale",
      entryRevision: "r-new",
      current: "allowAll",
    });
    h.root().querySelectorAll("[data-role='settings-use-current']")[0]!.click();
    assert.equal(h.value("autoApprovePermissions").value, "allowAll");
    // The rejection's revision is the next CAS basis, not the stale fact's.
    h.changeSelect("autoApprovePermissions", "ask");
    assert.equal(h.saves().at(-1)?.expectedRevision, "r-new");
  });

  it("Apply mine keeps the conflict box when the retried write is dropped by a closing socket", () => {
    const h = setup();
    h.sendFacts({
      autoApprovePermissions: projection({
        value: "ask",
        scope: "project",
        entryRevision: "r-old",
        layers: { project: { value: "ask", revision: "r-old" } },
      }),
    });
    h.feature.open();
    h.changeSelect("autoApprovePermissions", "allowAll");
    h.feature.handleMessage({
      t: "settings/rejected",
      scope: "project",
      key: "autoApprovePermissions",
      operation: "save",
      reason: "stale",
      entryRevision: "r-new",
      current: "ask",
    });
    const conflict = (): Element => h.conflict();
    assert.equal(conflict().hidden, false);

    h.setRefuseOnPost(true);
    h.root().querySelectorAll("[data-role='settings-apply-mine']")[0]!.click();
    assert.equal(conflict().hidden, false, "an offline retry leaves the conflict in place");
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Saving/);

    h.setRefuseOnPost(false);
    h.root().querySelectorAll("[data-role='settings-apply-mine']")[0]!.click();
    assert.equal(conflict().hidden, true);
    assert.equal(h.status().dataset.result, "pending");
  });

  it("Undo keeps its row notice when the write is dropped by a closing socket", () => {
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
    saved(h, "busySendMode", "global", "r-saved");
    const status = (): Element => h.rowStatus("busySendMode");
    assert.equal(status().hidden, false);

    h.setRefuseOnPost(true);
    h.undo("busySendMode").click();
    assert.equal(h.saves().length, 2);
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Saving/);
    assert.equal(status().hidden, false, "Undo stays available after a dropped write");

    h.setRefuseOnPost(false);
    h.undo("busySendMode").click();
    assert.equal(h.saves().length, 3);
    assert.equal(status().hidden, true, "a sent Undo clears the notice");
  });

  it("Undo of a removal keeps its row notice when the write is dropped by a closing socket", () => {
    const h = setup();
    h.sendFacts({});
    h.feature.open();
    h.scopeRadio("global").click();
    h.changeSelect("autoApprovePermissions", "allowAll");
    saved(h, "autoApprovePermissions", "global", "r-auto");
    const status = (): Element => h.rowStatus("autoApprovePermissions");
    assert.equal(status().hidden, false);

    h.setRefuseOnPost(true);
    h.undo("autoApprovePermissions").click();
    assert.equal(h.removes().length, 1);
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Removing/);
    assert.equal(status().hidden, false, "Undo stays available after a dropped removal");

    h.setRefuseOnPost(false);
    h.undo("autoApprovePermissions").click();
    assert.equal(h.removes().length, 2);
    assert.equal(status().hidden, true, "a sent Undo clears the notice");
  });
});
