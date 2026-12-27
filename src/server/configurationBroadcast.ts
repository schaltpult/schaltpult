// Configuration and settings broadcast: the effective-configuration and
// settings snapshots published to every subscribed tab of the affected
// projects. The connection's bound project is read through the shared record.

import type { EffectiveAgentDefinition } from "../discovery/catalog.js";
import type { SettingsChannelDeps } from "./channelDeps.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import { configurationSnapshotRevision, toConfigurationSnapshot, type ProjectEvents } from "./projectEvents.js";
import type { ProjectRuntimes } from "./projects.js";
import { settingsSnapshotRevision, toSettingsProjection, type SettingsKey } from "./settings.js";
import { advertisedOptionsField } from "./advertisedOptions.js";

export type ConfigurationBroadcastCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly projectEvents: ProjectEvents;
    snapshotFor(projectId: string | undefined): Promise<EffectiveAgentDefinition[]>;
    readonly settings?: SettingsChannelDeps;
    allProjectIds?(): string[];
  };
  readonly conn: Pick<ConnectionState, "boundProjectId">;
  postAgents(force?: boolean): void;
} & Pick<ConnectionAccess, "runSafely">;

export function createConfigurationBroadcast(ctx: ConfigurationBroadcastCtx) {
  /** Publish the fresh effective facts to every tab of one project. */
  function publishEffective(projectId: string, changed: string[]): void {
    ctx.runSafely("configuration broadcast", ctx.deps.snapshotFor(projectId).then(entries => {
      const runtime = ctx.deps.projects.get(projectId);
      ctx.deps.projectEvents.publish(projectId, {
        t: "configuration/effective",
        projectId,
        revision: configurationSnapshotRevision(entries),
        entries: toConfigurationSnapshot(entries),
        changed,
        ...advertisedOptionsField(
          runtime === undefined ? undefined : (agentName) => runtime.stores().options.get(agentName),
          entries.map(entry => entry.name),
        ),
      });
    }));
    // An agent definition mutation changes the effective catalog behind the
    // browser Agents tree — re-project it for the bound connection.
    if (ctx.conn.boundProjectId === projectId) ctx.postAgents();
  }

  /** A global write changes every project without an override. */
  function publishEffectiveEverywhere(changed: string[]): void {
    for (const projectId of ctx.deps.projectEvents.projectIds()) publishEffective(projectId, changed);
  }

  function settingsProjectionFor(projectId: string | undefined): { revision: string; settings: ReturnType<typeof toSettingsProjection> } | undefined {
    if (ctx.deps.settings === undefined) return undefined;
    const settings = toSettingsProjection(ctx.deps.settings.resolve(projectId));
    return { revision: settingsSnapshotRevision(settings), settings };
  }

  /** Publish the scoped settings snapshot to one project. */
  function publishSettingsEffective(projectId: string, changed: SettingsKey[]): void {
    const projection = settingsProjectionFor(projectId);
    if (projection === undefined) return;
    ctx.deps.projectEvents.publish(projectId, {
      t: "settings/effective",
      projectId,
      revision: projection.revision,
      settings: projection.settings,
      changed,
    });
  }

  /** Every project that could hold live chats or bound tabs. */
  function settingsProjectCandidates(): string[] {
    const ids = new Set<string>(ctx.deps.projectEvents.projectIds());
    for (const projectId of ctx.deps.allProjectIds?.() ?? []) ids.add(projectId);
    for (const runtime of ctx.deps.projects.all()) ids.add(runtime.projectId);
    return [...ids];
  }

  /** A global write reaches only projects whose
   * defining scope for the changed key IS global; a project override shields
   * the project's chats from both the broadcast and the watchdog refresh. */
  function publishSettingsEverywhere(changed: SettingsKey[]): void {
    const settings = ctx.deps.settings;
    if (settings === undefined) return;
    for (const projectId of settingsProjectCandidates()) {
      const effective = settings.resolve(projectId);
      const applies = changed.filter(key => effective[key].scope !== "project");
      if (applies.length === 0) continue;
      publishSettingsEffective(projectId, applies);
      settings.refreshInactivity(projectId);
    }
  }

  /** A project write changes only that project. */
  function publishSettingsScoped(projectId: string, changed: SettingsKey[]): void {
    if (ctx.deps.settings === undefined) return;
    publishSettingsEffective(projectId, changed);
    ctx.deps.settings.refreshInactivity(projectId);
  }

  return {
    publishEffective,
    publishEffectiveEverywhere,
    settingsProjectionFor,
    publishSettingsEverywhere,
    publishSettingsScoped,
  };
}
