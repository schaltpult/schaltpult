// 06.2-18 test fixture: an entry that runtime-imports host connection code —
// the boundary gate must reject it. Never imported by anything else.
// N-5: `captureSessionOptions` is no longer re-exported by connection.ts, so the
// fixture names a runtime function connection.ts itself owns.
import { parseAuthMethods } from "../../src/connection/connection.js";

export const leak = parseAuthMethods([]);
