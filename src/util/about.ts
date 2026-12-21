// The About surface is pure metadata resolution plus message
// formatting. Kept free of `vscode` so the resolver matrix is testable without
// the host.

import {
  resolveClientVersion,
  type ExtensionDescriptor,
} from "./extensionVersion.js";
import { fieldsOf } from "./guards.js";

export class MissingExtensionMetadataError extends Error {
  constructor(field: string) {
    super(
      `Schaltpult: cannot determine extension metadata (${field} is not a non-empty string)`,
    );
    this.name = "MissingExtensionMetadataError";
  }
}

export type AboutMetadata = {
  displayName: string;
  version: string;
  license: string;
};

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new MissingExtensionMetadataError(field);
  }
  return value;
}

/** Resolves display name, packaged build version, and license, or throws loudly. */
export function resolveAboutMetadata(extension: ExtensionDescriptor): AboutMetadata {
  const pkg = extension.packageJSON;
  const record = fieldsOf(pkg);
  const displayName = requireNonEmptyString(record.displayName, "packageJSON.displayName");
  const license = requireNonEmptyString(record.license, "packageJSON.license");
  return { displayName, version: resolveClientVersion(extension), license };
}

/** Dialog detail lines; the message slot renders newlines as spaces. */
export function formatAboutDetail(metadata: AboutMetadata): string {
  return `Build ${metadata.version}\nLicense: ${metadata.license}`;
}

// A packaged VSIX ships the checkout's `LICENSE` as `LICENSE.txt`; the dev
// checkout keeps `LICENSE`. Probe both so the action works in either layout.
export const LICENSE_FILE_CANDIDATES = ["LICENSE.txt", "LICENSE"] as const;

export type LicenseFileReader = (fileName: string) => Promise<Uint8Array | undefined>;

export async function readLicenseText(
  read: LicenseFileReader,
): Promise<{ fileName: string; text: string } | undefined> {
  for (const fileName of LICENSE_FILE_CANDIDATES) {
    const bytes = await read(fileName);
    if (bytes !== undefined) {
      return { fileName, text: new TextDecoder().decode(bytes) };
    }
  }
  return undefined;
}
