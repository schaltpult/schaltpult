// Every key of the terminal client, in one table: the dispatcher matches from
// it, the status line and the help screen render from it.

import { isKeyRelease, matchesKey, parseKey, type KeyId } from "@earendil-works/pi-tui";
import { COMMAND_COPY } from "../presentation/commandCopy.js";
import { cleanLine } from "./sanitize.js";

export type KeyAction =
  | "previousMessage" | "nextMessage" | "ownMessages" | "findInChat" | "earlierMessages" | "writeInEditor"
  | "help" | "find" | "agents" | "chats" | "projects" | "newChat" | "menu" | "rowMenu" | "options" | "sidebar" | "details" | "toolDisplay" | "reasoningDisplay" | "nextInput" | "pasteImage" | "sendOther"
  | "focus" | "close" | "quit" | "follow" | "lineUp" | "lineDown";

type Binding = {
  readonly action: KeyAction;
  readonly keys: readonly KeyId[];
  /** Where the keys themselves do not say it well. */
  readonly label?: string;
  readonly help: string;
  /** Said after the first key in the status line. */
  readonly hint?: string;
};

const BINDINGS: readonly Binding[] = [
  // Function keys first: zellij and tmux setups take many Ctrl keys,
  // and zellij Alt with F, H, I, J, K, L, N, O and P.
  { action: "help", keys: ["f1"], help: "Show or hide this help", hint: "help" },
  { action: "chats", keys: ["f2", "ctrl+p"], help: COMMAND_COPY["command.switchChat"].surfaces.terminal, hint: "chats" },
  { action: "find", keys: ["f9"], help: COMMAND_COPY["command.findChat"].help },
  { action: "agents", keys: ["f8"], help: "Show or hide the agents and their saved sessions", hint: "agents" },
  { action: "newChat", keys: ["f4", "ctrl+n"], help: COMMAND_COPY["chat.new"].help, hint: "new" },
  { action: "menu", keys: ["f5"], help: "Menu: model, copy, files, queue, fork, display, rename, close", hint: "menu" },
  { action: "rowMenu", keys: ["alt+m"], help: "What you can do with the selected chat, agent or session; the same as a right click on it" },
  { action: "options", keys: ["alt+o"], help: "Model and other options of this chat" },
  { action: "sidebar", keys: ["f10", "alt+i"], help: "Show or hide the context use, plan, running work and queued messages of this chat" },
  { action: "details", keys: ["f6"], help: "Show or hide the details of tools, thoughts and compactions", hint: "details" },
  { action: "toolDisplay", keys: ["alt+t"], help: "Next display of tool calls: Auto-collapse, Collapsed, Show, Hide" },
  { action: "reasoningDisplay", keys: ["alt+r"], help: "Next display of reasoning: Auto-collapse, Collapsed, Show, Hide" },
  { action: "nextInput", keys: ["f7"], help: COMMAND_COPY["chat.nextNeedingInput"].help },
  { action: "projects", keys: ["f3", "ctrl+o"], help: "Choose another project", hint: "projects" },
  { action: "focus", keys: ["tab", "shift+tab"], label: "Tab", help: "Move between message box, question, chat list and agents" },
  { action: "sendOther", keys: ["alt+s"], help: "While the agent works: send now instead of queue, or the reverse" },
  { action: "pasteImage", keys: ["ctrl+v"], help: "Attach the image in the clipboard" },
  { action: "close", keys: ["escape"], help: "Close the top window; twice in the message box: stop the turn" },
  { action: "quit", keys: ["ctrl+c"], help: "Empty the message box; twice when it is empty: quit", hint: "twice quit" },
  { action: "previousMessage", keys: ["shift+up"], help: COMMAND_COPY["transcript.previousMessage"].help },
  { action: "nextMessage", keys: ["shift+down"], help: COMMAND_COPY["transcript.nextMessage"].help },
  { action: "ownMessages", keys: ["alt+j"], help: "List your messages in this chat and go to one" },
  { action: "findInChat", keys: ["f12", "alt+k", "ctrl+shift+f"], help: "Find a text in this chat, also in folded tools and thoughts; Enter: next match" },
  { action: "earlierMessages", keys: ["ctrl+r"], help: "Search what you sent before, in any chat of the project" },
  { action: "writeInEditor", keys: ["alt+e"], help: "Write the message in your editor ($VISUAL or $EDITOR)" },
  { action: "follow", keys: ["end", "ctrl+end"], help: "Go to the newest text and follow it" },
  { action: "lineUp", keys: ["up"], label: "Up / Down", help: "Move in a list, or up from the first row to its heading; earlier messages in an empty message box" },
  { action: "lineDown", keys: ["down"], label: "", help: "" },
];

/** Keys the focused view handles itself. */
const VIEW_HELP: readonly (readonly [string, string])[] = [
  ["Enter", "Send the message, choose the selected entry, or fold or unfold a heading in the left panes"],
  ["Letters in a menu", "Show only the entries with these words"],
  ["Ctrl+F in the models", "Make the model a favourite, or no longer"],
  ["Alt+Enter, Ctrl+J", "New line in the message"],
  ["/  and  @", "Commands of the agent; files of the project"],
  ["Enter and S in \"This chat\"", "Go to the selected plan or work; stop it, where the agent offers that"],
  ["PgUp / PgDn", "Scroll one page"],
  ["Ctrl+Home", "Go to the oldest text"],
];

const FIXED: ReadonlySet<KeyAction> = new Set(["lineUp", "lineDown"]);
/** Terminals send these for Enter, Tab, Backspace and Esc. */
const SAME_AS_ANOTHER: ReadonlySet<string> = new Set(["ctrl+m", "ctrl+j", "ctrl+i", "ctrl+h", "ctrl+["]);
const RESERVED: ReadonlySet<string> = new Set(BINDINGS.flatMap(({ action, keys }) => action === "quit" || action === "close" ? keys : []));
const MODIFIERS = { ctrl: "Ctrl", alt: "Alt", shift: "Shift", super: "Super" } as const;
const KEY_NAMES: Readonly<Record<string, string>> = {
  escape: "Esc", tab: "Tab", enter: "Enter", space: "Space", backspace: "Backspace", delete: "Del", insert: "Ins",
  home: "Home", end: "End", pageup: "PgUp", pagedown: "PgDn", up: "Up", down: "Down", left: "Left", right: "Right",
};

type ReadKey = { readonly id: KeyId; readonly label: string };
export type PressedKey = ReadKey;

/** An action with its keys, the first one first. */
export type KeyRow = {
  readonly action: KeyAction;
  readonly help: string;
  readonly keys: readonly PressedKey[];
  /** The keys without a choice of the user. */
  readonly usual: readonly PressedKey[];
  /** The user chose them. */
  readonly own: boolean;
  /** They cannot be changed. */
  readonly fixed: boolean;
};

/** New keys by action; undefined: the usual ones. */
export type KeyChanges = Readonly<Partial<Record<KeyAction, readonly string[] | undefined>>>;

/** One spelling for each key, and its name for people. */
function readKey(text: string): ReadKey | undefined {
  const parts = text.trim().toLowerCase().split("+");
  const base = parts.pop() ?? "";
  const modifiers = (Object.keys(MODIFIERS) as (keyof typeof MODIFIERS)[]).filter(name => parts.includes(name));
  if (modifiers.length !== parts.length || !(Object.hasOwn(KEY_NAMES, base) || /^(?:f[1-9]|f1[0-2]|[!-~])$/.test(base))) return undefined;
  return {
    id: [...modifiers, base].join("+") as KeyId,
    label: [...modifiers.map(name => MODIFIERS[name]), KEY_NAMES[base] ?? base.toUpperCase()].join("+"),
  };
}

/** The key a terminal reports; undefined for anything else, such as the mouse. */
export function pressedKey(data: string): PressedKey | undefined {
  const text = isKeyRelease(data) ? undefined : parseKey(data);
  if (text === undefined) return undefined;
  // One that cannot be named is still a key, which is then refused.
  return readKey(text) ?? { id: text as KeyId, label: cleanLine(text) };
}

/** Would the message box or a list lose a key it needs? */
function isTyping({ id }: ReadKey): boolean {
  if (/(?:^|\+)f\d+$/.test(id)) return false;
  return !/^(?:ctrl|alt|super)\+/.test(id) && !/^shift\+(?:up|down|left|right|home|end|pageup|pagedown|insert)$/.test(id);
}

/** F1 to F12 by number; other keys come after them, in the order of the table. */
const functionKey = (id: string): number => Number(/^f(\d+)$/.exec(id)?.[1] ?? 99);

export type Keymap = {
  action(data: string): KeyAction | undefined;
  helpRows(): readonly (readonly [string, string])[];
  /** Every action. */
  rows(): readonly KeyRow[];
  /** What the focused view does with keys of its own. */
  fixedRows(): readonly (readonly [string, string])[];
  /** The keys named in the status line; a click on one does the same. */
  statusHints(): readonly { readonly action: KeyAction; readonly text: string }[];
  /** The first key of an action, as people write it. */
  name(action: KeyAction): string;
};

/** A keymap that can be replaced while the client runs. */
export function liveKeymap(now: () => Keymap): Keymap {
  return {
    action: data => now().action(data), helpRows: () => now().helpRows(), rows: () => now().rows(), fixedRows: () => now().fixedRows(),
    statusHints: () => now().statusHints(), name: action => now().name(action),
  };
}

/** `chosen`: the user's keys by action, one or a list. An action keeps its
 * usual keys when they are not usable, and loses one that is given away. */
export function createKeymap(chosen: Readonly<Record<string, unknown>> = {}, problem: (text: string) => void = () => {}): Keymap {
  const own = new Map<KeyAction, readonly ReadKey[]>();
  const taken = new Map<string, KeyAction>();
  const actions = BINDINGS.filter(({ action }) => !FIXED.has(action));
  for (const [name, value] of Object.entries(chosen)) {
    const binding = actions.find(({ action }) => action === name);
    if (binding === undefined) {
      problem(`There is no action "${cleanLine(name)}". There are: ${actions.map(({ action }) => action).join(", ")}.`);
      continue;
    }
    const usual: readonly string[] = binding.keys;
    const keys: ReadKey[] = [];
    for (const text of Array.isArray(value) ? value as unknown[] : [value]) {
      const key = typeof text === "string" ? readKey(text) : undefined;
      const said = `"${cleanLine(String(text))}" for ${name}`;
      if (key === undefined) problem(`${said} is not a key. Write it like f5, ctrl+r or shift+up.`);
      else if (SAME_AS_ANOTHER.has(key.id)) problem(`${said}: terminals send this for Enter, Tab, Backspace or Esc.`);
      else if (!usual.includes(key.id) && (RESERVED.has(key.id) || isTyping(key))) problem(`${said} is needed for something else. Use a function key, or one with Ctrl or Alt.`);
      else if (taken.has(key.id)) problem(`${said} is already the key for ${taken.get(key.id)}.`);
      else { keys.push(key); taken.set(key.id, binding.action); }
    }
    if (keys.length > 0) own.set(binding.action, keys);
  }
  const bindings = BINDINGS.map(binding => {
    const { action } = binding;
    const keys = own.get(action) ?? binding.keys.map(key => readKey(key)!).filter(({ id }) => (taken.get(id) ?? action) === action);
    if (keys.length === 0) problem(`No key is left for ${action}.`);
    const label = own.has(action) ? undefined : binding.label;
    return { ...binding, keys, label: label ?? keys.map(key => key.label).join(", ") };
  });
  return {
    action: data => bindings.find(({ keys }) => keys.some(({ id }) => matchesKey(data, id)))?.action,
    rows: () => bindings.map(({ action, help, keys }) => ({
      action, keys, usual: BINDINGS.find(binding => binding.action === action)!.keys.map(key => readKey(key)!),
      help: action === "lineDown" ? "The same, downwards" : help, own: own.has(action), fixed: FIXED.has(action),
    })),
    fixedRows: () => VIEW_HELP,
    helpRows: () => [...bindings.filter(({ label }) => label !== "").map(({ label, help }) => [label, help] as const), ...VIEW_HELP],
    statusHints: () => bindings
      .flatMap(({ action, hint, keys: [first] }) => hint === undefined || first === undefined ? [] : [{ action, text: `${first.label} ${hint}`, id: first.id }])
      .sort((a, b) => functionKey(a.id) - functionKey(b.id))
      .map(({ action, text }) => ({ action, text })),
    name: action => bindings.find(binding => binding.action === action)?.keys[0]?.label ?? "the menu",
  };
}
