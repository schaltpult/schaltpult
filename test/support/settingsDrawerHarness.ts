// Shared settings drawer harness: compiled feature on the shared fake DOM.
import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, textOf } from "./fakeDom.js";
import { createManualClock, type ManualClock } from "./manualClock.js";

export type SettingsKey = "autoApprovePermissions" | "busySendMode" | "inactivityWarningSeconds" | "logLevel";

export type SettingsFeature = {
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

export type LayerFacts = { value: unknown; revision: string };
export type ProjectionFacts = {
  value: unknown;
  scope: "default" | "global" | "project";
  entryRevision: string | null;
  layers: { global?: LayerFacts; project?: LayerFacts };
};

export function projection(overrides: Partial<ProjectionFacts> = {}): ProjectionFacts {
  return { value: "ask", scope: "default", entryRevision: null, layers: {}, ...overrides };
}

export type Harness = {
  env: ReturnType<typeof minimalContext>;
  feature: SettingsFeature;
  clock: ManualClock;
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
  rowStatus(key: SettingsKey): Element;
  undo(key: SettingsKey): Element;
  reset(key: SettingsKey): Element | undefined;
  effective(key: SettingsKey): Element | undefined;
  layersInfo(key: SettingsKey): Element;
  conflict(): Element;
};

export const DEFAULT_SETTINGS: Record<SettingsKey, ProjectionFacts> = {
  autoApprovePermissions: projection({ value: "ask" }),
  busySendMode: projection({ value: "queue" }),
  inactivityWarningSeconds: projection({ value: 300 }),
  logLevel: projection({ value: "info" }),
};

export function setup(withProject = true): Harness {
  const env = minimalContext();
  const drawerHome = new Element("div");
  env.root.append(drawerHome);
  const posted: Record<string, unknown>[] = [];
  const clock = createManualClock();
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
    join(__dirname, "..", "..", "src", "webapp", "features", "settingsFeature.js"),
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
    connectionIsUsable: () => connectionLive,
    openReset: () => undefined,
    http: async () => ({ ok: true, status: 200, json: async () => ({ devices: [] }) }),
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  featureRef = feature;
  feature.mount();
  assert.deepEqual(registered, ["settings:Settings:settings-shell"]);

  const root = (): Element => feature.settingsShell;
  const query = (parent: Element, selector: string): Element[] => parent.querySelectorAll(selector);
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
    rowStatus: key => {
      const found = query(rowOf(key), "[data-role='settings-row-status']")[0];
      assert.ok(found, `missing row status for ${key}`);
      return found!;
    },
    undo: key => {
      const found = query(rowOf(key), "[data-role='settings-undo']")[0];
      assert.ok(found, `missing undo for ${key}`);
      return found!;
    },
    reset: key => query(rowOf(key), "[data-role='settings-row-reset']")[0],
    effective: key => query(rowOf(key), "[data-role='settings-effective']")[0],
    layersInfo: key => {
      const found = query(rowOf(key), "[data-role='settings-layers-info']")[0];
      assert.ok(found, `missing layers info for ${key}`);
      return found!;
    },
    conflict: () => {
      const found = query(root(), "#settings-conflict")[0];
      assert.ok(found, "missing settings conflict");
      return found!;
    },
  };
  return h;
}

export function plain(message: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(message)) as Record<string, unknown>;
}

export function saved(h: Harness, key: SettingsKey, scope: "global" | "project", entryRevision = "r-new"): void {
  h.feature.handleMessage({
    t: "settings/saved",
    scope,
    key,
    entryRevision,
    revision: "rev-2",
  });
}
