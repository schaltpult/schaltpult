// Task 3: production registration seam. The 3-arg onNotification
// overload installs a ParamsParser at the session/update slot (the 2-arg
// form is the typed-method overload and cannot take a parser — 18-PATTERNS
// build-time correction).

import { methods, type ClientApp } from "@agentclientprotocol/sdk/unstable";
import type { SessionUpdateParams } from "./normalized.js";
import { sessionUpdateParser } from "./sessionUpdateParser.js";
import { normalizeV1Update } from "./v1/normalize.js";

/** The handler seam ChatHooks already satisfies (src/chat/chatAggregate.ts onUpdate). */
export type SessionUpdateSink = { onUpdate(params: SessionUpdateParams): void };

export function registerSessionUpdateListener<T extends ClientApp>(app: T, sink: SessionUpdateSink): T {
  return app.onNotification(methods.client.session.update, sessionUpdateParser, (ctx) => {
    const { sessionId } = ctx.params;
    for (const update of normalizeV1Update(ctx.params.update)) sink.onUpdate({ sessionId, update });
  });
}
