// Pure fragment classifier for the browser bootstrap. No DOM
// and no percent-decoding: an escape is an illegal clone character, not input.
// The `clone=` branch is mutually exclusive with the bootstrap-token branch, so
// a clone fragment can never be posted to /api/session as a credential.

export type FragmentKind =
  | { kind: "none" }
  | { kind: "token"; token: string }
  | { kind: "clone"; ticket: string }
  | { kind: "invalid-clone" };

const CLONE_PREFIX = "clone=";
const CLONE_VALUE = /^[A-Za-z0-9_-]{1,128}$/;

export function parseFragment(raw: string): FragmentKind {
  if (raw === "") return { kind: "none" };
  if (raw.startsWith(CLONE_PREFIX)) {
    const ticket = raw.slice(CLONE_PREFIX.length);
    return CLONE_VALUE.test(ticket) ? { kind: "clone", ticket } : { kind: "invalid-clone" };
  }
  return { kind: "token", token: raw };
}
