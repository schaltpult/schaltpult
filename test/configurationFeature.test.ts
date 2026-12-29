// The browser agent-management drawer: disconnect settles pending work while
// keeping typed values, and "Use current" adopts only representable values and
// refreshes the raw JSON text.
import assert from "node:assert/strict";
import { join } from "node:path";
import { AGENT_MANAGEMENT_COPY as COPY } from "../src/presentation/agentManagement.js";
import { Element, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";

type ConfigurationFeature = {
  mount(): void;
  handleMessage(message: Record<string, unknown>): void;
  onDisconnected(): void;
  hasUnsavedEdits(): boolean;
};

const definition = (overrides: Record<string, unknown> = {}) => ({
  command: "/bin/a",
  args: ["--a"],
  env: { KEY: "value" },
  ...overrides,
});

const entry = (name: string, revision: string, agentDefinition: Record<string, unknown> = definition()) => ({
  name,
  scope: "global" as const,
  entryRevision: revision,
  agentDefinition,
  layers: { global: { agentDefinition, revision } },
});

function setup() {
  const env = minimalContext();
  const drawerHome = env.mountPoint("drawer-home");
  const posted: Record<string, unknown>[] = [];
  const module = loadWebviewModule(
    env.context,
    join(__dirname, "..", "src", "webapp", "features", "configurationFeature.js"),
  ) as { createConfigurationFeature(ctx: Record<string, unknown>): ConfigurationFeature };
  const feature = module.createConfigurationFeature({
    http: async () => { throw new Error("unexpected HTTP request"); },
    shell: { registerDrawer: () => undefined, drawerKey: () => undefined },
    drawerHome,
    session: { selection: { kind: "present", projectId: "p1", canonicalDir: "/work/p1" } },
    postToHost: (message: Record<string, unknown>) => { posted.push(message); },
    showRefusal: () => undefined,
    refreshLauncher: () => undefined,
    openDrawer: () => undefined,
  });
  feature.mount();
  const root = (): Element => drawerHome;
  const byId = (id: string): Element => {
    const found = root().querySelector(`#${id}`);
    assert.ok(found, `missing #${id}`);
    return found!;
  };
  const byRole = (role: string): Element => {
    const found = root().querySelector(`[data-role="${role}"]`);
    assert.ok(found, `missing [data-role=${role}]`);
    return found!;
  };
  const frame = (t: string, entries: unknown[]) => feature.handleMessage({ t, projectId: "p1", revision: "r", entries });
  const edit = (name: string) => {
    const row = root().querySelectorAll("li").find(candidate => candidate.dataset.agentDefinition === name);
    assert.ok(row, `missing row ${name}`);
    row!.querySelector("[data-role='configuration-edit']")!.click();
  };
  const typeCommand = (value: string) => {
    const command = byId("configuration-command");
    command.value = value;
    command.dispatch("input");
    byId("configuration-form").dispatch("input");
  };
  const save = () => byId("configuration-form").dispatch("submit");
  return { env, feature, posted, root, byId, byRole, frame, edit, typeCommand, save };
}

describe("configuration feature: disconnected pending work", () => {
  it("ends a pending save, keeps the form visible and the typed values", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/typed");
    h.save();
    assert.equal(h.byId("configuration-status").dataset.result, "pending");
    assert.equal(textOf(h.byId("configuration-status")), COPY.saving);
    h.feature.onDisconnected();
    assert.equal(textOf(h.byId("configuration-status")), COPY.lost);
    assert.notEqual(h.byId("configuration-status").dataset.result, "pending");
    assert.equal(h.byId("configuration-form").hidden, false, "the form stays visible");
    assert.equal(h.byId("configuration-command").value, "/bin/typed", "typed values are kept");
  });

  it("ends removal preparation and pending removal confirmation without leaving the plan open", () => {
    const prepared = setup();
    prepared.frame("configuration/management", [entry("a", "rev1")]);
    prepared.byRole("configuration-remove-agent").click();
    assert.equal(prepared.byId("configuration-status").dataset.result, "pending");
    assert.equal(textOf(prepared.byId("configuration-status")), "Preparing removal…");
    prepared.feature.onDisconnected();
    assert.equal(textOf(prepared.byId("configuration-status")), COPY.lost);
    assert.equal(prepared.byId("configuration-removal").hidden, true);
    assert.equal(prepared.byId("configuration-agent-definitions").hidden, false, "the list stays visible");

    const confirming = setup();
    confirming.frame("configuration/management", [entry("a", "rev1")]);
    confirming.byRole("configuration-remove-agent").click();
    confirming.feature.handleMessage({
      t: "configuration/removal-plan",
      plan: { name: "a", scope: "global", entryRevision: "rev1", revision: "r", affected: [], reveals: "none" },
    });
    assert.equal(confirming.byId("configuration-removal").hidden, false);
    confirming.byRole("configuration-removal-confirm").click();
    assert.equal(confirming.byId("configuration-status").dataset.result, "pending");
    confirming.feature.onDisconnected();
    assert.equal(textOf(confirming.byId("configuration-status")), COPY.lost);
    assert.equal(confirming.byId("configuration-removal").hidden, true, "the pending removal plan ends");
    assert.equal(confirming.byId("configuration-agent-definitions").hidden, false);
  });

  it("ends a pending editor load and shows the list again", () => {
    const h = setup();
    // Effective facts know the entry, but no management projection carries it yet.
    h.frame("configuration/effective", [entry("a", "rev1")]);
    h.edit("a");
    assert.equal(h.byId("configuration-status").dataset.result, "pending");
    assert.equal(textOf(h.byId("configuration-status")), "Loading the current agent definition…");
    assert.equal(h.byId("configuration-form").hidden, true);
    assert.equal(h.byId("configuration-agent-definitions").hidden, true, "neither list nor form while loading");
    h.feature.onDisconnected();
    assert.equal(textOf(h.byId("configuration-status")), COPY.lost);
    assert.equal(h.byId("configuration-form").hidden, true);
    assert.equal(h.byId("configuration-agent-definitions").hidden, false, "the list is visible again");
  });

  it("ends a pending use-current refresh without discarding the draft", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/mine");
    h.frame("configuration/effective", [entry("a", "rev2", definition({ command: "/bin/current" }))]);
    assert.equal(h.byId("configuration-notice").hidden, false);
    h.byRole("configuration-notice-use-current").click();
    assert.equal(h.byId("configuration-status").dataset.result, "pending");
    assert.equal(textOf(h.byId("configuration-status")), "Refreshing the current value…");
    h.feature.onDisconnected();
    assert.equal(textOf(h.byId("configuration-status")), COPY.lost);
    assert.equal(h.byId("configuration-form").hidden, false);
    assert.equal(h.byId("configuration-command").value, "/bin/mine", "the typed draft survives");
  });
});

describe("configuration feature: Use current", () => {
  it("refreshes the raw JSON textarea on the notice path", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.byId("configuration-raw").value = '{"stale": true}';
    h.typeCommand("/bin/mine");
    h.frame("configuration/effective", [entry("a", "rev2", definition({ command: "/bin/current" }))]);
    h.byRole("configuration-notice-use-current").click();
    // The reply to the pending management read arrives with the new revision.
    h.frame("configuration/management", [entry("a", "rev2", definition({ command: "/bin/current" }))]);
    assert.equal(h.byId("configuration-command").value, "/bin/current");
    assert.equal(h.byId("configuration-status").dataset.result, "current");
    assert.equal(textOf(h.byId("configuration-status")), COPY.usingCurrent);
    const raw = h.byId("configuration-raw").value;
    assert.match(raw, /"command": "\/bin\/current"/);
    assert.doesNotMatch(raw, /stale/);
  });

  it("refreshes the raw JSON textarea on the conflict card path", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/mine");
    h.save();
    h.byId("configuration-raw").value = '{"stale": true}';
    h.feature.handleMessage({
      t: "configuration/rejected",
      reason: "stale",
      operation: "save",
      name: "a",
      scope: "global",
      entryRevision: "rev2",
      current: definition({ command: "/bin/current2" }),
    });
    assert.equal(h.byId("configuration-conflict").hidden, false);
    h.byRole("configuration-use-current").click();
    assert.equal(h.byId("configuration-command").value, "/bin/current2");
    assert.equal(h.byId("configuration-status").dataset.result, "current");
    const raw = h.byId("configuration-raw").value;
    assert.match(raw, /"command": "\/bin\/current2"/);
    assert.doesNotMatch(raw, /stale/);
  });

  it("refuses a lossy current value without adopting revisions or saying it used it", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/mine");
    const lossy = entry("a", "rev2", { command: "/bin/lossy", args: "not-an-array" });
    h.frame("configuration/management", [lossy]);
    h.frame("configuration/effective", [lossy]);
    h.byRole("configuration-notice-use-current").click();
    assert.equal(h.byId("configuration-status").dataset.result, "refused");
    assert.match(textOf(h.byId("configuration-status")), /^Refused: stored agent definition args/);
    assert.notEqual(textOf(h.byId("configuration-status")), COPY.usingCurrent);
    assert.equal(h.byId("configuration-command").value, "/bin/mine", "the draft is unchanged");
    h.posted.length = 0;
    h.save();
    const save = h.posted.find(message => message.command === "configuration/agent-definition-save");
    assert.ok(save, "the save went out");
    assert.equal(save!.expectedRevision, "rev1", "the old revision stays the CAS basis");
  });
});

describe("configuration feature: nothing typed is lost", () => {
  const savesOf = (posted: Record<string, unknown>[]) => posted.filter(message => message.command === "configuration/agent-definition-save");
  const openRaw = (h: ReturnType<typeof setup>, text: string) => {
    h.byId("configuration-raw-toggle").click();
    h.byId("configuration-raw").value = text;
    h.byId("configuration-form").dispatch("input");
  };

  it("saves raw JSON that was not applied, also when the raw view was hidden again", () => {
    for (const hide of [false, true]) {
      const h = setup();
      h.frame("configuration/management", [entry("a", "rev1")]);
      h.edit("a");
      openRaw(h, JSON.stringify({ name: "a", command: "/bin/raw" }));
      if (hide) h.byId("configuration-raw-toggle").click();
      h.save();
      assert.equal((savesOf(h.posted)[0]!.agentDefinition as { command: string }).command, "/bin/raw");
    }
  });

  it("refuses to save invalid raw JSON and keeps the text", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    openRaw(h, "{ not json");
    h.save();
    assert.equal(savesOf(h.posted).length, 0);
    assert.equal(textOf(h.byId("configuration-status")), COPY.rawRefused);
    assert.equal(h.byId("configuration-raw").value, "{ not json");
    assert.equal(h.byId("configuration-raw-refusal").hidden, false);
  });

  it("does not choose between edits in the form and in the raw JSON", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    openRaw(h, JSON.stringify({ name: "a", command: "/bin/raw" }));
    h.typeCommand("/bin/form");
    h.save();
    assert.equal(savesOf(h.posted).length, 0);
    assert.equal(textOf(h.byId("configuration-status")), COPY.rawAndForm);
    h.byId("configuration-raw").value = "";
    h.save();
    assert.equal((savesOf(h.posted)[0]!.agentDefinition as { command: string }).command, "/bin/form");
  });

  it("shows the form's current values when untouched raw JSON is opened again", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.byId("configuration-raw-toggle").click();
    h.byId("configuration-raw-toggle").click();
    h.typeCommand("/bin/form");
    h.byId("configuration-raw-toggle").click();
    assert.match(h.byId("configuration-raw").value, /\/bin\/form/);
  });

  it("reports a change only for the agent being edited, and withdraws it", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1"), entry("b", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/mine");
    h.frame("configuration/effective", [entry("a", "rev1"), entry("b", "rev2")]);
    assert.equal(h.byId("configuration-notice").hidden, true);
    h.frame("configuration/effective", [entry("a", "rev2"), entry("b", "rev2")]);
    assert.equal(h.byId("configuration-notice").hidden, false);
    h.frame("configuration/effective", [entry("a", "rev1"), entry("b", "rev2")]);
    assert.equal(h.byId("configuration-notice").hidden, true);
  });

  it("keeps a new agent through other changes and through Use current", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.byId("configuration-add").click();
    h.byId("configuration-name").value = "new";
    h.typeCommand("/bin/new");
    h.frame("configuration/effective", [entry("a", "rev2")]);
    assert.equal(h.byId("configuration-notice").hidden, true);
    h.save();
    h.feature.handleMessage({ t: "configuration/rejected", operation: "save", reason: "stale", name: "new", scope: "global", entryRevision: null, current: null });
    h.byRole("configuration-use-current").click();
    assert.equal(h.byId("configuration-form").hidden, false);
    assert.equal(h.byId("configuration-command").value, "/bin/new");
    assert.equal(h.byId("configuration-conflict").hidden, true);
  });

  it("keeps edits typed while a save is on its way and saves them against the new revision", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/first");
    h.save();
    h.typeCommand("/bin/later");
    h.save();
    assert.equal(savesOf(h.posted).length, 1, "one save at a time");
    h.feature.handleMessage({ t: "configuration/saved", name: "a", scope: "global", entryRevision: "rev2" });
    h.frame("configuration/effective", [entry("a", "rev2")]);
    assert.equal(h.byId("configuration-form").hidden, false);
    assert.equal(h.byId("configuration-command").value, "/bin/later");
    assert.equal(h.byId("configuration-notice").hidden, true, "its own save is no change by others");
    assert.equal(h.feature.hasUnsavedEdits(), true);
    h.save();
    assert.equal(savesOf(h.posted)[1]!.expectedRevision, "rev2");
    h.feature.handleMessage({ t: "configuration/saved", name: "a", scope: "global", entryRevision: "rev3" });
    assert.equal(h.byId("configuration-form").hidden, true);
  });

  it("does not close another draft when an earlier save is answered", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1"), entry("b", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/a2");
    h.save();
    h.byId("configuration-cancel").click();
    h.edit("b");
    h.typeCommand("/bin/b2");
    h.feature.handleMessage({ t: "configuration/saved", name: "a", scope: "global", entryRevision: "rev2" });
    assert.equal(h.byId("configuration-form").hidden, false);
    assert.equal(h.byId("configuration-command").value, "/bin/b2");
  });
});

describe("configuration feature: a pending read never overwrites another draft", () => {
  it("drops a waiting Edit when a new-agent draft opens", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1")]);
    h.frame("configuration/effective", [entry("a", "rev2")]);
    h.posted.length = 0;
    h.edit("a");
    assert.deepEqual(h.posted.map(message => message.command), ["configuration/read"]);
    assert.equal(h.byId("configuration-form").hidden, true);
    h.byId("configuration-add").click();
    h.byId("configuration-name").value = "MyNewAgent";
    h.typeCommand("/bin/new");
    h.frame("configuration/management", [entry("a", "rev2", definition({ command: "/bin/current" }))]);
    assert.equal(textOf(h.byId("configuration-form-title")), "Add agent");
    assert.equal(h.byId("configuration-name").value, "MyNewAgent");
    assert.equal(h.byId("configuration-command").value, "/bin/new");
  });

  it("drops a waiting Edit when another entry's draft opens", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1"), entry("b", "rev1")]);
    h.frame("configuration/effective", [entry("a", "rev2"), entry("b", "rev1")]);
    h.edit("a");
    h.edit("b");
    h.typeCommand("/bin/b-mine");
    h.frame("configuration/management", [entry("a", "rev2"), entry("b", "rev1")]);
    assert.equal(textOf(h.byId("configuration-form-title")), "Edit b");
    assert.equal(h.byId("configuration-command").value, "/bin/b-mine");
  });

  it("drops a waiting Use current when another entry's draft opens", () => {
    const h = setup();
    h.frame("configuration/management", [entry("a", "rev1"), entry("b", "rev1")]);
    h.edit("a");
    h.typeCommand("/bin/mine");
    h.frame("configuration/effective", [
      entry("a", "rev2", definition({ command: "/bin/current" })),
      entry("b", "rev1"),
    ]);
    h.byRole("configuration-notice-use-current").click();
    assert.equal(h.byId("configuration-status").dataset.result, "pending");
    h.edit("b");
    h.typeCommand("/bin/b-mine");
    h.frame("configuration/management", [
      entry("a", "rev2", definition({ command: "/bin/current" })),
      entry("b", "rev1"),
    ]);
    assert.equal(h.byId("configuration-name").value, "b");
    assert.equal(h.byId("configuration-command").value, "/bin/b-mine");
    assert.notEqual(h.byId("configuration-status").dataset.result, "current");
  });
});
