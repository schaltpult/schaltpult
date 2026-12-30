// The canonical browser-safe ACP payload projection —
// options/commands shape guards extracted from connection.ts. Pure module:
// no SDK, Node, or VS Code imports, so both the host wire handlers and the
// webview consume one canonical semantics without dragging connection
// infrastructure into the browser bundle.

import { SHARED_TERMS } from "../presentation/commandCopy.js";
import { isPlainObject as isObject } from "../util/guards.js";
import { mapValid } from "../util/mapValid.js";

/** The agent chooses the id of a tool call and ACP sets no limit. Every check of
 * one that comes back from a view uses this. */
export const MAX_TOOL_CALL_ID_LENGTH = 4096;

/** The single legacy-modes picker id. */
export const LEGACY_MODE_OPTION_ID = "mode";

export type SlashCommandView = { name: string; description: string; inputHint?: string };
/** One advertised session option's identity for settings/configuration surfaces. */
export type AdvertisedSessionOption = { id: string; name: string };
type ConfigOptionValueView = { value: string; label: string; description?: string; group?: string };
/** A config option; grouped value lists flatten. An on/off option carries
 * `type: "boolean"` and the two `ON_OFF_VALUES`, so everything that checks or
 * remembers a value treats it as a list; only the wire needs a real boolean. */
export type ConfigOptionView = {
  type?: "boolean";
  id: string;
  name: string;
  description?: string;
  category?: string;
  currentValue: string;
  values: ConfigOptionValueView[];
};
const ON_OFF_VALUES: readonly ConfigOptionValueView[] = [{ value: "true", label: SHARED_TERMS.marks.on }, { value: "false", label: SHARED_TERMS.marks.off }];

/** What an on/off option adds to the fields every option has. */
function onOffFields(currentValue: boolean): Pick<ConfigOptionView, "type" | "currentValue" | "values"> {
  return { type: "boolean", currentValue: String(currentValue), values: ON_OFF_VALUES.map(value => ({ ...value })) };
}

/** A picked value as the agent expects it: a boolean for an on/off option. */
export function wireOptionValue(view: SessionOptionsView | undefined, configId: string, value: string): string | boolean {
  const option = view?.source === "configOptions" ? view.options.find(entry => entry.id === configId) : undefined;
  return option?.type === "boolean" ? value === "true" : value;
}

/** Never-both canonical options view ("none" is a visible fallback state). */
export type SessionOptionsView =
  | { source: "configOptions"; options: ConfigOptionView[] }
  | { source: "modes"; currentId: string | null; available: { id: string; name: string; description?: string }[] }
  | { source: "none" };

/** Shape guard: undefined = malformed/absent (keep old state),
 * an array (possibly empty) = a well-formed full-list replacement. */
export function parseAvailableCommands(raw: unknown): SlashCommandView[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SlashCommandView[] = [];
  for (const entry of raw) {
    if (!isObject(entry) || typeof entry.name !== "string" || typeof entry.description !== "string") continue;
    const input = isObject(entry.input) ? entry.input : undefined;
    out.push({
      name: entry.name,
      description: entry.description,
      ...(input !== undefined && typeof input.hint === "string" ? { inputHint: input.hint } : {}),
    });
  }
  return out;
}

type FlatSelectValue = { value: string; label: string; description?: string };
type SelectValueEntry = Record<string, unknown> & { value: string; name: string };

/** A parsed select group: `id` is the wire group id, `label` the display
 *  name (the group's `name`, else its id); either is undefined when absent. */
type SelectGroup = { id: string | undefined; label: string | undefined };

/** Shared select-value loop: v1/v2 differ only in the group key and how a
 *  grouped value is projected. Flat values project identically in both.
 *
 * Rules:
 * - An entry with an `options` array is a group, whatever else it carries;
 *   the group object itself never becomes a flat value.
 * - Otherwise the entry is flat: it needs a string `value`; its label is
 *   `name` when that is a string, else the value. */
function parseSelectEntries<T>(
  raw: unknown,
  groupKey: "group" | "groupId",
  groupedValue: (group: SelectGroup, value: SelectValueEntry) => T,
): (FlatSelectValue | T)[] {
  if (!Array.isArray(raw)) return [];
  const out: (FlatSelectValue | T)[] = [];
  for (const entry of raw) {
    if (!isObject(entry)) continue;
    if (!Array.isArray(entry.options)) {
      const value = toSelectValue(entry);
      if (value) out.push(toFlatValue(value));
      continue;
    }
    const id = entry[groupKey];
    const group: SelectGroup = {
      id: typeof id === "string" ? id : undefined,
      label: typeof entry.name === "string" ? entry.name : typeof id === "string" ? id : undefined,
    };
    for (const option of entry.options) {
      if (!isObject(option)) continue;
      const value = toSelectValue(option);
      if (value) out.push(groupedValue(group, value));
    }
  }
  return out;
}

/** A select value needs a string `value`; a missing string `name` falls back to it. */
function toSelectValue(entry: Record<string, unknown>): SelectValueEntry | undefined {
  if (typeof entry.value !== "string") return undefined;
  return { ...entry, value: entry.value, name: typeof entry.name === "string" ? entry.name : entry.value };
}

function toFlatValue(value: SelectValueEntry): FlatSelectValue {
  return {
    value: value.value,
    label: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
  };
}

function parseSelectValues(raw: unknown): ConfigOptionValueView[] {
  // Keep the group label so the panel can render group headers.
  return parseSelectEntries(raw, "group", (group, value) => ({
    ...toFlatValue(value),
    ...(group.label !== undefined ? { group: group.label } : {}),
  }));
}

/** Non-empty selects and on/off options survive; unknown types and malformed entries drop (spec: ignore). */
export function parseConfigOptions(raw: unknown): ConfigOptionView[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return mapValid(raw, (entry) => {
    if (!isObject(entry) || typeof entry.id !== "string" || typeof entry.name !== "string") return undefined;
    const base = {
      id: entry.id,
      name: entry.name,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      ...(typeof entry.category === "string" ? { category: entry.category } : {}),
    };
    if (entry.type === "boolean" && typeof entry.currentValue === "boolean") return { ...base, ...onOffFields(entry.currentValue) };
    if (entry.type !== "select" || typeof entry.currentValue !== "string") return undefined;
    const values = parseSelectValues(entry.options);
    if (values.length === 0) return undefined;
    return { ...base, currentValue: entry.currentValue, values };
  });
}

/** Never-both rule: configOptions with ≥1 usable option wins, else
 * legacy modes, else the explicit no-options state. */
export function captureSessionOptions(response: unknown): SessionOptionsView {
  const r = isObject(response) ? response : {};
  const options = parseConfigOptions(r.configOptions);
  if (options !== undefined && options.length > 0) return { source: "configOptions", options };
  const modes = isObject(r.modes) ? r.modes : undefined;
  if (modes !== undefined && Array.isArray(modes.availableModes)) {
    const available: { id: string; name: string; description?: string }[] = [];
    for (const m of modes.availableModes) {
      if (isObject(m) && typeof m.id === "string" && typeof m.name === "string") {
        available.push({ id: m.id, name: m.name, ...(typeof m.description === "string" ? { description: m.description } : {}) });
      }
    }
    return {
      source: "modes",
      currentId: typeof modes.currentModeId === "string" ? modes.currentModeId : null,
      available,
    };
  }
  return { source: "none" };
}

// --- v2 projections ---------------------------------------------------------
// v2 renamed the option identifier to `configId`, the select group identifier
// to `groupId`, added boolean options, and removed modes entirely. The
// v1 functions above stay untouched so v1 parsing is byte-identical.

type ConfigOptionValueViewV2 = {
  value: string;
  label: string;
  description?: string;
  /** `SessionConfigSelectGroup.groupId` for a grouped select value. */
  groupId?: string;
  /** Display label: the group's `name`, else its `groupId`; omitted without either. */
  group?: string;
};

type ConfigOptionViewV2 =
  | {
      type: "select";
      configId: string;
      name: string;
      description?: string;
      category?: string;
      currentValue: string;
      values: ConfigOptionValueViewV2[];
    }
  | {
      type: "boolean";
      configId: string;
      name: string;
      description?: string;
      category?: string;
      currentValue: boolean;
    };

function parseSelectValuesV2(raw: unknown): ConfigOptionValueViewV2[] {
  return parseSelectEntries(raw, "groupId", (group, value) => ({
    value: value.value,
    label: value.name,
    ...(group.id !== undefined ? { groupId: group.id } : {}),
    ...(group.label !== undefined ? { group: group.label } : {}),
    ...(typeof value.description === "string" ? { description: value.description } : {}),
  }));
}

/** v2 option list → views. Select (flat or grouped) and boolean survive;
 *  unknown option types are ignored as the spec asks. */
export function parseConfigOptionsV2(raw: unknown): ConfigOptionViewV2[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  return mapValid(raw, (entry): ConfigOptionViewV2 | undefined => {
    if (!isObject(entry) || typeof entry.configId !== "string" || typeof entry.name !== "string") return undefined;
    const base = {
      configId: entry.configId,
      name: entry.name,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
      ...(typeof entry.category === "string" ? { category: entry.category } : {}),
    };
    if (entry.type === "select") {
      if (typeof entry.currentValue !== "string") return undefined;
      const values = parseSelectValuesV2(entry.options);
      if (values.length === 0) return undefined;
      return { ...base, type: "select", currentValue: entry.currentValue, values };
    }
    if (entry.type === "boolean") {
      if (typeof entry.currentValue !== "boolean") return undefined;
      return { ...base, type: "boolean", currentValue: entry.currentValue };
    }
    return undefined;
  });
}

/** v2 option list → the option view both protocol versions share. */
export function configOptionViewsV2(raw: unknown): ConfigOptionView[] | undefined {
  return parseConfigOptionsV2(raw)?.map((option) => {
    const base = {
      id: option.configId,
      name: option.name,
      ...(option.description !== undefined ? { description: option.description } : {}),
      ...(option.category !== undefined ? { category: option.category } : {}),
    };
    if (option.type === "boolean") return { ...base, ...onOffFields(option.currentValue) };
    return {
      ...base,
      currentValue: option.currentValue,
      values: option.values.map((value) => ({
        value: value.value,
        label: value.label,
        ...(value.description !== undefined ? { description: value.description } : {}),
        // Display label first; the id is the fallback for groups without a name.
        ...(value.group !== undefined ? { group: value.group } : value.groupId !== undefined ? { group: value.groupId } : {}),
      })),
    };
  });
}

/** v2 slash commands: `type: "command"` entries only; other command kinds
 *  (custom, `skill`) MUST NOT be displayed as slash commands. A text input
 *  contributes its hint; any other/unrenderable input just hides the hint. */
export function parseAvailableCommandsV2(raw: unknown): SlashCommandView[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: SlashCommandView[] = [];
  for (const entry of raw) {
    if (!isObject(entry) || entry.type !== "command") continue;
    if (typeof entry.name !== "string" || typeof entry.description !== "string") continue;
    const input = isObject(entry.input) ? entry.input : undefined;
    out.push({
      name: entry.name,
      description: entry.description,
      ...(input !== undefined && input.type === "text" && typeof input.hint === "string"
        ? { inputHint: input.hint }
        : {}),
    });
  }
  return out;
}
