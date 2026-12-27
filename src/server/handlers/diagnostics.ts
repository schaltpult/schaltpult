// 8E1: diagnostics, traffic and report handlers out of attachView.
// The moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. No module-scope mutable state.

import type { ServerFrame } from "../../wire/standaloneFrames.js";
import type { AuthorizedOf } from "../authority/types.js";
import type { ProjectRuntimes } from "../projects.js";
import type { StandalonePorts } from "../standalonePorts.js";
import type { StandaloneReport } from "../standaloneReport.js";
import type { ConnectionState } from "../connectionState.js";
import type { ConnectionAccess } from "../connectionAccess.js";

import type { Log } from "../../util/log.js";
export const DIAGNOSTICS_COMMANDS = [
  "diagnostics/read",
  "traffic/read",
  "traffic/enable",
  "traffic/disable",
  "traffic/clear",
  "report/read",
] as const;

export type DiagnosticsCommand = (typeof DIAGNOSTICS_COMMANDS)[number];
type DiagnosticsAuthorized = AuthorizedOf<DiagnosticsCommand>;

/** The connection facts and ports this family reads. The reassigned connection
 * facts are the shared `state` record (N-2), so a read is always the live value. */
export type DiagnosticsHandlersCtx = {
  readonly deps: {
    readonly projects: ProjectRuntimes;
    readonly ports: StandalonePorts;
    readonly reportFor?: (projectId: string | undefined) => Promise<StandaloneReport>;
  };
  readonly send: (message: ServerFrame) => void;
  readonly log: Log;
  readonly state: Pick<ConnectionState, "boundProjectId">;
} & Pick<ConnectionAccess, "runSafely">;

export type DiagnosticsHandlers = {
  /** `envelope` is read only by diagnostics/read (its optional chat filter). */
  handle(authorized: DiagnosticsAuthorized, envelope: Record<string, unknown>): void;
};

export function createDiagnosticsHandlers(ctx: DiagnosticsHandlersCtx): DiagnosticsHandlers {
  function handle(authorized: DiagnosticsAuthorized, envelope: Record<string, unknown>): void {
    switch (authorized.command) {
      case "diagnostics/read": {
        // The connection may read only the project its own
        // authority bound. A forged/unknown/foreign claim is answered
        // with one explicit refusal frame (never a dropped command), and still
        // carries no project data.
        // Project-optional like the other two reads — resolve the claim
        // from the binding, and answer an unclaimed/foreign request explicitly.
        const claimed = authorized.target.projectId;
        const projectId = claimed ?? ctx.state.boundProjectId ?? null;
        const foreign = ctx.state.boundProjectId !== undefined && ctx.state.boundProjectId !== projectId;
        const unknown = projectId !== null && ctx.deps.projects.get(projectId) === undefined;
        if (projectId === null || foreign || unknown) {
          // Name the refusal class so the view can show "select a
          // project" for an unbound connection instead of a project refusal.
          const reason = projectId === null ? "unbound" : unknown ? "unknown" : "foreign";
          ctx.log.warn(`channel: diagnostics/read refused — ${reason}`);
          ctx.send({
            t: "diagnostics",
            projectId,
            refused: true,
            reason,
            entries: [],
            truncated: { project: 0, chat: 0 },
            limits: { project: 0, chat: 0 },
          });
          return;
        }
        const chatId = typeof envelope.chatId === "string" && envelope.chatId.length > 0 ? envelope.chatId : undefined;
        const snapshot = ctx.deps.ports.diagnostics.read(projectId, chatId);
        ctx.send({
          t: "diagnostics",
          projectId,
          entries: snapshot?.entries ?? [],
          truncated: snapshot?.truncated ?? { project: 0, chat: 0 },
          limits: snapshot?.limits ?? { project: 0, chat: 0 },
        });
        return;
      }
      case "traffic/read": {
        // A claim for another or unknown project is
        // answered explicitly with no lines; an unbound read is legal and
        // says so. Capture stays off for every read.
        // A bound connection that omits the project claim still reads
        // its own bound ring; only a genuinely unbound connection is project-less.
        const projectId = authorized.target.projectId ?? ctx.state.boundProjectId ?? null;
        if (projectId === null) {
          ctx.send({ t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false });
          return;
        }
        const foreign = ctx.state.boundProjectId !== undefined && ctx.state.boundProjectId !== projectId;
        const unknown = ctx.deps.projects.get(projectId) === undefined;
        if (foreign || unknown) {
          ctx.log.warn(`channel: traffic/read refused — ${unknown ? "unknown project" : "the connection is bound to another project"}`);
          ctx.send({ t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false, refused: true });
          return;
        }
        const snapshot = ctx.deps.ports.traffic.read(projectId);
        ctx.send({
          t: "traffic",
          projectId,
          enabled: snapshot?.enabled ?? false,
          lines: snapshot?.lines ?? [],
          dropped: snapshot?.dropped ?? 0,
          bound: true,
        });
        return;
      }
      case "traffic/enable":
      case "traffic/disable":
      case "traffic/clear": {
        // Authority already refused a foreign/unknown target; the ring here
        // belongs to this connection's bound project.
        const projectId = authorized.target.projectId;
        const snapshot = authorized.command === "traffic/clear"
          ? ctx.deps.ports.traffic.clear(projectId)
          : ctx.deps.ports.traffic.setEnabled(projectId, authorized.command === "traffic/enable");
        ctx.send({
          t: "traffic",
          projectId,
          enabled: snapshot.enabled,
          lines: snapshot.lines,
          dropped: snapshot.dropped,
          bound: true,
        });
        return;
      }
      case "report/read": {
        // The report is a claim-vs-bound carve-out —
        // the handler answers every authorized session instead of letting the
        // authority drop a forged, unknown or foreign claim. Project sections
        // are served only for the bound project; a refusal still carries the
        // server facts (never project data).
        const reportFor = ctx.deps.reportFor;
        if (reportFor === undefined) {
          ctx.log.warn("channel: report/read unavailable — no report source wired");
          ctx.send({ t: "report", failed: true });
          return;
        }
        const claimed = authorized.target.projectId;
        // A bound connection that omits the claim still reads its own
        // bound project; only a genuinely unbound connection is project-less.
        const target = claimed ?? ctx.state.boundProjectId ?? null;
        const foreign = ctx.state.boundProjectId !== undefined && ctx.state.boundProjectId !== target;
        const unknown = target !== null && ctx.deps.projects.get(target) === undefined;
        ctx.runSafely("report/read", (async () => {
          try {
            if (target !== null && (foreign || unknown)) {
              ctx.log.warn(`channel: report/read refused — ${unknown ? "unknown project" : "the connection is bound to another project"}`);
              ctx.send({ t: "report", ...(await reportFor(undefined)), refused: true });
              return;
            }
            ctx.send({ t: "report", ...(await reportFor(target ?? undefined)) });
          } catch (error) {
            // A failing report source must still answer the control.
            // A source failure is not an authorization refusal.
            ctx.log.error(`channel: report/read failed (${error instanceof Error ? error.message : String(error)})`);
            ctx.send({ t: "report", failed: true });
          }
        })());
        return;
      }
    }
  }
  return { handle };
}
