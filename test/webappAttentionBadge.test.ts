// F30: the attention badge counts unique interaction ids per chat; a URL
// elicitation has both a request id and a URL target but is one interaction.

import assert from "node:assert/strict";
import { join } from "node:path";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";
import { attentionFeatureCtx, webappSession } from "./support/webappFeatureFixtures.js";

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
  type AttentionCtx = ReturnType<typeof attentionFeatureCtx>;
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "attentionFeature.js"),
  ) as { createAttentionFeature(ctx: AttentionCtx): AttentionFeature };
  const feature = module.createAttentionFeature(attentionFeatureCtx({
    shell: {
      regions: {
        headerActions: headerActions as unknown as HTMLElement,
        headerMore: headerMore as unknown as HTMLButtonElement,
        chatMount: new Element("div") as unknown as HTMLElement,
      },
    },
    pendingAuthority,
    session: webappSession({ currentChatId: "chat-1" }),
  }));
  feature.mount();
  const attention = headerActions.children.find(child => child.id === "attention")!;
  const badge = (): Element => attention.children.find(child => child.className === "acp-chip")!;
  return { feature, pendingAuthority, badge };
}

describe("webapp attention badge count (F30)", () => {

  it("counts the unique interactions of the chat on screen, not what is left of others", () => {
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
    assert.equal(badge().textContent, "2");
  });
});
