export type FontName = "inter" | "mono";
export interface FontSpec {
  package: string;
  file: string;
  asset: string;
}
export const FONTS: Record<FontName, FontSpec>;
export const WEBAPP_FONTS: readonly { request: string; asset: string }[];
export function fontFile(root: string, name: FontName): string;
