// The welcome launcher surface: a compact bottom-anchored start form.

import type { EmitCommand } from "../wire/clientCommands.js";
import { h } from "./dom.js";
import { select } from "./formControls.js";
import { LAUNCHER_HINT } from "../presentation/setupCopy.js";
import { COMMAND_COPY, SHARED_TERMS, withEllipsis } from "../presentation/commandCopy.js";

export type WelcomeViewCtx = {
  byId(id: string): HTMLElement | null;
  readonly emit: EmitCommand;
  teardownChatSurface(): void;
};

export type WelcomeView = (
  catalog: { name: string; displayName: string }[],
  recentAgent?: string | null,
  prefill?: { agentName: string | null; cwdDir: string | null; returnChatId: string | null },
) => void;

export function createWelcomeView(ctx: WelcomeViewCtx): WelcomeView {
  return function renderWelcome(catalog, recentAgent, prefill): void {
    const app = ctx.byId("app")!;
    ctx.teardownChatSurface();
    // 06.1 BRIEF step 4: compact bottom-anchored launcher —
    // heading directly above it, everything else is flexible breathing room.
    const content = h("div", "welcome-content");
    const heading = h("div", "welcome-heading");
    heading.textContent = COMMAND_COPY["chat.new"].heading;
    content.appendChild(heading);
    if (catalog.length === 0) {
      const empty = h("div", "empty");
      empty.textContent = SHARED_TERMS.emptyStates.noAgentsConfiguredHelp;
      // Explicit empty state + a direct configuration action — never a
      // blank panel or an empty selector.
      const add = h("button", "btn-secondary");
      add.textContent = withEllipsis(COMMAND_COPY["agents.addDefinition"].short);
      add.addEventListener("click", () => ctx.emit("welcome/add-agent"));
      content.append(empty, add);
      app.appendChild(content);
      return;
    }
    const hint = h("div", "welcome-hint");
    hint.textContent = LAUNCHER_HINT;
    content.appendChild(hint);
    const launcher = h("div", "welcome-launcher");
    const label = h("label");
    const cap = h("span");
    cap.textContent = "Agent";
    const agentSelect = select("Agent", "welcome-agent", catalog.map((entry) => [entry.name, entry.displayName] as const));
    // Launcher prefill (the current/named conversation) wins, then
    // the host-computed most-recent agent for this cwd, else the first entry.
    const preselected = prefill?.agentName ?? (catalog.some((e) => e.name === recentAgent) ? recentAgent! : null);
    agentSelect.value = preselected !== null && catalog.some((e) => e.name === preselected) ? preselected : catalog[0].name;
    if (prefill !== undefined) {
      // Show the selected directory before starting, with a way to
      // change it, and a return/cancel path back to the previous conversation.
      const dirLabel = h("label");
      const dirCap = h("span");
      dirCap.textContent = "Working directory";
      const dirValue = h("div");
      dirValue.dataset.role = "welcome-cwd";
      dirValue.textContent = prefill.cwdDir ?? "Chosen when starting";
      dirLabel.append(dirCap, dirValue);
      const changeFolder = h("button", "btn-secondary");
      changeFolder.textContent = withEllipsis(COMMAND_COPY["chat.new"].changeFolder);
      changeFolder.addEventListener("click", () => ctx.emit("welcome/change-folder"));
      content.append(dirLabel, changeFolder);
    }
    label.append(cap, agentSelect);
    const start = h("button", "btn-primary");
    start.textContent = COMMAND_COPY["chat.new"].start;
    start.addEventListener("click", () => {
      const cwdDir = prefill?.cwdDir;
      ctx.emit("welcome/click", { name: agentSelect.value, ...(cwdDir != null ? { cwdDir } : {}) });
    });
    let back: HTMLElement | undefined;
    if (prefill?.returnChatId != null) {
      back = h("button", "btn-secondary");
      back.textContent = COMMAND_COPY["auth.returnToChat"].label;
      back.addEventListener("click", () => ctx.emit("welcome/launcher-cancel"));
    }
    launcher.append(label, start);
    if (back !== undefined) launcher.append(back);
    content.appendChild(launcher);
    app.appendChild(content);
  };
}
