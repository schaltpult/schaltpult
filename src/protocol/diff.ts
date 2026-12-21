// Version-neutral normalized diff (V3). Kept out of contentBlockContract.ts,
// which is the v1 SDK type pin and must stay v1-only.
//
// v1 delivers a single `{type:"diff", path, oldText, newText}` snippet; the
// v1 adapter keeps that raw content (the reducer's byte-identical path) and
// `texts` is the neutral form a consumer builds from it. v2 `changes` is
// authoritative for paths and operations, and `patch` carries renderable text
// (stable `git_patch`, or a `_`-prefixed custom format).

export type NormalizedDiffChange = {
  /** `add` | `delete` | `modify` | `move` | `copy` | custom/future value. */
  operation: string;
  /** Absolute path after the operation; absent only on a custom operation
   *  that did not carry one. */
  path?: string;
  /** Absolute path before the operation (required on move/copy). */
  oldPath?: string;
  /** `text` | `binary` | `directory` | `symlink` | custom/future value. */
  fileType?: string;
  mimeType?: string;
  /** Custom-operation payload, preserved verbatim (not rendered). */
  raw?: Record<string, unknown>;
};

export type NormalizedDiffPatch = {
  /** `git_patch` or a `_`-prefixed custom format. */
  format: string;
  text: string;
};

export type NormalizedDiff =
  | { kind: "texts"; path: string; oldText: string | null; newText: string }
  | {
      kind: "structured";
      /** Never empty: a diff with no usable changes is dropped by the adapter. */
      changes: readonly NormalizedDiffChange[];
      /** Absent when the agent omitted it or supplied an unusable object. */
      patch?: NormalizedDiffPatch;
    };
