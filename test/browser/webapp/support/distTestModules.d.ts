// Seam servers import the compiled dist-test tree (built by scripts/tsc-test.mjs
// from tsconfig.test.json, which emits no declarations). Typecheck runs before
// that build and on checkouts without dist-test, so type the two entry points
// from their TypeScript sources.
declare module "*/dist-test/src/server/server.js" {
  export const startStandalone: typeof import("../../../../src/server/server.js").startStandalone;
}

declare module "*/dist-test/src/server/standalonePorts.js" {
  export const resolveStandaloneClientVersion: typeof import("../../../../src/server/standalonePorts.js").resolveStandaloneClientVersion;
}
