// Focused agent-management workflow controller. Owns the
// pending form / entered values / save-in-progress / removal-confirmation
// workflow state. Repository adapters own writes; the panel owns visible
// transitions and message delivery. Ports are narrow — never a PanelDeps-wide
// shared bag — and this module stays vscode-free so it is unit-testable
// directly (P4 "Agent-management owns form/confirmation workflow").

import {
  validateLiteralAgentForm,
  type AgentLiteralFormValues,
  type LiteralFormErrors,
} from "../discovery/agentConfig.js";
import type { CatalogEntry } from "../discovery/catalog.js";
import { isAgentProtocol, type AgentProtocol } from "../domain/agentProtocol.js";
import type { CommandNotice } from "../messages/catalog.js";
import { errorMessage } from "../util/errorMessage.js";
import type { Log } from "../util/log.js";

/** Result of the removal adapter: a refusal, or a plan whose `apply` writes. */
export type RemovalHandle =
  | {
      ok: true;
      target: "folder" | "workspace" | "user";
      /** `revealed` reports the lower scope an override removal made
       * effective again — absent when nothing was shadowed. */
      apply(): Promise<{
        error?: string;
        target?: "folder" | "workspace" | "user";
        revealed?: "folder" | "workspace" | "user";
      }>;
    }
  | { ok: false; refuse: "not-found" };

export type SaveLiteralResult =
  | { target: "folder" | "workspace" | "user" }
  | { error: string };

export type FormPrefill = { name: string; displayName: string; command: string; protocol?: AgentProtocol };

/** Write adapters (repository side): exact-argv save and removal planning. */
export type AgentManagementRepository = {
  /** Literal-array write adapter — the exact ordered argv, no tokenization. */
  saveAgentLiteral?(
    values: AgentLiteralFormValues,
    opts?: { deleteOldKey?: string },
  ): Promise<SaveLiteralResult>;
  /** Removal adapter: plan now, write only after the confirmed
   * teardown. `apply` is the post-teardown settings write. */
  removeAgent?(name: string): Promise<RemovalHandle>;
};

/** Host facts the workflow needs; no pane/view access leaks in. */
export type AgentManagementEnvironment = {
  catalogEntry(name: string): CatalogEntry | undefined;
  catalogHasName(name: string): boolean;
  liveChatsOf(agentName: string): number;
  /** Teardown-before-write. Returns the closed chat ids, those among them
   * whose agent did not stop, and the chat that owned the visible view when
   * the teardown began. */
  teardownAgentChats(
    agentName: string,
  ): Promise<{ closedIds: string[]; failedIds: string[]; shownChatId: string; survivor?: string }>;
  /** Confirm seam for a hidden panel (non-modal notification). */
  confirm(message: string, confirmLabel: string): Promise<boolean>;
  panelVisible(): boolean;
  /** Count-only events. */
  event(name: "agent_added" | "agent_edited" | "agent_removed"): void;
  /** Refusal/lookup sentences (4G): catalog codes; the panel owns the surface. */
  info: CommandNotice;
};

/** Visible transitions — every one is a 1–3 line panel callback. */
export type AgentManagementView = {
  /** Post the add-form view (fresh open or error-free re-push); `editing`
   * is the settings key when the form is an edit. */
  openFormView(prefill?: FormPrefill, exactArgs?: string[], editing?: string): void;
  /** Re-push the form with inline errors; entered values kept. */
  repushFormErrors(values: AgentLiteralFormValues, errors: LiteralFormErrors): void;
  /** Same-key override confirm card. */
  repushOverrideConfirm(values: AgentLiteralFormValues): void;
  /** Enter the transitioning flow; returns the captured epoch to guard on. */
  beginTransitioning(): number;
  currentEpoch(): number;
  /** Write failure: re-push the form with the command error; the edit stays open. */
  repushWriteError(values: AgentLiteralFormValues, error: string): void;
  showWelcome(): void;
  refreshWelcome(): void;
  /** Post-write visible transition (focus first chat or welcome). */
  afterRemoval(closedIds: string[], shownChatId: string, survivor?: string): void;
  /** Confirmation sentence (4G): a catalog code, raised through the panel. */
  notify: CommandNotice;
  log: Log;
};

type SaveOutcome =
  | { status: "saved"; name: string; target: "folder" | "workspace" | "user" }
  | { status: "validation-failed" }
  | { status: "override-confirm" }
  | { status: "write-failed"; error: string }
  | { status: "stale" }
  | { status: "in-flight" }
  | { status: "no-pending" }
  | { status: "no-adapter" };

type RemovalApplyOutcome =
  /** A chat's agent did not stop; the definition stays. */
  | { status: "teardown-failed"; error: string }
  | {
      status: "removed";
      target: "folder" | "workspace" | "user";
      revealed?: "folder" | "workspace" | "user";
    }
  | { status: "write-failed"; error: string }
  | { status: "stale" }
  | { status: "no-pending" };

type RemovalRequestOutcome =
  | RemovalApplyOutcome
  | { status: "refused"; refuse: "not-found" }
  | { status: "confirm-card" }
  | { status: "no-adapter" }
  | { status: "cancelled" };

const scopeLabel = (target: "folder" | "workspace" | "user"): string =>
  target === "user"
    ? "user settings"
    : target === "workspace"
      ? "workspace settings"
      : "folder settings";

export function createAgentManagementController(
  repo: AgentManagementRepository,
  env: AgentManagementEnvironment,
  view: AgentManagementView,
) {
  /** Form values awaiting an override-accept confirmation. */
  let pendingForm: { values: AgentLiteralFormValues } | undefined;
  /** Original settings key when the form is open as an edit (rename). */
  let editingName: string | undefined;
  /** Agent awaiting a removal confirmation (host-owned). */
  /** The removal the user is asked about, with its plan (applied after teardown). */
  let pendingRemoval:
    | { agentName: string; plan: Extract<RemovalHandle, { ok: true }> }
    | undefined;
  /** Save-in-progress: a second submit while the write is awaited is refused,
   * never queued on top of a half-settled form state. */
  let saveInFlight = false;

  function openForm(
    prefill: FormPrefill | undefined,
    editing: string | undefined,
    exactArgs?: string[],
  ): void {
    pendingForm = undefined;
    editingName = editing;
    view.openFormView(prefill, exactArgs, editing);
  }

  /** Edit prefill; a malformed stored args vector is an explicit error,
   * never guessed values. */
  function editAgent(name: string): void {
    const entry = env.catalogEntry(name);
    if (!entry) {
      env.info("agents.edit-not-found", { agent: name });
      return;
    }
    const args = entry.agentDefinition.args ?? [];
    const scalars: FormPrefill = {
      name: entry.name,
      displayName: entry.agentDefinition.displayName ?? "",
      command: entry.agentDefinition.command,
      ...(isAgentProtocol(entry.agentDefinition.protocol) ? { protocol: entry.agentDefinition.protocol } : {}),
    };
    // Local on purpose: the entry is already catalogued and typed; this
    // guards only the argv element type and reports by staying on the form.
    if (!args.every((a) => typeof a === "string")) {
      env.info("agents.edit-bad-args", { agent: name });
      openForm(scalars, entry.name);
      return;
    }
    openForm(scalars, entry.name, args as string[]);
  }

  async function performWrite(
    values: AgentLiteralFormValues,
    deleteOldKey: string | undefined,
  ): Promise<SaveOutcome> {
    if (repo.saveAgentLiteral === undefined) {
      view.log.warn("panel: no saveAgentLiteral adapter configured");
      return { status: "no-adapter" };
    }
    const e0 = view.beginTransitioning();
    const wasEdit = editingName !== undefined;
    /** The user went elsewhere: say what happened, but leave the view alone. */
    const left = (): boolean => view.currentEpoch() !== e0;
    saveInFlight = true;
    let result: SaveLiteralResult;
    try {
      result = await repo.saveAgentLiteral(
        values,
        deleteOldKey !== undefined ? { deleteOldKey } : undefined,
      );
    } catch (error) {
      result = { error: errorMessage(error) };
      view.log.error(`panel: save failed for "${values.name}": ${result.error}`);
    } finally {
      saveInFlight = false;
    }
    if ("error" in result) {
      if (left()) {
        view.notify("agents.save-failed", { agent: values.name, reason: result.error });
        return { status: "stale" };
      }
      // editingName is kept — the re-pushed form is still the same edit; a
      // corrected resubmit must run as the same rename-aware save.
      view.repushWriteError(values, result.error);
      return { status: "write-failed", error: result.error };
    }
    const stale = left();
    if (!stale) {
      editingName = undefined;
      view.showWelcome();
    }
    env.event(wasEdit ? "agent_edited" : "agent_added");
    view.notify(wasEdit ? "agents.saved" : "agents.added", {
      name: values.name,
      scope: scopeLabel(result.target),
    });
    if (stale) return { status: "stale" };
    return { status: "saved", name: values.name, target: result.target };
  }

  async function submit(
    values: AgentLiteralFormValues,
    isOverride: boolean,
  ): Promise<SaveOutcome> {
    if (saveInFlight) return { status: "in-flight" };
    pendingForm = undefined; // every submit replaces the question of the one before
    const trimmed = { ...values, name: values.name.trim() };
    const verdict = validateLiteralAgentForm(trimmed);
    if (!verdict.ok) {
      view.repushFormErrors(values, verdict.errors); // original values kept
      return { status: "validation-failed" };
    }
    // Saving the edit under its own key is an update, not an override —
    // only a collision with a DIFFERENT agent confirms.
    if (env.catalogHasName(trimmed.name) && trimmed.name !== editingName && !isOverride) {
      pendingForm = { values: trimmed };
      view.repushOverrideConfirm(trimmed);
      return { status: "override-confirm" };
    }
    const deleteOldKey =
      editingName !== undefined && editingName !== trimmed.name
        ? editingName
        : undefined;
    return performWrite(trimmed, deleteOldKey);
  }

  /** Override accept consumes the ONE pending confirmation and saves what the
   * form shows now. The confirmation holds only for the name the question
   * named; with any other name this is an ordinary save. */
  async function overrideAccept(values: AgentLiteralFormValues): Promise<SaveOutcome> {
    const confirmed = pendingForm?.values.name;
    if (confirmed === undefined) return { status: "no-pending" };
    return submit(values, values.name.trim() === confirmed);
  }

  /** Override cancel: nothing is saved; the view keeps the form as typed. */
  function overrideCancel(): void {
    pendingForm = undefined;
  }

  function back(): void {
    pendingForm = undefined;
    editingName = undefined;
    view.showWelcome();
  }

  async function performRemoval(
    agentName: string,
    plan: Extract<RemovalHandle, { ok: true }>,
  ): Promise<RemovalApplyOutcome> {
    pendingRemoval = undefined;
    const { closedIds, failedIds, shownChatId, survivor } = await env.teardownAgentChats(agentName);
    // The teardown's own closed → welcome transition may bump the
    // epoch — re-baseline AFTER it so the guard only rejects a NEWER flow
    // racing the settings write.
    const e1 = view.currentEpoch();
    // An agent that may still be running keeps its definition, as in the web app.
    if (failedIds.length > 0) {
      const error = `${failedIds.length} chat${failedIds.length === 1 ? "" : "s"} did not stop.`;
      view.notify("agents.remove-failed", { agent: agentName, reason: error });
      view.afterRemoval(closedIds, shownChatId, survivor);
      return { status: "teardown-failed", error };
    }
    const write = await plan.apply(); // setting key deleted AFTER teardown
    const stale = view.currentEpoch() !== e1;
    if (write.error !== undefined) {
      view.log.error(`panel: remove write failed for "${agentName}": ${write.error}`);
      view.notify("agents.remove-failed", { agent: agentName, reason: write.error });
      return stale ? { status: "stale" } : { status: "write-failed", error: write.error };
    }
    if (!stale) view.afterRemoval(closedIds, shownChatId, survivor);
    env.event("agent_removed");
    // Label from the scope apply() actually wrote — the re-plan inside
    // apply may resolve a different target than the pre-confirm plan.
    // Removing an override makes the lower scope's agent definition effective
    // again — the outcome is stated, never silent.
    const writtenTarget = write.target ?? plan.target;
    view.notify("agents.removed", {
      agent: agentName,
      scope: scopeLabel(writtenTarget),
      ...(write.revealed === undefined ? {} : { revealed: scopeLabel(write.revealed) }),
    });
    if (stale) return { status: "stale" };
    return write.revealed === undefined
      ? { status: "removed", target: writtenTarget }
      : { status: "removed", target: writtenTarget, revealed: write.revealed };
  }

  /** Removal request: refusal, quantified message, hybrid
   * non-modal confirm (pinned card when visible, notification when
   * hidden). */
  async function requestRemoveAgent(agentName: string): Promise<RemovalRequestOutcome> {
    if (repo.removeAgent === undefined) {
      view.log.warn("panel: no removeAgent adapter configured");
      return { status: "no-adapter" };
    }
    const plan = await repo.removeAgent(agentName);
    if (!plan.ok) {
      // Refusal-with-explanation, never a write or teardown.
      env.info("agents.remove-not-found", { agent: agentName });
      return { status: "refused", refuse: plan.refuse };
    }
    const liveChats = env.liveChatsOf(agentName);
    if (env.panelVisible()) {
      pendingRemoval = { agentName, plan };
      view.showWelcome(); // the card pins to the welcome view
      return { status: "confirm-card" };
    }
    // Non-modal notification; dismissal = cancel.
    const message =
      liveChats > 0
        ? `Removing ${agentName} stops its ${liveChats} running chat${liveChats === 1 ? "" : "s"}.`
        : `Remove agent ${agentName}?`;
    if (await env.confirm(message, "Remove agent")) {
      return performRemoval(agentName, plan);
    }
    return { status: "cancelled" };
  }

  /** welcome/remove-confirm: consumes the pending plan (one confirmation). */
  async function confirmRemoval(agentName: string): Promise<RemovalApplyOutcome> {
    const pending = pendingRemoval;
    if (pending === undefined || pending.agentName !== agentName) {
      return { status: "no-pending" };
    }
    return performRemoval(agentName, pending.plan);
  }

  /** welcome/remove-cancel: dismiss the pinned card. */
  function cancelRemoval(agentName: string): void {
    if (pendingRemoval?.agentName === agentName) {
      pendingRemoval = undefined;
      view.refreshWelcome();
    }
  }

  return {
    openForm,
    editAgent,
    submit,
    overrideAccept,
    overrideCancel,
    back,
    requestRemoveAgent,
    confirmRemoval,
    cancelRemoval,
    /** The pinned removal card for the welcome view, if a confirm is pending. */
    pendingRemovalCard(): { agentName: string; liveChats: number } | undefined {
      if (pendingRemoval === undefined) return undefined;
      return {
        agentName: pendingRemoval.agentName,
        liveChats: env.liveChatsOf(pendingRemoval.agentName),
      };
    },
    /** Validator-facing snapshots (PanelHostState). */
    editingName(): string | undefined {
      return editingName;
    },
    pendingFormState(): { values: AgentLiteralFormValues } | undefined {
      return pendingForm;
    },
    pendingRemoveAgentName(): string | undefined {
      return pendingRemoval?.agentName;
    },
  };
}
