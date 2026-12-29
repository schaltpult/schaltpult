// 13-03 full renderer suite: boots the COMPILED agents bundle via the shared
// fakeDom harness (never a private stub — AGENTS.md mandate) and pins the
// renderer-side AV-03..AV-15 truths. No fixture spawns a child process, so
// the suite holds no leaked handles and exits on its own.

import { deletionQuestions } from "../src/presentation/sessionDeletionCopy.js";
import assert from "node:assert/strict";
import { agentsRenderer, Element, textOf } from "./support/fakeDom.js";
import type { AgentsRowConfirm, AgentsRowView } from "../src/agentsView/contract.js";
import { projectAgentsSnapshot } from "../src/agentsView/projection.js";
import type { SessionTreeState } from "../src/sessionTree/model.js";
import {
  agentsSnapshotAt as snapshotOf,
  agentRow as agentRowFixture,
  hintRow as hintRowFixture,
  intentsSent,
  liveSessionRow as liveSessionRowFixture,
  loadMoreRow as loadMoreRowFixture,
  localSessionRow as localSessionRowFixture,
  rowById,
} from "./support/agentsViewFixtures.js";

const agentRow: AgentsRowView = agentRowFixture();
const liveSessionRow: AgentsRowView = liveSessionRowFixture();
const localSessionRow: AgentsRowView = localSessionRowFixture();
const hintRow: AgentsRowView = hintRowFixture();
const loadMoreRow: AgentsRowView = loadMoreRowFixture();
const collapsedAgentRow: AgentsRowView = {
  id: "agent:gemma", type: "agent", level: 1, label: "Gemma",
  expanded: false, agentName: "gemma",
};
// 57-03 Task 1: the browser projection's inert row, polite status and inline
// consent block, driven through the real projection and the shared harness.
describe("agentsViewRenderer browser states (57-03)", () => {
  const CWD = "/ws/project";
  const localRowId = `session:demo-agent:${CWD}:local-1`;
  const consentRowId = "agent:demo-agent:consent";
  const consentConfirm: AgentsRowConfirm = {
    kind: "consent",
    prompt: "Allow this agent to list its saved sessions?",
    facts: [
      { label: "Runs", value: "demo-agent --serve", mono: true },
      { label: "Working directory", value: CWD, mono: true },
    ],
    notes: ["Only this agent definition is trusted for this folder."],
    confirmLabel: "Grant discovery access",
    cancelLabel: "Cancel grant",
    revision: "rev-1",
  };

  function browserRows(): readonly AgentsRowView[] {
    const state: SessionTreeState = {
      agents: [{ name: "demo-agent", displayName: "Demo Agent", executable: "demo-agent" }],
      historyCwd: CWD,
      // sessionList known, no reopen capability: the saved row is inert.
      capabilities: { "demo-agent": { sessionList: true, loadSession: false, sessionResume: false } as never },
      entries: [{
        agentName: "demo-agent", cwd: CWD, sessionId: "local-1",
        title: undefined, firstPrompt: undefined, createdAt: 1, lastActiveAt: 1,
      }],
      openSessions: [],
      consented: {},
      listings: {},
      refreshing: {},
      now: 1,
      browser: true,
    };
    return projectAgentsSnapshot({
      state,
      expandedAgents: new Set(["demo-agent"]),
      focusedRowId: null,
      annotations: {
        [consentRowId]: { confirm: consentConfirm },
        [localRowId]: { status: { tone: "error", text: "Copy failed." } },
      },
    }).rows;
  }

  it("an inert row, a polite status and an inline consent block render from the browser projection", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, browserRows()) });
    const inert = rowById(view.root, localRowId);
    assert.equal(inert.getAttribute("aria-disabled"), "true");
    assert.equal(intentsSent(view, "agents/open-session").length, 0);

    inert.dispatch("click");
    inert.dispatch("keydown", { key: "Enter" });
    inert.dispatch("keydown", { key: " " });
    assert.deepEqual(intentsSent(view, "agents/open-session"), [], "an inert row never activates");

    const status = inert.querySelector(".row-status")!;
    assert.equal(status.getAttribute("role"), "status");
    assert.equal(status.dataset.tone, "error");
    assert.equal(status.textContent, "Copy failed.");

    const consent = rowById(view.root, consentRowId);
    const before = view.sent.length;
    consent.dispatch("click");
    assert.equal(view.sent.length, before, "opening the consent block sends nothing");
    let block = consent.querySelector(".agents-inline")!;
    assert.equal(block.dataset.kind, "consent");
    assert.match(textOf(block), /Allow this agent to list its saved sessions\?/);
    assert.match(textOf(block), /demo-agent --serve/);
    assert.match(textOf(block), new RegExp(CWD.replace(/\//g, "\\/")));
    assert.match(textOf(block), /Only this agent definition is trusted for this folder\./);
    assert.equal(block.querySelector(".agents-inline-action")!.textContent, "Grant discovery access");
    assert.equal(block.querySelector(".agents-inline-cancel")!.textContent, "Cancel grant");
    assert.equal(view.document.activeElement, block, "focus enters the block");

    block.dispatch("keydown", { key: "Escape" });
    assert.ok(consent.querySelector(".agents-inline")!.hasAttribute("hidden"), "Escape closes the block");
    assert.equal(view.document.activeElement, consent, "focus returns to the consent row");

    consent.dispatch("click");
    block = consent.querySelector(".agents-inline")!;
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-1" },
    ]);
    assert.equal(intentsSent(view, "agents/consent").length, 1, "exactly one consent intent per confirm activation");
  });
});

// 57 review WR-03/WR-04: the consent a user grants is the agent definition they read, and
// DOM ids stay valid for aria-labelledby whatever the row identity contains.
describe("agentsViewRenderer consent revision and label ids (57 WR-03/WR-04)", () => {
  const consentRow: AgentsRowView = {
    id: "agent:demo-agent:consent", type: "hint", level: 2,
    label: "Grant access…", commandHint: "schaltpult.grantAgentAccess", agentName: "demo-agent",
  };
  const confirmFor = (revision: string, runs: string): AgentsRowConfirm => ({
    kind: "consent",
    prompt: "Allow this agent to list its saved sessions?",
    facts: [{ label: "Runs", value: runs, mono: true }],
    notes: [],
    confirmLabel: "Grant discovery access",
    cancelLabel: "Cancel grant",
    revision,
  });
  const demoAgentRow: AgentsRowView = {
    id: "agent:demo-agent", type: "agent", level: 1, label: "Demo Agent", expanded: true, agentName: "demo-agent",
  };
  const withConfirm = (confirm: AgentsRowConfirm): AgentsRowView => ({ ...consentRow, confirm });

  it("WR-03: an agent definition change under an open consent block closes it, and only a fresh open grants the new revision", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    const consent = rowById(view.root, consentRow.id);
    consent.dispatch("click");
    let block = consent.querySelector(".agents-inline")!;
    assert.ok(!block.hasAttribute("hidden"), "the user opened the block and is reading rev-1");

    // The effective agent definition changes under the open block.
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(block.hasAttribute("hidden"), "a changed agentDefinition forces a re-review: the block is closed");
    assert.deepEqual(intentsSent(view, "agents/consent"), [], "nothing was granted for a command the user never read");

    // The user re-opens, reads the new command and grants it.
    rowById(view.root, consentRow.id).dispatch("click");
    block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.match(textOf(block), /--other-flag/);
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-2" },
    ]);
  });

  it("iteration-2 WR-02: a pushed agent definition change closes the block without stealing focus that was elsewhere", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    rowById(view.root, consentRow.id).dispatch("click");
    // The user moved on to another control (the chat composer, say) while the
    // block was open.
    const composer = new Element("textarea");
    view.document.activeElement = composer;
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    const block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(block.hasAttribute("hidden"), "the superseded block still closes");
    assert.equal(view.document.activeElement, composer, "a background snapshot does not pull focus into the Agents row");
  });

  it("iteration-2 WR-02: a pushed agent definition change keeps focus on the row when it was inside the closing block", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    const consent = rowById(view.root, consentRow.id);
    consent.dispatch("click");
    assert.equal(view.document.activeElement, consent.querySelector(".agents-inline"), "focus entered the block");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, withConfirm(confirmFor("rev-2", "demo-agent --other-flag"))]) });
    assert.equal(
      view.document.activeElement,
      rowById(view.root, consentRow.id),
      "focus that was inside the vanishing block returns to its row instead of being lost",
    );
  });

  it("WR-03: an unchanged revision keeps the block open and grants the revision the user opened", () => {
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, withConfirm(confirmFor("rev-1", "demo-agent --serve"))]) });
    rowById(view.root, consentRow.id).dispatch("click");
    view.receive({ t: "agents", snapshot: snapshotOf(2, [demoAgentRow, { ...withConfirm(confirmFor("rev-1", "demo-agent --serve")), label: "Grant access… (renamed)" }]) });
    const block = rowById(view.root, consentRow.id).querySelector(".agents-inline")!;
    assert.ok(!block.hasAttribute("hidden"), "an unrelated patch leaves the open block alone");
    block.querySelector(".agents-inline-action")!.dispatch("click");
    assert.deepEqual(intentsSent(view, "agents/consent"), [
      { command: "agents/consent", agentName: "demo-agent", revision: "rev-1" },
    ]);
  });

  it("WR-04: a row identity containing whitespace still yields a whitespace-free, unique, resolvable label id", () => {
    const spaced: AgentsRowView = {
      id: "session:demo-agent:/home/me/My Project:s 1", type: "session", level: 2,
      label: "Fix build", source: "local",
      agentName: "demo-agent", cwd: "/home/me/My Project", sessionId: "s 1",
      confirm: {
        kind: "forget", prompt: "Forget it?", facts: [], notes: [],
        confirmLabel: "Forget session", cancelLabel: "Keep session", revision: "r",
      },
    };
    const other: AgentsRowView = { ...spaced, id: "session:demo-agent:/home/me/My Project:s 2", sessionId: "s 2" };
    const view = agentsRenderer();
    view.receive({ t: "agents", snapshot: snapshotOf(1, [demoAgentRow, spaced, other]) });
    const labelIds = [spaced, other].map(row => rowById(view.root, row.id).querySelector(".row-label")!.id);
    for (const id of labelIds) assert.match(id, /^\S+$/, "no whitespace in a DOM id");
    assert.notEqual(labelIds[0], labelIds[1], "ids are unique per row");
    rowById(view.root, spaced.id).dispatch("contextmenu");
    const menuItem = rowById(view.root, spaced.id).querySelectorAll(".row-menu-item")
      .find(item => item.textContent === "Forget Session");
    assert.ok(menuItem, "the local row offers Forget");
    menuItem.dispatch("click");
    const block = rowById(view.root, spaced.id).querySelector(".agents-inline")!;
    assert.equal(block.getAttribute("aria-labelledby"), labelIds[0], "the group is labelled by its row's label id");
  });
});
