export function nextBuildVersion(manifestVersion: string, last: string): string;
export function readBuildVersion(root?: string): string;
export function vsixArtifactPath(root: string, version: string): string;
export function standaloneTarballPath(root: string, version: string): string;
export function vscePackageArgs(options: { version?: string; out: string }): string[];
export const PACKAGING_INPUTS: readonly string[];
