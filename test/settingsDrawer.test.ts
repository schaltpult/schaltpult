// Item 12: the settings drawer on the shared fake DOM with an injected timer.
// Behaviour under test: one top scope switch feeds every save intent, selects
// save on change, number inputs save on Enter/blur with validation, the inline
// Saved · Undo notice expires on the injected clock, Undo restores or removes,
// Reset appears only for a stored value at the active scope, and the layers
// info carries the full list in its title and aria-describedby.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";

type SettingsKey = "autoApprovePermissions" | "busySendMode" | "inactivityWarningSeconds" | "logLevel";

type SettingsFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
  setAuthorized(authorized: boolean): void;
  resetTransient(): void;
  refuseOffline(message: Record<string, unknown>): void;
  readonly settingsShell: Element;
};

class FakeClock {
  private readonly entries: { handle: object; run: () => void; at: number }[] = [];
  private seq = 0;
  now = 1_000;
  readonly setTimer = (run: () => void, ms: number): object => {
    const handle = { id: ++this.seq };
    this.entries.push({ handle, run, at: this.now + ms });
    return handle;
  };
  readonly clearTimer = (handle: unknown): void => {
    const index = this.entries.findIndex(entry => entry.handle === handle);
    if (index >= 0) this.entries.splice(index, 1);
  };
  advance(ms: number): void {
    this.now += ms;
    for (;;) {
      const due = this.entries.filter(entry => entry.at <= this.now).sort((a, b) => a.at - b.at)[0];
      if (due === undefined) return;
      this.entries.splice(this.entries.indexOf(due), 1);
      due.run();
    }
  }
  pending(): number {
    return this.entries.length;
  }
}

type LayerFacts = { value: unknown; revision: string };
type ProjectionFacts = {
  value: unknown;
  scope: "default" | "global" | "project";
  entryRevision: string | null;
  layers: { global?: LayerFacts; project?: LayerFacts };
};

function projection(overrides: Partial<ProjectionFacts> = {}): ProjectionFacts {
  return { value: "ask", scope: "default", entryRevision: null, layers: {}, ...overrides };
}

type Harness = {
  env: ReturnType<typeof minimalContext>;
  feature: SettingsFeature;
  clock: FakeClock;
  posted: Record<string, unknown>[];
  session: { selection: { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string } };
  root(): Element;
  rows(): Element[];
  row(key: SettingsKey): Element;
  scopeRadios(): Element[];
  scopeRadio(scope: "global" | "project"): Element;
  value(key: SettingsKey): Element;
  saves(): Record<string, unknown>[];
  removes(): Record<string, unknown>[];
  sendFacts(settings: Partial<Record<SettingsKey, ProjectionFacts>>, projectId?: string | null): void;
  changeSelect(key: SettingsKey, value: string): void;
  typeNumber(key: SettingsKey, value: string): void;
  setConnectionLive(live: boolean): void;
  setRefuseOnPost(next: boolean): void;
  status(): Element;
};

const DEFAULT_SETTINGS: Record<SettingsKey, ProjectionFacts> = {
  autoApprovePermissions: projection({ value: "ask" }),
  busySendMode: projection({ value: "queue" }),
  inactivityWarningSeconds: projection({ value: 300 }),
  logLevel: projection({ value: "info" }),
};

function setup(withProject = true): Harness {
  const env = minimalContext();
  const drawerHome = new Element("div");
  env.root.append(drawerHome);
  const posted: Record<string, unknown>[] = [];
  const clock = new FakeClock();
  let connectionLive = true;
  const session: Harness["session"] = {
    selection: withProject ? { kind: "present", projectId: "p1", canonicalDir: "/work/p1" } : { kind: "absent" },
  };
  let refuseOnPost = false;
  let featureRef: SettingsFeature | undefined;
  const registered: string[] = [];
  const shell = {
    registerDrawer: (key: string, label: string, element: Element) => {
      registered.push(`${key}:${label}:${element.id}`);
    },
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "settingsFeature.js"),
  ) as { createSettingsFeature(ctx: Record<string, unknown>): SettingsFeature };
  const feature = module.createSettingsFeature({
    shell,
    drawerHome,
    session,
    postToHost: (message: Record<string, unknown>) => {
      posted.push(message);
      // The command bridge answers a write dropped for a non-OPEN socket by
      // calling refuseOffline synchronously from inside postToHost.
      if (refuseOnPost && (message.command === "settings/save" || message.command === "settings/remove")) {
        featureRef?.refuseOffline(message);
      }
    },
    connectionIsLive: () => connectionLive,
    openReset: () => undefined,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  featureRef = feature;
  feature.mount();
  assert.deepEqual(registered, ["settings:Settings:settings-shell"]);

  const root = (): Element => feature.settingsShell;
  const query = <T extends Element = Element>(parent: Element, selector: string): T[] =>
    parent.querySelectorAll(selector) as unknown as T[];
  const rowOf = (key: SettingsKey): Element => {
    const found = query(root(), "li").find(el => el.classList.contains("settings-row") && el.dataset.key === key);
    assert.ok(found, `missing settings row ${key}`);
    return found!;
  };
  const h: Harness = {
    env,
    feature,
    clock,
    posted,
    session,
    root,
    rows: () => query(root(), "li").filter(el => el.classList.contains("settings-row")),
    row: rowOf,
    scopeRadios: () => query(root(), "[data-role='settings-scope-option']"),
    scopeRadio: scope => {
      const found = h.scopeRadios().find(el => el.dataset.scope === scope);
      assert.ok(found, `missing scope radio ${scope}`);
      return found!;
    },
    value: key => {
      const found = query(rowOf(key), "[data-role='settings-value']")[0];
      assert.ok(found, `missing value control for ${key}`);
      return found!;
    },
    saves: () => posted.filter(message => message.command === "settings/save"),
    removes: () => posted.filter(message => message.command === "settings/remove"),
    sendFacts: (settings, projectId = "p1") => {
      const merged = { ...DEFAULT_SETTINGS, ...settings };
      feature.handleMessage({
        t: "settings/management",
        projectId,
        revision: "rev-1",
        settings: merged,
      });
    },
    changeSelect: (key, value) => {
      const select = h.value(key);
      select.value = value;
      select.dispatch("change");
    },
    typeNumber: (key, value) => {
      const input = h.value(key);
      input.value = value;
      input.dispatch("input");
    },
    setConnectionLive: (live) => { connectionLive = live; },
    setRefuseOnPost: (next) => { refuseOnPost = next; },
    status: () => {
      const found = query(root(), "#settings-status")[0];
      assert.ok(found, "missing settings status");
      return found!;
    },
  };
  return h;
}

function plain(message: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

function saved(h: Harness, key: SettingsKey, scope: "global" | "project", entryRevision = "r-new"): void {
  h.feature.handleMessage({
    t: "settings/saved",
    scope,
    key,
    entryRevision,
    revision: "rev-2",
  });
}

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
    const status = (): Element => h.row("busySendMode").querySelectorAll("[data-role='settings-row-status']")[0]!;
    assert.equal(status().hidden, false);
    assert.match(textOf(status()), /Saved/);
    const undo = status().querySelectorAll("[data-role='settings-undo']")[0];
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
    h.row("busySendMode").querySelectorAll("[data-role='settings-undo']")[0]!.click();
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
    h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-undo']")[0]!.click();
    assert.deepEqual(plain(h.removes().at(-1)), {
      command: "settings/remove",
      scope: "global",
      key: "autoApprovePermissions",
      expectedRevision: "r-auto",
    });
    // The undo's own saved/removed frames never create a new Undo notice.
    h.feature.handleMessage({ t: "settings/removed", scope: "global", key: "autoApprovePermissions", entryRevision: null, revision: "rev-3" });
    assert.equal(h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-row-status']")[0]!.hidden, true);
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

    const resetOf = (key: SettingsKey): Element[] => h.row(key).querySelectorAll("[data-role='settings-row-reset']");
    // Default scope This project: no project layer → no Reset; global layer → effective line.
    assert.equal(resetOf("inactivityWarningSeconds").length, 0);
    assert.equal(
      h.row("inactivityWarningSeconds").querySelectorAll("[data-role='settings-effective']")[0]?.textContent,
      "Effective: 60 seconds (from Global)",
    );
    // logLevel is authored globally even while the switch is This project.
    assert.equal(resetOf("logLevel").length, 1);
    assert.equal(h.row("logLevel").querySelectorAll("[data-role='settings-effective']").length, 0);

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

    const row = h.row("autoApprovePermissions");
    assert.equal(row.querySelectorAll("[data-role='settings-effective']").length, 0, "selected project defines the value");
    const info = row.querySelectorAll("[data-role='settings-layers-info']")[0]!;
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
      h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-effective']")[0]?.textContent,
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
    h.row("busySendMode").querySelectorAll("[data-role='settings-row-reset']")[0]!.click();
    assert.equal(h.removes().length, 0, "Reset posts nothing while reconnecting");
    assert.equal(h.status().dataset.result, "refused");

    h.setConnectionLive(true);
    h.changeSelect("busySendMode", "sendNow");
    assert.equal(h.saves().length, 1, "Reset did not wedge the key");
    saved(h, "busySendMode", "global", "r-saved");

    h.setConnectionLive(false);
    const undo = (): void => h.row("busySendMode").querySelectorAll("[data-role='settings-undo']")[0]!.click();
    undo();
    assert.equal(h.saves().length, 1, "Undo posts nothing while reconnecting");
    assert.equal(h.removes().length, 0);
    assert.equal(h.status().dataset.result, "refused");
    assert.equal(h.row("busySendMode").querySelectorAll("[data-role='settings-row-status']")[0]!.hidden, false, "Undo stays available");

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
    const reset = (): void => h.row("busySendMode").querySelectorAll("[data-role='settings-row-reset']")[0]!.click();
    reset();
    assert.equal(h.removes().length, 1);
    h.feature.refuseOffline({ command: "settings/remove", scope: "global", key: "busySendMode" });
    assert.equal(h.status().dataset.result, "refused");
    reset();
    assert.equal(h.removes().length, 2, "the key is not wedged in flight");
  });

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
    const info = h.row("busySendMode").querySelectorAll("[data-role='settings-layers-info']")[0]!;
    info.focus();
    h.sendFacts({
      busySendMode: projection({
        value: "queue",
        scope: "global",
        layers: { global: { value: "queue", revision: "r-global" } },
      }),
    });
    const rebuiltInfo = h.row("busySendMode").querySelectorAll("[data-role='settings-layers-info']")[0]!;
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
    const reset = h.row("busySendMode").querySelectorAll("[data-role='settings-row-reset']")[0]!;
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

    const row = h.row("busySendMode");
    assert.equal(row.querySelectorAll("[data-role='settings-row-reset']").length, 0, "Reset is gone");
    assert.notEqual(h.env.document.activeElement, h.value("busySendMode"), "no arbitrary jump to another control");
    assert.notEqual(h.env.document.activeElement, h.value("autoApprovePermissions"), "no jump to another row");
    assert.equal((h.env.document.activeElement as Element | null)?.isConnected ?? false, false, "the old detached control was not refocused");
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
    const reset = (): void => h.row("busySendMode").querySelectorAll("[data-role='settings-row-reset']")[0]!.click();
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
    const conflict = (): Element => h.root().querySelectorAll("#settings-conflict")[0]!;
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
    const status = (): Element => h.row("busySendMode").querySelectorAll("[data-role='settings-row-status']")[0]!;
    assert.equal(status().hidden, false);

    h.setRefuseOnPost(true);
    h.row("busySendMode").querySelectorAll("[data-role='settings-undo']")[0]!.click();
    assert.equal(h.saves().length, 2);
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Saving/);
    assert.equal(status().hidden, false, "Undo stays available after a dropped write");

    h.setRefuseOnPost(false);
    h.row("busySendMode").querySelectorAll("[data-role='settings-undo']")[0]!.click();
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
    const status = (): Element => h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-row-status']")[0]!;
    assert.equal(status().hidden, false);

    h.setRefuseOnPost(true);
    h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-undo']")[0]!.click();
    assert.equal(h.removes().length, 1);
    assert.equal(h.status().dataset.result, "refused");
    assert.doesNotMatch(textOf(h.status()), /Removing/);
    assert.equal(status().hidden, false, "Undo stays available after a dropped removal");

    h.setRefuseOnPost(false);
    h.row("autoApprovePermissions").querySelectorAll("[data-role='settings-undo']")[0]!.click();
    assert.equal(h.removes().length, 2);
    assert.equal(status().hidden, true, "a sent Undo clears the notice");
  });
});
