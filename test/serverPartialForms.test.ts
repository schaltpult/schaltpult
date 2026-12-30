// 43-02: the shared bounded partial-form parser (native + standalone) and the
// standalone channel's dispatch/retention behavior for the three browser-only
// commands. The integration half runs a real channel over an in-memory SDK
// pair (no child processes, nothing can hold mocha open).

import assert from "node:assert/strict";
import { parsePartialFormValues } from "../src/application/partialForms.js";
import { messageText } from "../src/messages/catalog.js";
import { sendPrompt, startChat as startHostChat } from "./support/hostChat.js";
import { settleTicks } from "./support/ticks.js";
import { formCard, interactionsOf, startInMemoryChannel, type InMemoryChannel } from "./support/inMemoryChannel.js";
import type { View } from "./support/openView.js";
import { catalogEntry } from "./support/agentFixtures.js";

describe("parsePartialFormValues: accepted shapes", () => {
  it("accepts a plain object of primitive and string-array values", () => {
    const values = { note: "hello", count: 3, flag: false, tags: ["a", "b"] };
    const parsed = parsePartialFormValues(values);
    assert.equal(parsed.ok, true);
    if (parsed.ok) assert.deepEqual(parsed.values, values);
  });

  it("accepts 64 keys and a 256-character key", () => {
    const sixtyFour = Object.fromEntries(Array.from({ length: 64 }, (_, i) => [`k${i}`, i]));
    assert.equal(parsePartialFormValues(sixtyFour).ok, true);
    const longKey = "k".repeat(256);
    assert.equal(parsePartialFormValues({ [longKey]: "v" }).ok, true);
  });

  it("accepts a 20k string and a 100-item string array", () => {
    assert.equal(parsePartialFormValues({ note: "x".repeat(20_000) }).ok, true);
    assert.equal(parsePartialFormValues({ tags: Array.from({ length: 100 }, (_, i) => `t${i}`) }).ok, true);
  });

  it("copies arrays so a later caller mutation cannot alias the stored form", () => {
    const tags = ["a"];
    const parsed = parsePartialFormValues({ tags });
    assert.equal(parsed.ok, true);
    tags.push("b");
    if (parsed.ok) assert.deepEqual(parsed.values.tags, ["a"]);
  });
});

describe("parsePartialFormValues: explicit refusals", () => {
  const refused = (raw: unknown) => {
    const parsed = parsePartialFormValues(raw);
    assert.equal(parsed.ok, false, JSON.stringify(raw)?.slice(0, 80));
    if (!parsed.ok) assert.ok(parsed.reason.length > 0, "refusal carries a reason");
  };

  it("refuses non-object input", () => {
    refused(undefined);
    refused(null);
    refused("text");
    refused(42);
    refused([1, 2]);
  });

  it("refuses more than 64 keys and an over-long key", () => {
    refused(Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`k${i}`, i])));
    refused({ ["k".repeat(257)]: "v" });
  });

  it("refuses an over-length string and an array longer than 100", () => {
    refused({ note: "x".repeat(20_001) });
    refused({ tags: Array.from({ length: 101 }, (_, i) => `t${i}`) });
  });

  it("refuses an over-long array item and a __proto__ key", () => {
    refused({ tags: ["ok", "x".repeat(20_001)] });
    refused(JSON.parse('{"__proto__":["x"]}'));
  });

  it("refuses nested objects, arrays of objects, NaN and Infinity", () => {
    refused({ nested: { a: 1 } });
    refused({ mixed: [{ a: 1 }] });
    refused({ nan: Number.NaN });
    refused({ inf: Number.POSITIVE_INFINITY });
    refused({ negInf: Number.NEGATIVE_INFINITY });
  });
});

// ---------------------------------------------------------------------------
// Integration: real channel, in-memory SDK pair, no child processes.
// ---------------------------------------------------------------------------

type Fixture = InMemoryChannel;

const ENTRY = catalogEntry("forms");

const CLIENT_PROFILE = {
  clientInfo: { name: "acp-partial-forms-test", version: "0.0.0-test" },
  clientCapabilities: { elicitation: { form: {}, url: {} } },
};

/** In-memory agent: prompt text drives a REAL elicitation request that stays
 * pending until the host settles it. */
async function fixture(): Promise<Fixture> {
  return startInMemoryChannel({
    runtimeId: "partial-forms-runtime",
    entry: ENTRY,
    clientName: "partial-forms-test",
    clientProfile: CLIENT_PROFILE,
    prompt: async (params, agent, counts) => {
      counts.prompts.push(params);
      const text = params.prompt
        .filter((b): b is { type: "text"; text: string } => b.type === "text")
        .map((b) => b.text)
        .join(" ");
      if (text.includes("form")) {
        await agent.elicitationCreate({
          sessionId: params.sessionId,
          mode: "form",
          message: "Pick",
          requestedSchema: {
            type: "object",
            properties: { note: { type: "string", title: "Note" } },
            required: ["note"],
          },
        }).catch(() => {});
      } else if (text.includes("url-bad")) {
        await agent.elicitationCreate({
          sessionId: params.sessionId,
          mode: "url",
          message: "Open",
          url: "javascript:alert(1)",
          elicitationId: "e-url-bad",
        }).catch(() => {});
      } else if (text.includes("url")) {
        await agent.elicitationCreate({
          sessionId: params.sessionId,
          mode: "url",
          message: "Open",
          url: "https://example.com/path",
          elicitationId: "e-url",
        }).catch(() => {});
      } else if (text.includes("permission")) {
        await agent.requestPermission({
          sessionId: params.sessionId,
          toolCall: { toolCallId: "forms-tool", title: "Forms tool" },
          options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
        }).catch(() => {});
      }
      return { stopReason: "end_turn" as const };
    },
  });
}


const startChat = async (fx: Fixture): Promise<{ projectId: string; chatId: string }> => {
  const chat = await startHostChat(fx, ENTRY, "acp-forms-proj-");
  fx.cleanup.push(chat.dispose);
  return chat;
};

async function present(fx: Fixture, projectId: string): Promise<View> {
  return fx.present(projectId, 8);
}

describe("standalone partial forms: connection-local values and dispatch", function () {
  this.timeout(10_000);

  it("keeps partial values on the connection that typed them and clears them on settle", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(a);
      assert.ok(card, "form card presented");
      assert.ok(card!.requestId !== undefined, "elicitation card carries its typed request id");
      const generation = interactionsOf(a).generation ?? 0;

      // A types into the form; the store is per ViewContext, never the projection.
      a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "typing" } });
      await settleTicks(8);

      // An unrelated interactions change re-pushes to both connections.
      const { sessionId } = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat.state();
      void fx.agent().requestPermission({
        sessionId: sessionId!,
        toolCall: { toolCallId: "forms-tool", title: "Forms tool" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
      }).catch(() => {});
      await settleTicks(25);
      assert.equal(interactionsOf(a).interactions.length, 2, "the change reached A");
      assert.deepEqual(interactionsOf(a).partialForms, { [card!.interactionId]: { note: "typing" } }, "A sees its own partial value");
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "B never sees A's value");

      // B settles the card; retention drops A's now-orphaned value on the push.
      b.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: card!.requestId, generation, interactionId: card!.interactionId, action: "accept", content: { note: "from-b" } });
      await settleTicks(10);
      assert.equal(interactionsOf(a).partialForms?.[card!.interactionId], undefined, "A's partial value is cleared after settle");
      assert.equal(interactionsOf(b).partialForms?.[card!.interactionId], undefined, "B never stored one");
      for (const view of [a, b]) {
        const settled = interactionsOf(view).settledElicitations ?? [];
        assert.equal(settled.filter(e => e.interactionId === card!.interactionId).length, 1, "both connections receive the settled audit");
      }
      a.close();
      b.close();
    } finally { await fx.dispose(); }
  });

  it("claims another tab answered only after another tab's answer, not after a cancel", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const a = await present(fx, projectId);
      const b = await present(fx, projectId);
      const chat = fx.projects.get(projectId)!.application()!.registry.get(chatId)!.chat;
      const claims = () => a.messages.filter(m => m.t === "notice" && m.text === messageText("child.partial-invalidated")).length;
      const typeIntoNewForm = async (prompt: string) => {
        await sendPrompt(fx, projectId, chatId, prompt);
        const card = formCard(a);
        assert.ok(card, "form card presented");
        a.send({ command: "chat/partial-form", projectId, chatId, interactionId: card.interactionId, values: { note: "typing" } });
        await settleTicks(8);
        return card;
      };

      // No tab answers: the host settles the card itself, as a turn cancel does.
      const cancelled = await typeIntoNewForm("form please");
      assert.ok(chat.resolveInteraction(cancelled.interactionId, { action: "cancel" }));
      await settleTicks(10);
      assert.equal(formCard(a), undefined, "the cancelled card left A");
      assert.equal(claims(), 0, "a cancel is not an answer from another tab");

      const answered = await typeIntoNewForm("form again please");
      b.send({ command: "chat/elicitation-answer", projectId, chatId, requestId: answered.requestId, generation: interactionsOf(b).generation ?? 0, interactionId: answered.interactionId, action: "accept", content: { note: "from-b" } });
      await settleTicks(10);
      assert.equal(claims(), 1, "B's committed answer is reported to A once");
      a.close();
      b.close();
    } finally { await fx.dispose(); }
  });

  it("reconnect starts a fresh ViewContext: no partial values, the pending card re-presents", async () => {
    const fx = await fixture();
    try {
      const { projectId, chatId } = await startChat(fx);
      const first = await present(fx, projectId);
      await sendPrompt(fx, projectId, chatId, "form please");
      const card = formCard(first);
      assert.ok(card);
      first.send({ command: "chat/partial-form", projectId, chatId, interactionId: card!.interactionId, values: { note: "do not leak" } });
      await settleTicks(6);
      first.close();
      await settleTicks(6);

      const second = await present(fx, projectId);
      const again = formCard(second);
      assert.ok(again, "pending form card re-presents on webview/ready");
      assert.deepEqual(interactionsOf(second).partialForms, {}, "a fresh connection carries no partial values");
      second.close();
    } finally { await fx.dispose(); }
  });
});
