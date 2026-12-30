// "Continue in the browser": a link to the displayed chat in the web app, with
// a one-time token that signs the browser in.

import { COMMAND_COPY } from "../presentation/commandCopy.js";
import type { Dialog } from "./chatMenu.js";
import { cleanLine } from "./sanitize.js";
import { linksShown, terminalLink } from "./terminalLink.js";
import type { Theme } from "./theme.js";
import { choice, words } from "./questions.js";
import type { PromptRow } from "./views/promptPanel.js";
import { errorMessage } from "../util/errorMessage.js";


export type BrowserLink = {
  /** Only a browser on this computer reaches the address this client uses. */
  readonly onlyHere: boolean;
  /** The server ends with this client. */
  readonly endsWithClient: boolean;
  /** The first is the address this client uses; the others are for other
   * computers. Built from checked parts, so they are safe to draw. */
  readonly urls: Promise<readonly string[]>;
};

const hostOf = (url: string): string => new URL(url).host;

export function browserDialog(theme: Theme, link: BrowserLink, host: { copy(text: string): void; close(): void; refresh(): void }): Dialog {
  let urls: readonly string[] | undefined;
  let problem: string | undefined;
  void link.urls.then(value => { urls = value; }, (error: unknown) => { problem = cleanLine(errorMessage(error)); }).then(host.refresh);
  return () => {
    const close = choice("Close", host.close);
    const title = COMMAND_COPY["panel.continueInBrowser"].title;
    if (urls === undefined) return { key: "browser-link:waiting", title, rows: [words(problem === undefined ? "Getting a link…" : theme.error(problem)), close] };
    const several = urls.length > 1;
    return {
      key: "browser-link:ready", title,
      rows: [
        ...urls.map(url => words(theme.accent(terminalLink(url, url)))),
        ...(linksShown() ? [words("Most terminals need Shift or Ctrl with a click on a link, because this client captures the mouse.")] : []),
        words(`${several ? "These links sign" : "The link signs"} one browser in without a password, once and for 5 minutes: do not share ${several ? "them" : "it"}.`),
        ...(link.onlyHere ? [words(several ? "The first works only on the computer where this terminal client runs. Use another on other devices; that connection is not encrypted."
          : "It works only on the computer where this terminal client runs.")] : []),
        ...(link.endsWithClient ? [words(`This client started the server, so the server stops when you quit here, unless you choose "${COMMAND_COPY["panel.keepServer"].label}" in the menu.`)] : []),
        ...urls.map((url): PromptRow => choice(several ? `Copy the link for ${hostOf(url)}` : "Copy the link", () => { host.close(); host.copy(url); })),
        close,
      ],
    };
  };
}
