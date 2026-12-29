// One gesture/keyboard/ARIA binding for a separator element: arrows step,
// reset keys restore, dragging tracks the pointer, and the aria attributes
// mirror the current clamped value.

export type SplitterBindingOptions = {
  readonly separator: HTMLElement;
  /** Which pointer coordinate drives the drag ("x" = clientX, "y" = clientY). */
  readonly axis: "x" | "y";
  /** Drag sign: value changes by sign * pointer delta. */
  readonly dragSign: 1 | -1;
  /** Keys this separator consumes; `step` decides what each does. */
  readonly keys: readonly string[];
  readonly min: number;
  /** Current clamped value. */
  get(): number;
  /** Accessible maximum for the current viewport/region. */
  max(): number;
  /** Apply one key to the current clamped value. */
  step(current: number, key: string, shift: boolean): number;
  /** Clamp a dragged preference. */
  clamp(value: number): number;
  /** Store a live value (keyboard commits and drag moves). */
  set(value: number): void;
  /** Commit the current value after a key or at drag end. */
  persist?(): void;
  /** Stop the key from reaching an ancestor handler too (tree splitter). */
  readonly stopPropagation?: boolean;
};

export type SplitterBinding = {
  /** Re-read the value and refresh the separator's aria attributes. */
  sync(): void;
};

export function bindSplitter(options: SplitterBindingOptions): SplitterBinding {
  const { separator, axis, dragSign, keys } = options;
  const readPointer = (event: Event): number => {
    const pointer = event as unknown as { clientX?: number; clientY?: number };
    return (axis === "x" ? pointer.clientX : pointer.clientY) ?? 0;
  };
  const sync = (): void => {
    const rounded = Math.round(options.get());
    separator.setAttribute("aria-valuemin", String(options.min));
    separator.setAttribute("aria-valuemax", String(Math.round(options.max())));
    separator.setAttribute("aria-valuenow", String(rounded));
    separator.setAttribute("aria-valuetext", `${rounded} pixels`);
  };
  separator.addEventListener("keydown", event => {
    const keyboard = event as unknown as KeyboardEvent;
    const key = keyboard.key;
    if (key === undefined || !keys.includes(key)) return;
    event.preventDefault();
    if (options.stopPropagation === true) event.stopPropagation();
    options.set(options.step(options.get(), key, keyboard.shiftKey === true));
    options.persist?.();
    sync();
  });
  let drag: { start: number; value: number; pointerId: number } | undefined;
  separator.addEventListener("pointerdown", event => {
    const pointer = event as unknown as { pointerId?: number };
    const pointerId = pointer.pointerId ?? 1;
    drag = { start: readPointer(event), value: options.get(), pointerId };
    separator.setPointerCapture?.(pointerId);
  });
  separator.addEventListener("pointermove", event => {
    if (drag === undefined) return;
    options.set(options.clamp(drag.value + dragSign * (readPointer(event) - drag.start)));
    sync();
  });
  const endDrag = (event: Event): void => {
    if (drag === undefined) return;
    const pointer = event as unknown as { pointerId?: number };
    separator.releasePointerCapture?.(pointer.pointerId ?? drag.pointerId);
    drag = undefined;
    options.persist?.();
  };
  separator.addEventListener("pointerup", endDrag);
  separator.addEventListener("pointercancel", endDrag);
  sync();
  return { sync };
}
