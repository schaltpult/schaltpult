// 8F7 (R-3): the Projects drawer and recents catalog on the shared fake DOM.
// Behaviour under test: the mount/registration order contract, the authorized
// flip, the confirmed-selection fan-out, the catalog projection, row actions,
// and the one-time startup hint gate.

import assert from "node:assert/strict";
import { Element, loadSourceModule, minimalContext, textOf } from "./support/fakeDom.js";
import { waitUntil } from "./support/waitFor.js";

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
type CatalogRecord = {
  name: string;
  description?: string;
  version?: string;
  agentDefinition: { command: string; displayName?: string; description?: string; version?: string };
};

type Projects = {
  mount(): void;
  setAuthorized(authorized: boolean): void;
  applySelectionState(projectId: string, canonicalDir: string): void;
  applyInitialHint(): void;
  openLast(): void;
  loadRecents(): Promise<void>;
  loadLauncherAgents(projectId: string, message: HTMLElement | null): Promise<void>;
  syncProjectFormState(): void;
  submitProjectDirectory(input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement): Promise<void>;
  launcherEntries(entries: readonly CatalogRecord[]): Array<{
    agentKey: string; displayName: string; title?: string; description?: string;
  }>;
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
  setConnectionLive(next: boolean): void;
  setBootHint(next: string | null): void;
  setDrawerKey(next: "projects" | undefined): void;
};

const find = (env: ReturnType<typeof minimalContext>, role: string): Element | undefined =>
  (env.document.body as Element).find(element => element.dataset.role === role);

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

function setup(options: { onFetch?: (url: string) => void; forget?: () => Promise<unknown>; switched?: { kind: string; reason?: string }; newest?: Recent["directory"] } = {}): Setup {
  const env = minimalContext();
  const drawerHome = new Element("div");
  env.root.append(drawerHome);
  const calls: string[] = [];
  const session: { selection: Selection } = { selection: { kind: "absent" } };
  let chatLive = false;
  let connectionLive = true;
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
    options.onFetch?.(url);
    if (url === "/api/projects/forget" && options.forget !== undefined) return options.forget();
    if (url === "/api/projects") {
      return { ok: true, status: 200, json: async () => ({ projects: [
        record("p1", { lastOpenedAt: "2024-02-01T00:00:00Z" }),
        record("p2", { lastOpenedAt: "2024-03-01T00:00:00Z", directory: options.newest ?? "missing" }),
      ] }) };
    }
    if (url === "/api/projects/p1/catalog") {
      return { ok: true, status: 200, json: async () => ({ entries: [
        { name: "alpha", agentDefinition: { command: "/bin/a", displayName: "Alpha" } },
      ] }) };
    }
    if (url === "/api/projects/select") {
      return { ok: true, status: 200, json: async () => ({ projectId: "p9", canonicalDir: "/work/new", existed: false }) };
    }
    if (url === "/api/projects/p9/catalog") {
      return { ok: true, status: 200, json: async () => ({ entries: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  env.context.history = { replaceState: () => calls.push("replace-state") };
  env.context.location = { pathname: "/" };
  const module = loadSourceModule<{ createProjectsFeature(ctx: Record<string, unknown>): Projects }>(
    env,
    "src/webapp/features/projectsFeature.js",
  );
  const { browserHttp } = loadSourceModule<{ browserHttp: unknown }>(env, "src/webapp/browserPorts.js");
  const projects = module.createProjectsFeature({
    http: browserHttp,
    shell,
    localStatus: { raise: () => undefined, clear: () => false },
    drawerHome,
    root: env.root,
    session,
    chatView: () => undefined,
    chatIsLive: () => chatLive,
    leavesProjectFor: (projectId: string) => session.selection.kind === "present" && session.selection.projectId !== projectId && chatLive,
    switchProject: async (target: { projectId: string }) => { calls.push(`switch:${target.projectId}`); return options.switched ?? { kind: "leaving" }; },
    connectionIsUsable: () => connectionLive,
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
    relativeTimeLabel: (value: string) => value,
    bootProjectHint: () => bootHint,
  });
  return {
    env,
    projects,
    drawerHome,
    calls,
    setSelection: (next: Selection) => { session.selection = next; },
    getSelection: () => session.selection,
    setChatLive: next => { chatLive = next; },
    setConnectionLive: next => { connectionLive = next; },
    setBootHint: next => { bootHint = next; },
    setDrawerKey: next => { drawerKey = next; },
  };
}

type MountedSetup = Setup & { shell: Element };

async function mountedSetup(
  options: Parameters<typeof setup>[0] & {
    selection?: { projectId: string; canonicalDir: string };
    recents?: boolean;
  } = {},
): Promise<MountedSetup> {
  const { selection, recents, ...setupOptions } = options;
  const mounted = setup(setupOptions);
  mounted.projects.mount();
  if (selection !== undefined) mounted.setSelection({ kind: "present", ...selection });
  if (recents === true) await mounted.projects.loadRecents();
  return { ...mounted, shell: mounted.drawerHome.children[0]! };
}

describe("projects feature (compiled module via shared fakeDom)", () => {

  it("hides the drawer outside the authorized state", () => {
    const { projects, drawerHome } = setup();
    projects.mount();
    const shell = drawerHome.children[0]!;
    projects.setAuthorized(false);
    assert.equal(shell.hidden, true);
    projects.setAuthorized(true);
    assert.equal(shell.hidden, false);
  });

  it("applies a confirmed selection to the shell, storage, files and duplicate surfaces", () => {
    const { env, projects, calls } = setup();
    projects.mount();
    projects.applySelectionState("p1", "/work/p1");
    assert.deepEqual(calls.filter(call => !call.startsWith("register:")), [
      "remember:p1",
      "files",
      "duplicate",
      "project:p1:/work/p1",
    ]);
    assert.equal(env.root.dataset.project, "p1");
    assert.deepEqual(env.document.getElementById("canonical-dir")?.textContent, "/work/p1");
  });

  it("projects the effective agent catalog and the launcher options", async () => {
    const { projects, calls, setSelection } = setup();
    projects.mount();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    await projects.loadRecents();
    await projects.loadLauncherAgents("p1", null);
    assert.deepEqual(calls.filter(call => call.startsWith("catalog:")), ["catalog:p1:1"]);
    assert.deepEqual(projects.catalogEntries()?.entries.map(entry => entry.name), ["alpha"]);
    assert.ok(calls.includes("empty"), "the empty surface is re-projected from the fresh catalog");
    assert.equal(projects.recentRecords().length, 2);
  });

  it("renders the current row and the per-row open/new-tab/forget actions", async () => {
    const { shell } = await mountedSetup({
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    const recents = shell.querySelector("#recents")!;
    const rows = recents.children;
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map(row => row.dataset.projectId), ["p2", "p1"], "most recently opened first");
    assert.equal(rows[1]!.dataset.current, "true");
    assert.equal(rows[1]!.querySelector(".open-recent"), undefined, "the current project offers no same-tab open");
    assert.ok(rows[1]!.querySelector(".open-in-new-tab"));
    const missingForget = rows[0]!.querySelector(".forget-project")!;
    assert.ok(missingForget, "a missing directory offers Forget");
    assert.equal(missingForget.disabled, false);
    const currentForget = rows[1]!.querySelector(".forget-project")!;
    assert.ok(currentForget, "the current row shows a disabled Forget");
    assert.equal(currentForget.disabled, true);
    assert.equal(currentForget.title, "Project in use — stop its work first");
    assert.match(currentForget.getAttribute("aria-label") ?? "", /Project in use — stop its work first/);
    assert.ok(rows[0]!.querySelector(".open-recent"), "a non-current row offers Open");
  });

  it("offers Forget for an available non-current row too", async () => {
    const { shell } = await mountedSetup({
      selection: { projectId: "p9", canonicalDir: "/work/p9" },
      recents: true,
    });
    const rows = shell.querySelector("#recents")!.children;
    const forget = rows.find(row => row.dataset.projectId === "p1")!.querySelector(".forget-project")!;
    assert.equal(forget.disabled, false, "an available project not open here can be forgotten");
  });

  it("forget asks first, says what stays, and sends nothing on Cancel", async () => {
    let sent = 0;
    const { env, shell } = await mountedSetup({
      forget: async () => { sent += 1; return { ok: true, status: 200, json: async () => ({}) }; },
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    const recents = shell.querySelector("#recents")!;
    const forget = (): void => recents.children.find(candidate => candidate.dataset.projectId === "p2")!.querySelector(".forget-project")!.click();
    forget();
    const text = textOf(find(env, "confirm-dialog")!);
    for (const kept of ["agent definitions", "API keys", "settings", "consents", "favourites", "permission rules"]) assert.ok(text.includes(kept), kept);
    for (const said of ["folder", "agents' own sessions stay as they are", "fresh entry", "history, sessions and saved messages"]) assert.ok(text.includes(said), said);
    find(env, "confirm-cancel")!.click();
    await waitUntil(() => find(env, "confirm-dialog") === undefined, "confirm dialog dismissed");
    assert.equal(find(env, "confirm-dialog"), undefined);
    assert.equal(sent, 0);
    assert.equal(recents.children.length, 2);
    forget();
    find(env, "confirm-accept")!.click();
    await waitUntil(() => recents.children.length === 1, "forgotten row removed");
    assert.equal(sent, 1);
    assert.equal(recents.children.length, 1);
  });

  it("forget shows one sentence on other statuses and network failures and keeps the row", async () => {
    for (const outcome of ["status", "network"] as const) {
      const { env, shell } = await mountedSetup({
        forget: outcome === "status"
          ? async () => ({ ok: false, status: 500, json: async () => ({}) })
          : async () => { throw new Error("offline"); },
        selection: { projectId: "p1", canonicalDir: "/work/p1" },
        recents: true,
      });
      const recents = shell.querySelector("#recents")!;
      const row = recents.children.find(candidate => candidate.dataset.projectId === "p2")!;
      row.querySelector(".forget-project")!.click();
      find(env, "confirm-accept")!.click();
      const message = shell.querySelector("#project-message")!;
      await waitUntil(() => message.dataset.result === "refused", `${outcome}: refusal rendered`);
      assert.ok(recents.children.includes(row), `${outcome}: the row stays`);
      assert.equal(message.dataset.result, "refused", `${outcome}: refused result`);
      assert.equal(
        message.textContent,
        outcome === "status"
          ? "Could not forget the project (500)."
          : "Could not forget the project — the server could not be reached.",
      );
    }
  });

  it("forget shows the project-in-use refusal where the other failures go and keeps the row", async () => {
    const { env, shell } = await mountedSetup({
      forget: async () => ({ ok: false, status: 409, json: async () => ({ error: "project-in-use" }) }),
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    const recents = shell.querySelector("#recents")!;
    const row = recents.children.find(candidate => candidate.dataset.projectId === "p2")!;
    row.querySelector(".forget-project")!.click();
    find(env, "confirm-accept")!.click();
    const message = shell.querySelector("#project-message")!;
    await waitUntil(() => message.dataset.result === "project-in-use", "in-use refusal rendered");
    assert.equal(message.textContent, "Project in use — stop its work first");
    assert.ok(recents.children.includes(row), "the row stays");
  });

  it("starts the add-project input empty with the shared placeholder and path completion", async () => {
    const { env, projects, drawerHome, setSelection } = setup();
    projects.mount();
    projects.applySelectionState("p1", "/work/p1");
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    await projects.loadRecents();
    const shell = drawerHome.children[0]!;
    const input = shell.querySelector("#directory")!;
    assert.equal(input.value, "", "selecting a project never prefills the add field");
    assert.equal(input.placeholder, "Absolute path, e.g. /home/you/code/my-project");
    const datalist = shell.querySelector("#project-directory-list")!;
    assert.equal(datalist.tag, "datalist");
    assert.equal(input.getAttribute("list"), "project-directory-list");
    assert.deepEqual(datalist.children.map(option => option.value), ["/work/p2", "/work/p1"]);
  });

  it("renders the new-tab action as a labelled external-link icon that opens the project URL", async () => {
    const { env, shell } = await mountedSetup({
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    const rows = shell.querySelector("#recents")!.children;
    const openTab = rows[0]!.querySelector(".open-in-new-tab")!;
    assert.equal(openTab.getAttribute("aria-label"), "Open p2 in new tab");
    assert.equal(openTab.title, "Open p2 in new tab");
    assert.equal(openTab.textContent, "");
    assert.ok(openTab.querySelector("svg"), "the external-link icon builds the control");
    const opened: string[][] = [];
    (env.context.window as Record<string, unknown>).open = (...args: unknown[]) => {
      opened.push(args.map(String));
      return null;
    };
    openTab.click();
    assert.deepEqual(opened, [["/?project=p2", "_blank", "noopener"]]);
  });

  it("derives the launcher card description from the catalog record, else command basename plus version", () => {
    const { projects } = setup();
    const entries = projects.launcherEntries([
      { name: "described", description: "Runs checks", version: "9.9", agentDefinition: { command: "/usr/bin/agent", displayName: "Described" } },
      { name: "bare", agentDefinition: { command: "/opt/tools/bin/runner", displayName: "Bare" } },
      { name: "versioned", version: "1.2.3", agentDefinition: { command: "C:\\tools\\runner.exe", displayName: "Versioned" } },
    ]);
    assert.equal(entries[0]!.description, "Runs checks");
    assert.equal(entries[1]!.description, "runner");
    assert.equal(entries[2]!.description, "runner.exe 1.2.3");
    assert.equal(entries[1]!.title, "bare: /opt/tools/bin/runner");
  });

  it("submits the shared directory form path and resolves through the confirmed selection", async () => {
    const { env, projects, drawerHome, calls } = setup();
    projects.mount();
    const shell = drawerHome.children[0]!;
    const input = shell.querySelector("#directory")!;
    const button = shell.querySelector("#select-project")!;
    const message = shell.querySelector("#project-message")!;
    input.value = "/work/new";
    await projects.submitProjectDirectory(
      input as unknown as HTMLInputElement,
      button as unknown as HTMLButtonElement,
      message as unknown as HTMLElement,
    );
    assert.equal(env.root.dataset.project, "p9");
    assert.equal(message.dataset.result, "selected");
    assert.ok(calls.includes("post:webview/ready"));
    assert.ok(calls.includes("launcher"), "success still lands on the launcher");
  });

  it("refuses a directory submit while the connection is not live and never opens the launcher", async () => {
    const { env, projects, drawerHome, calls, setConnectionLive, getSelection } = setup();
    projects.mount();
    const shell = drawerHome.children[0]!;
    const input = shell.querySelector("#directory")!;
    const button = shell.querySelector("#select-project")!;
    const message = shell.querySelector("#project-message")!;
    input.value = "/work/new";
    setConnectionLive(false);
    await projects.submitProjectDirectory(
      input as unknown as HTMLInputElement,
      button as unknown as HTMLButtonElement,
      message as unknown as HTMLElement,
    );
    assert.equal(getSelection().kind, "absent", "the refused submit never adopted a project");
    assert.equal(message.dataset.result, "refused");
    assert.match(message.textContent ?? "", /Connection lost/);
    assert.equal(calls.includes("launcher"), false);
    assert.equal(calls.includes("post:webview/ready"), false);
    assert.equal(env.root.dataset.project, undefined);
  });

  it("does not open the launcher when the connection drops before a successful open lands", async () => {
    let dropOnSelect: (() => void) | undefined;
    const { projects, drawerHome, calls, setConnectionLive } = setup({
      onFetch: url => { if (url === "/api/projects/select") dropOnSelect?.(); },
    });
    dropOnSelect = () => setConnectionLive(false);
    projects.mount();
    const shell = drawerHome.children[0]!;
    const input = shell.querySelector("#directory")!;
    input.value = "/work/new";
    await projects.submitProjectDirectory(
      input as unknown as HTMLInputElement,
      shell.querySelector("#select-project") as unknown as HTMLButtonElement,
      shell.querySelector("#project-message") as unknown as HTMLElement,
    );
    assert.equal(calls.includes("launcher"), false);
    const message = shell.querySelector("#project-message")!;
    assert.equal(message.dataset.result, "refused");
    assert.match(message.textContent ?? "", /Connection lost/);
  });

  it("opens the project opened last, unless one is open or its directory is gone", async () => {
    const opens = async (over: Parameters<typeof setup>[0], selection?: Selection): Promise<string[]> => {
      const urls: string[] = [];
      const { projects, setSelection } = setup({ ...over, onFetch: url => urls.push(url) });
      projects.mount();
      projects.openLast();
      assert.deepEqual(urls, [], "nothing is listed yet");
      await projects.loadRecents();
      if (selection !== undefined) setSelection(selection);
      projects.openLast();
      await new Promise(resolve => setImmediate(resolve));
      return urls.filter(url => url === "/api/projects/open");
    };
    assert.equal((await opens({ newest: "available" })).length, 1);
    assert.equal((await opens({ newest: "missing" })).length, 0);
    assert.equal((await opens({ newest: "available" }, { kind: "present", projectId: "p1", canonicalDir: "/work/p1" })).length, 0);
  });

  it("does nothing at startup without a hint", async () => {
    const { projects, calls } = setup();
    projects.mount();
    await projects.loadRecents();
    calls.length = 0;
    projects.applyInitialHint();
    assert.equal(calls.length, 0, "no hint means no surface change");
  });

  it("applies the startup hint once and keeps the preselection non-authoritative", async () => {
    const { projects, calls, setBootHint } = setup();
    projects.mount();
    await projects.loadRecents();
    calls.length = 0;
    setBootHint("p1");
    projects.applyInitialHint();
    assert.ok(calls.includes("replace-state"));
    assert.equal(projects.preselection()?.projectId, "p1");
    assert.ok(calls.includes("empty"));
    assert.equal(JSON.stringify(projects.preselection()), JSON.stringify({ projectId: "p1", canonicalDir: "/work/p1", displayName: "p1" }));

    calls.length = 0;
    projects.applyInitialHint();
    assert.equal(calls.length, 0, "the hint is applied once");
  });

  it("leaves the project of a live chat from a row and from the form", async () => {
    const { projects, calls, setChatLive, shell } = await mountedSetup({
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    setChatLive(true);
    projects.syncProjectFormState();
    assert.equal(shell.querySelector("#project-form-toggle")?.hidden, false, "the add form steps back beside a chat");
    const directory = shell.querySelector("#directory")!;
    assert.equal(directory.disabled === true, false);
    calls.length = 0;
    shell.querySelector(".open-recent")!.click();
    await waitUntil(() => calls.includes("switch:p2"), "project switch requested");
    assert.deepEqual(calls, ["switch:p2"], "nothing of this document changes for the next project");
  });

  it("keeps the project and says why when the switch is refused", async () => {
    const { setChatLive, shell, getSelection } = await mountedSetup({
      switched: { kind: "refused", reason: "the directory is missing" },
      selection: { projectId: "p1", canonicalDir: "/work/p1" },
      recents: true,
    });
    setChatLive(true);
    shell.querySelector(".open-recent")!.click();
    const message = shell.querySelector("#project-message")!;
    await waitUntil(() => message.dataset.result === "refused", "switch refusal rendered");
    assert.equal(message.dataset.result, "refused");
    assert.match(message.textContent ?? "", /the directory is missing/);
    assert.deepEqual(getSelection(), { kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
  });
});
