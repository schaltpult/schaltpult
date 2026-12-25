// 18-04 Task 1: provenance pin for the 18-01 SDK upgrade and the subagents
// RFD snapshot. Any SDK bump or RFD re-fetch without updating these constants
// (and regenerating the 18-02 mirror) must fail protocolEntrypoints.test.ts.

/** Exact installed @agentclientprotocol/sdk version (18-01, --save-exact). */
export const TESTED_SDK_VERSION = "2.16.1";

/** SDK version whose dist/core/schema-deserialize.js the prelude's helper functions were copied from; re-copying is deliberate and updates this constant. */
export const HELPER_SOURCE_SDK_VERSION = "2.12.1";

/** package-lock.json integrity of node_modules/@agentclientprotocol/sdk. */
export const TESTED_SDK_INTEGRITY =
  "sha512-3+rJtBJ5DIKW6pqMV1Ny1rLi3SNlnOrvOZleS5TzFHpj/kvzqhrqIjW6duuroxxy0Wluiykw6uOM487Qda78QA==";

/** sha256 of test/fixtures/protocol/rfd/subagents-2026-10-30.md. */
export const TESTED_RFD_SHA256 =
  "66e08e1450cf05f87d9c062513119fae0fda95d9db977b16b28ba92521288820";

// The SDK's optional "@modelcontextprotocol/server" peer is not a direct
// dependency: it is never imported by src/ and never bundled
// (protocolEntrypoints.test.ts proves the extension graph excludes it).
