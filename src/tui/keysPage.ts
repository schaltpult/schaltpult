// "Keys": every action with its first and second key. The user presses the new
// key instead of writing its name; the choice goes to the settings file.

import { COMMAND_COPY, withEllipsis } from "../presentation/commandCopy.js";
import type { Dialog, MenuEntry, MenuHost, MenuPage } from "./chatMenu.js";
import type { KeyAction, KeyChanges, KeyRow, PressedKey } from "./keymap.js";
import { choice, createQuestions, words } from "./questions.js";
import { cleanLine } from "./sanitize.js";
import type { Theme } from "./theme.js";
import { errorMessage } from "../util/errorMessage.js";

export const KEYS_TITLE = COMMAND_COPY["panel.keyboardShortcuts"].label;
const SLOTS = ["First key", "Second key"] as const;
const NO_KEY = "none";

type Keys = readonly PressedKey[];
type KeysHost = Pick<MenuHost, "keys" | "tell" | "close" | "back"> & { changeKeys: NonNullable<MenuHost["changeKeys"]> };

const labelsOf = (keys: Keys): string => keys.map(({ label }) => label).join(", ");

/** `key` at `slot`; the key that was there takes its old place, if it had one. */
export function withKeyAt(keys: Keys, slot: number, key: PressedKey): Keys {
  const next = [...keys];
  const old = keys.findIndex(({ id }) => id === key.id);
  const replaced = keys[slot];
  if (old !== -1 && replaced === undefined) return keys;
  if (old !== -1) next[old] = replaced!;
  next[Math.min(slot, next.length)] = key;
  return next;
}

export function keysPage(theme: Theme, host: KeysHost): MenuPage {
  const { answer } = createQuestions(theme, host.close);
  let last: KeyAction | undefined;
  const rowOf = (action: KeyAction): KeyRow => host.keys.rows().find(row => row.action === action)!;

  /** The reason when nothing changed. */
  function save(changes: KeyChanges): string | undefined {
    try {
      host.changeKeys(changes);
      return undefined;
    } catch (error) {
      return cleanLine(errorMessage(error));
    }
  }
  const saveOrTell = (changes: KeyChanges): void => {
    const problem = save(changes);
    if (problem !== undefined) host.tell(problem);
  };
  const listed = (action: KeyAction, keys: Keys): KeyChanges => ({ [action]: keys.map(({ id }) => id) });

  /** Wait for the key; one that another action has is asked about. */
  function askKey(action: KeyAction, slot: number): Dialog {
    let refused: string | undefined;
    let taken: { readonly key: PressedKey; readonly from: KeyRow } | undefined;
    const use = (key: PressedKey, from?: KeyRow): void => {
      refused = save({
        ...listed(action, withKeyAt(rowOf(action).keys, slot, key)),
        ...(from === undefined ? {} : listed(from.action, from.keys.filter(({ id }) => id !== key.id))),
      });
      taken = undefined;
      if (refused === undefined) host.back();
    };
    return () => {
      if (taken !== undefined) {
        const { key, from } = taken;
        return {
          key: `taken:${key.id}`, title: `${key.label} is in use`,
          rows: [
            words(`It is a key for: ${from.help}`),
            choice("Choose another key", () => { taken = undefined; }),
            choice("Use it here instead", () => use(key, from)),
          ],
        };
      }
      return {
        key: "press", title: rowOf(action).help,
        rows: [
          words(`Press the new key for: ${SLOTS[slot]!.toLowerCase()}. Esc: cancel`),
          words(theme.dim("A function key, or a key with Ctrl or Alt. Some terminals, zellij and tmux keep keys for themselves; nothing happens here then.")),
          ...(refused === undefined ? [] : [words(theme.error(refused))]),
          choice("Cancel", host.back),
        ],
        press(key) {
          refused = undefined;
          const from = host.keys.rows().find(row => row.action !== action && row.keys.some(({ id }) => id === key.id));
          if (from === undefined) use(key);
          else if (from.fixed) refused = `${key.label} is needed for something else: ${from.help}`;
          else if (from.keys.length === 1) refused = `${key.label} is the only key for: ${from.help}. Give that another key first.`;
          else taken = { key, from };
        },
      };
    };
  }

  function actionPage(action: KeyAction): MenuPage {
    return {
      title: "Change keys",
      note: () => rowOf(action).help,
      entries: () => {
        const { keys, usual, own } = rowOf(action);
        return [
          ...SLOTS.slice(0, keys.length + 1).map((name, slot): MenuEntry => ({
            id: `slot:${slot}`, label: withEllipsis(name), mark: keys[slot]?.label ?? theme.dim(NO_KEY), ask: () => askKey(action, slot),
          })),
          ...(keys.length < 2 ? [] : keys.map((key): MenuEntry => ({
            id: `remove:${key.id}`, label: `Remove ${key.label}`, stays: true, thenSelect: "slot:0",
            run: () => saveOrTell(listed(action, keys.filter(({ id }) => id !== key.id))),
          }))),
          ...(own ? [{ id: "usual", label: "Use the usual keys", mark: labelsOf(usual), stays: true, thenSelect: "slot:0", run: () => saveOrTell({ [action]: undefined }) }] : []),
        ];
      },
    };
  }

  const askReset = (): Dialog => () => ({
    key: "reset-keys", title: "Use the usual keys for every action?",
    rows: [
      words("The keys you chose are removed from the settings file."),
      answer("Keep mine"),
      answer("Use the usual keys", () => saveOrTell(Object.fromEntries(host.keys.rows().filter(({ own }) => own).map(({ action }) => [action, undefined])))),
    ],
  });

  return {
    title: KEYS_TITLE,
    note: () => "First and second key of each action. Enter: change. A change counts at once.",
    current: () => last,
    entries: () => {
      const rows = host.keys.rows();
      const cells = rows.map(({ keys: [first, ...others] }) => [first?.label ?? NO_KEY, labelsOf(others)] as const);
      const fixed = host.keys.fixedRows();
      const firstWidth = Math.max(...cells.map(([first]) => first.length));
      const width = firstWidth + 2 + Math.max(...cells.map(([, others]) => others.length));
      return [
        ...rows.map(({ action, help, own, fixed: locked }, at): MenuEntry => ({
          id: action,
          label: `${`${cells[at]![0].padEnd(firstWidth)}  ${cells[at]![1]}`.padEnd(width)}  ${help}`,
          ...(locked ? { mark: theme.dim("fixed"), stays: true, run: () => host.tell("This key cannot be changed.") }
            : { ...(own ? { mark: theme.accent("changed") } : {}), open: () => { last = action; return actionPage(action); } }),
        })),
        ...fixed.map(([names, help]): MenuEntry => ({
          id: `fixed:${names}`, label: `${names.padEnd(width)}  ${help}`, mark: theme.dim("fixed"), stays: true, run: () => host.tell("This key cannot be changed."),
        })),
        ...(rows.some(({ own }) => own) ? [{ id: "reset-keys", label: withEllipsis("Use the usual keys for every action"), ask: askReset }] : []),
      ];
    },
  };
}
