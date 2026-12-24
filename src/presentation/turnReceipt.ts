// One line after a finished turn: how long it took and what it did. Every
// client derives it from the transcript rows; only the time comes from the
// host (`turnMs` on the last row of the turn), so replayed history has none.

/** A turn with nothing but text gets a line only when the user waited this long. */
const LONG_ANSWER_MS = 30_000;

export type TurnReceipt = {
  /** The last row of the turn. */
  readonly rowId: string;
  /** The first row after the turn; undefined at the end of the transcript. */
  readonly nextIndex: number | undefined;
  readonly text: string;
};

type Row = { readonly id?: unknown; readonly type?: unknown; readonly turnMs?: unknown; readonly joined?: unknown };

const plural = (count: number, one: string): string => `${count} ${one}${count === 1 ? "" : "s"}`;

export function turnTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const parts = seconds < 60 ? [[seconds, "s"]]
    : minutes < 60 ? [[minutes, "min"], [seconds % 60, "s"]]
      : [[Math.floor(minutes / 60), "h"], [minutes % 60, "min"]];
  return parts.filter(([count]) => count !== 0).map(([count, unit]) => `${count} ${unit}`).join(" ");
}

function receiptOf(rows: readonly Row[], nextIndex: number | undefined): TurnReceipt | undefined {
  const last = rows[rows.length - 1];
  if (typeof last?.id !== "string") return undefined;
  const ms = typeof last.turnMs === "number" && last.turnMs >= 1000 ? last.turnMs : undefined;
  const tools = rows.filter(row => row.type === "tool").length;
  if (tools === 0 && (ms === undefined || ms < LONG_ANSWER_MS)) return undefined;
  const text = [
    ...(ms === undefined ? [] : [turnTime(ms)]),
    ...(tools === 0 ? [] : [plural(tools, "tool call")]),
  ].join(", ");
  return { rowId: last.id, nextIndex, text };
}

/** `items` in transcript order. A turn begins with a message of the user, but
 * not with one that joined a turn already running. */
export function turnReceipts(items: readonly object[], state: { readonly running: boolean }): readonly TurnReceipt[] {
  const rows = items as readonly Row[];
  const receipts: TurnReceipt[] = [];
  let start = 0;
  const end = (next: number): void => {
    const receipt = receiptOf(rows.slice(start, next), next < rows.length ? next : undefined);
    if (receipt !== undefined) receipts.push(receipt);
    start = next;
  };
  rows.forEach((row, index) => {
    if (row.type === "user" && row.joined !== true) end(index);
    if (row.turnMs !== undefined) end(index + 1);
  });
  if (!state.running) end(rows.length);
  return receipts;
}

/** Can this change of a row change a receipt? Streamed text cannot, and the
 * tools of the running turn count when it ends. */
export function changesReceipts(item: object | undefined, running: boolean): boolean {
  const row = item as Row | undefined;
  return row === undefined || row.type === "user" || row.turnMs !== undefined || (!running && row.type === "tool");
}
