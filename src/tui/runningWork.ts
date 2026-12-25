import type { CardSummary } from "../agentOverview/contract.js";

/** Would stopping the server interrupt something in this chat? */
export function hasWork(card: CardSummary): boolean {
  return card.primary === "working" || card.primary === "needs-input" || card.primary === "cancelling"
    || (card.background ?? 0) > 0 || (card.queued ?? 0) > 0;
}

export type QuitQuestion = {
  readonly own: boolean;
  readonly running: number;
  readonly scheduled: number;
  readonly multipleProjects: boolean;
  readonly again: string;
};

const KEEP_HINT = "The menu can keep the server running.";

export function quitQuestion(question: QuitQuestion): string {
  const { own, running, scheduled, multipleProjects, again } = question;
  if (!own) return `Press ${again} again to quit.`;
  const parts: string[] = [];
  if (running > 0) parts.push(`${running} running chat${running === 1 ? "" : "s"} will stop`);
  else if (multipleProjects) parts.push("Chats in all projects will stop");
  if (scheduled > 0) parts.push(`${scheduled} scheduled message${scheduled === 1 ? "" : "s"} will not be sent on time`);
  if (parts.length === 0) return `Press ${again} again to quit.`;
  return `${parts.join(", and ")}. Press ${again} again to quit. ${KEEP_HINT}`;
}
