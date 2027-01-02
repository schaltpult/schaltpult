// Says in the server log which address a 403 was for. The answer to the browser
// stays a plain "forbidden", so only the operator learns the accepted names.

import type { IncomingMessage } from "node:http";
import type { Log } from "../util/log.js";

/** One line per this time: any client can cause refusals. */
export const REFUSED_LOG_INTERVAL_MS = 10_000;
const MAX_SHOWN_LENGTH = 200;

/** Header text comes from any client: printable ASCII only, and not endless. */
function shown(value: string | undefined): string {
  if (value === undefined || value === "") return "none";
  const text = value.replace(/[^\x20-\x7e]/g, "?");
  return text.length > MAX_SHOWN_LENGTH ? `${text.slice(0, MAX_SHOWN_LENGTH)}…` : text;
}

export type RefusedAddressLogOptions = {
  log: Pick<Log, "warn">;
  networkExposed: boolean;
  allowedHosts?: readonly string[];
  publicOrigins?: readonly string[];
  now?: () => number;
};

export type RefusedAddressLog = (req: Pick<IncomingMessage, "headers">, port: number) => void;

export function createRefusedAddressLog(options: RefusedAddressLogOptions): RefusedAddressLog {
  const { log, networkExposed, allowedHosts, publicOrigins } = options;
  const now = options.now ?? (() => performance.now());
  let quietUntil = -Infinity;
  let unreported = 0;
  /** What `authorize` accepts. */
  const accepted = (port: number): string => networkExposed && allowedHosts === undefined && publicOrigins === undefined
    ? `http://<any name>:${port}`
    : [
      ...(publicOrigins ?? []),
      ...(networkExposed ? allowedHosts ?? [] : []).map(host => `http://${host}`),
      `http://127.0.0.1:${port}`,
      `http://localhost:${port}`,
    ].join(", ");
  return (req, port) => {
    const time = now();
    if (time < quietUntil) { unreported++; return; }
    const site = req.headers["sec-fetch-site"];
    const fromElsewhere = site === "cross-site" || site === "same-site" ? `, sent by another site (${site})` : "";
    const more = unreported === 0 ? "" : ` (${unreported} more since the last such line)`;
    log.warn(`server: refused a request with Host ${shown(req.headers.host)} and Origin ${shown(req.headers.origin)}${fromElsewhere}; accepted addresses: ${accepted(port)}${more}`);
    quietUntil = time + REFUSED_LOG_INTERVAL_MS;
    unreported = 0;
  };
}
