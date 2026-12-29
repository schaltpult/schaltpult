export interface MarketplaceShot {
  surface: "vscode" | "webapp";
  id: string;
  name: string;
}

export const MARKETPLACE_SHOTS: readonly MarketplaceShot[];
export const MARKETPLACE_VIDEO: string;
export const MARKETPLACE_TOUR_VIDEO: string;
export const MARKETPLACE_TOUR_POSTER: string;

export function syncMarketplace(root?: string): Promise<string[]>;
