// The decorated markdown-body sink used by every markdown row.

import { createHtmlBody } from "./htmlBody.js";
import { decorateCodeBlocks } from "./codeBlocks.js";
import type { CopyTextBridge } from "./codeBlocks.js";

/** A markdown body whose code blocks get the browser copy chrome. */
export function markdownBody(
  host: HTMLElement,
  env: { copyText?: CopyTextBridge },
): (html: string) => void {
  return createHtmlBody(host, added => decorateCodeBlocks(added, env.copyText));
}
