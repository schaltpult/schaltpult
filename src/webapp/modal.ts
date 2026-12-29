// One modal frame: the backdrop + dialog ARIA contract, focus capture/restore,
// backdrop click to close and Tab containment. Each dialog owns its content and
// Escape policy (palette/shortcuts via the Escape stack, confirm locally).

export type ModalOptions = {
  readonly doc?: Document;
  readonly role: "dialog" | "alertdialog";
  readonly backdropClassName: string;
  readonly backdropRole?: string;
  readonly dialogClassName: string;
  readonly dialogId?: string;
  readonly ariaLabel?: string;
  readonly labelledBy?: string;
  readonly describedBy?: string;
  /** Backdrop click. */
  onRequestClose(): void;
  /** Focusable stops in Tab order; omitting leaves Tab alone. */
  readonly tabStops?: () => readonly HTMLElement[];
  /** Palette-style: appended hidden at construction and kept across closes. */
  readonly preloaded?: boolean;
};

export type Modal = {
  readonly element: HTMLElement;
  readonly dialog: HTMLElement;
  /** Capture the invoking focus, attach/show the backdrop. */
  open(): void;
  /** Detach/hide the backdrop and optionally restore the captured focus. */
  close(restoreFocus?: boolean): void;
  isOpen(): boolean;
};

export function createModal(options: ModalOptions): Modal {
  const doc = options.doc ?? document;
  const backdrop = doc.createElement("div");
  backdrop.className = options.backdropClassName;
  if (options.backdropRole !== undefined) backdrop.dataset.role = options.backdropRole;
  const dialog = doc.createElement("div");
  dialog.className = options.dialogClassName;
  if (options.dialogId !== undefined) dialog.id = options.dialogId;
  dialog.setAttribute("role", options.role);
  dialog.setAttribute("aria-modal", "true");
  if (options.ariaLabel !== undefined) dialog.setAttribute("aria-label", options.ariaLabel);
  if (options.labelledBy !== undefined) dialog.setAttribute("aria-labelledby", options.labelledBy);
  if (options.describedBy !== undefined) dialog.setAttribute("aria-describedby", options.describedBy);
  backdrop.append(dialog);

  if (options.tabStops !== undefined) {
    dialog.addEventListener("keydown", event => {
      if (event.key !== "Tab") return;
      const stops = options.tabStops!();
      if (stops.length === 0) return;
      event.preventDefault();
      const active = doc.activeElement as HTMLElement | null;
      const index = stops.indexOf(active as HTMLElement);
      const next = event.shiftKey
        ? (index <= 0 ? stops[stops.length - 1]! : stops[index - 1]!)
        : (index < 0 || index === stops.length - 1 ? stops[0]! : stops[index + 1]!);
      next.focus();
    });
  }

  backdrop.addEventListener("click", event => {
    if (event.target === backdrop) options.onRequestClose();
  });

  if (options.preloaded === true) {
    backdrop.hidden = true;
    doc.body.append(backdrop);
  }

  let shown = false;
  let restoreTarget: HTMLElement | undefined;

  return {
    element: backdrop,
    dialog,
    open() {
      if (shown) return;
      shown = true;
      restoreTarget = doc.activeElement instanceof HTMLElement ? doc.activeElement : undefined;
      if (options.preloaded === true) backdrop.hidden = false;
      else doc.body.append(backdrop);
    },
    close(restoreFocus = true) {
      if (!shown) return;
      shown = false;
      if (options.preloaded === true) backdrop.hidden = true;
      else backdrop.remove();
      const target = restoreTarget;
      restoreTarget = undefined;
      if (restoreFocus && target?.isConnected === true) target.focus();
    },
    isOpen: () => shown,
  };
}
