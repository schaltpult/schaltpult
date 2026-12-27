// 8E1: settings read/save/remove handlers out of attachView. The moved
// bodies are the pre-extraction text; only closure access became `ctx.*`.
// `settleSettingsResult` moves with its only callers. No module-scope mutable
// state.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ConfigLayer } from "../../wire/browserCommands.js";
import type { SettingsKey } from "../settings.js";
import { type toSettingsProjection } from "../settings.js";
import type { SettingsMutationResult } from "../settingsStore.js";
import type { ConnectionAccess } from "../connectionAccess.js";

import type { PermissionRules } from "../../chat/permissionRules.js";
import type { PermissionRulesAnswer } from "../../wire/protocol.js";
import type { Log } from "../../util/log.js";
export const SETTINGS_COMMANDS = [
  "settings/read",
  "settings/save",
  "settings/remove",
  "settings/permission-rules",
  "settings/permission-rule-remove",
] as const;

export type SettingsCommand = (typeof SETTINGS_COMMANDS)[number];
type SettingsAuthorized = AuthorizedOf<SettingsCommand>;

/** The connection facts and broadcasts this family reads. Reassigned closure
 * variables are functions, so the call site reads the live value. */
export type SettingsHandlersCtx = {
  readonly deps: {
    readonly permissionRules?: PermissionRules;
    readonly settings?: {
      save(request: {
        projectId: string;
        scope: ConfigLayer;
        key: SettingsKey;
        value: unknown;
        expectedRevision: string | null;
      }): Promise<SettingsMutationResult>;
      remove(request: {
        projectId: string;
        scope: ConfigLayer;
        key: SettingsKey;
        expectedRevision: string | null;
      }): Promise<SettingsMutationResult>;
    };
  };
  readonly send: (message: ServerFrame) => void;
  readonly log: Log;
  settingsProjectionFor(projectId: string | undefined): {
    revision: string;
    settings: ReturnType<typeof toSettingsProjection>;
  } | undefined;
  publishSettingsEverywhere(changed: SettingsKey[]): void;
  publishSettingsScoped(projectId: string, changed: SettingsKey[]): void;
} & Pick<ConnectionAccess, "runSafely">;

export type SettingsHandlers = {
  handle(authorized: SettingsAuthorized): void;
};

export function createSettingsHandlers(ctx: SettingsHandlersCtx): SettingsHandlers {
  /** The shared tail of `settings/save` and `settings/remove`.
   * A success sends the operation's own frame first, then publishing follows it. */
  function settleSettingsResult(
    operation: "save" | "remove",
    request: { scope: ConfigLayer; key: SettingsKey; projectId: string | null },
    result: SettingsMutationResult,
  ): void {
    if (result.ok) {
      ctx.send({
        t: operation === "save" ? "settings/saved" : "settings/removed",
        scope: request.scope,
        key: request.key,
        entryRevision: result.entryRevision,
        revision: result.revision,
      });
      // The affected projects learn the new facts, and their live watchdogs
      // re-derive the threshold in the same path.
      if (request.scope === "global") ctx.publishSettingsEverywhere([request.key]);
      else if (request.projectId !== null) ctx.publishSettingsScoped(request.projectId, [request.key]);
      return;
    }
    ctx.send({
      t: "settings/rejected",
      operation,
      scope: request.scope,
      key: request.key,
      reason: result.reason,
      entryRevision: result.entryRevision,
      revision: result.revision,
      current: result.current,
      ...(result.diagnostic !== undefined ? { diagnostic: result.diagnostic } : {}),
    });
  }

  function handle(authorized: SettingsAuthorized): void {
    switch (authorized.command) {
      case "settings/read": {
        // The authorized settings management projection. No
        // panel intent, no mutation; validated forms only (raw is never sent).
        const projectId = authorized.target.projectId;
        const settings = ctx.deps.settings;
        if (settings === undefined) { ctx.log.warn("channel: settings/read — settings surface is not wired"); return; }
        const projection = ctx.settingsProjectionFor(projectId ?? undefined);
        if (projection === undefined) return;
        ctx.send({
          t: "settings/management",
          projectId,
          revision: projection.revision,
          settings: projection.settings,
        });
        return;
      }
      case "settings/permission-rules":
      case "settings/permission-rule-remove": {
        const { projectId } = authorized.target;
        const rules = ctx.deps.permissionRules;
        if (rules === undefined || projectId === null) { ctx.log.warn(`channel: ${authorized.command} — no permission rules here`); return; }
        const answer = (rulesAnswer: PermissionRulesAnswer): void => ctx.send({ t: "permission-rules", projectId, ...rulesAnswer });
        if (authorized.command === "settings/permission-rules") answer(rules.list(projectId));
        else ctx.runSafely(authorized.command, rules.remove(projectId, authorized.payload.id).then(answer));
        return;
      }
      case "settings/save": {
        // Strict payload already validated by
        // the authority chain; the layer owns its own FIFO + per-key CAS.
        const target = authorized.target;
        const payload = authorized.payload;
        const settings = ctx.deps.settings;
        if (settings === undefined) { ctx.log.warn("channel: settings/save — settings surface is not wired"); return; }
        ctx.runSafely("settings/save", settings.save({
          // A global write is project-less; the store ignores the id there.
          projectId: target.projectId ?? "",
          scope: payload.scope,
          key: payload.key,
          value: payload.value,
          expectedRevision: payload.expectedRevision,
        }).then(result => {
          settleSettingsResult("save", { scope: payload.scope, key: payload.key, projectId: target.projectId }, result);
        }));
        return;
      }
      case "settings/remove": {
        // Removal deletes the layer's entry — a project
        // removal restores global inheritance, a global removal the default.
        const target = authorized.target;
        const payload = authorized.payload;
        const settings = ctx.deps.settings;
        if (settings === undefined) { ctx.log.warn("channel: settings/remove — settings surface is not wired"); return; }
        ctx.runSafely("settings/remove", settings.remove({
          projectId: target.projectId ?? "",
          scope: payload.scope,
          key: payload.key,
          expectedRevision: payload.expectedRevision,
        }).then(result => {
          settleSettingsResult("remove", { scope: payload.scope, key: payload.key, projectId: target.projectId }, result);
        }));
        return;
      }
    }
  }
  return { handle };
}
