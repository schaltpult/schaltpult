// Where a boot lands: the address's project/chat (and its sign-in fragment)
// first, then the one-shot stored switch target left by the previous document.

import { parseFragment } from "../client/cloneBootstrap.js";
import type { KeyValueStore } from "../client/ports.js";
import { takeSwitchTarget, type SwitchTarget } from "../client/switchTarget.js";

export type BootTarget = {
  /** The project/chat to start at, when the boot names one. */
  readonly target: SwitchTarget | undefined;
  /** A `?project=` that names no target: offered as the project, never followed. */
  readonly projectHint: string | null;
  /** The address named the target: its query is dropped from the address bar. */
  readonly fromAddress: boolean;
};

/** The address names a project, and maybe a chat of it. With a chat, or in a
 * sign-in link, that is where to go; otherwise the project is only suggested.
 * The stored target is read and forgotten once, so that no later start of this
 * tab follows it again. */
export function bootTarget(search: string, hash: string, storage: KeyValueStore): BootTarget {
  const storedTarget = takeSwitchTarget(storage);
  const params = new URLSearchParams(search);
  const project = params.get("project");
  const chat = params.get("chat") || undefined;
  const signsIn = parseFragment(hash.slice(1)).kind === "token";
  const fromAddressTarget: SwitchTarget | undefined = project && (chat !== undefined || signsIn)
    ? { projectId: project, ...(chat === undefined ? {} : { chatId: chat }) } : undefined;
  return {
    target: fromAddressTarget ?? (project === null ? storedTarget : undefined),
    projectHint: fromAddressTarget === undefined ? project : null,
    fromAddress: fromAddressTarget !== undefined,
  };
}

/** `/?choose`: begin with the list of projects, as `--choose` of the terminal client. */
export const CHOOSE_PATH = "/?choose";
export function asksForProject(search: string): boolean {
  return new URLSearchParams(search).has("choose");
}

/** Drop the boot query; the fragment (a sign-in token or a clone ticket) stays. */
export function clearBootAddress(
  history: Pick<History, "replaceState">,
  location: Pick<Location, "pathname" | "hash">,
): void {
  history.replaceState(null, "", location.pathname + location.hash);
}
