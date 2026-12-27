// 8F7 (R-3): the one no-conversation surface on the shared fake DOM.
// Behaviour under test: the surface kind as a projection of selection/catalog/
// directory facts, the recents extra, and the exact action each kind wires.

import assert from "node:assert/strict";
import { isAbsolute, join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type Selection = { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string };
type PreSelection = { projectId: string; canonicalDir: string; displayName: string };
type RecentRecord = {
  id: string;
  displayName: string;
  canonicalDir: string;
  createdAt: string;
  lastOpenedAt: string;
  directory: "available" | "missing" | "unreachable";
};

type EmptySurface = { render(): void };

type Setup = {
  empty: EmptySurface;
  chatEmpty: Element;
  calls: string[];
  submitted: Array<{ value: string; button: string; messageRole: string | undefined }>;
  setSelection(next: Selection): void;
  setPreselection(next: PreSelection | undefined): void;
  setCatalog(next: { projectId: string; entries: unknown[] } | undefined): void;
  setRecords(next: RecentRecord[]): void;
  setDirectoryAvailable(next: boolean): void;
};

function setup(): Setup {
  const env = minimalContext();
  const chatEmpty = env.mountPoint("chat-empty");
  const calls: string[] = [];
  const session: { selection: Selection } = { selection: { kind: "absent" } };
  let preselection: PreSelection | undefined;
  let opening: { name: string; chatTitle?: string } | undefined;
  let catalog: { projectId: string; entries: unknown[] } | undefined;
  let records: RecentRecord[] = [];
  let directoryAvailable = true;
  const submitted: Array<{ value: string; button: string; messageRole: string | undefined }> = [];
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "emptySurfaceFeature.js"),
  ) as { createEmptySurfaceFeature(ctx: Record<string, unknown>): EmptySurface };
  const empty = module.createEmptySurfaceFeature({
    shell: { regions: { chatEmpty } },
    session,
    preselection: () => preselection,
    opening: () => opening,
    catalogEntries: () => catalog,
    recentRecords: () => records,
    directoryAvailable: () => directoryAvailable,
    openRecent: (projectId: string, trigger?: HTMLButtonElement) => {
      calls.push(`open:${projectId}:${trigger === undefined ? "no-trigger" : "trigger"}`);
      return Promise.resolve();
    },
    openLauncher: () => calls.push("launcher"),
    openAgentManagement: () => calls.push("agent-management"),
    openDrawer: (key: string) => calls.push(`drawer:${key}`),
    submitProjectDirectory: (input: HTMLInputElement, button: HTMLButtonElement, message: HTMLElement) => {
      submitted.push({ value: input.value, button: button.textContent ?? "", messageRole: message.getAttribute("role") ?? undefined });
      calls.push(`submit:${input.value}`);
      return Promise.resolve();
    },
    relativeTimeLabel: (value: string) => value,
  });
  return {
    empty,
    chatEmpty,
    calls,
    submitted,
    setSelection: next => { session.selection = next; },
    setPreselection: next => { preselection = next; },
    setCatalog: next => { catalog = next; },
    setRecords: next => { records = next; },
    setDirectoryAvailable: next => { directoryAvailable = next; },
  };
}

function actionOf(chatEmpty: Element, role: string): Element | undefined {
  return chatEmpty.querySelector(`[data-role='${role}']`);
}

describe("empty surface feature (compiled module via shared fakeDom)", () => {
  it("lists recent projects as row buttons, opens one, and submits the inline open-folder form", () => {
    const { empty, chatEmpty, calls, submitted, setRecords } = setup();
    setRecords([
      { id: "old", displayName: "Old", canonicalDir: "/old", createdAt: "2024-01-01T00:00:00Z", lastOpenedAt: "2024-01-01T00:00:00Z", directory: "available" },
      { id: "new", displayName: "New", canonicalDir: "/new", createdAt: "2024-01-01T00:00:00Z", lastOpenedAt: "2024-02-01T00:00:00Z", directory: "missing" },
    ]);
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "no-project");
    assert.ok(chatEmpty.querySelector(".brand-mark"), "the start page carries the product mark");
    const rows = Array.from(chatEmpty.querySelectorAll("[data-role='chat-empty-recent']"));
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => row.tag === "button"), "each recent row is one button");
    assert.deepEqual(rows.map(row => row.dataset.projectId), ["new", "old"], "most recently opened first");
    assert.equal(rows[0]!.querySelector(".acp-chip")?.textContent, "Missing");

    rows[0]!.click();
    assert.deepEqual(calls, ["open:new:no-trigger"]);

    assert.equal(chatEmpty.find(el => el.tag === "button" && el.textContent === "Choose a project"), undefined,
      "the start page no longer offers the old Choose a project button");
    const form = chatEmpty.querySelector("[data-role='chat-empty-open-form']")!;
    assert.ok(form, "the inline open-folder form is present");
    const input = form.querySelector("input")!;
    assert.equal(input.placeholder, "Absolute path, e.g. /home/you/code/my-project");
    assert.ok(isAbsolute(input.placeholder.split("e.g. ")[1]!), "the placeholder example is an absolute path the server accepts");
    input.value = "/work/example";
    form.dispatch("submit");
    assert.deepEqual(submitted, [{ value: "/work/example", button: "Open", messageRole: "status" }]);
    assert.ok(calls.includes("submit:/work/example"), "the form calls the shared directory submit path");

    const manage = chatEmpty.find(el => el.tag === "button" && el.textContent === "Manage projects");
    assert.ok(manage, "a small Manage projects text button remains");
    manage!.click();
    assert.equal(calls.at(-1), "drawer:projects");
  });

  it("turns a preselection into one explicit open action plus the drawer escape", () => {
    const { empty, chatEmpty, calls, setPreselection } = setup();
    setPreselection({ projectId: "p1", canonicalDir: "/work/p1", displayName: "P1" });
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "preselected");
    const open = actionOf(chatEmpty, "chat-empty-open");
    assert.ok(open, "the hinted project has one open action");
    open!.click();
    assert.deepEqual(calls, ["open:p1:trigger"]);

    const browse = chatEmpty.find(el => el.tag === "button" && el.textContent === "Manage projects");
    assert.ok(browse);
    browse!.click();
    assert.deepEqual(calls, ["open:p1:trigger", "drawer:projects"]);
  });

  it("makes zero agents a distinct surface that opens agent management", () => {
    const { empty, chatEmpty, calls, setSelection, setCatalog } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    setCatalog({ projectId: "p1", entries: [] });
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "zero-agents");
    const action = chatEmpty.querySelector(".acp-btn");
    assert.ok(action, "one action");
    action!.click();
    assert.deepEqual(calls, ["agent-management"]);
  });

  it("reports an unavailable working directory before offering a new conversation", () => {
    const { empty, chatEmpty, setSelection, setCatalog, setDirectoryAvailable } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    setCatalog({ projectId: "p1", entries: [{ name: "agent" }] });
    setDirectoryAvailable(false);
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "directory-unavailable");
  });

  it("offers the new-conversation action once the project and catalog are usable", () => {
    const { empty, chatEmpty, calls, setSelection, setCatalog } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    setCatalog({ projectId: "p1", entries: [{ name: "agent" }] });
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "no-selection");
    actionOf(chatEmpty, "chat-empty-start")!.click();
    assert.deepEqual(calls, ["launcher"]);
  });

  it("falls back to the new-conversation surface without a catalog projection", () => {
    const { empty, chatEmpty, setSelection } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    empty.render();
    assert.equal(chatEmpty.dataset.kind, "no-selection");
    assert.equal(chatEmpty.querySelectorAll("[data-role='chat-empty-recents']").length, 0);
  });

  it("keeps the typed folder, its message and the focus when the surface is drawn again", () => {
    const { empty, chatEmpty, setRecords, setSelection } = setup();
    empty.render();
    const input = (): Element => chatEmpty.querySelector("input")!;
    input().value = "/work/half-ty";
    input().focus();
    chatEmpty.querySelector(".acp-empty-open-message")!.textContent = "Refused: nope";
    let focused = 0;
    const focus = input().focus.bind(input());
    input().focus = () => { focused += 1; focus(); };
    setRecords([{ id: "new", displayName: "New", canonicalDir: "/new", createdAt: "2024-01-01T00:00:00Z", lastOpenedAt: "2024-02-01T00:00:00Z", directory: "available" }]);
    empty.render();
    assert.ok(actionOf(chatEmpty, "chat-empty-recent"), "the late project list is shown");
    assert.equal(input().value, "/work/half-ty");
    assert.equal(focused, 1, "a browser drops the focus of a node that is taken out");
    assert.equal(chatEmpty.querySelector(".acp-empty-open-message")!.textContent, "Refused: nope");
    setSelection({ kind: "present", projectId: "p", canonicalDir: "/p" });
    empty.render();
    setSelection({ kind: "absent" });
    empty.render();
    assert.equal(input().value, "", "a selected project ends the form");
  });
});
