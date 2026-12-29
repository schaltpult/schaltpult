// Named Playwright per-test timeout budgets for the standalone webapp specs.
// The values keep the existing per-family budgets; use
// `test.describe.configure({ timeout })` at file/describe scope and override
// only individual outliers with the named constant.
export const SHORT = 60_000; // launcher/settings/protocol/management pages
export const STANDARD = 90_000; // one real server + one agent handshake
export const MEDIUM = 120_000; // restart/recovery/reconnect round-trips
export const EXTENDED = 150_000; // multi-restart / multi-tab flows
export const LONG = 180_000; // real child/subagent lifecycles
export const SLOW = 240_000; // several real children or crash+restore cycles
export const VERY_SLOW = 300_000; // crash/restore across tabs or long streams
export const EXTREME = 420_000; // huge history restore workloads
