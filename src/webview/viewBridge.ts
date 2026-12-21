// The dependency-free provider seam shared by the host adapters for
// every extracted renderer component. The adapter owns the transport; the
// component never subscribes and never acquires host globals.

export type ViewBridge<Intent, Snapshot> = {
  /** Emit one validated-shape intent. The adapter never inspects it. */
  post(intent: Intent): void;
  /** Subscribe to snapshots for THIS mount; return the unsubscribe. */
  subscribe(listener: (snapshot: Snapshot) => void): () => void;
  /** Mount-complete notification (native entries send `<view>/ready`). */
  ready(): void;
};
