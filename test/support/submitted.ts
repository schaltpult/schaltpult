// A v1 submission is accepted when its turn ends, and a turn that asks
// something does not end before the answer. Tests that answer later wait here.

import type { ChatApplication } from "../../src/application/chatApplication.js";
import { waitForAsync } from "./waitFor.js";

type Submission = Parameters<ChatApplication["service"]["acceptSubmission"]>[0];

/** Resolves once the turn is over or has a question open; throws when the submission is refused. */
export async function submitUntilAsked(app: Pick<ChatApplication, "service" | "registry">, submission: Submission): Promise<void> {
  let failure: unknown;
  let over = false;
  void app.service.acceptSubmission(submission).then(
    outcome => { if (outcome.status === "refused") failure = new Error(`submission refused: ${outcome.reason}`); },
    (error: unknown) => { failure = error; },
  ).finally(() => { over = true; });
  await waitForAsync(async () => over || (app.registry.get(submission.chatId)?.chat.pendingInteractions().length ?? 0) > 0, "the turn to end or ask");
  if (failure !== undefined) throw failure;
}
