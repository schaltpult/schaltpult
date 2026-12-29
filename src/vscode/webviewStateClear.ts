// Reset-all's webview-state clear handshake: post one nonce'd clear frame to
// the attached chat surface and resolve on its acknowledgement, timeout,
// delivery failure or surface retirement. Never throws.

import { randomBytes } from "node:crypto";
import { RESET_CLEAR_STATE_FRAME, type ResetClearStateFrame, type WebviewStateClearResult } from "../wire/resetState.js";
import type { ChatSurface } from "./chatSurface.js";

export type PendingStateClear = { nonce: string; done(): void; cancel(): void };

export type WebviewStateClearHost = {
  view: ChatSurface | undefined;
  viewVisibleHint: boolean;
  pendingStateClear: PendingStateClear | undefined;
};

export function createWebviewStateClear(host: WebviewStateClearHost) {
  function request(timeoutMs: number): Promise<WebviewStateClearResult> {
    const target = host.view;
    if (target === undefined || !host.viewVisibleHint || target.visible === false) return Promise.resolve("unavailable");
    const nonce = randomBytes(8).toString("hex");
    return new Promise<WebviewStateClearResult>((resolve) => {
      const finish = (result: WebviewStateClearResult): void => {
        clearTimeout(timer);
        if (host.pendingStateClear?.nonce === nonce) host.pendingStateClear = undefined;
        resolve(result);
      };
      const timer = setTimeout(() => finish("timeout"), timeoutMs);
      host.pendingStateClear = { nonce, done: () => finish("cleared"), cancel: () => finish("unavailable") };
      const frame: ResetClearStateFrame = { t: RESET_CLEAR_STATE_FRAME, nonce };
      Promise.resolve(target.webview.postMessage(frame)).then(
        (delivered) => { if (delivered === false) finish("unavailable"); },
        () => finish("unavailable"),
      );
    });
  }

  /** The surface answered the outstanding clear frame (nonce-matched). */
  function acknowledge(nonce: unknown): void {
    if (typeof nonce === "string" && host.pendingStateClear !== undefined && host.pendingStateClear.nonce === nonce) {
      host.pendingStateClear.done();
    }
  }

  /** The surface is gone: no acknowledgement can arrive. */
  function cancel(): void {
    host.pendingStateClear?.cancel();
  }

  return { request, acknowledge, cancel };
}
