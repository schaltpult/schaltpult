// 8G3: the inline auth card out of chatMount.ts. The moved bodies are
// the pre-split text; only mount-scope reads became `ctx.*`.

import type { HostMessage } from "../wire/protocol.js";
import type { Composer } from "./composer.js";
import { h } from "./dom.js";
import { messageText } from "../messages/catalog.js";

export type AuthCardCtx = {
  byId(id: string): HTMLElement | null;
  app(): HTMLElement;
  currentChatId(): string;
  composer(): Composer | null;
  emit(command: string, extra?: Record<string, unknown>): void;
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
const AUTH_MANUAL_GUIDANCE = "The browser cannot run or observe this process. Run the command in an external terminal, then retry.";
const AUTH_MANUAL_WAITING_GUIDANCE = "The browser cannot run or observe this process. Run the command in an external terminal, then retry establishment.";
const AUTH_NO_METHOD_GUIDANCE = "This agent lists no sign-in method that works here. Sign in with the agent's own command-line tool on the machine that runs it, then reconnect. Reconnecting stops an answer that is still running.";
const AUTH_AGENT_FAILURE_GUIDANCE = "The agent did not confirm a successful sign-in. Retry sign-in to try again, or cancel.";
const AUTH_ESTABLISHMENT_FAILURE_GUIDANCE = "Sign-in may have completed in the terminal, but the browser cannot observe the external process. The next establishment attempt is the only confirmation.";
const AUTH_NO_RETENTION_GUIDANCE = "No establishment is retained, so there is nothing to retry. Sign in again from the agent's request, or dismiss this card.";
const AUTH_ENV_CAPTION = "Effective launch environment only — method values override the agent definition's values.";
const AUTH_STATUS_COPIED = "Instructions copied.";
const AUTH_STATUS_COPY_FAILED = "Copy failed — select the instructions and copy them manually.";
const AUTH_STATUS_COPY_UNAVAILABLE = "Copy is unavailable in this host — select the instructions and copy them manually.";

/** The card's headline, also the message bar's entry for it. Empty for a state
 * that shows no card ("none"). */
function authCardHeadline(m: Pick<Extract<HostMessage, { t: "auth" }>, "state" | "failure">): string {
  return messageText("auth.card", { state: m.state, ...(m.failure !== undefined ? { failure: m.failure } : {}) });
}

export function createAuthCard(ctx: AuthCardCtx): AuthCard {
  function authMethodLabel(method: { name: string; description?: string }): string {
    return method.description !== undefined ? `${method.name} — ${method.description}` : method.name;
  }

  function authButton(label: string, primary = false): HTMLButtonElement {
    const btn = h("button", primary ? "btn-primary" : "btn-secondary");
    btn.type = "button";
    btn.textContent = label;
    return btn;
  }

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
    guidance.textContent = AUTH_MANUAL_GUIDANCE;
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
            const copy = authButton("Copy instructions");
            copy.addEventListener("click", () => {
              bridge(method.copyText!).then(
                (outcome) => setCopyStatus(outcome === "copied" ? AUTH_STATUS_COPIED : AUTH_STATUS_COPY_FAILED, outcome === "copied" ? "copied" : "failed"),
                () => setCopyStatus(AUTH_STATUS_COPY_FAILED, "failed"),
              );
            });
            manualRegion.appendChild(copy);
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
      title.textContent = authCardHeadline(m);
      const back = h("button", "btn-secondary");
      back.textContent = "Return to chat";
      back.addEventListener("click", () => ctx.emit("chat/auth-return", { chatId: m.chatId }));
      const cancel = h("button", "btn-secondary");
      cancel.textContent = "Cancel sign-in";
      cancel.addEventListener("click", () => ctx.emit("chat/auth-cancel", { chatId: m.chatId }));
      card.append(title, back, cancel);
      mount(card);
      restoreFocus();
      return;
    }

    if (m.state === "dismissed") {
      const row = h("div");
      row.dataset.role = "auth-required-row";
      const text = h("span");
      text.textContent = authCardHeadline(m);
      const signIn = authButton("Sign in");
      signIn.addEventListener("click", () => ctx.emit("chat/auth-open", { chatId: m.chatId }));
      row.append(text, signIn);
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
    title.textContent = authCardHeadline(m);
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

    if (m.state === "manual-waiting" || m.state === "auth-failed") {
      const guidance = h("div", failing ? "auth-guidance auth-guidance-failure" : "auth-guidance");
      guidance.textContent = m.state === "manual-waiting"
        ? (m.manualMethods ?? []).length === 0 ? AUTH_NO_METHOD_GUIDANCE : AUTH_MANUAL_WAITING_GUIDANCE
        : m.failure === "establishment-failed"
          ? (m.retainedEstablishment === true ? AUTH_ESTABLISHMENT_FAILURE_GUIDANCE : AUTH_NO_RETENTION_GUIDANCE)
          : AUTH_AGENT_FAILURE_GUIDANCE;
      card.appendChild(guidance);
    }

    if (m.state === "waiting-pick") {
      for (const method of m.methods) {
        const btn = authButton(authMethodLabel(method));
        btn.addEventListener("click", () => ctx.emit("chat/auth-pick", { chatId: m.chatId, methodId: method.id }));
        card.appendChild(btn);
      }
    }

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

    if (m.state === "waiting-pick" || m.state === "agent-running" || m.state === "setup-failed") {
      const cancel = authButton("Cancel sign-in");
      cancel.addEventListener("click", () => ctx.emit("chat/auth-cancel", { chatId: m.chatId }));
      if (m.state === "waiting-pick" || m.state === "agent-running") {
        card.appendChild(cancel);
      } else {
        const retries = m.methods.length === 0
          ? [] : m.methods.length === 1
            ? [(() => {
                const retry = authButton("Retry sign-in", true);
                retry.addEventListener("click", () => ctx.emit("chat/auth-pick", { chatId: m.chatId, methodId: m.methods[0].id }));
                return retry;
              })()]
            : m.methods.map((method) => {
                const btn = authButton(authMethodLabel(method));
                btn.addEventListener("click", () => ctx.emit("chat/auth-pick", { chatId: m.chatId, methodId: method.id }));
                return btn;
              });
        card.append(...retries, cancel);
      }
    } else if (m.state === "manual-waiting") {
      if (m.retainedEstablishment === true && manualMethods.length > 0) {
        const retry = authButton("Retry establishment");
        retry.addEventListener("click", () => ctx.emit("chat/auth-retry", { chatId: m.chatId }));
        card.appendChild(retry);
      } else if (manualMethods.length === 0) {
        const reconnect = authButton("Reconnect", true);
        reconnect.addEventListener("click", () => ctx.emit("chat/reconnect", { chatId: m.chatId }));
        card.appendChild(reconnect);
      }
      const dismiss = authButton("Dismiss sign-in");
      dismiss.addEventListener("click", () => ctx.emit("chat/auth-dismiss", { chatId: m.chatId }));
      card.appendChild(dismiss);
    } else if (m.state === "auth-failed") {
      const establishmentFailure = m.failure === "establishment-failed";
      const retries: HTMLButtonElement[] = [];
      if (!establishmentFailure && m.methods.length > 0) {
        if (m.methods.length === 1) {
          const retry = authButton("Retry sign-in", true);
          retry.addEventListener("click", () => ctx.emit("chat/auth-pick", { chatId: m.chatId, methodId: m.methods[0].id }));
          retries.push(retry);
        } else {
          for (const method of m.methods) {
            const btn = authButton(authMethodLabel(method));
            btn.addEventListener("click", () => ctx.emit("chat/auth-pick", { chatId: m.chatId, methodId: method.id }));
            retries.push(btn);
          }
        }
      }
      if (m.retainedEstablishment === true) {
        const retry = authButton("Retry establishment");
        retry.addEventListener("click", () => ctx.emit("chat/auth-retry", { chatId: m.chatId }));
        retries.push(retry);
      }
      if (retries.length === 0) {
        const dismiss = authButton("Dismiss sign-in");
        dismiss.addEventListener("click", () => ctx.emit("chat/auth-dismiss", { chatId: m.chatId }));
        card.appendChild(dismiss);
      } else {
        card.append(...retries);
      }
      if (m.methods.length > 0) {
        const cancel = authButton("Cancel sign-in");
        cancel.addEventListener("click", () => ctx.emit("chat/auth-cancel", { chatId: m.chatId }));
        card.appendChild(cancel);
      }
    }

    mount(card);
    restoreFocus();
  }
  return { render: renderAuthCard };
}
