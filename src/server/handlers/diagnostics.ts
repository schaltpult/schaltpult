// 8E1: diagnostics, traffic and report handlers out of attachView.
// The moved bodies are the pre-extraction text; only closure access became
// `ctx.*`. No module-scope mutable state.

import type { AuthorizedOf } from "../authority/types.js";
import type { ViewChannelDeps, ViewPort } from "../channelDeps.js";

import { errorMessage } from "../../util/errorMessage.js";
export const DIAGNOSTICS_COMMANDS = [
  "diagnostics/read",
  "traffic/read",
  "traffic/enable",
  "traffic/disable",
  "traffic/clear",
  "report/read",
] as const;

type DiagnosticsCommand = (typeof DIAGNOSTICS_COMMANDS)[number];
type DiagnosticsAuthorized = AuthorizedOf<DiagnosticsCommand>;

/** The connection facts and ports this family reads. The reassigned connection
 * facts are the shared `state` record (N-2), so a read is always the live value. */
export type DiagnosticsHandlersCtx = {
  readonly deps: Pick<ViewChannelDeps, "projects" | "ports" | "reportFor">;
  readonly state: Pick<ViewPort["state"], "boundProjectId">;
} & Pick<ViewPort, "send" | "log" | "runSafely">;

export type DiagnosticsHandlers = {
  /** `envelope` is read only by diagnostics/read (its optional chat filter). */
  handle(authorized: DiagnosticsAuthorized, envelope: Record<string, unknown>): void;
};

export type ProjectClaim =
  | { readonly projectId: string; readonly refusal: undefined }
  | { readonly projectId: null; readonly refusal: "unbound" }
  | { readonly projectId: string; readonly refusal: "unknown" | "foreign" };

/** The claimed-vs-bound project policy shared by the project-optional reads.
 * An omitted claim falls back to the binding; an unbound claim is "unbound",
 * then an unknown project, then a foreign one (the same refusal precedence). */
export function resolveProjectClaim(
  claimed: string | null,
  boundProjectId: string | undefined,
  projectExists: (projectId: string) => boolean,
): ProjectClaim {
  const projectId = claimed ?? boundProjectId ?? null;
  if (projectId === null) return { projectId, refusal: "unbound" };
  if (!projectExists(projectId)) return { projectId, refusal: "unknown" };
  if (boundProjectId !== undefined && boundProjectId !== projectId) return { projectId, refusal: "foreign" };
  return { projectId, refusal: undefined };
}

export function createDiagnosticsHandlers(ctx: DiagnosticsHandlersCtx): DiagnosticsHandlers {
  const projectExists = (projectId: string): boolean => ctx.deps.projects.get(projectId) !== undefined;

  function handle(authorized: DiagnosticsAuthorized, envelope: Record<string, unknown>): void {
    switch (authorized.command) {
      case "diagnostics/read": {
        // The connection may read only the project its own
        // authority bound. A forged/unknown/foreign claim is answered
        // with one explicit refusal frame (never a dropped command), and still
        // carries no project data.
        // Project-optional like the other two reads — resolve the claim
        // from the binding, and answer an unclaimed/foreign request explicitly.
        const claim = resolveProjectClaim(authorized.target.projectId, ctx.state.boundProjectId, projectExists);
        if (claim.refusal !== undefined) {
          // Name the refusal class so the view can show "select a
          // project" for an unbound connection instead of a project refusal.
          ctx.log.warn(`channel: diagnostics/read refused — ${claim.refusal}`);
          ctx.send({
            t: "diagnostics",
            projectId: claim.projectId,
            refused: true,
            reason: claim.refusal,
            entries: [],
            truncated: { project: 0, chat: 0 },
            limits: { project: 0, chat: 0 },
          });
          return;
        }
        const projectId = claim.projectId;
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
        const claim = resolveProjectClaim(authorized.target.projectId, ctx.state.boundProjectId, projectExists);
        if (claim.projectId === null) {
          ctx.send({ t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false });
          return;
        }
        if (claim.refusal !== undefined) {
          ctx.log.warn(`channel: traffic/read refused — ${claim.refusal === "unknown" ? "unknown project" : "the connection is bound to another project"}`);
          ctx.send({ t: "traffic", projectId: null, enabled: false, lines: [], dropped: 0, bound: false, refused: true });
          return;
        }
        const projectId = claim.projectId;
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
        // A bound connection that omits the claim still reads its own
        // bound project; only a genuinely unbound connection is project-less.
        const claim = resolveProjectClaim(authorized.target.projectId, ctx.state.boundProjectId, projectExists);
        const target = claim.projectId;
        ctx.runSafely("report/read", (async () => {
          try {
            if (claim.refusal !== undefined && claim.refusal !== "unbound") {
              ctx.log.warn(`channel: report/read refused — ${claim.refusal === "unknown" ? "unknown project" : "the connection is bound to another project"}`);
              ctx.send({ t: "report", ...(await reportFor(undefined)), refused: true });
              return;
            }
            ctx.send({ t: "report", ...(await reportFor(target ?? undefined)) });
          } catch (error) {
            // A failing report source must still answer the control.
            // A source failure is not an authorization refusal.
            ctx.log.error(`channel: report/read failed (${errorMessage(error)})`);
            ctx.send({ t: "report", failed: true });
          }
        })());
        return;
      }
    }
  }
  return { handle };
}
