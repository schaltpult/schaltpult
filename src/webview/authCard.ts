// 8G3: the inline auth card out of chatMount.ts. The moved bodies are
// the pre-split text; only mount-scope reads became `ctx.*`.

import type { EmitCommand } from "../wire/clientCommands.js";
import type { HostMessage } from "../wire/protocol.js";
import type { Composer } from "./composer.js";
import { h } from "./dom.js";
import { mountCopyButton } from "./copyButton.js";
import { authChoices, authGuidance, authHeadline, authManualGuidance } from "../presentation/authChoices.js";
import type { PromptChoice } from "../presentation/promptChoice.js";

type AuthCardCtx = {
  byId(id: string): HTMLElement | null;
  app(): HTMLElement;
  currentChatId(): string;
  composer(): Composer | null;
  readonly emit: EmitCommand;
  copyText?: (text: string) => Promise<"copied" | "copy-failed">;
};

export type AuthCard = {
  render(message: Extract<HostMessage, { t: "auth" }>): void;
};

// --- Auth card states, manual guidance, copy ---
//
// The host composes every value; the renderer only displays inert literals and
// emits validated intents. Collapsed disclosures create no content, so env
// values stay out of the DOM and accessibility tree until the user expands.

const AUTH_MANUAL_HEADING = "Manual sign-in";
const AUTH_ENV_CAPTION = "Effective launch environment only — method values override the agent definition's values.";
export const AUTH_STATUS_COPIED = "Instructions copied.";
export const AUTH_STATUS_COPY_FAILED = "Copy failed — select the instructions and copy them manually.";
export const AUTH_STATUS_COPY_UNAVAILABLE = "Copy is unavailable in this host — select the instructions and copy them manually.";

export function createAuthCard(ctx: AuthCardCtx): AuthCard {
  function authButton(label: string, primary = false): HTMLButtonElement {
    const btn = h("button", primary ? "btn-primary" : "btn-secondary");
    btn.type = "button";
    btn.textContent = label;
    return btn;
  }

  const choiceButton = (chatId: string, choice: PromptChoice): HTMLButtonElement => {
    const btn = authButton(choice.label, choice.primary === true);
    btn.addEventListener("click", () => ctx.emit(choice.command, { chatId, ...choice.extra }));
    return btn;
  };

  /** One disclosure: real button + aria state; content is built on first expand. */
  function authDisclosure(
    label: { show: string; hide: string },
    regionId: string,
    build: (region: HTMLElement) => void,
  ): { button: HTMLButtonElement; region: HTMLElement } {
    const button = authButton(label.show);
    button.classList.add("auth-disclosure");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", regionId);
    const region = h("div", "auth-region");
    region.id = regionId;
    region.setAttribute("hidden", "");
    let built = false;
    button.addEventListener("click", () => {
      const expanded = button.getAttribute("aria-expanded") === "true";
      if (expanded) {
        button.setAttribute("aria-expanded", "false");
        button.textContent = label.show;
        region.setAttribute("hidden", "");
        return;
      }
      if (!built) {
        build(region);
        built = true;
      }
      button.setAttribute("aria-expanded", "true");
      button.textContent = label.hide;
      region.removeAttribute("hidden");
    });
    return { button, region };
  }

  function authLabeledValue(container: HTMLElement, label: string, value: string): void {
    const labelEl = h("div", "auth-field-label");
    labelEl.textContent = label;
    const valueEl = h("div", "auth-value");
    valueEl.textContent = value;
    container.append(labelEl, valueEl);
  }

  function authManualBlock(
    method: NonNullable<Extract<HostMessage, { t: "auth" }>["manualMethods"]>[number],
    index: number,
    setCopyStatus: (text: string, result: "copied" | "failed") => void,
  ): HTMLElement {
    const block = h("div", "auth-manual");
    const name = h("div", "auth-manual-name");
    name.textContent = method.name;
    block.appendChild(name);
    if (method.description !== undefined) {
      const desc = h("span", "auth-manual-desc");
      desc.textContent = ` — ${method.description}`;
      block.appendChild(desc);
    }
    const guidance = h("div", "auth-manual-guidance");
    guidance.textContent = authManualGuidance("The browser");
    block.appendChild(guidance);

    const { button, region } = authDisclosure(
      { show: `Show instructions — ${method.name}`, hide: `Hide instructions — ${method.name}` },
      `auth-manual-${index}`,
      (manualRegion) => {
        if (method.executable !== undefined) authLabeledValue(manualRegion, "Executable:", method.executable);
        const argsLabel = h("div", "auth-field-label");
        argsLabel.textContent = "Arguments:";
        manualRegion.appendChild(argsLabel);
        if (method.args !== undefined && method.args.length > 0) {
          const list = h("ul", "auth-args");
          for (const arg of method.args) {
            const item = h("li");
            item.textContent = arg; // literal, never quoted or joined
            list.appendChild(item);
          }
          manualRegion.appendChild(list);
        } else {
          const none = h("div", "auth-args-none");
          none.textContent = "No appended arguments.";
          manualRegion.appendChild(none);
        }
        if (method.cwd !== undefined) authLabeledValue(manualRegion, "Working directory:", method.cwd);

        const env = authDisclosure(
          { show: "Show environment overlays", hide: "Hide environment overlays" },
          `auth-env-${index}`,
          (envRegion) => {
            const caption = h("div", "auth-env-caption");
            caption.textContent = AUTH_ENV_CAPTION;
            envRegion.appendChild(caption);
            const overlays = method.env ?? [];
            if (overlays.length === 0) {
              const none = h("div", "auth-env-none");
              none.textContent = "No environment overlays apply.";
              envRegion.appendChild(none);
              return;
            }
            const list = h("ul", "auth-env-list");
            for (const overlay of overlays) {
              const item = h("li");
              item.textContent = `${overlay.name}=${overlay.value}`;
              list.appendChild(item);
            }
            envRegion.appendChild(list);
          },
        );
        manualRegion.append(env.button, env.region);

        if (method.copyText !== undefined) {
          const pre = h("pre", "consent-argv-list");
          pre.dataset.role = "auth-manual-block";
          pre.textContent = method.copyText; // exact host-composed block
          manualRegion.appendChild(pre);
          const bridge = ctx.copyText;
          if (bridge === undefined) {
            setCopyStatus(AUTH_STATUS_COPY_UNAVAILABLE, "failed");
          } else {
            const copy = mountCopyButton({
              className: "btn-secondary",
              label: "Copy instructions",
              getText: () => method.copyText!,
              copy: (text) => bridge(text),
              onOutcome: (outcome) => setCopyStatus(
                outcome === "copied" ? AUTH_STATUS_COPIED : AUTH_STATUS_COPY_FAILED,
                outcome === "copied" ? "copied" : "failed",
              ),
            });
            manualRegion.appendChild(copy.button);
          }
        }
      },
    );
    block.append(button, region);
    return block;
  }

  /** Inline auth card above the composer. Host owns the state; the
   * card only renders what the host sends and emits validated intents. */
  function renderAuthCard(m: Extract<HostMessage, { t: "auth" }>): void {
    if (m.chatId !== ctx.currentChatId()) return;
    const previousCard = ctx.byId("auth-card");
    const previousRow = ctx.byId("auth-required-row");
    const active = document.activeElement as Element | null;
    const hadFocus = (previousCard != null && active != null && previousCard.contains(active))
      || (previousRow != null && active != null && previousRow.contains(active));
    previousCard?.remove();
    previousRow?.remove();

    const restoreFocus = (): void => {
      if (!hadFocus) return;
      const composer = ctx.composer();
      if (composer !== null) composer.focus();
      else ctx.app()?.focus?.();
    };
    const mount = (el: HTMLElement): void => {
      const slot = ctx.byId("interaction-slot");
      if (slot) slot.appendChild(el);
      else ctx.app()?.appendChild(el);
    };

    if (m.state === "none") { restoreFocus(); return; }

    if (m.state === "terminal-waiting") {
      // Native VSIX path — unchanged rendering.
      const card = h("div", "consent");
      card.dataset.role = "auth-card";
      const title = h("div");
      title.textContent = authHeadline(m);
      card.append(title, ...authChoices(m).actions.map(choice => choiceButton(m.chatId, choice)));
      mount(card);
      restoreFocus();
      return;
    }

    if (m.state === "dismissed") {
      const row = h("div");
      row.dataset.role = "auth-required-row";
      const text = h("span");
      text.textContent = authHeadline(m);
      row.append(text, ...authChoices(m).actions.map(choice => choiceButton(m.chatId, choice)));
      mount(row);
      restoreFocus();
      return;
    }

    const failing = m.state === "setup-failed" || m.state === "auth-failed";
    const card = h("section", "consent");
    card.dataset.role = "auth-card";
    card.setAttribute("role", "group");
    card.setAttribute("aria-labelledby", "auth-card-title");
    const title = h("div", failing ? "auth-title auth-title-failure" : "auth-title");
    title.id = "auth-card-title";
    title.textContent = authHeadline(m);
    card.appendChild(title);

    const status = h("p");
    status.dataset.role = "auth-status";
    status.setAttribute("role", "status");
    status.setAttribute("aria-live", "polite");
    status.setAttribute("aria-atomic", "true");
    status.setAttribute("hidden", "");
    const setCopyStatus = (text: string, result: "copied" | "failed"): void => {
      status.textContent = text;
      status.setAttribute("data-result", result);
      status.removeAttribute("hidden");
    };

    const guidanceText = authGuidance(m, "The browser");
    if (guidanceText !== undefined) {
      const guidance = h("div", failing ? "auth-guidance auth-guidance-failure" : "auth-guidance");
      guidance.textContent = guidanceText;
      card.appendChild(guidance);
    }

    const choices = authChoices(m);
    card.append(...choices.picks.map(choice => choiceButton(m.chatId, choice)));

    const manualMethods = m.manualMethods ?? [];
    if (manualMethods.length > 0 && m.state !== "agent-running") {
      const group = h("div", "auth-manual-group");
      const heading = h("div", "auth-manual-heading");
      heading.textContent = AUTH_MANUAL_HEADING;
      group.appendChild(heading);
      manualMethods.forEach((method, index) => group.appendChild(authManualBlock(method, index, setCopyStatus)));
      card.appendChild(group);
    }
    card.appendChild(status);

    card.append(...choices.actions.map(choice => choiceButton(m.chatId, choice)));

    mount(card);
    restoreFocus();
  }
  return { render: renderAuthCard };
}
