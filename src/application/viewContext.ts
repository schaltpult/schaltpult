import { createChatOpRouter } from "../chat/chatRegistry.js";
import { createChatDisplayStore } from "../wire/panelState.js";
import type { PartialFormValues } from "./partialForms.js";

export type ViewSelection =
  | { kind: "launcher" }
  | { kind: "stopped" }
  | { kind: "chat"; chatId: string; childId?: string };
type ViewDraft = { kind: "absent"; revision: number } | { kind: "present"; text: string; revision: number };
export type Viewport = { kind: "absent" } | { kind: "present"; anchorItemId: string; pinned: boolean };
export type PartialForm = { kind: "absent" } | { kind: "present"; chatId: string; childId?: string; interactionId: string; values: PartialFormValues };
type FormOwner = { chatId: string; childId?: string; interactionId: string };

function copyValues(values: PartialFormValues): PartialFormValues {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Array.isArray(value) ? [...value] : value]));
}
function formKey(owner: FormOwner): string {
  return JSON.stringify([owner.chatId, owner.childId ?? null, owner.interactionId]);
}
/** The display-store key for a chat or one of its children.
 * NUL cannot occur in a host-minted id, so the two scopes never alias. */
function displayKey(chatId: string, childId?: string): string {
  return childId === undefined ? chatId : `${chatId}\u0000${childId}`;
}

export function createViewContext(onDraft?: (chatId: string, text: string) => void) {
  let selection: ViewSelection = { kind: "launcher" };
  const partialForms = new Map<string, Extract<PartialForm, { kind: "present" }>>();
  let lastFormKey: string | undefined;
  let lease: "active" | "disconnected" | "superseded" = "active";
  const router = createChatOpRouter(() => selection.kind === "chat" ? selection.chatId : undefined);
  const displayStore = createChatDisplayStore(onDraft);
  const key = () => selection.kind === "chat" ? selection.chatId : `:${selection.kind}`;
  return {
    selection: () => selection,
    select: (value: ViewSelection) => { selection = { ...value }; },
    draft: (): ViewDraft => {
      const text = displayStore.draftOf(key());
      const revision = displayStore.draftRevisionOf(key());
      return text === "" ? { kind: "absent", revision } : { kind: "present", text, revision };
    },
    setDraft: (value: { kind: "absent" } | { kind: "present"; text: string }) => { displayStore.setDraft(key(), value.kind === "present" ? value.text : ""); },
    viewport: (): Viewport => {
      const anchor = displayStore.anchorOf(key());
      return anchor.anchorItemId === undefined ? { kind: "absent" } : { kind: "present", anchorItemId: anchor.anchorItemId, pinned: anchor.pinned };
    },
    setViewport: (value: Viewport) => { displayStore.setAnchor(key(), value.kind === "present" ? { anchorItemId: value.anchorItemId, pinned: value.pinned } : { pinned: false }); },
    /** The switch-away report names the OUTGOING chat after
     * the selection already moved, so the store is keyed by the named chat. */
    viewportOf: (chatId: string, childId?: string): Viewport => {
      const anchor = displayStore.anchorOf(displayKey(chatId, childId));
      return anchor.anchorItemId === undefined ? { kind: "absent" } : { kind: "present", anchorItemId: anchor.anchorItemId, pinned: anchor.pinned };
    },
    setViewportOf: (chatId: string, value: Viewport, childId?: string) => {
      displayStore.setAnchor(displayKey(chatId, childId), value.kind === "present" ? { anchorItemId: value.anchorItemId, pinned: value.pinned } : { pinned: false });
    },
    partialForm: (owner?: FormOwner): PartialForm => {
      const form = partialForms.get(owner === undefined ? lastFormKey ?? "" : formKey(owner));
      return form === undefined ? { kind: "absent" } : { ...form, values: copyValues(form.values) };
    },
    setPartialForm: (value: PartialForm) => {
      if (value.kind === "absent") {
        if (lastFormKey !== undefined) partialForms.delete(lastFormKey);
        lastFormKey = undefined;
      } else {
        lastFormKey = formKey(value);
        partialForms.set(lastFormKey, { ...value, values: copyValues(value.values) });
      }
    },
    clearPartialForm: (owner: FormOwner) => { partialForms.delete(formKey(owner)); },
    /** Every still-present value of one chat, as copies. */
    partialFormsOf: (chatId: string): readonly Extract<PartialForm, { kind: "present" }>[] => {
      const forms: Extract<PartialForm, { kind: "present" }>[] = [];
      for (const form of partialForms.values()) {
        if (form.chatId === chatId) forms.push({ ...form, values: copyValues(form.values) });
      }
      return forms;
    },
    retainPartialForms: (chatId: string, pending: readonly FormOwner[]) => {
      const live = new Set(pending.map(formKey));
      for (const [key, form] of partialForms) if (form.chatId === chatId && !live.has(key)) partialForms.delete(key);
    },
    /** Retained characters this context still holds, in UTF-16
     * code units — the same unit as MAX_ACCEPTANCE_TEXT_CHARS. */
    retainedChars: (): number => {
      let total = displayStore.retainedDraftChars();
      for (const form of partialForms.values()) total += JSON.stringify(form.values).length;
      return total;
    },
    lease: () => lease,
    disconnect: () => { lease = "disconnected"; },
    router,
    displayStore,
    dispose: () => { lease = "disconnected"; },
  };
}
export type ChatViewContext = ReturnType<typeof createViewContext>;
