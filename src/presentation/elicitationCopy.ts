// Wording of the question panels, for every client.

import type { ElicitationFieldView, UrlWarning } from "../wire/protocol.js";

const URL_WARNING_COPY: Record<UrlWarning, string> = {
  "non-https": "This address is not HTTPS.",
  punycode: "This address uses punycode and may disguise its destination.",
  userinfo: "This address contains text before the site name.",
  "ip-literal": "This address points to a numeric IP address.",
};

/** Advisory text only; whether the link may be opened is the host's fact. */
export function urlWarningText(code: UrlWarning): string {
  return URL_WARNING_COPY[code] ?? "This address has an unusual form.";
}

/** Review summary shows labels; the wire value alone can be an opaque index. */
function optionLabelOf(f: ElicitationFieldView, v: unknown): string {
  const hit = f.options?.find((o) => o.value === v);
  return hit !== undefined ? hit.label : String(v);
}

/** One line of the "You are sending:" review. */
export function reviewLine(field: ElicitationFieldView, value: unknown): string {
  return `${field.label}: ${Array.isArray(value) ? value.map(item => optionLabelOf(field, item)).join(", ") : optionLabelOf(field, value)}`;
}

/** Why a form with a required field no client can draw has no Send. */
export function unsupportedFieldsText(names: readonly string[]): string {
  return `This question needs fields this client cannot display: ${names.join(", ")}. Decline or cancel instead.`;
}

/** How many of the choices the agent takes. */
export function chooseText({ minItems: min = 0, maxItems: max }: ElicitationFieldView): string {
  if (max === undefined) return min === 0 ? "Choose any." : `Choose at least ${min}.`;
  if (min === max) return `Choose ${max}.`;
  return min === 0 ? `Choose up to ${max}.` : `Choose ${min} to ${max}.`;
}
