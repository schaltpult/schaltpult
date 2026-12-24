// The first-unseen transcript marker. A
// block in the transcript flow — never sticky, absolutely positioned or an
// overlay. It says what happened since, and leads to the changed files and to
// a waiting question; it never opens anything on its own.

import { awayParts, awayText, UNSEEN_TEXT, type AwaySummary } from "../presentation/awaySummary.js";

export type UnseenLinks = { files(): void; questions(): void };

export interface UnseenMarker {
  /** Insert before `beforeRow` inside `container`; a detached or foreign row removes it. */
  place(container: HTMLElement, beforeRow: HTMLElement | null): void;
  /** What to say beside the fixed text; undefined: nothing. */
  describe(summary: AwaySummary | undefined): void;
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
  let said = "";

  function describe(summary: AwaySummary | undefined): void {
    const label = awayText(summary);
    if (label === said) return;
    said = label;
    marker.setAttribute("aria-label", label);
    text.textContent = UNSEEN_TEXT;
    let linked = false;
    for (const [index, part] of (summary === undefined ? [] : awayParts(summary)).entries()) {
      const lead = doc.createElement("span");
      lead.textContent = index === 0 ? ":\u00a0" : ",\u00a0";
      const open = part.kind === "files" ? links?.files : part.kind === "questions" ? links?.questions : undefined;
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
    remove() {
      marker.remove();
    },
    element() {
      return marker.parentElement === null ? null : marker;
    },
  };
}
