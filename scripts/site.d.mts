export interface SiteStep {
  kind: string;
  config: string;
  files: string[];
  tutorials: string[];
  generatesTutorials: boolean;
}
export interface SitePlan {
  builds: string[];
  steps: SiteStep[];
}
export function sitePlan(kind: string, surfaces: string[]): SitePlan;
export function runSitePlan(plan: SitePlan): void;
