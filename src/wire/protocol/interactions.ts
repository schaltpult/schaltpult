// Browser-safe wire contract: pending/settled interaction DTOs and frames.
// Type-only — no runtime imports.

import type { AutoApprovalSource } from "../../subagents/interactions.js";
import type { PartialFormValues } from "../../application/partialForms.js";
import type { PermissionRuleOffer } from "./prompts.js";

/** Host-computed URL safety facts. Codes only — the renderer
 * supplies the wording, and the scheme gate (not a warning) controls opening. */
export type UrlWarning = "non-https" | "punycode" | "userinfo" | "ip-literal";

/** One pending interaction card — host-computed display data only. */
export type PendingInteractionCard =
  | {
      kind: "permission";
      /** The frozen owning child — present only on
       * child-owned cards; answers from the child view target it. */
      childId?: string;
      interactionId: string;
      interactionOrder?: number;
      afterItemId?: string | null;
      title: string;
      toolKind: string;
      /** Host-stringified, wire-bounded; the renderer truncates for display. */
      rawInput: string;
      locations: { path: string; line?: number }[];
      options: { optionId: string; name: string; kind: string }[];
      /** The "always allow" rule this card can offer, in full. Saving it also
       * answers this request with `optionId`. */
      rule?: PermissionRuleOffer;
      /** The typed wire owner id (verbatim string|number) — echoed by
       * the standalone authority against the live pending card; strictly
       * typed, never coerced. */
      requestId?: string | number;
    }
  | {
      kind: "elicitation";
      /** The frozen owning child — see permission variant. */
      childId?: string;
      /** Preceding transcript item; null means before the first item. */
      afterItemId?: string | null;
      interactionId: string;
      interactionOrder?: number;
      mode: string;
      message: string;
      /** Host-rendered Markdown for the question body (`.card-message`). */
      messageHtml?: string;
      /** form mode: host-parsed schema fields (mapping lives host-side). */
      fields?: ElicitationFieldView[];
      required?: string[];
      /** form mode: required names with no renderable control (accept blocked). */
      unsupportedRequired?: string[];
      /** form mode: no accept path exists — Decline/Cancel only. */
      unconstructable?: "malformed-schema" | "no-renderable-fields";
      /** url mode: full URL plus host-precomputed display/safety parts. */
      url?: string;
      urlHost?: string;
      urlOpenable?: boolean;
      /** url mode: host-computed safety facts; wording stays in the renderer. */
      urlWarnings?: UrlWarning[];
      /** url mode: the ACP elicitationId (opaque, completion matching only). */
      elicitationId?: string;
      /** The typed wire owner id, echoed verbatim through the standalone
       * authority (mirrors the permission variant's requestId). */
      requestId?: string | number;
    };

/** A settled permission card — what was granted stays visible. */
export type SettledPermissionCard = {
  interactionId: string;
  interactionOrder?: number;
  afterItemId?: string | null;
  title: string;
  toolKind?: string;
  rawInput?: string;
  locations?: { path: string; line?: number }[];
  options: { optionId: string; name: string; kind: string }[];
  chosenOptionId: string;
  autoPicked: boolean;
  /** Host-decided provenance of an automatic approval. The
   * renderer maps this field only; undefined means no source line at all. */
  autoApprovalSource?: AutoApprovalSource;
  /** The rule behind an automatic approval, in one line. */
  autoApprovalRule?: string;
  outcome?: "answered" | "cancelled";
};

/** A settled elicitation card — frozen outcome plus the URL card's
 * completion flag (elicitation/complete). */
export type SettledElicitationCard = {
  afterItemId?: string | null;
  kind: "elicitation";
  interactionId: string;
  interactionOrder?: number;
  mode: string;
  message: string;
  /** Host-rendered Markdown for the question body (`.card-message`). */
  messageHtml?: string;
  url?: string;
  urlHost?: string;
  urlOpenable?: boolean;
  elicitationId?: string;
  outcome: "accept" | "decline" | "cancel" | "cancelled";
  finished?: boolean;
};

/** ACP EnumOption (protocol v1): const value + human-readable title, and an
 * optional description. `value` is the wire constant (often an opaque index);
 * `label` is what the user must see. */
export type ElicitationOptionView = {
  value: string;
  label: string;
  description?: string;
};

export type ElicitationFieldView = {
  name: string;
  label: string;
  /** The schema's `description`. Agents put the question here or in the label. */
  help?: string;
  control: "text" | "number" | "checkbox" | "select" | "multi";
  required: boolean;
  defaultValue?: string | number | boolean | string[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  integer?: boolean;
  minItems?: number;
  maxItems?: number;
  options?: ElicitationOptionView[];
  /** Declared option count before the display cap; `options` may be shorter. */
  optionsTotal?: number;
};

/** The validator's projection of a stored ToolItem — bounded ids and
 * availability flags only; the raw text never crosses this gate shape. */
export type ToolItemGate = {
  toolCallId: string;
  locations: readonly { path: string; line?: number }[];
  /** available = neither body truncation-flagged and newText present. */
  diffs: readonly { available: boolean }[];
  hasRawInput: boolean;
  hasRawOutput: boolean;
  /** v2: the reducer row id the cancel intent names. Absent on v1 rows
   *  (their items never offer item cancel). */
  id?: string;
  /** v2: the row currently offers a Stop (terminal or tool-call marker). */
  cancel?: boolean;
};

export type InteractionFrames =
  /** The pending permission/elicitation card set for the named chat
   * (empty array dismisses). Full state push, postAuthCard shape. */
  | {
      t: "interactions";
      chatId: string;
      interactions: PendingInteractionCard[];
      partialForms?: Record<string, PartialFormValues>;
      /** Settled permission audit records (pre-frozen cards). */
      settled?: SettledPermissionCard[];
      /** The owning connection generation of the pending root cards —
       * echoed by the standalone answer authority (a stale generation is
       * refused; root cards always belong to the current generation). */
      generation?: number;
      /** The chat-scoped toggle rides the same full-state push. */
      autoApprove?: boolean;
      /** Settled elicitation audit records (frozen cards). */
      settledElicitations?: SettledElicitationCard[];
    }
  /** The host opener failed for a pending URL card — the card
   * shows the inline failure line; accept was NOT sent. */
  | { t: "url-open-result"; chatId: string; interactionId: string; ok: boolean; reason?: string }
  | { t: "open-location-result"; chatId: string; toolCallId?: string; interactionId?: string; locationIndex: number; path: string; ok: boolean; reason?: string };
