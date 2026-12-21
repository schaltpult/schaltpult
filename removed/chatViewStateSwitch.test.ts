// N-2 characterisation: the per-chat view state survives (or is reset by) a
// chat switch exactly as the shells always did it. The compiled webview bundle
// runs on the shared fake DOM (test/support/fakeDom.ts); every step records the
// whole state-visible tree plus the frames the view posted, and the sequence is
// compared with a golden captured on the pre-refactor code
// (test/fixtures/chatViewStateSwitchGolden.json).
//
// Sequence: present chat A with non-default state, switch to chat B, switch to
// a child of B, switch back to A. A second run goes A -> B -> A with no child
// in between, which keeps the recovery/restart/stall cards the child shell
// would have cleared. Refresh the golden only deliberately:
// CHAT_VIEW_GOLDEN=write npx mocha dist-test/test/chatViewStateSwitch.test.js

import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { renderer, type Element } from "./support/fakeDom.js";

type R = ReturnType<typeof renderer>;

const A = "chat-a";
const B = "chat-b";
const CHILD = "child-1";
const GOLDEN = join(__dirname, "..", "..", "test", "fixtures", "chatViewStateSwitchGolden.json");

/** One element, one line: every field the views write, in a stable order. */
function line(el: Element, depth: number): string[] {
  const own: Record<string, unknown> = {
    class: el.className,
    id: el.id,
    text: el.textContent,
    html: el.innerHTML,
    title: el.title,
    placeholder: el.placeholder,
    disabled: el.disabled,
    hidden: el.hidden,
    checked: el.checked,
    readOnly: el.readOnly,
    value: el.tag === "textarea" || el.tag === "input" || el.tag === "select" ? el.value : "",
    dataset: el.dataset,
    attrs: el.attrs,
    style: { ...el.style },
  };
  const kept = Object.fromEntries(Object.entries(own).filter(([, v]) => {
    if (v === "" || v === false) return false;
    if (typeof v === "object" && v !== null && Object.keys(v).length === 0) return false;
    return true;
  }));
  return [`${"  ".repeat(depth)}<${el.tag}> ${JSON.stringify(kept)}`, ...el.children.flatMap(c => line(c, depth + 1))];
}

type Snap = { step: string; tree: string[]; sent: string[] };

function recorder(r: R): { snap(step: string): void; out: Snap[] } {
  const out: Snap[] = [];
  let seen = 0;
  return {
    out,
    snap(step: string): void {
      out.push({ step, tree: line(r.root, 0), sent: r.sent.slice(seen).map(m => JSON.stringify(m)) });
      seen = r.sent.length;
    },
  };
}

const find = (r: R, role: string): Element | undefined => r.root.find(e => e.dataset.role === role);

const PERM_OPTS = [
  { optionId: "deny", name: "Reject", kind: "reject_once" },
  { optionId: "allow", name: "Allow once", kind: "allow_once" },
];
const MODE = { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "a", values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }] };

const showChat = (chatId: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  t: "view", view: "show-chat", chatId, cwd: `/ws/${chatId}`, ...over,
});

const richA = (): Record<string, unknown> => showChat(A, {
  draft: "draft for A",
  bannerTitle: "Title A",
  usage: { used: 42000, size: 200000, cost: { amount: 1.5, currency: "USD" } },
  autoApprove: false,
  availableCommands: [{ name: "build", description: "Build it" }],
  sessionOptions: { source: "configOptions", options: [MODE] },
  loadInProgress: true,
  loadLabel: "Loading A",
  header: { title: "Title A", agent: "agent-a", directoryLabel: "a-dir", directory: "/ws/chat-a", stateWord: "Running", backgroundText: "2 background tasks" },
});

const plainB = (): Record<string, unknown> => showChat(B, {
  bannerTitle: "Title B",
  header: { title: "Title B", agent: "agent-b", directoryLabel: "b-dir", directory: "/ws/chat-b", stateWord: "Idle" },
});

const childOfB = (): Record<string, unknown> => ({
  t: "view", view: "show-child", chatId: B, childId: CHILD, cwd: "/ws/chat-b",
  designation: "Subagent · Researcher",
  breadcrumb: [{ label: "Title B", chatId: B }],
  pinnedNotice: "This subagent's work is assigned by Title B.",
  cancelPermitted: true, cancelPending: false, historical: false,
  usage: { used: 1000, size: 8000 }, usageHistorical: false, dirs: {}, draft: null,
});

/** Chat A with every piece of per-chat state non-default. */
function stateA(r: R, rec: ReturnType<typeof recorder>): void {
  r.receive(richA());
  r.receive({ t: "snapshot", chatId: A, rev: 1, items: [{ type: "user", id: "u1", text: "hello a" }, { type: "agent", id: "a1", text: "working" }] });
  r.receive({ t: "turn", chatId: A, phase: "running", ready: true, stateWord: "Running", identity: { generation: 3, turnToken: 7 } });
  r.receive({
    t: "interactions", chatId: A, autoApprove: true,
    interactions: [
      { kind: "permission", interactionId: "perm-1", afterItemId: "u1", title: "Run tool", toolKind: "execute", rawInput: "{\"cmd\":\"ls\"}", locations: [{ path: "/ws/chat-a/x.ts", line: 3 }], options: PERM_OPTS },
      { kind: "elicitation", interactionId: "eli-form", afterItemId: "a1", mode: "form", message: "Pick a level", fields: [{ name: "level", label: "Level", control: "text", required: false }], required: [] },
      { kind: "elicitation", interactionId: "eli-url", afterItemId: "a1", mode: "url", message: "Sign in", url: "https://example.com/auth", urlHost: "example.com", urlOpenable: true, urlWarnings: [], elicitationId: "e-url" },
    ],
    settled: [{ interactionId: "perm-old", afterItemId: "u1", title: "Earlier tool", options: PERM_OPTS, chosenOptionId: "allow", autoPicked: false, outcome: "answered" }],
    settledElicitations: [{ kind: "elicitation", interactionId: "eli-old", afterItemId: "u1", mode: "form", message: "Earlier question", outcome: "accept" }],
  });
  r.receive({ t: "url-open-result", chatId: A, interactionId: "eli-url", ok: false, reason: "blocked-by-policy" });
  r.receive({ t: "chat-attachments", chatId: A, supported: true, attachments: [{ id: "att-1", name: "notes.txt", size: 12 }, { id: "att-2", name: "pic.png", size: 99, image: true }] });
  r.receive({ t: "queued-prompts", chatId: A, count: 2, items: [{ id: "q-1", preview: "first queued", attachments: 0 }, { id: "q-2", preview: "second", attachments: 1 }], live: true, lastDelta: "enqueued" });
  r.receive({ t: "model-favorites", chatId: A, favorites: { model: ["x"] } });
  r.receive({ t: "background", chatId: A, text: "3 background tasks" });
  r.receive({ t: "session-meta", chatId: A, bannerTitle: "Title A", usage: { used: 50000, size: 200000 }, sessionOptions: { source: "configOptions", options: [MODE] }, autoApprove: true });
  // Stop click: sets `cancelling` and posts the captured identity.
  // The load overlay disables the button, so it lifts for the click and returns.
  r.receive({ t: "load/overlay", chatId: A, up: false });
  find(r, "composer-btn")?.click();
  r.receive({ t: "load/overlay", chatId: A, up: true, label: "Loading A again" });
  rec.snap("A with turn, interactions, attachments, queue and a Stop click");
  r.receive({ t: "restart", chatId: A, agentName: "agent-a", agentDisplayName: "Agent A", cwd: "/ws/chat-a", confirmRestart: true });
  r.receive({ t: "turn-health", chatId: A, health: { thresholdSeconds: 60, secondsSinceProgress: 90 }, dismissed: false });
  rec.snap("A with restart and stalled cards");
  // A recovery state owns the chat and hides the other two cards (their state stays).
  r.receive({ t: "recovery", chatId: A, kind: "restore-failed", agentName: "agent-a", agentDisplayName: "Agent A", cwd: "/ws/chat-a" });
  rec.snap("A with the recovery card");
  // Options panel open with a pending pick (the panel replaces the timeline surface).
  find(r, "options-opener")?.click();
  const select = find(r, "options-panel")?.find(e => e.tag === "select");
  if (select !== undefined) {
    select.value = "b";
    select.dispatch("change");
  }
  rec.snap("A with the options panel open and a pending pick");
}

function sequence(withChild: boolean): Snap[] {
  const r = renderer(false);
  const rec = recorder(r);
  rec.snap("empty mount");
  stateA(r, rec);

  r.receive(plainB());
  rec.snap("switched to B");
  r.receive({ t: "snapshot", chatId: B, rev: 1, items: [{ type: "user", id: "bu1", text: "hello b" }] });
  r.receive({ t: "recovery", chatId: A, kind: "gone", agentName: "agent-a", agentDisplayName: "Agent A", cwd: "/ws/chat-a" });
  r.receive({ t: "interactions", chatId: A, interactions: [], settled: [] });
  const input = find(r, "composer-input");
  if (input !== undefined) {
    input.value = "typed in B";
    input.dispatch("input");
    input.dispatch("keydown", { key: "Enter" });
  }
  rec.snap("B after snapshot, foreign pushes and a send");

  if (withChild) {
    r.receive(childOfB());
    r.receive({ t: "snapshot", chatId: B, childId: CHILD, rev: 1, items: [{ type: "agent", id: "ci1", text: "child says hi" }] });
    r.receive({
      t: "interactions", chatId: B, autoApprove: true,
      interactions: [{ kind: "permission", childId: CHILD, interactionId: "cperm-1", afterItemId: "ci1", title: "Child tool", toolKind: "read", rawInput: "{}", locations: [], options: PERM_OPTS }],
      settled: [],
    });
    r.receive({ t: "recovery", chatId: B, kind: "restore-failed", agentName: "agent-b", agentDisplayName: "Agent B", cwd: "/ws/chat-b" });
    r.receive({ t: "restart", chatId: B, agentName: "agent-b", agentDisplayName: "Agent B", cwd: "/ws/chat-b", confirmRestart: true });
    r.receive({ t: "turn-health", chatId: B, health: { thresholdSeconds: 60, secondsSinceProgress: 90 }, dismissed: false });
    rec.snap("child of B with a child card and inert root pushes");
  }

  r.receive(richA());
  rec.snap("back to A, nothing re-pushed");
  r.receive({ t: "snapshot", chatId: A, rev: 2, items: [{ type: "user", id: "u1", text: "hello a" }] });
  r.receive({ t: "turn", chatId: A, phase: "idle", ready: true });
  rec.snap("back to A after snapshot and idle turn");
  r.receive({ t: "recovery", chatId: A, kind: "none", agentName: "agent-a", agentDisplayName: "Agent A", cwd: "/ws/chat-a" });
  r.receive({ t: "turn", chatId: A, phase: "running", ready: true, identity: { generation: 4, turnToken: 9 } });
  rec.snap("A running again after the recovery card is cleared");
  r.receive({ t: "recovery", chatId: A, kind: "gone", agentName: "agent-a", agentDisplayName: "Agent A", cwd: "/ws/chat-a" });
  rec.snap("A recovery card pushed again");
  return rec.out;
}

describe("chat view state across chat switches (N-2 characterisation)", () => {
  const cases: [string, boolean][] = [
    ["chat A -> chat B -> child of B -> chat A", true],
    ["chat A -> chat B -> chat A (no child step)", false],
  ];
  const actual: Record<string, Snap[]> = {};
  for (const [title, withChild] of cases) {
    it(`records the same state-visible DOM and frames: ${title}`, function () {
      this.timeout(30000);
      actual[title] = sequence(withChild);
      if (process.env.CHAT_VIEW_GOLDEN === "write") {
        const all = existsSync(GOLDEN) ? JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, Snap[]> : {};
        all[title] = actual[title]!;
        writeFileSync(GOLDEN, `${JSON.stringify(all, null, 1)}\n`);
        return;
      }
      assert.ok(existsSync(GOLDEN), "golden missing; capture it on the pre-refactor code with CHAT_VIEW_GOLDEN=write");
      const expected = (JSON.parse(readFileSync(GOLDEN, "utf8")) as Record<string, Snap[]>)[title];
      assert.ok(expected, `golden has no entry for ${title}`);
      assert.equal(actual[title]!.length, expected.length, "same number of recorded steps");
      for (const [i, snap] of actual[title]!.entries()) {
        const want = expected[i]!;
        assert.equal(snap.step, want.step);
        assert.deepEqual(snap.sent, want.sent, `frames posted in step ${i} (${snap.step})`);
        assert.deepEqual(snap.tree, want.tree, `DOM after step ${i} (${snap.step})`);
      }
    });
  }

  it("the non-default state is actually visible before the switch (the golden is not trivially empty)", () => {
    const snaps = sequence(true);
    const view = (i: number): string => snaps[i]!.tree.join("\n");
    for (const needle of ["Title A", "Run tool", "Pick a level", "first queued", "notes.txt", "Context", "Earlier tool", "Earlier question", "3 background"]) {
      assert.ok(view(1).includes(needle), `step 1 shows ${needle}`);
    }
    assert.ok(snaps[1]!.sent.some(m => m.includes("chat/cancel-turn") && m.includes("\"generation\":3")), "the Stop click carries the captured identity");
    for (const role of ["restart-card", "stalled-card"]) {
      assert.ok(view(2).includes(role), `step 2 shows the ${role}`);
    }
    assert.ok(view(3).includes("recovery-card"), "step 3 shows the recovery card");
    assert.ok(snaps[4]!.sent.some(m => m.includes("chat/option-select")), "the pick is posted");
    assert.ok(view(4).includes("options-panel"), "the options panel is open");
  });
});
