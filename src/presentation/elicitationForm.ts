// The pure elicitation-form module — schema→field
// mapping, defaults, pre-accept validation, and the one-step vs two-step
// classifier. Vscode-free (parseAuthMethods guard style); the HOST parses the
// agent schema and re-validates every answer here before responding,
// the webview mirrors the same descriptor shape it receives already mapped.

import type { PartialFormValue, PartialFormValues } from "../application/partialForms.js";
import type { ElicitationFieldView, ElicitationOptionView } from "../wire/protocol.js";
import { isPlainObject } from "../util/guards.js";
import { fitsPattern, isSafePattern } from "./patternSafety.js";

const MAX_FIELDS = 64;
const MAX_OPTIONS = 100;
const MAX_HELP = 4_000;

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
    const help = typeof propRaw.description === "string" ? propRaw.description.trim().slice(0, MAX_HELP) : "";
    const field = mapField(name, label, propRaw);
    if (field !== undefined) fields.push(help === "" || help === label ? field : { ...field, help });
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
export function initialFormValues(fields: readonly ElicitationFieldView[], entered: PartialFormValues | undefined): Record<string, PartialFormValue> {
  const values: Record<string, PartialFormValue> = {};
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
    // Every choice taken back again, where the agent wants at least one: left blank.
    const nothingChosen = field.control === "multi" && (field.minItems ?? 0) > 0 && Array.isArray(raw) && raw.length === 0;
    if (raw === null || raw === "" || nothingChosen) {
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
        if (field.pattern !== undefined && !fitsPattern(field.pattern, raw)) { errors[field.name] = "Enter a valid value."; break; }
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

/** One question: a choice, and the field for an answer of one's own to it. */
export type QuestionPage = { readonly label: string; readonly fields: readonly ElicitationFieldView[] };

const isChoice = ({ control }: ElicitationFieldView): boolean => control === "select" || control === "multi";
const MAX_TAB = 24;

/** What agents call the field for an answer that is none of the choices. */
const OWN_ANSWER = /^(?:own|other|custom|free[-_ ]?(?:text|form)|answer|response)(?:[-_ ]?(?:answer|text|response|value))?$/i;

/** A form that is one question: a choice, and maybe the field for an answer of
 * one's own to it, whichever the agent names first. Any other text field asks
 * for something else, so its form is not one question. */
export function singleQuestion(fields: readonly ElicitationFieldView[]): { readonly choice: ElicitationFieldView; readonly own?: ElicitationFieldView } | undefined {
  const choice = fields.find(isChoice);
  if (choice === undefined || fields.length > 2) return undefined;
  const own = fields.find(field => field !== choice);
  if (own === undefined) return { choice };
  if (own.control !== "text" || own.required) return undefined;
  return own.name.startsWith(choice.name) || OWN_ANSWER.test(own.name) ? { choice, own } : undefined;
}

/** An own answer takes the place of the choice, unless the agent needs one or
 * takes several. */
export const ownReplacesChoice = (choice: ElicitationFieldView): boolean => choice.control === "select" && !choice.required;

const MAX_QUESTION_NAME = 40;

/** Agents put the short name of a question in a paragraph before it. */
export function questionName(message: string): { readonly name?: string; readonly text: string } {
  const [, name, text] = /^\s*([^\n]+)\n\s*\n\s*(\S[\s\S]*)$/.exec(message) ?? [];
  return name === undefined || name.trim().length > MAX_QUESTION_NAME ? { text: message } : { name: name.trim(), text: text! };
}

/** A form that asks several questions, one page for each. Undefined for any
 * other form: its fields belong together. */
export function questionPages(fields: readonly ElicitationFieldView[]): readonly QuestionPage[] | undefined {
  const groups: ElicitationFieldView[][] = [];
  for (const field of fields) {
    const group = groups[groups.length - 1];
    if (isChoice(field)) groups.push([field]);
    // Agents name it after its question: `question_0` and `question_0_custom`.
    else if (group?.length === 1 && field.control === "text" && !field.required && field.name.startsWith(group[0]!.name)) group.push(field);
    else return undefined;
  }
  if (groups.length < 2) return undefined;
  return groups.map((group, at) => {
    const { label, help } = group[0]!;
    // One of the two is the question, the other one its short name.
    const short = help !== undefined && help.length < label.length ? help : label;
    return { label: short.length <= MAX_TAB ? short : `Question ${at + 1}`, fields: group };
  });
}

/** Does the page have an answer? */
export function pageAnswered(page: QuestionPage, values: PartialFormValues): boolean {
  return page.fields.some(({ name }) => {
    const value = Object.hasOwn(values, name) ? values[name] : undefined;
    return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "";
  });
}
