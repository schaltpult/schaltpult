// 8F4: the appearance section and its pre-shell apply out of main.ts.
// The moved bodies are the pre-split text; only module-scope reads became
// `ctx.*`. No module-scope mutable state.

import {
  browserStorage,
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
import { COMMAND_COPY } from "../../presentation/commandCopy.js";
import { isThemeId, THEMES, type ThemeId } from "../../presentation/themes.js";
import { AUTOSCROLL_PIN_PX } from "../../webview/timelineView.js";
import { rovingGroup, syncRoving } from "../roving.js";
import { settingsSection } from "../settingsSection.js";

/** The pre-shell apply is main's appearance leaf pair; the settings shell
 * arrives later as the `mountPanel` argument. */
type AppearanceFeatureCtx = {
  readonly appRoot: HTMLElement;
  systemPrefersDark(): boolean;
  applyTheme(documentElement: HTMLElement, theme: ThemeId): void;
  applyDensity(appRoot: HTMLElement, density: DensityChoice): void;
};

type AppearanceFeature = {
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
      syncRoving(nodes, args.options.findIndex(option => option.value === current), { checked: true });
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
        rovingGroup(event, {
          items: nodes,
          index,
          activate: next => {
            args.choose(args.options[next]!.value);
            sync();
          },
        });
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
    const {
      section: appearancePanel,
    } = settingsSection("appearance-panel", "Appearance", { headingClass: "", list: false });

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
      label: COMMAND_COPY["panel.theme"].label,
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
        { value: "extra-dense", label: "Extra dense", detail: "No boxes, least space" },
        { value: "dense", label: "Dense", detail: "Little space, plain look" },
        { value: "compact", label: "Compact", detail: "Default spacing" },
        { value: "comfortable", label: "Comfortable", detail: "Extra spacing" },
      ],
      current: () => densityChoice,
      choose: value => setDensityChoice(value),
    });

    const appearanceHint = document.createElement("p");
    appearanceHint.className = "settings-hint";
    appearanceHint.textContent = "Theme and density apply to this browser only.";
    appearancePanel.append(themeGroup.root, systemPanel, densityGroup.root, appearanceHint);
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

  /** A density changes the height of every row at once. Who read the end of the
   * chat still does afterwards; who scrolled up is not moved. */
  function keepTranscriptEnd(change: () => void): void {
    const atEnd = [...ctx.appRoot.querySelectorAll<HTMLElement>("[data-role='timeline']")]
      .filter(el => el.clientHeight > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= AUTOSCROLL_PIN_PX);
    change();
    for (const el of atEnd) el.scrollTop = el.scrollHeight;
  }

  function setDensityChoice(next: DensityChoice): void {
    densityChoice = next;
    writeDensity(appearanceStorage, next);
    keepTranscriptEnd(() => ctx.applyDensity(ctx.appRoot, next));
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
