// What the agent sign-in prompt says and offers in each state, for every
// client. Which states offer a retry is a host contract, so it is decided once.

import { messageText } from "../messages/catalog.js";
import type { AuthCardMessage } from "../wire/protocol.js";
import { COMMAND_COPY } from "./commandCopy.js";
import type { PromptChoice } from "./promptChoice.js";

/** The prompt's headline. Empty for a state that shows no prompt ("none"). */
export function authHeadline(m: Pick<AuthCardMessage, "state" | "failure">): string {
  return messageText("auth.card", { state: m.state, ...(m.failure !== undefined ? { failure: m.failure } : {}) });
}

/** Who cannot run the agent's own sign-in command. */
type AuthClientName = "The browser" | "This client";

export function authManualGuidance(client: AuthClientName): string {
  return `${client} cannot run or observe this process. Run the command in an external terminal, then retry.`;
}

const NO_METHOD = "This agent lists no sign-in method that works here. Sign in with the agent's own command-line tool on the machine that runs it, then reconnect. Reconnecting stops an answer that is still running.";
const AGENT_FAILURE = "The agent did not confirm a successful sign-in. Retry sign-in to try again, or cancel.";
const NO_RETENTION = "No establishment is retained, so there is nothing to retry. Sign in again from the agent's request, or dismiss this card.";

/** The paragraph below the headline; undefined when the state needs none. */
export function authGuidance(m: AuthCardMessage, client: AuthClientName): string | undefined {
  if (m.state === "manual-waiting") {
    return (m.manualMethods ?? []).length === 0
      ? NO_METHOD
      : `${client} cannot run or observe this process. Run the command in an external terminal, then retry establishment.`;
  }
  if (m.state !== "auth-failed") return undefined;
  if (m.failure !== "establishment-failed") return AGENT_FAILURE;
  return m.retainedEstablishment === true
    ? `Sign-in may have completed in the terminal, but ${client.toLowerCase()} cannot observe the external process. The next establishment attempt is the only confirmation.`
    : NO_RETENTION;
}

const CANCEL: PromptChoice = { label: "Cancel sign-in", command: "chat/auth-cancel" };
const DISMISS: PromptChoice = { label: "Dismiss sign-in", command: "chat/auth-dismiss" };
const RETRY_ESTABLISHMENT: PromptChoice = { label: "Retry establishment", command: "chat/auth-retry" };

type Method = AuthCardMessage["methods"][number];

const pick = (method: Method): PromptChoice => ({
  label: method.description !== undefined ? `${method.name} — ${method.description}` : method.name,
  command: "chat/auth-pick", extra: { methodId: method.id },
});

/** One method is retried by name of the action, several by their own names. */
function retries(methods: readonly Method[]): PromptChoice[] {
  return methods.length === 1
    ? [{ label: "Retry sign-in", command: "chat/auth-pick", extra: { methodId: methods[0]!.id }, primary: true }]
    : methods.map(pick);
}

/** `picks` choose a method and stand above any manual instructions; `actions`
 * end the prompt and stand below them. */
export function authChoices(m: AuthCardMessage): { picks: readonly PromptChoice[]; actions: readonly PromptChoice[] } {
  switch (m.state) {
    case "terminal-waiting":
      return { picks: [], actions: [{ label: COMMAND_COPY["auth.returnToChat"].label, command: "chat/auth-return" }, CANCEL] };
    case "dismissed":
      return { picks: [], actions: [{ label: COMMAND_COPY["auth.signIn"].label, command: "chat/auth-open" }] };
    case "waiting-pick":
      return { picks: m.methods.map(pick), actions: [CANCEL] };
    case "agent-running":
      return { picks: [], actions: [CANCEL] };
    case "setup-failed":
      return { picks: [], actions: [...retries(m.methods), CANCEL] };
    case "manual-waiting": {
      const manual = (m.manualMethods ?? []).length;
      const again: readonly PromptChoice[] = manual === 0
        ? [{ label: COMMAND_COPY["recovery.reconnect"].label, command: "chat/reconnect", primary: true }]
        : m.retainedEstablishment === true ? [RETRY_ESTABLISHMENT] : [];
      return { picks: [], actions: [...again, DISMISS] };
    }
    case "auth-failed": {
      const again = [
        ...(m.failure === "establishment-failed" ? [] : retries(m.methods)),
        ...(m.retainedEstablishment === true ? [RETRY_ESTABLISHMENT] : []),
      ];
      return { picks: [], actions: [...(again.length === 0 ? [DISMISS] : again), ...(m.methods.length > 0 ? [CANCEL] : [])] };
    }
    default:
      return { picks: [], actions: [] };
  }
}
