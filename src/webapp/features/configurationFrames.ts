// Configuration frame handlers. The state transitions live in the shared
// client core; this module maps frames to it and to the drawer's renderers.

import type { AdvertisedSessionOption } from "../../domain/acpProjection.js";
import { AGENT_MANAGEMENT_COPY as COPY, managementFacts, type OutcomeText } from "../../presentation/agentManagement.js";
import { GLOBAL_FACTS_KEY } from "../globalFacts.js";
import type { FrameHandlers } from "../../client/frameHandler.js";
import type { ConfigurationFrame } from "../../wire/standaloneFrames.js";
import { isObjectLike } from "../../util/guards.js";
import { missingAgentDefinitionSentence } from "../../messages/missingAgentDefinition.js";
import type { ConfigurationPort } from "./configurationPort.js";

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

/** Frames by `t`; each frame type has exactly one handler. */
export function createConfigurationFrameHandlers(port: ConfigurationPort): FrameHandlers<ConfigurationFrame["t"]> {
  const {
    ctx, core, state, pending: pendingState, rememberManagementEntries, renderConfigurationList,
    openConfigurationEditor, useCurrentConfigurationValue, closeConfigurationForm, setConfigurationStatus,
    syncConfigurationChangedNotice, continueFromSaved, updateConfigurationPreview, renderRejectedRemoval,
    renderConfigurationConflict, renderRemovalPlan, hideRemovalPlan, renderRemovalPartial,
    refreshConfiguration,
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
      core.setFacts(projectId, { ...facts, ...(advertisedOptions !== undefined ? { advertisedOptions } : {}) });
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
      const existing = core.factsOf(projectId);
      const advertisedOptions = parseAdvertisedOptions(message.advertisedOptions);
      core.setFacts(projectId, {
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
      const { current, edited, saved } = core.settleSaved(message);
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
      const result = core.reject(message);
      if (result.refused !== undefined) return show(result.refused);
      const forDraft = message.operation !== "remove" && result.current;
      if (!forDraft) {
        renderRejectedRemoval(result.removalConflict!);
        setConfigurationStatus(message.operation === "remove" ? "Not removed — the entry changed in another tab." : "Not saved — the entry changed in another tab.", "stale");
      } else {
        renderConfigurationConflict(result.conflict!);
        setConfigurationStatus("Not saved — the entry changed in another tab.", "stale");
      }
    },
    "configuration/removal-plan": (message) => {
      core.applyPlan(message.plan, false);
      renderRemovalPlan(message.plan, false);
      setConfigurationStatus("Review the removal scope, then confirm.", "planned");
    },
    "configuration/removal-renewed": (message) => {
      core.applyPlan(message.plan, true);
      renderRemovalPlan(message.plan, true);
      setConfigurationStatus(COPY.renewed, "renewed");
    },
    "configuration/removal-refused": (message) => {
      const outcome = core.removalRefused(message.name);
      hideRemovalPlan();
      setConfigurationStatus(outcome.text, "refused");
    },
    "configuration/removal-complete": (message) => {
      const outcome = core.removalComplete(message);
      hideRemovalPlan();
      show({ text: outcome.text, result: outcome.result });
      void refreshConfiguration();
      ctx.refreshLauncher();
    },
    "configuration/removal-partial": (message) => {
      core.removalPartial(message);
      renderRemovalPartial(message);
      setConfigurationStatus("Removal incomplete — see the outcome.", "partial");
    },
    "configuration/removal-inert": () => {
      const outcome = core.removalInert();
      hideRemovalPlan();
      setConfigurationStatus(outcome.text, "inert");
    },
    "configuration/removal-cancelled": () => {
      const outcome = core.removalCancelled();
      hideRemovalPlan();
      setConfigurationStatus(outcome.text, "cancelled");
    },
    "configuration/removed": (message) => {
      const outcome = core.overrideRemoved(message);
      hideRemovalPlan();
      show({ text: outcome.text, result: outcome.result });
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
