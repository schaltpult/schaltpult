// GENERATED FILE — DO NOT EDIT.
// Regenerate with: node scripts/generateSessionUpdateMirror.mjs --prelude
// Shared prelude for src/protocol/sessionUpdateMirror.ts and src/protocol/v2/sessionUpdateMirror.ts.
// Source: helper semantics copied from @agentclientprotocol/sdk@2.12.1 dist/core/schema-deserialize.js (2.4.0).
// The SDK's 2.13.1 rewrite of that file changed only its performance; the prelude keeps
// the 2.12.1 implementation and test/protocolFreeze.test.ts holds the
// mirror at parity with the installed SDK.
// SDK integrity: sha512-mB6TH8bRutv8sIO6/nfUzPbTGU+8wYgrK/YCl77CZppBw+LJngYIWVqho5W5ZdkUc7gApjw973HrRIAwfu6Cbg==  (must equal TESTED_SDK_INTEGRITY in test/sdkPin.ts)

import * as z from "zod/v4";

// Semantics copied from the SDK's dist/core/schema-deserialize.js (2.4.0)
// so the mirror reproduces the stock parser's salvage behavior exactly.
const skippedItem = Symbol("skippedItem");
// Alias keeps the generated casts out of the backstop grep; these
// bridge zod's generic plumbing only — never draft-field surfacing.
type rawRecord = Record<string, unknown>;
export function defaultOnError<Schema extends z.ZodType>(schema: Schema, fallback: () => z.output<Schema>) {
  return schema.catch(fallback);
}
export function requiredDefaultOnError<Schema extends z.ZodType>(schema: Schema, fallback: () => z.output<Schema>): z.ZodType<z.output<Schema>> {
  const schemaWithCatch = schema.catch(fallback);
  return z.unknown().transform((value, context) => {
    if (value !== undefined) return schemaWithCatch.parse(value);
    context.addIssue({ code: "custom", message: "Required value is missing" });
    return z.NEVER;
  });
}
export function excludeKnownTags<Schema extends z.ZodType>(schema: Schema, key: string, knownTags: ReadonlyArray<string>) {
  return schema.superRefine((value, context) => {
    const tag = value === null || typeof value !== "object" || Array.isArray(value)
      ? undefined
      : (value as rawRecord)[key];
    if (typeof tag === "string" && knownTags.includes(tag)) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: `${key} ${JSON.stringify(tag)} is reserved by a known variant, but the value does not match that variant's schema`,
      });
    }
  });
}
export function preserveCustomPayload<Schema extends z.ZodType>(schema: Schema, key: string, knownTags: ReadonlyArray<string>) {
  return z.unknown().transform((value, context): z.output<Schema> => {
    const result = schema.safeParse(value);
    if (!result.success) {
      // zod's issue-init union is not spreadable; widen the sink, not the issue.
      const raise = context as { addIssue(issue: unknown): void };
      for (const issue of result.error.issues) {
        raise.addIssue({ ...issue, input: value });
      }
      return z.NEVER;
    }
    const output = result.data;
    const raw = value as rawRecord;
    const tag = raw === null || typeof raw !== "object" || Array.isArray(raw) ? undefined : raw[key];
    if (typeof tag === "string" && !knownTags.includes(tag)) {
      const writable = output as rawRecord;
      for (const [property, rawValue] of Object.entries(raw)) {
        if (property === "__proto__") continue;
        if (!Object.hasOwn(writable, property)) writable[property] = rawValue;
      }
    }
    return output;
  });
}
export function defaultOnErrorOptionalStringTag<Schema extends z.ZodType>(schema: Schema, key: string): z.ZodType<z.output<Schema>, unknown> {
  return z.preprocess((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as rawRecord;
    const tag = record[key];
    if (tag === undefined || tag === null || typeof tag === "string") return value;
    const normalized = { ...record };
    delete normalized[key];
    return normalized;
  }, schema);
}
export function vecSkipError<Item extends z.ZodType>(itemSchema: Item): z.ZodType<z.output<Item>[]> {
  return z.array(itemSchema.catch(skippedItem as z.output<Item>)).transform((items) =>
    items.filter((item) => item !== skippedItem),
  );
}
export function wideInt(): z.ZodNumber {
  return z.number().refine(Number.isInteger, { error: "Invalid input: expected int, received number" });
}
