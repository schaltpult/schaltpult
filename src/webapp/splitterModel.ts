// 6E: pure splitter geometry shared by the browser shell's rail and Files
// column. No DOM, no storage, no transport — preferences are untrusted hints
// and every value is clamped here.

type SplitterDirection = "left" | "right";

export type SplitterModelSpec = {
  min: number;
  max: number;
  default: number;
  /**
   * Pixels subtracted from the viewport, in this order. A list (not a sum) so
   * the floating-point result matches the hand-written per-site formulas.
   */
  reserved: readonly number[];
  /**
   * Side the panel sits on: a left panel grows with ArrowRight, a right panel
   * grows with ArrowLeft.
   */
  direction: SplitterDirection;
};

export type SplitterModel = {
  /** Hard min/max bound, used while the viewport is not yet known. */
  clampStatic(pref: number): number;
  /** Viewport-aware clamp; `available` is the space the panel may take. */
  clamp(pref: number, available: number): number;
  /** `viewport - extraReserved - reserved[0] - …`, left to right. */
  available(viewport: number, extraReserved?: number): number;
  /** Reset keys return the default; arrows step ±8px, Shift+Arrow ±32px. */
  step(current: number, key: string, shift: boolean): number;
};

export function isSplitterResetKey(key: string): boolean {
  return key === "Home" || key === "End" || key === "Enter" || key === " ";
}

export function splitterStepSize(shift: boolean): number {
  return shift ? 32 : 8;
}

export function createSplitterModel(spec: SplitterModelSpec): SplitterModel {
  const { min, max, default: fallback, reserved, direction } = spec;

  function clampStatic(pref: number): number {
    if (!Number.isFinite(pref)) return fallback;
    return Math.min(Math.max(min, pref), max);
  }

  return {
    clampStatic,
    clamp(pref, available) {
      const upper = Math.max(min, Math.min(max, available));
      if (!Number.isFinite(pref)) return Math.min(fallback, upper);
      return Math.min(Math.max(min, pref), upper);
    },
    available(viewport, extraReserved = 0) {
      let available = viewport - extraReserved;
      for (const amount of reserved) available -= amount;
      return available;
    },
    step(current, key, shift) {
      if (isSplitterResetKey(key)) return fallback;
      const stepSize = splitterStepSize(shift);
      const rightGrows = direction === "left" ? stepSize : -stepSize;
      if (key === "ArrowRight") return clampStatic(current + rightGrows);
      if (key === "ArrowLeft") return clampStatic(current - rightGrows);
      return current;
    },
  };
}
