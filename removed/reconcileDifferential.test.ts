// 6C differential harness: drives the real compiled Agents and Overview
// components with seeded random snapshot/interaction sequences and compares
// every observable renderer fact: DOM + creation identity, activeElement,
// attributes, and emitted intents.
//
// Two modes:
// - default: replays the frozen golden recorded from the pre-6C code
//   (test/fixtures/reconcileGolden.json) against the current components.
// - RECONCILE_OLD_DIR=<dir>: live old-vs-new differential (scratch evidence).
//   RECONCILE_GOLDEN=record together with RECONCILE_OLD_DIR records the golden
//   from the old harness.
//
// The committed default never reads the scratch old copies.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import type {
  AgentsPermittedAction,
  AgentsRowConfirm,
  AgentsRowView,
  AgentsSnapshot,
} from "../src/agentsView/contract.js";
import type {
  CardConfirmation,
  CardSummary,
  ChildRowSummary,
  OverviewPermittedAction,
  OverviewSelection,
  OverviewSnapshot,
  CardPrimaryState,
} from "../src/agentOverview/contract.js";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";

// ---------------------------------------------------------------------------
// Frozen clock: formatActivityTime() reads Date.now(); both compared harnesses
// must see the same millisecond. The override is scoped to the VM context, so
// parallel mocha jobs are unaffected.
// ---------------------------------------------------------------------------
const FIXED_NOW = 1_760_000_000_000;
class FixedDate extends Date {
  static now(): number { return FIXED_NOW; }
}

interface View {
  root: Element;
  update(snapshot: unknown): void;
  dispose(): void;
}

interface Harness {
  kind: ComponentKind;
  root: Element;
  doc: { activeElement: Element | null };
  sent: Array<{ command: string; args: unknown[] }>;
  begin(): View;
  end(): void;
  idOf(el: Element): number;
}

type ComponentKind = "agents" | "overview";

interface DocumentStub {
  createElement(tag: string): Element;
  createElementNS(ns: string, tag: string): Element;
  createTextNode(text: string): Element;
}

function createHarness(kind: ComponentKind, dir: string): Harness {
  const ctx = minimalContext();
  const ids = new WeakMap<Element, number>();
  let nextId = 0;
  ids.set(ctx.root, ++nextId); // harness mount root (stable, never rebuilt)
  const documentStub = ctx.context.document as DocumentStub;
  const createElement = documentStub.createElement.bind(documentStub);
  const createElementNS = documentStub.createElementNS.bind(documentStub);
  const createTextNode = documentStub.createTextNode.bind(documentStub);
  documentStub.createElement = (tag) => {
    const el = createElement(tag);
    ids.set(el, ++nextId);
    return el;
  };
  documentStub.createElementNS = (ns, tag) => {
    const el = createElementNS(ns, tag);
    ids.set(el, ++nextId);
    return el;
  };
  documentStub.createTextNode = (text) => {
    const el = createTextNode(text);
    ids.set(el, ++nextId);
    return el;
  };

  const sent: Array<{ command: string; args: unknown[] }> = [];
  const module = loadWebviewModule(
    { ...ctx.context, Date: FixedDate },
    join(dir, kind === "agents" ? "agentsComponent.js" : "overviewComponent.js"),
  );
  const factory = module[kind === "agents" ? "createAgentsView" : "createOverview"] as
    (opts: { intents: unknown }) => View;
  let view: View | undefined;

  return {
    kind,
    root: ctx.root,
    doc: ctx.document,
    sent,
    begin(): View {
      assert.equal(view, undefined, "previous view disposed");
      const intents = kind === "agents" ? agentsIntents(sent) : overviewIntents(sent);
      view = factory({ intents });
      ctx.root.appendChild(view.root);
      return view;
    },
    end(): void {
      view?.dispose();
      view = undefined;
      ctx.document.activeElement = null;
      sent.length = 0;
    },
    idOf(el: Element): number {
      const id = ids.get(el);
      assert.ok(id !== undefined, "tracked element has a creation id");
      return id;
    },
  };
}

function agentsIntents(sent: Harness["sent"]): Record<string, (...args: unknown[]) => void> {
  const add = (command: string, ...args: unknown[]): void => { sent.push({ command, args }); };
  return {
    ready: () => add("agents/ready"),
    toggleExpand: (agentName) => add("agents/toggle-expand", agentName),
    refresh: (agentName) => add("agents/refresh", agentName),
    chooseFolder: () => add("agents/choose-folder"),
    edit: (agentName) => add("agents/edit", agentName),
    remove: (agentName) => add("agents/remove", agentName),
    copySessionId: (sessionId, agentName, cwd) => add("agents/copy-session-id", sessionId, agentName, cwd),
    forgetSession: (sessionId, agentName, cwd) => add("agents/forget-session", sessionId, agentName, cwd),
    loadMore: (agentName) => add("agents/load-more", agentName),
    openSession: (agentName, cwd, sessionId) => add("agents/open-session", agentName, cwd, sessionId),
    consent: (agentName, revision) => add("agents/consent", agentName, revision),
    authenticate: (agentName, methodId) => add("agents/authenticate", agentName, methodId),
    retry: (agentName) => add("agents/retry", agentName),
    chooseFolderHint: (agentName) => add("agents/choose-folder-hint", agentName),
  };
}

function overviewIntents(sent: Harness["sent"]): Record<string, (...args: unknown[]) => void> {
  const add = (command: string, ...args: unknown[]): void => { sent.push({ command, args }); };
  return {
    ready: () => add("overview/ready"),
    localUi: (open) => add("overview/local-ui", open),
    activate: (chatId) => add("overview/activate", chatId),
    find: () => add("overview/find"),
    start: (chatId) => add("overview/start", chatId),
    nextInput: (chatId) => add("overview/next-input", chatId),
    rename: (chatId, title) => add("overview/rename", chatId, title),
    cancelTurn: (chatId) => add("overview/cancel-turn", chatId),
    restartRequest: (chatId) => add("overview/restart-request", chatId),
    closeRequest: (chatId) => add("overview/close-request", chatId),
    closeConfirm: (chatId) => add("overview/close-confirm", chatId),
    closeCancel: (chatId) => add("overview/close-cancel", chatId),
    selectChild: (chatId, childId) => add("overview/select-child", chatId, childId),
    toggleExpand: (chatId, childId) => add("overview/toggle-expand", chatId, childId),
    toggleIdleGroup: (chatId, childId) => add("overview/toggle-idle-group", chatId, childId),
    cancelChild: (chatId, childId) => add("overview/child-cancel", chatId, childId),
    dismissHealth: (chatId, generation, turnToken) => add("overview/dismiss-health", chatId, generation, turnToken),
  };
}

// ---------------------------------------------------------------------------
// Serialisation: every element carries its creation id; attributes, dataset,
// IDL properties and inline styles are included. Long constant SVG markup is
// hashed to keep the golden file reviewable.
// ---------------------------------------------------------------------------
interface StepRecord {
  dom: string;
  active: { id: number; connected: boolean } | null;
  intents: Array<{ command: string; args: unknown[] }>;
}

function sortedRecord(record: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function tree(h: Harness, el: Element): unknown {
  const html = el.innerHTML.length > 64
    ? `#${createHash("sha1").update(el.innerHTML).digest("hex").slice(0, 16)}`
    : el.innerHTML;
  return {
    c: h.idOf(el),
    tag: el.tag,
    id: el.id,
    cls: el.className,
    text: el.textContent,
    html,
    attrs: sortedRecord(el.attrs),
    data: sortedRecord(el.dataset),
    props: {
      title: el.title,
      placeholder: el.placeholder,
      checked: el.checked,
      selected: el.selected,
      disabled: el.disabled,
      readOnly: el.readOnly,
      hidden: el.hidden,
      value: el.value,
    },
    style: sortedRecord(el.style as Record<string, string>),
    children: el.children.map((child) => tree(h, child)),
  };
}

function recordOf(h: Harness): StepRecord {
  const active = h.doc.activeElement;
  const intents = h.sent.splice(0, h.sent.length);
  return {
    dom: JSON.stringify(tree(h, h.root)),
    active: active === null ? null : { id: h.idOf(active), connected: active.isConnected },
    intents: JSON.parse(JSON.stringify(intents)) as StepRecord["intents"],
  };
}

// ---------------------------------------------------------------------------
// Deterministic PRNG + helpers.
// ---------------------------------------------------------------------------
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rnd: () => number, values: readonly T[]): T {
  assert.ok(values.length > 0, "pick from a non-empty list");
  return values[Math.floor(rnd() * values.length)]!;
}

function chance(rnd: () => number, probability = 0.5): boolean {
  return rnd() < probability;
}

// ---------------------------------------------------------------------------
// Agents model.
// ---------------------------------------------------------------------------
interface AgentSessionModel {
  id: string;
  label: string;
  source: "live" | "local";
  status: "info" | "error" | null;
  forget: boolean;
  openable: boolean;
  level: 1 | 2;
}

interface AgentModel {
  name: string;
  expanded: boolean;
  spinner: boolean;
  scope: boolean;
  description: string | null;
  tooltip: string | null;
  openable: boolean;
  consent: boolean;
  revision: number;
  hint: "none" | "empty" | "retry" | "load-more";
  sessions: AgentSessionModel[];
}

interface AgentsModel {
  agents: AgentModel[];
  focus: string | null;
  permitted: readonly AgentsPermittedAction[] | undefined;
  rev: number;
  lastAccepted: number;
  counter: number;
}

const ALL_AGENT_ACTIONS: readonly AgentsPermittedAction[] = [
  "toggle-expand", "refresh", "choose-folder", "edit", "remove", "copy-session-id",
  "forget-session", "load-more", "open-session", "consent", "authenticate", "retry",
];

function newAgentModel(counter: number, expanded: boolean): AgentModel {
  return {
    name: `a${counter}`,
    expanded,
    spinner: false,
    scope: false,
    description: null,
    tooltip: null,
    openable: true,
    consent: false,
    revision: 0,
    hint: "none",
    sessions: [],
  };
}

function initialAgentsModel(): AgentsModel {
  const model: AgentsModel = {
    agents: [newAgentModel(0, true), newAgentModel(1, false)],
    focus: null,
    permitted: undefined,
    rev: 0,
    lastAccepted: 0,
    counter: 2,
  };
  model.agents[0]!.sessions = [
    { id: "s0", label: "Refactor", source: "live", status: null, forget: false, openable: true, level: 2 },
    { id: "s1", label: "Docs", source: "local", status: null, forget: false, openable: true, level: 2 },
  ];
  model.agents[1]!.sessions = [
    { id: "s2", label: "Release", source: "local", status: null, forget: false, openable: true, level: 2 },
  ];
  return model;
}

function agentsSnapshot(model: AgentsModel): AgentsSnapshot {
  const rows: AgentsRowView[] = [];
  for (const agent of model.agents) {
    const row: AgentsRowView = {
      id: `agent:${agent.name}`,
      type: "agent",
      level: 1,
      label: agent.name,
      expanded: agent.expanded,
      agentName: agent.name,
      spinner: agent.spinner,
    };
    if (agent.description !== null) row.description = agent.description;
    if (agent.tooltip !== null) row.tooltip = agent.tooltip;
    if (agent.scope) row.scopeLabel = "This project";
    if (!agent.openable) row.openable = false;
    rows.push(row);

    for (const session of agent.sessions) {
      const sessionRow: AgentsRowView = {
        id: `session:${agent.name}:${session.id}`,
        type: "session",
        level: session.level,
        label: session.label,
        source: session.source,
        agentName: agent.name,
        cwd: "/ws",
        sessionId: session.id,
        refreshable: true,
      };
      if (session.status !== null) sessionRow.status = { tone: session.status, text: `${session.status} feedback` };
      if (!session.openable) sessionRow.openable = false;
      if (session.forget) sessionRow.confirm = forgetConfirm(session.label);
      rows.push(sessionRow);
    }

    if (agent.hint === "load-more") {
      rows.push({
        id: `agent:${agent.name}:load-more`, type: "load-more", level: 2,
        label: "Load more sessions", agentName: agent.name,
        commandHint: "schaltpult.loadMoreSessions",
      });
    } else if (agent.hint === "empty") {
      rows.push({
        id: `agent:${agent.name}:empty`, type: "hint", level: 2,
        label: "No history yet", agentName: agent.name,
        commandHint: "schaltpult.chooseHistoryFolder",
      });
    } else if (agent.hint === "retry") {
      rows.push({
        id: `agent:${agent.name}:retry`, type: "hint", level: 2,
        label: "Refresh failed", agentName: agent.name,
        commandHint: "schaltpult.refreshSessions", hintGlyph: "slash",
      });
    }
    if (agent.consent) {
      rows.push({
        id: `agent:${agent.name}:consent`, type: "hint", level: 2,
        label: "Grant access", agentName: agent.name, methodId: "browser",
        commandHint: "schaltpult.grantAgentAccess",
        confirm: consentConfirm(agent.revision),
      });
    }
  }
  const snapshot: AgentsSnapshot = { rev: model.rev, rows, focusedRowId: model.focus };
  if (model.permitted !== undefined) snapshot.permittedActions = model.permitted;
  return snapshot;
}

function consentConfirm(revision: number): AgentsRowConfirm {
  return {
    kind: "consent",
    prompt: `Grant access to revision ${revision}?`,
    facts: [
      { label: "Scope", value: "This project" },
      { label: "Fingerprint", value: `rev-${revision}`, mono: true },
    ],
    notes: [`revision ${revision}`],
    confirmLabel: "Grant access",
    cancelLabel: "Cancel",
    revision: String(revision),
  };
}

function forgetConfirm(label: string): AgentsRowConfirm {
  return {
    kind: "forget",
    prompt: `Forget ${label}?`,
    facts: [{ label: "Session", value: label }],
    notes: ["This cannot be undone."],
    confirmLabel: "Forget",
    cancelLabel: "Cancel",
  };
}

function rowIds(model: AgentsModel): string[] {
  return agentsSnapshot(model).rows.map((row) => row.id);
}

function mutateAgents(model: AgentsModel, rnd: () => number): void {
  const kind = Math.floor(rnd() * 14);
  const agent = model.agents.length > 0 ? pick(rnd, model.agents) : undefined;
  switch (kind) {
    case 0: {
      const fresh = newAgentModel(model.counter++, chance(rnd));
      fresh.sessions.push({ id: `s${model.counter++}`, label: `New session ${model.counter}`, source: "live", status: null, forget: false, openable: true, level: 2 });
      model.agents.push(fresh);
      break;
    }
    case 1:
      if (model.agents.length > 0) {
        model.agents.splice(model.agents.indexOf(pick(rnd, model.agents)), 1);
        coverage.removals += 1;
      }
      break;
    case 2:
      if (model.agents.length > 1) {
        const from = Math.floor(rnd() * model.agents.length);
        const to = Math.floor(rnd() * model.agents.length);
        const [moved] = model.agents.splice(from, 1);
        model.agents.splice(to, 0, moved!);
      }
      break;
    case 3:
      if (agent !== undefined) {
        agent.sessions.push({
          id: `s${model.counter++}`, label: `Session ${model.counter}`, source: chance(rnd) ? "live" : "local",
          status: null, forget: false, openable: true, level: 2,
        });
      }
      break;
    case 4:
      if (agent !== undefined && agent.sessions.length > 0) {
        agent.sessions.splice(Math.floor(rnd() * agent.sessions.length), 1);
        coverage.removals += 1;
      }
      break;
    case 5:
      if (agent !== undefined) agent.expanded = !agent.expanded;
      break;
    case 6:
      if (agent !== undefined) {
        agent.spinner = chance(rnd, 0.35);
        agent.scope = chance(rnd, 0.35);
        agent.description = chance(rnd) ? `Description ${Math.floor(rnd() * 10)}` : null;
        agent.tooltip = chance(rnd) ? `Tooltip ${Math.floor(rnd() * 10)}` : null;
        agent.openable = !chance(rnd, 0.2);
        agent.hint = pick(rnd, ["none", "empty", "retry", "load-more"] as const);
      }
      break;
    case 7:
      if (agent !== undefined && agent.sessions.length > 0) {
        const session = pick(rnd, agent.sessions);
        session.label = `Session ${Math.floor(rnd() * 100)}`;
        session.source = chance(rnd) ? "live" : "local";
        session.status = pick(rnd, [null, "info", "error"] as const);
        session.openable = !chance(rnd, 0.2);
        session.level = chance(rnd, 0.15) ? 1 : 2;
      }
      break;
    case 8:
      if (agent !== undefined) {
        agent.consent = chance(rnd, 0.4);
        agent.revision += 1;
      }
      break;
    case 9:
      if (agent !== undefined && agent.sessions.length > 0) {
        const session = pick(rnd, agent.sessions);
        session.forget = !session.forget;
      }
      break;
    case 10:
      if (agent !== undefined && agent.sessions.length > 1) {
        const from = Math.floor(rnd() * agent.sessions.length);
        const to = Math.floor(rnd() * agent.sessions.length);
        const [moved] = agent.sessions.splice(from, 1);
        agent.sessions.splice(to, 0, moved!);
      }
      break;
    case 11:
      model.permitted = pick(rnd, [
        undefined,
        [],
        ["toggle-expand", "open-session"],
        ["load-more", "toggle-expand"],
        ["refresh", "choose-folder", "edit", "remove"],
        ["copy-session-id", "forget-session", "open-session"],
        ALL_AGENT_ACTIONS,
      ] as const);
      break;
    case 12: {
      const ids = rowIds(model);
      model.focus = ids.length === 0 ? null : pick(rnd, ids.concat(["missing:row"]));
      break;
    }
    default:
      if (agent !== undefined && chance(rnd, 0.5)) agent.expanded = chance(rnd);
      break;
  }
  model.rev += 1;
}

// ---------------------------------------------------------------------------
// Overview model.
// ---------------------------------------------------------------------------
interface ChildModel {
  id: string;
  title: string;
  stateLabel: string | null;
  error: boolean;
  unread: boolean;
  needsInput: boolean;
  cancel: boolean;
  depth: number;
  ancestors: string[];
  ancestorIds: string[];
  hidden: boolean;
  historical: boolean;
  group: { id: string; label: string } | null;
  groupedUnder: string | null;
}

interface CardModel {
  chatId: string;
  title: string;
  agent: string;
  directory: string;
  primary: CardPrimaryState;
  detail: string | null;
  unread: boolean;
  draft: boolean;
  queued: number;
  lastActivityAt: number | undefined;
  permitted: readonly OverviewPermittedAction[];
  health: { seconds: number; dismissed: boolean; generation: number; turnToken: number } | null;
  children: ChildModel[];
  descendantSummary: string | null;
}

interface OverviewModel {
  cards: CardModel[];
  selection: OverviewSelection;
  confirmations: CardConfirmation[];
  surface: "browser" | undefined;
  emptyBody: string | undefined;
  rev: number;
  lastAccepted: number;
  counter: number;
}

const ALL_OVERVIEW_ACTIONS: readonly OverviewPermittedAction[] = [
  "rename", "cancel-turn", "restart-request", "stop-and-close", "new-with-agent",
];

function newChildModel(counter: number): ChildModel {
  return {
    id: `c${counter}`,
    title: `Child ${counter}`,
    stateLabel: "Running",
    error: false,
    unread: false,
    needsInput: false,
    cancel: false,
    depth: 1,
    ancestors: [],
    ancestorIds: [],
    hidden: false,
    historical: false,
    group: null,
    groupedUnder: null,
  };
}

function initialOverviewModel(): OverviewModel {
  const model: OverviewModel = {
    cards: [],
    selection: { t: "none" },
    confirmations: [],
    surface: undefined,
    emptyBody: undefined,
    rev: 0,
    lastAccepted: 0,
    counter: 0,
  };
  for (let i = 0; i < 2; i++) {
    const card: CardModel = {
      chatId: `chat-${i}`,
      title: `Conversation ${i}`,
      agent: i === 0 ? "nobs" : "claude",
      directory: `/ws/${i}`,
      primary: i === 0 ? "working" : "needs-input",
      detail: null,
      unread: i === 1,
      draft: false,
      queued: 0,
      lastActivityAt: undefined,
      permitted: ["rename", "cancel-turn", "stop-and-close"],
      health: null,
      children: [],
      descendantSummary: null,
    };
    for (let j = 0; j < 2; j++) {
      card.children.push(newChildModel(model.counter++));
    }
    model.cards.push(card);
  }
  return model;
}

function childSummary(child: ChildModel): ChildRowSummary {
  const row: ChildRowSummary = {
    childId: child.id,
    title: child.title,
    workStateTag: "running",
    errorTag: child.error,
    unread: child.unread,
    needsInput: child.needsInput,
    cancelPermitted: child.cancel,
    depth: child.depth,
    ancestorTitles: child.ancestors,
    ancestorIds: child.ancestorIds,
    hidden: child.hidden,
  };
  if (child.stateLabel !== null) row.stateLabel = child.stateLabel;
  if (child.historical) row.historical = true;
  if (child.group !== null) row.idleGroup = { groupId: child.group.id, label: child.group.label, count: 2 };
  if (child.groupedUnder !== null) row.idleGroupId = child.groupedUnder;
  return row;
}

function cardSummary(card: CardModel): CardSummary {
  const summary: CardSummary = {
    chatId: card.chatId,
    title: card.title,
    agentDisplayName: card.agent,
    agentKey: card.agent,
    directoryLabel: card.directory.split("/").at(-1) ?? card.directory,
    directoryFull: card.directory,
    primary: card.primary,
    unread: card.unread,
    draft: card.draft,
    permittedActions: card.permitted,
    children: card.children.map(childSummary),
  };
  if (card.detail !== null) summary.detail = card.detail;
  if (card.queued > 0) summary.queued = card.queued;
  if (card.lastActivityAt !== undefined) summary.lastActivityAt = card.lastActivityAt;
  if (card.health !== null) {
    summary.health = {
      state: "possibly-stalled",
      thresholdSeconds: 120,
      secondsSinceProgress: card.health.seconds,
      dismissed: card.health.dismissed,
      generation: card.health.generation,
      turnToken: card.health.turnToken,
    };
  }
  if (card.descendantSummary !== null) summary.descendantSummary = card.descendantSummary;
  return summary;
}

function overviewSnapshot(model: OverviewModel): OverviewSnapshot {
  const needsInput = model.cards.filter((card) =>
    card.primary === "needs-input" || card.primary === "sign-in-required").length;
  const working = model.cards.filter((card) => card.primary === "working").length;
  const snapshot: OverviewSnapshot = {
    overviewRev: model.rev,
    selection: model.selection,
    cards: model.cards.map(cardSummary),
    counts: {
      open: model.cards.length,
      ...(working > 0 ? { working } : {}),
      ...(needsInput > 0 ? { needsInput } : {}),
    },
  };
  if (model.confirmations.length > 0) snapshot.confirmations = model.confirmations;
  if (model.surface !== undefined) snapshot.surface = model.surface;
  if (model.emptyBody !== undefined) snapshot.emptyBody = model.emptyBody;
  return snapshot;
}

function allChildIds(model: OverviewModel): string[] {
  return model.cards.flatMap((card) => card.children.map((child) => child.id));
}

function findChild(model: OverviewModel, childId: string): { card: CardModel; child: ChildModel } | undefined {
  for (const card of model.cards) {
    const child = card.children.find((candidate) => candidate.id === childId);
    if (child !== undefined) return { card, child };
  }
  return undefined;
}

function mutateOverview(model: OverviewModel, rnd: () => number): void {
  const kind = Math.floor(rnd() * 18);
  const card = model.cards.length > 0 ? pick(rnd, model.cards) : undefined;
  const childId = allChildIds(model).length > 0 ? pick(rnd, allChildIds(model)) : undefined;
  const child = childId === undefined ? undefined : findChild(model, childId)?.child;
  switch (kind) {
    case 0: {
      const fresh: CardModel = {
        chatId: `chat-${model.counter++}`,
        title: `Conversation ${model.counter}`,
        agent: pick(rnd, ["nobs", "claude", "gemini"]),
        directory: `/ws/${model.counter}`,
        primary: pick(rnd, ["working", "needs-input", "ready", "crashed", "error"] as const),
        detail: null,
        unread: chance(rnd),
        draft: chance(rnd),
        queued: 0,
        lastActivityAt: undefined,
        permitted: ALL_OVERVIEW_ACTIONS,
        health: null,
        children: [],
        descendantSummary: null,
      };
      for (let i = 0; i < Math.floor(rnd() * 3); i++) fresh.children.push(newChildModel(model.counter++));
      model.cards.push(fresh);
      break;
    }
    case 1:
      if (model.cards.length > 0) {
        model.cards.splice(model.cards.indexOf(pick(rnd, model.cards)), 1);
        coverage.removals += 1;
      }
      break;
    case 2:
      if (model.cards.length > 1) {
        const from = Math.floor(rnd() * model.cards.length);
        const to = Math.floor(rnd() * model.cards.length);
        const [moved] = model.cards.splice(from, 1);
        model.cards.splice(to, 0, moved!);
      }
      break;
    case 3:
      if (card !== undefined) {
        card.title = `Conversation ${Math.floor(rnd() * 100)}`;
        card.primary = pick(rnd, [
          "stopping", "crashed", "error", "signing-in", "sign-in-required",
          "needs-input", "working", "ready", "state-unavailable",
        ] as const);
        card.agent = pick(rnd, ["nobs", "claude"]);
      }
      break;
    case 4:
      if (card !== undefined) {
        card.unread = chance(rnd);
        card.draft = chance(rnd);
        card.queued = chance(rnd, 0.4) ? Math.floor(rnd() * 4) : 0;
        card.detail = chance(rnd) ? `Detail ${Math.floor(rnd() * 10)}` : null;
        card.descendantSummary = chance(rnd) ? `${Math.floor(rnd() * 3)} subagents need input` : null;
      }
      break;
    case 5:
      if (card !== undefined) {
        card.lastActivityAt = chance(rnd, 0.7) ? FIXED_NOW - Math.floor(rnd() * 4) * 3_600_000 : undefined;
        card.health = chance(rnd, 0.5)
          ? { seconds: Math.floor(rnd() * 600), dismissed: chance(rnd, 0.3), generation: Math.floor(rnd() * 5), turnToken: Math.floor(rnd() * 9) }
          : null;
      }
      break;
    case 6:
      if (card !== undefined) card.permitted = pick(rnd, [ALL_OVERVIEW_ACTIONS, [], ["rename"], ["cancel-turn", "restart-request"], ["stop-and-close", "new-with-agent"]] as const);
      break;
    case 7:
      if (card !== undefined) {
        const fresh = newChildModel(model.counter++);
        fresh.depth = 1 + Math.floor(rnd() * 3);
        fresh.ancestors = fresh.depth > 1 ? ["Parent"] : [];
        fresh.ancestorIds = fresh.depth > 1 ? ["c-parent"] : [];
        card.children.push(fresh);
      }
      break;
    case 8:
      if (childId !== undefined) {
        const found = findChild(model, childId);
        if (found !== undefined) {
          found.card.children.splice(found.card.children.indexOf(found.child), 1);
          coverage.removals += 1;
        }
      }
      break;
    case 9:
      if (child !== undefined) {
        child.title = `Child ${Math.floor(rnd() * 100)}`;
        child.stateLabel = pick(rnd, [null, "Running", "Idle · finished", "Idle · failed"] as const);
        child.error = chance(rnd, 0.25);
        child.unread = chance(rnd);
        child.needsInput = chance(rnd, 0.3);
        child.cancel = chance(rnd, 0.4);
        child.hidden = chance(rnd, 0.4);
        child.historical = chance(rnd, 0.2);
        child.depth = 1 + Math.floor(rnd() * 3);
        child.ancestors = child.depth > 1 ? [`Ancestor ${Math.floor(rnd() * 3)}`] : [];
        child.ancestorIds = child.depth > 1 ? [`c-ancestor-${Math.floor(rnd() * 3)}`] : [];
      }
      break;
    case 10: {
      if (card !== undefined && card.children.length > 1) {
        const from = Math.floor(rnd() * card.children.length);
        const to = Math.floor(rnd() * card.children.length);
        const [moved] = card.children.splice(from, 1);
        card.children.splice(to, 0, moved!);
      }
      break;
    }
    case 11: {
      if (card !== undefined) {
        coverage.groups += 1;
        if (chance(rnd, 0.5)) {
          const groupId = `ig:${card.chatId}:${model.counter++}`;
          const group: ChildModel = {
            ...newChildModel(model.counter++),
            id: groupId,
            title: `Inactive subagents (2)`,
            stateLabel: null,
            group: { id: groupId, label: `Inactive subagents (2)` },
            depth: 1,
          };
          card.children.unshift(group);
          for (const candidate of card.children.filter((row) => row.id !== groupId && row.group === null && chance(rnd, 0.6))) {
            candidate.groupedUnder = groupId;
          }
        } else {
          const groups = card.children.filter((row) => row.group !== null);
          if (groups.length > 0) {
            const group = pick(rnd, groups);
            for (const candidate of card.children) if (candidate.groupedUnder === group.id) candidate.groupedUnder = null;
            card.children.splice(card.children.indexOf(group), 1);
          }
        }
      }
      break;
    }
    case 12:
      model.selection = pick(rnd, [
        { t: "none" },
        card === undefined ? { t: "none" } : { t: "conversation", chatId: card.chatId },
        card === undefined || child === undefined ? { t: "none" } : { t: "child", chatId: card.chatId, childId: child.id },
        { t: "conversation", chatId: "missing-chat" },
      ] as OverviewSelection[]);
      break;
    case 13:
      if (card !== undefined && chance(rnd, 0.5)) {
        model.confirmations = model.confirmations.filter((confirmation) => confirmation.chatId !== card.chatId);
        model.confirmations.push({ chatId: card.chatId, hasDraft: chance(rnd) });
      } else if (model.confirmations.length > 0) {
        model.confirmations.pop();
      }
      break;
    case 14:
      model.surface = model.surface === "browser" ? undefined : "browser";
      break;
    case 15:
      model.emptyBody = chance(rnd, 0.5) ? `Host empty copy ${Math.floor(rnd() * 5)}` : undefined;
      break;
    case 16:
      if (card !== undefined) {
        card.directory = `/ws/${Math.floor(rnd() * 5)}`;
        card.health = { seconds: Math.floor(rnd() * 60), dismissed: false, generation: Math.floor(rnd() * 3), turnToken: Math.floor(rnd() * 3) };
      }
      break;
    default:
      if (card !== undefined && card.children.length > 0) {
        const row = pick(rnd, card.children);
        row.hidden = !row.hidden;
      }
      break;
  }
  model.rev += 1;
}

function initialAgentsForSeed(seed: number): AgentsModel {
  const rnd = prng(seed);
  const model = initialAgentsModel();
  for (let i = 0; i < 3; i++) mutateAgents(model, rnd);
  model.rev = 1;
  model.lastAccepted = 1;
  return model;
}

function initialOverviewForSeed(seed: number): OverviewModel {
  const rnd = prng(seed ^ 0x9e3779b9);
  const model = initialOverviewModel();
  for (let i = 0; i < 3; i++) mutateOverview(model, rnd);
  model.rev = 1;
  model.lastAccepted = 1;
  return model;
}

// ---------------------------------------------------------------------------
// Interactions. Targets are looked up in every compared harness; a target that
// exists in one but not the other is a differential failure.
// ---------------------------------------------------------------------------
type HarnessGroup = readonly Harness[];

function act<T>(hs: HarnessGroup, label: string, find: (h: Harness) => T | undefined, run: (value: T) => void): void {
  const found = hs.map(find);
  const present = found.filter((value) => value !== undefined).length;
  assert.ok(present === 0 || present === hs.length, `${label}: target presence differs across harnesses`);
  if (found[0] === undefined) return;
  for (const value of found) run(value!);
}

function rowItem(h: Harness, id: string): Element | undefined {
  return h.root.find((el) => el.dataset.rowId === id);
}

function cardItem(h: Harness, chatId: string): Element | undefined {
  return h.root.find((el) => el.dataset.chatId === chatId);
}

function childRowItem(h: Harness, childId: string): Element | undefined {
  return h.root.find((el) => el.dataset.childId === childId);
}

function click(hs: HarnessGroup, label: string, find: (h: Harness) => Element | undefined): void {
  act(hs, label, find, (el) => { el.dispatchBubbling("click"); });
}

function keyOn(hs: HarnessGroup, label: string, find: (h: Harness) => Element | undefined, key: string): void {
  act(hs, label, find, (el) => {
    el.focus();
    el.dispatchBubbling("keydown", { key, shiftKey: key === "F10" });
  });
}

function activeKey(hs: HarnessGroup, key: string): void {
  const active = hs.map((h) => h.doc.activeElement);
  const present = active.filter((el) => el !== null).length;
  assert.ok(present === 0 || present === hs.length, `activeKey ${key}: activeElement presence differs`);
  if (active[0] === null) return;
  for (const el of active) el!.dispatchBubbling("keydown", { key, shiftKey: key === "F10" });
}

function menuItems(h: Harness, className: string): Element[] {
  return h.root.querySelectorAll(`.${className}`);
}

function firstMenu(h: Harness, popupClass: string): Element | undefined {
  return h.root.find((el) => el.classList.contains(popupClass));
}

function agentsAction(hs: HarnessGroup, model: AgentsModel, rnd: () => number): void {
  const ids = rowIds(model);
  const id = ids.length === 0 ? undefined : pick(rnd, ids);
  const choice = Math.floor(rnd() * 13);
  switch (choice) {
    case 0:
      if (id !== undefined) click(hs, `agents click ${id}`, (h) => rowItem(h, id));
      break;
    case 1:
      if (id !== undefined) {
        keyOn(hs, `agents key ${id}`, (h) => rowItem(h, id),
          pick(rnd, ["ArrowDown", "ArrowUp", "Home", "End", "ArrowLeft", "ArrowRight", "Enter", " ", "ContextMenu"]));
      }
      break;
    case 2:
      if (id !== undefined) {
        coverage.menus += 1;
        click(hs, `agents menu ${id}`, (h) => rowItem(h, id)?.querySelector(".row-menu-btn"));
      }
      break;
    case 3: {
      coverage.menuChoices += 1;
      const index = Math.floor(rnd() * 2);
      click(hs, "agents menu item", (h) => {
        const popup = firstMenu(h, "row-menu-popup");
        return popup?.querySelectorAll(".row-menu-item")[index];
      });
      break;
    }
    case 4:
      click(hs, "agents inline confirm", (h) => h.root.find((el) => el.classList.contains("agents-inline"))?.querySelector(".agents-inline-action"));
      break;
    case 5:
      click(hs, "agents inline cancel", (h) => h.root.find((el) => el.classList.contains("agents-inline"))?.querySelector(".agents-inline-cancel"));
      break;
    case 6:
      activeKey(hs, "Escape");
      break;
    case 7:
      if (id !== undefined) {
        act(hs, `agents focus ${id}`, (h) => rowItem(h, id), (el) => { el.focus(); });
      }
      break;
    case 8:
      if (id !== undefined) {
        const index = Math.floor(rnd() * 3);
        click(hs, `agents action ${id}`, (h) => rowItem(h, id)?.querySelectorAll(".icon-btn")[index]);
      }
      break;
    case 9: {
      const consent = ids.find((rowId) => rowId.endsWith(":consent"));
      if (consent !== undefined) {
        coverage.consents += 1;
        click(hs, "agents consent row", (h) => rowItem(h, consent));
      }
      break;
    }
    case 10:
      if (id !== undefined) {
        keyOn(hs, `agents F10 ${id}`, (h) => rowItem(h, id), "F10");
      }
      break;
    case 11:
      if (id !== undefined) {
        act(hs, `agents contextmenu ${id}`, (h) => rowItem(h, id), (el) => { el.dispatchBubbling("contextmenu", { clientX: 12, clientY: 30 }); });
      }
      break;
    default:
      if (id !== undefined) {
        click(hs, `agents click hint ${id}`, (h) => rowItem(h, id)?.querySelector(".row-label"));
      }
      break;
  }
}

function overviewAction(hs: HarnessGroup, model: OverviewModel, rnd: () => number): void {
  const card = model.cards.length > 0 ? pick(rnd, model.cards) : undefined;
  const childId = allChildIds(model).length > 0 ? pick(rnd, allChildIds(model)) : undefined;
  const chatId = card?.chatId;
  const choice = Math.floor(rnd() * 18);
  switch (choice) {
    case 0:
      if (chatId !== undefined) click(hs, `overview card ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-main"));
      break;
    case 1:
      if (chatId !== undefined) {
        keyOn(hs, `overview key ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-main"),
          pick(rnd, ["ArrowDown", "ArrowUp", "Home", "End", "Enter", " ", "F2", "Delete"]));
      }
      break;
    case 2:
      if (chatId !== undefined) {
        coverage.menus += 1;
        click(hs, `overview menu ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-menu"));
      }
      break;
    case 3: {
      coverage.menuChoices += 1;
      const index = Math.floor(rnd() * 3);
      click(hs, "overview menu item", (h) => firstMenu(h, "card-menu-popup")?.querySelectorAll(".card-menu-item")[index]);
      break;
    }
    case 4:
      if (chatId !== undefined) {
        coverage.renameOpen += 1;
        act(hs, `overview rename open ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-main"),
          (el) => { el.focus(); el.dispatchBubbling("keydown", { key: "F2" }); });
      }
      break;
    case 5:
      {
        coverage.renameCommit += 1;
        const title = `Renamed ${Math.floor(rnd() * 100)}`;
        act(hs, "overview rename commit", (h) => h.root.find((el) => el.classList.contains("card-rename")) as Element | undefined, (el) => {
          el.value = title;
          el.dispatchBubbling("keydown", { key: "Enter" });
        });
      }
      break;
    case 6:
      activeKey(hs, "Escape");
      break;
    case 7:
      if (childId !== undefined) click(hs, `overview child ${childId}`, (h) => childRowItem(h, childId)?.querySelector(".child-row-main"));
      break;
    case 8:
      if (childId !== undefined) {
        keyOn(hs, `overview child key ${childId}`, (h) => childRowItem(h, childId)?.querySelector(".child-row-main"),
          pick(rnd, ["ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Home", "End", "Enter", " "]));
      }
      break;
    case 9:
      if (chatId !== undefined) click(hs, `overview disclosure ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-disclosure"));
      break;
    case 10:
      if (childId !== undefined) click(hs, `overview group disclosure ${childId}`, (h) => childRowItem(h, childId)?.querySelector(".child-row-disclosure"));
      break;
    case 11:
      if (childId !== undefined) {
        coverage.childCancels += 1;
        click(hs, `overview child cancel ${childId}`, (h) => childRowItem(h, childId)?.querySelector(".child-cancel"));
      }
      break;
    case 12:
      click(hs, "overview child cancel stop", (h) => h.root.find((el) => el.classList.contains("child-cancel-confirm"))?.querySelector(".child-cancel-confirm-stop"));
      break;
    case 13:
      click(hs, "overview child cancel keep", (h) => h.root.find((el) => el.classList.contains("child-cancel-confirm"))?.querySelector(".child-cancel-confirm-keep"));
      break;
    case 14:
      if (chatId !== undefined) click(hs, `overview dismiss ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-alert-dismiss"));
      break;
    case 15:
      click(hs, "overview close confirm", (h) => h.root.find((el) => el.classList.contains("card-confirm"))?.querySelector(".card-confirm-stop"));
      break;
    case 16:
      click(hs, "overview close keep", (h) => h.root.find((el) => el.classList.contains("card-confirm"))?.querySelector(".card-confirm-keep"));
      break;
    default:
      if (chatId !== undefined) {
        act(hs, `overview focus ${chatId}`, (h) => cardItem(h, chatId)?.querySelector(".card-main"), (el) => { el.focus(); });
      }
      break;
  }
}

// ---------------------------------------------------------------------------
// Sequence runner.
// ---------------------------------------------------------------------------
type SendMode = "normal" | "byte-equal" | "stale";

const coverage = {
  sequences: 0, steps: 0, byteEqual: 0, stale: 0, menus: 0, menuChoices: 0,
  renameOpen: 0, renameCommit: 0, groups: 0, removals: 0, childCancels: 0, consents: 0,
};

function sendAgents(hs: HarnessGroup, model: AgentsModel, mode: SendMode): void {
  const snapshot = JSON.parse(JSON.stringify(agentsSnapshot(model))) as AgentsSnapshot;
  if (mode === "stale") snapshot.rev = Math.max(0, model.lastAccepted - 1);
  for (const h of hs) viewOf(h).update(snapshot);
  if (mode === "byte-equal") for (const h of hs) viewOf(h).update(snapshot);
  if (mode !== "stale") model.lastAccepted = model.rev;
}

function sendOverview(hs: HarnessGroup, model: OverviewModel, mode: SendMode): void {
  const snapshot = JSON.parse(JSON.stringify(overviewSnapshot(model))) as OverviewSnapshot;
  if (mode === "stale") snapshot.overviewRev = Math.max(0, model.lastAccepted - 1);
  for (const h of hs) viewOf(h).update(snapshot);
  if (mode === "byte-equal") for (const h of hs) viewOf(h).update(snapshot);
  if (mode !== "stale") model.lastAccepted = model.rev;
}

const views = new WeakMap<Harness, View>();
function viewOf(h: Harness): View {
  const view = views.get(h);
  assert.ok(view !== undefined, "harness sequence started");
  return view;
}

function compareStep(label: string, expected: StepRecord, actual: StepRecord): void {
  const expectedJson = JSON.stringify(expected);
  const actualJson = JSON.stringify(actual);
  if (expectedJson === actualJson) return;
  let at = 0;
  while (at < expectedJson.length && at < actualJson.length && expectedJson[at] === actualJson[at]) at++;
  const context = 120;
  assert.fail(
    `${label}: divergence at char ${at}\n` +
    `expected: ${expectedJson.slice(Math.max(0, at - context), at + context)}\n` +
    `actual:   ${actualJson.slice(Math.max(0, at - context), at + context)}`,
  );
}

interface RunOptions {
  kind: ComponentKind;
  seed: number;
  steps: number;
  harnesses: Harness[];
  compare: (step: number, records: StepRecord[]) => void;
}

function runSequence(opts: RunOptions): void {
  const { kind, seed, steps, harnesses } = opts;
  coverage.sequences += 1;
  coverage.steps += steps;
  const rnd = prng(kind === "agents" ? seed * 2 + 1 : seed * 2 + 2);
  const model = kind === "agents" ? initialAgentsForSeed(seed) : initialOverviewForSeed(seed);
  for (const h of harnesses) views.set(h, h.begin());
  try {
    for (let step = 0; step < steps; step++) {
      if (step === 0 || rnd() < 0.6) {
        if (step > 0) {
          if (kind === "agents") mutateAgents(model as AgentsModel, rnd);
          else mutateOverview(model as OverviewModel, rnd);
        }
        const mode: SendMode = rnd() < 0.15 ? "byte-equal" : rnd() < 0.2 ? "stale" : "normal";
        if (mode === "byte-equal") coverage.byteEqual += 1;
        if (mode === "stale") coverage.stale += 1;
        if (kind === "agents") sendAgents(harnesses, model as AgentsModel, mode);
        else sendOverview(harnesses, model as OverviewModel, mode);
      } else if (kind === "agents") {
        agentsAction(harnesses, model as AgentsModel, rnd);
      } else {
        overviewAction(harnesses, model as OverviewModel, rnd);
      }
      opts.compare(step, harnesses.map(recordOf));
    }
  } finally {
    for (const h of harnesses) {
      h.end();
      views.delete(h);
    }
  }
}

// ---------------------------------------------------------------------------
// Modes.
// ---------------------------------------------------------------------------
const OLD_DIR = process.env.RECONCILE_OLD_DIR;
const RECORD = process.env.RECONCILE_GOLDEN === "record";
const NEW_DIR = resolve(__dirname, "../src/webview");
const GOLDEN_PATH = join(__dirname, "..", "..", "test", "fixtures", "reconcileGolden.json");
const GOLDEN_SEEDS = Array.from({ length: 30 }, (_, index) => index + 1);
const GOLDEN_STEPS = 16;
const LIVE_SEEDS = Array.from({ length: 300 }, (_, index) => index + 1);
const LIVE_STEPS = 18;

interface GoldenFile {
  version: 2;
  /** Per-step DOM serialisations are gzip+base64: 30 seeds of raw trees would
   * bloat the fixture past 18 MB; intents and activeElement stay readable. */
  domEncoding: "gzip-base64";
  steps: number;
  seeds: number[];
  agents: Record<string, StepRecord[]>;
  overview: Record<string, StepRecord[]>;
}

function runGolden(kind: ComponentKind, golden: GoldenFile): void {
  const harness = createHarness(kind, NEW_DIR);
  for (const seed of golden.seeds) {
    runSequence({
      kind, seed, steps: golden.steps, harnesses: [harness],
      compare: (step, records) => {
        const expected = golden[kind][String(seed)]?.[step];
        assert.ok(expected !== undefined, `${kind} seed ${seed} step ${step}: golden record exists`);
        compareStep(`${kind} seed ${seed} step ${step}`, {
          ...expected,
          dom: gunzipSync(Buffer.from(expected.dom, "base64")).toString("utf8"),
        }, records[0]!);
      },
    });
  }
}

function runLive(kind: ComponentKind, seed: number, steps: number): void {
  assert.ok(OLD_DIR !== undefined, "live mode needs RECONCILE_OLD_DIR");
  const oldHarness = createHarness(kind, resolve(OLD_DIR));
  const newHarness = createHarness(kind, NEW_DIR);
  runSequence({
    kind, seed, steps, harnesses: [oldHarness, newHarness],
    compare: (step, records) => {
      compareStep(`${kind} seed ${seed} step ${step}`, records[0]!, records[1]!);
    },
  });
}

describe("6C shared keyed reconcile — differential", () => {
  it("matches the pre-6C golden / live old-vs-new across seeded sequences", function () {
    this.timeout(600_000);
    if (RECORD) {
      assert.ok(OLD_DIR, "RECONCILE_GOLDEN=record needs RECONCILE_OLD_DIR");
      const golden: GoldenFile = {
        version: 2, domEncoding: "gzip-base64", steps: GOLDEN_STEPS, seeds: GOLDEN_SEEDS, agents: {}, overview: {},
      };
      for (const kind of ["agents", "overview"] as const) {
        const harness = createHarness(kind, resolve(OLD_DIR!));
        for (const seed of GOLDEN_SEEDS) {
          const records: StepRecord[] = [];
          runSequence({
            kind, seed, steps: GOLDEN_STEPS, harnesses: [harness],
            compare: (step, stepRecords) => { records[step] = stepRecords[0]!; },
          });
          golden[kind][String(seed)] = records.map((record) => ({
            ...record,
            dom: gzipSync(record.dom, { level: 9 }).toString("base64"),
          }));
        }
      }
      writeFileSync(GOLDEN_PATH, JSON.stringify(golden));
      return;
    }
    if (OLD_DIR !== undefined) {
      for (const seed of LIVE_SEEDS) {
        runLive("agents", seed, LIVE_STEPS);
        runLive("overview", seed, LIVE_STEPS);
      }
      console.log(`[6C] live differential: ${JSON.stringify(coverage)}`);
      return;
    }
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenFile;
    assert.equal(golden.version, 2);
    assert.equal(golden.domEncoding, "gzip-base64");
    runGolden("agents", golden);
    runGolden("overview", golden);
  });
});
