// The address options of the server, checked alike by the server and by the
// terminal client that starts one.

/** Without the brackets of an IPv6 address; undefined when it is no host. */
export function parseBindHost(value: string): string | undefined {
  return /^[A-Za-z0-9.:[\]-]+$/.test(value) ? value.replace(/^\[(.*)\]$/, "$1") : undefined;
}

export function parseBindPort(value: string): number | undefined {
  return /^\d+$/.test(value) && Number(value) <= 65535 ? Number(value) : undefined;
}

/** Bound to every address of the computer. */
export const isWildcardHost = (host: string): boolean => host === "0.0.0.0" || host === "::";

export const httpOrigin = (host: string, port: number): string => new URL(`http://${host.includes(":") ? `[${host}]` : host}:${port}`).origin;
