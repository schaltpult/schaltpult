// Versioned deterministic schedule; change the seed only intentionally.
export const SUBAGENT_SEED = 0x24ac17;
export const CHILDREN = 10;
export const ITEMS = 500;

export function subagentSchedule(seed = SUBAGENT_SEED): number[] {
  let state = seed >>> 0;
  const result: number[] = [];
  for (let i = 0; i < ITEMS; i++) {
    const round = Array.from({ length: CHILDREN + 1 }, (_, index) => index);
    for (let j = round.length - 1; j > 0; j--) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const k = state % (j + 1);
      [round[j], round[k]] = [round[k]!, round[j]!];
    }
    result.push(...round);
  }
  return result;
}
