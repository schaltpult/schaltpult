// Extracted from ./projectsFeature.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 8F7 (R-3): the Projects drawer and recents catalog on the shared fake DOM.
// Behaviour under test: the mount/registration order contract, the authorized
// flip, the confirmed-selection fan-out, the catalog projection, row actions,
// and the one-time startup hint gate.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Selection = { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string };
type Recent = {
  id: string;
  displayName: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
  selected: boolean;
  active: boolean;
};
type CatalogRecord = { name: string; agentDefinition: { command: string; displayName?: string } };

type Projects = {
  mount(): void;
  setAuthorized(authorized: boolean): void;
  applySelectionState(projectId: string, canonicalDir: string): void;
  applyInitialHint(): void;
  loadRecents(): Promise<void>;
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  syncProjectFormState(): void;
  catalogEntries(): { readonly projectId: string; readonly entries: readonly CatalogRecord[] } | undefined;
  recentRecords(): readonly Recent[];
  preselection(): { projectId: string; canonicalDir: string; displayName: string } | undefined;
};

type Setup = {
  env: ReturnType<typeof minimalContext>;
  projects: Projects;
  drawerHome: Element;
  calls: string[];
  setSelection(next: Selection): void;
  getSelection(): Selection;
  setChatLive(next: boolean): void;
  setBootHint(next: string | null): void;
  setDrawerKey(next: "projects" | undefined): void;
};

function record(id: string, over: Partial<Recent> = {}): Recent {
  return {
    id,
    displayName: id,
    canonicalDir: `/work/${id}`,
    createdAt: "2024-01-01T00:00:00Z",
    lastOpenedAt: "2024-01-01T00:00:00Z",
    directory: "available",
    selected: false,
    active: false,
    ...over,
  };
}

function setup(): Setup {
  const env = minimalContext();
  const drawerHome = new Element("div");
  env.root.append(drawerHome);
  const calls: string[] = [];
  let selection: Selection = { kind: "absent" };
  let chatLive = false;
  let bootHint: string | null = null;
  let drawerKey: "projects" | undefined;
  const status = new Element("p");
  const shell = {
    regions: { status },
    registerDrawer: (key: string, _label: string, element: Element) => calls.push(`register:${key}:${element.id}`),
    setProject: (label: { name: string; path: string } | undefined) => calls.push(`project:${label?.name ?? ""}:${label?.path ?? ""}`),
    showSurface: (surface: string) => calls.push(`surface:${surface}`),
    drawerKey: () => drawerKey,
  };
  env.context.fetch = async (url: string) => {
    if (url === "/api/projects") {
      return { ok: true, status: 200, json: async () => ({ projects: [
        record("p1", { lastOpenedAt: "2024-02-01T00:00:00Z" }),
        record("p2", { lastOpenedAt: "2024-03-01T00:00:00Z", directory: "missing" }),
      ] }) };
    }
    if (url === "/api/projects/p1/catalog") {
      return { ok: true, status: 200, json: async () => ({ entries: [
        { name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } },
      ] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  env.context.history = { replaceState: () => calls.push("replace-state") };
  env.context.location = { pathname: "/" };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "projectsFeature.js"),
  ) as { createProjectsFeature(ctx: Record<string, unknown>): Projects };
  const projects = module.createProjectsFeature({
    shell,
    localStatus: { raise: () => undefined, clear: () => false },
    drawerHome,
    root: env.root,
    selection: () => selection,
    setSelection: (next: Selection) => { selection = next; },
    chatView: () => undefined,
    chatIsLive: () => chatLive,
    postToHost: (message: Record<string, unknown>) => calls.push(`post:${String(message.command)}`),
    openDrawer: (key: string) => calls.push(`drawer:${key}`),
    closeDrawer: (restoreFocus: boolean) => calls.push(`close-drawer:${restoreFocus}`),
    openLauncher: () => calls.push("launcher"),
    renderChatEmpty: () => calls.push("empty"),
    syncFilesProject: () => calls.push("files"),
    syncDuplicateAvailability: () => calls.push("duplicate"),
    applyLauncherCatalog: (projectId: string, entries: readonly CatalogRecord[]) => calls.push(`catalog:${projectId}:${entries.length}`),
    refreshConfiguration: async () => {},
    applyConfigurationPreselect: () => calls.push("preselect"),
    settingsOpen: () => false,
    requestSettingsRead: () => {},
    setDisplay: (state: string) => calls.push(`display:${state}`),
    clearLoadingConversation: () => calls.push("clear-loading"),
    rememberProject: (projectId: string) => calls.push(`remember:${projectId}`),
    lastProjectKey: "schaltpult.lastProject",
    relativeTimeLabel: (value: string) => value,
    freshBootstrap: () => false,
    bootProjectHint: () => bootHint,
  });
  return {
    env,
    projects,
    drawerHome,
    calls,
    setSelection: (next: Selection) => { selection = next; },
    getSelection: () => selection,
    setChatLive: next => { chatLive = next; },
    setBootHint: next => { bootHint = next; },
    setDrawerKey: next => { drawerKey = next; },
  };
}

describe("projects feature (compiled module via shared fakeDom)", () => {
  it("mounts, registers and appends the Projects drawer before any show", () => {
    const { projects, drawerHome, calls } = setup();
    projects.mount();
    assert.deepEqual(calls, ["register:projects:projects-shell"]);
    assert.deepEqual(drawerHome.children.map(child => child.id), ["projects-shell"]);
    const shell = drawerHome.children[0]!;
    assert.equal(shell.querySelector("#recents")?.id, "recents");
    assert.equal(shell.querySelector("#project-form")?.id, "project-form");
  });
});
