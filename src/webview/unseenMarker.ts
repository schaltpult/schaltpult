// The first-unseen transcript marker. A
// block in the transcript flow — never sticky, absolutely positioned or an
// overlay — and never a control: no tabindex, no click handler, no action.

const UNSEEN_MARKER_TEXT = "New since your last view";

export interface UnseenMarker {
  /** Insert before `beforeRow` inside `container`; a detached or foreign row removes it. */
  place(container: HTMLElement, beforeRow: HTMLElement | null): void;
  remove(): void;
  /** The placed node, or null while detached. */
  element(): HTMLElement | null;
}

type MarkerDocument = Pick<Document, "createElement">;

export function createUnseenMarker(doc: MarkerDocument = document): UnseenMarker {
  const marker = doc.createElement("div");
  marker.className = "chat-unseen-marker";
  marker.dataset.role = "unseen-marker";
  marker.setAttribute("role", "separator");
  marker.setAttribute("aria-label", UNSEEN_MARKER_TEXT);

  const before = doc.createElement("span");
  before.className = "marker-line";
  before.setAttribute("aria-hidden", "true");
  const text = doc.createElement("span");
  text.className = "marker-text";
  text.textContent = UNSEEN_MARKER_TEXT;
  const after = doc.createElement("span");
  after.className = "marker-line";
  after.setAttribute("aria-hidden", "true");
  marker.append(before, text, after);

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
    remove() {
      marker.remove();
    },
    element() {
      return marker.parentElement === null ? null : marker;
    },
  };
}
