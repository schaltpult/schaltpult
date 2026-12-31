// Says once when the server comes from another build than this client: a tab that
// outlived a server restart, or a terminal client on a server started earlier.

import type { StatusSink } from "../messages/deliveryMessages.js";
import { BUILD_ID, BUILD_ID_HEADER } from "../wire/buildId.js";
import { LOCAL_KEYS } from "./localMessages.js";
import type { ClientHttp } from "./ports.js";

type BuildCheckOptions = {
  readonly localStatus: Pick<StatusSink, "raise" | "clear">;
  /** What the user can do about it differs by client. */
  readonly code: "connection.page-other-build" | "connection.client-other-build";
  readonly own?: string | undefined;
};

/** `http` that also reads the server's build. A side without a build id (a
 * development run, an older server) is not compared. */
export function withBuildCheck(http: ClientHttp, { localStatus, code, own = BUILD_ID }: BuildCheckOptions): ClientHttp {
  let reported: string | undefined;
  return async (path, request) => {
    const response = await http(path, request);
    const server = response.headers?.get(BUILD_ID_HEADER) ?? undefined;
    if (own === undefined || server === undefined || server === reported) return response;
    if (server !== own) {
      reported = server;
      localStatus.raise(code, { kind: "app" }, undefined, { key: LOCAL_KEYS.build });
    } else if (reported !== undefined) {
      reported = undefined;
      localStatus.clear(LOCAL_KEYS.build);
    }
    return response;
  };
}
