import { COMMAND_COPY } from "../presentation/commandCopy.js";

// The keys of the chat and the web app, in one table: the handlers match from
// it, and the list of keys and the tooltips are written from it.

type Key = {
  /** `KeyboardEvent.key`; a letter goes by its position (`code`) instead,
   * because Option with a letter types another character on a Mac. */
  readonly key: string;
  readonly alt?: true;
  readonly shift?: true;
  /** Ctrl, or Cmd on a Mac. */
  readonly ctrl?: true;
  /** Further modifiers do not matter. */
  readonly loose?: true;
};
type Shortcut = { readonly group: string; readonly press: Key; readonly help: string };

const table = <Id extends string>(entries: Readonly<Record<Id, Shortcut>>): Readonly<Record<Id, Shortcut>> => entries;

const ANYWHERE = "Anywhere";
const CHAT = "In the chat";
const MESSAGE = "In the message box";
const REVIEW = "In the changes";
const LIST = "In the chat list";

export const SHORTCUTS = table({
  shortcuts: { group: ANYWHERE, press: { key: "?" }, help: "Show the keyboard shortcuts, outside of text fields" },
  palette: { group: ANYWHERE, press: { key: "k", ctrl: true }, help: "Search chats, projects, agents and commands" },
  leftPane: { group: ANYWHERE, press: { key: "l", alt: true }, help: "Show or hide the agents and chats at the left" },
  close: { group: ANYWHERE, press: { key: "Escape", loose: true }, help: "Close what is open on top" },
  previousMessage: { group: CHAT, press: { key: "ArrowUp", alt: true }, help: "Go to your previous message" },
  nextMessage: { group: CHAT, press: { key: "ArrowDown", alt: true }, help: COMMAND_COPY["transcript.nextMessage"].help },
  ownPrompts: { group: CHAT, press: { key: "j", alt: true }, help: "List your messages in this chat and go to one" },
  findInChat: { group: CHAT, press: { key: "k", alt: true }, help: "Find a text in this chat, also in folded tools and reasoning" },
  chatSidebar: { group: CHAT, press: { key: "i", alt: true }, help: "Show or hide the context use, plan, running work and queued messages of this chat" },
  earlierPrompts: { group: CHAT, press: { key: "r", alt: true }, help: "Search your earlier messages, in any chat of the project" },
  send: { group: MESSAGE, press: { key: "Enter", loose: true }, help: "Send the message, or choose the marked suggestion" },
  newLine: { group: MESSAGE, press: { key: "Enter", shift: true, loose: true }, help: "New line" },
  sendOther: { group: MESSAGE, press: { key: "Enter", alt: true, loose: true }, help: "While the agent works: send now instead of queue, or the reverse" },
  stop: { group: MESSAGE, press: { key: "Escape", loose: true }, help: "Stop the agent, when nothing else is open" },
  commentLines: { group: REVIEW, press: { key: "Enter", loose: true }, help: "Comment on the marked lines; the arrow keys mark them" },
  saveComment: { group: REVIEW, press: { key: "Enter", ctrl: true, loose: true }, help: "Keep the comment you are writing" },
  renameChat: { group: LIST, press: { key: "F2", loose: true }, help: "Rename the selected chat" },
});
export type ShortcutId = keyof typeof SHORTCUTS;

type Pressed = Pick<KeyboardEvent, "key" | "code" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey">;

export function pressed(id: ShortcutId, event: Pressed): boolean {
  const { key, ...press }: Key = SHORTCUTS[id].press;
  const alt = press.alt === true;
  if (/^[a-z]$/.test(key) ? !isLetter(event, key, alt) : event.key !== key) return false;
  const held: readonly (readonly [wanted: boolean, is: boolean])[] = [
    [alt, event.altKey === true], [press.ctrl === true, event.ctrlKey === true || event.metaKey === true],
    // Where `?` is typed with Shift depends on the keyboard.
    ...(key === "?" ? [] : [[press.shift === true, event.shiftKey === true] as const]),
  ];
  return held.every(([wanted, is]) => wanted === is || (press.loose === true && is));
}

/** With Alt by position; else by what the key types, which differs by layout. */
const isLetter = (event: Pressed, letter: string, alt: boolean): boolean =>
  alt ? event.code === `Key${letter.toUpperCase()}` : event.key.toLowerCase() === letter;

const KEY_NAMES: Readonly<Record<string, string>> = { ArrowUp: "Up", ArrowDown: "Down", Escape: "Esc" };

const onMac = (): boolean => typeof navigator !== "undefined" && /Mac|iP(hone|ad)/.test(navigator.platform ?? "");

/** As people write it: "Alt+Up". */
export function keyText(id: ShortcutId, mac = onMac()): string {
  const { key, alt, shift, ctrl }: Key = SHORTCUTS[id].press;
  return [
    ...(ctrl === true ? [mac ? "Cmd" : "Ctrl"] : []), ...(alt === true ? [mac ? "Option" : "Alt"] : []), ...(shift === true ? ["Shift"] : []),
    KEY_NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key),
  ].join("+");
}

type ShortcutGroup = { readonly title: string; readonly rows: readonly { readonly keys: string; readonly help: string }[] };

export function shortcutGroups(mac = onMac()): readonly ShortcutGroup[] {
  const groups = new Map<string, { keys: string; help: string }[]>();
  for (const [id, { group, help }] of Object.entries(SHORTCUTS) as [ShortcutId, Shortcut][]) {
    groups.set(group, [...(groups.get(group) ?? []), { keys: keyText(id, mac), help }]);
  }
  return [...groups].map(([title, rows]) => ({ title, rows }));
}

export { onMac };
