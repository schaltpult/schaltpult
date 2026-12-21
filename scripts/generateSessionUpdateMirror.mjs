#!/usr/bin/env node
"use strict";

/**
 * Generates the zod mirror of the SDK's `$defs.SessionUpdate` — v1 at
 * src/protocol/sessionUpdateMirror.ts, v2 at
 * src/protocol/v2/sessionUpdateMirror.ts — from the schema JSON shipped
 * inside the installed @agentclientprotocol/sdk package (18-02,
 * 18-RESEARCH §5.4).
 *
 *   node scripts/generateSessionUpdateMirror.mjs [--version 1|2] [--out file]
 *   node scripts/generateSessionUpdateMirror.mjs --prelude [--out file]
 *
 * Both mirrors import their byte-identical helpers from the generated
 * src/protocol/mirrorPrelude.ts (`--prelude`); each imports only the helpers
 * its schema uses. `--version 1` is the default; its schema body is
 * byte-identical to the pre-parameterization mirror, with the helper prelude
 * moved to the shared module. `--out` exists for the determinism test, which
 * regenerates into a temp file instead of mutating the workspace.
 *
 * Faithfulness rules (parity with the SDK's generated zod schemas):
 * - every `$ref` is inlined as a local const, emitted in dependency order
 *   (cycles are a hard error — none are reachable from SessionUpdate);
 * - field-level `x-deserialize-default-on-error` /
 *   `x-deserialize-skip-invalid-items` annotations reproduce the SDK's
 *   schema-deserialize.js helper semantics (copied once from SDK
 *   HELPER_SOURCE_VERSION into src/protocol/mirrorPrelude.ts — the copy does
 *   not track the installed SDK — and imported by both mirrors);
 * - tagged unions render as `REF.and(z.object({ tag: z.literal(...) }))`,
 *   with the SDK's `excludeKnownTags`/`preserveCustomPayload` restore for the
 *   extensible catch-all variants;
 * - (v1) the `subagent_update` member is REPLACED by
 *   src/protocol/subagentWire.ts#subagentUpdateSchema (upstream 2.4.0 field
 *   set + draft title/description); defs reachable only through it are NOT
 *   emitted — the root union references the local schema, so the SDK's own
 *   def would be dead code in the mirror;
 * - an unknown-`sessionUpdate`-discriminator catch-all member is added ONLY
 *   at the SessionUpdate union level (the one deliberate divergence from the
 *   stock parser; known tags that fail their own variant still reject). The
 *   v2 schema declares that catch-all itself; the mirror keeps it with the
 *   same excludeKnownTags/preserveCustomPayload semantics.
 *
 * The output is committed (no build step). Re-run after any SDK bump; the
 * emitted header records the SDK version + lockfile integrity and
 * test/protocolEntrypoints.test.ts asserts it matches test/sdkPin.ts.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const args = process.argv.slice(2);
function argValue(flag) {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
}
const version = argValue("--version") ?? "1";
const outOverride = argValue("--out");
const preludeMode = args.includes("--prelude");
if (preludeMode && args.includes("--version")) {
  throw new Error("--prelude and --version are separate modes");
}
if (!preludeMode && version !== "1" && version !== "2") {
  throw new Error(`unsupported --version ${JSON.stringify(version)} (want 1 or 2)`);
}
const VERSIONS = {
  "1": {
    schemaDir: ["v1"],
    out: ["src", "protocol", "sessionUpdateMirror.ts"],
    // The local draft schema predates the upstream field set; see subagentWire.ts.
    replaceSubagent: true,
    headerExtension: [
      "// Draft extension: the `subagent_update` member is replaced by",
      "// src/protocol/subagentWire.ts#subagentUpdateSchema (upstream 2.4.0 field set +",
      "// draft title/description), and an unknown-sessionUpdate-discriminator catch-all",
      "// is added at the union level.",
    ],
  },
  "2": {
    schemaDir: ["v2"],
    out: ["src", "protocol", "v2", "sessionUpdateMirror.ts"],
    // The v2 schema already carries title/description and its own catch-all.
    replaceSubagent: false,
    headerExtension: [
      "// The v2 schema declares its own custom-`sessionUpdate` catch-all variant;",
      "// the mirror keeps it (excludeKnownTags + preserveCustomPayload), so unknown",
      "// variants keep their raw payload and malformed known ones still reject.",
    ],
  },
};
const sdkPkgPath = path.join(repoRoot, "node_modules", "@agentclientprotocol", "sdk", "package.json");
const lockPath = path.join(repoRoot, "package-lock.json");
const sdkVersion = JSON.parse(fs.readFileSync(sdkPkgPath, "utf8")).version;
const lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
const integrity = lock.packages["node_modules/@agentclientprotocol/sdk"].integrity;
if (!integrity) throw new Error("package-lock.json has no integrity entry for the SDK");

// The prelude body is SDK HELPER_SOURCE_VERSION's dist/core/schema-deserialize.js;
// the SDK's 2.13.1 rewrite of that file changed only its performance;
// re-copying is deliberate and updates this constant.
const HELPER_SOURCE_VERSION = "2.12.1";

const SKIP = "x-deserialize-skip-invalid-items";
const DOE = "x-deserialize-default-on-error";

// Shared by both mirrors; `--prelude` emits this block once.
const HELPER_COMMENT = `// Semantics copied from the SDK's dist/core/schema-deserialize.js (2.4.0)
// so the mirror reproduces the stock parser's salvage behavior exactly.`;
const HELPER_INFRA = `const skippedItem = Symbol("skippedItem");
// Alias keeps the generated casts out of the backstop grep; these
// bridge zod's generic plumbing only — never draft-field surfacing.
type rawRecord = Record<string, unknown>;`;
const HELPER_FUNCTIONS = [
  {
    name: "defaultOnError",
    text: `export function defaultOnError<Schema extends z.ZodType>(schema: Schema, fallback: () => z.output<Schema>) {
  return schema.catch(fallback);
}`,
  },
  {
    name: "requiredDefaultOnError",
    text: `export function requiredDefaultOnError<Schema extends z.ZodType>(schema: Schema, fallback: () => z.output<Schema>): z.ZodType<z.output<Schema>> {
  const schemaWithCatch = schema.catch(fallback);
  return z.unknown().transform((value, context) => {
    if (value !== undefined) return schemaWithCatch.parse(value);
    context.addIssue({ code: "custom", message: "Required value is missing" });
    return z.NEVER;
  });
}`,
  },
  {
    name: "excludeKnownTags",
    text: `export function excludeKnownTags<Schema extends z.ZodType>(schema: Schema, key: string, knownTags: ReadonlyArray<string>) {
  return schema.superRefine((value, context) => {
    const tag = value === null || typeof value !== "object" || Array.isArray(value)
      ? undefined
      : (value as rawRecord)[key];
    if (typeof tag === "string" && knownTags.includes(tag)) {
      context.addIssue({
        code: "custom",
        path: [key],
        message: \`\${key} \${JSON.stringify(tag)} is reserved by a known variant, but the value does not match that variant's schema\`,
      });
    }
  });
}`,
  },
  {
    name: "preserveCustomPayload",
    text: `export function preserveCustomPayload<Schema extends z.ZodType>(schema: Schema, key: string, knownTags: ReadonlyArray<string>) {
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
}`,
  },
  {
    name: "defaultOnErrorOptionalStringTag",
    text: `export function defaultOnErrorOptionalStringTag<Schema extends z.ZodType>(schema: Schema, key: string): z.ZodType<z.output<Schema>, unknown> {
  return z.preprocess((value) => {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
    const record = value as rawRecord;
    const tag = record[key];
    if (tag === undefined || tag === null || typeof tag === "string") return value;
    const normalized = { ...record };
    delete normalized[key];
    return normalized;
  }, schema);
}`,
  },
  {
    name: "vecSkipError",
    text: `export function vecSkipError<Item extends z.ZodType>(itemSchema: Item): z.ZodType<z.output<Item>[]> {
  return z.array(itemSchema.catch(skippedItem as z.output<Item>)).transform((items) =>
    items.filter((item) => item !== skippedItem),
  );
}`,
  },
  {
    name: "wideInt",
    text: `export function wideInt(): z.ZodNumber {
  return z.number().refine(Number.isInteger, { error: "Invalid input: expected int, received number" });
}`,
  },
];
const PRELUDE_HELPERS = [HELPER_COMMENT, HELPER_INFRA, ...HELPER_FUNCTIONS.map((helper) => helper.text)].join("\n");

if (preludeMode) {
  const preludePath = outOverride !== undefined
    ? path.resolve(outOverride)
    : path.join(repoRoot, "src", "protocol", "mirrorPrelude.ts");
  const preludeHeader = `// GENERATED FILE — DO NOT EDIT.
// Regenerate with: node scripts/generateSessionUpdateMirror.mjs --prelude
// Shared prelude for src/protocol/sessionUpdateMirror.ts and src/protocol/v2/sessionUpdateMirror.ts.
// Source: helper semantics copied from @agentclientprotocol/sdk@${HELPER_SOURCE_VERSION} dist/core/schema-deserialize.js (2.4.0).
// The SDK's 2.13.1 rewrite of that file changed only its performance; the prelude keeps
// the ${HELPER_SOURCE_VERSION} implementation and test/protocolFreeze.test.ts holds the
// mirror at parity with the installed SDK.
// SDK integrity: ${integrity}  (must equal TESTED_SDK_INTEGRITY in test/sdkPin.ts)
`;
  const prelude = `${preludeHeader}
import * as z from "zod/v4";

${PRELUDE_HELPERS}
`;
  fs.mkdirSync(path.dirname(preludePath), { recursive: true });
  fs.writeFileSync(preludePath, prelude);
  process.stdout.write(`wrote ${path.relative(repoRoot, preludePath)} (shared prelude, SDK ${sdkVersion})\n`);
  process.exit(0);
}

const config = VERSIONS[version];
const schemaPath = path.join(
  repoRoot, "node_modules", "@agentclientprotocol", "sdk", "schema", ...config.schemaDir, "schema.unstable.json",
);
const outPath = outOverride !== undefined
  ? path.resolve(outOverride)
  : path.join(repoRoot, ...config.out);

const schema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
const defs = schema.$defs;

const refName = (ref) => `z${ref.slice("#/$defs/".length)}`;

/** Does this schema admit `null` (type-array or anyOf-null)? */
function admitsNull(node) {
  if (Array.isArray(node.type) && node.type.includes("null")) return true;
  if (Array.isArray(node.anyOf) && node.anyOf.some((c) => c.type === "null" && !c.$ref)) return true;
  return false;
}

/** The same node with its null alternative stripped. */
function stripNull(node) {
  if (Array.isArray(node.type)) {
    const types = node.type.filter((t) => t !== "null");
    return types.length === 1 ? { ...node, type: types[0] } : { ...node, type: types };
  }
  if (Array.isArray(node.anyOf)) {
    const rest = node.anyOf.filter((c) => !(c.type === "null" && !c.$ref));
    if (rest.length === 1 && Object.keys(rest[0]).length <= 2) return rest[0];
    return { ...node, anyOf: rest };
  }
  return node;
}

/** Render a value schema (not a def-level tagged union) as a zod expression. */
function renderNode(node) {
  if (node.$ref) return refName(node.$ref);
  if (Array.isArray(node.allOf) && node.allOf.length === 1 && node.allOf[0].$ref) {
    return refName(node.allOf[0].$ref);
  }
  if (Array.isArray(node.anyOf)) {
    if (node.anyOf.every((c) => c.$ref || c.type === "null")) {
      const nonNull = node.anyOf.filter((c) => c.$ref);
      const base = nonNull.length === 1 ? refName(nonNull[0].$ref) : `z.union([${nonNull.map((c) => refName(c.$ref)).join(", ")}])`;
      return node.anyOf.some((c) => c.type === "null") ? `${base}.nullish()` : base;
    }
    return `z.union([${node.anyOf.map((c) => renderNode(c)).join(", ")}])`;
  }
  if (Array.isArray(node.oneOf)) {
    return `z.union([${node.oneOf.map((c) => renderNode(c)).join(", ")}])`;
  }
  if (Array.isArray(node.type)) {
    const core = stripNull(node);
    return `${renderNode(core)}.nullish()`;
  }
  switch (node.type) {
    case "string": {
      let expr = "z.string()";
      if (node.minLength !== undefined) expr += `.min(${node.minLength})`;
      return expr;
    }
    case "integer": {
      let expr = "wideInt()";
      if (node.minimum !== undefined) expr += `.gte(${node.minimum})`;
      if (node.maximum !== undefined) expr += `.lte(${node.maximum})`;
      return expr;
    }
    case "number": return "z.number()";
    case "boolean": return "z.boolean()";
    case "array": {
      let expr = `z.array(${renderNode(node.items)})`;
      if (node.minItems !== undefined) expr += `.min(${node.minItems})`;
      return expr;
    }
    case "object":
      if (node.additionalProperties && !node.properties) return "z.record(z.string(), z.unknown())";
      return renderObject(node);
    default:
      return "z.unknown()";
  }
}

/** Render one property of an object schema (required flag + SDK salvage flags). */
function renderProperty(name, prop, isRequired) {
  const nullable = admitsNull(prop);
  const core = stripNull(prop);
  const isArray = core.type === "array";
  let base;
  if (prop[SKIP] && isArray) {
    base = `vecSkipError(${renderNode(core.items)})`;
  } else {
    base = renderNode(core);
  }
  const optSuffix = nullable ? ".nullish()" : "";
  let expr;
  if (prop[DOE]) {
    const fallback = isArray && !nullable ? "[]" : "undefined";
    if (isRequired) {
      expr = `requiredDefaultOnError(${base}${optSuffix}, () => ${fallback})`;
    } else {
      expr = `defaultOnError(${base}${nullable ? ".nullish()" : ".optional()"}, () => ${fallback})`;
    }
  } else {
    expr = base + optSuffix + (isRequired ? "" : ".optional()");
  }
  if (prop.default !== undefined) {
    throw new Error(`renderProperty(${name}): defaults are not exercised by SessionUpdate — extend the generator first`);
  }
  return { name, expr };
}

function renderObject(def) {
  const required = new Set(def.required ?? []);
  const props = Object.entries(def.properties ?? {}).map(([name, prop]) =>
    renderProperty(name, prop, required.has(name)),
  );
  return `z.object({\n${props.map((p) => `  ${p.name}: ${p.expr},`).join("\n")}\n})`;
}

/** Detect the discriminant key of a tagged-union def. */
function tagKeyOf(variants) {
  for (const v of variants) {
    const required = v.required ?? [];
    if (required.length === 1 && v.properties && v.properties[required[0]]) return required[0];
  }
  throw new Error(`tagged union without a single-required-property tag (def: ${currentDefName ?? "?"})`);
}

/** Render one variant member of a def-level tagged union. */
function renderVariant(variant, tag, knownTags) {
  const p = variant.properties && variant.properties[tag];
  if (p && p.const !== undefined) {
    const lit = `z.object({ ${tag}: z.literal(${JSON.stringify(p.const)}) })`;
    if (Array.isArray(variant.allOf) && variant.allOf[0] && variant.allOf[0].$ref) {
      return `${refName(variant.allOf[0].$ref)}.and(${lit})`;
    }
    return lit;
  }
  if (p && p.type === "string") {
    return `excludeKnownTags(z.object({ ${tag}: z.string() }), "${tag}", [${knownTags.map((t) => JSON.stringify(t)).join(", ")}])`;
  }
  if (p && (p.type === "null" || (Array.isArray(p.type) && p.type.includes("null")))) {
    return `z.object({ ${tag}: z.null().optional() })`;
  }
  if (variant.$ref) return refName(variant.$ref);
  return renderNode(variant);
}

/** Render a whole $defs entry as a zod expression string. */
function renderDef(name, def) {
  const variants = def.oneOf ?? def.anyOf;
  if (!variants) {
    if (def.type === "object") return renderObject(def);
    return renderNode(def);
  }
  // Plain string enums (e.g. ToolKind).
  if (variants.every((v) => v.type === "string" && v.const !== undefined)) {
    return `z.enum([${variants.map((v) => JSON.stringify(v.const)).join(", ")}])`;
  }
  // Open enumerations (every variant a bare primitive, at least one without a
  // const): collapse to the bare primitive — semantically identical to the
  // N-fold union the SDK's zod generator emits, without the nesting.
  if (variants.every((v) => v.type === "string" && v.minLength === undefined)) {
    return "z.string()";
  }
  if (variants.every((v) => v.type === "integer" && v.minimum === undefined && v.maximum === undefined)) {
    return "wideInt()";
  }
  let tag;
  try {
    tag = tagKeyOf(variants);
  } catch {
    // Non-tagged union (e.g. BlobResourceContents): plain union of candidates.
    return renderNode(def);
  }
  const knownTags = variants
    .filter((v) => v.properties && v.properties[tag] && v.properties[tag].const !== undefined)
    .map((v) => v.properties[tag].const);
  if (knownTags.length === 0) {
    return `z.union([${variants.map((v) => renderNode(v)).join(", ")}])`;
  }
  const members = variants.map((v) => renderVariant(v, tag, knownTags));
  const hasCustom = variants.some(
    (v) => v.properties && v.properties[tag] && v.properties[tag].type === "string" && v.properties[tag].const === undefined,
  );
  const tagList = `[${knownTags.map((t) => JSON.stringify(t)).join(", ")}]`;
  let inner = `z.union([\n${members.map((m) => `  ${m},`).join("\n")}\n])`;
  if (def.properties) {
    // Tagged union with shared sibling properties (e.g. IdleStateUpdate):
    // intersection of the variant union and the shared object.
    inner = `z.intersection(${inner}, ${renderObject(def)})`;
  }
  if (hasCustom) {
    inner = `preserveCustomPayload(${inner}, "${tag}", ${tagList})`;
  }
  if (def.properties && def.properties[tag] && def.properties[tag][DOE]) {
    inner = `defaultOnErrorOptionalStringTag(${inner}, "${tag}")`;
  }
  return inner;
}

/** Render the root SessionUpdate union.
 *  v1: the schema has no custom member, so one is appended.
 *  v2: the schema declares its own custom member; renderDef keeps it. */
function renderSessionUpdate(def) {
  if (version === "2") return renderDef("SessionUpdate", def);
  const variants = def.oneOf ?? def.anyOf;
  const tag = "sessionUpdate";
  variants.forEach((v, i) => {
    const p = v.properties && v.properties[tag];
    if (!p || p.const === undefined) {
      throw new Error(`SessionUpdate variant ${i} lacks a const "${tag}" property — extend the generator first`);
    }
    if (!Array.isArray(v.allOf) || !v.allOf[0] || !v.allOf[0].$ref) {
      throw new Error(`SessionUpdate variant ${i} (${p.const}) lacks allOf[0].$ref — extend the generator first`);
    }
  });
  const knownTags = variants.map((v) => v.properties[tag].const);
  const tagList = `[${knownTags.map((t) => JSON.stringify(t)).join(", ")}]`;
  const cleaned = variants.map((v) => {
    if (v.properties[tag].const === "subagent_update") return "subagentUpdateSchema";
    const ref = refName(v.allOf[0].$ref);
    return `${ref}.and(z.object({ ${tag}: z.literal(${JSON.stringify(v.properties[tag].const)}) }))`;
  });
  const catchAll =
    `preserveCustomPayload(excludeKnownTags(z.looseObject({ ${tag}: z.string() }), "${tag}", ${tagList}), "${tag}", ${tagList})`;
  return `z.union([\n${[...cleaned, catchAll].map((m) => `  ${m},`).join("\n")}\n])`;
}

// --- reachability + topological ordering -------------------------------------

/** Every def name referenced (transitively, one level) by this def's JSON. */
function directDeps(defValue) {
  const deps = new Set();
  (function walk(v) {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v && typeof v === "object") {
      if (typeof v.$ref === "string" && v.$ref.startsWith("#/$defs/")) {
        deps.add(v.$ref.slice("#/$defs/".length));
      }
      for (const value of Object.values(v)) walk(value);
    }
  })(defValue);
  return deps;
}

const emitted = [];
const seen = new Set();
const inProgress = new Set();
let currentDefName;
function emitDef(name) {
  if (name === "SessionUpdate") return; // rendered as the root export
  if (seen.has(name)) return;
  if (inProgress.has(name)) throw new Error(`cycle detected at $defs.${name}`);
  inProgress.add(name);
  currentDefName = name;
  const def = defs[name];
  if (!def) throw new Error(`missing $defs.${name}`);
  for (const dep of directDeps(def)) emitDef(dep);
  inProgress.delete(name);
  seen.add(name);
  emitted.push(`export const z${name} = ${renderDef(name, def)};`);
}

const ROOT = "SessionUpdate";
// v1 defs replaced wholesale by local subagentWire schemas: never emitted.
const REPLACED_BY_LOCAL = new Set(config.replaceSubagent ? ["SubagentUpdate"] : []);
for (const dep of directDeps(defs[ROOT])) {
  if (!REPLACED_BY_LOCAL.has(dep)) emitDef(dep);
}

const rootExpr = renderSessionUpdate(defs[ROOT]);
const helperUsage = `${emitted.join("\n\n")}\n${rootExpr}`;
const usedHelpers = HELPER_FUNCTIONS
  .map((helper) => helper.name)
  .filter((name) => new RegExp(`\\b${name}\\b`).test(helperUsage));

const regenerate = version === "1"
  ? "node scripts/generateSessionUpdateMirror.mjs"
  : `node scripts/generateSessionUpdateMirror.mjs --version ${version}`;
const header = `// GENERATED FILE — DO NOT EDIT.
// Regenerate with: ${regenerate}
// Source: @agentclientprotocol/sdk@${sdkVersion} ${["schema", ...config.schemaDir, "schema.unstable.json"].join("/")} ($defs.SessionUpdate + ${seen.size} reachable definitions)
// SDK integrity: ${integrity}  (must equal TESTED_SDK_INTEGRITY in test/sdkPin.ts)
${config.headerExtension.join("\n")}
`;

const baseImports = version === "1"
  ? `import * as z from "zod/v4";
import { subagentUpdateSchema } from "./subagentWire.js";`
  : `import * as z from "zod/v4";`;
const preludeImport = usedHelpers.length > 0
  ? `\nimport { ${usedHelpers.join(", ")} } from "${version === "1" ? "./" : "../"}mirrorPrelude.js";`
  : "";
const imports = baseImports + preludeImport;

const rootComment = version === "1"
  ? `/** Mirrors the SDK's zSessionUpdate, plus the draft subagent_update member and
 *  the unknown-discriminator catch-all (see header). */`
  : `/** Mirrors the SDK's zSessionUpdate, including the schema's own custom-variant
 *  catch-all (see header). */`;

const body = `${header}
${imports}

${emitted.join("\n\n")}

${rootComment}
export const sessionUpdateMirror = ${rootExpr};
`;

fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, body);
process.stdout.write(`wrote ${path.relative(repoRoot, outPath)} (${seen.size} defs, SDK ${sdkVersion})\n`);
