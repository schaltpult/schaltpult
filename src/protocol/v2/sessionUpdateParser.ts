// V3: the ParamsParser installed at the v2 `session/update` parser slot. Same
// seam as the v1 parser: validation runs HERE (the generated mirror), a
// failure propagates as a ZodError (the SDK turns it into JSON-RPC -32602),
// and the normalized projection is a separate pure step so every variant can
// be unit-tested without a connection.
//
// The v2 schema declares its own custom-`sessionUpdate` variant, so unknown
// variants with their raw payload survive parsing (extensibility rule); a
// known tag that fails its own variant still rejects.

import * as z from "zod/v4";
import { sessionUpdateMirror } from "./sessionUpdateMirror.js";

/** Notification-level shape (parity with the SDK's zUpdateSessionNotification). */
const sessionNotification = z.object({
  sessionId: z.string(),
  update: sessionUpdateMirror,
  _meta: z.record(z.string(), z.unknown()).nullish().catch(undefined),
});

export type V2SessionUpdateParams = {
  sessionId: string;
  update: z.infer<typeof sessionUpdateMirror>;
  _meta?: Record<string, unknown> | null;
};

/** The frame's sessionUpdate tag, for diagnostics only (tags, never values). */
export const v2SessionUpdateParser = {
  parse(raw: unknown): V2SessionUpdateParams {
    const result = sessionNotification.safeParse(raw);
    if (!result.success) throw result.error;
    return result.data;
  },
};
