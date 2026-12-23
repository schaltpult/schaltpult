// The user's own keys and colours, from a file they write by hand. What is
// wrong in it is named and left out; the rest counts.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { createKeymap, type Keymap } from "./keymap.js";
import { cleanLine } from "./sanitize.js";
import { COLOR_NAMES, THEME_COLORS, type ThemeColors } from "./theme.js";

export type TuiSettings = {
  readonly keys: Keymap;
  readonly colors: ThemeColors;
  /** A sentence for each entry that does not count. */
  readonly problems: readonly string[];
};

const TEMPLATE = `${JSON.stringify({ keys: {}, colors: {} }, null, 2)}\n`;

function readColors(raw: unknown, problems: string[]): ThemeColors {
  const colors: { -readonly [Name in keyof ThemeColors]: ThemeColors[Name] } = {};
  if (raw === undefined) return colors;
  if (!isPlainObject(raw)) { problems.push("\"colors\" must be an object."); return colors; }
  for (const [name, value] of Object.entries(raw)) {
    const known = THEME_COLORS.find(entry => entry === name);
    if (known === undefined) problems.push(`There is no colour "${cleanLine(name)}". There are: ${THEME_COLORS.join(", ")}.`);
    else if ((typeof value === "string" && Object.hasOwn(COLOR_NAMES, value)) || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 255)) {
      colors[known] = value as string | number;
    } else problems.push(`"${known}" needs a number from 0 to 255 or one of: ${Object.keys(COLOR_NAMES).join(", ")}.`);
  }
  return colors;
}

export function parseTuiSettings(text: string): TuiSettings {
  const problems: string[] = [];
  let raw: unknown;
  try {
    raw = JSON.parse(text);
    if (!isPlainObject(raw)) throw new Error("it is not an object");
  } catch (error) {
    return { keys: createKeymap(), colors: {}, problems: [`The file is not used: ${cleanLine(errorMessage(error))}`] };
  }
  const { keys, colors, ...rest } = fieldsOf(raw);
  for (const name of Object.keys(rest)) problems.push(`"${cleanLine(name)}" is not known. There are: keys, colors.`);
  if (keys !== undefined && !isPlainObject(keys)) problems.push("\"keys\" must be an object.");
  return { keys: createKeymap(isPlainObject(keys) ? keys : {}, problem => problems.push(problem)), colors: readColors(colors, problems), problems };
}

export function readTuiSettings(path: string): TuiSettings {
  try {
    return parseTuiSettings(readFileSync(path, "utf8"));
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return { keys: createKeymap(), colors: {}, problems: missing ? [] : [`The file cannot be read: ${cleanLine(errorMessage(error))}`] };
  }
}

/** Something to start from, when there is no file yet. */
export function prepareTuiSettings(path: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path, TEMPLATE, { mode: 0o600, flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
}
