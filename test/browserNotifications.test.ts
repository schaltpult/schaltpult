// Browser notifications for agent overview cards.
import assert from "node:assert/strict";
import type { CardPrimaryState } from "../src/agentOverview/contract.js";
import { buildAgentGroups } from "../src/agentOverview/agentGroups.js";
import { createNotificationsFeature, NOTIFICATIONS_STORAGE_KEY } from "../src/webapp/features/notificationsFeature.js";

describe("notifications of the browser", () => {
  const open = (primary: CardPrimaryState) => ({ projectId: "p", name: "P", directory: "/p", cards: [{ chatId: "c", title: "T", primary }] as never });
  const elsewhere = (primary: CardPrimaryState) => ({ projectId: "q", name: "Q", directory: "/q", cards: [{ chatId: "c", title: "Far", agentDisplayName: "Echo", primary }] });
  const model = (own: CardPrimaryState, other?: CardPrimaryState) => buildAgentGroups({
    open: open(own), feed: other === undefined ? undefined : [elsewhere(other)], current: true, collapsed: new Set(), subagents: "waiting",
  });

  function fixture(options: { wanted?: boolean; permission?: string; inFront?: boolean; models?: ReturnType<typeof model>[] } = {}) {
    const shown: { title: string; body: string; tag: string; onclick: (() => void) | null }[] = [];
    const opened: string[] = [];
    const feature = createNotificationsFeature({
      storage: { getItem: (key: string) => key === NOTIFICATIONS_STORAGE_KEY && options.wanted !== false ? "on" : null, setItem() {}, removeItem() {} } as never,
      api: {
        permission: options.permission ?? "granted",
        requestPermission: async () => "granted",
        show: (title, { body, tag }) => {
          const entry = { title, body, tag, onclick: null, close() {} };
          shown.push(entry);
          return entry;
        },
      },
      inFront: () => options.inFront === true,
      openChat: (projectId, chatId) => { opened.push(`${projectId}/${chatId}`); },
    });
    for (const one of options.models ?? [model("working"), model("ready")]) feature.observe(one);
    return { shown, opened };
  }

  it("shows one while the page is not in front, and a click opens the chat", () => {
    const { shown, opened } = fixture();
    assert.deepEqual(shown.map(({ title, body }) => [title, body]), [["T", "The agent finished"]]);
    shown[0]!.onclick!();
    assert.deepEqual(opened, ["p/c"]);
  });

  it("names the project, keeps equal chat ids apart, and is quiet about a project that just appeared", () => {
    const { shown, opened } = fixture({ models: [model("ready"), model("ready", "needs-input"), model("ready", "working"), model("ready", "ready")] });
    assert.deepEqual(shown.map(({ title, body, tag }) => [title, body, tag]), [["Far", "The agent finished (project Q)", "schaltpult:q:c"]]);
    shown[0]!.onclick!();
    assert.deepEqual(opened, ["q/c"]);
  });

  it("shows nothing without the opt-in, without permission, or in front", () => {
    assert.deepEqual(fixture({ wanted: false }).shown, []);
    assert.deepEqual(fixture({ permission: "default" }).shown, []);
    assert.deepEqual(fixture({ inFront: true }).shown, []);
  });
});
