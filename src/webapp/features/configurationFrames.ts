// Configuration frame handlers and advertised-options parsing. The pending
// editor/use-current flags live in one shared record so every writer and the
// frame answers read the same state.

import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import {
  AGENT_MANAGEMENT_COPY as COPY, managementFacts, overrideRemovedText, refusedText, removalCompleteText, savedText,
  type AgentRemovalPlan, type AgentScope, type ConfigurationEntry, type ConfigurationFacts, type OutcomeText, type RejectedFrame,
} from "../../presentation/agentManagement.js";
import type { ConfigurationViewState } from "./configurationView.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import type { FrameHandlers } from "../../client/frameHandler.js";
import type { ConfigurationFrame, ServerFrameOf } from "../../wire/standaloneFrames.js";
import { isObjectLike } from "../../util/guards.js";
import { missingAgentDefinitionSentence } from "../../messages/missingAgentDefinition.js";

export type ConfigurationPendingState = {
  editorOpen: { name: string; raw: boolean } | undefined;
  useCurrent: boolean;
};

/** Reads the advertised session options per agent; empty results are omitted. */
export function parseAdvertisedOptions(raw: unknown): Record<string, AdvertisedSessionOption[]> | undefined {
  if (!isObjectLike(raw)) return undefined;
  const out: Record<string, AdvertisedSessionOption[]> = {};
  for (const [agentName, value] of Object.entries(raw)) {
    if (!Array.isArray(value)) continue;
    const options: AdvertisedSessionOption[] = [];
    for (const entry of value) {
      if (!isObjectLike(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") continue;
      options.push({ id: entry.id, name: entry.name });
    }
    if (options.length > 0) out[agentName] = options;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export type ConfigurationFramesCtx = {
  readonly ctx: {
    readonly session: Pick<ViewSessionState, "selection">;
    refreshLauncher(): void;
    showRefusal(reason: string): void;
  };
  readonly configurationFacts: Map<string, ConfigurationFacts>;
  readonly state: ConfigurationViewState;
  readonly pending: ConfigurationPendingState;
  currentConfigurationFacts(): ConfigurationFacts | undefined;
  rememberManagementEntries(projectId: string, entries: ConfigurationEntry[]): void;
  renderConfigurationList(): void;
  openConfigurationEditor(entry?: ConfigurationEntry, raw?: boolean): void;
  useCurrentConfigurationValue(): void;
  closeConfigurationForm(): void;
  setConfigurationStatus(text: string, result: string): void;
  /** Shows or withdraws "changed in another tab" for the open draft. */
  syncConfigurationChangedNotice(): void;
  settleSave(): { current: boolean; edited: boolean };
  continueFromSaved(name: string, scope: AgentScope, revision: string): void;
  updateConfigurationPreview(): void;
  renderRejectedRemoval(message: RejectedFrame): void;
  renderConfigurationConflict(message: RejectedFrame): void;
  renderRemovalPlan(plan: AgentRemovalPlan, renewed: boolean): void;
  hideRemovalPlan(): void;
  renderRemovalPartial(message: ServerFrameOf<"configuration/removal-partial">): void;
  refreshConfiguration(): Promise<void>;
};

/** Frames by `t`; each frame type has exactly one handler. */
export function createConfigurationFrameHandlers(port: ConfigurationFramesCtx): FrameHandlers<ConfigurationFrame["t"]> {
  const {
    ctx, configurationFacts, state, pending: pendingState, rememberManagementEntries, renderConfigurationList,
    openConfigurationEditor, useCurrentConfigurationValue, closeConfigurationForm, setConfigurationStatus,
    syncConfigurationChangedNotice, settleSave, continueFromSaved, updateConfigurationPreview, renderRejectedRemoval,
    renderConfigurationConflict, renderRemovalPlan, hideRemovalPlan, renderRemovalPartial,
    refreshConfiguration, currentConfigurationFacts,
  } = port;

  const show = ({ text, result }: OutcomeText): void => setConfigurationStatus(text, result);

  return {
    "configuration/management": (message) => {
      const selection = ctx.session.selection;
      const projectId = message.projectId ?? GLOBAL_FACTS_KEY;
      const facts = managementFacts(message);
      const { entries } = facts;
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      rememberManagementEntries(projectId, entries);
      configurationFacts.set(projectId, { ...facts, ...(advertisedOptions !== undefined ? { advertisedOptions } : {}) });
      const isCurrent = selection.kind === "present" ? projectId === selection.projectId : projectId === GLOBAL_FACTS_KEY;
      if (isCurrent) {
        renderConfigurationList();
        if (pendingState.editorOpen !== undefined) {
          const pending = pendingState.editorOpen;
          pendingState.editorOpen = undefined;
          const entry = entries.find(candidate => candidate.name === pending.name);
          if (entry === undefined) {
            closeConfigurationForm();
            setConfigurationStatus(COPY.gone, "refused");
          } else {
            openConfigurationEditor(entry, pending.raw);
          }
        } else if (pendingState.useCurrent) {
          pendingState.useCurrent = false;
          useCurrentConfigurationValue();
        }
      }
    },
    "configuration/effective": (message) => {
      const selection = ctx.session.selection;
      const { projectId, entries } = message;
      // Per-project keying: another project's snapshot never rewrites this
      // project's overrides or the open form.
      if (selection.kind === "present" && projectId !== selection.projectId) return;
      const existing = configurationFacts.get(projectId);
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      configurationFacts.set(projectId, {
        revision: message.revision,
        entries,
        storeState: existing?.storeState,
        diagnostics: existing?.diagnostics,
        ...(advertisedOptions !== undefined ? { advertisedOptions } : {}),
      });
      renderConfigurationList();
      if (selection.kind === "present" && projectId === selection.projectId) ctx.refreshLauncher();
      if (state.configurationDraft !== undefined) {
        // Facts update only — never re-render or replace an open form.
        syncConfigurationChangedNotice();
        updateConfigurationPreview();
      }
    },
    "configuration/saved": (message) => {
      const { current, edited } = settleSave();
      const saved = savedText(message, currentConfigurationFacts()?.entries.find(entry => entry.name === message.name));
      if (current && edited && message.entryRevision !== null) {
        continueFromSaved(message.name, message.scope, message.entryRevision);
        show({ ...saved, text: `${saved.text} ${COPY.laterEdits}` });
      } else {
        show(saved);
        // Another draft may be open by now; it is not the one that was saved.
        if (current || state.configurationDraft === undefined) closeConfigurationForm();
      }
      void refreshConfiguration();
      ctx.refreshLauncher();
    },
    "configuration/rejected": (message) => {
      const forDraft = message.operation !== "remove" && settleSave().current;
      const refused = refusedText(message);
      if (refused !== undefined) return show(refused);
      if (!forDraft) {
        renderRejectedRemoval(message);
        setConfigurationStatus(message.operation === "remove" ? "Not removed — the entry changed in another tab." : "Not saved — the entry changed in another tab.", "stale");
      } else {
        renderConfigurationConflict(message);
        setConfigurationStatus("Not saved — the entry changed in another tab.", "stale");
      }
    },
    "configuration/removal-plan": (message) => {
      renderRemovalPlan(message.plan, false);
      setConfigurationStatus("Review the removal scope, then confirm.", "planned");
    },
    "configuration/removal-renewed": (message) => {
      renderRemovalPlan(message.plan, true);
      setConfigurationStatus(COPY.renewed, "renewed");
    },
    "configuration/removal-refused": (message) => {
      hideRemovalPlan();
      setConfigurationStatus(COPY.notRemovable(message.name), "refused");
    },
    "configuration/removal-complete": (message) => {
      hideRemovalPlan();
      show(removalCompleteText(message));
      void refreshConfiguration();
      ctx.refreshLauncher();
    },
    "configuration/removal-partial": (message) => {
      renderRemovalPartial(message);
      setConfigurationStatus("Removal incomplete — see the outcome.", "partial");
    },
    "configuration/removal-inert": () => {
      hideRemovalPlan();
      setConfigurationStatus(COPY.inert, "inert");
    },
    "configuration/removal-cancelled": () => {
      hideRemovalPlan();
      setConfigurationStatus("Removal cancelled.", "cancelled");
    },
    "configuration/removed": (message) => {
      hideRemovalPlan();
      show(overrideRemovedText(message));
      void refreshConfiguration();
      ctx.refreshLauncher();
    },
    "configuration/missing-agent-definition": (message) => {
      // A stale launch click names the removed agent definition
      // and points at the management surface; nothing spawns.
      ctx.showRefusal(missingAgentDefinitionSentence(message.name, message.hint));
    },
  };
}
