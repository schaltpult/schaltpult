// R2-3: the chat-head projection's fast contracts — the state-chip tone map,
// the "agent · project" subtitle, the neutral End control, and the View menu's
// re-parenting/close-focus behaviour. Real rendering is round2Head.spec.ts.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { chatStateTone } from "../src/webapp/shell.js";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type ShellLike = {
  regions: {
    chatActions: Element;
    chatStateChip: Element;
    chatSubtitle: Element;
    viewMenu: Element;
    viewMenuBody: Element;
    viewMenuToggle: Element;
    headerMore: Element;
  };
  setProject(label: { name: string; path: string } | undefined): void;
  setSelection(
    selection: { t: "conversation"; chatId: string } | { t: "none" } | undefined,
    title?: string,
    scope?: { childId?: string },
  ): void;
  setChatAgent(agent: string | undefined): void;
  setChatProject(project: { label: string; directory: string } | undefined): void;
  setChatState(stateWord: string | undefined): void;
  setViewControls(controls: Element | undefined): void;
  openViewMenu(): void;
  closeViewMenu(restoreFocus?: boolean): void;
  viewMenuOpen(): boolean;
  dispose(): void;
};

function create(): { ctx: ReturnType<typeof minimalContext>; shell: ShellLike; opened: boolean[] } {
  const ctx = minimalContext();
  const opened: boolean[] = [];
  const { createShell } = loadWebviewModule(ctx.context, resolve(__dirname, "../src/webapp/shell.js")) as {
    createShell(args: { root: Element; on: { onViewMenu?(open: boolean): void } }): ShellLike;
  };
  const shell = createShell({ root: ctx.root, on: { onViewMenu: (open: boolean) => opened.push(open) } });
  return { ctx, shell, opened };
}

const byId = (root: Element, id: string): Element | undefined => root.find(node => node.id === id);

describe("chatStateTone (R2-3 F1)", () => {
  it("maps the projected words to the chip's four tones", () => {
    assert.equal(chatStateTone("Ready"), "ok");
    assert.equal(chatStateTone("Working"), "info");
    assert.equal(chatStateTone("Connecting"), "info");
    assert.equal(chatStateTone("Opening session"), "info");
    assert.equal(chatStateTone("Needs input"), "warn");
    assert.equal(chatStateTone("Signing in"), "warn");
    assert.equal(chatStateTone("Crashed"), "bad");
    assert.equal(chatStateTone("Error"), "bad");
    assert.equal(chatStateTone("Restore failed"), "bad");
  });
});

describe("chat-head state chip and subtitle (R2-3 F1/F13)", () => {
  it("shows the word with its tone and hides an empty word", () => {
    const { ctx, shell } = create();
    const chip = byId(ctx.root, "chat-state-chip")!;
    assert.equal(chip.hidden, true);

    shell.setChatState("Ready");
    assert.equal(chip.hidden, false);
    assert.equal(textOf(chip), "Ready");
    assert.equal(chip.dataset.tone, "ok");
    assert.equal(chip.children[0]!.dataset.tone, "ok");

    shell.setChatState("Needs input");
    assert.equal(textOf(chip), "Needs input");
    assert.equal(chip.dataset.tone, "warn");
    assert.equal(chip.children[0]!.dataset.tone, "warn");

    shell.setChatState("Crashed");
    assert.equal(chip.dataset.tone, "bad");

    shell.setChatState(undefined);
    assert.equal(chip.hidden, true);
    assert.equal(chip.dataset.tone, undefined);
  });

  it("renders agent · project name (never the path) only while a chat is presented", () => {
    const { ctx, shell } = create();
    const subtitle = byId(ctx.root, "chat-subtitle")!;
    shell.setProject({ name: "alpha", path: "/tmp/alpha" });
    shell.setChatAgent("Smoke Agent");
    assert.equal(subtitle.hidden, true, "no selection, no subtitle");

    shell.setSelection({ t: "conversation", chatId: "c" }, "Conversation 1");
    assert.equal(subtitle.hidden, false);
    assert.equal(textOf(subtitle), "Smoke Agent·alpha");
    assert.ok(!textOf(subtitle).includes("/tmp/alpha"), "the path never reaches the subtitle");

    shell.setSelection(undefined);
    assert.equal(subtitle.hidden, true);
  });

  it("omits the project when the conversation's project is the current project", () => {
    const { ctx, shell } = create();
    const subtitle = byId(ctx.root, "chat-subtitle")!;
    shell.setProject({ name: "alpha", path: "/tmp/alpha" });
    shell.setChatAgent("Smoke Agent");
    shell.setChatProject({ label: "alpha", directory: "/tmp/alpha" });
    shell.setSelection({ t: "conversation", chatId: "c" }, "Conversation 1");
    const spans = subtitle.children;
    const agentSpan = spans.find((c) => c.className.includes("chat-subtitle-agent"))!;
    const projectSpan = spans.find((c) => c.className.includes("chat-subtitle-project"))!;
    const sepSpan = spans.find((c) => c.className.includes("chat-subtitle-sep"))!;
    assert.equal(agentSpan.textContent, "Smoke Agent");
    assert.equal(projectSpan.hidden, true, "the top bar already names the current project");
    assert.equal(sepSpan.hidden, true);
    assert.equal(subtitle.hidden, false);

    shell.setChatProject({ label: "beta", directory: "/tmp/beta" });
    assert.equal(textOf(subtitle), "Smoke Agent·beta", "a conversation in another project keeps its label");
    assert.equal(projectSpan.hidden, false);
    assert.equal(sepSpan.hidden, false);

    shell.setChatProject(undefined);
    assert.equal(textOf(subtitle), "Smoke Agent·alpha", "headerless fallback keeps the current project label");
  });
});

describe("End control (R2-3 D8)", () => {

  it("hides End while a child is displayed and restores it at the root", () => {
    const { ctx, shell } = create();
    const stop = byId(ctx.root, "stop-chat")!;
    shell.setSelection({ t: "conversation", chatId: "c" }, "Conversation 1", { childId: "child-1" });
    assert.equal(stop.hidden, true, "a child view has no root stop control");
    shell.setSelection({ t: "conversation", chatId: "c" }, "Conversation 1");
    assert.equal(stop.hidden, false, "the root selection restores End");
    shell.setSelection({ t: "conversation", chatId: "c" }, "Conversation 1", { childId: "child-1" });
    shell.setSelection(undefined);
    assert.equal(stop.hidden, true, "no selection hides End");
  });
});

describe("header More action menu (finding 39)", () => {
  it("focus to the opener keeps the menu open for its closing click; Tab closes without returning focus", () => {
    const { ctx, shell } = create();
    const more = shell.regions.headerMore;
    const menu = (): Element | undefined => ctx.root.find(el => el.classList.contains("header-more-menu"));
    more.focus();
    more.click();
    const popup = menu();
    assert.ok(popup, "menu opens");
    const item = popup!.find(el => el.classList.contains("header-more-item"))!;
    assert.strictEqual(ctx.document.activeElement, item, "first item is focused");
    // A pointer press on the opener moves focus to it before the click.
    more.focus();
    item.dispatchBubbling("focusout", { relatedTarget: more });
    assert.ok(menu(), "focus moving to the opener keeps the menu open");
    more.click();
    assert.equal(menu(), undefined, "the opener's click then closes the menu");

    more.click();
    const popup2 = menu();
    assert.ok(popup2, "menu reopens");
    const item2 = popup2!.find(el => el.classList.contains("header-more-item"))!;
    item2.focus();
    item2.dispatchBubbling("keydown", { key: "Tab" });
    assert.equal(menu(), undefined, "Tab closes the menu");
    assert.notStrictEqual(ctx.document.activeElement, more, "Tab does not pull focus back to the opener");
  });
});

describe("View menu (R2-3 D3)", () => {
  it("stays hidden until refreshed controls arrive; moves the same node and returns focus on close", () => {
    const { ctx, shell, opened } = create();
    assert.equal(shell.regions.viewMenuToggle.hidden, true);
    assert.equal(shell.regions.viewMenu.hidden, true);

    const controls = ctx.mountPoint("banner-controls");
    const doc = ctx.context.document as { createElement(tag: string): Element };
    const button = doc.createElement("button");
    button.textContent = "Reasoning: Auto-collapse";
    controls.append(button);

    shell.setViewControls(controls);
    assert.equal(shell.regions.viewMenuToggle.hidden, false);
    assert.equal(controls.parent, shell.regions.viewMenuBody);

    shell.openViewMenu();
    assert.equal(shell.viewMenuOpen(), true);
    assert.equal(shell.regions.viewMenu.hidden, false);
    assert.equal(shell.regions.viewMenuToggle.getAttribute("aria-expanded"), "true");
    assert.equal(ctx.document.activeElement, button, "the first control takes focus");
    assert.deepEqual(opened, [true]);

    shell.closeViewMenu(true);
    assert.equal(shell.viewMenuOpen(), false);
    assert.equal(shell.regions.viewMenu.hidden, true);
    assert.equal(shell.regions.viewMenuToggle.getAttribute("aria-expanded"), "false");
    assert.equal(ctx.document.activeElement, shell.regions.viewMenuToggle, "focus returns to the trigger");
    assert.deepEqual(opened, [true, false]);

    // Closing and reopening never rebuilds the pair.
    shell.openViewMenu();
    assert.equal(controls.parent, shell.regions.viewMenuBody);
    assert.equal(shell.regions.viewMenuBody.children.length, 1);

    shell.setViewControls(undefined);
    assert.equal(shell.regions.viewMenuToggle.hidden, true);
    assert.equal(controls.parent, undefined);
  });

  it("an outside pointerdown closes the menu without moving focus", () => {
    const { ctx, shell, opened } = create();
    const controls = ctx.mountPoint("banner-controls");
    const doc = ctx.context.document as { createElement(tag: string): Element };
    const button = doc.createElement("button");
    controls.append(button);
    shell.setViewControls(controls);
    shell.openViewMenu();
    assert.equal(shell.viewMenuOpen(), true);
    button.focus();
    const outside = ctx.mountPoint("outside");
    ctx.dispatchDocument("pointerdown", { target: outside });
    assert.equal(shell.viewMenuOpen(), false);
    assert.deepEqual(opened, [true, false]);
    assert.strictEqual(ctx.document.activeElement, button, "outside click never steals focus");
  });

  it("focus leaving the menu closes it without restoring focus; internal moves keep it open", () => {
    const { ctx, shell, opened } = create();
    const controls = ctx.mountPoint("banner-controls");
    const doc = ctx.context.document as { createElement(tag: string): Element };
    const first = doc.createElement("button");
    const second = doc.createElement("button");
    controls.append(first, second);
    shell.setViewControls(controls);
    shell.openViewMenu();
    assert.equal(shell.viewMenuOpen(), true);
    assert.equal(ctx.document.activeElement, first);

    shell.regions.viewMenu.dispatch("focusout", { relatedTarget: second });
    assert.equal(shell.viewMenuOpen(), true, "focus staying inside the menu keeps it open");

    const outside = ctx.mountPoint("outside");
    const next = doc.createElement("button");
    outside.append(next);
    next.focus();
    shell.regions.viewMenu.dispatch("focusout", { relatedTarget: next });
    assert.equal(shell.viewMenuOpen(), false);
    assert.equal(shell.regions.viewMenu.hidden, true);
    assert.equal(shell.regions.viewMenuToggle.getAttribute("aria-expanded"), "false");
    assert.strictEqual(ctx.document.activeElement, next, "focus stays on the next control");
    assert.deepEqual(opened, [true, false]);
  });

  it("ignores a focusout without a related target and cancels the open toggle's mousedown", () => {
    const { ctx, shell, opened } = create();
    const controls = ctx.mountPoint("banner-controls");
    const doc = ctx.context.document as { createElement(tag: string): Element };
    const first = doc.createElement("button");
    controls.append(first);
    shell.setViewControls(controls);
    shell.openViewMenu();
    assert.equal(shell.viewMenuOpen(), true);

    // An inert label/padding press, window blur or Safari button press supplies
    // no relatedTarget; the menu must stay open for the item's click.
    shell.regions.viewMenu.dispatch("focusout", { relatedTarget: null });
    assert.equal(shell.viewMenuOpen(), true, "a null related target keeps the menu open");
    shell.regions.viewMenuToggle.dispatch("focusout", { relatedTarget: null });
    assert.equal(shell.viewMenuOpen(), true, "the toggle's null focusout keeps the menu open");

    // A real move to another control still closes it.
    const outside = ctx.mountPoint("outside");
    const next = doc.createElement("button");
    outside.append(next);
    next.focus();
    shell.regions.viewMenu.dispatch("focusout", { relatedTarget: next });
    assert.equal(shell.viewMenuOpen(), false);
    assert.strictEqual(ctx.document.activeElement, next, "focus stays on the next control");
    assert.deepEqual(opened, [true, false]);

    // While open, a mousedown on the toggle must not move focus; closed it does nothing.
    shell.openViewMenu();
    assert.equal(shell.regions.viewMenuToggle.dispatch("mousedown", {}), true, "the open toggle cancels mousedown");
    shell.closeViewMenu(false);
    assert.equal(shell.regions.viewMenuToggle.dispatch("mousedown", {}), false, "the closed toggle leaves mousedown alone");
    shell.openViewMenu();
    shell.dispose();
    assert.equal(shell.regions.viewMenuToggle.dispatch("mousedown", {}), false, "dispose removes the mousedown listener");
  });
});
