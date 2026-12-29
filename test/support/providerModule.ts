// Loads a compiled provider module under the shared `vscode` stub. The module
// path stays a parameter because the overview and agents-view providers differ;
// callers pass their own require.resolve() so resolution stays relative to the
// test file.
import { createVscodeApi, loadWithVscodeStub } from "./vscodeStub.js";

export function loadProviderModule<T>(resolvedPath: string): T {
  return loadWithVscodeStub(
    { api: createVscodeApi(), bust: [resolvedPath] },
    () => require(resolvedPath) as T,
  );
}
