// Part of the message catalog: Internal fallback; not domain copy.

import type { Catalog } from "../catalogShape.js";

export const CORE_CATALOG: Pick<Catalog,
  | "internal.unexpected"
> = {
  "internal.unexpected": {
    severity: "error", lifetime: "transient", dismissible: true,
    text: () => "Something went wrong.",
  },
};
