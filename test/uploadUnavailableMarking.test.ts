// 55-09 (UP-07): a host-named refusal marks the displayed chips it names and
// nothing else. Mounts the compiled Chat view on the shared fake DOM (never a
// private stub) and pushes the same local messages the shell delivers.
import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";
import {
  RESTART_UNAVAILABLE_SENTENCE,
  SNAPSHOT_UNAVAILABLE_SENTENCE,
} from "../src/webview/attachmentChips.js";

type Chip = { id: string; name: string; size?: number; state?: string; reason?: string };

function mountChat(): {
  env: ReturnType<typeof minimalContext>;
  receive(message: unknown): void;
  dispose(): void;
} {
  const env = minimalContext();
  const module = loadWebviewModule(env.context, join(__dirname, "..", "src", "webview", "chatMount.js"));
  const mount = module.mountChatView as (options: {
    root: HTMLElement;
    bridge: { post(message: Record<string, unknown>): void; subscribe(listener: (message: unknown) => void): () => void; ready(): void };
  }) => { update(message: unknown): void; dispose(): void };
  const view = mount({
    root: env.root as unknown as HTMLElement,
    bridge: { post: () => undefined, subscribe: () => () => undefined, ready: () => undefined },
  });
  view.update({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws" });
  return { env, receive: message => view.update(message), dispose: () => view.dispose() };
}

function chips(root: Element): Element[] {
  const found: Element[] = [];
  const walk = (el: Element): void => {
    if (el.classList.contains("attachment-chip")) found.push(el);
    el.children.forEach(walk);
  };
  walk(root);
  return found;
}

const CHIPS: Chip[] = [
  { id: "up-aaaaaaaa-1", name: "notes.txt", size: 3 },
  { id: "up-aaaaaaaa-2", name: "other.txt", size: 4 },
];

function mountWithChips(): ReturnType<typeof mountChat> {
  const chat = mountChat();
  chat.receive({ t: "chat-attachments", chatId: "c", supported: true, attachments: CHIPS });
  assert.equal(chips(chat.env.root).length, 2, "both chips are displayed");
  return chat;
}

describe("55-09 host-driven stale-chip marking (fake DOM)", () => {
  it("marks exactly the named chip unavailable with the restart sentence", () => {
    const chat = mountWithChips();
    try {
      chat.receive({ t: "attachments-unavailable", chatId: "c", ids: ["up-aaaaaaaa-1"], reason: "restart" });
      const [first, second] = chips(chat.env.root);
      assert.ok(first!.classList.contains("unavailable"), "the named chip is unavailable");
      assert.match(textOf(first!), new RegExp(RESTART_UNAVAILABLE_SENTENCE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
      assert.equal(first!.getAttribute("aria-label"), `notes.txt, 3 B, ${RESTART_UNAVAILABLE_SENTENCE}`);
      assert.equal(second!.classList.contains("unavailable"), false, "the other chip is untouched");
      assert.ok(!textOf(second!).includes(RESTART_UNAVAILABLE_SENTENCE));
    } finally {
      chat.dispose();
    }
  });

  it("uses the snapshot sentence for an unavailable claim and leaves unknown ids alone", () => {
    const chat = mountWithChips();
    try {
      chat.receive({ t: "attachments-unavailable", chatId: "c", ids: ["up-aaaaaaaa-2"], reason: "snapshot" });
      const [first, second] = chips(chat.env.root);
      assert.equal(first!.classList.contains("unavailable"), false);
      assert.ok(second!.classList.contains("unavailable"));
      assert.match(textOf(second!), /Bytes are unavailable on this connection/);
      const span = second!.children.find(child => child.classList.contains("attach-unavailable"));
      assert.ok(span !== undefined, "the unavailable span is rendered");
      assert.equal(span!.title, SNAPSHOT_UNAVAILABLE_SENTENCE, "the sentence survives as the span title");

      const before = chips(chat.env.root).map(chip => textOf(chip));
      chat.receive({ t: "attachments-unavailable", chatId: "c", ids: ["up-aaaaaaaa-9999"], reason: "restart" });
      assert.deepEqual(chips(chat.env.root).map(chip => textOf(chip)), before, "an unknown id changes nothing");
    } finally {
      chat.dispose();
    }
  });

  it("changes nothing for another chat", () => {
    const chat = mountWithChips();
    try {
      const before = chips(chat.env.root).map(chip => chip.getAttribute("aria-label"));
      chat.receive({ t: "attachments-unavailable", chatId: "other", ids: ["up-aaaaaaaa-1"], reason: "restart" });
      assert.deepEqual(chips(chat.env.root).map(chip => chip.getAttribute("aria-label")), before);
    } finally {
      chat.dispose();
    }
  });

  it("lets a later authoritative push replace the list", () => {
    const chat = mountWithChips();
    try {
      chat.receive({ t: "attachments-unavailable", chatId: "c", ids: ["up-aaaaaaaa-1"], reason: "restart" });
      assert.ok(chips(chat.env.root)[0]!.classList.contains("unavailable"));
      chat.receive({ t: "chat-attachments", chatId: "c", supported: true, attachments: [CHIPS[0]] });
      const [only] = chips(chat.env.root);
      assert.equal(chips(chat.env.root).length, 1);
      assert.equal(only!.classList.contains("unavailable"), false, "the host list is the authority again");
      assert.equal(only!.getAttribute("aria-label"), "notes.txt, 3 B");
    } finally {
      chat.dispose();
    }
  });
});
