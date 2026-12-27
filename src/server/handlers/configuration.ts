// 8E1: configuration handlers out of attachView, including the 8C
// removal plan/confirm/cancel flow. The moved bodies are the pre-extraction
// text; only closure access became `ctx.*`. `computeRemovalPlan`,
// `executeRemoval` and `sortedAffected` move with their only callers;
// `sameAgentRemovalPlan` stays in channel (test/serverRemoval.test.ts imports
// it from there) and is reached through ctx. No module-scope mutable state.

import type { AgentRemovalPlan, ServerFrame, ServerFrameOf } from "../../wire/standaloneFrames.js";
import type { AgentDefinitionRemoveRequest, AgentDefinitionSaveRequest, AgentDefinitionStoreStatus } from "../agentDefinitions.js";
import type { MutationResult } from "../agentDefinitionStoreSupport.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ConfigLayer } from "../../wire/browserCommands.js";
import type { EffectiveAgentDefinition } from "../../discovery/catalog.js";
import type { ProjectConsentStore } from "../consentStore.js";
import {
  armRemovalPlan,
  beginRemoval,
  clearRemovalPlan,
  confirmableRemoval,
  finishRemoval,
  noRemoval,
  type PendingRemoval,
  type RemovalState,
} from "../confirmationState.js";
import { configurationSnapshotRevision } from "../projectEvents.js";
import { advertisedOptionsField } from "../advertisedOptions.js";
import type { ProjectRuntimes } from "../projects.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";

import type { Log } from "../../util/log.js";
export const CONFIGURATION_COMMANDS = [
  "configuration/read",
  "configuration/agent-definition-save",
  "configuration/agent-definition-remove",
  "configuration/agent-remove-plan",
  "configuration/agent-remove-confirm",
  "configuration/agent-remove-cancel",
] as const;

export type ConfigurationCommand = (typeof CONFIGURATION_COMMANDS)[number];
type ConfigurationAuthorized = AuthorizedOf<ConfigurationCommand>;

/** The connection facts and broadcasts this family reads. The reassigned connection
 * facts are the shared `state` record (N-2), so a read is always the live value. */
export type ConfigurationHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    snapshotFor(projectId: string | undefined): Promise<EffectiveAgentDefinition[]>;
    statusFor?(projectId: string | undefined): Promise<AgentDefinitionStoreStatus>;
    saveAgentDefinition(request: AgentDefinitionSaveRequest): Promise<MutationResult>;
    removeAgentDefinition(request: AgentDefinitionRemoveRequest): Promise<MutationResult>;
    allProjectIds?(): string[];
    consentFor?(projectId: string): ProjectConsentStore | undefined;
  };
  readonly send: (message: ServerFrame) => void;
  readonly log: Log;
  publishEffective(projectId: string, changed: string[]): void;
  publishEffectiveEverywhere(changed: string[]): void;
  sameAgentRemovalPlan(a: AgentRemovalPlan, b: AgentRemovalPlan): boolean;
  readonly state: Pick<ConnectionState, "boundProjectId">;
} & Pick<ConnectionAccess, "runSafely">;

export type ConfigurationHandlers = {
  handle(authorized: ConfigurationAuthorized): void;
  /** The scoped agent-removal plan and its in-flight write (this module's
   * per-connection state; read for inspection only). */
  removalState(): RemovalState;
};

export function sortedAffected(affected: AgentRemovalPlan["affected"]): AgentRemovalPlan["affected"] {
  return [...affected]
    .map(group => ({ projectId: group.projectId, chatIds: [...group.chatIds].sort() }))
    .sort((a, b) => a.projectId.localeCompare(b.projectId));
}

export function createConfigurationHandlers(ctx: ConfigurationHandlersCtx): ConfigurationHandlers {
  /** The scoped agent-removal plan and its in-flight write. */
  let removalState: RemovalState = noRemoval();
  /**
   * Compute the defining scope, the exact affected set and
   * what the removal reveals. The affected set is always intersected with the
   * per-project defining scope — never derived from the agent name alone.
   */
  async function computeRemovalPlan(
    name: string,
    scope: ConfigLayer,
    projectId: string,
  ): Promise<{ ok: true; pending: PendingRemoval } | { ok: false; reason: "not-found" | "config-error" }> {
    const entries = await ctx.deps.snapshotFor(projectId);
    const entry = entries.find(candidate => candidate.name === name);
    if (entry === undefined) return { ok: false, reason: "not-found" };
    const layer = scope === "global" ? entry.layers.global : entry.layers.project;
    if (layer === undefined) return { ok: false, reason: "not-found" };
    const affected: AgentRemovalPlan["affected"] = [];
    for (const runtime of [...ctx.deps.projects.all()].sort((a, b) => a.projectId.localeCompare(b.projectId))) {
      if (scope === "project" && runtime.projectId !== projectId) continue;
      if (scope === "global") {
        // Only projects whose defining scope IS the global inherit it; a
        // project override keeps its own chats running.
        const current = (await ctx.deps.snapshotFor(runtime.projectId)).find(candidate => candidate.name === name);
        if (current === undefined || current.scope !== "global") continue;
      }
      const chatIds = (runtime.application()?.registry.all() ?? [])
        .filter(chat => chat.agentName === name)
        .map(chat => chat.chatId)
        .sort();
      affected.push({ projectId: runtime.projectId, chatIds });
    }
    const reveals: AgentRemovalPlan["reveals"] = scope === "project"
      ? entry.layers.global !== undefined ? "global" : "none"
      : "none";
    return {
      ok: true,
      pending: {
        plan: {
          name,
          scope,
          ...(scope === "project" ? { projectId } : {}),
          entryRevision: layer.revision,
          revision: configurationSnapshotRevision(entries),
          affected: sortedAffected(affected),
          reveals,
        },
        tuple: {
          command: layer.agentDefinition.command,
          args: [...(layer.agentDefinition.args ?? [])],
          ...(layer.agentDefinition.env !== undefined ? { env: { ...layer.agentDefinition.env } } : {}),
        },
      },
    };
  }

  /**
   * Ordering is retire → write removal → revoke the exact
   * tuple grant(s) → broadcast. A failed retirement deletes nothing; a failed
   * write after retirement is reported truthfully, never as a rollback.
   */
  async function executeRemoval(pending: PendingRemoval): Promise<ServerFrameOf<"configuration/removal-partial" | "configuration/removal-complete">> {
    const plan = pending.plan;
    const closed: string[] = [];
    const failed: Array<{ chatId: string; reason: string }> = [];
    for (const group of plan.affected) {
      if (group.chatIds.length === 0) continue;
      const runtime = ctx.deps.projects.get(group.projectId);
      if (runtime === undefined) continue;
      const outcome = await runtime.stoppedChats.retireAgentChats(plan.name, group.chatIds);
      closed.push(...outcome.closed);
      failed.push(...outcome.failed);
    }
    if (failed.length > 0) {
      return {
        t: "configuration/removal-partial",
        name: plan.name,
        scope: plan.scope,
        stage: "retirement",
        reason: "retirement failed",
        survivors: failed.map(entry => entry.chatId),
        closed,
        entryRemoved: false,
        grantsRevoked: false,
      };
    }
    const removal = await ctx.deps.removeAgentDefinition({
      projectId: plan.projectId ?? ctx.state.boundProjectId!,
      scope: plan.scope,
      name: plan.name,
      expectedRevision: plan.entryRevision,
    });
    if (!removal.ok) {
      return {
        t: "configuration/removal-partial",
        name: plan.name,
        scope: plan.scope,
        stage: "write",
        reason: removal.reason,
        survivors: [],
        closed,
        entryRemoved: false,
        grantsRevoked: false,
        processesStopped: closed.length,
      };
    }
    const revoked: string[] = [];
    const revokeFailures: Array<{ projectId: string; reason: string }> = [];
    // A global tuple can be granted to a project that overrides it
    // (granted before the override existed). Revoke the exact tuple on every
    // project that can hold a grant; unrelated tuples are untouched.
    const targets = plan.scope === "global"
      ? new Set([...ctx.deps.projects.all().map(runtime => runtime.projectId), ...(ctx.deps.allProjectIds?.() ?? [])])
      : new Set(plan.affected.map(group => group.projectId));
    for (const projectId of targets) {
      const consent = ctx.deps.projects.get(projectId)?.consent ?? ctx.deps.consentFor?.(projectId);
      if (consent === undefined) continue;
      consent.revoke(plan.name, pending.tuple);
      try {
        await consent.flush();
        revoked.push(projectId);
      } catch (error) {
        revokeFailures.push({ projectId, reason: error instanceof Error ? error.message : String(error) });
      }
    }
    for (const group of plan.affected) ctx.publishEffective(group.projectId, [plan.name]);
    return {
      t: "configuration/removal-complete",
      name: plan.name,
      scope: plan.scope,
      closed,
      revealed: plan.reveals,
      revoked,
      ...(revokeFailures.length > 0 ? { revokeFailures } : {}),
    };
  }

  function handle(authorized: ConfigurationAuthorized): void {
    switch (authorized.command) {
      case "configuration/read": {
        // The same authorized management surface over the
        // authenticated socket. Binding happens before the snapshot resolves,
        // so a tab is already subscribed for the next accepted mutation.
        const projectId = authorized.target.projectId;
        ctx.runSafely("configuration/read", (async () => {
          const entries = await ctx.deps.snapshotFor(projectId ?? undefined);
          const status = ctx.deps.statusFor === undefined ? undefined : await ctx.deps.statusFor(projectId ?? undefined);
          const runtime = projectId === null ? undefined : ctx.deps.projects.get(projectId);
          ctx.send({
            t: "configuration/management",
            projectId,
            revision: configurationSnapshotRevision(entries),
            // Env included: a direct, session-bound response — never a
            // broadcast snapshot.
            entries,
            ...advertisedOptionsField(
              runtime === undefined ? undefined : (agentName) => runtime.stores().options.get(agentName),
              entries.map(entry => entry.name),
            ),
            ...(status === undefined ? {} : {
              source: status.source,
              store: { state: status.state },
              diagnostics: status.diagnostics,
            }),
          });
        })());
        return;
      }
      case "configuration/agent-definition-save": {
        // The payload was strictly validated
        // by the authority chain; the layer owns its own FIFO + CAS.
        const target = authorized.target;
        const payload = authorized.payload;
        ctx.runSafely("configuration/agent-definition-save", ctx.deps.saveAgentDefinition({
          // A global write is project-less; the resolver ignores the id there.
          projectId: target.projectId ?? "",
          scope: payload.scope,
          name: payload.name,
          agentDefinition: payload.agentDefinition,
          expectedRevision: payload.expectedRevision,
        }).then(result => {
          if (result.ok) {
            ctx.send({
              t: "configuration/saved",
              name: payload.name,
              scope: result.scope,
              entryRevision: result.entryRevision,
              revision: result.revision,
            });
            // Every tab bound to this project learns the new facts;
            // the requesting tab receives the snapshot too (harmless, and it
            // proves the broadcast revision).
            if (payload.scope === "global") ctx.publishEffectiveEverywhere([payload.name]);
            else if (target.projectId !== null) ctx.publishEffective(target.projectId, [payload.name]);
          } else {
            ctx.send({
              t: "configuration/rejected",
              operation: "save",
              name: payload.name,
              reason: result.reason,
              scope: result.scope,
              entryRevision: result.entryRevision,
              revision: result.revision,
              current: result.current,
              ...(result.diagnostic !== undefined ? { diagnostic: result.diagnostic } : {}),
            });
          }
        }));
        return;
      }
      case "configuration/agent-definition-remove": {
        // Remove override deletes only the project entry. Live
        // processes keep running; exactly the removed tuple's grant is revoked.
        const target = authorized.target;
        const payload = authorized.payload;
        ctx.runSafely("configuration/agent-definition-remove", (async () => {
          const entries = await ctx.deps.snapshotFor(target.projectId ?? undefined);
          const entry = entries.find(candidate => candidate.name === payload.name);
          const tuple = entry?.layers.project?.agentDefinition;
          const result = await ctx.deps.removeAgentDefinition({
            projectId: target.projectId!,
            scope: payload.scope,
            name: payload.name,
            expectedRevision: payload.expectedRevision,
          });
          if (!result.ok) {
            ctx.send({
              t: "configuration/rejected",
              operation: "remove",
              name: payload.name,
              reason: result.reason,
              scope: result.scope,
              entryRevision: result.entryRevision,
              revision: result.revision,
              current: result.current,
              ...(result.diagnostic !== undefined ? { diagnostic: result.diagnostic } : {}),
            });
            return;
          }
          const runtime = target.projectId === null ? undefined : ctx.deps.projects.get(target.projectId);
          const revokeFailures: Array<{ projectId: string; reason: string }> = [];
          if (tuple !== undefined && runtime !== undefined) {
            runtime.consent.revoke(payload.name, tuple);
            try {
              await runtime.consent.flush();
            } catch (error) {
              const reason = error instanceof Error ? error.message : String(error);
              ctx.log.error(`channel: override removal revoked in memory but not durably (${reason})`);
              revokeFailures.push({ projectId: target.projectId!, reason });
            }
          }
          ctx.send({
            t: "configuration/removed",
            name: payload.name,
            scope: "project",
            entryRevision: result.entryRevision,
            revision: result.revision,
            revealed: entry?.layers.global !== undefined ? "global" : "none",
            grantsRevoked: revokeFailures.length === 0,
            ...(revokeFailures.length > 0 ? { revokeFailures } : {}),
          });
          ctx.publishEffective(target.projectId!, [payload.name]);
        })());
        return;
      }
      case "configuration/agent-remove-plan": {
        const projectId = authorized.target.projectId!;
        const payload = authorized.payload;
        ctx.runSafely("configuration/agent-remove-plan", computeRemovalPlan(payload.name, payload.scope, projectId).then(result => {
          if (!result.ok) {
            removalState = clearRemovalPlan(removalState);
            ctx.send({ t: "configuration/removal-refused", projectId, name: payload.name, scope: payload.scope, reason: result.reason });
            return;
          }
          removalState = armRemovalPlan(removalState, result.pending);
          ctx.send({ t: "configuration/removal-plan", projectId, plan: result.pending.plan });
        }));
        return;
      }
      case "configuration/agent-remove-confirm": {
        // Recompute before the first destructive effect. Any
        // change renews the shown plan and tears down nothing; a repeated or
        // stale confirm with no pending plan is inert.
        const payload = authorized.payload;
        const pending = confirmableRemoval(removalState, payload.name);
        if (pending === undefined) {
          ctx.send({ t: "configuration/removal-inert", name: payload.name });
          return;
        }
        removalState = beginRemoval(removalState);
        ctx.runSafely("configuration/agent-remove-confirm", (async () => {
          // A renewal keeps the fresh plan pending for the next confirmation;
          // every terminal outcome consumes it.
          let keepPending = false;
          try {
            const fresh = await computeRemovalPlan(pending.plan.name, pending.plan.scope, pending.plan.projectId ?? authorized.target.projectId!);
            if (!fresh.ok) {
              ctx.send({ t: "configuration/removal-refused", projectId: authorized.target.projectId, name: payload.name, scope: pending.plan.scope, reason: fresh.reason });
              return;
            }
            if (!ctx.sameAgentRemovalPlan(pending.plan, fresh.pending.plan)) {
              removalState = armRemovalPlan(removalState, fresh.pending);
              keepPending = true;
              ctx.send({ t: "configuration/removal-renewed", name: payload.name, plan: fresh.pending.plan });
              return;
            }
            const outcome = await executeRemoval(fresh.pending);
            ctx.send(outcome);
          } finally {
            removalState = finishRemoval(removalState, keepPending);
          }
        })());
        return;
      }
      case "configuration/agent-remove-cancel": {
        removalState = clearRemovalPlan(removalState);
        ctx.send({ t: "configuration/removal-cancelled" });
        return;
      }
    }
  }
  return { handle, removalState: () => removalState };
}
