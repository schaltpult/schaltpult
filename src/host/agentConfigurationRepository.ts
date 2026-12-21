// Scope-aware agent settings repository — the single module
// that plans and writes `schaltpult.agents`. Pure scope math lives in agentConfig.ts;
// this service owns inspect → plan → apply-with-recheck against a host seam
// the composition root adapts to VS Code configuration. Constructed and
// injected explicitly (no service locator).

import {
  type InspectLike,
  type RemovalPlan,
  type ScopeName,
  planAgentRemoval,
  planAgentWrite,
  scopeObjectFor,
} from "../discovery/agentConfig.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { getCatalog } from "../discovery/catalog.js";
import { noopLog, type Log } from "../util/log.js";

const SCOPE_PRECEDENCE: readonly ScopeName[] = ["folder", "workspace", "user"];

const FOLDER_GONE =
  "the folder scope that defined schaltpult.agents is no longer present; re-open the settings to retry";

/** VS Code-shaped configuration seam; `resource` is a folder Uri (multi-root). */
export type AgentConfigurationHost = {
  inspectAgents(resource?: unknown): InspectLike<unknown>;
  effectiveAgents(resource?: unknown): unknown;
  /** The workspace folder whose own folder scope defines schaltpult.agents, if any. */
  folderDefiningAgents(): { resource: unknown } | undefined;
  writeAgents(
    value: Record<string, AgentDefinition>,
    target: ScopeName,
    resource?: unknown,
  ): Promise<void>;
};

export type AgentWritePlan = {
  name: string;
  agentDefinition: AgentDefinition;
  deleteOldKey?: string;
  target: ScopeName;
  merged: Record<string, AgentDefinition>;
  /** Owning folder captured at plan time — multi-root folder writes land here. */
  folderResource?: unknown;
};

export type WriteApplyResult =
  | { status: "applied"; target: ScopeName }
  | { status: "refused"; reason: string };

export type RemovalApplyResult =
  | { status: "applied"; target: ScopeName; reveals?: ScopeName }
  | { status: "stale"; reason: string }
  | { status: "refused"; reason: string };

export type PlannedRemoval = RemovalPlan & { folderResource?: unknown };

export class AgentConfigurationRepository {
  constructor(
    private readonly host: AgentConfigurationHost,
    private readonly log: Log = noopLog,
  ) {}

  inspect(resource?: unknown): InspectLike<unknown> {
    return this.host.inspectAgents(resource);
  }

  /**
   * Names a removal may legally target: the effective catalog plus every
   * scope's OWN keys (a lower-scope key shadowed by an unrelated
   * higher-scope map is still user configuration).
   */
  removableNames(resource?: unknown): string[] {
    const names = new Set(
      getCatalog({ agents: this.host.effectiveAgents(resource) }, this.log).map((e) => e.name),
    );
    const inspection = this.host.inspectAgents(resource);
    for (const scope of SCOPE_PRECEDENCE) {
      const own = scopeObjectFor(inspection, scope);
      if (own !== undefined) for (const key of Object.keys(own)) names.add(key);
    }
    return [...names];
  }

  planRemoval(name: string, resource?: unknown): PlannedRemoval {
    const plan = planAgentRemoval(
      this.host.inspectAgents(resource),
      name,
      this.removableNames(resource),
      this.log,
    );
    const folderResource =
      plan.ok && plan.target === "folder"
        ? this.host.folderDefiningAgents()?.resource
        : undefined;
    return folderResource === undefined ? plan : { ...plan, folderResource };
  }

  /**
   * Recheck + write after confirmation: re-plans from the CURRENT inspected
   * scope objects so sibling edits made during the confirm/teardown window
   * survive, and refuses (stale) when the key no longer exists.
   */
  async applyRemoval(name: string, folderResource?: unknown): Promise<RemovalApplyResult> {
    const replan = this.planRemoval(name, folderResource);
    if (!replan.ok) {
      return {
        status: "stale",
        reason: `schaltpult.agents changed while the removal was pending; re-run Remove for "${name}".`,
      };
    }
    if (replan.target === "folder") {
      const folder =
        folderResource !== undefined
          ? { resource: folderResource }
          : this.host.folderDefiningAgents();
      if (folder === undefined) return { status: "refused", reason: FOLDER_GONE };
      await this.host.writeAgents(replan.merged, "folder", folder.resource);
    } else {
      await this.host.writeAgents(replan.merged, replan.target);
    }
    return replan.reveals === undefined
      ? { status: "applied", target: replan.target }
      : { status: "applied", target: replan.target, reveals: replan.reveals };
  }

  planWrite(
    name: string,
    agentDefinition: AgentDefinition,
    opts?: { deleteOldKey?: string },
  ): AgentWritePlan {
    const { target, merged } = planAgentWrite(this.host.inspectAgents(), name, agentDefinition, this.log, opts);
    const folderResource =
      target === "folder" ? this.host.folderDefiningAgents()?.resource : undefined;
    return {
      name,
      agentDefinition,
      ...(opts?.deleteOldKey !== undefined ? { deleteOldKey: opts.deleteOldKey } : {}),
      target,
      merged,
      ...(folderResource !== undefined ? { folderResource } : {}),
    };
  }

  /** Write with the same recheck guarantee as removals — the panel's
   * override confirmation can be interleaved with hand settings edits. */
  async applyWrite(plan: AgentWritePlan): Promise<WriteApplyResult> {
    const current = this.planWrite(
      plan.name,
      plan.agentDefinition,
      plan.deleteOldKey !== undefined ? { deleteOldKey: plan.deleteOldKey } : undefined,
    );
    if (current.target === "folder") {
      // Recheck: resolve the folder from CURRENT host state — a folder
      // scope that vanished during the confirm window refuses instead of
      // writing through a stale planned resource.
      const folder = this.host.folderDefiningAgents();
      if (folder === undefined) return { status: "refused", reason: FOLDER_GONE };
      await this.host.writeAgents(current.merged, "folder", folder.resource);
      return { status: "applied", target: "folder" };
    }
    await this.host.writeAgents(current.merged, current.target);
    return { status: "applied", target: current.target };
  }
}
