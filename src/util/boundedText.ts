/** Collapse whitespace, trim and bound one untrusted text field; empty is undefined. */
export function boundedText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim().slice(0, max);
  return text.length > 0 ? text : undefined;
}
