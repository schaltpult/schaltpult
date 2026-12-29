// 8F5 (R-3): the command-palette feature factory on the shared fake DOM. The
// module owns the palette controller plus the header toggle and the Ctrl-K
// listener; main keeps the Escape listener. Activation reuses main's paths
// through ctx, which is the wiring this test pins.

import assert from "node:assert/strict";
import type { CatalogRecord, LauncherCatalogEntry } from "../src/client/agentChoices.js";
import { Element, minimalContext, type MinimalContext } from "./support/fakeDom.js";
import {
  createEscapeStack,
  createShellStub,
  loadFeature,
  recordedCalls,
  type EscapeStack,
} from "./support/featureHarness.js";

type Palette = { mount(): void; open(): void; close(restoreFocus?: boolean): void; isOpen(): boolean };

type Setup = {
  env: MinimalContext;
  palette: Palette;
  calls: string[];
  stack: EscapeStack;
  toggle: Element;
  setConnectionLive(next: boolean): void;
  setLauncherCatalog(next: { projectId: string; entries: readonly CatalogRecord[] } | undefined): void;
  setSelection(next: { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string }): void;
};

function setup(): Setup {
  const env = minimalContext();
  const { calls, note } = recordedCalls();
  const stack = createEscapeStack();
  let connectionLive = true;
  let catalogEntries: { projectId: string; entries: readonly CatalogRecord[] } | undefined;
  const session: { selection: { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string } } = {
    selection: { kind: "absent" },
  };
  const toggle = new Element("button");
  toggle.id = "command-palette";
  toggle.ownerDocument = env.document;
  env.root.append(toggle);
  const shell = createShellStub({ paletteToggle: toggle, filesToggle: new Element("button") });
  const palette = loadFeature<Palette>("palette", env, {
    shell,
    escapeStack: stack,
    session,
    lastOverviewSnapshot: () => undefined,
    recentRecords: () => [{ id: "p1", displayName: "One", canonicalDir: "/work/p1", lastOpenedAt: "2026-01-02T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" }],
    catalogEntries: () => catalogEntries,
    launcherEntries: (entries: readonly CatalogRecord[]): LauncherCatalogEntry[] => entries.map(entry => ({
      agentKey: entry.name,
      displayName: entry.name,
    })),
    connectionIsUsable: () => connectionLive,
    chatIsLive: () => false,
    requestRootActivation: (chatId: string) => { note(`activate:${chatId}`); },
    openRecent: async (projectId: string) => { note(`recent:${projectId}`); },
    openLauncher: () => { note("launcher"); },
    selectLauncherAgent: (agentKey: string) => { note(`select:${agentKey}`); },
    focusLauncherChoice: () => { note("focus-choice"); },
    openDrawer: (key: string) => { note(`drawer:${key}`); },
    setThemeChoice: (next: string) => { note(`theme:${next}`); },
  });
  return {
    env, palette, calls, stack, toggle,
    setConnectionLive: next => { connectionLive = next; },
    setLauncherCatalog: next => { catalogEntries = next; },
    setSelection: next => { session.selection = next; },
  };
}

const backdrop = (env: MinimalContext): Element | undefined =>
  env.document.body.find(el => el.dataset.role === "palette");

describe("palette feature (compiled module via shared fakeDom)", () => {
  it("mounts the backdrop hidden and opens from the header toggle", () => {
    const { env, palette, stack, toggle } = setup();
    palette.mount();
    const layer = backdrop(env);
    assert.ok(layer, "the controller appends its backdrop once");
    assert.equal(layer.hidden, true);
    toggle.dispatch("click");
    assert.equal(palette.isOpen(), true);
    assert.equal(layer.hidden, false);
    assert.equal(stack.isOpen("palette"), true);
    assert.equal(env.document.activeElement?.id, "palette-input");
  });

  it("opens on Ctrl-K and ignores the chord when a modifier is held", () => {
    const { env, palette } = setup();
    palette.mount();
    env.dispatchDocument("keydown", { ctrlKey: true, key: "k" });
    assert.equal(palette.isOpen(), true);
    palette.close(false);
    env.dispatchDocument("keydown", { ctrlKey: true, shiftKey: true, key: "k" });
    assert.equal(palette.isOpen(), false);
    env.dispatchDocument("keydown", { altKey: true, metaKey: true, key: "k" });
    assert.equal(palette.isOpen(), false);
  });

  it("activation closes first and then runs the main-owned path", () => {
    const { env, palette, calls, stack } = setup();
    palette.mount();
    palette.open();
    const list = backdrop(env)?.find(el => el.id === "palette-listbox");
    assert.ok(list && list.children.length > 0, "the project catalog is a palette entry");
    list.children[0]!.dispatch("click");
    assert.equal(palette.isOpen(), false);
    assert.equal(stack.isOpen("palette"), false);
    assert.deepEqual(calls, ["recent:p1"]);
  });

  it("ignores an IME-composing Enter in the palette input; a plain Enter activates", () => {
    const { env, palette, calls } = setup();
    palette.mount();
    palette.open();
    const input = env.document.body.find(el => el.id === "palette-input");
    assert.ok(input, "palette input mounted");
    const prevented = input!.dispatch("keydown", { key: "Enter", isComposing: true });
    assert.equal(prevented, false, "composing Enter keeps the IME default");
    assert.equal(palette.isOpen(), true, "palette stays open");
    assert.deepEqual(calls, []);
    input!.dispatch("keydown", { key: "Enter" });
    assert.equal(palette.isOpen(), false);
    assert.deepEqual(calls, ["recent:p1"]);
  });

  it("offers no new-conversation entry and refuses its activation while the connection is not live", () => {
    const { env, palette, calls, setConnectionLive, setLauncherCatalog, setSelection } = setup();
    setSelection({ kind: "present", projectId: "p1", canonicalDir: "/work/p1" });
    setLauncherCatalog({ projectId: "p1", entries: [{ name: "alpha", agentDefinition: { command: "alpha" } }] });
    palette.mount();
    palette.open();
    const option = () => env.document.body.find(el => el.dataset.kind === "new-conversation");
    assert.ok(option(), "live, the launcher agent is offered");
    // The connection drops while the palette is already showing the entry.
    setConnectionLive(false);
    option()!.click();
    assert.equal(palette.isOpen(), true, "the refused activation leaves the palette open");
    assert.deepEqual(calls, [], "no launcher was opened");
    palette.close(false);

    // A palette opened while not live omits the launcher entries entirely.
    palette.open();
    assert.equal(option(), undefined);
    palette.close(false);
  });

  it("restores focus to the invoking control on close", () => {
    const { env, palette, toggle } = setup();
    palette.mount();
    toggle.focus();
    palette.open();
    assert.notEqual(env.document.activeElement, toggle);
    palette.close(true);
    assert.equal(env.document.activeElement, toggle);
  });
});
