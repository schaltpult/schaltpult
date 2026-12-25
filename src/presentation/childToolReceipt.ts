// Child-scope tool items carry the directory in effect when the call arrived.
// Mirrors locateToolLocation's fallback order: receipt-time cwd, then the
// child's effective dir, then the root/project cwd. Pure host facts in, wire
// items out; root items never pass through here.

import { isPlainObject } from "../util/guards.js";
import { MAX_TOOL_CWD_LENGTH } from "../files/toolPaths.js";

export type ChildReceiptDirs = {
  receiptContext(toolCallId: string): { cwd?: string } | undefined;
  effectiveDirs(): { cwd?: string };
};

function usableCwd(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TOOL_CWD_LENGTH && !value.includes("\u0000")
    ? value
    : undefined;
}

/** The receipt-time cwd for one child tool call, with the shared fallback order. */
export function childToolReceiptCwd(
  node: ChildReceiptDirs,
  toolCallId: string,
  rootCwd: string | undefined,
): string | undefined {
  return usableCwd(node.receiptContext(toolCallId)?.cwd)
    ?? usableCwd(node.effectiveDirs().cwd)
    ?? usableCwd(rootCwd);
}

/** Shallow-copy child tool items with their bounded `receiptCwd`; other items
 * and calls without a usable cwd are returned unchanged. */
export function decorateChildSnapshotItems<T>(
  items: readonly T[],
  node: ChildReceiptDirs,
  rootCwd: string | undefined,
): T[] {
  return items.map((item) => {
    if (!isPlainObject(item) || item.type !== "tool") return item;
    const toolCallId = item.toolCallId;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return item;
    const cwd = childToolReceiptCwd(node, toolCallId, rootCwd);
    return cwd === undefined ? item : ({ ...item, receiptCwd: cwd } as unknown as T);
  });
}

/** Decorate one child `append` or whole-row `patch` op carrying a tool row;
 * other ops pass through unchanged. */
export function decorateChildAppendOp<T>(
  op: T,
  node: ChildReceiptDirs,
  rootCwd: string | undefined,
): T {
  if (!isPlainObject(op)) return op;
  if (op.kind === "append" && isPlainObject(op.item)) {
    const item = op.item;
    if (item.type !== "tool") return op;
    const toolCallId = item.toolCallId;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return op;
    const cwd = childToolReceiptCwd(node, toolCallId, rootCwd);
    if (cwd === undefined) return op;
    return { ...op, item: { ...item, receiptCwd: cwd } } as unknown as T;
  }
  if (op.kind === "patch" && isPlainObject(op.patch)) {
    const patch = op.patch;
    if (patch.type !== "tool") return op;
    const toolCallId = patch.toolCallId;
    if (typeof toolCallId !== "string" || toolCallId.length === 0) return op;
    const cwd = childToolReceiptCwd(node, toolCallId, rootCwd);
    if (cwd === undefined) return op;
    return { ...op, patch: { ...patch, receiptCwd: cwd } } as unknown as T;
  }
  return op;
}
