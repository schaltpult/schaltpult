export function nextBuildVersion(manifestVersion: string, last: string): string;
export function readBuildVersion(root?: string): string;
export function vsixArtifactPath(root: string, version: string): string;
export function webappTarballName(version: string): string;
export function webappTarballPath(root: string, version: string): string;
export function tuiTarballName(version: string): string;
export function tuiTarballPath(root: string, version: string): string;
export function vscePackageArgs(options: { version?: string; out: string }): string[];
export const PACKAGING_INPUTS: readonly string[];
