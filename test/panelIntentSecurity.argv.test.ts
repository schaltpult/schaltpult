import { MAX_TOOL_CALL_ID_LENGTH } from "../src/domain/acpProjection.js";
import { completeChat } from "./support/fakeChat.js";
import assert from "node:assert/strict";
import { panelHostState } from "./support/panelHostState.js";
import { hostDepsStub } from "./support/panelStubs.js";
import { deferred } from "./support/deferred.js";
import { flushTwice } from "./support/panelHostHarness.js";
import type { ChatAggregate, ChatAggregateArgs, ChatViewState } from "../src/chat/chatTypes.js";
import { fixturePanelService } from "./support/chatServiceFixture.js";
import { createRecordingLog, type RecordedLogLine } from "./support/recordingLog.js";
import type { ChatRegistry, ChatRegistryChange } from "../src/chat/chatRegistry.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type { ConsentStore } from "../src/discovery/consent.js";
import type { WorkingDirResult } from "../src/util/workingDir.js";
import type { RemovalHandle } from "../src/vscode/agentManagementController.js";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import type { ToolItemGate } from "../src/wire/protocol.js";
import { createVscodeApi, withCompiledPanelModule } from "./support/vscodeStub.js";
import { PANEL_LOG_PREFIX } from "../src/vscode/panelLog.js";
import { PROMPT_TOO_LONG_REASON } from "../src/wire/intentRules/chat.js";
import {
  ENTRY,
  activate,
  closeRequest,
  fakeChat,
  fakeRegistry,
  loadPanel,
  renameConversation,
  settle,
  startChatAndGoBack,
  startChatAndShowWelcome,
  startOneChat,
  type FakeChat,
  type PanelHarness,
} from "./support/panelIntentSecurityHarness.js";
describe("R05 literal argv intent security (06.2-31)", () => {
  const literalValues = {
    name: "myagent",
    displayName: "",
    command: "my-agent",
    args: ["--acp", "", "a b", 'he said "hi"', "line\nbreak", "ü"],
  };

  it("agent-form/submit-argv is rejected outside the add-form view — no write, no post", async () => {
    const reg = fakeRegistry();
    const h = loadPanel(reg, true);
    const postsBefore = h.posts.length;
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    assert.deepEqual(h.literalSaves, []);
    assert.equal(h.posts.length, postsBefore);
    assert.equal(reg.startCalls, 0);
  });

  it("malformed arrays never become an empty agent definition — rejected inside the form view too", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    const postsBefore = h.posts.length;
    for (const bad of [
      { command: "agent-form/submit-argv" },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: "--acp" } },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: ["ok", 42] } },
      { command: "agent-form/submit-argv", values: { name: 42, displayName: "", command: "c", args: [] } },
      { command: "agent-form/submit-argv", values: { name: "a", displayName: "", command: "c", args: null } },
      { command: "agent-form/submit-argv", values: "not-an-object" },
    ]) {
      await h.receive(bad as Record<string, unknown>);
    }
    assert.deepEqual(h.literalSaves, []);
    assert.equal(h.posts.length, postsBefore, "malformed submits are dropped before any mutation");
  });

  it("authorized submit reaches the literal adapter with the EXACT array, then notice + welcome", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    assert.deepEqual(
      h.literalSaves,
      [literalValues],
      "the exact agentDefinition vector reaches the write adapter — no tokenization, no filtering",
    );
    const added = h.posts
      .filter((p) => p.t === "message/set")
      .map((p) => p as { message: { code: string } })
      .find((p) => p.message.code === "agents.added");
    assert.ok(added, "success message raised");
    assert.ok(h.lastView("welcome"), "back on welcome after the add");
  });

  it("zero argv and one empty-string argument are distinct and both preserved", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "zero", displayName: "", command: "c", args: [] },
    });
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "empty", displayName: "", command: "c", args: [""] },
    });
    assert.deepEqual(h.literalSaves[0]!.args, []);
    assert.deepEqual(h.literalSaves[1]!.args, [""], '[""] is an empty argument, never dropped');
  });

  it("name collision requires override-accept before the literal write (D-04 parity)", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "demo-agent", displayName: "", command: "other", args: ["x y", '"z"'] },
    });
    assert.equal(h.literalSaves.length, 0, "collision never writes without confirmation");
    const confirm = h.lastView("add-form") as { overrideConfirm?: { name: string } };
    assert.deepEqual(confirm.overrideConfirm, { name: "demo-agent" });
    await h.receive({ command: "agent-form/override-accept" });
    await h.receive({ command: "agent-form/override-accept", values: { name: "demo-agent", displayName: "", command: "c", args: [42] } });
    assert.equal(h.literalSaves.length, 0, "an accept without well-formed values writes nothing");
    await h.receive({
      command: "agent-form/override-accept",
      values: { name: "demo-agent", displayName: "", command: "other", args: ["x y", '"z"'] },
    });
    assert.deepEqual(
      h.literalSaves.map((v) => v.args),
      [["x y", '"z"']],
      "confirmed override performs exactly one literal write with the exact vector",
    );
  });

  it("override-cancel writes nothing and makes a later override-accept inert", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    const values = { name: "demo-agent", displayName: "", command: "other", args: [] };
    await h.receive({ command: "agent-form/submit-argv", values });
    const postsBefore = h.posts.length;
    await h.receive({ command: "agent-form/override-cancel" });
    await h.receive({ command: "agent-form/override-accept", values });
    assert.equal(h.literalSaves.length, 0);
    assert.equal(h.posts.length, postsBefore, "the form is not replaced");
    await h.receive({ command: "agent-form/submit-argv", values: { ...values, name: "free" } });
    assert.deepEqual(h.literalSaves.map((v) => v.name), ["free"], "Save still works");
  });

  it("editing an agent under its own name saves directly — form learns it is an edit", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.editAgent("demo-agent");
    const form = h.lastView("add-form") as
      | { editing?: string; prefill?: { name: string } }
      | undefined;
    assert.ok(form, "edit opens the form");
    assert.equal(form.editing, "demo-agent", "the form view learns the editing key");
    assert.equal(form.prefill?.name, "demo-agent");
    const postsBefore = h.posts.length;
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "demo-agent", displayName: "", command: "other", args: ["x"] },
    });
    assert.equal(h.literalSaves.length, 1, "same-key edit writes without any confirmation");
    const rePushed = h.posts
      .slice(postsBefore)
      .filter((p) => p.view === "add-form");
    assert.deepEqual(rePushed, [], "no override card between the submit and the write");
  });

  it("invalid literal submit re-pushes the form with field errors and the entered vector", async () => {
    const h = loadPanel(fakeRegistry(), true);
    h.panel.showAddForm();
    await h.receive({
      command: "agent-form/submit-argv",
      values: { name: "a.b", displayName: "", command: "   ", args: ["ok"] },
    });
    assert.deepEqual(h.literalSaves, []);
    const form = h.lastView("add-form") as Record<string, unknown> & {
      literalValues?: { args: string[] };
      errors?: Record<string, string>;
    };
    assert.ok(form, "form view re-pushed");
    assert.deepEqual(form.literalValues?.args, ["ok"], "entered vector kept");
    assert.ok(form.errors?.name && form.errors?.command);
  });

  it("host adapter failure re-pushes the literal form; nothing is guessed", async () => {
    const h = loadPanel(
      fakeRegistry(),
      true,
      {
        saveAgentLiteral: async () => ({ error: "boom" }),
      },
    );
    h.panel.showAddForm();
    await h.receive({ command: "agent-form/submit-argv", values: literalValues });
    const form = h.lastView("add-form") as Record<string, unknown> & {
      literalValues?: { args: string[] };
      errors?: { command?: string };
    };
    assert.ok(form, "form re-pushed on write failure");
    assert.equal(form.errors?.command, "boom");
    assert.deepEqual(form.literalValues?.args, literalValues.args, "entered rows retained");
  });

  it("edit prefill carries the exact args vector (quoted args included, no serialization)", async () => {
    const quoted: CatalogEntry = {
      name: "demo-agent",
      agentDefinition: { command: "demo-agent", args: ['--flag', 'a "b" c', ""] },
    };
    const h = loadPanel(fakeRegistry(), true, { catalog: () => [quoted] });
    h.panel.editAgent("demo-agent");
    const form = h.lastView("add-form") as Record<string, unknown> & {
      prefillArgs?: string[];
    };
    assert.deepEqual(
      form.prefillArgs,
      ["--flag", 'a "b" c', ""],
      "the exact ordered argv rides the prefill — no guessed serialization",
    );
  });
});
