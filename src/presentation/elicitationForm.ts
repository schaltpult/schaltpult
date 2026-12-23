// The pure elicitation-form module — schema→field
// mapping, defaults, pre-accept validation, and the one-step vs two-step
// classifier. Vscode-free (parseAuthMethods guard style); the HOST parses the
// agent schema and re-validates every answer here before responding,
// the webview mirrors the same descriptor shape it receives already mapped.

import type { ElicitationFieldView, ElicitationOptionView } from "../wire/protocol.js";
import { isPlainObject } from "../util/guards.js";
import { isSafePattern, PATTERN_CHECK_MAX_INPUT_CHARS } from "./patternSafety.js";

const MAX_FIELDS = 64;
const MAX_OPTIONS = 100;

/** Property names that could reach a prototype through a rebuilt
 * answer are never accepted as renderable fields. */
const DENIED_PROPERTY_NAMES: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

export type ElicitationUnconstructableReason = "malformed-schema" | "no-renderable-fields";

/** Additive classification beside the byte-compatible `fields`/`required`
 * pair: what could be mapped, what a required gap blocks, and whether the
 * card has any acceptable construction path at all. */
export type ElicitationSchemaParse = {
  fields: ElicitationFieldView[];
  required: string[];
  /** Required names with no renderable control — accept stays blocked. */
  unsupportedRequired: string[];
  constructable: boolean;
  unconstructableReason?: ElicitationUnconstructableReason;
};

/** parseAuthMethods-style guard over the untrusted `requestedSchema` —
 * malformed fields are dropped, never fatal; declared order is kept.
 * Unsupported required properties are reported instead of being silently
 * dropped, and malformed/field-less schemas carry an explicit reason. */
export function parseElicitationSchema(raw: unknown): ElicitationSchemaParse {
  const malformed = (): ElicitationSchemaParse => ({
    fields: [],
    required: [],
    unsupportedRequired: [],
    constructable: false,
    unconstructableReason: "malformed-schema",
  });
  if (!isPlainObject(raw)) return malformed();
  if (raw.type !== undefined && raw.type !== "object") return malformed();
  if (raw.properties !== undefined && !isPlainObject(raw.properties)) return malformed();
  if (raw.required !== undefined && !Array.isArray(raw.required)) return malformed();

  const properties: Record<string, unknown> = isPlainObject(raw.properties) ? raw.properties : {};
  const fields: ElicitationFieldView[] = [];
  for (const [name, propRaw] of Object.entries(properties)) {
    if (DENIED_PROPERTY_NAMES.has(name)) continue;
    // Beyond the cap nothing is mapped; a required name there stays a gap.
    if (fields.length >= MAX_FIELDS) continue;
    if (!isPlainObject(propRaw) || typeof propRaw.type !== "string") continue;
    const label = typeof propRaw.title === "string" && propRaw.title.length > 0 ? propRaw.title : name;
    const field = mapField(name, label, propRaw);
    if (field !== undefined) fields.push(field);
  }
  const declaredRequired = Array.isArray(raw.required)
    ? raw.required.filter((n): n is string => typeof n === "string")
    : [];
  const mapped = new Set(fields.map((f) => f.name));
  const required = declaredRequired.filter((n) => mapped.has(n));
  for (const field of fields) field.required = required.includes(field.name);
  const unsupportedRequired = declaredRequired.filter((n) => !mapped.has(n));

  // Properties exist but none of them can become a control and no required
  // gap explains the empty field set: there is no accept path at all.
  if (fields.length === 0 && Object.keys(properties).length > 0 && unsupportedRequired.length === 0) {
    return { fields, required, unsupportedRequired, constructable: false, unconstructableReason: "no-renderable-fields" };
  }
  return { fields, required, unsupportedRequired, constructable: true };
}

type ParsedOptions = { options: ElicitationOptionView[]; total: number };

function enumOptions(prop: Record<string, unknown>): ParsedOptions | undefined {
  if (Array.isArray(prop.enum) && prop.enum.every((v) => typeof v === "string") && prop.enum.length > 0) {
    const values = prop.enum as string[];
    return {
      options: values.slice(0, MAX_OPTIONS).map((value) => ({ value, label: value })),
      total: values.length,
    };
  }
  // ACP v1 EnumOption lists — titled choices under oneOf (single-select) or
  // anyOf (multi-select); the const is the wire value, the title is the label.
  for (const key of ["oneOf", "anyOf"] as const) {
    const list = prop[key];
    if (!Array.isArray(list) || list.length === 0) continue;
    const options: ElicitationOptionView[] = [];
    for (const entry of list) {
      if (!isPlainObject(entry) || typeof entry.const !== "string") return undefined; // malformed list → not an enum
      if (options.length >= MAX_OPTIONS) continue;
      options.push({
        value: entry.const,
        label: typeof entry.title === "string" && entry.title.length > 0 ? entry.title : entry.const,
        ...(typeof entry.description === "string" && entry.description.length > 0 ? { description: entry.description } : {}),
      });
    }
    if (options.length > 0) return { options, total: list.length };
  }
  return undefined;
}

function mapField(name: string, label: string, prop: Record<string, unknown>): ElicitationFieldView | undefined {
  const base = { name, label };
  switch (prop.type) {
    case "boolean":
      return {
        ...base,
        control: "checkbox",
        required: false, // booleans are never "missing" — unchecked is a value
        ...(prop.default === true || prop.default === false ? { defaultValue: prop.default } : {}),
      };
    case "number":
    case "integer":
      return {
        ...base,
        control: "number",
        required: false,
        ...(prop.type === "integer" ? { integer: true } : {}),
        ...(typeof prop.minimum === "number" ? { minimum: prop.minimum } : {}),
        ...(typeof prop.maximum === "number" ? { maximum: prop.maximum } : {}),
        ...(typeof prop.default === "number" ? { defaultValue: prop.default } : {}),
      };
    case "array": {
      const items = isPlainObject(prop.items) ? prop.items : {};
      const enumOpts = enumOptions(items);
      if (enumOpts === undefined) return undefined; // unconstrained arrays are not renderable
      const { options, total } = enumOpts;
      const def = Array.isArray(prop.default) ? prop.default.filter((v): v is string => typeof v === "string" && options.some((o) => o.value === v)) : undefined;
      return {
        ...base,
        control: "multi",
        required: false,
        options,
        optionsTotal: total,
        ...(def !== undefined && def.length > 0 ? { defaultValue: def } : {}),
        ...(typeof prop.minItems === "number" ? { minItems: prop.minItems } : {}),
        ...(typeof prop.maxItems === "number" ? { maxItems: prop.maxItems } : {}),
      };
    }
    case "string": {
      const enumOpts = enumOptions(prop);
      if (enumOpts !== undefined) {
        const { options, total } = enumOpts;
        return {
          ...base,
          control: "select",
          required: false,
          options,
          optionsTotal: total,
          ...(typeof prop.default === "string" && options.some((o) => o.value === prop.default) ? { defaultValue: prop.default } : {}),
        };
      }
      return {
        ...base,
        control: "text",
        required: false,
        ...(typeof prop.pattern === "string" && prop.pattern.length > 0 && prop.pattern.length <= 256 && isSafePattern(prop.pattern) ? { pattern: prop.pattern } : {}),
        ...(typeof prop.minLength === "number" ? { minLength: prop.minLength } : {}),
        ...(typeof prop.maxLength === "number" ? { maxLength: prop.maxLength } : {}),
        ...(typeof prop.default === "string" ? { defaultValue: prop.default } : {}),
      };
    }
    default:
      return undefined; // custom/future property types — dropped, not fatal
  }
}

/** What a form shows first: the agent's defaults, then what this user already
 * entered. */
export function initialFormValues(fields: readonly ElicitationFieldView[], entered: Readonly<Record<string, unknown>> | undefined): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.defaultValue !== undefined) values[field.name] = field.defaultValue;
  }
  return Object.assign(values, entered ?? {});
}

export type FormValidation =
  | { ok: true; values: Record<string, unknown> }
  | { ok: false; errors: Record<string, string> };

/** Re-validate a webview-sent answer against the captured schema and rebuild
 * it from primitives — forged keys, object values, and constraint violations
 * are rejected before the tracker ever resolves. */
export function validateFormAnswer(
  fields: ElicitationFieldView[],
  required: readonly string[],
  values: Record<string, unknown>,
): FormValidation {
  const errors: Record<string, string> = {};
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    // Own-property read: an absent optional field named like an inherited
    // Object.prototype member (toString, valueOf, …) must read as blank.
    const raw = Object.hasOwn(values, field.name) ? values[field.name] : undefined;
    if (raw === undefined) {
      if (required.includes(field.name)) {
        if (field.control === "checkbox") out[field.name] = false;
        else errors[field.name] = `${field.label} is required.`;
      }
      continue;
    }
    if (raw === null || raw === "") {
      if (required.includes(field.name)) errors[field.name] = `${field.label} is required.`;
      continue;
    }
    switch (field.control) {
      case "checkbox":
        if (typeof raw !== "boolean") { errors[field.name] = "Enter a valid value."; break; }
        out[field.name] = raw;
        break;
      case "number": {
        const n = typeof raw === "number" ? raw : NaN;
        if (!Number.isFinite(n)
          || (field.integer === true && !Number.isInteger(n))
          || (field.minimum !== undefined && n < field.minimum)
          || (field.maximum !== undefined && n > field.maximum)) {
          errors[field.name] = "Enter a valid value.";
          break;
        }
        out[field.name] = n;
        break;
      }
      case "select": {
        if (typeof raw !== "string" || field.options === undefined || !field.options.some((o) => o.value === raw)) {
          errors[field.name] = "Enter a valid value.";
          break;
        }
        out[field.name] = raw;
        break;
      }
      case "multi": {
        if (!Array.isArray(raw) || raw.some((v) => typeof v !== "string")
          || (field.options !== undefined && raw.some((v) => !field.options!.some((o) => o.value === v)))
          || (field.minItems !== undefined && raw.length < field.minItems)
          || (field.maxItems !== undefined && raw.length > field.maxItems)) {
          errors[field.name] = "Enter a valid value.";
          break;
        }
        out[field.name] = raw.slice(0, MAX_OPTIONS);
        break;
      }
      case "text": {
        if (typeof raw !== "string"
          || (field.minLength !== undefined && raw.length < field.minLength)
          || (field.maxLength !== undefined && raw.length > field.maxLength)
          || raw.length > 20_000) {
          errors[field.name] = "Enter a valid value.";
          break;
        }
        if (field.pattern !== undefined && raw.length <= PATTERN_CHECK_MAX_INPUT_CHARS) {
          try {
            // Agent-supplied pattern — already vetted at parse time;
            // re-check here so this path stays safe for any caller. Full
            // input, no truncation.
            if (isSafePattern(field.pattern) && !new RegExp(field.pattern).test(raw)) { errors[field.name] = "Enter a valid value."; break; }
          } catch { /* agent-supplied invalid pattern — unconstrained */ }
        }
        out[field.name] = raw;
        break;
      }
    }
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, values: out };
}

/** ≤3 fields OR all boolean/enum → one step; otherwise the two-step
 * "You are sending:" review. */
export function isTwoStepForm(fields: ElicitationFieldView[]): boolean {
  return fields.length >= 4 && fields.some((f) => f.control !== "checkbox" && f.control !== "select");
}
