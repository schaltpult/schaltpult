export type ShotCollection = "screenshots" | "tutorials";

export interface MarketplaceShot {
  surface: "vscode" | "webapp";
  id: string;
  name: string;
}

export const SURFACES: readonly string[];
export const VIDEO_SURFACES: readonly string[];
export function siteRoot(root?: string): string;
export function shotPath(root: string, surface: string, scheme: string, id: string, collection?: ShotCollection): string;
export function videoPath(root: string, surface: string, scheme: string): string;
export function videoPosterPath(root: string, surface: string, scheme: string): string;
export function manifestPath(root: string, surface: string): string;
export function tutorialsDocsDir(root?: string): string;
export const MARKETPLACE_SHOTS: readonly MarketplaceShot[];
export const MARKETPLACE_VIDEO: string;
export const MARKETPLACE_TOUR_VIDEO: string;
export const MARKETPLACE_TOUR_POSTER: string;
export function marketplaceSources(root?: string): { from: string; to: string }[];
