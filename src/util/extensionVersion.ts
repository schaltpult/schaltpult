import { fieldsOf } from "./guards.js";
// The client version advertised in `initialize` is a seam input resolved
// once from the packaged extension metadata. Pure and vscode-free so the
// resolver matrix is testable without the host.

export class MissingExtensionVersionError extends Error {
  constructor(detail: string) {
    super(`Schaltpult: cannot determine the extension version (${detail})`);
    this.name = "MissingExtensionVersionError";
  }
}

/** The only host surface this module needs: `vscode.ExtensionContext.extension`. */
export type ExtensionDescriptor = { packageJSON?: unknown };

/**
 * Returns the packaged version or throws `MissingExtensionVersionError` — a
 * missing version is a loud activation failure, never a placeholder fallback.
 */
export function resolveClientVersion(extension: ExtensionDescriptor): string {
  const pkg = extension.packageJSON;
  const version = fieldsOf(pkg).version;
  if (typeof version !== "string" || version.trim().length === 0) {
    throw new MissingExtensionVersionError(
      "context.extension.packageJSON.version is not a non-empty string",
    );
  }
  return version;
}
