// F30: the attention badge counts unique interaction ids per chat; a URL
// elicitation has both a request id and a URL target but is one interaction.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

type PendingAuthority = {
  generation: number;
  requestIds: Map<string, string | number>;
  urlCards: Map<string, { url: string; openable: boolean }>;
  childIds: Map<string, string>;
};

type AttentionFeature = {
  mount(): void;
  noteFrame(message: Record<string, unknown>): () => void;
};

function setup(): { feature: AttentionFeature; pendingAuthority: Map<string, PendingAuthority>; badge(): Element } {
  const env = minimalContext();
  const headerActions = new Element("div");
  const headerMore = new Element("button");
  headerActions.append(headerMore);
  env.root.append(headerActions);
  const pendingAuthority = new Map<string, PendingAuthority>();
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "attentionFeature.js"),
  ) as { createAttentionFeature(ctx: Record<string, unknown>): AttentionFeature };
  const feature = module.createAttentionFeature({
    shell: { regions: { headerActions, headerMore, chatMount: new Element("div") } },
    pendingAuthority,
    session: { selection: { kind: "none" }, awaitingNextInput: false },
    postToHost: () => {},
    navigation: { release: () => {} },
  });
  feature.mount();
  const attention = headerActions.children.find(child => child.id === "attention")!;
  const badge = (): Element => attention.children.find(child => child.className === "acp-chip")!;
  return { feature, pendingAuthority, badge };
}

describe("webapp attention badge count (F30)", () => {
  it("counts a URL question once even though it has a request id and a URL target", () => {
    const { feature, badge } = setup();
    feature.noteFrame({
      chatId: "chat-1",
      generation: 1,
      interactions: [{
        interactionId: "interaction-1",
        requestId: "request-1",
        kind: "elicitation",
        mode: "url",
        url: "https://example.com/",
        urlOpenable: true,
      }],
    });
    assert.equal(badge().textContent, "1");
    assert.equal(badge().hidden, false);
  });

  it("sums unique pending interactions across cards and chats", () => {
    const { feature, pendingAuthority, badge } = setup();
    feature.noteFrame({
      chatId: "chat-1",
      generation: 1,
      interactions: [
        { interactionId: "interaction-1", requestId: "request-1", kind: "permission" },
        { interactionId: "interaction-2", requestId: "request-2", kind: "elicitation", mode: "url", url: "https://example.com/", urlOpenable: true },
      ],
    });
    feature.noteFrame({
      chatId: "chat-2",
      generation: 1,
      interactions: [
        { interactionId: "interaction-1", requestId: "request-3", kind: "permission" },
      ],
    });
    assert.equal(pendingAuthority.size, 2);
    assert.equal(badge().textContent, "3");
  });
});
