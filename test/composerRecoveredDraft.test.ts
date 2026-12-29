// 52-WR-03: a restore tail mirrors the host's committed draft, but it must
// never replace an edit made during the restore nor pull focus out of the
// control the user moved to. Runs the compiled webview bundle via the shared
// fake DOM.
import assert from "node:assert/strict";
import { disposeChatMounts, mountChatViewHarness } from "./support/chatMountHarness.js";
import type { Element } from "./support/fakeDom.js";

const DRAFT_RECOVERED = "draft-recovered";

function mountChat() {
  const harness = mountChatViewHarness({ prime: { t: "view", view: "show-chat", chatId: "c", cwd: "/ws" } });
  const input = harness.document.getElementById("composer-input");
  assert.ok(input !== undefined, "the chat view mounts its composer");
  return { ...harness, input: input! as Element };
}

afterEach(disposeChatMounts);

describe("restore-tail draft mirror (52-WR-03)", () => {
  it("never overwrites text the composer already holds", () => {
    const chat = mountChat();
    try {
      chat.input.focus();
      chat.input.value = "typed during the restore";
      chat.receive({ t: DRAFT_RECOVERED, chatId: "c", text: "host copy" });
      assert.equal(chat.input.value, "typed during the restore");
    } finally {
      chat.dispose();
    }
  });

  it("mirrors into an empty composer without taking focus", () => {
    const chat = mountChat();
    try {
      chat.env.root.focus();
      chat.receive({ t: DRAFT_RECOVERED, chatId: "c", text: "host copy" });
      assert.equal(chat.input.value, "host copy");
      assert.equal(chat.env.document.activeElement, chat.env.root);
    } finally {
      chat.dispose();
    }
  });
});

describe("authoritative recovered draft (52-30)", () => {
  it("replaces a non-empty composer with the host-merged failed-work draft", () => {
    const chat = mountChat();
    try {
      chat.input.value = "mine";
      chat.receive({ t: DRAFT_RECOVERED, chatId: "c", text: "mine\nrefuse one", source: "recovery" });
      assert.equal(chat.input.value, "mine\nrefuse one");
    } finally {
      chat.dispose();
    }
  });
});
