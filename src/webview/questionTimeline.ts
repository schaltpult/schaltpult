import { cssEscape } from "./cssEscape.js";
import { resyncTimelineToolRuns } from "./toolRun.js";
import { TURN_RECEIPT_CLASS } from "./turnReceiptRows.js";

type QuestionRow = { el: HTMLElement; afterItemId: string | null | undefined; hidesEmpty: boolean; order: number | undefined; settled?: string };

function isRowAnchor(el: HTMLElement): boolean {
  return (el.dataset.id !== undefined && el.dataset.id !== "") || el.classList.contains("tool-run")
    // A question of a turn stays above the line that closes the turn.
    || el.classList.contains(TURN_RECEIPT_CLASS);
}

/** The direct timeline child holding `row` (a row inside a folded tool run
 * resolves to that run's container). */
function topLevelRowOf(timeline: HTMLElement, row: HTMLElement): HTMLElement | undefined {
  let cur: HTMLElement | undefined = row;
  while (cur !== undefined && cur.parentElement !== timeline) {
    cur = cur.parentElement as HTMLElement | undefined;
  }
  return cur;
}

/** Question rows retain their registration position across settlement and replay. */
export function createQuestionTimeline(timeline: HTMLElement) {
  const rows = new Map<string, QuestionRow>();
  /** A regroup of the folded tool runs is due once `together` ends. */
  let batch: { due: boolean } | undefined;

  function dropEmptyState(): void {
    timeline.querySelector("[data-role='timeline-empty']")?.remove();
  }

  function regroup(): void {
    if (batch !== undefined) batch.due = true;
    else resyncTimelineToolRuns(timeline);
  }

  function attach(row: QuestionRow, reposition = false): void {
    const children = Array.from(timeline.children) as HTMLElement[];
    if (!reposition && children.includes(row.el)) return;
    const after = row.afterItemId;
    const afterNode = typeof after === "string"
      ? timeline.querySelector<HTMLElement>(`[data-id="${cssEscape(after)}"]`)
      : null;
    if (afterNode != null) {
      const parent = afterNode.parentElement;
      // The anchor is a member of a folded tool run with later members: the
      // card belongs between them, so put it in the run body and let the
      // timeline's regroup pass split the run around the card.
      if (parent != null && parent !== timeline && parent.classList.contains("tool-run-rows")
        && afterNode.nextElementSibling !== null) {
        parent.insertBefore(row.el, afterNode.nextElementSibling);
        return;
      }
    }
    let anchor = -1;
    if (afterNode != null) {
      const top = topLevelRowOf(timeline, afterNode);
      if (top !== undefined) anchor = children.indexOf(top);
    }
    const anchorMissing = typeof after === "string" && anchor === -1;
    const next = after === undefined || anchorMissing ? undefined
      : children.slice(anchor + 1).find(isRowAnchor);
    const orderedNext = children.slice(anchor + 1).find(el => {
      if (el === next || el === row.el) return false;
      const other = [...rows.values()].find(candidate => candidate.el === el);
      return other !== undefined && other.afterItemId === after && row.order !== undefined && other.order !== undefined && other.order > row.order;
    });
    timeline.insertBefore(row.el, orderedNext ?? next ?? null);
  }

  const timelineRows = {
    /** Several changes, one regroup. */
    together(change: () => void): void {
      if (batch !== undefined) return change();
      const mine = { due: false };
      batch = mine;
      try { change(); } finally { batch = undefined; }
      if (mine.due) resyncTimelineToolRuns(timeline);
    },
    /** The card of an answered request. `content` is all that it shows: while
     * that stays, so does the card, with what the user opened in it. */
    settle(content: string, build: () => HTMLElement, interactionId: string, afterItemId?: string | null, hidesEmpty = true, order?: number): void {
      const row = rows.get(interactionId);
      const kept = row?.settled === content ? row.el.children[0] as HTMLElement | undefined : undefined;
      if (row !== undefined && kept !== undefined && row.el.isConnected
        && row.afterItemId === afterItemId && row.order === order && row.hidesEmpty === hidesEmpty) {
        if (hidesEmpty) dropEmptyState();
        return;
      }
      timelineRows.place(kept ?? build(), interactionId, afterItemId, hidesEmpty, order);
      rows.get(interactionId)!.settled = content;
    },
    place(card: HTMLElement, interactionId: string, afterItemId?: string | null, hidesEmpty = true, order?: number): void {
      let row = rows.get(interactionId);
      if (row === undefined) {
        row = { el: document.createElement("div"), afterItemId, hidesEmpty, order };
        row.el.className = "question-turn";
        rows.set(interactionId, row);
      }
      const moved = row.afterItemId !== afterItemId || row.order !== order;
      row.afterItemId = afterItemId;
      row.order = order;
      row.hidesEmpty = hidesEmpty;
      // Let the timeline order a re-mounted row around this card —
      // dataset.id can never carry it (the card is intentionally id-less).
      if (typeof afterItemId === "string") row.el.dataset.afterId = afterItemId;
      else delete row.el.dataset.afterId;
      if (!row.el.contains(card)) {
        row.el.textContent = "";
        row.el.appendChild(card);
        delete row.settled;
      }
      attach(row, moved);
      if (hidesEmpty) dropEmptyState();
      regroup();
    },
    retain(ids: Set<string>): void {
      for (const [id, row] of rows) {
        if (!ids.has(id)) {
          row.el.remove();
          rows.delete(id);
        }
      }
      regroup();
    },
    restore(): void {
      for (const row of rows.values()) attach(row);
      if ([...rows.values()].some(row => row.hidesEmpty)) dropEmptyState();
      regroup();
    },
    anchorAppended(id: string): void {
      const matching = [...rows.values()].filter(row => row.afterItemId === id);
      matching.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
      const focused = document.activeElement as HTMLElement | null;
      for (const row of matching) attach(row, true);
      if (focused && document.activeElement !== focused && focused.isConnected) focused.focus();
      if (matching.length > 0) regroup();
    },
  };
  return timelineRows;
}
