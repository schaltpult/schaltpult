// The ParamsParser installed at the SDK's session/update
// parser slot. Validation runs HERE (mirror + draft schemas); a failure
// propagates as a ZodError, which the SDK turns into JSON-RPC -32602 — the
// handler never runs. Ordinary-root variants pass through as parsed; the two
// draft members are adapted into explicit patch ops.

import * as z from "zod/v4";
import { sessionUpdateMirror } from "./sessionUpdateMirror.js";
import {
  adaptSessionMessage,
  adaptSessionMessageChunk,
  adaptSubagentUpdate,
  sessionMessageChunkWireSchema,
  sessionMessageWireSchema,
  subagentUpdateSchema,
  type SessionMessageChunkOps,
  type SessionMessageOps,
  type SubagentUpdateOps,
} from "./subagentWire.js";

/** Notification-level shape (parity with the SDK's zSessionNotification). */
const sessionNotification = z.object({
  sessionId: z.string(),
  update: sessionUpdateMirror,
  _meta: z.record(z.string(), z.unknown()).nullish().catch(undefined),
});

type SessionUpdateParams = {
  sessionId: string;
  update: z.infer<typeof sessionUpdateMirror> | SubagentUpdateOps | SessionMessageOps | SessionMessageChunkOps;
  _meta?: Record<string, unknown> | null;
};

export const sessionUpdateParser = {
  parse(raw: unknown): SessionUpdateParams {
    const result = sessionNotification.safeParse(raw);
    if (!result.success) {
      throw result.error;
    }
    const params = result.data;
    const tag = params.update.sessionUpdate;
    if (tag === "subagent_update") {
      // The mirror validated with subagentUpdateSchema itself; safeParse here
      // narrows the union to the typed member without a cast.
      const parsed = subagentUpdateSchema.safeParse(params.update);
      if (!parsed.success) throw new Error("mirror/subagentUpdateSchema divergence");
      return { ...params, update: adaptSubagentUpdate(parsed.data) };
    }
    if (tag === "session_message") {
      const parsed = sessionMessageWireSchema.safeParse(params.update);
      if (!parsed.success) throw new Error("mirror/sessionMessageWireSchema divergence");
      return { ...params, update: adaptSessionMessage(parsed.data) };
    }
    if (tag === "session_message_chunk") {
      // Chunks carry one content block and no identity
      // patches — adapted exactly like the whole-message member (no cast).
      const parsed = sessionMessageChunkWireSchema.safeParse(params.update);
      if (!parsed.success) throw new Error("mirror/sessionMessageChunkWireSchema divergence");
      return { ...params, update: adaptSessionMessageChunk(parsed.data) };
    }
    return params;
  },
};
