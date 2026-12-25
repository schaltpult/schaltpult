// What pi-tui does not offer: the search in folded rows, and the terminal's own
// colours while this client has the screen.
//
// pi-tui's own search box looks at the drawn lines only. The transcript opens
// the rows whose folded part holds the text, and needs to know what is searched
// for that. The library does not say it, so this is the one place that reads
// its private fields; without them the box still finds what is on the screen.

import { TuiAltScreen, type TuiStopOptions } from "@earendil-works/pi-tui";
import { hexChannels } from "../presentation/themes.js";

type Search = { readonly query?: string; anchorRow?: number };
type Library = { readonly activeSearch?: Search; toggleSearch?(): void };

export type ScreenColors = { readonly text: string; readonly background: string };

const oscColor = (hex: string): string => `rgb:${hexChannels(hex).map(value => value.toString(16).padStart(2, "0")).join("/")}`;
/** The terminal's usual text and background colour (OSC 10, 11), and back to its profile's (OSC 110, 111). */
const setColors = ({ text, background }: ScreenColors): string => `\x1b]10;${oscColor(text)}\x07\x1b]11;${oscColor(background)}\x07`;
const RESET_COLORS = "\x1b]110\x07\x1b]111\x07";

export class SearchingTui extends TuiAltScreen {
  private get library(): Library { return this as unknown as Library; }

  private screenColors: ScreenColors | undefined;
  private hasScreen = false;
  /** Counts how often this client took the terminal. */
  screenSession = 0;

  /** Undefined: the colours of the terminal's profile. */
  setScreenColors(colors: ScreenColors | undefined): void {
    const before = this.screenColors;
    this.screenColors = colors;
    if (!this.hasScreen) return;
    if (colors !== undefined) this.terminal.write(setColors(colors));
    else if (before !== undefined) this.terminal.write(RESET_COLORS);
  }

  protected override beforeTerminalStart(): void {
    super.beforeTerminalStart();
    this.hasScreen = true;
    this.screenSession++;
    if (this.screenColors !== undefined) this.terminal.write(setColors(this.screenColors));
  }

  /** Before the usual screen comes back, for the shell or an editor. */
  protected override beforeTerminalStop(options: TuiStopOptions): void {
    if (this.hasScreen && this.screenColors !== undefined) this.terminal.write(RESET_COLORS);
    this.hasScreen = false;
    super.beforeTerminalStop(options);
  }

  /** After a crash, when nothing else is written any more. */
  protected override getExitRestoreSuffix(): string {
    return `${super.getExitRestoreSuffix()}${this.hasScreen && this.screenColors !== undefined ? RESET_COLORS : ""}`;
  }

  /** Open the search box, or close it. */
  toggleFind(): void { this.library.toggleSearch?.(); }

  get finding(): boolean { return this.library.activeSearch !== undefined; }

  /** Empty while nothing is searched. */
  findQuery(): string { return this.library.activeSearch?.query ?? ""; }

  /** The transcript line from which the next match is taken. */
  get findFrom(): number | undefined { return this.library.activeSearch?.anchorRow; }
  set findFrom(line: number | undefined) {
    const search = this.library.activeSearch;
    if (search !== undefined && line !== undefined) search.anchorRow = line;
  }
}
