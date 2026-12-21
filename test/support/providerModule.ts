// Loads a compiled provider module under the minimal `vscode` stub the
// provider suites need. The module path stays a parameter because the
// overview and agents-view providers differ; callers pass their own
// require.resolve() so resolution stays relative to the test file.

export function loadProviderModule<T>(resolvedPath: string): T {
  const Module = require("node:module") as {
    _load: (this: unknown, request: string, ...rest: unknown[]) => unknown;
  };
  const origLoad = Module._load;
  Module._load = function (this: unknown, request: string, ...rest: unknown[]) {
    if (request === "vscode") {
      return {
        Uri: {
          joinPath: (...parts: unknown[]) => ({ toString: () => parts.map(String).join("/") }),
        },
      };
    }
    return origLoad.apply(this, [request, ...rest] as never);
  } as typeof Module._load;
  try {
    delete require.cache[resolvedPath as keyof typeof require.cache];
    return require(resolvedPath) as T;
  } finally {
    Module._load = origLoad;
  }
}
