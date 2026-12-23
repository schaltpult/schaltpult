// What this program tells the terminal about itself (OSC 7501), so that a tab
// or window list can show that an agent works or waits for the user.

import type { ProgramStatus } from "@earendil-works/pi-tui";
import type { AgentGroupsModel } from "../agentOverview/agentGroups.js";
import type { CardPrimaryState } from "../agentOverview/contract.js";

const chats = (count: number): string => `${count} ${count === 1 ? "chat" : "chats"}`;

type StatusCard = { readonly primary: CardPrimaryState; readonly children?: readonly { readonly needsInput: boolean }[] };

/** The chats of all projects. */
export function statusCards(model: AgentGroupsModel): StatusCard[] {
  return model.groups.flatMap((group): readonly StatusCard[] => group.open ? group.cards
    : group.rows.map(({ card }) => ({ primary: card.primary, children: card.activeChildren ?? [] })));
}

/** Counts only: titles and questions stay inside the window. */
export function programStatus(cards: readonly StatusCard[]): ProgramStatus {
  const app = "schaltpult";
  const signIn = cards.filter(card => card.primary === "sign-in-required").length;
  const asking = cards.filter(card => card.primary === "needs-input" || card.children?.some(child => child.needsInput)).length;
  const working = cards.filter(card => card.primary === "working" || card.primary === "cancelling").length;
  if (asking > 0) return { state: "blocked", app, message: `${chats(asking)} need${asking === 1 ? "s" : ""} your answer` };
  if (signIn > 0) return { state: "blocked", app, kind: "auth", message: `${chats(signIn)} need${signIn === 1 ? "s" : ""} a sign-in` };
  if (working > 0) return { state: "working", app, message: `${chats(working)} working` };
  return { state: "idle", app };
}
