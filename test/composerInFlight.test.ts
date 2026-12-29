// VS Code composer while a send is in flight: on v1 the prompt settles only at
// turn end, so everything typed or attached meanwhile belongs to the next message.
import assert from "node:assert/strict";
import { attachFiles, loadHostPanel, startChat, takesFiles, waitUntil, disposeAll } from "./support/panelHostHarness.js";

type Panel = ReturnType<typeof loadHostPanel>;
type ChipPost = { t: string; attachments: { name: string }[] };
const chips = (h: Panel): string[] =>
  (h.posts as unknown as ChipPost[]).filter((p) => p.t === "chat-attachments").at(-1)!.attachments.map((a) => a.name);

describe("composer during an in-flight send", () => {
  it("keeps a file attached during the turn when the turn ends", async () => {
    let done!: () => void;
    const h = loadHostPanel(
      () => ({ prompt: () => new Promise((resolve) => { done = () => resolve({ stopReason: "end_turn" }); }) }),
    );
    try {
      const chatId = await startChat(h);
      const sent = h.receive({ command: "chat/send", chatId, text: "first" });
      await waitUntil(() => done !== undefined);
      await attachFiles(h, chatId, "next.txt");
      assert.deepEqual(chips(h), ["next.txt"]);
      const attachmentPosts = (h.posts as unknown as ChipPost[]).filter((p) => p.t === "chat-attachments").length;
      done();
      await sent;
      await waitUntil(() => h.registry.get(chatId)!.chat.state().turn.phase === "idle");
      await waitUntil(() => (h.posts as unknown as ChipPost[]).filter((p) => p.t === "chat-attachments").length > attachmentPosts,
        "send handler settled after the turn");
      assert.deepEqual(chips(h), ["next.txt"]);
    } finally { await disposeAll(h); }
  });

  it("a failed send brings its chips and text back in front of what was added meanwhile", async () => {
    let fail: ((error: Error) => void) | undefined;
    const h = loadHostPanel(
      () => ({ ...takesFiles(), prompt: () => new Promise((_resolve, reject) => { fail = reject; }) }),
    );
    try {
      const chatId = await startChat(h);
      await attachFiles(h, chatId, "sent.txt");
      const ids = (h.posts as unknown as { t: string; attachments: { id: string }[] }[])
        .filter((p) => p.t === "chat-attachments").at(-1)!.attachments.map((a) => a.id);
      const sent = h.receive({ command: "chat/send", chatId, text: "first", attachmentIds: ids });
      await waitUntil(() => fail !== undefined);
      await attachFiles(h, chatId, "next.txt");
      assert.deepEqual(chips(h), ["next.txt"], "the sent chip does not reappear");
      await h.receive({ command: "chat/draft", chatId, text: "newer" });
      const { RequestError } = await import("@agentclientprotocol/sdk/unstable");
      fail!(new RequestError(-32000, "Authentication required"));
      await sent;
      await waitUntil(() => h.posts.some((p) => p.t === "prompt-error"));
      assert.deepEqual(chips(h), ["sent.txt", "next.txt"]);
      const error = (h.posts as unknown as { t: string; draft?: string }[]).filter((p) => p.t === "prompt-error").at(-1);
      assert.equal(error?.draft, "first\nnewer");
    } finally { await disposeAll(h); }
  });
});
