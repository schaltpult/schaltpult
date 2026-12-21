// The one option display name both mounts use for a rejection notice.
// Pure and host-free so the server channel and the native panel agree without
// the server importing the webview.
import type { SessionOptionsView } from "../domain/acpProjection.js";

/** The advertised name of `configId`, or the bare config id when the option is
 * absent, the source is legacy modes, or no options were captured. */
export function optionNameFor(options: SessionOptionsView | null | undefined, configId: string): string {
  if (options?.source !== "configOptions") return configId;
  return options.options.find((option) => option.id === configId)?.name ?? configId;
}
