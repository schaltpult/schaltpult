// 07-03 Task 1 (TWO-VIEW MATRIX): the production host controller (real panel,
// registry, aggregates, mock ACP agents) wired to BOTH production renderers in
// Chromium — the Chat bundle (dist/webview.js) and the overview bundle
// (dist/src/webview/agentOverview.js). Every click is a real renderer intent
// routed back to the real coordinator; every DOM mutation is a real host post.
import { test, expect } from "@playwright/test";
import { noErrors, openBackgroundHost, startBrowserChat, type BackgroundHost } from "./support/backgroundHostHarness.js";

const chunk = (kind: "agent_message_chunk", text: string, id: string) => ({
  sessionUpdate: kind,
  messageId: id,
  content: { type: "text" as const, text },
});

/** Row texts of the live Chat document (exact production rows). */
function rowTexts(host: BackgroundHost): Promise<string[]> {
  return host.chat.page.locator("[data-role='timeline'] [data-id]").evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerText));
}

/** Row innerHTML (the host-rendered final markdown) of the live Chat document. */
function rowHtmls(host: BackgroundHost): Promise<string[]> {
  return host.chat.page.locator("[data-role='timeline'] [data-id]").evaluateAll((els) =>
    els.map((el) => (el as HTMLElement).innerHTML));
}

/** Start a chat through the real welcome flow AND one real composer prompt. */
async function startLiveChat(host: BackgroundHost, label: string): Promise<string> {
  const chatId = await startBrowserChat(host);
  const input = host.chat.page.locator("[data-role='composer-input']");
  await input.fill(label);
  await input.press("Enter");
  await host.settle();
  await host.pump();
  return chatId;
}

/** Click a conversation card in the REAL overview document. */
async function activateViaOverview(host: BackgroundHost, chatId: string): Promise<void> {
  await host.overview.page.locator(`.card[data-chat-id='${chatId}'] .card-main`).click();
  await host.settle();
}

test("interleaved A/B streams through both production renderers: exact text and markdown, zero switch RPCs, unread routing", async ({ browser }) => {
  const host = await openBackgroundHost(browser);
  try {
    const a = await startLiveChat(host, "alpha prompt");
    const b = await startLiveChat(host, "beta prompt"); // b focused
    const rpcAfterStart = host.h.rpcCount();

    // Interleave deliberately distinct values while b is focused.
    host.h.toolsFor(a).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha one", "a1") });
    host.h.toolsFor(b).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "beta one", "b1") });
    host.h.toolsFor(a).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha two", "a2") });
    host.h.toolsFor(b).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "beta two", "b2") });
    await host.settle();

    // Chat DOM shows EXACTLY b's stream — no alpha ever crossed.
    const bRows = await rowTexts(host);
    expect(bRows.join("\n")).toContain("beta one");
    expect(bRows.join("\n")).toContain("beta two");
    expect(bRows.join("\n")).not.toContain("alpha");

    // Host-side: only the focused chat's ops crossed, revisions monotonic.
    const ops = host.h.posts.filter((p) => p.t === "op" && p.chatId === b) as { rev: number }[];
    expect(ops.length).toBeGreaterThan(0);
    for (let i = 1; i < ops.length; i++) expect(ops[i]!.rev).toBeGreaterThan(ops[i - 1]!.rev);

    // Overview truth: a is unread from the background stream, b is not.
    const aCard = host.overview.page.locator(`.card[data-chat-id='${a}']`);
    await expect(aCard.locator(".sr-only")).toHaveText("New activity");
    await expect(host.overview.page.locator(`.card[data-chat-id='${b}'] .sr-only`)).toHaveText("");

    // Real card click switches; zero ACP calls; exact a transcript installs.
    await activateViaOverview(host, a);
    expect(host.h.rpcCount()).toBe(rpcAfterStart);
    const aRows = await rowTexts(host);
    expect(aRows.join("\n")).toContain("alpha one");
    expect(aRows.join("\n")).toContain("alpha two");
    expect(aRows.join("\n")).not.toContain("beta");
    await expect(aCard.locator(".sr-only")).toHaveText(""); // display cleared unread

    // Final markdown fidelity: the DOM rows equal the host snapshot html.
    const snapHtmls = host.h.registry.get(a)!.chat.snapshot().items
      .map((it: { type?: string; html?: string }) => (it.type === "agent" ? it.html : null))
      .filter((x: string | null): x is string => x !== null);
    const domHtmls = (await rowHtmls(host)).filter((x) => x !== "");
    for (const html of snapHtmls) expect(domHtmls).toContain(html);

    // Rapid A→B→A through the real cards: still exact, still zero RPC.
    await activateViaOverview(host, b);
    await activateViaOverview(host, a);
    expect((await rowTexts(host)).join("\n")).toContain("alpha two");
    expect(host.h.rpcCount()).toBe(rpcAfterStart);
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});

test("draft survives navigation typed through the real composer; pending form answers route back to the agent", async ({ browser }) => {
  const answers: unknown[] = [];
  const host = await openBackgroundHost(browser, (getMock) => ({
    prompt: (params) => {
      if (!params.prompt.some((part) => part.type === "text" && part.text === "hello agent")) {
        return { stopReason: "end_turn" as const };
      }
      return getMock()
        .requestPermission({
          sessionId: "s1",
          toolCall: { toolCallId: "t1", title: "Run tool", kind: "execute", status: "pending" },
          options: [
            { optionId: "allow", name: "Allow", kind: "allow_once" },
            { optionId: "deny", name: "Deny", kind: "reject_once" },
          ],
        })
        .then((answer) => {
          answers.push(answer);
          return { stopReason: "end_turn" as const };
        });
    },
  }));
  try {
    const a = await startLiveChat(host, "alpha prompt");
    expect(host.h.registry.get(a)!.chat.state().turn.phase).toBe("idle");
    const b = await startLiveChat(host, "beta prompt"); // b focused
    expect(host.h.registry.get(b)!.chat.state().turn.phase).toBe("idle");

    // Drive a's turn through the REAL composer: focus a's card, send.
    await activateViaOverview(host, a);
    const input = host.chat.page.locator("[data-role='composer-input']");
    await input.fill("hello agent");
    await input.press("Enter");
    await host.settle();
    const card = host.chat.page.locator("[data-role='timeline']").getByText("Run tool", { exact: false });
    await expect(card).toBeVisible();
    expect(host.h.toolsFor(a).mock.received.prompt.map((p) => p.prompt)).toEqual([
      [{ type: "text", text: "alpha prompt" }],
      [{ type: "text", text: "hello agent" }],
    ]);
    expect(answers).toEqual([]);

    // Partial draft on b; navigate away and back through the real cards.
    await activateViaOverview(host, b);
    const bInput = host.chat.page.locator("[data-role='composer-input']");
    await bInput.fill("unsent beta draft");
    await host.settle();
    await activateViaOverview(host, a);
    // a's pending card survived the round trip (host-owned form).
    await expect(card).toBeVisible();
    expect(answers).toEqual([]);
    // Answer the card through the real UI — the intent routes to the agent.
    await host.chat.page.getByRole("button", { name: /allow/i }).first().click();
    await host.settle();
    // The real answer settled the real turn through the real agent seam.
    expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "allow" } }]);
    expect(host.h.registry.get(a)!.chat.state().turn.phase).toBe("idle");
    await expect(host.chat.page.locator("[data-role='timeline']")).toContainText("Run tool");

    // b's draft round-trips host-owned.
    await activateViaOverview(host, b);
    await expect(host.chat.page.locator("[data-role='composer-input']")).toHaveValue("unsent beta draft");
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});

test("independently recreated Chat document replays the complete transcript with zero ACP calls; overview card list is unchanged", async ({ browser }) => {
  const host = await openBackgroundHost(browser);
  try {
    const a = await startLiveChat(host, "alpha prompt");
    await startLiveChat(host, "beta prompt");
    host.h.toolsFor(a).deliver({ sessionId: "s1", update: chunk("agent_message_chunk", "alpha before dispose", "a1") });
    await activateViaOverview(host, a);
    await host.settle();
    const rpcBefore = host.h.rpcCount();

    // Recreate the Chat document (§11.1: disposal never closes the agent).
    host.h.disposeView();
    host.h.reResolve();
    await host.settle();

    expect((await rowTexts(host)).join("\n")).toContain("alpha before dispose");
    expect(host.h.rpcCount()).toBe(rpcBefore);
    await expect(host.overview.page.locator(".card")).toHaveCount(2);
    await noErrors(host);
  } finally {
    await host.contexts[0].close();
    await host.contexts[1].close();
  }
});
