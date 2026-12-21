// The standalone server's command-dispatcher boundary (messages refactor 3B).
// `channel.ts` runs every authorized command through `run`: a handler that returns
// a `Result`/`Failure` has it raised through the project's MessageCenter, and any
// throw or rejected promise becomes `internal.unexpected` plus a diagnostics entry
// whose sequence number rides the message as `diagnosticRef` ("Details" opens it).
//
// The failure is shown to the acting tab only (`targetTabId`): the other tabs of
// the project did not cause it. Scope: the chat the command names, else the project.

import { errorSummary, failureDiagnosticText, failureText, raiseFailure, raiseUnexpected, runBoundary } from "../messages/boundary.js";
import type { BoundarySink } from "../messages/boundary.js";
import type { Failure } from "../messages/failure.js";
import type { MessageScope } from "../messages/model.js";
import { noticeFrame } from "../messages/noticeFrames.js";
import type { HostMessage } from "../wire/protocol.js";
import type { CommandTarget } from "./authority/types.js";
import type { Diagnostics } from "./diagnostics.js";
import type { ProjectMessageCenters } from "./messageCenters.js";

import type { Log } from "../util/log.js";

export type DispatchBoundaryDeps = {
  /** Absent in hand-built channels: failures then fall back to one unscoped notice. */
  messages?: ProjectMessageCenters;
  diagnostics: Pick<Diagnostics, "record">;
  /** This connection's tab id: the acting tab that sees the message. */
  tabId: string;
  /** The project this connection is bound to, once it is. */
  boundProjectId(): string | undefined;
  post(frame: HostMessage): void;
  log: Log;
};

export type DispatchBoundary = {
  /** Run one handler under the boundary; never throws. */
  run(target: CommandTarget, work: () => unknown): void;
};

/** The scope a command's failure is raised under: its chat, else its project. */
export function scopeOfTarget(target: CommandTarget, boundProjectId: string | undefined): MessageScope | undefined {
  const chatId = "chatId" in target && typeof target.chatId === "string" ? target.chatId : undefined;
  if (chatId !== undefined) {
    const childId = "childId" in target && typeof target.childId === "string" ? target.childId : undefined;
    return childId === undefined ? { kind: "chat", chatId } : { kind: "chat", chatId, childId };
  }
  const projectId = target.projectId ?? boundProjectId;
  return projectId === undefined ? undefined : { kind: "project", projectId };
}

export function createDispatchBoundary(deps: DispatchBoundaryDeps): DispatchBoundary {
  function run(target: CommandTarget, work: () => unknown): void {
    const projectId = target.projectId ?? deps.boundProjectId();
    const scope = scopeOfTarget(target, deps.boundProjectId());
    const chatId = scope?.kind === "chat" ? scope.chatId : undefined;
    const center = projectId === undefined ? undefined : deps.messages?.forProject(projectId);

    function record(outcome: string, detail: string): number | undefined {
      if (projectId === undefined) return undefined;
      return deps.diagnostics.record(projectId, {
        kind: "error",
        outcome,
        detail,
        ...(chatId === undefined ? {} : { chatId }),
      });
    }

    const sink: BoundarySink = {
      failure(failure: Failure): void {
        const technical = failureDiagnosticText(failure);
        const diagnosticRef = technical.length > 0 ? record(failure.code, technical) : undefined;
        if (center === undefined || scope === undefined) {
          deps.post({ ...noticeFrame("boundary.failure", { text: failureText(failure) }), tone: "error" });
          return;
        }
        raiseFailure(center, failure, scope, {
          targetTabId: deps.tabId,
          ...(diagnosticRef === undefined ? {} : { diagnosticRef }),
        });
      },
      unexpected(error: unknown): void {
        const summary = errorSummary(error);
        deps.log.error(`channel: dispatch failed (${summary})`);
        const diagnosticRef = record("internal-unexpected", summary);
        if (center === undefined || scope === undefined) {
          deps.post({ ...noticeFrame("boundary.failure", { text: failureText({ code: "internal.unexpected" }) }), tone: "error" });
          return;
        }
        raiseUnexpected(center, scope, {
          targetTabId: deps.tabId,
          ...(diagnosticRef === undefined ? {} : { diagnosticRef }),
        });
      },
    };
    void runBoundary(work, sink);
  }
  return { run };
}
