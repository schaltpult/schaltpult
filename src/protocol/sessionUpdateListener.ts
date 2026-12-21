// Task 3: production registration seam. The 3-arg onNotification
// overload installs a ParamsParser at the session/update slot (the 2-arg
// form is the typed-method overload and cannot take a parser — 18-PATTERNS
// build-time correction).

import { methods, type ClientApp } from "@agentclientprotocol/sdk/unstable";
import { sessionUpdateParser } from "./sessionUpdateParser.js";

/** The handler seam ChatHooks already satisfies (src/chat/chatAggregate.ts onUpdate). */
export type SessionUpdateSink = { onUpdate(params: unknown): void };

export function registerSessionUpdateListener<T extends ClientApp>(app: T, sink: SessionUpdateSink): T {
  return app.onNotification(methods.client.session.update, sessionUpdateParser, (ctx) => {
    sink.onUpdate(ctx.params);
  });
}
