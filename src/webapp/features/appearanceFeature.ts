// 8F4: the appearance section and its pre-shell apply out of main.ts.
// The moved bodies are the pre-split text; only module-scope reads became
// `ctx.*`. No module-scope mutable state.

import {
  browserStorage,
  isThemeId,
  readDensity,
  readTheme,
  readThemeMapping,
  resolveTheme,
  watchSystemTheme,
  writeDensity,
  writeTheme,
  writeThemeMapping,
  type AppearanceStorage,
  type DensityChoice,
  type ThemeChoice,
  type ThemeMapping,
} from "../appearance.js";
import { THEMES, type ThemeId } from "../../webview/standalone/tokens.js";

/** The pre-shell apply is main's appearance leaf pair; the settings shell
 * arrives later as the `mountPanel` argument. */
export type AppearanceFeatureCtx = {
  readonly appRoot: HTMLElement;
  systemPrefersDark(): boolean;
  applyTheme(documentElement: HTMLElement, theme: ThemeId): void;
  applyDensity(appRoot: HTMLElement, density: DensityChoice): void;
};

export type AppearanceFeature = {
  /** Apply the persisted choice before the shell mounts. */
  begin(): void;
  /** Stop following the system theme. */
  dispose(): void;
  /** Build the panel and append it into the settings shell after the settings panel. */
  mountPanel(settingsShell: HTMLElement): void;
  sync(): void;
  setThemeChoice(next: ThemeChoice): void;
  setThemeMapping(next: ThemeMapping): void;
  setDensityChoice(next: DensityChoice): void;
};

export function createAppearanceFeature(ctx: AppearanceFeatureCtx): AppearanceFeature {
  let unwatch: (() => void) | undefined;
  let appearanceStorage: AppearanceStorage | undefined;
  let themeChoice: ThemeChoice;
  let themeMapping: ThemeMapping;
  let densityChoice: DensityChoice;
  const applyCurrentTheme = (): void => {
    ctx.applyTheme(document.documentElement, resolveTheme(themeChoice, themeMapping, ctx.systemPrefersDark()));
  };

  function begin(): void {
    appearanceStorage = browserStorage();
    themeChoice = readTheme(appearanceStorage);
    themeMapping = readThemeMapping(appearanceStorage);
    densityChoice = readDensity(appearanceStorage);
    applyCurrentTheme();
    ctx.applyDensity(ctx.appRoot, densityChoice);
    unwatch = watchSystemTheme(() => {
      if (themeChoice === "system") applyCurrentTheme();
    });
  }

  // --- 7.1/7.2: the Appearance section --------------------------------------
  // Client-only presentation state (theme, density). It is deliberately not part
  // of #settings-list, which projects the server-backed settings store, and no
  // value ever reaches the host.

  type AppearanceOption<T extends string> = {
    value: T;
    label: string;
    detail: string;
    /** Theme preview chips; decorative, the label carries the choice. */
    swatches?: readonly string[];
  };

  /** One roving-tabindex radiogroup of cards; the same shape as the launcher's
   * agent choice, without the select mirror (the value is local). */
  function appearanceGroup<T extends string>(args: {
    id: string;
    label: string;
    options: readonly AppearanceOption<T>[];
    current: () => T;
    choose: (value: T) => void;
  }): { root: HTMLElement; sync: () => void } {
    const group = document.createElement("div");
    group.id = args.id;
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", args.label);
    const nodes: HTMLButtonElement[] = [];
    const sync = (): void => {
      const current = args.current();
      for (const node of nodes) {
        const checked = node.dataset.value === current;
        node.setAttribute("aria-checked", checked ? "true" : "false");
        node.tabIndex = checked ? 0 : -1;
      }
    };
    for (const [index, option] of args.options.entries()) {
      const node = document.createElement("button");
      node.type = "button";
      node.className = "appearance-choice";
      node.dataset.value = option.value;
      node.setAttribute("role", "radio");
      node.setAttribute("aria-checked", "false");
      const label = document.createElement("span");
      label.className = "appearance-choice-label";
      label.textContent = option.label;
      const detail = document.createElement("span");
      detail.className = "appearance-choice-detail";
      detail.textContent = option.detail;
      node.append(label, detail);
      if (option.swatches !== undefined) {
        const swatches = document.createElement("span");
        swatches.className = "appearance-swatches";
        swatches.setAttribute("aria-hidden", "true");
        for (const color of option.swatches) {
          const chip = document.createElement("span");
          chip.className = "appearance-swatch";
          chip.style.backgroundColor = color;
          swatches.append(chip);
        }
        node.append(swatches);
      }
      node.addEventListener("click", () => {
        args.choose(option.value);
        sync();
      });
      node.addEventListener("keydown", event => {
        const key = event.key;
        if (key !== "ArrowRight" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowUp"
          && key !== "Home" && key !== "End") return;
        event.preventDefault();
        let next = index;
        if (key === "Home") next = 0;
        else if (key === "End") next = args.options.length - 1;
        else if (key === "ArrowRight" || key === "ArrowDown") next = (index + 1) % args.options.length;
        else next = (index - 1 + args.options.length) % args.options.length;
        const chosen = args.options[next]!;
        nodes[next]?.focus();
        args.choose(chosen.value);
        sync();
      });
      nodes.push(node);
      group.append(node);
    }
    sync();
    return { root: group, sync };
  }

  /** One labeled native select; values are theme ids of one scheme. */
  function appearanceThemeSelect(args: {
    id: string;
    label: string;
    scheme: "dark" | "light";
    current: () => ThemeId;
    choose: (value: ThemeId) => void;
  }): { root: HTMLElement; sync: () => void } {
    const root = document.createElement("div");
    root.className = "appearance-select";
    const label = document.createElement("label");
    label.htmlFor = args.id;
    label.textContent = args.label;
    const select = document.createElement("select");
    select.id = args.id;
    for (const theme of THEMES) {
      if (theme.scheme !== args.scheme) continue;
      const option = document.createElement("option");
      option.value = theme.id;
      option.textContent = theme.label;
      select.append(option);
    }
    select.addEventListener("change", () => {
      const value = select.value;
      if (isThemeId(value)) args.choose(value);
    });
    const sync = (): void => { select.value = args.current(); };
    sync();
    root.append(label, select);
    return { root, sync };
  }

  // The panel nodes are built by `mountPanel`; these slots keep the sync and
  // setter bodies textually the same.
  let themeGroup: { root: HTMLElement; sync: () => void };
  let systemPanel: HTMLDivElement;
  let darkThemeSelect: { root: HTMLElement; sync: () => void };
  let lightThemeSelect: { root: HTMLElement; sync: () => void };
  let densityGroup: { root: HTMLElement; sync: () => void };

  function mountPanel(settingsShell: HTMLElement): void {
    const appearancePanel = document.createElement("section");
    appearancePanel.id = "appearance-panel";
    appearancePanel.setAttribute("aria-labelledby", "appearance-heading");
    const appearanceHeading = document.createElement("h3");
    appearanceHeading.id = "appearance-heading";
    appearanceHeading.textContent = "Appearance";

    const themeOptions: AppearanceOption<ThemeChoice>[] = THEMES.map(theme => ({
      value: theme.id,
      label: theme.label,
      detail: theme.id === "mocha"
        ? "Dark palette (default)"
        : `${theme.scheme === "dark" ? "Dark" : "Light"} palette`,
      swatches: [
        theme.tokens.surface,
        theme.tokens["surface-2"],
        theme.tokens.accent,
        theme.tokens.warn,
        theme.tokens.text,
      ],
    }));
    themeOptions.push({ value: "system", label: "System", detail: "Follows the OS setting" });

    themeGroup = appearanceGroup<ThemeChoice>({
      id: "appearance-theme",
      label: "Theme",
      options: themeOptions,
      current: () => themeChoice,
      choose: value => setThemeChoice(value),
    });

    systemPanel = document.createElement("div");
    systemPanel.id = "appearance-system";
    systemPanel.className = "appearance-system";
    const systemHint = document.createElement("p");
    systemHint.className = "appearance-system-hint";
    systemHint.textContent = "System uses the dark choice in a dark OS scheme and the light choice in a light one.";
    darkThemeSelect = appearanceThemeSelect({
      id: "appearance-theme-dark",
      label: "Dark theme",
      scheme: "dark",
      current: () => themeMapping.dark,
      choose: value => setThemeMapping({ ...themeMapping, dark: value }),
    });
    lightThemeSelect = appearanceThemeSelect({
      id: "appearance-theme-light",
      label: "Light theme",
      scheme: "light",
      current: () => themeMapping.light,
      choose: value => setThemeMapping({ ...themeMapping, light: value }),
    });
    systemPanel.append(systemHint, darkThemeSelect.root, lightThemeSelect.root);
    densityGroup = appearanceGroup<DensityChoice>({
      id: "appearance-density",
      label: "Density",
      options: [
        { value: "compact", label: "Compact", detail: "Default spacing" },
        { value: "comfortable", label: "Comfortable", detail: "Extra row spacing" },
      ],
      current: () => densityChoice,
      choose: value => setDensityChoice(value),
    });

    const appearanceHint = document.createElement("p");
    appearanceHint.className = "settings-hint";
    appearanceHint.textContent = "Theme and density apply to this browser only.";
    appearancePanel.append(appearanceHeading, themeGroup.root, systemPanel, densityGroup.root, appearanceHint);
    settingsShell.append(appearancePanel);
    syncAppearanceChoices();
  }

  function syncAppearanceChoices(): void {
    themeGroup.sync();
    densityGroup.sync();
    systemPanel.hidden = themeChoice !== "system";
    darkThemeSelect.sync();
    lightThemeSelect.sync();
  }

  function setThemeChoice(next: ThemeChoice): void {
    themeChoice = next;
    writeTheme(appearanceStorage, next);
    applyCurrentTheme();
    syncAppearanceChoices();
  }

  function setThemeMapping(next: ThemeMapping): void {
    themeMapping = next;
    writeThemeMapping(appearanceStorage, next);
    applyCurrentTheme();
    syncAppearanceChoices();
  }

  function setDensityChoice(next: DensityChoice): void {
    densityChoice = next;
    writeDensity(appearanceStorage, next);
    ctx.applyDensity(ctx.appRoot, next);
    syncAppearanceChoices();
  }

  return {
    begin,
    dispose: () => unwatch?.(),
    mountPanel,
    sync: syncAppearanceChoices,
    setThemeChoice,
    setThemeMapping,
    setDensityChoice,
  };
}
