// Which chat to stop when the server asks, and what its end keeps.

import type { CardSummary } from "../agentOverview/contract.js";
import { framesOf, type ShellFrames } from "../client/frameHandler.js";
import type { ClientCommand } from "../wire/clientCommands.js";
import type { ComposerPort, StopDecision } from "./client.js";

export type StopDecisionFeature = {
  readonly frames: ShellFrames;
  current(): StopDecision | undefined;
  answer(stop: boolean): void;
  /** A chat view closed: the question about it is gone. */
  closed(): void;
  /** The connection is gone and answers with it. */
  disconnected(): void;
};

export function createStopDecision(deps: {
  /** A `chat/close-stop` or `chat/close-keep` under the offline policy. */
  post(message: Extract<ClientCommand, { command: "chat/close-stop" | "chat/close-keep" }>): void;
  tell(text: string): void;
  keep(title: string, text: string): void;
  composer: Pick<ComposerPort, "text" | "takeStored">;
  currentChatId(): string | undefined;
  lastCards(): readonly CardSummary[] | undefined;
  endOwner(chatId: string): void;
  /** Close the displayed chat for this stop; the kept text was taken before. */
  closeStopped(chatId: string, kept: string): void;
  changed(): void;
}): StopDecisionFeature {
  let decision: StopDecision | undefined;

  function answer(stop: boolean): void {
    if (decision === undefined) return;
    const { chatId } = decision;
    decision = undefined;
    const command = stop ? "chat/close-stop" : "chat/close-keep";
    deps.post({ command, chatId });
    deps.changed();
  }

  const frames = framesOf("early", frame => {
    if (frame.t === "stop/decision") {
      decision = { chatId: frame.chatId, consequences: frame.consequences };
      deps.changed();
      return;
    }
    if (frame.t === "stop/decision-expired") {
      if (decision?.chatId === frame.chatId) decision = undefined;
      deps.tell("Nothing was pending; the conversation is still running.");
      deps.changed();
      return;
    }
    const { chatId } = frame;
    const title = deps.lastCards()?.find(card => card.chatId === chatId)?.title ?? "Stopped chat";
    const current = deps.currentChatId();
    if (current !== undefined && chatId !== current) {
      // Another chat stopped while this one is displayed: keep its stored text.
      const stored = deps.composer.takeStored?.(chatId) ?? "";
      if (stored !== "") deps.keep(title, stored);
      deps.endOwner(chatId);
      deps.changed();
      return;
    }
    // The server also keeps the text, but this client has it already.
    const kept = deps.composer.text();
    if (kept !== "") deps.keep(title, kept);
    deps.closeStopped(chatId, kept);
  }, ["stop/decision", "stop/decision-expired", "stop/stopped", "stop/ended"]);

  return {
    frames,
    current: () => decision,
    answer,
    closed: () => { decision = undefined; },
    disconnected: () => { decision = undefined; },
  };
}
