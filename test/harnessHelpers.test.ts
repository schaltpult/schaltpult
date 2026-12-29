// Focused tests for the shared tab and child-server harness helpers, driven by
// a scripted frame client (no real socket or child).
import assert from "node:assert/strict";
import type { Frame, WsClient } from "./support/wsClient.js";
import { tabHarness } from "./support/tabHarness.js";
import {
  framesOf,
  latestInteractions,
  latestOverviewCard,
  latestRows,
  navigationMarkerLines,
  noticeFrames,
  noticeTexts,
  overviewRows,
  waitForCards,
  waitForLatestRow,
  waitForOverviewCard,
  waitForOverviewRow,
  type ChildClient,
} from "./support/childServerHarness.js";
import { card, overviewSnapshot } from "./support/overviewFixtures.js";

type Scripted = {
  client: WsClient;
  sent: Record<string, unknown>[];
  push(...frames: Frame[]): void;
};

function scriptedClient(respond: (message: Record<string, unknown>) => Frame[] = () => []): Scripted {
  const sent: Record<string, unknown>[] = [];
  const frames: Frame[] = [];
  const client = {
    frames,
    send(message: Record<string, unknown>) {
      sent.push(message);
      frames.push(...respond(message));
    },
    async waitFor(predicate: (frame: Frame) => boolean, label: string, from = 0): Promise<Frame> {
      const found = frames.slice(from).find(predicate);
      if (found === undefined) throw new Error(`timed out waiting for ${label}`);
      return found;
    },
  };
  return {
    client: client as unknown as WsClient,
    sent,
    push: (...added: Frame[]) => { frames.push(...added); },
  };
}

describe("support/tabHarness", () => {
  it("binds launcher/activate/present/rename/draft to the connection and project", async () => {
    const cards = [card({ chatId: "c1", title: "One" }), card({ chatId: "c2", title: "Two" })];
    const scripted = scriptedClient(message => {
      if (message.command === "webview/ready") {
        return [{ t: "tab/resume", token: "tok-1" }, { t: "overview", snapshot: overviewSnapshot({ cards }) }];
      }
      if (message.command === "overview/activate") {
        return [
          { t: "view", view: "show-chat", chatId: message.chatId },
          { t: "queued-prompts", chatId: message.chatId },
          { t: "overview", snapshot: overviewSnapshot({ cards, selection: { t: "conversation", chatId: "c1" } }) },
        ];
      }
      return [];
    });
    const tab = tabHarness({ client: scripted.client, projectId: "p1" });

    assert.equal(await tab.launcherTab(), undefined, "no resume wait by default");
    assert.equal(await tab.launcherTab({ awaitResume: true }), "tok-1");
    assert.deepEqual(scripted.sent[0], { command: "webview/ready", projectId: "p1" });

    await tab.present("c1", { label: "present c1" });
    await tab.present("c1", { awaitQueue: true });
    assert.deepEqual(scripted.sent.at(-1), { command: "overview/activate", projectId: "p1", chatId: "c1" });

    tab.activate("c2");
    tab.rename("c1", "Renamed");
    tab.draft("c1", "hello");
    assert.deepEqual(scripted.sent.slice(-3), [
      { command: "overview/activate", projectId: "p1", chatId: "c2" },
      { command: "overview/rename", projectId: "p1", chatId: "c1", title: "Renamed" },
      { command: "chat/draft", projectId: "p1", chatId: "c1", text: "hello" },
    ]);

    assert.deepEqual(tab.overviewCards({ t: "overview", snapshot: overviewSnapshot({ cards }) }), cards);
    assert.equal(tab.latestOverview()?.snapshot.selection && JSON.stringify(tab.latestOverview()?.snapshot.selection), '{"t":"conversation","chatId":"c1"}');
    assert.equal(tab.cardOf("c2")?.title, "Two");
    assert.deepEqual(tab.cardTitles(), ["One", "Two"]);
    assert.equal(tab.cardTitleOf("c1"), "One");
    assert.equal(tab.cardTitleOf("missing"), undefined);

    scripted.push({ t: "message/set", message: { code: "tab.created", key: "tab-notice:c1", text: "Created" } });
    assert.equal(tab.notices().length, 1);
    assert.equal(tab.notices(scripted.client.frames.length).length, 0);
  });

  it("present fails with the label when the view frame never arrives", async () => {
    const scripted = scriptedClient();
    const tab = tabHarness({ client: scripted.client, projectId: "p1" });
    await assert.rejects(tab.present("c1"), /timed out waiting for presentation/);
    await assert.rejects(tab.present("c1", { awaitQueue: true, label: "custom" }), /timed out waiting for custom/);
  });
});

describe("support/childServerHarness frame helpers", () => {
  const asChild = (scripted: Scripted): ChildClient => scripted.client as unknown as ChildClient;

  it("framesOf/noticeFrames/noticeTexts filter by predicate and window", () => {
    const scripted = scriptedClient();
    scripted.push(
      { t: "notice", text: "first" },
      { t: "op", op: { kind: "append" } },
      { t: "notice", text: "second" },
    );
    assert.equal(framesOf(scripted.client.frames, frame => frame.t === "op").length, 1);
    assert.equal(framesOf(scripted.client.frames, frame => frame.t === "notice", 2).length, 1);
    assert.equal(noticeFrames(asChild(scripted), 0).length, 2);
    assert.equal(noticeFrames(asChild(scripted), 1).length, 1);
    assert.deepEqual(noticeTexts(asChild(scripted), 2), ["second"]);
  });

  it("latestInteractions/waitForCards read the newest interactions frame for the chat", async () => {
    const scripted = scriptedClient();
    scripted.push(
      { t: "interactions", chatId: "c1", interactions: [{ interactionId: "i0", kind: "permission" }], generation: 1 },
      { t: "interactions", chatId: "c2", interactions: [] },
      { t: "interactions", chatId: "c1", interactions: [{ interactionId: "i1", kind: "elicitation", mode: "form" }], generation: 2 },
    );
    const client = asChild(scripted);
    assert.equal(latestInteractions(client, "c1")?.generation, 2);
    assert.equal(latestInteractions(client, "c1", 2)?.generation, 2);
    assert.equal(latestInteractions(client, "missing"), undefined);
    const frame = await waitForCards(client, "c1", 0, cards => cards.some(card => card.mode === "form"), "the form");
    assert.equal(frame.generation, 2);
    await assert.rejects(
      waitForCards(client, "c1", 0, cards => cards.length === 5, "five cards", 30),
      /timeout waiting for five cards/,
    );
  });

  it("latestOverviewCard/waitForOverviewCard read one card from the newest overview frame", async () => {
    const scripted = scriptedClient();
    scripted.push(
      { t: "overview", snapshot: { cards: [{ chatId: "c1", title: "Old" }] } },
      { t: "overview", snapshot: { cards: [{ chatId: "c1", title: "New" }] } },
    );
    const client = asChild(scripted);
    assert.deepEqual(latestOverviewCard(client, "c1"), { chatId: "c1", title: "New" });
    assert.equal(latestOverviewCard(client, "missing"), undefined);
    const fresh = await waitForOverviewCard<{ chatId: string; title: string }>(
      client, "c1", card => card.title === "New", "new card",
    );
    assert.equal(fresh.title, "New");
    await assert.rejects(
      waitForOverviewCard(client, "c1", card => (card as { title?: string }).title === "None", "none card", 0, 30),
      /timeout waiting for none card/,
    );
  });

  it("overviewRows/latestRows/waitForOverviewRow/waitForLatestRow read child rows", async () => {
    const scripted = scriptedClient();
    const childRow = { childId: "k1", title: "Researcher" };
    scripted.push(
      { t: "overview", snapshot: { cards: [{ chatId: "c1" }] } },
      { t: "overview", snapshot: { cards: [{ chatId: "c1", children: [childRow] }] } },
    );
    const client = asChild(scripted);
    assert.deepEqual(overviewRows<{ childId: string; title: string }>(client, "c1"), [childRow]);
    assert.deepEqual(latestRows<{ childId: string; title: string }>(client, "c1"), [childRow]);
    const row = await waitForOverviewRow<{ childId: string; title: string }>(
      client, "c1", "Researcher", candidate => candidate.childId === "k1", "Researcher row",
    );
    assert.deepEqual(row, childRow);
    assert.deepEqual(await waitForLatestRow<{ childId: string; title: string }>(client, "c1", "Researcher", 2), childRow);
    await assert.rejects(
      waitForLatestRow(client, "c1", "Nobody", 1),
      /no overview row titled Nobody/,
    );
  });

  it("navigationMarkerLines keeps only session navigation and prompt markers", () => {
    assert.deepEqual(
      navigationMarkerLines([
        "pid:1", "session-new smoke", "session-load x", "session-resume y",
        "prompt-start", "prompt-text hi", "initialize",
      ]),
      ["session-new smoke", "session-load x", "session-resume y", "prompt-start"],
    );
  });
});

describe("support/agentsProviderHarness", () => {
  it("agentsProviderDeps supplies complete typed defaults and actions route every action", async () => {
    const { agentsProviderActions, agentsProviderDeps } = await import("./support/agentsProviderHarness.js");
    const deps = agentsProviderDeps();
    assert.equal(deps.extensionUri.toString(), "file:///ext");
    assert.deepEqual(deps.project(new Set()), { rows: [], focusedRowId: null });
    assert.deepEqual(deps.validatorState(), { agentNames: [], sessionIds: [], sessionRows: [] });
    const called: string[] = [];
    const actions = agentsProviderActions((action) => { called.push(action); });
    actions.refresh("a");
    actions.expandAgent("a");
    actions.collapseAgent("a");
    actions.chooseFolder();
    actions.addAgent();
    actions.editAgent("a");
    actions.removeAgent("a");
    actions.copySessionId("s1", "a", "/w");
    actions.forgetSession("s1", "a", "/w");
    actions.deleteSession({ agentName: "a", cwd: "/w", sessionId: "s1" });
    actions.loadMore("a");
    actions.openSession({ agentName: "a", cwd: "/w", sessionId: "s1" });
    actions.consent("a");
    actions.authenticate("a");
    assert.deepEqual(called, [
      "refresh", "expandAgent", "collapseAgent", "chooseFolder", "addAgent", "editAgent", "removeAgent",
      "copySessionId", "forgetSession", "deleteSession", "loadMore", "openSession", "consent", "authenticate",
    ]);
    const override = agentsProviderActions();
    assert.equal(agentsProviderDeps({ actions: override }).actions, override);
  });
});

describe("support/attentionPanelFixture", () => {
  it("attentionPanelDeps builds the registry port and threads the notification seams", async () => {
    const { attentionCoordinator, attentionPanelDeps, attentionRegistry } = await import("./support/attentionPanelFixture.js");
    const { fakeChat } = await import("./support/fakeChat.js");
    const entry = { chatId: "c1", agentName: "a", cwd: "/w", chat: fakeChat({}) };
    const registry = attentionRegistry([entry]);
    assert.deepEqual(registry.all(), [entry]);
    assert.equal(registry.get("c1"), entry);
    assert.equal(registry.get("missing"), undefined);
    const notify = async () => "Open conversation";
    const deps = attentionPanelDeps({ entries: [entry], showAttentionNotification: notify, chatRecreatable: () => "unavailable" });
    assert.equal(deps.registry.get("c1"), entry);
    assert.equal(deps.showAttentionNotification, notify);
    assert.equal(deps.chatRecreatable?.("c1"), "unavailable");
    const coordinator = { subscribe: () => () => undefined, isDisplayed: () => true, activate: () => 1, activateChild: () => 1 };
    assert.equal(attentionCoordinator(coordinator), coordinator);
  });
});

describe("support/panelHost interactions helpers", () => {
  it("lastInteractionsPost returns the newest typed interactions frame and lastInteractionCard its first card", async () => {
    const { lastInteractionCard, lastInteractionsPost } = await import("./support/panelHostHarness.js");
    const card = {
      kind: "permission" as const,
      interactionId: "i1",
      title: "Run",
      toolKind: "execute",
      rawInput: "",
      locations: [],
      options: [],
    };
    const posts: Record<string, unknown>[] = [
      { t: "notice", text: "x" },
      { t: "interactions", chatId: "c", interactions: [] },
      { t: "interactions", chatId: "c", interactions: [card] },
      { t: "url-open-result", chatId: "c", interactionId: "i1", ok: false },
    ];
    assert.deepEqual(lastInteractionsPost({ posts })?.interactions, [card]);
    assert.deepEqual(lastInteractionCard({ posts }), card);
    assert.equal(lastInteractionsPost({ posts: [{ t: "notice", text: "x" }] }), undefined);
    assert.equal(lastInteractionCard({ posts: [] }), undefined);
  });
});
