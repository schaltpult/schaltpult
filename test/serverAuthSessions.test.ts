import { strict as assert } from "node:assert";
import { createRuntimeAuthorization, MAX_SESSIONS, type AuthHandoff } from "../src/server/auth.js";
import type { AuthCredential } from "../src/server/authFile.js";

const SECRET = /^[A-Za-z0-9_-]{43}$/;
const CREDENTIAL: AuthCredential = { username: "alice", passwordHash: `scrypt$${"A".repeat(22)}$${"A".repeat(43)}` };

describe("runtime authorization sessions", () => {
  it("redeems the bootstrap token once, then keeps the session valid until revoke kills both", () => {
    const auth = createRuntimeAuthorization();
    assert.match(auth.bootstrapToken, SECRET);
    // Malformed/shape-wrong token attempts must not consume the token.
    assert.equal(auth.redeem(""), undefined);
    assert.equal(auth.redeem("short"), undefined);
    assert.equal(auth.redeem("!".repeat(43)), undefined);
    assert.equal(auth.redeem("A".repeat(43)), undefined);
    const session = auth.redeem(auth.bootstrapToken);
    assert.ok(session !== undefined);
    assert.match(session, SECRET);
    assert.equal(auth.redeem(auth.bootstrapToken), undefined, "second redeem fails");
    assert.equal(auth.valid(session), true);
    auth.revoke();
    assert.equal(auth.valid(session), false, "revoked session stays dead");
    assert.equal(auth.redeem(auth.bootstrapToken), undefined, "token stays dead after revoke");
  });

  it("valid rejects malformed, short and non-base64url values", () => {
    const auth = createRuntimeAuthorization();
    const session = auth.mintSession();
    assert.match(session, SECRET);
    for (const value of ["", "abc", "A".repeat(42), "A".repeat(44), `${session}!`, `${session.slice(0, 42)}=`, ".".repeat(43), "A".repeat(43)]) {
      assert.equal(auth.valid(value), false, `value ${value.length} must be invalid`);
    }
    assert.equal(auth.valid(session), true);
  });

  it("mintSession keeps several sessions valid simultaneously and revoke clears all of them", () => {
    const auth = createRuntimeAuthorization();
    const sessions = [auth.mintSession(), auth.mintSession(), auth.mintSession()];
    assert.equal(new Set(sessions).size, sessions.length);
    for (const session of sessions) assert.equal(auth.valid(session), true);
    auth.revoke();
    for (const session of sessions) assert.equal(auth.valid(session), false);
  });

  it("evicts the oldest session at MAX_SESSIONS (FIFO), including sessions minted by token redemption", () => {
    assert.equal(MAX_SESSIONS, 16);
    const auth = createRuntimeAuthorization();
    const sessions: string[] = [];
    for (let i = 0; i < MAX_SESSIONS; i++) sessions.push(auth.mintSession());
    const seventeenth = auth.mintSession();
    assert.equal(auth.valid(sessions[0]!), false, "oldest evicted");
    for (const session of sessions.slice(1)) assert.equal(auth.valid(session), true);
    assert.equal(auth.valid(seventeenth), true);

    const redeemedAuth = createRuntimeAuthorization();
    const beforeRedeem: string[] = [];
    for (let i = 0; i < MAX_SESSIONS; i++) beforeRedeem.push(redeemedAuth.mintSession());
    const tokenSession = redeemedAuth.redeem(redeemedAuth.bootstrapToken);
    assert.ok(tokenSession !== undefined);
    assert.match(tokenSession, SECRET);
    assert.equal(redeemedAuth.valid(tokenSession), true);
    assert.equal(redeemedAuth.valid(beforeRedeem[0]!), false, "token redemption counts toward the cap");
    assert.equal(redeemedAuth.valid(beforeRedeem[1]!), true);
  });

  it("handoff carries sessions, credential and revoked state; restoring preserves them", () => {
    const auth = createRuntimeAuthorization(undefined, CREDENTIAL);
    const first = auth.mintSession();
    const second = auth.mintSession();
    const handoff = auth.handoff();
    assert.equal(handoff.token, auth.bootstrapToken);
    assert.deepEqual(handoff.sessions, [first, second]);
    assert.equal(handoff.revoked, undefined);
    assert.equal(handoff.redeemed, undefined);
    assert.deepEqual(handoff.credential, CREDENTIAL);

    const restored = createRuntimeAuthorization(handoff);
    assert.equal(restored.bootstrapToken, auth.bootstrapToken);
    assert.equal(restored.valid(first), true);
    assert.equal(restored.valid(second), true);
    const redeemed = restored.redeem(handoff.token);
    assert.ok(redeemed !== undefined, "password sessions do not consume the unused bootstrap token");
    assert.equal(restored.redeem(handoff.token), undefined, "a redeemed token stays redeemed");
    assert.deepEqual(restored.handoff().credential, CREDENTIAL);
    const extra = restored.mintSession();
    assert.equal(restored.valid(extra), true);
  });

  it("keeps a redeemed token redeemed across the handoff while sessions survive", () => {
    const auth = createRuntimeAuthorization(undefined, CREDENTIAL);
    const tokenSession = auth.redeem(auth.bootstrapToken);
    assert.ok(tokenSession !== undefined);
    const passwordSession = auth.mintSession();
    const handoff = auth.handoff();
    assert.equal(handoff.redeemed, true);
    const restored = createRuntimeAuthorization(handoff);
    assert.equal(restored.redeem(handoff.token), undefined, "the redeemed token stays dead");
    assert.equal(restored.valid(tokenSession), true);
    assert.equal(restored.valid(passwordSession), true);
  });

  it("a token-only handoff stays available and can redeem once", () => {
    const auth = createRuntimeAuthorization();
    const handoff = auth.handoff();
    assert.deepEqual(handoff.sessions, []);
    const restored = createRuntimeAuthorization(handoff);
    const session = restored.redeem(handoff.token);
    assert.ok(session !== undefined);
    assert.equal(restored.valid(session), true);
    assert.equal(restored.redeem(handoff.token), undefined);
  });

  it("ignores a legacy single-session handoff field: the session is not carried and the token stays redeemable", () => {
    const session = createRuntimeAuthorization().mintSession();
    const token = "B".repeat(43);
    const restored = createRuntimeAuthorization({ token, session } as unknown as AuthHandoff);
    assert.equal(restored.valid(session), false, "the legacy session field is ignored");
    const handoff = restored.handoff();
    assert.deepEqual(handoff.sessions, []);
    assert.equal(handoff.redeemed, undefined);
    assert.ok(restored.redeem(token) !== undefined, "an unredeemed handoff token stays redeemable");
  });

  it("ignores a legacy session field beside sessions and keeps a token-only handoff available", () => {
    const legacy = createRuntimeAuthorization().mintSession();
    const listed = createRuntimeAuthorization().mintSession();
    const token = "C".repeat(43);
    const combined = createRuntimeAuthorization({ token, session: legacy, sessions: [listed] } as unknown as AuthHandoff);
    assert.equal(combined.valid(legacy), false, "the legacy session field is ignored");
    assert.equal(combined.valid(listed), true, "the sessions array is carried");
    assert.ok(combined.redeem(token) !== undefined, "an unredeemed handoff token stays redeemable");

    const availableToken = "D".repeat(43);
    const available = createRuntimeAuthorization({ token: availableToken });
    assert.ok(available.redeem(availableToken) !== undefined, "the legacy token-only shape stays redeemable");
    assert.equal(available.redeem(availableToken), undefined);
  });

  it("a revoked handoff stays revoked regardless of carried sessions", () => {
    const auth = createRuntimeAuthorization();
    const session = auth.mintSession();
    auth.revoke();
    const handoff = auth.handoff();
    assert.equal(handoff.revoked, true);
    assert.equal(auth.handoff().sessions?.length, 0);

    const revokedWithSessions = createRuntimeAuthorization({ token: handoff.token, sessions: [session], revoked: true });
    assert.equal(revokedWithSessions.redeem(handoff.token), undefined);
    assert.equal(revokedWithSessions.valid(session), true, "carried sessions are restored verbatim");
    revokedWithSessions.revoke();
    assert.equal(revokedWithSessions.valid(session), false);
  });

  it("credential round-trips from either the constructor argument or the handoff", () => {
    const fromArg = createRuntimeAuthorization(undefined, CREDENTIAL);
    assert.deepEqual(fromArg.handoff().credential, CREDENTIAL);

    const fromHandoff = createRuntimeAuthorization({ token: createRuntimeAuthorization().bootstrapToken, credential: CREDENTIAL });
    assert.deepEqual(fromHandoff.handoff().credential, CREDENTIAL);

    const other: AuthCredential = { username: "bob", passwordHash: `scrypt$${"C".repeat(22)}$${"D".repeat(43)}` };
    const explicitWins = createRuntimeAuthorization({ token: "A".repeat(43), credential: CREDENTIAL }, other);
    assert.deepEqual(explicitWins.handoff().credential, other);
  });

  it("restoring truncates a handoff to the newest MAX_SESSIONS and drops malformed secrets", () => {
    const auth = createRuntimeAuthorization();
    const secrets: string[] = [];
    for (let i = 0; i < MAX_SESSIONS; i++) secrets.push(auth.mintSession());
    const oldestRestorable = auth.mintSession();
    const handoff = {
      token: auth.bootstrapToken,
      sessions: ["not-a-secret", ...secrets, oldestRestorable],
    };
    const restored = createRuntimeAuthorization(handoff);
    assert.equal(restored.valid("not-a-secret"), false);
    assert.equal(restored.valid(secrets[0]!), false, "oldest beyond the cap is dropped");
    assert.equal(restored.valid(oldestRestorable), true);
    assert.equal(restored.valid(secrets[secrets.length - 1]!), true);
    assert.equal(restored.handoff().sessions?.length, MAX_SESSIONS);
  });
});
