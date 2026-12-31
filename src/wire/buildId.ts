// The build a program comes from. The server names its own on every response, so
// a tab that outlived a restart, or a terminal client that joined a server of
// another build, can say so. Pure: no DOM, vscode or node imports.

/** Set by webpack (`scripts/lib/buildId.mjs`); absent in the compiled tests. */
declare const __SCHALTPULT_BUILD_ID__: string | undefined;

export const BUILD_ID: string | undefined = typeof __SCHALTPULT_BUILD_ID__ === "string" ? __SCHALTPULT_BUILD_ID__ : undefined;

export const BUILD_ID_HEADER = "x-schaltpult-build";
