// Typed contract for the in-page chat fixture entry (compiled by buildFixture).
export interface ChatFixtureMountOptions {
  /** Mount with the standalone browser capability (`hostConfirmedCopy`). */
  hostConfirmedCopy?: boolean;
  /** Clear the sent array on mount (copy-outcome entry semantics). */
  resetSentOnMount?: boolean;
  /** JSON-clone each posted message before recording it. */
  clonePost?: boolean;
}

export interface ChatFixture {
  mount(id: string, options?: ChatFixtureMountOptions): void;
  receive(id: string, message: unknown): void;
  dispose(id: string): void;
  reset(id?: string): void;
  sent(id: string): Record<string, unknown>[];
}

declare global {
  interface Window {
    __chatFixture?: ChatFixture;
  }
}
