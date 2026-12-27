// The user's own keys and colours, from a file they write by hand or change in
// the "Keys" menu. What is wrong in it is named and left out; the rest counts.

import { randomBytes } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errorMessage } from "../util/errorMessage.js";
import { fieldsOf, isPlainObject } from "../util/guards.js";
import { createKeymap, type KeyChanges, type Keymap } from "./keymap.js";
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

/** Change keys in the file and keep everything else in it. Throws a sentence,
 * and writes nothing, when the file is broken or an action would be worse off. */
export function changeTuiKeys(path: string, changes: KeyChanges): Keymap {
  prepareTuiSettings(path);
  // The file may be a link into the user's own collection of settings.
  const file = realpathSync(path);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`Not changed, because ${path} cannot be read: ${errorMessage(error)}`);
  }
  const before = isPlainObject(raw) ? raw.keys ?? {} : undefined;
  if (!isPlainObject(raw) || !isPlainObject(before)) throw new Error(`Not changed, because ${path} is not as expected. Correct it in your editor.`);
  const old: string[] = [];
  createKeymap(before, problem => old.push(problem));
  const chosen: Record<string, unknown> = { ...before };
  for (const [action, keys] of Object.entries(changes)) {
    if (keys === undefined) delete chosen[action];
    else chosen[action] = keys.length === 1 ? keys[0] : keys;
  }
  const keymap = createKeymap(chosen, problem => { if (!old.includes(problem)) throw new Error(`Not changed. ${problem}`); });
  const temporary = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(temporary, `${JSON.stringify({ ...raw, keys: chosen }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    // The user may share the file; the umask does not apply to chmod.
    chmodSync(temporary, statSync(file).mode & 0o777);
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return keymap;
}
