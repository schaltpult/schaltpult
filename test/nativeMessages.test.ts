// Messages refactor 3B, decision 1: the NativeMessagePort decision table and the
// ConfirmPort shape. The window API is injected, so no vscode stub is needed.
import assert from "node:assert/strict";
import type { UserMessage } from "../src/messages/model.js";
import { OPEN_CHAT_LABEL, createAttentionPort, createConfirmPort, createDialogPort, createNativeMessagePort } from "../src/vscode/nativeMessages.js";
import type { NativeMessageContext, NativeWindow } from "../src/vscode/nativeMessages.js";

type Shown = { level: "info" | "warning" | "error"; text: string; rest: unknown[] };

function fixture(pick?: string) {
  const shown: Shown[] = [];
  const opened: string[] = [];
  const ran: Array<[string, string]> = [];
  const show = (level: Shown["level"]) => async (text: string, ...rest: unknown[]) => {
    shown.push({ level, text, rest });
    return pick;
  };
  const window = {
    showInformationMessage: show("info"),
    showWarningMessage: show("warning"),
    showErrorMessage: show("error"),
  } as NativeWindow;
  const port = createNativeMessagePort({
    window,
    openChat: (chatId) => opened.push(chatId),
    runAction: (message, actionId) => ran.push([message.key, actionId]),
  });
  return { port, shown, opened, ran };
}

function message(over: Partial<UserMessage> = {}): UserMessage {
  return {
    key: "agent.auth-required:chat:c1",
    code: "agent.auth-required",
    scope: { kind: "chat", chatId: "c1" },
    severity: "error",
    lifetime: "sticky",
    text: "Claude Code needs you to log in.",
    needsAction: true,
    dismissible: false,
    createdAt: 1,
    owner: "host",
    ...over,
  };
}

const ctx = (panelVisible: boolean, showing: string[] = []): NativeMessageContext => ({
  panelVisible,
  chatShowing: (chatId) => showing.includes(chatId),
});

describe("NativeMessagePort.show decision table (3B)", () => {
  it("needsAction x panel visible x chat showing", () => {
    const rows: Array<{ needsAction: boolean; visible: boolean; showing: boolean; native: boolean }> = [
      { needsAction: true, visible: false, showing: false, native: true },
      { needsAction: true, visible: false, showing: true, native: true },
      { needsAction: true, visible: true, showing: false, native: true },
      { needsAction: true, visible: true, showing: true, native: false },
      { needsAction: false, visible: false, showing: false, native: false },
      { needsAction: false, visible: true, showing: false, native: false },
    ];
    for (const row of rows) {
      const f = fixture();
      const m = message({ needsAction: row.needsAction });
      const result = f.port.show(m, ctx(row.visible, row.showing ? ["c1"] : []));
      assert.equal(result, row.native, JSON.stringify(row));
      assert.equal(f.shown.length, row.native ? 1 : 0, JSON.stringify(row));
    }
  });

  it("an episode-less message raised again (a second crash) notifies again; the same raise does not", () => {
    const f = fixture();
    const hidden = ctx(false);
    const first = message({ createdAt: 100 });
    assert.equal(f.port.show(first, hidden), true);
    assert.equal(f.port.show({ ...first }, hidden), false, "the same raise is not repeated");
    assert.equal(f.port.show(message({ createdAt: 900 }), hidden), true, "a later raise of the same key is a new event");
  });

  it("is once per key and episode: a repeat is silent, a new episode or key notifies again", () => {
    const f = fixture();
    const hidden = ctx(false);
    assert.equal(f.port.show(message({ episode: 1 }), hidden), true);
    assert.equal(f.port.show(message({ episode: 1, count: 2 }), hidden), false, "the same episode is not repeated");
    assert.equal(f.port.show(message({ episode: 2 }), hidden), true, "a new episode notifies");
    assert.equal(f.port.show(message({ episode: 2, key: "other", scope: { kind: "chat", chatId: "c2" } }), hidden), true, "another key notifies");
    assert.equal(f.shown.length, 3);
  });

  it("a message shown in the panel is not remembered: hiding the panel later still notifies once", () => {
    const f = fixture();
    assert.equal(f.port.show(message(), ctx(true, ["c1"])), false);
    assert.equal(f.port.show(message(), ctx(false)), true);
    assert.equal(f.port.show(message(), ctx(false)), false);
  });

  it("success is never native, even when it needs action; severity picks the window call", () => {
    const f = fixture();
    assert.equal(f.port.show(message({ severity: "success", key: "s" }), ctx(false)), false);
    f.port.show(message({ severity: "error", key: "e" }), ctx(false));
    f.port.show(message({ severity: "warning", key: "w" }), ctx(false));
    f.port.show(message({ severity: "info", key: "i" }), ctx(false));
    assert.deepEqual(f.shown.map((s) => s.level), ["error", "warning", "info"]);
  });

  it("app-scope messages follow the panel alone: shown in the bar when visible, native when hidden", () => {
    const f = fixture();
    const app = message({ key: "app:1", scope: { kind: "app" } });
    assert.equal(f.port.show(app, ctx(true)), false);
    assert.equal(f.port.show(app, ctx(false)), true);
    assert.deepEqual(f.shown[0]!.rest, [], "no Open chat button without a chat");
  });

  it("a field message of a chat is a chat message", () => {
    const f = fixture();
    const field = message({ key: "f", scope: { kind: "field", chatId: "c1", field: "composer" } });
    assert.equal(f.port.show(field, ctx(true, ["c1"])), false);
    assert.equal(f.port.show(field, ctx(true, ["c2"])), true);
    assert.deepEqual(f.shown[0]!.rest, [OPEN_CHAT_LABEL]);
  });

  it("buttons are the message's actions plus Open chat for chat scope", async () => {
    const f = fixture();
    f.port.show(message({ actions: [{ id: "login", label: "Log in" }] }), ctx(false));
    assert.deepEqual(f.shown[0]!.rest, ["Log in", OPEN_CHAT_LABEL]);
  });

  it("Open chat opens the chat; an action button runs that action; dismissal does nothing", async () => {
    const open = fixture(OPEN_CHAT_LABEL);
    open.port.show(message({ actions: [{ id: "login", label: "Log in" }] }), ctx(false));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(open.opened, ["c1"]);
    assert.deepEqual(open.ran, []);

    const act = fixture("Log in");
    act.port.show(message({ actions: [{ id: "login", label: "Log in" }] }), ctx(false));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(act.ran, [["agent.auth-required:chat:c1", "login"]]);
    assert.deepEqual(act.opened, []);

    const dismissed = fixture(undefined);
    dismissed.port.show(message(), ctx(false));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([dismissed.opened, dismissed.ran], [[], []]);
  });
});

describe("NativeMessagePort.notifyOutsidePanel (3B)", () => {
  it("info and error only", () => {
    const f = fixture();
    f.port.notifyOutsidePanel("info", "Session id copied.");
    f.port.notifyOutsidePanel("error", "Copy failed.");
    assert.deepEqual(f.shown.map((s) => [s.level, s.text, s.rest]), [["info", "Session id copied.", []], ["error", "Copy failed.", []]]);
  });
});

describe("ConfirmPort (3B)", () => {
  function confirmFixture(pick: string | undefined) {
    const calls: unknown[][] = [];
    const port = createConfirmPort({
      showWarningMessage: async (...args: unknown[]) => { calls.push(args); return pick; },
    } as unknown as Pick<NativeWindow, "showWarningMessage">);
    return { port, calls };
  }

  it("the non-modal shape resolves true only for the confirm label", async () => {
    const yes = confirmFixture("Stop");
    assert.equal(await yes.port.confirm("Stop it?", "Stop"), true);
    assert.deepEqual(yes.calls, [["Stop it?", "Stop"]], "the same call shape as the existing non-modal confirms");
    assert.equal(await confirmFixture(undefined).port.confirm("Stop it?", "Stop"), false);
    assert.equal(await confirmFixture("Cancel").port.confirm("Stop it?", "Stop", { cancelLabel: "Cancel" }), false);
  });

  it("a cancel label adds the second button; modal adds the options object", async () => {
    const withCancel = confirmFixture("Forget");
    assert.equal(await withCancel.port.confirm("Forget it?", "Forget", { cancelLabel: "Cancel" }), true);
    assert.deepEqual(withCancel.calls, [["Forget it?", "Forget", "Cancel"]]);
    const modal = confirmFixture("Delete");
    assert.equal(await modal.port.confirm("Delete?", "Delete", { modal: true, detail: "cannot be undone" }), true);
    assert.deepEqual(modal.calls, [["Delete?", { modal: true, detail: "cannot be undone" }, "Delete"]]);
  });
});

describe("AttentionPort and DialogPort (4G)", () => {
  it("the attention toast passes its buttons and resolves with the picked label", async () => {
    const calls: unknown[][] = [];
    const port = createAttentionPort({
      showInformationMessage: async (...args: unknown[]) => { calls.push(args); return OPEN_CHAT_LABEL; },
    } as unknown as Pick<NativeWindow, "showInformationMessage">);
    assert.equal(await port.show("Chat A: 2 requests need your answer", ["Open conversation"]), OPEN_CHAT_LABEL);
    assert.deepEqual(calls, [["Chat A: 2 requests need your answer", "Open conversation"]]);
  });

  it("the About sheet keeps its modal detail and button", async () => {
    const calls: unknown[][] = [];
    const port = createDialogPort({
      showInformationMessage: async (...args: unknown[]) => { calls.push(args); return "View License"; },
    } as unknown as Pick<NativeWindow, "showInformationMessage">);
    assert.equal(await port.show("Schaltpult", { modal: true, detail: "v1" }, ["View License"]), "View License");
    assert.deepEqual(calls, [["Schaltpult", { modal: true, detail: "v1" }, "View License"]]);
  });

  it("a dialog without actions passes only the message and options", async () => {
    const calls: unknown[][] = [];
    const port = createDialogPort({
      showInformationMessage: async (...args: unknown[]) => { calls.push(args); return undefined; },
    } as unknown as Pick<NativeWindow, "showInformationMessage">);
    assert.equal(await port.show("Schaltpult", { modal: true }), undefined);
    assert.deepEqual(calls, [["Schaltpult", { modal: true }]]);
  });
});
