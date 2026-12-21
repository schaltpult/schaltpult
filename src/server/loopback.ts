// One loopback-host check shared by the bind policy, startup auth and Host
// authorization. `stripBrackets` keeps the startup resolver's `[::1]` tolerance;
// every other caller uses the exact spelling.

const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "::1"];

export function isLoopbackHost(host: string, options: { stripBrackets?: boolean } = {}): boolean {
  const value = options.stripBrackets === true ? host.replace(/^\[(.*)\]$/, "$1") : host;
  return LOOPBACK_HOSTS.includes(value);
}
