// Browser-safe wire contract: child-view facts, recovery and frames.
// Type-only — no runtime imports.

import type { UsageView, DisplayDefaultsView } from "./views.js";

/** One ancestor link in the child view's breadcrumb nav. */
export type BreadcrumbCrumb = { label: string; chatId: string; childId?: string };

/** The browser-only reason a child view
 * is not showing live content. `none` is the explicit clear state — the
 * renderer hides the banner. Every sentence is composed by the host
 * (`src/host/childRecoveryCopy.ts`); the renderer never composes one. */
export type ChildRecoveryKind =
  | "staging"
  | "failed"
  | "request-only"
  | "retired"
  | "unreachable"
  | "unavailable"
  | "none";

/** The banner's whole payload: the kind and the host-composed sentence. */
export type ChildRecoveryView = { kind: ChildRecoveryKind; text: string };

/** The child strip's view facts — ONE explicit field set
 * shared by the activation `show-child` payload and the live `child-facts`
 * patch, so the two cannot drift. No index signature; `unavailable` is a
 * structural state (it replaces the timeline region), deliberately not a fact. */
export type ChildFactsView = {
  /** Host-computed "Subagent · {title}" (designation ellipsizes on title). */
  designation: string;
  /** Host-computed ancestor links; the renderer posts local select intents only. */
  breadcrumb: readonly BreadcrumbCrumb[];
  /** Additive browser fact — the last crumb is the
   * displayed location and carries `aria-current`. Absent on the native mount,
   * whose breadcrumb gains no attribute. */
  currentCrumb?: true;
  /** Pinned one-line notice — not a tooltip, not dismissible. */
  pinnedNotice: string;
  cancelPermitted: boolean;
  cancelPending: boolean;
  /** Browser-only host copy for the inline cancel
   * confirmation. Additive and optional — the native facts builder never sets
   * it, so the VSIX strip keeps its shipped single-activation control. */
  cancelConfirmation?: { prompt: string; confirm: string; keep: string };
  historical: boolean;
  /** The child's OWN independent usage record — null
   * = never reported (stays unknown; never root-inferred). Display
   * only: never summed with or subtracted from the root's usage. */
  usage: UsageView | null;
  /** True when the record belongs to a retired/historical generation. */
  usageHistorical: boolean;
  /** Host-precomputed cost line — posted ONLY when the
   * child's usage record reported (never for `{reported:false}`, which
   * omits the line entirely): either the costString-formatted value or
   * the host-built "Cost: unknown" label when the report carried no
   * cost. The renderer assigns it verbatim (textContent only); it never
   * formats, sums, or infers — missing is never rendered as 0.00. */
  costLine?: string;
  /** The child's effective directories (read-only context). */
  dirs: { cwd?: string; additionalDirectories?: string[] };
  /** Host-built view-level historical banner — exact
   * CONTEXT copy plus, when supplied, agent gap lines. Absent = no
   * banner; the renderer never composes or formats it. */
  historicalBanner?: string;
  /** Agent-provided gap lines — host-built strings the
   * renderer carries verbatim, one line each. Absent = none. */
  gapLines?: string[];
  /** A load/resume restore is in flight for this
   * child's owning root — staged content may still roll back. */
  staging?: true;
};

export type ChildFrames =
  | ({
      /** The restricted child Chat view. chatId is the
       * OWNING ROOT connection; childId names the displayed child transcript.
       * draft is explicitly null and the composer fields are physically
       * omitted — the child view has no composer, attachments, queue,
       * options or status bar (no ghost chrome). The fact fields are the
       * SAME set the live `child-facts` patch carries. */
      t: "view";
      view: "show-child";
      chatId: string;
      childId: string;
      cwd: string;
      draft: null;
      /** The selected child is unrestorable with NO
       * retained content — the dedicated unavailable empty state replaces
       * the timeline (breadcrumb nav stays; never a close to the root). */
      unavailable?: true;
      /** A refresh restored this child from the tab's host
       * surface; the mount must not move focus again. Absent = activation. */
      restored?: true;
      displayDefaults?: DisplayDefaultsView;
    } & ChildFactsView)
  /** A live child strip patch — the activation view's fact
   * set, posted only when a value actually changed. Never timeline items,
   * never `unavailable`, never composer/draft fields. */
  | ({ t: "child-facts"; chatId: string; childId: string } & ChildFactsView)
  /** The browser-only child-recovery banner. Additive and
   * optional: a native snapshot never carries it and renders unchanged. The
   * whole sentence is host-composed; `kind: "none"` clears and hides it. */
  | ({ t: "child-recovery"; chatId: string; childId: string } & ChildRecoveryView);
