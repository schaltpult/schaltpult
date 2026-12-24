// Where other computers reach this server.

import { networkInterfaces } from "node:os";
import { httpOrigin, isWildcardHost } from "../util/bindAddress.js";
import { isLoopbackHost } from "../util/loopback.js";

function interfaceAddresses(): string[] {
  return Object.values(networkInterfaces()).flatMap(addresses => (addresses ?? [])
    .filter(address => !address.internal && address.family === "IPv4").map(address => address.address));
}

/** Empty on loopback. With `allowedHosts` the server answers to those names only. */
export function networkOrigins(bindHost: string, port: number, allowedHosts?: readonly string[], addresses = interfaceAddresses): string[] {
  if (isLoopbackHost(bindHost)) return [];
  if (allowedHosts !== undefined) return allowedHosts.map(entry => new URL(`http://${entry}`).origin);
  return (isWildcardHost(bindHost) ? addresses() : [bindHost]).map(host => httpOrigin(host, port));
}
