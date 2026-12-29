// Shape of the message catalog: one entry per MessageCode with its params.

import type { CatalogParams } from "./catalogParams.js";
import type { Lifetime, MessageCode, Severity } from "./model.js";

export type CatalogEntry<P = undefined> = {
  severity: Severity;
  lifetime: Lifetime;
  dismissible: boolean;
  /** The user must act on this message. */
  needsAction?: boolean;
  text(params: P): string;
};

export type Catalog = { readonly [C in MessageCode]: CatalogEntry<CatalogParams[C]> };
