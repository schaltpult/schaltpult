// Links the terminal can open (OSC 8). The address is always readable beside or
// as the link's text, so a terminal that ignores the sequence loses nothing.

import { getCapabilities, hyperlink, setCapabilities } from "@earendil-works/pi-tui";
import { isAllowedUrl } from "../util/safeUrl.js";

/** pi-tui sends links only to terminals it knows, because it would hide the
 * address from others; this client shows it (`showLinkUrls`).
 * `PI_HYPERLINKS=0` still turns links off. */
export function linksInEveryTerminal(env: NodeJS.ProcessEnv = process.env): void {
  setCapabilities({ ...getCapabilities(), hyperlinks: env.PI_HYPERLINKS !== "0" });
}

/** Whether links are drawn as OSC 8 (`PI_HYPERLINKS=0` turns them off). */
export function linksShown(): boolean {
  return getCapabilities().hyperlinks;
}

/** `label` is cleaned; it leads to `address` when that is http or https. */
export function terminalLink(label: string, address: string): string {
  // The parsed form has no control characters, whatever the agent sent.
  return getCapabilities().hyperlinks && isAllowedUrl(address) ? hyperlink(label, new URL(address).href) : label;
}
