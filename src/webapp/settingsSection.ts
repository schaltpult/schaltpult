// One settings panel section: the section/heading/aria shell every settings
// panel shares. Callers append their own copy and controls in place.

export type SettingsSection = {
  readonly section: HTMLElement;
  readonly heading: HTMLElement;
  readonly list: HTMLUListElement;
};

export type SettingsSectionOptions = {
  /** Extra class on the section element. */
  readonly sectionClass?: string;
  /** Class on the heading; defaults to "settings-section-heading". */
  readonly headingClass?: string;
  /** Append the key list after the heading; defaults to true. */
  readonly list?: boolean;
};

export function settingsSection(
  id: string,
  headingText: string,
  options: SettingsSectionOptions = {},
): SettingsSection {
  const section = document.createElement("section");
  section.id = id;
  section.setAttribute("aria-labelledby", `${id}-heading`);
  if (options.sectionClass !== undefined && options.sectionClass !== "") section.className = options.sectionClass;
  const heading = document.createElement("h3");
  heading.id = `${id}-heading`;
  const headingClass = options.headingClass ?? "settings-section-heading";
  if (headingClass !== "") heading.className = headingClass;
  heading.textContent = headingText;
  const list = document.createElement("ul");
  list.className = "settings-keys";
  if (options.list !== false) section.append(heading, list);
  else section.append(heading);
  return { section, heading, list };
}
