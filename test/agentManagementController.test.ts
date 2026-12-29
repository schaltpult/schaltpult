// 06.2-23 (R02/R07) Task 1: direct module tests for the agent-management
// workflow controller. The controller owns pending form/entered values/
// save-in-progress/removal confirmation state; repository adapters own
// writes; the panel owns visible transitions (faked here as recorded ports).
// Module must stay vscode-free (importable without the vscode stub).

import assert from "node:assert/strict";
import {
  createAgentManagementController,
  type AgentManagementEnvironment,
  type AgentManagementRepository,
  type AgentManagementView,
  type RemovalHandle,
} from "../src/vscode/agentManagementController.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import type {
  AgentLiteralFormValues,
  LiteralFormErrors,
} from "../src/discovery/agentConfig.js";
import type { Log } from "../src/util/log.js";
import { sinkLog } from "./support/recordingLog.js";
import { REMOVE_AGENT_LABEL, removalConfirmText } from "../src/presentation/agentManagement.js";

const DEMO_AGENT: CatalogEntry = { name: "demo-agent", agentDefinition: { command: "mock" } };
const MY: CatalogEntry = {
  name: "myagent",
  agentDefinition: { command: "my-agent", args: ["--acp"], displayName: "My Agent" },
};

type PortTrace = {
  calls: string[];
  epoch: number;
  bump(): void;
  repo: AgentManagementRepository;
  env: AgentManagementEnvironment;
  view: AgentManagementView;
  saves: { values: AgentLiteralFormValues; opts?: { deleteOldKey?: string } }[];
  saveResult: { target: "folder" | "workspace" | "user" } | { error: string };
  removalHandles: Map<string, RemovalHandle>;
  confirmAnswer: boolean;
  visible: boolean;
  liveChats: Map<string, number>;
  teardownIds: string[];
  events: string[];
  infos: Array<{ code: string; params?: unknown }>;
  notices: Array<{ code: string; params?: unknown }>;
  formErrors: { values: AgentLiteralFormValues; errors: LiteralFormErrors }[];
  overrideConfirms: AgentLiteralFormValues[];
  writeErrors: { values: AgentLiteralFormValues; error: string }[];
  welcomeViews: number;
  prefills: Array<{ name: string; protocol?: string }>;
  afterRemovals: { closedIds: string[]; shownChatId: string }[];
};

function makePorts(catalog: CatalogEntry[] = [DEMO_AGENT, MY]): PortTrace {
  const calls: string[] = [];
  const t: PortTrace = {
    calls,
    epoch: 3,
    bump: () => {
      t.epoch += 1;
    },
    saves: [],
    saveResult: { target: "user" },
    removalHandles: new Map(),
    confirmAnswer: true,
    visible: true,
    liveChats: new Map(),
    teardownIds: [],
    events: [],
    infos: [],
    notices: [],
    formErrors: [],
    overrideConfirms: [],
    writeErrors: [],
    welcomeViews: 0,
    prefills: [],
    afterRemovals: [],
    repo: {
      saveAgentLiteral: async (values, opts) => {
        calls.push("save");
        t.saves.push({ values, opts });
        return t.saveResult;
      },
      removeAgent: async (name) => {
        calls.push(`plan-remove:${name}`);
        return (
          t.removalHandles.get(name) ?? {
            ok: false,
            refuse: "not-found",
          }
        );
      },
    },
    env: undefined as never,
    view: {
      openFormView: (prefill, exactArgs, editing) => {
        calls.push(`open-form:${prefill?.name ?? "-"}:${exactArgs?.length ?? 0}:${editing ?? "-"}`);
        if (prefill !== undefined) t.prefills.push({ name: prefill.name, ...(prefill.protocol !== undefined ? { protocol: prefill.protocol } : {}) });
      },
      repushFormErrors: (values, errors) => {
        t.formErrors.push({ values, errors });
      },
      repushOverrideConfirm: (values) => {
        t.overrideConfirms.push(values);
      },
      beginTransitioning: () => {
        t.epoch += 0; // the transitioning transition does not itself bump
        return t.epoch;
      },
      currentEpoch: () => t.epoch,
      repushWriteError: (values, error) => {
        t.writeErrors.push({ values, error });
      },
      showWelcome: () => {
        t.welcomeViews += 1;
      },
      refreshWelcome: () => {
        calls.push("refresh-welcome");
      },
      afterRemoval: (closedIds, shownChatId) => {
        t.afterRemovals.push({ closedIds, shownChatId });
      },
      notify: ((code: string, params?: unknown) => {
        t.notices.push({ code, params });
      }) as unknown as import("../src/messages/catalog.js").CommandNotice,
      log: sinkLog((line) => {
        calls.push(`log:${line}`);
      }),
    },
  };
  t.env = {
    catalogEntry: (name) => catalog.find((e) => e.name === name),
    catalogHasName: (name) => catalog.some((e) => e.name === name),
    liveChatsOf: (agentName) => t.liveChats.get(agentName) ?? 0,
    teardownAgentChats: async (agentName) => {
      calls.push(`teardown:${agentName}`);
      const closedIds = [...t.teardownIds];
      return { closedIds, failedIds: [], shownChatId: closedIds[0] ?? "" };
    },
    confirm: async (message, label) => {
      calls.push(`confirm:${label}:${message}`);
      return t.confirmAnswer;
    },
    panelVisible: () => t.visible,
    event: (name) => {
      t.events.push(name);
    },
    info: ((code: string, params?: unknown) => {
      t.infos.push({ code, params });
    }) as unknown as import("../src/messages/catalog.js").CommandNotice,
  };
  return t;
}

const VALID: AgentLiteralFormValues = {
  name: "  myagent2 ",
  displayName: "",
  command: "agent-bin",
  args: ["--acp"],
};

function controller(t: PortTrace) {
  return createAgentManagementController(t.repo, t.env, t.view);
}

describe("06.2-23 R02/R07 agentManagementController — form save workflow", () => {
  it("saves a validated literal argv exactly as entered (trimmed name), reports the written scope", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    const outcome = await mgmt.submit(VALID, false);
    assert.deepEqual(outcome, { status: "saved", name: "myagent2", target: "user" });
    assert.equal(t.saves.length, 1);
    assert.equal(t.saves[0].values.name, "myagent2");
    assert.deepEqual(t.saves[0].values.args, ["--acp"]);
    assert.deepEqual(t.notices[0], { code: "agents.added", params: { name: "myagent2", scope: "user settings" } });
    assert.ok(t.events.includes("agent_added"));
    assert.equal(t.welcomeViews, 1);
  });

  it("validation failure retains the ENTERED values and never reaches the repository", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    const outcome = await mgmt.submit({ ...VALID, command: "" }, false);
    assert.equal(outcome.status, "validation-failed");
    assert.equal(t.saves.length, 0);
    assert.equal(t.formErrors.length, 1);
    assert.equal(t.formErrors[0].values.command, "");
  });

  it("same-name collision requires the one-time override confirmation", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    const collides: AgentLiteralFormValues = { ...VALID, name: "demo-agent" };
    const first = await mgmt.submit(collides, false);
    assert.equal(first.status, "override-confirm");
    assert.equal(t.saves.length, 0);
    assert.equal(t.overrideConfirms.length, 1);
    assert.equal(t.overrideConfirms[0].name, "demo-agent");

    // consume-once: the accept settles the pending form…
    const accepted = await mgmt.overrideAccept(collides);
    assert.equal(accepted.status, "saved");
    // …and a duplicate accept has nothing left to confirm.
    const duplicate = await mgmt.overrideAccept(collides);
    assert.equal(duplicate.status, "no-pending");
    assert.equal(t.saves.length, 1);
  });

  it("override accept saves what the form shows now, not the first Save", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    await mgmt.submit({ ...VALID, name: "demo-agent" }, false);
    const edited: AgentLiteralFormValues = { ...VALID, name: " demo-agent ", command: "edited", args: ["new"] };
    assert.equal((await mgmt.overrideAccept(edited)).status, "saved");
    assert.deepEqual(t.saves.map((s) => s.values), [{ ...edited, name: "demo-agent" }]);
  });

  it("override accept holds only for the name the question named", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm({ name: "old", displayName: "", command: "agent-bin" }, "old");
    await mgmt.submit({ ...VALID, name: "demo-agent" }, false);
    const other = await mgmt.overrideAccept({ ...VALID, name: "myagent" });
    assert.equal(other.status, "override-confirm", "another existing agent is asked about again");
    assert.deepEqual(t.overrideConfirms.map((v) => v.name), ["demo-agent", "myagent"]);
    assert.equal(t.saves.length, 0);
    assert.equal((await mgmt.overrideAccept({ ...VALID, name: "free" })).status, "saved", "a free name is an ordinary save");
    assert.deepEqual(t.saves.map((s) => [s.values.name, s.opts?.deleteOldKey]), [["free", "old"]]);
  });

  it("override accept shows validation errors like Save and needs a new question after them", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    await mgmt.submit({ ...VALID, name: "demo-agent" }, false);
    const invalid = { ...VALID, name: "demo-agent", command: "" };
    assert.equal((await mgmt.overrideAccept(invalid)).status, "validation-failed");
    assert.deepEqual(t.formErrors.map((e) => e.values), [invalid]);
    assert.equal((await mgmt.overrideAccept({ ...VALID, name: "demo-agent" })).status, "no-pending");
    assert.equal(t.saves.length, 0);
  });

  it("override cancel saves nothing, drops the confirmation and keeps the edit open", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm({ name: "old", displayName: "", command: "agent-bin" }, "old");
    await mgmt.submit({ ...VALID, name: "demo-agent" }, false);
    mgmt.overrideCancel();
    assert.equal(mgmt.pendingFormState(), undefined);
    assert.equal((await mgmt.overrideAccept({ ...VALID, name: "demo-agent" })).status, "no-pending");
    assert.equal(t.saves.length, 0);
    assert.equal(t.welcomeViews, 0, "the form stays");
    assert.equal(mgmt.editingName(), "old");
  });

  it("write failure keeps the edit open (rename key retained) and repushes the entered values", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm({ name: "old", displayName: "", command: "agent-bin" }, "old");
    t.saveResult = { error: "settings write failed" };
    const failed = await mgmt.submit({ ...VALID, name: "renamed" }, false);
    assert.equal(failed.status, "write-failed");
    assert.equal(t.writeErrors.length, 1);
    assert.equal(t.writeErrors[0].error, "settings write failed");
    // corrected resubmit still runs as the SAME rename-aware save
    t.saveResult = { target: "workspace" };
    const ok = await mgmt.submit({ ...VALID, name: "renamed" }, false);
    assert.equal(ok.status, "saved");
    assert.equal(t.saves[1].opts?.deleteOldKey, "old");
    assert.deepEqual(t.notices[0], { code: "agents.saved", params: { name: "renamed", scope: "workspace settings" } });
  });

  it("saving an edit under its own key is a direct save — no override confirm, no rename", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm({ name: "myagent", displayName: "My Agent", command: "my-agent" }, "myagent", ["--acp"]);
    assert.ok(
      t.calls.includes("open-form:myagent:1:myagent"),
      "the form view learns the editing key",
    );
    const outcome = await mgmt.submit({ ...VALID, name: "myagent" }, false);
    assert.equal(outcome.status, "saved");
    assert.equal(t.overrideConfirms.length, 0, "same-key edit never asks for the override");
    assert.equal(t.saves[0].opts, undefined, "same-key save does not delete the key");
    assert.deepEqual(
      t.notices[0],
      { code: "agents.saved", params: { name: "myagent", scope: "user settings" } },
      "edit save reports Saved, not Added",
    );
    assert.ok(t.events.includes("agent_edited"));
    assert.ok(!t.events.includes("agent_added"));
  });

  it("renaming an edit onto another existing agent still confirms the override", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm({ name: "myagent", displayName: "", command: "my-agent" }, "myagent");
    const first = await mgmt.submit({ ...VALID, name: "demo-agent" }, false);
    assert.equal(first.status, "override-confirm");
    assert.equal(t.saves.length, 0);
    const accepted = await mgmt.overrideAccept({ ...VALID, name: "demo-agent" });
    assert.equal(accepted.status, "saved");
    assert.equal(t.saves[0].opts?.deleteOldKey, "myagent", "confirmed rename deletes the old key");
    assert.ok(t.events.includes("agent_edited"), "a confirmed rename is still an edit");
  });

  it("edit prefill carries the stored protocol and omits it when none is stored", () => {
    const t = makePorts([
      DEMO_AGENT,
      { name: "v2agent", agentDefinition: { command: "v2-agent", protocol: "v2" } },
    ]);
    const mgmt = controller(t);
    mgmt.editAgent("v2agent");
    mgmt.editAgent("demo-agent");
    assert.deepEqual(t.prefills, [{ name: "v2agent", protocol: "v2" }, { name: "demo-agent" }]);
  });

  it("stale completion cannot replace the active screen (epoch guard)", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    const origSave = t.repo.saveAgentLiteral!;
    t.repo.saveAgentLiteral = async (values, opts) => {
      const p = origSave(values, opts);
      t.bump(); // a newer flow took the view while the write was in flight
      return p;
    };
    const outcome = await mgmt.submit(VALID, false);
    assert.equal(outcome.status, "stale");
    assert.equal(t.welcomeViews, 0);
    assert.deepEqual(t.notices.map(notice => notice.code), ["agents.added"], "the save is still reported");
    assert.deepEqual(t.events, ["agent_added"]);
  });

  it("a save that ends after the user opened another agent keeps that form's identity", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    const origSave = t.repo.saveAgentLiteral!;
    mgmt.openForm(undefined, "old");
    t.repo.saveAgentLiteral = async (values, opts) => {
      mgmt.editAgent("myagent");
      t.bump();
      return origSave(values, opts);
    };
    await mgmt.submit(VALID, false);
    assert.equal(mgmt.editingName(), "myagent");
    assert.equal(t.notices[0]!.code, "agents.saved", "it was an edit when it was sent");
  });

  it("a second submit while a save is in flight is refused, not queued", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    t.repo.saveAgentLiteral = async (values, opts) => {
      await gate;
      t.saves.push({ values, opts });
      return t.saveResult;
    };
    const first = mgmt.submit(VALID, false);
    const second = await mgmt.submit(VALID, false);
    assert.equal(second.status, "in-flight");
    release();
    assert.equal((await first).status, "saved");
    assert.equal(t.saves.length, 1);
  });

  it("a rejected save resets in-flight, repushes the error, and a retry calls the repository again", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    let attempts = 0;
    const origSave = t.repo.saveAgentLiteral!;
    t.repo.saveAgentLiteral = async (values, opts) => {
      attempts += 1;
      if (attempts === 1) throw new Error("permission denied");
      return origSave(values, opts);
    };
    const failed = await mgmt.submit(VALID, false);
    assert.deepEqual(failed, { status: "write-failed", error: "permission denied" });
    assert.equal(t.writeErrors.length, 1);
    assert.equal(t.writeErrors[0].error, "permission denied");
    assert.equal(t.welcomeViews, 0);
    const logLines = t.calls.filter((c) => c.startsWith("log:"));
    assert.equal(logLines.length, 1);
    assert.ok(logLines[0].includes("permission denied"));
    const retry = await mgmt.submit(VALID, false);
    assert.equal(retry.status, "saved");
    assert.equal(attempts, 2);
  });

  it("a rejected save that raced a newer flow is reported and leaves the view untouched", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    t.repo.saveAgentLiteral = async () => {
      t.bump();
      throw new Error("permission denied");
    };
    const outcome = await mgmt.submit(VALID, false);
    assert.deepEqual(outcome, { status: "stale" });
    assert.equal(t.writeErrors.length, 0);
    assert.deepEqual(t.notices, [{ code: "agents.save-failed", params: { agent: "myagent2", reason: "permission denied" } }]);
    assert.ok(t.calls.some((c) => c.startsWith("log:") && c.includes("permission denied")));
  });

  it("back cancels the pending form and edit, returning to welcome", async () => {
    const t = makePorts();
    const mgmt = controller(t);
    mgmt.openForm(undefined, "old");
    await mgmt.submit({ ...VALID, name: "demo-agent" }, false); // override pending
    mgmt.back();
    assert.equal((await mgmt.overrideAccept({ ...VALID, name: "demo-agent" })).status, "no-pending");
    assert.equal(t.welcomeViews, 1);
  });
});

describe("06.2-23 R02/R07 agentManagementController — removal workflow", () => {
  function handle(apply: () => Promise<{ error?: string; target?: "folder" | "workspace" | "user"; revealed?: "folder" | "workspace" | "user" }>): RemovalHandle {
    return { ok: true, target: "user", apply };
  }

  it("refusals never tear down or write (not-found copy)", async () => {
    const t = makePorts();
    t.removalHandles.set("demo-agent", { ok: false, refuse: "not-found" });
    const mgmt = controller(t);
    const outcome = await mgmt.requestRemoveAgent("demo-agent");
    assert.deepEqual(outcome, { status: "refused", refuse: "not-found" });
    assert.deepEqual(t.infos[0], { code: "agents.remove-not-found", params: { agent: "demo-agent" } });
    assert.ok(!t.calls.some((c) => c.startsWith("teardown")));
  });

  it("visible panel pins the confirmation card with the live-chat count", async () => {
    const t = makePorts();
    t.removalHandles.set("myagent", handle(async () => ({})));
    t.liveChats.set("myagent", 2);
    const mgmt = controller(t);
    const outcome = await mgmt.requestRemoveAgent("myagent");
    assert.equal(outcome.status, "confirm-card");
    assert.deepEqual(mgmt.pendingRemovalCard(), { agentName: "myagent", liveChats: 2 });
  });

  it("confirmation tears the chats down BEFORE the settings write, then reports the actually-written scope", async () => {
    const t = makePorts();
    const order: string[] = [];
    t.removalHandles.set(
      "myagent",
      handle(async () => {
        order.push("write");
        t.calls.push("write");
        return { target: "workspace", revealed: "folder" };
      }),
    );
    t.liveChats.set("myagent", 1);
    t.teardownIds = ["chat-1"];
    const mgmt = controller(t);
    await mgmt.requestRemoveAgent("myagent");
    const outcome = await mgmt.confirmRemoval("myagent");
    assert.equal(outcome.status, "removed");
    assert.ok(t.calls.indexOf("teardown:myagent") < t.calls.indexOf("write"));
    assert.equal(t.afterRemovals.length, 1);
    assert.deepEqual(t.afterRemovals[0], { closedIds: ["chat-1"], shownChatId: "chat-1" });
    assert.ok(t.events.includes("agent_removed"));
    assert.deepEqual(t.notices[0], {
      code: "agents.removed",
      params: { agent: "myagent", scope: "workspace settings", revealed: "folder settings" },
    });
    // the pending card is consumed
    assert.equal(mgmt.pendingRemovalCard(), undefined);
  });

  it("a duplicate or mismatched confirm is a no-op (one consumed confirmation)", async () => {
    const t = makePorts();
    t.removalHandles.set("myagent", handle(async () => ({})));
    const mgmt = controller(t);
    await mgmt.requestRemoveAgent("myagent");
    assert.equal((await mgmt.confirmRemoval("other")).status, "no-pending");
    assert.ok(!t.calls.some((c) => c.startsWith("teardown")));
    const first = await mgmt.confirmRemoval("myagent");
    assert.equal(first.status, "removed");
    assert.equal((await mgmt.confirmRemoval("myagent")).status, "no-pending");
  });

  it("cancel dismisses the card without teardown or write", async () => {
    const t = makePorts();
    t.removalHandles.set("myagent", handle(async () => ({})));
    const mgmt = controller(t);
    await mgmt.requestRemoveAgent("myagent");
    mgmt.cancelRemoval("myagent");
    assert.equal(mgmt.pendingRemovalCard(), undefined);
    assert.ok(t.calls.includes("refresh-welcome"));
    assert.ok(!t.calls.some((c) => c.startsWith("teardown")));
  });

  it("write failure after teardown reports the failure and keeps the view transition to the panel", async () => {
    const t = makePorts();
    t.removalHandles.set(
      "myagent",
      handle(async () => ({ error: "fs broke" })),
    );
    const mgmt = controller(t);
    await mgmt.requestRemoveAgent("myagent");
    const outcome = await mgmt.confirmRemoval("myagent");
    assert.deepEqual(outcome, { status: "write-failed", error: "fs broke" });
    assert.equal(t.afterRemovals.length, 0);
    assert.deepEqual(t.notices[0], {
      code: "agents.remove-failed",
      params: { agent: "myagent", reason: "fs broke" },
    });
  });

  it("removal completion that raced a newer flow is reported and leaves the view alone", async () => {
    const t = makePorts();
    t.removalHandles.set(
      "myagent",
      handle(async () => {
        t.bump();
        return { target: "user" };
      }),
    );
    const mgmt = controller(t);
    await mgmt.requestRemoveAgent("myagent");
    const outcome = await mgmt.confirmRemoval("myagent");
    assert.equal(outcome.status, "stale");
    assert.equal(t.afterRemovals.length, 0);
    assert.deepEqual(t.notices.map(notice => notice.code), ["agents.removed"]);
    assert.ok(t.events.includes("agent_removed"));
  });

  it("hidden panel uses the notification confirm (plural live-chat copy) and honours a decline", async () => {
    const t = makePorts();
    t.visible = false;
    t.liveChats.set("myagent", 2);
    t.removalHandles.set("myagent", handle(async () => ({})));
    const mgmt = controller(t);
    t.confirmAnswer = false;
    const declined = await mgmt.requestRemoveAgent("myagent");
    assert.equal(declined.status, "cancelled");
    assert.ok(t.calls.some((c) => c.startsWith(`confirm:${REMOVE_AGENT_LABEL}:${removalConfirmText("myagent", 2)}`)));
    assert.ok(!t.calls.some((c) => c.startsWith("teardown")));

    t.confirmAnswer = true;
    const accepted = await mgmt.requestRemoveAgent("myagent");
    assert.equal(accepted.status, "removed");
    assert.ok(t.calls.some((c) => c.startsWith("teardown")));
  });

  it("no-adapter is reported, not thrown", async () => {
    const t = makePorts();
    const mgmt = createAgentManagementController({}, t.env, t.view);
    assert.equal((await mgmt.submit(VALID, false)).status, "no-adapter");
    assert.equal((await mgmt.requestRemoveAgent("myagent")).status, "no-adapter");
  });
});
