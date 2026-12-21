import type { RequestOnlyContext } from "./childNode.js";

export function matchesRequestOnlyOwner(context: RequestOnlyContext, generation: number, rootSessionId: string | undefined): boolean {
  return rootSessionId !== undefined && context.generation === generation && context.rootSessionId === rootSessionId;
}
