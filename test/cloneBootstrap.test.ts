// 48-08 (TAB-03): the fragment classifier must keep a one-use clone ticket
// away from the bootstrap-token branch. A fragment is a clone request only on
// the exact, case-sensitive `clone=` prefix with a bounded base64url value.

import assert from "node:assert/strict";
import { parseFragment } from "../src/client/cloneBootstrap.js";

const TICKET_43 = "A".repeat(43);

describe("48-08 cloneBootstrap — fragment classification", () => {
  it("classifies an empty fragment as none", () => {
    assert.deepEqual(parseFragment(""), { kind: "none" });
  });

  it("classifies a bare fragment as the bootstrap token", () => {
    assert.deepEqual(parseFragment("abc123"), { kind: "token", token: "abc123" });
  });

  it("classifies a 43-character clone value as a clone ticket", () => {
    assert.deepEqual(parseFragment(`clone=${TICKET_43}`), { kind: "clone", ticket: TICKET_43 });
  });

  it("accepts the full 128-character bound and refuses 129", () => {
    const longest = "b".repeat(128);
    assert.deepEqual(parseFragment(`clone=${longest}`), { kind: "clone", ticket: longest });
    assert.deepEqual(parseFragment(`clone=${"b".repeat(129)}`), { kind: "invalid-clone" });
  });

  it("refuses percent escapes and non-base64url characters", () => {
    assert.deepEqual(parseFragment("clone=a+b"), { kind: "invalid-clone" });
    assert.deepEqual(parseFragment("clone=a/b"), { kind: "invalid-clone" });
    assert.deepEqual(parseFragment("clone=%41"), { kind: "invalid-clone" });
  });

  it("treats only the exact, case-sensitive clone= prefix as a clone request", () => {
    assert.deepEqual(parseFragment("CLONE=abc"), { kind: "token", token: "CLONE=abc" });
    assert.deepEqual(parseFragment("xclone=abc"), { kind: "token", token: "xclone=abc" });
  });

  it("accepts the whole base64url alphabet in a clone value", () => {
    const mixed = "AZaz09-_xyz";
    assert.deepEqual(parseFragment(`clone=${mixed}`), { kind: "clone", ticket: mixed });
  });

  it("never consults a query string", () => {
    assert.deepEqual(parseFragment("?clone=abc"), { kind: "token", token: "?clone=abc" });
  });
});
