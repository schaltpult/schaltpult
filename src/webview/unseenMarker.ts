// The first-unseen transcript marker. A
// block in the transcript flow — never sticky, absolutely positioned or an
// overlay. It says what happened since, and leads to an open request; it
// never opens anything on its own.

import { AWAY_PREFIX, awayParts, awayText, UNSEEN_TEXT, type AwaySummary } from "../presentation/awaySummary.js";

export type UnseenLinks = { questions(): void };

interface UnseenMarker {
  /** Insert before `beforeRow` inside `container`; a detached or foreign row removes it. */
  place(container: HTMLElement, beforeRow: HTMLElement | null): void;
  /** What to say beside the fixed text; undefined: nothing. */
  describe(summary: AwaySummary | undefined): void;
  /** Whether describe(summary) would change the marker's text; no DOM work. */
  wouldChange(summary: AwaySummary | undefined): boolean;
  remove(): void;
  /** The placed node, or null while detached. */
  element(): HTMLElement | null;
}

type MarkerDocument = Pick<Document, "createElement">;

export function createUnseenMarker(doc: MarkerDocument = document, links?: UnseenLinks): UnseenMarker {
  const marker = doc.createElement("div");
  marker.className = "chat-unseen-marker";
  marker.dataset.role = "unseen-marker";
  marker.setAttribute("role", "separator");
  marker.setAttribute("aria-label", UNSEEN_TEXT);

  const before = doc.createElement("span");
  before.className = "marker-line";
  before.setAttribute("aria-hidden", "true");
  const text = doc.createElement("span");
  text.className = "marker-text";
  text.textContent = UNSEEN_TEXT;
  const after = doc.createElement("span");
  after.className = "marker-line";
  after.setAttribute("aria-hidden", "true");
  marker.append(before, text, after);
  let said: string = UNSEEN_TEXT;

  function labelOf(summary: AwaySummary | undefined): string {
    const line = awayText(summary);
    return line === "" ? UNSEEN_TEXT : line;
  }

  function describe(summary: AwaySummary | undefined): void {
    const line = awayText(summary);
    const label = line === "" ? UNSEEN_TEXT : line;
    if (label === said) return;
    said = label;
    marker.setAttribute("aria-label", label);
    text.textContent = line === "" ? UNSEEN_TEXT : AWAY_PREFIX;
    let linked = false;
    const parts = summary === undefined ? [] : awayParts(summary);
    for (const [index, part] of parts.entries()) {
      const lead = doc.createElement("span");
      lead.className = "marker-sep";
      lead.textContent = index === 0 ? ": " : ", ";
      const open = part.kind === "questions" || part.kind === "permissions" ? links?.questions : undefined;
      const el = doc.createElement(open === undefined ? "span" : "button");
      el.textContent = part.text;
      if (open !== undefined) {
        linked = true;
        el.className = "marker-link";
        el.setAttribute("type", "button");
        el.addEventListener("click", () => open());
      }
      text.append(lead, el);
    }
    // The parts of a separator are not announced, so with links it is a group.
    marker.setAttribute("role", linked ? "group" : "separator");
  }

  return {
    place(container, beforeRow) {
      if (beforeRow === null || beforeRow.parentElement !== container) {
        marker.remove();
        return;
      }
      // 3d.6: a marker with nothing above it names no boundary — a fresh
      // transcript's first-unseen row is simply its first row. The marker
      // itself never counts as the content above the boundary, so a re-place
      // before the same row keeps its real predecessor.
      const previous = beforeRow.previousElementSibling;
      const preceding = previous === marker ? marker.previousElementSibling : previous;
      if (preceding === null) {
        marker.remove();
        return;
      }
      container.insertBefore(marker, beforeRow);
    },
    describe,
    wouldChange(summary) {
      return labelOf(summary) !== said;
    },
    remove() {
      marker.remove();
    },
    element() {
      return marker.parentElement === null ? null : marker;
    },
  };
}
