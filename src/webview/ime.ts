// IME composition guard shared by the webview and webapp key handlers.
// While an IME is composing, Enter/Escape belong to the IME (accept/cancel a
// candidate) and must not trigger app actions. Legacy engines report keyCode 229.

export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
