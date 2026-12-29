// Typed interaction-card builders: every pending card carries the
// RegisterPendingInteraction fields (requestId, title/mode, …) the production
// projection consumes, so a fixture can never be a partial wire shape.
import type { AnsweredElicitation, PendingInteraction } from "../../src/wire/interactionTypes.js";

type PermissionCard = Extract<PendingInteraction, { kind: "permission" }>;
type ElicitationCard = Extract<PendingInteraction, { kind: "elicitation" }>;

const PERMISSION_DEFAULTS: PermissionCard = {
  kind: "permission",
  requestId: "req-1",
  interactionId: "i1",
  title: "Run command",
  toolKind: "edit",
  rawInput: "{}",
  locations: [],
  options: [],
};

const ELICITATION_DEFAULTS: ElicitationCard = {
  kind: "elicitation",
  requestId: "req-1",
  interactionId: "e1",
  mode: "form",
  message: "hi",
  fields: [],
  required: [],
};

const SETTLED_ELICITATION_DEFAULTS: AnsweredElicitation = {
  kind: "elicitation",
  interactionId: "e2",
  mode: "form",
  message: "hi",
  outcome: "accept",
  finished: true,
};

export function permissionCard(overrides: Partial<PermissionCard> = {}): PermissionCard {
  return { ...PERMISSION_DEFAULTS, ...overrides };
}

export function elicitationCard(overrides: Partial<ElicitationCard> = {}): ElicitationCard {
  return { ...ELICITATION_DEFAULTS, ...overrides };
}

export function settledElicitation(overrides: Partial<AnsweredElicitation> = {}): AnsweredElicitation {
  return { ...SETTLED_ELICITATION_DEFAULTS, ...overrides };
}
