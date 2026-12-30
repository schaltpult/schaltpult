// The flat menu and the grouped menu come from one table: every grouped entry
// and every deeper filter leaf is reachable in both layouts.

import assert from "node:assert/strict";
import { chatMenu, settingPage, type MenuPage } from "../src/tui/chatMenu.js";
import { createChatFeed } from "../src/client/chatFeed.js";
import { createTheme } from "../src/tui/theme.js";
import { turnFrame, viewFrame } from "./support/frames.js";
import { menuHostStub, tuiClientStub } from "./support/tuiStubs.js";

function menu(layout: "flat" | "hierarchical"): MenuPage {
  const feed = createChatFeed();
  const option = {
    id: "model", name: "Model", category: "model", currentValue: "m3",
    values: [{ value: "m3", label: "Model Three" }],
  };
  feed.apply({
    t: "view", view: "show-chat", chatId: "c", cwd: "/w",
    bannerTitle: "Chat",
    sessionOptions: { source: "configOptions", options: [option] },
    header: {
      title: "Chat", agent: "Agent", directoryLabel: "w", directory: "/w", stateWord: "Idle",
      account: { text: "Not signed in", accounts: [], signIn: true, signOut: true },
    },
  });
  feed.apply({
    t: "queued-prompts", chatId: "c", count: 0, items: [],
    limit: { name: "pro", resetsAt: Date.now() + 7_200_000, continueAt: Date.now() + 7_200_000 },
  });
  const client = tuiClientStub({
    feed,
    openChat: () => true,
    openChild: () => true,
  });
  const host = menuHostStub({
    view: () => ({ agentsHidden: false, menuLayout: layout }),
  });
  return chatMenu(client, createTheme({}), host);
}

describe("terminal client: menu layouts", () => {
  it("the flat layout is the grouped layout flattened, with account and usage-limit entries", () => {
    const flat = menu("flat");
    const grouped = menu("hierarchical");
    const flatIds = flat.entries().map(entry => entry.id);
    const groupedIds = (grouped.panes?.() ?? []).flatMap(pane => pane.entries().map(entry => entry.id));
    assert.deepEqual(flatIds, groupedIds, "flat entries are exactly the grouped entries");
    for (const id of ["sign-in", "sign-out", "limit-continue", "limit-dismiss"]) {
      assert.ok(flatIds.includes(id), `flat menu offers ${id}`);
    }
  });

  it("the flat filter reaches deeper chooser leaves like the grouped filter", () => {
    const flatAll = menu("flat").all?.() ?? [];
    const groupedAll = menu("hierarchical").all?.() ?? [];
    const deeper = groupedAll.filter(entry => entry.label.startsWith("This chat › Session options › Model › "));
    assert.ok(deeper.length > 0, "the grouped filter finds the option value leaf");
    const flatIds = new Set(flatAll.map(entry => entry.id));
    for (const leaf of deeper) assert.ok(flatIds.has(leaf.id), `flat filter finds ${leaf.label}`);
  });
});

describe("the chat menu's on/off marks", () => {
  it("uses one spelling for the auto-approve and auto-continue marks", () => {
    const entries = menu("flat").entries();
    const autoApprove = entries.find(entry => entry.id === "auto-approve");
    const autoContinue = entries.find(entry => entry.id === "auto-continue");
    assert.ok(autoApprove !== undefined && autoContinue !== undefined, "both marks are in the flat menu");
    assert.equal(autoApprove.mark, autoContinue.mark);
    assert.equal(autoApprove.mark, "Off");
  });
});

describe("the chat menu's turn actions", () => {
  it("offers Restart the agent only for a live phase, and Stop this turn also while waiting", () => {
    const feed = createChatFeed();
    feed.apply(viewFrame("c", { sessionOptions: { source: "none" } }));
    const client = tuiClientStub({
      feed,
      openChat: () => true,
      openChild: () => true,
    });
    const host = menuHostStub({
      view: () => ({ agentsHidden: false, menuLayout: "flat" }),
    });
    const page = chatMenu(client, createTheme({}), host);
    const labels = (): string[] => page.entries().map(entry => entry.label);

    feed.apply(turnFrame("c", "waiting"));
    assert.ok(labels().includes("Stop this turn"));
    assert.equal(labels().includes("Restart the agent…"), false, "no restart while the agent waits on a question");

    feed.apply(turnFrame("c", "running"));
    assert.ok(labels().includes("Stop this turn"));
    assert.ok(labels().includes("Restart the agent…"));
  });
});

describe("the values of a session option", () => {
  it("the value in effect can be chosen again while another one is on its way", () => {
    const feed = createChatFeed();
    const option = { id: "mode", name: "Mode", category: "mode", currentValue: "a", values: [{ value: "a", label: "A" }, { value: "b", label: "B" }] };
    feed.apply(viewFrame("c", { sessionOptions: { source: "configOptions", options: [option] } }));
    const picks: unknown[] = [];
    const client = tuiClientStub({
      feed,
      command: (name, ...fields) => {
        const extra = fields[0];
        if (name === "chat/option-select" && typeof extra === "object" && extra !== null && "value" in extra) {
          picks.push(extra.value);
        }
        return true;
      },
    });
    const pick = (id: string): void => settingPage(client, createTheme({}), "mode")!.entries().find(entry => entry.id === id)!.run!();
    pick("a");
    assert.deepEqual(picks, [], "already in effect");
    pick("b");
    pick("b");
    pick("a");
    assert.deepEqual(picks, ["b", "a"]);
  });
});
