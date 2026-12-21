// Command notices on the VS Code surface (messages refactor 4G).
//
// A tree or palette command can run while the panel is open, and then the
// panel's message bar is the one message area: the catalog sentence is raised
// there. While the panel is closed there is no bar to wait in, so the message
// keeps the native info/error notification it always had (proposal 3.7). Only a
// catalog sentence is ever shown, so both paths say the same thing.

import { CATALOG, messageText } from "../messages/catalog.js";
import type { CommandNotice, MessageArgs } from "../messages/catalog.js";
import { failureDiagnosticText, failureText, raiseFailure, raiseUnchecked } from "../messages/boundary.js";
import type { Failure } from "../messages/failure.js";
import type { MessageCenter } from "../messages/messageCenter.js";
import type { MessageCode, MessageScope, Severity } from "../messages/model.js";
import type { NativeMessagePort } from "./nativeMessages.js";

export type PanelNoticePorts = {
  /** The panel is open (a live, visible webview can post the bar). */
  panelOpen(): boolean;
  center: Pick<MessageCenter, "raise">;
  /** The native fallback; absent = no notification surface. */
  native?: NativeMessagePort;
  /** One numbered error line in the client log; returns its number. */
  diagnose(outcome: string, detail: string): number;
};

export type PanelNoticePort = {
  /** One command sentence: the bar when the panel is open, else a native notification. */
  notify: CommandNotice;
  /** A typed command failure: logged, then surfaced like `notify`. */
  reportFailure(failure: Failure): void;
};


/** There is no chat or project in a command sentence: it is about the app. */
const APP: MessageScope = { kind: "app" };

/**
 * The native fallback's two tones. A warning command sentence has no separate
 * native form; it keeps its message and uses the info tone.
 */
function nativeSeverity(severity: Severity): "info" | "error" {
  return severity === "error" ? "error" : "info";
}

export function createPanelNoticePort(ports: PanelNoticePorts): PanelNoticePort {
  function notify<C extends MessageCode>(code: C, ...args: MessageArgs<C>): void {
    if (ports.panelOpen()) {
      raiseUnchecked(ports.center, code, APP, args[0]);
      return;
    }
    ports.native?.notifyOutsidePanel(nativeSeverity(CATALOG[code].severity), messageText(code, ...args));
  }

  return {
    notify,
    reportFailure(failure) {
      const technical = failureDiagnosticText(failure);
      const diagnosticRef = technical.length > 0 ? ports.diagnose(failure.code, technical) : undefined;
      if (ports.panelOpen()) {
        raiseFailure(ports.center, failure, APP, diagnosticRef === undefined ? {} : { diagnosticRef });
        return;
      }
      const severity = CATALOG[failure.code].severity;
      ports.native?.notifyOutsidePanel(nativeSeverity(severity), failureText(failure));
    },
  };
}
