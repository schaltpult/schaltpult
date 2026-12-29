// The shared agent-definitions state machine: draft revisions and save lock,
// conflicts, adoption and the removal plan, apart from either host's drawing.

import assert from "node:assert/strict";
import {
  adoptionOf, CONFIGURATION_FRAMES, createAgentDefinitionsCore, factsChangeOf, mapDraftStore,
  type AgentDraftState, type AgentDefinitionsConfig,
} from "../src/client/agentDefinitions.js";
import type { ManagementFormValues } from "../src/discovery/agentConfig.js";
import type { ConfigurationEntry, AgentRemovalPlan } from "../src/presentation/agentManagement.js";
import { createAgentDefinitions } from "../src/tui/agentDefinitions.js";

const VALUES: ManagementFormValues = {
  name: "a", displayName: "A", command: "/bin/a", args: [], env: {}, protocol: "v1", hiddenOptions: [],
};

const entryOf = (name: string, revision: string, command = "/bin/a"): ConfigurationEntry => {
  const agentDefinition = { command };
  return {
    name, scope: "global", entryRevision: revision, agentDefinition,
    layers: { global: { agentDefinition, revision } },
  };
};

const draftState = (overrides: Partial<AgentDraftState> = {}): AgentDraftState => ({
  editingName: "a", revisions: { global: "r1", project: null }, dirty: false, edits: 0, scope: "global", saving: false, ...overrides,
});

function setup(overrides: Partial<AgentDefinitionsConfig<AgentDraftState>> = {}) {
  const drafts = new Map<string, AgentDraftState>();
  const posted: Record<string, unknown>[] = [];
  const entries = new Map<string, ConfigurationEntry>();
  const values = new Map<AgentDraftState, ManagementFormValues>();
  let live = true;
  const config: AgentDefinitionsConfig<AgentDraftState> = {
    drafts: mapDraftStore(drafts),
    post: message => { posted.push(message as unknown as Record<string, unknown>); },
    live: () => live,
    entryOf: name => entries.get(name),
    nameOf: id => `project-${id}`,
    valuesOf: draft => values.get(draft) ?? VALUES,
    envProblemOf: () => undefined,
    applyValues: (draft, next) => { values.set(draft, next); draft.dirty = false; },
    createDraft: (editingName, scope, revisions) => draftState({ editingName, scope, revisions }),
    nameOfDraft: draft => values.get(draft)?.name ?? "a",
    otherClient: "another client",
    offlineNotice: "Not connected.",
    adoptClean: true,
    guardPlanByName: true,
    ...overrides,
  };
  const core = createAgentDefinitionsCore(config);
  return {
    core, drafts, posted, entries, values,
    offline: () => { live = false; },
    online: () => { live = true; },
  };
}

describe("agent definitions core: revisions and adoption", () => {
  it("decides whether facts changed an untouched draft or overtook a dirty one", () => {
    const entry = entryOf("a", "r1");
    assert.equal(factsChangeOf(draftState(), entry, true), "same");
    assert.equal(factsChangeOf(draftState(), entryOf("a", "r2"), true), "adopt");
    assert.equal(factsChangeOf(draftState({ dirty: true }), entryOf("a", "r2"), true), "overtaken");
    assert.equal(factsChangeOf(draftState(), undefined, true), "overtaken");
    assert.equal(factsChangeOf(draftState(), entryOf("a", "r2"), false), "changed");
    assert.equal(factsChangeOf(draftState({ dirty: true }), entry, false), "same");
  });

  it("adopts a stored entry, a rejection's current value, or reports why not", () => {
    const entry = entryOf("a", "r2", "/bin/new");
    const adopted = adoptionOf(draftState(), entry);
    assert.equal(adopted.kind, "adopted");
    if (adopted.kind === "adopted") {
      assert.equal(adopted.values.command, "/bin/new");
      assert.deepEqual(adopted.revisions, { global: "r2", project: null });
      assert.equal(adopted.scope, "global");
    }
    assert.equal(adoptionOf(draftState(), undefined).kind, "gone");
    const rejection = {
      operation: "save" as const, name: "a", scope: "project" as const, revision: "r9",
      current: { command: "/bin/theirs" }, heading: "h", detail: "d",
    };
    const fromRejection = adoptionOf(draftState(), entry, rejection);
    assert.equal(fromRejection.kind, "adopted");
    if (fromRejection.kind === "adopted") {
      assert.equal(fromRejection.values.command, "/bin/theirs");
      assert.deepEqual(fromRejection.revisions, { global: "r1", project: "r9" });
      assert.equal(fromRejection.scope, "project");
    }
    const lossy = { command: "/bin/a", args: "not-an-array" };
    const refused = adoptionOf(draftState(), { ...entry, agentDefinition: lossy as never });
    assert.equal(refused.kind, "refused");
    if (refused.kind === "refused") assert.match(refused.problem, /^Refused: stored agent definition args/);
  });

  it("auto-adopts clean drafts on facts and keeps dirty ones overtaken", () => {
    const h = setup();
    const clean = draftState();
    const dirty = draftState({ editingName: "b", dirty: true });
    h.drafts.set("a", clean);
    h.drafts.set("b", dirty);
    h.entries.set("a", entryOf("a", "r2", "/bin/clean"));
    h.entries.set("b", entryOf("b", "r2"));
    const outcomes = h.core.noteFacts();
    assert.equal(outcomes.length, 1);
    assert.equal(outcomes[0]!.kind, "adopted");
    assert.equal(h.values.get(clean)!.command, "/bin/clean");
    assert.deepEqual(clean.revisions, { global: "r2", project: null });
    assert.equal(dirty.overtaken, true);
    assert.equal(dirty.dirty, true);
  });
});

describe("agent definitions core: save and conflict", () => {
  it("locks one save at a time, checks the form and posts the layer's revision", () => {
    const h = setup();
    const draft = draftState();
    h.drafts.set("a", draft);
    draft.rejection = {
      operation: "save", name: "a", scope: "global", revision: null, current: null, heading: "h", detail: "d",
    };
    const first = h.core.saveDraft(draft);
    assert.equal(first.ok, true);
    assert.equal(draft.saving, true);
    assert.equal(draft.rejection, undefined);
    assert.deepEqual(h.posted.at(-1), {
      command: "configuration/agent-definition-save", scope: "global", name: "a",
      agentDefinition: { command: "/bin/a", args: [], displayName: "A", protocol: "v1" }, expectedRevision: "r1",
    });
    assert.deepEqual(h.core.saveDraft(draft), { ok: false, kind: "busy" });
    const h2 = setup();
    h2.entries.set("b", entryOf("b", "g1"));
    const second = draftState({ editingName: "b", revisions: { global: "r1", project: "r2" }, scope: "project" });
    assert.equal(h2.core.saveDraft(second, { revision: null }).ok, true);
    assert.equal((h2.posted.at(-1) as { expectedRevision: unknown }).expectedRevision, null);
  });

  it("refuses an invalid form or an offline save without posting", () => {
    const h = setup({ envProblemOf: () => "Duplicate environment key \"K\"" });
    const draft = draftState();
    assert.deepEqual(h.core.saveDraft(draft), { ok: false, kind: "refused", problem: "Duplicate environment key \"K\"" });
    assert.equal(h.posted.length, 0);
    assert.equal(draft.saving, false);
    const offline = setup();
    offline.offline();
    assert.deepEqual(offline.core.saveDraft(draftState()), { ok: false, kind: "refused", problem: "Not connected." });
    assert.equal(offline.posted.length, 0);
  });

  it("settles a save and tells whether its draft is still open and was edited meanwhile", () => {
    const h = setup();
    const draft = draftState();
    const other = draftState({ editingName: "b" });
    h.drafts.set("a", draft);
    h.drafts.set("b", other);
    h.entries.set("a", entryOf("a", "r2"));
    h.core.saveDraft(draft);
    draft.edits = 3;
    const settled = h.core.settleSaved({ t: "configuration/saved", name: "a", scope: "global", entryRevision: "r2", revision: "r9" });
    assert.equal(settled.current, true);
    assert.equal(settled.edited, true);
    assert.equal(settled.saved.text, "Saved a for all projects.");
    assert.equal(draft.saving, false);
    assert.equal(h.core.saving(), undefined);

    h.core.saveDraft(draft);
    h.drafts.set("a", other);
    const superseded = h.core.settleSaved({ t: "configuration/saved", name: "a", scope: "global", entryRevision: "r3", revision: "r10" });
    assert.equal(superseded.current, false);
    assert.equal(superseded.draft, draft);
  });

  it("classifies a concurrent change as a save conflict or a removal rejection", () => {
    const h = setup();
    const draft = draftState();
    h.drafts.set("a", draft);
    h.core.saveDraft(draft);
    const rejected = h.core.reject({
      t: "configuration/rejected", operation: "save", name: "a", scope: "global", reason: "stale",
      entryRevision: "r2", revision: "r9", current: { command: "/bin/theirs" },
    });
    assert.equal(rejected.refused, undefined);
    assert.equal(rejected.current, true);
    assert.equal(rejected.draft, draft);
    assert.equal(rejected.conflict?.detail, "Current in Global: /bin/theirs — 0 argument(s) (revision r2).");
    assert.equal(rejected.removalConflict?.heading, "This entry changed in another client. Nothing was saved.");
    assert.equal(draft.saving, false);

    h.core.saveDraft(draft);
    const refused = h.core.reject({
      t: "configuration/rejected", operation: "save", name: "a", scope: "global", reason: "invalid",
      entryRevision: "r2", revision: "r9", current: null, diagnostic: "bad",
    });
    assert.equal(refused.refused?.text, "Refused: invalid (bad).");
    assert.equal(refused.refused?.result, "refused");
    assert.equal(refused.conflict, undefined);

    const removal = h.core.reject({
      t: "configuration/rejected", operation: "remove", name: "a", scope: "project", reason: "stale",
      entryRevision: "r2", revision: "r3", current: { command: "/bin/theirs" },
    });
    assert.equal(removal.removalConflict?.heading, "This entry changed in another client. Nothing was removed.");
    assert.equal(removal.conflict?.heading, "This entry changed in another client. Nothing was removed.");
  });
});

describe("agent definitions core: removal plan", () => {
  const plan = (overrides: Partial<AgentRemovalPlan> = {}): AgentRemovalPlan => ({
    name: "a", scope: "global", entryRevision: "r1", revision: "r9", affected: [{ projectId: "p1", chatIds: ["c1"] }], reveals: "none",
    ...overrides,
  });

  it("starts a plan, an override or a local refusal from the entry's layers", () => {
    const h = setup();
    h.entries.set("a", { ...entryOf("a", "r1"), layers: { project: { agentDefinition: { command: "/bin/a" }, revision: "p1" }, global: { agentDefinition: { command: "/bin/a" }, revision: "g1" } } });
    const global = h.core.askRemoval("a", "global");
    assert.equal(global.state.at, "waiting");
    assert.deepEqual(h.posted.at(-1), { command: "configuration/agent-remove-plan", name: "a", scope: "global" });
    const override = h.core.askRemoval("a", "project");
    assert.equal(override.state.at, "override");
    if (override.state.at === "override") {
      assert.equal(override.state.revision, "p1");
      assert.equal(override.state.reveals, "global");
    }
    const noLayer = h.core.askRemoval("a", "project");
    h.entries.set("a", entryOf("a", "r1"));
    const notRemovable = h.core.askRemoval("a", "project");
    assert.equal(notRemovable.state.at, "done");
    if (notRemovable.state.at === "done") assert.match(notRemovable.state.text, /has no removable entry/);
    assert.equal(noLayer.state.at, "override");
    h.offline();
    const offline = h.core.askRemoval("a", "global");
    assert.equal(offline.state.at, "done");
    if (offline.state.at === "done") assert.equal(offline.state.text, "Not connected.");
  });

  it("applies a plan only for the removal asked for, including a renewal", () => {
    const h = setup();
    h.core.askRemoval("a", "global");
    assert.equal(h.core.applyPlan(plan({ name: "b" }), false), undefined);
    assert.equal(h.core.removalPlan(), undefined);
    const outcome = h.core.applyPlan(plan(), false);
    assert.deepEqual(outcome, { kind: "plan", plan: plan(), renewed: false });
    assert.deepEqual(h.core.removalPlan(), plan());
    h.core.applyPlan(plan({ affected: [] }), true);
    const state = h.core.removal()!.state;
    assert.equal(state.at, "plan");
    if (state.at === "plan") assert.equal(state.renewed, true);
  });

  it("ends the removal on refusals, answers and cancellation with shared text", () => {
    const h = setup();
    assert.equal(h.core.removalInert().text, "Nothing to confirm — the removal plan is no longer pending.");
    assert.equal(h.core.removalCancelled().text, "Removal cancelled.");
    const refused = h.core.removalRefused("a");
    assert.equal(refused.text, "Refused: a has no removable entry.");
    const partial = h.core.removalPartial({
      t: "configuration/removal-partial", name: "a", scope: "global", stage: "write", reason: "disk",
      survivors: [], closed: [], entryRemoved: false, grantsRevoked: false,
    });
    assert.match(partial.text, /Processes were stopped but a was not removed/);
    const complete = h.core.removalComplete({
      t: "configuration/removal-complete", name: "a", scope: "global", closed: ["c1"], revealed: "none", revoked: [],
      revokeFailures: [{ projectId: "p1", reason: "disk" }],
    });
    assert.equal(complete.result, "partial");
    assert.match(complete.text, /consent could not be saved for project-p1/);
    const removed = h.core.overrideRemoved({
      t: "configuration/removed", name: "a", scope: "project", entryRevision: "r1", revision: "r2",
      revealed: "global", grantsRevoked: true,
    });
    assert.equal(removed.result, "removed");
    assert.match(removed.text, /Global is effective again/);
  });

  it("sends a confirmation, posts an override and ends waiting removals on disconnect", () => {
    const h = setup();
    const removal = h.core.askRemoval("a", "global");
    h.posted.length = 0;
    h.core.sendRemoval(removal, { command: "configuration/agent-remove-confirm", name: "a" });
    assert.equal(removal.state.at, "waiting");
    if (removal.state.at === "waiting") assert.equal(removal.state.text, "Removing…");
    assert.deepEqual(h.posted.at(-1), { command: "configuration/agent-remove-confirm", name: "a" });
    const draft = draftState({ saving: true });
    h.drafts.set("a", draft);
    h.core.saveDraft(draftState({ editingName: "b" }));
    const open = h.core.disconnected();
    assert.equal(h.core.saving(), undefined);
    assert.deepEqual(removal.state, { at: "done", text: "The connection was lost before the server answered. Look at the list to see whether it was changed." });
    assert.equal(open?.saving, false);
    h.online();
    h.core.beginOverride("a", "p1", "global");
    assert.deepEqual(h.posted.at(-1), { command: "configuration/agent-definition-remove", scope: "project", name: "a", expectedRevision: "p1" });
    h.posted.length = 0;
    h.core.cancelPlan();
    assert.deepEqual(h.posted.at(-1), { command: "configuration/agent-remove-cancel" });
    h.core.dismissRemoval();
    assert.equal(h.core.removal(), undefined);
  });
});

describe("terminal agent definitions: shared frame set", () => {
  it("handles every configuration frame including removal-cancelled", () => {
    const posted: Record<string, unknown>[] = [];
    const told: string[] = [];
    const agents = createAgentDefinitions({
      post: message => { posted.push(message as unknown as Record<string, unknown>); },
      live: () => true, projectId: () => "p", nameOf: id => id,
      tell: text => { told.push(text); }, changed: () => {},
    });
    for (const tag of CONFIGURATION_FRAMES) assert.ok(agents.frames.has(tag), `missing handler for ${tag}`);
    agents.read();
    const removal = agents.askRemoval("a", "global");
    posted.length = 0;
    agents.frames.get("configuration/removal-cancelled")!.handle({ t: "configuration/removal-cancelled" } as never);
    assert.equal(removal.state.at, "done");
    if (removal.state.at === "done") assert.equal(removal.state.text, "Removal cancelled.");
    assert.ok(told.includes("Removal cancelled."));
    assert.deepEqual(posted.at(-1), { command: "configuration/read" });
  });
});
