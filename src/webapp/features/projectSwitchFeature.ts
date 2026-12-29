// Leave this tab's project for another one. The app ends and a new one starts in
// the same document (`page.ts`): the server and the session storage hold what
// belongs to each project, and the new app knows nothing of the old one.

import type { ClientHttp, KeyValueStore } from "../../client/ports.js";
import { clearSwitchTarget, writeSwitchTarget, type SwitchTarget } from "../../client/switchTarget.js";
import type { ViewSessionState } from "../../client/viewSessionState.js";
import { fieldsOf } from "../../util/guards.js";
import type { ConnectionPort } from "../featurePorts.js";

export const DISCARD_EDITS_QUESTION = "Discard unsaved changes and switch project?";

export type SwitchOutcome =
  /** The tab is on its way; nothing in this app matters any more. */
  | { kind: "leaving" }
  /** The user kept the unsaved edits. */
  | { kind: "stayed" }
  | { kind: "refused"; reason: string };

type ProjectSwitchFeatureCtx = Pick<ConnectionPort, "connectionIsUsable"> & {
  readonly http: ClientHttp;
  readonly storage: KeyValueStore;
  readonly session: Pick<ViewSessionState, "selection">;
  /** Edits of agent management or settings that only this app holds. */
  hasUnsavedEdits(): boolean;
  confirm(question: string): boolean;
  /** The reading position waits for a pause before it is sent. */
  flushChatAnchor(): void;
  /** Take no input for the chat, whose connection ends; the result undoes it. */
  holdInput(): () => void;
  /** Free this tab's place in the old project, after everything sent before. */
  release(projectId: string): Promise<void>;
  rememberProject(projectId: string, canonicalDir: string): void;
  /** The remembered chat belongs to the old project; the result puts it back. */
  forgetStoredChat(): () => void;
  /** End this app; the next one goes to the stored target. */
  restart(target: SwitchTarget, canonicalDir: string): void;
};

type ProjectSwitchFeature = {
  switchProject(target: SwitchTarget): Promise<SwitchOutcome>;
};

export function createProjectSwitchFeature(ctx: ProjectSwitchFeatureCtx): ProjectSwitchFeature {
  let running = false;

  async function leaveFor(target: SwitchTarget): Promise<SwitchOutcome> {
    // Text typed while offline exists only in this app.
    if (!ctx.connectionIsUsable()) return { kind: "refused", reason: "not connected to the server" };
    if (ctx.hasUnsavedEdits() && !ctx.confirm(DISCARD_EDITS_QUESTION)) return { kind: "stayed" };
    // Opened before leaving: a project that is gone leaves the user where they are.
    const response = await ctx.http("/api/projects/open", { method: "POST", json: { projectId: target.projectId } });
    const answer = fieldsOf(await response.json().catch(() => undefined));
    if (!response.ok || typeof answer.canonicalDir !== "string") {
      return { kind: "refused", reason: typeof answer.error === "string" ? answer.error : "the project could not be opened" };
    }
    if (!ctx.connectionIsUsable()) return { kind: "refused", reason: "not connected to the server" };
    if (!writeSwitchTarget(ctx.storage, target)) {
      return { kind: "refused", reason: "this browser stores nothing for the page; open the project in a new tab" };
    }
    const previous = ctx.session.selection;
    const rememberChat = ctx.forgetStoredChat();
    ctx.rememberProject(target.projectId, answer.canonicalDir);
    ctx.flushChatAnchor();
    // Whatever is typed or sent from here on would reach nobody.
    const takeInput = ctx.holdInput();
    try {
      if (previous.kind === "present") await ctx.release(previous.projectId);
      ctx.restart(target, answer.canonicalDir);
    } catch (error) {
      takeInput();
      clearSwitchTarget(ctx.storage);
      if (previous.kind === "present") ctx.rememberProject(previous.projectId, previous.canonicalDir);
      rememberChat();
      throw error;
    }
    return { kind: "leaving" };
  }

  return {
    async switchProject(target) {
      if (running) return { kind: "stayed" };
      running = true;
      let outcome: SwitchOutcome;
      try {
        outcome = await leaveFor(target);
      } catch {
        outcome = { kind: "refused", reason: "the open request failed" };
      }
      running = outcome.kind === "leaving";
      return outcome;
    },
  };
}
