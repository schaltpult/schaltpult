// 8F5 (R-3): the command-palette feature factory on the shared fake DOM. The
// module owns the palette controller plus the header toggle and the Ctrl-K
// listener; main keeps the Escape listener. Activation reuses main's paths
// through ctx, which is the wiring this test pins.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext, type MinimalContext } from "./support/fakeDom.js";

type Palette = { mount(): void; open(): void; close(restoreFocus?: boolean): void; isOpen(): boolean };

type Setup = {
  env: MinimalContext;
  palette: Palette;
  calls: string[];
  stack: Set<string>;
  toggle: Element;
  setConnectionLive(next: boolean): void;
  setLauncherCatalog(next: { projectId: string; entries: unknown[] } | undefined): void;
  setSelection(next: { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string }): void;
};

function setup(): Setup {
  const env = minimalContext();
  const calls: string[] = [];
  const stack = new Set<string>();
  let connectionLive = true;
  let catalogEntries: { projectId: string; entries: unknown[] } | undefined;
  const session: { selection: { kind: "absent" } | { kind: "present"; projectId: string; canonicalDir: string } } = {
    selection: { kind: "absent" },
  };
  const toggle = new Element("button");
  toggle.id = "command-palette";
  toggle.ownerDocument = env.document;
  env.root.append(toggle);
  const shell = { regions: { paletteToggle: toggle, filesToggle: new Element("button") } };
  const escapeStack = {
    open: (surface: string) => { stack.add(surface); },
    close: (surface: string) => { stack.delete(surface); },
    isOpen: (surface: string) => stack.has(surface),
  };
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "paletteFeature.js"),
  ) as { createPaletteFeature(ctx: Record<string, unknown>): Palette };
  const palette = module.createPaletteFeature({
    shell,
    escapeStack,
    session,
    lastOverviewSnapshot: () => undefined,
    recentRecords: () => [{ id: "p1", displayName: "One", canonicalDir: "/work/p1", lastOpenedAt: "2026-01-02T00:00:00Z", createdAt: "2026-01-01T00:00:00Z" }],
    catalogEntries: () => catalogEntries as never,
    launcherEntries: (entries: readonly unknown[]) => entries.map(entry => ({
      agentKey: (entry as { name: string }).name,
      displayName: (entry as { name: string }).name,
    })),
    connectionIsLive: () => connectionLive,
    chatIsLive: () => false,
    requestRootActivation: (chatId: string) => { calls.push(`activate:${chatId}`); },
    openRecent: async (projectId: string) => { calls.push(`recent:${projectId}`); },
    openLauncher: () => { calls.push("launcher"); },
    selectLauncherAgent: (agentKey: string) => { calls.push(`select:${agentKey}`); },
    focusLauncherChoice: () => { calls.push("focus-choice"); },
    openDrawer: (key: string) => { calls.push(`drawer:${key}`); },
    setThemeChoice: (next: string) => { calls.push(`theme:${next}`); },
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
    assert.equal(stack.has("palette"), true);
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
    assert.equal(stack.has("palette"), false);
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
    setLauncherCatalog({ projectId: "p1", entries: [{ name: "alpha" }] });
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
