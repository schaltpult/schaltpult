// The life of one sent message box text: it stays in the box until the host
// accepts it, so a refusal or a lost connection never loses it.

import type { HostMessage, SubmissionMode } from "../wire/protocol.js";

export type SubmissionState = Extract<HostMessage, { t: "submission-state" }>["state"];

/** Longest message the host accepts. */
export const MESSAGE_CAP = 100_000;

export const tooLongText = (length: number): string => `This message is too long: ${length} characters, at most ${MESSAGE_CAP}.`;

/** The host refuses a longer draft, so of a very long text it has the
 * beginning; the whole text stays in the box. */
export const draftOf = (text: string): string => text.slice(0, MESSAGE_CAP);

/** The kept text when the host's draft is only the beginning of it. */
export function wholeText(kept: string | undefined, draft: string): string | undefined {
  return kept !== undefined && kept.length > MESSAGE_CAP && draftOf(kept) === draft ? kept : undefined;
}

export type SendNowFacts = { readonly sendNowOffered: boolean; readonly sendNowDefault: boolean };

/** Enter's mode: the busy-send default while offered, queue otherwise. */
export function enterMode(facts: SendNowFacts): SubmissionMode {
  return facts.sendNowOffered && facts.sendNowDefault ? "send-now" : "queue";
}

/** The other mode while offered. */
export function alternateMode(facts: SendNowFacts): SubmissionMode {
  return facts.sendNowOffered && !facts.sendNowDefault ? "send-now" : "queue";
}

/** May this chat take a message now? A busy turn is deliberately absent: the
 * host queues or sends during one. */
export function acceptsInput(facts: { crashed: boolean; sessionReady: boolean; recoveryBlocked: boolean }): boolean {
  return !facts.crashed && facts.sessionReady && !facts.recoveryBlocked;
}

export type Submission = {
  /** `pending`: waiting for the host; `unconfirmed`: the connection was lost
   * before it answered. */
  state(): "idle" | "pending" | "unconfirmed";
  begin(options?: { keepsAttachments?: boolean }): void;
  /** The host's answer. `clear`: the text was accepted and leaves the box.
   * Undefined when nothing waits for this answer. */
  answer(next: SubmissionState): { clear: boolean; keepsAttachments: boolean } | undefined;
};

export function createSubmission(): Submission {
  let state: "idle" | "pending" | "unconfirmed" = "idle";
  let keepsAttachments = false;
  return {
    state: () => state,
    begin(options = {}) {
      state = "pending";
      keepsAttachments = options.keepsAttachments === true;
    },
    answer(next) {
      if (state === "idle" || (state === "unconfirmed" && next === "unconfirmed")) return undefined;
      const result = { clear: next === "accepted", keepsAttachments };
      state = next === "unconfirmed" ? "unconfirmed" : "idle";
      if (state === "idle") keepsAttachments = false;
      return result;
    },
  };
}

/** The submission of every chat. It outlives the view of the message box: who
 * leaves a chat and returns before the answer finds the send still pending. */
export type Submissions = {
  of(chatId: string): Submission;
  forget(chatId: string): void;
};

export function createSubmissions(): Submissions {
  const known = new Map<string, Submission>();
  return {
    of(chatId) {
      const submission = known.get(chatId) ?? createSubmission();
      known.set(chatId, submission);
      return submission;
    },
    forget: chatId => { known.delete(chatId); },
  };
}
