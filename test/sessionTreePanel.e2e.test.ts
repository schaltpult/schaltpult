import assert from "node:assert/strict";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import { permissionRequest, postsLast, textChunk } from "./support/sessionTreeHarness.js";
import { attachFiles, loadHostPanel, startChat, flushTwice, waitForValue, waitUntil } from "./support/panelHostHarness.js";
import { renderer, type Element } from "./support/fakeDom.js";


describe("child navigation e2e (21-03, INSP-01/02, AC-05/07)", () => {

  it("selecting an announced child opens its transcript at ZERO new protocol frames; root draft/anchor/attachments survive the round trip", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "root turn" }); // settles idle
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", textChunk("child work", "cm"));
    // Root UI state to survive: draft, pinned anchor, one attachment chip.
    await h.receive({ command: "chat/draft", chatId, text: "unsent root draft" });
    await h.receive({ command: "chat/anchor", chatId, pinned: true });
    await attachFiles(h, chatId, "notes.txt");
    await waitUntil(() => (postsLast(h.posts,(p) => p.t === "chat-attachments") as { attachments?: unknown[] })?.attachments?.length === 1);
    const rootSnapshot = h.registry.get(chatId)!.chat.snapshot();
    const framesBefore = h.rpcCount();
    // Select the child through the production overview surface.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const view = postsLast(h.posts,(p) => p.t === "view" && p.view === "show-child") as Record<string, unknown>;
    assert.ok(view, "the show-child view message was posted");
    assert.equal(view.chatId, chatId);
    assert.equal(view.childId, childId);
    assert.equal(view.designation, "Subagent · Researcher");
    const crumb = (view.breadcrumb as { label: string; chatId: string }[])[0]!;
    assert.equal(crumb.chatId, chatId, "breadcrumb root link targets the owning root");
    assert.ok(typeof crumb.label === "string" && crumb.label.length > 0, "breadcrumb label is host-computed");
    assert.equal(typeof view.pinnedNotice, "string");
    assert.match(String(view.pinnedNotice), /^This subagent's work is assigned by /);
    assert.equal(view.draft, null);
    assert.equal("availableCommands" in view, false);
    assert.equal("sessionOptions" in view, false);
    assert.equal("autoApprove" in view, false);
    assert.equal("composerHeight" in view, false);
    assert.equal(view.cancelPermitted, true);
    // The child snapshot rides the child node's own rev/items — never the root's.
    const childNodeSnapshot = h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.snapshot();
    const snap = postsLast(h.posts,(p) => p.t === "snapshot") as { chatId: string; rev: number; items: { text?: string }[] };
    assert.equal(snap.rev, childNodeSnapshot.rev);
    assert.ok(snap.items.some((i) => i.text === "child work"), "child transcript displayed");
    // ZERO protocol frames across select → inspect → return (AC-05).
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    assert.equal(h.rpcCount(), framesBefore, "select/inspect/return sent zero ACP RPCs");
    assert.equal(tools.mock.received.cancel.length, 0);
    const back = postsLast(h.posts,(p) => p.t === "view" && p.view === "show-chat") as Record<string, unknown>;
    assert.equal(back.chatId, chatId);
    assert.equal(back.draft, "unsent root draft", "root draft survived the child round trip");
    assert.equal(back.pinned, true, "root scroll pin survived");
    const attachments = postsLast(h.posts,(p) => p.t === "chat-attachments") as { attachments: unknown[] };
    assert.equal(attachments.attachments.length, 1, "attachment chips restored");
    const rootAfter = h.registry.get(chatId)!.chat.snapshot();
    assert.equal(rootAfter.rev, rootSnapshot.rev, "root timeline untouched by child display");
  });

  it("a forged root-shaped send/queue/draft while the child is displayed is inert — no frame, no root state change; the queued prompt survives", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) })); // turn never settles
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "first" }); // running turn
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    await h.receive({ command: "chat/send", chatId, text: "queued while busy" }); // enqueues
    await waitUntil(() => (postsLast(h.posts,(p) => p.t === "queued-prompts") as { count: number }).count === 1);
    tools.mock.announceSubagent("s1", "child-1");
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    const framesBefore = h.rpcCount();
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    assert.ok(postsLast(h.posts,(p) => p.t === "view")?.view === "show-child");
    // Forged root-shaped intents during child display — all die at the validator.
    await h.receive({ command: "chat/send", chatId, text: "forged during child display" });
    await h.receive({ command: "chat/draft", chatId, text: "forged draft" });
    await h.receive({ command: "chat/queue-clear", chatId });
    assert.ok(h.log.some((l) => l.includes("outside the chat view")), "the forged intents were rejected by the view gate");
    assert.equal(h.rpcCount(), framesBefore, "zero protocol frames for the forged batch");
    assert.equal(tools.mock.received.prompt.length, 1, "no second prompt frame");
    // Return to the root: the queued prompt survived the child navigation.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const queued = postsLast(h.posts,(p) => p.t === "queued-prompts") as { count: number; items: { preview: string }[] };
    assert.equal(queued.count, 1);
    assert.equal(queued.items[0]!.preview.includes("queued while busy"), true);
  });

  it("webview reload during child display replays the child view at zero RPCs", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1");
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const framesBefore = h.rpcCount();
    h.reResolve();
    await flushTwice();
    const replayed = postsLast(h.posts,(p) => p.t === "view") as Record<string, unknown>;
    assert.equal(replayed.view, "show-child", "reload replays the child view");
    assert.equal(replayed.childId, childId);
    // The replayed snapshot rides the CHILD node's own rev — the reload
    // replays the displayed child's transcript, never the root's.
    const childNodeSnapshot = h.registry.get(chatId)!.chat.childNodes().find((n) => n.childId === childId)!.snapshot();
    const replayedSnap = postsLast(h.posts, (p) => p.t === "snapshot") as { chatId: string; rev: number };
    assert.equal(replayedSnap.chatId, chatId);
    assert.equal(replayedSnap.rev, childNodeSnapshot.rev, "the replayed snapshot is the child's own");
    assert.equal(h.rpcCount(), framesBefore, "reload replay sends zero RPCs");
  });

  it("an armed restart confirmation is NOT confirmable from the child view — §11 restricted set (21-CR-01)", async () => {
    // A turn that never settles keeps the chat restart-eligible.
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "never settles" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Arm the host-owned confirmation lease from the overview, then open the child.
    h.panel.overviewActions.restartRequest(chatId);
    await flushTwice();
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    assert.equal(
      postsLast(h.posts, (p) => p.t === "view")?.view,
      "show-child",
      "the child view is displayed",
    );
    const framesBefore = h.rpcCount();
    const initsBefore = tools.mock.received.initialize.length;
    // The armed lease dies at the validator: a root-level restart must never
    // be confirmable from the restricted child surface.
    await h.receive({ command: "recovery/restart-confirm", chatId });
    assert.ok(
      h.log.some((l) => l.includes("restart-confirm") && l.includes("outside the chat view")),
      "the restart-confirm intent was rejected while the child was displayed",
    );
    assert.equal(h.rpcCount(), framesBefore, "the rejected confirm sent zero frames");
    assert.equal(tools.mock.received.initialize.length, initsBefore, "no restart fired");
    // Returning to the chat view restores the lease's confirmability.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    await h.receive({ command: "recovery/restart-confirm", chatId });
    await flushTwice();
    await flushTwice();
    assert.equal(
      tools.mock.received.initialize.length,
      initsBefore + 1,
      "the same lease confirms from the chat view",
    );
  });

  it("renderer: the restricted child shell renders the strip and PHYSICALLY omits every forbidden control (INSP-02)", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [
        { label: "Root talk", chatId: "root-1" },
        { label: "Mid agent", chatId: "root-1", childId: "c0" },
      ],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: true, cancelPending: false, historical: false, draft: null,
    });
    const byId = (id: string) => r.document.getElementById(id);
    assert.equal(byId("child-designation")?.textContent, "Subagent · Researcher");
    assert.equal(byId("child-notice")?.textContent, "This subagent's work is assigned by Root talk.");
    assert.ok(byId("child-cancel"), "capability-gated cancel renders");
    assert.ok(byId("timeline"), "timeline region renders");
    // PHYSICAL omission — no disabled ghost chrome (INSP-02).
    for (const id of ["composer-input", "composer-btn", "composer-attach", "queue-preview", "options-opener", "banner-title", "status-bar"]) {
      assert.equal(byId(id), undefined, `${id} must not exist in the child view`);
    }
    // The timeline renders the child snapshot through the shared machinery.
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 1, items: [{ type: "notice", id: "i1", text: "child says hi" }] });
    assert.ok(r.rows().some((row) => row.textContent?.includes("child says hi")), "child item rendered");
    // Breadcrumb links post LOCAL select intents — root and ancestor legs.
    const crumbs = byId("child-breadcrumb")!.children.filter((c) => c.tag === "button");
    crumbs[0]!.click();
    crumbs[1]!.click();
    // vm-realm objects: compare plain clones, never references.
    const plain = (m: Record<string, unknown>) => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
    const selects = r.sent.filter((m) => m.command === "child/select").map(plain);
    assert.deepEqual(selects, [
      { command: "child/select", chatId: "root-1" },
      { command: "child/select", chatId: "root-1", childId: "c0" },
    ]);
    byId("child-cancel")!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "child/cancel-work").map(plain), [
      { command: "child/cancel-work", chatId: "root-1", childId: "c1" },
    ]);
  });

  it("renderer: a foreign-child snapshot never repaints the displayed child", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: false, cancelPending: false, historical: false, draft: null,
    });
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 1, items: [{ type: "notice", id: "own-1", text: "own item" }] });
    const timeline = r.root.querySelector("[data-role=\"timeline\"]");
    const rows = [...r.rows()];
    assert.ok(timeline);
    assert.equal(rows.length, 1, "the displayed child rendered its snapshot");

    // A snapshot for a different child (and the root) must leave the displayed
    // timeline and its row nodes untouched (T-31-08 scoping guard).
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c2", rev: 9, items: [{ type: "notice", id: "foreign-1", text: "not mine" }] });
    r.receive({ t: "snapshot", chatId: "root-1", rev: 9, items: [{ type: "notice", id: "root-1", text: "root item" }] });

    assert.equal(r.root.querySelector("[data-role=\"timeline\"]"), timeline, "[data-role='timeline'] keeps identity");
    assert.deepEqual(r.rows(), rows, "the displayed rows keep identity");
    assert.equal(r.document.getElementById("foreign-1"), undefined, "the foreign child's row never renders");
    assert.equal(r.document.getElementById("root-1"), undefined, "a root snapshot never re-shells the child");
  });

  it("renderer: root-owned recovery/restart/stalled cards never render in the child view — snapshot replay and live pushes are inert there (21-CR-01)", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root talk", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root talk.",
      cancelPermitted: false, cancelPending: false, historical: false, draft: null,
    });
    // A snapshot replay into the child timeline must not re-render the
    // root-owned cards (the §11 restricted-set breach surface).
    r.receive({ t: "snapshot", chatId: "root-1", childId: "c1", rev: 2, items: [] });
    assert.equal(r.root.querySelector("[data-role=recovery-card]"), undefined, "no recovery card in the child timeline");
    assert.equal(r.root.querySelector("[data-role=restart-card]"), undefined, "no restart confirmation in the child timeline");
    assert.equal(r.root.querySelector("[data-role=stalled-card]"), undefined, "no stalled warning in the child timeline");
    // Live host pushes of the same card states are inert in the child view.
    r.receive({ t: "turn", chatId: "root-1", phase: "running", ready: true, stateWord: null });
    r.receive({ t: "recovery", chatId: "root-1", kind: "restore-failed", agentName: "a", agentDisplayName: "A", cwd: "/ws" });
    r.receive({ t: "restart", chatId: "root-1", confirmRestart: true, agentName: "a", agentDisplayName: "A", cwd: "/ws" });
    r.receive({ t: "turn-health", chatId: "root-1", health: { thresholdSeconds: 60, secondsSinceProgress: 90 } });
    assert.equal(r.root.querySelector("[data-role=recovery-card]"), undefined, "live recovery push renders nothing here");
    assert.equal(r.root.querySelector("[data-role=restart-card]"), undefined, "live restart push renders nothing here");
    assert.equal(r.root.querySelector("[data-role=stalled-card]"), undefined, "live health push renders nothing here");
  });

  it("cancel from the child header strip rides the panel dispatch: exactly one session/cancel, then the Cancelling… overlay clears on the authoritative idle", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) })); // turn never settles
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "root turn" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", {
      title: "Researcher",
      state: { state: "running" },
      capabilities: { cancel: {} },
    });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const cancelBaseline = h.posts.length;
    // Cancel from the child strip — through the SAME validated panel intent
    // the renderer's child-cancel button posts (child/cancel-work).
    await h.receive({ command: "child/cancel-work", chatId, childId });
    await waitForValue(() => (tools.mock.received.cancel.length === 1 ? tools.mock.received.cancel[0] : undefined));
    assert.deepEqual(tools.mock.received.cancel, [{ sessionId: "child-1" }], "child sessionId on the root connection");
    // 31-02: the Cancelling… overlay follows as a diffed child-facts patch —
    // the view is never re-presented for a strip change.
    await waitForValue(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; cancelPending?: boolean } | undefined;
      return f?.childId === childId && f.cancelPending === true ? f : undefined;
    });
    // Duplicate dispatch while pending is inert — still exactly one cancel.
    await h.receive({ command: "child/cancel-work", chatId, childId });
    // The authoritative cancelled idle clears the pending flag (exactly once).
    tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "cancelled" } });
    await waitForValue(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; cancelPending?: boolean } | undefined;
      return f?.childId === childId && f.cancelPending === false ? f : undefined;
    });
    assert.equal(tools.mock.received.cancel.length, 1, "exactly one session/cancel");
    // 31-04 (POST-01): the blocked/cleared pair is a strip patch, never a re-shell.
    const cancelSlice = h.posts.slice(cancelBaseline);
    assert.equal(cancelSlice.filter((p) => p.t === "view" && p.view === "show-child").length, 0,
      "a cancel intent re-presents no child view");
    assert.equal(cancelSlice.filter((p) => p.t === "snapshot" && p.childId !== undefined).length, 0,
      "a cancel intent re-posts no child snapshot");
  });
});

// --- child view interactions + usage e2e (21-04, INSP-02, SUB-13) ------------

describe("child view interactions + usage e2e (21-04, INSP-02, SUB-13)", () => {

  it("a child's pending permission renders its card in the child view ONLY — the root view never shows it", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Display the child FIRST, then the request arrives — the child view card
    // set re-pushes through the interactions change seam.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    void tools.mock.requestPermission(permissionRequest("child-1", "ct", "Run ct"));
    await waitForValue(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { childId?: string }[] } | undefined;
      return p?.interactions?.some((c) => c.childId === childId) ? p : undefined;
    });
    const childPush = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { childId?: string; interactionId: string }[]; autoApprove?: boolean };
    assert.equal(childPush.interactions!.length, 1, "exactly the child's card");
    assert.equal(childPush.interactions![0]!.childId, childId, "the DTO carries the frozen childId");
    assert.equal(childPush.autoApprove, false, "no auto-approve control in the child view");
    const childInteractionId = childPush.interactions![0]!.interactionId;
    // Return to the root: the SAME request must NOT appear as a root card.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const rootPush = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: unknown[] };
    assert.equal(rootPush.interactions!.length, 0, "the root view never shows the child's card");
    // And the child card set rides the child re-selection tail.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const back = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { interactionId: string }[] };
    assert.equal(back.interactions![0]!.interactionId, childInteractionId, "the child tail replays its own card");
  });

  it("answering a child card from the child view resolves EXACTLY ONCE through the transport; a forged owner answer is inert", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    tools.mock.announceSubagent("s1", "child-2", { title: "Sibling" });
    await waitForValue(() => {
      const ids = h.panel.overview.childIdsByChat()[chatId];
      return ids !== undefined && ids.length === 2 ? ids : undefined;
    });
    const childId = h.panel.overview.childIdsByChat()[chatId]![0]!;
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    const answered = tools.mock.requestPermission(permissionRequest("child-1", "ct", "Run ct"));
    await waitForValue(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: { interactionId: string }[] } | undefined;
      return p?.interactions?.length === 1 ? p : undefined;
    });
    const interactionId = (postsLast(h.posts, (m) => m.t === "interactions") as { interactions: { interactionId: string }[] }).interactions[0]!.interactionId;
    // A forged answer naming the SIBLING owner dies at the validator — the
    // request stays pending, zero frames.
    await h.receive({ command: "chat/permission-answer", chatId, childId: "c2", interactionId, optionId: "allow" });
    assert.ok(h.log.some((l) => l.includes("does not own")), "forged owner answer rejected at the frozen-owner gate");
    assert.equal(tools.mock.received.cancel.length, 0);
    // The genuine child-targeted answer resolves exactly once; the agent
    // receives it; a duplicate resolve is inert.
    await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId, optionId: "deny" });
    assert.deepEqual(await answered, { outcome: { outcome: "selected", optionId: "deny" } }, "the agent received exactly the user's answer");
    await h.receive({ command: "chat/permission-answer", chatId, childId, interactionId, optionId: "allow" });
    const chat = h.registry.get(chatId)!.chat;
    assert.equal(chat.pendingInteractions().length, 0, "the duplicate answer settled nothing new");
    await waitForValue(() => {
      const p = postsLast(h.posts, (m) => m.t === "interactions") as { interactions?: unknown[] } | undefined;
      return p?.interactions?.length === 0 ? p : undefined;
    });
  });

  it("tool/file actions on the child's own items ride the existing gates from the child view", async () => {
    const h = loadHostPanel(undefined, undefined, {
      openLocation: async () => {},
      copyText: async () => {},
    });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    tools.mock.sendChildUpdate("child-1", {
      sessionUpdate: "tool_call",
      toolCallId: "ct-1",
      title: "Edit file",
      kind: "edit",
      status: "in_progress",
      locations: [{ path: "/w/a.ts", line: 2 }],
      rawInput: { path: "/w/a.ts" },
    });
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    // The supported open-location over the child item validates and runs.
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "ct-1", locationIndex: 0 });
    assert.ok(h.log.every((l) => !l.startsWith(PANEL_LOG_PREFIX.rejectedIntent)), "the child-item open-location validated");
    // Out-of-range index dies at the same gate — nothing opens.
    await h.receive({ command: "tool/open-location", chatId, toolCallId: "ct-1", locationIndex: 9 });
    assert.ok(h.log.some((l) => l.includes("location index is out of range")), "the gate matrix applies unchanged to child items");
  });

  it("the child view renders its OWN usage and effective directories — independent of the root, read-only (SUB-13)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    // The child reports its OWN usage (SUB-13: independent, never summed).
    tools.mock.sendChildUpdate("child-1", { sessionUpdate: "usage_update", used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } });
    // 31-02: live usage is a strip fact — it arrives as a child-facts patch,
    // never a re-presented view.
    await waitForValue(() => {
      const f = postsLast(h.posts, (p) => p.t === "child-facts") as { childId?: string; usage?: { used: number } } | undefined;
      return f?.childId === childId && f.usage?.used === 7 ? f : undefined;
    });
    const facts = postsLast(h.posts, (p) => p.t === "child-facts") as
      { usage: { used: number; size: number; cost?: { amount: number } } | null; usageHistorical: boolean; dirs: { cwd?: string; additionalDirectories?: string[] } };
    assert.deepEqual(facts.usage, { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } }, "the child's own usage record rides the child-facts patch");
    assert.equal(facts.usageHistorical, false);
    assert.equal(facts.dirs.cwd, h.registry.get(chatId)!.cwd, "the child's effective cwd (inherited) — never the root's usage record");
    // The root's usage stays its own on the root view (independence both ways).
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    const rootView = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-chat") as { usage?: unknown };
    assert.ok(rootView.usage === null || rootView.usage === undefined, "the root usage is never the child's record");
  });

  it("renderer: the child view renders cards, the owner label and the read-only usage/context footer; no auto-approve control", () => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-child", chatId: "root-1", childId: "c1", cwd: "/ws",
      designation: "Subagent · Researcher",
      breadcrumb: [{ label: "Root", chatId: "root-1" }],
      pinnedNotice: "This subagent's work is assigned by Root.",
      cancelPermitted: true, cancelPending: false, historical: false,
      usage: { used: 7, size: 9, cost: { amount: 0.3, currency: "USD" } },
      usageHistorical: false,
      dirs: { cwd: "/ws", additionalDirectories: ["/extra"] },
      draft: null,
    });
    const byId = (id: string) => r.document.getElementById(id);
    assert.ok(byId("interaction-slot"), "the interaction slot renders in the child view");
    assert.ok(byId("child-usage"), "the usage footer line renders");
    assert.equal(byId("child-usage")?.textContent, "Context 7/9 (78%) · $0.3");
    assert.equal(byId("child-dirs")?.textContent, "/ws (+1 directory)");
    // The forbidden root controls stay physically omitted.
    for (const id of ["composer-input", "options-opener", "status-bar"]) {
      assert.equal(byId(id), undefined, `${id} must not exist in the child view`);
    }
    // A child-owned permission card renders through the shared machinery —
    // its answer posts child-targeted, and no auto-approve control exists.
    r.receive({
      t: "interactions", chatId: "root-1", autoApprove: false,
      interactions: [{
        kind: "permission", childId: "c1", interactionId: "pi-1", title: "Run command",
        rawInput: "{}", locations: [{ path: "/w/a.ts", line: 3 }],
        options: [
          { optionId: "allow", name: "Allow", kind: "allow_once" },
          { optionId: "deny", name: "Deny", kind: "reject_once" },
        ],
      }],
      settled: [], settledElicitations: [],
    });
    const plain = (m: Record<string, unknown>) => JSON.parse(JSON.stringify(m)) as Record<string, unknown>;
    const all = function* walk(el: Element): Generator<Element, void, void> {
      for (const child of el.children) {
        yield child;
        yield* walk(child);
      }
    };
    const deny = [...all(r.root)].find((el) => el.tag === "button" && el.textContent === "Deny");
    assert.ok(deny, "the child card's answer buttons render in the child view");
    deny!.click();
    assert.deepEqual(r.sent.filter((m) => m.command === "chat/permission-answer").map(plain), [
      { command: "chat/permission-answer", chatId: "root-1", childId: "c1", interactionId: "pi-1", optionId: "deny" },
    ], "the answer is child-targeted at the frozen owner");
    assert.ok(!r.sent.some((m) => m.command === "chat/auto-approve-toggle"), "no auto-approve control in the child view");
  });
});

// --- attention surfacing e2e (21-05, ATTN-04/05, INSP-04) ---------------------

describe("attention surfacing e2e (21-05, ATTN-04/05, INSP-04)", () => {

  it("Find conversation lists known children with ancestor context; picking one opens the child at ZERO RPCs", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" } });
    await waitUntil(() => (h.panel.overview.childIdsByChat()[chatId] ?? []).length === 1);
    tools.mock.announceSubagent("child-1", "grandchild-1", { title: "Deep", state: { state: "running" } });
    // The child-change debounce coalesces the tree facts into one publish; the
    // snapshot read must see both rows stable before the picker lists them.
    await waitUntil(() => (h.panel.overview.snapshot().cards[0]?.children?.length ?? 0) === 2);
    await flushTwice();
    const framesBefore = h.rpcCount();
    // First pick: read the listing (no pick yet — the harness resolves immediately
    // with the CURRENT picked value, so a listing pass picks nothing).
    await h.panel.commands.switchChat();
    const items = h.quickPicks.at(-1) as { label: string; detail: string; chatId: string; childId?: string }[];
    assert.equal(items.length, 3, "root + two children");
    const root = items.find((i) => i.childId === undefined)!;
    const child = items.find((i) => i.childId !== undefined && i.label === "Researcher")!;
    const grandchild = items.find((i) => i.childId !== undefined && i.label === "Deep")!;
    assert.ok(root, "the root still lists");
    assert.equal(child.chatId, chatId, "the root chatId owns the child items");
    assert.equal(child.childId, h.panel.overview.childIdsByChat()[chatId]![0], "the child item targets its childId");
    assert.ok(grandchild.detail.includes("›"), `child detail carries ancestor context: ${grandchild.detail}`);
    assert.ok(grandchild.detail.includes("Researcher"), "grandchild detail names its parent");
    // Second pick: choose the grandchild — reveal + open at zero protocol frames.
    picked = grandchild;
    await h.panel.commands.switchChat();
    await flushTwice();
    const view = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-child") as { childId?: string } | undefined;
    assert.ok(view, "the child view opened");
    assert.equal(view!.childId, grandchild.childId, "the PICKED child opened (its own childId, not its parent)");
    assert.equal(h.rpcCount(), framesBefore, "the Find pick sends zero ACP RPCs");
  });

  it("a stale Find pick (child id no longer announced) is inert — no view change, zero frames", async () => {
    let picked: unknown;
    const h = loadHostPanel(undefined, undefined, { pickResult: () => picked });
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    await waitUntil(() => h.panel.overview.childIdsByChat()[chatId]?.length === 1);
    await h.panel.commands.switchChat();
    const items = h.quickPicks.at(-1) as { childId?: string }[];
    const childItem = items.find((i) => i.childId !== undefined)!;
    // An idle child stays a real (historical) row; membership is only lost
    // when the row leaves the announced tree. The stale payload names such a
    // child id.
    tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "endTurn" } });
    await flushTwice();
    const framesBefore = h.rpcCount();
    const viewsBefore = h.posts.filter((p) => p.t === "view").length;
    picked = { chatId, childId: `${childItem.childId}-retired` };
    // Second pass: actually dispatch the stale pick (the first pass only
    // listed the children) — the unannounced child must be inert here.
    await h.panel.commands.switchChat();
    await flushTwice();
    assert.equal(h.rpcCount(), framesBefore, "a stale pick sends zero frames");
    assert.equal(h.posts.filter((p) => p.t === "view").length, viewsBefore, "a stale pick presents nothing");
  });

  it("next-input with ONLY a descendant pending opens the child transcript (ATTN-05 wiring)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // A child-owned pending permission — the ROOT stays idle with no own cards.
    void tools.mock.requestPermission({
      sessionId: "child-1",
      toolCall: { toolCallId: "ct", title: "Run ct" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" as const },
        { optionId: "deny", name: "Deny", kind: "reject_once" as const },
      ],
    });
    await waitForValue(() => {
      const row = h.panel.overview.snapshot().cards[0]?.children?.find((c) => c.childId === childId);
      return row?.needsInput === true ? row : undefined;
    });
    const framesBefore = h.rpcCount();
    h.panel.overviewActions.nextInput();
    await flushTwice();
    const view = postsLast(h.posts, (p) => p.t === "view" && p.view === "show-child") as { childId?: string } | undefined;
    assert.ok(view, "next-input opened a child transcript");
    assert.equal(view!.childId, childId, "the DESCENDANT-owned request was reached");
    assert.equal(h.rpcCount(), framesBefore, "next-input sends zero RPCs");
  });

  it("a child change while the child is NOT displayed flags its unread; displaying it clears (ATTN-04 e2e)", async () => {
    const h = loadHostPanel();
    const chatId = await startChat(h);
    const tools = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "hi" });
    await waitUntil(() => tools.mock.received.prompt.length === 1);
    await flushTwice(); // settle the turn before announcing (a generation retire mid-announcement drops tree facts)
    tools.mock.announceSubagent("s1", "child-1", { title: "Researcher" });
    const childId = await waitForValue(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
    // Root displayed — the child's change flags it unread (row dot + summary).
    tools.mock.sendChildUpdate("child-1", textChunk("unseen child work", "am"));
    await waitForValue(() => {
      const row = h.panel.overview.snapshot().cards[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === true ? row : undefined;
    });
    const summary = h.panel.overview.snapshot().cards[0]?.descendantSummary;
    assert.equal(summary, "1 with new activity", "the parent card summarizes descendant unread");
    // Display the child — the strict predicate clears it.
    h.panel.overview.activateChild(chatId, childId);
    await flushTwice();
    await waitForValue(() => {
      const row = h.panel.overview.snapshot().cards[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === false ? row : undefined;
    });
    const after = h.panel.overview.snapshot().cards[0]?.descendantSummary;
    assert.equal(after, undefined, "the summary row collapsed");
    // Return to the ROOT view first — a change on the DISPLAYED child never
    // re-flags; from the root view the child's next change flags again.
    h.panel.activateChat(chatId, "overview");
    await flushTwice();
    tools.mock.sendChildUpdate("child-1", textChunk("more unseen work", "am"));
    await waitForValue(() => {
      const row = h.panel.overview.snapshot().cards[0]?.children?.find((c) => c.childId === childId);
      return row?.unread === true ? row : undefined;
    });
    await flushTwice();
    const rowAfterRootView = h.panel.overview.snapshot().cards[0]?.children?.find((c) => c.childId === childId);
    assert.equal(rowAfterRootView?.unread, true, "viewing the root NEVER clears child unread (ATTN-04)");
  });
});
