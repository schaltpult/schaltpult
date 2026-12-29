// Pure interaction DTO projection. Accepts captured domain
// state (host-owned cards, snapshots, catalog) and returns wire DTOs and
// validator gates. No permission settlement, no RPCs, no host infrastructure
// imports — the presenter never grants authority.

import type { CatalogEntry } from "../discovery/catalog.js";
import type { ToolItem } from "../timeline/types.js";
import { renderMarkdown } from "../timeline/markdown.js";
import { defined } from "../util/defined.js";
import type {
  PendingInteractionCard,
  SettledElicitationCard,
  ToolItemGate,
} from "./protocol.js";
import { ownerInScope, type AnsweredElicitation, type AnsweredPermission, type PendingInteraction } from "./interactionTypes.js";

/** Pending cards → wire DTOs (display data only). */
type InteractionDisplayTarget = { childId?: string };

export function projectPendingInteractions(
  cards: readonly PendingInteraction[] | undefined,
  /** Display-target filter — `{}` keeps only root-owned
   * cards, `{ childId }` only the displayed child's frozen set. Omitted =
   * all cards (unchanged legacy behavior). */
  target?: InteractionDisplayTarget,
): PendingInteractionCard[] {
  return (cards ?? [])
    .filter((card) => target === undefined || ownerInScope(card, target.childId))
    .map((card) =>
    card.kind === "permission"
      ? {
          kind: "permission",
          // The frozen owner rides the DTO — the child
          // view labels its cards and answers child-targeted through it.
          ...(card.child !== undefined ? { childId: card.child.childId } : {}),
          ...defined({ afterItemId: card.afterItemId }),
          interactionId: card.interactionId,
          ...defined({ interactionOrder: card.interactionOrder }),
          title: card.title,
          toolKind: card.toolKind,
          rawInput: card.rawInput,
          locations: card.locations,
          options: card.options,
          // The rule in words; the rule itself stays with the host.
          ...(card.rule !== undefined ? { rule: card.rule.offer } : {}),
          // The typed wire owner id rides the DTO so the standalone
          // view can echo it verbatim through the answer authority.
          ...(card.wireRequestId !== undefined ? { requestId: card.wireRequestId } : {}),
        }
      : {
          kind: "elicitation",
          ...(card.child !== undefined ? { childId: card.child.childId } : {}),
          ...defined({ afterItemId: card.afterItemId }),
          interactionId: card.interactionId,
          ...defined({ interactionOrder: card.interactionOrder }),
          mode: card.mode,
          message: card.message,
          messageHtml: renderMarkdown(card.message),
          // The typed wire owner id rides the elicitation DTO too.
          ...(card.wireRequestId !== undefined ? { requestId: card.wireRequestId } : {}),
          ...(card.fields !== undefined
            ? { fields: card.fields, required: card.required ?? [] }
            : {}),
          ...defined({ unsupportedRequired: card.unsupportedRequired }),
          ...defined({ unconstructable: card.unconstructable }),
          ...(card.url !== undefined
            ? {
                url: card.url,
                ...defined({ urlHost: card.urlHost }),
                urlOpenable: card.urlOpenable === true,
                ...(card.urlWarnings !== undefined
                  ? { urlWarnings: [...card.urlWarnings] }
                  : {}),
                ...defined({ elicitationId: card.elicitationId }),
              }
            : {}),
        },
  );
}

/** Settled audit cards are copied through their nested arrays/objects too, so
 * later host mutation of the source record cannot alias into a posted
 * message. */
export function projectSettledPermissions(
  cards: readonly AnsweredPermission[] | undefined,
): AnsweredPermission[] {
  return (cards ?? []).map((c) => ({
    ...c,
    ...(c.options !== undefined ? { options: c.options.map((option) => ({ ...option })) } : {}),
    ...(c.locations !== undefined ? { locations: c.locations.map((location) => ({ ...location })) } : {}),
    ...(c.child !== undefined ? { child: { ...c.child } } : {}),
  }));
}

export function projectSettledElicitations(
  cards: readonly AnsweredElicitation[] | undefined,
): SettledElicitationCard[] {
  return (cards ?? []).map((c) => ({
    ...c,
    ...(c.child !== undefined ? { child: { ...c.child } } : {}),
    messageHtml: renderMarkdown(c.message),
  }));
}

/** The validator-facing gate list (option ids, mode, location count). */
export function projectInteractionGates(
  cards: readonly PendingInteraction[] | undefined,
): {
  kind: "permission" | "elicitation";
  interactionId: string;
  childId?: string;
  options: string[];
  mode?: string;
  locationCount?: number;
}[] {
  return (cards ?? []).map((card) => ({
    kind: card.kind,
    interactionId: card.interactionId,
    // The owning child rides the gate so answer-intent validation
    // can match the card's frozen owner.
    ...(card.child !== undefined ? { childId: card.child.childId } : {}),
    options:
      card.kind === "permission" ? card.options.map((o) => o.optionId) : [],
    ...(card.kind === "elicitation" ? { mode: card.mode } : {}),
    ...(card.kind === "permission" ? { locationCount: card.locations.length } : {}),
  }));
}

/** Settled permission cards → validator gate list (bounded ids + location
 * count only). Used by `tool/open-location`; answer intents never read it. */
export function projectSettledPermissionGates(
  cards: readonly AnsweredPermission[] | undefined,
): {
  interactionId: string;
  childId?: string;
  locationCount: number;
}[] {
  return (cards ?? []).map((card) => ({
    interactionId: card.interactionId,
    ...(card.child !== undefined ? { childId: card.child.childId } : {}),
    locationCount: card.locations?.length ?? 0,
  }));
}

/** Tool-item gate state — bounded ids + availability flags
 * projected from the stored snapshot items. */
export function projectToolItemGates(
  items: readonly ToolItem[] | undefined,
): ToolItemGate[] {
  return (items ?? []).map((i) => ({
    toolCallId: i.toolCallId,
    locations: i.locations ?? [],
    diffs: (i.diffs ?? []).map((d) => ({
      available:
        !d.oldTruncated && !d.newTruncated && typeof d.newText === "string",
    })),
    hasRawInput: i.rawInput !== undefined,
    hasRawOutput: i.rawOutput !== undefined,
    // v2: only a row that currently offers Stop carries these; the
    // spreads keep every other gate object identical to the old projection.
    ...(i.canCancel === true || (i.terminals ?? []).some((view) => view.canCancel)
      ? { id: i.id, cancel: true }
      : {}),
  }));
}

/** Welcome/catalog name+displayName pairs. */
export function projectCatalog(
  entries: readonly CatalogEntry[],
): { name: string; displayName: string }[] {
  return entries.map((e) => ({
    name: e.name,
    displayName: e.agentDefinition.displayName ?? e.name,
  }));
}
