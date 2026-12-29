// Extension configuration adapters: repository writes/removals, confirmUi,
// autoApprove/busySendMode settings and display-mode composition.
import assert from "node:assert/strict";
import {
  ConfigurationTarget,
  VALID_LITERAL,
  activatedHarness,
  createHarness,
  folderUri,
  openAddForm,
} from "./support/extensionHarness.js";

describe("extension removal adapters through the repository (B10/R07)", () => {
  it("same-key override chain: the actual command adapter removes the workspace override and reports the revealed user definition", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceValue: {
          myagent: { command: "ws-override" },
          wsSibling: { command: "keep-ws" },
        },
        globalValue: {
          myagent: { command: "user-recipe" },
          userSibling: { command: "keep-user" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });

    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1, "exactly one settings write");
    assert.equal(h.updates[0].target, ConfigurationTarget.Workspace);
    assert.deepEqual(
      h.updates[0].value,
      { wsSibling: { command: "keep-ws" } },
      "only the workspace override key is deleted; its siblings survive",
    );
    const removed = h.infos.at(-1) ?? "";
    assert.match(removed, /Removed "myagent" from workspace settings\./);
    assert.match(
      removed,
      /The user settings definition is now in effect\./,
      "the revealed lower-scope agentDefinition is reported, not silent",
    );
  });
});

// --- GAP-1: saveAgentLiteral write-back adapter (R05, AGT-03 / T-3-01) ----------

describe("extension saveAgentLiteral adapter", () => {
  it("user-scope write merges into the global object, preserves siblings, targets Global", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1, "exactly one settings write");
    const upd = h.updates[0];
    assert.equal(upd.section, "agents");
    assert.equal(upd.target, ConfigurationTarget.Global);
    assert.equal(
      upd.resource,
      undefined,
      "user-scope write is not resource-scoped",
    );
    assert.deepEqual(
      upd.value,
      {
        sibling: { command: "keep-me" },
        myagent: { command: "my-agent", args: ["--acp"] },
      },
      "pre-existing siblings survive; the agentDefinition argv is written verbatim",
    );
    assert.match(h.infos.at(-1) ?? "", /user settings/);
  });

  it("workspace-scope write clones the workspace object only and targets Workspace", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceValue: { wsSibling: { command: "keep-ws" } },
        globalValue: { userSibling: { command: "other-scope" } },
      },
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1);
    const upd = h.updates[0];
    assert.equal(upd.target, ConfigurationTarget.Workspace);
    assert.deepEqual(
      upd.value,
      {
        wsSibling: { command: "keep-ws" },
        myagent: { command: "my-agent", args: ["--acp"] },
      },
      "merged from the workspace scope's own object; user-scope keys must not leak in",
    );
  });

  it("folder-scope write resolves the owning folder resource and updates with undefined target", async () => {
    const folder = { name: "a", uri: folderUri("/ws/a") };
    const h = activatedHarness({
      inspection: {
        workspaceFolderValue: { folderSibling: { command: "keep-folder" } },
      },
      workspaceFolders: [folder],
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.equal(h.updates.length, 1);
    const upd = h.updates[0];
    assert.equal(
      upd.resource,
      folder.uri,
      "write goes through the folder-scoped configuration",
    );
    assert.equal(
      upd.target,
      undefined,
      "resource-scoped update passes an undefined target",
    );
    assert.deepEqual(upd.value, {
      folderSibling: { command: "keep-folder" },
      myagent: { command: "my-agent", args: ["--acp"] },
    });
    assert.ok(
      !h.updates.some((u) => u.target === ConfigurationTarget.Workspace),
      "a folder-derived map must never land in workspace scope (WR-04)",
    );
  });

  it("folder target with no resolvable workspace folder fails loudly — no write to any scope (WR-04)", async () => {
    const h = activatedHarness({
      inspection: {
        workspaceFolderValue: { folderSibling: { command: "keep-folder" } },
      },
      workspaceFolders: undefined,
    });
    await openAddForm(h);
    await h.receive({ command: "agent-form/submit-argv", values: VALID_LITERAL });

    assert.deepEqual(
      h.updates,
      [],
      "no scope may receive the folder-derived map",
    );
    const form = h.lastView("add-form") as { errors?: { command?: string } };
    assert.match(
      form?.errors?.command ?? "",
      /folder scope .* no longer present/,
    );
  });

  it("a rename edit folds deleteOldKey into the single write (D-06)", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: { myagent: { command: "my-agent", args: ["--acp"] } },
      },
    });
    await h.commands.get("schaltpult.editAgent")!({ agentName: "myagent" });
    await h.flush();
    const prefill = (h.lastView("add-form") ?? {}) as {
      prefill?: { name: string; displayName: string; command: string };
      prefillArgs?: string[];
    };
    assert.equal(
      prefill.prefill?.name,
      "myagent",
      "edit flow opens pre-filled",
    );
    assert.deepEqual(
      prefill.prefillArgs,
      ["--acp"],
      "R05: the exact argv rides the edit prefill",
    );

    await h.receive({
      command: "agent-form/submit-argv",
      values: {
        name: "renamed",
        displayName: "",
        command: "my-agent",
        args: ["--acp"],
      },
    });

    assert.equal(h.updates.length, 1);
    const merged = h.updates[0].value as Record<string, unknown>;
    assert.ok(
      !("myagent" in merged),
      "the old key is deleted in the same write",
    );
    assert.ok("renamed" in merged);
    assert.equal(h.updates[0].target, ConfigurationTarget.Global);
  });

  it("R05: quoted and empty-string arguments reach the settings write verbatim through the actual adapter", async () => {
    const h = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(h);
    await h.receive({
      command: "agent-form/submit-argv",
      values: {
        name: "literal",
        displayName: "",
        command: "my-agent",
        args: ['a "b" c', "", "line\nbreak", "ü"],
      },
    });

    assert.equal(h.updates.length, 1, "exactly one settings write");
    assert.deepEqual(
      (h.updates[0].value as Record<string, { command: string; args?: string[] }>).literal,
      { command: "my-agent", args: ['a "b" c', "", "line\nbreak", "ü"] },
      "the exact ordered argv is written — no tokenization, no filtering",
    );
  });

  it("R05: zero argv writes an agent definition without args", async () => {
    const zero = activatedHarness({
      inspection: { globalValue: { sibling: { command: "keep-me" } } },
    });
    await openAddForm(zero);
    await zero.receive({
      command: "agent-form/submit-argv",
      values: { name: "zero", displayName: "", command: "c", args: [] },
    });
    assert.deepEqual(
      (zero.updates[0].value as Record<string, { command: string; args?: string[] }>).zero,
      { command: "c" },
      "zero rows means no arguments — args omitted, never a guessed argv",
    );

  });
});

// --- GAP-3: confirmUi adapter, hidden panel (03-02-02, AGT-03 / T-3-05) ----------

describe("extension confirmUi adapter", () => {
  it("hidden panel: non-modal warning, dismissal cancels — no settings write, no refusal notice", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: undefined, // dismissal
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.warnings.length, 1, "exactly one warning notification");
    const w = h.warnings[0];
    assert.match(
      w.message,
      /myagent/,
      "the message names the agent (D-08 text)",
    );
    assert.deepEqual(
      w.items,
      ["Remove agent"],
      "the confirm label is the only argument",
    );
    assert.ok(
      !w.items.some((i) => typeof i === "object" && i !== null && "modal" in i),
      "no modal option object (D-07: never a global modal dialog)",
    );
    assert.deepEqual(h.updates, [], "dismissal = cancel: no settings write");
    assert.deepEqual(
      h.infos,
      [],
      "no refusal path — the plan was fine, only the confirm was declined",
    );
  });

  it("confirming the warning performs the removal write with siblings preserved", async () => {
    const h = activatedHarness({
      inspection: {
        globalValue: {
          myagent: { command: "my-agent" },
          sibling: { command: "keep-me" },
        },
      },
      warningResult: "Remove agent",
      panelVisible: false,
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1);
    assert.equal(h.updates[0].target, ConfigurationTarget.Global);
    assert.deepEqual(
      h.updates[0].value,
      { sibling: { command: "keep-me" } },
      "exactly the removed key is deleted; siblings survive",
    );
  });

  it("a settings edit made during the confirm window survives the apply-time write (WR-02)", async () => {
    const inspection: { globalValue: Record<string, { command: string }> } = {
      globalValue: {
        myagent: { command: "my-agent" },
        sibling: { command: "keep-me" },
      },
    };
    const h = activatedHarness({
      inspection,
      warningResult: "Remove agent",
      panelVisible: false,
      // Fires between the plan (before the warning) and apply() (after
      // confirm): a hand settings.json edit adds a sibling entry.
      onWarning: () => {
        inspection.globalValue.handAdded = { command: "hand-added" };
      },
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.equal(h.updates.length, 1);
    assert.deepEqual(
      h.updates[0].value,
      { sibling: { command: "keep-me" }, handAdded: { command: "hand-added" } },
      "the apply-time write re-plans from the current scope object instead of the stale plan snapshot",
    );
  });

  it("apply() refuses when the agent vanished during the confirm window (WR-02)", async () => {
    const inspection: { globalValue: Record<string, { command: string }> } = {
      globalValue: { myagent: { command: "my-agent" } },
    };
    const h = activatedHarness({
      inspection,
      warningResult: "Remove agent",
      panelVisible: false,
      onWarning: () => {
        delete inspection.globalValue.myagent;
      },
    });
    await h.commands.get("schaltpult.removeAgent")!({ agentName: "myagent" });
    await h.flush();
    await h.flush();

    assert.deepEqual(h.updates, [], "no settings write when the plan no longer holds");
    assert.match(
      h.errors.at(-1) ?? "",
      /schaltpult\.agents changed while the removal was pending/,
      "the refusal surfaces the re-run guidance as an error notification",
    );
  });
});

// --- CR-01: the global auto-approve setting must flow through the real
// getConfiguration("schaltpult") section semantics — the key is section-relative,
// so "schaltpult.autoApprovePermissions" would look up schaltpult.schaltpult.* and never match.

describe("extension autoApproveSetting adapter", () => {
  it("reads schaltpult.autoApprovePermissions via the section-relative key — a global allowAll activates", () => {
    const h = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { globalValue: "allowAll" },
    });
    assert.deepEqual(h.autoApproveSetting(), { mode: "allowAll", layer: "global" });
  });

  it("a workspace or folder allowAll names the project layer (SET-03)", () => {
    const workspace = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { workspaceValue: "allowAll" },
    });
    assert.deepEqual(workspace.autoApproveSetting(), { mode: "allowAll", layer: "project" });
    const folder = activatedHarness({
      autoApprovePermissions: "allowAll",
      autoApproveInspection: { globalValue: "ask", workspaceFolderValue: "allowAll" },
    });
    assert.deepEqual(folder.autoApproveSetting(), { mode: "allowAll", layer: "project" });
  });

  it("unset or any other value defaults to ask", () => {
    const h = activatedHarness();
    assert.deepEqual(h.autoApproveSetting(), { mode: "ask" });
    const h2 = activatedHarness({ autoApprovePermissions: "once" });
    assert.deepEqual(h2.autoApproveSetting(), { mode: "ask" });
  });
});

describe("extension busySendMode adapter", () => {
  it("reads schaltpult.busySendMode via the section-relative key and falls back to queue", () => {
    assert.equal(activatedHarness().sendNowDefault(), false);
    assert.equal(activatedHarness({ busySendMode: "queue" }).sendNowDefault(), false);
    assert.equal(activatedHarness({ busySendMode: "sendNow" }).sendNowDefault(), true);
    assert.equal(activatedHarness({ busySendMode: "later" }).sendNowDefault(), false);
  });

  it("an onDidChangeConfiguration for schaltpult.busySendMode re-pushes the composer default", () => {
    const h = activatedHarness();
    h.fireConfigChange("schaltpult.busySendMode");
    assert.equal(h.busySendModeChanges(), 1);
    h.fireConfigChange("schaltpult.logTraffic");
    assert.equal(h.busySendModeChanges(), 1, "unrelated keys do not re-push");
  });
});

// --- display-mode composition ----------------------------------------------------

describe("display-mode composition (extension.ts wiring)", () => {

  it("persistDisplayMode writes the choice to globalState, never workspaceState", () => {
    const h = activatedHarness();
    const deps = h.panelDeps();
    assert.ok(deps.persistDisplayMode, "panel deps must expose persistDisplayMode");
    deps.persistDisplayMode("tool", "show");
    assert.deepEqual(h.globalState.get("schaltpult.displayModes"), { toolMode: "show" });
    assert.equal(h.workspaceState.has("schaltpult.displayModes"), false);
  });

  it("displayDefaults maps the two settings field-for-field, a malformed field falls back to auto", () => {
    const h = activatedHarness({
      responseReasoningDisplay: "collapsed",
      responseToolCallDisplay: "hide",
    });
    const deps = h.panelDeps();
    assert.ok(deps.displayDefaults, "panel deps must expose displayDefaults");
    assert.deepEqual(deps.displayDefaults(), { reasoningMode: "collapsed", toolMode: "hide" });
    assert.deepEqual(
      activatedHarness({ responseReasoningDisplay: "Show", responseToolCallDisplay: "hide" }).panelDeps().displayDefaults!(),
      { reasoningMode: "auto", toolMode: "hide" },
    );
  });

  it("a persisted slot beats the setting for its own field only", () => {
    const h = createHarness({ responseReasoningDisplay: "collapsed" });
    h.globalState.update("schaltpult.displayModes", { toolMode: "show" });
    h.activate();
    assert.deepEqual(h.panelDeps().displayDefaults!(), { reasoningMode: "collapsed", toolMode: "show" });
  });
});
