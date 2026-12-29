// 2D: the web app's one message bar. Pure pieces (status and cross-tab notice
// messages, per-chat pointers, escape precedence, the layered handle) and the
// form-section pointers, on the shared fake DOM.

import assert from "node:assert/strict";
import { join } from "node:path";
import { severityByChat } from "../src/webapp/messagePointers.js";
import { statusMessage } from "../src/messages/legacyMessages.js";
import { LOCAL_KEYS } from "../src/client/localMessages.js";
import { createMemoryDismissalStore } from "./support/memoryDismissals.js";
import { createMessageCenter } from "../src/messages/messageCenter.js";
import type { MessageFrame, PublishTarget } from "../src/messages/messageCenter.js";
import { raiseTabNotice, tabNoticeChatId, tabNoticeKey } from "../src/messages/tabMessages.js";
import type { UserMessage } from "../src/messages/model.js";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";
import { barEntries, barLine } from "./support/messageBarDom.js";
import { createEscapeStack, createShellStub } from "./support/featureHarness.js";

const msg = (key: string, over: Partial<UserMessage> = {}): UserMessage => ({
  key, code: "overview.announcement", text: key, scope: { kind: "chat", chatId: "c1" },
  severity: "info", lifetime: "sticky", dismissible: true, createdAt: 1, ...over,
});

describe("web app message bar pieces (2D)", () => {
  it("statusMessage takes severity, lifetime and dismissal from the catalog code unless the spec overrides", () => {
    const fromCatalog = statusMessage({ key: LOCAL_KEYS.reconnecting, code: "connection.reconnecting", text: "Reconnecting…" }, 5);
    assert.equal(fromCatalog.createdAt, 5);
    assert.deepEqual(fromCatalog.scope, { kind: "app" });
    const overridden = statusMessage({ key: "status:x", code: "overview.announcement", text: "x", severity: "error", lifetime: "transient", silent: true }, 1);
    assert.deepEqual([overridden.severity, overridden.lifetime, overridden.silent], ["error", "transient", true]);
  });

  it("raiseTabNotice is a project-scoped transient info message, silent only for a stop", () => {
    const published: { frame: MessageFrame; target: PublishTarget | undefined }[] = [];
    let at = 7;
    const center = createMessageCenter({
      now: () => at,
      dismissals: createMemoryDismissalStore(() => at),
      publish: (frame, target) => { published.push({ frame, target }); },
    });
    raiseTabNotice(center, "p1", { kind: "created", chatId: "c9", originTabId: "t1", title: "Plan" });
    const created = (published[0]!.frame as Extract<MessageFrame, { t: "message/set" }>).message;
    assert.equal(created.key, tabNoticeKey("c9"));
    assert.equal(tabNoticeChatId(created.key), "c9");
    assert.deepEqual(created.scope, { kind: "project", projectId: "p1" });
    assert.deepEqual([created.severity, created.lifetime, created.silent], ["info", "transient", undefined]);
    assert.equal(created.text, "Created in another tab: Plan.");
    assert.deepEqual(published[0]!.target, { originTabId: "t1" }, "the acting tab never shows its own notice");

    at = 8;
    raiseTabNotice(center, "p1", { kind: "stopped", chatId: "c9", originTabId: "t1", title: "Plan" });
    const stopped = published[1]!.frame as Extract<MessageFrame, { t: "message/set" }>;
    assert.equal(stopped.message.silent, true);
    assert.equal(stopped.message.text, "Stopped in another tab: Plan.");
    assert.deepEqual(published[1]!.target, { originTabId: "t1" });
  });

  it("severityByChat keeps the worst current message per chat and ignores other scopes", () => {
    const worst = severityByChat([
      msg("a", { severity: "info" }),
      msg("b", { severity: "error" }),
      msg("c", { severity: "warning", scope: { kind: "chat", chatId: "c2" } }),
      msg("d", { severity: "error", scope: { kind: "app" } }),
    ]);
    assert.equal(worst.get("c1"), "error");
    assert.equal(worst.get("c2"), "warning");
    assert.equal(worst.has("app"), false);
  });

  it("section pointers list a non-empty form section under its heading and drop it when it empties", () => {
    const env = minimalContext();
    const mount = env.mountPoint("bar");
    const view = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "messageView.js")) as {
      createMessageBarHandle(o: { mount: Element }): { entries(): UserMessage[]; bind(b: Record<string, unknown>): () => void };
    };
    const messages = view.createMessageBarHandle({ mount });
    messages.bind({ view: () => ({ chatId: "c1" }), names: { chat: () => "First" }, onAction: () => undefined, onDismiss: () => undefined });
    const section = (id: string): Element => { const e = env.mountPoint(id); e.hidden = true; return e; };
    const regions = { deliveryNotice: section("delivery"), rejectedWork: section("rejected"), failedWork: section("failed") };
    const mod = loadWebviewModule(env.context, join(__dirname, "..", "src", "webapp", "sectionMessages.js")) as {
      createSectionMessages(a: Record<string, unknown>): { sync(): void; dispose(): void };
    };
    const pointers = mod.createSectionMessages({ shell: { ...createShellStub(regions), messages }, session: { currentChatId: "c1" } });
    assert.equal(messages.entries().length, 0, "empty sections say nothing");

    regions.failedWork.hidden = false;
    regions.failedWork.dataset.count = "2";
    pointers.sync();
    const [entry] = Array.from(messages.entries());
    assert.equal(entry!.text, "Failed to send");
    assert.equal(entry!.count, 2);
    assert.equal(entry!.severity, "info", "a pointer, not a failure report");
    assert.equal(JSON.stringify(entry!.anchor), JSON.stringify({ kind: "card", cardId: "failed-work" }));

    regions.failedWork.hidden = true;
    pointers.sync();
    assert.equal(messages.entries().length, 0, "an emptied section leaves the bar");
    pointers.dispose();
  });

  it("escape closes the message list right after the palette and before every other surface", () => {
    const stack = createEscapeStack();
    for (const surface of ["launcher", "menu", "messages", "palette"] as const) stack.open(surface);
    const topmost: string[] = [];
    for (let surface = stack.topmost(); surface !== undefined; surface = stack.topmost()) {
      topmost.push(surface);
      stack.close(surface);
    }
    assert.deepEqual(topmost, ["palette", "messages", "menu", "launcher"]);
  });

  it("the layered handle merges views, lets the top layer name things and removes exactly its own layer", () => {
    const env = minimalContext();
    const mount = env.mountPoint("bar");
    const view = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "messageView.js")) as {
      createMessageBarHandle(o: { mount: Element }): {
        set(m: UserMessage): void;
        bind(b: Record<string, unknown>): () => void;
      };
    };
    const handle = view.createMessageBarHandle({ mount });
    const dismissed: string[] = [];
    handle.bind({
      view: () => ({ projectId: "p1", chatId: "c1" }),
      names: { project: () => "Project", chat: () => "Base chat" },
      onAction: () => undefined,
      onDismiss: (m: UserMessage) => { dismissed.push(`base:${m.key}`); },
    });
    const unbind = handle.bind({
      view: () => ({ childId: "k1" }),
      names: { chat: () => "Top chat" },
      onAction: () => undefined,
      onDismiss: (m: UserMessage) => { dismissed.push(`top:${m.key}`); },
    });
    handle.set(msg("a", { scope: { kind: "chat", chatId: "c2" } }));
    assert.deepEqual(barEntries(mount), ["Chat Top chat · a"], "the topmost layer supplies the chat name");
    unbind();
    assert.deepEqual(barEntries(mount), ["Chat Base chat · a"], "the base layer is untouched");
    assert.equal(barLine(mount), undefined, "a message of a chat not in view is not on the line");
  });
});
