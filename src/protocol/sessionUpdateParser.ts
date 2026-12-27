// The ParamsParser installed at the SDK's session/update parser slot.
// Validation runs HERE (the generated mirror, draft members included); a
// failure propagates as a ZodError, which the SDK turns into JSON-RPC -32602 —
// the handler never runs.

import * as z from "zod/v4";
import { sessionUpdateMirror } from "./sessionUpdateMirror.js";

/** Notification-level shape (parity with the SDK's zSessionNotification). */
export const sessionUpdateParser = z.object({
  sessionId: z.string(),
  update: sessionUpdateMirror,
  _meta: z.record(z.string(), z.unknown()).nullish().catch(undefined),
});
