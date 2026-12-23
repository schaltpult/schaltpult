// The standalone shell's only clipboard and safe-link
// implementation. Outcomes derive solely from the browser API result — a
// missing API, a rejected write, a null handle or a thrown opener never turns
// into a success claim. Dependency-free: no imports, browser built-ins only.

export type CopyOutcome = "copied" | "copy-failed";
export type OpenOutcome = "opened" | "blocked";

/** The only handle surface the helper touches, so the seam stays DOM-free. */
interface OpenedWindow {
  opener: unknown;
}

/**
 * Injectable seam for deterministic tests: the tab-local browser APIs are
 * resolved lazily, so tests can stub them without a fake global.
 */
export interface BrowserActionEnv {
  writeText?: (text: string) => Promise<unknown>;
  /** Insecure-context fallback; returns whether the browser reported the copy. */
  legacyCopyText?: (text: string) => boolean;
  openWindow?: (url: string) => OpenedWindow | null;
}

export interface BrowserActions {
  copyText(text: string): Promise<CopyOutcome>;
  openSafeLink(url: string): OpenOutcome;
  /** Hand a text to the browser as a download. */
  saveText(name: string, text: string): void;
}

const OPENABLE_SCHEMES = new Set(["http:", "https:"]);

/** The scheme predicate — only http: and https: may open. */
function allowedScheme(raw: string): boolean {
  try {
    return OPENABLE_SCHEMES.has(new URL(raw).protocol);
  } catch {
    return false;
  }
}

function defaultWriteText(): ((text: string) => Promise<unknown>) | undefined {
  if (typeof navigator === "undefined") return undefined;
  const clipboard = navigator.clipboard;
  if (clipboard === undefined || typeof clipboard.writeText !== "function") return undefined;
  // writeText must run with the clipboard as receiver, not as a bare function.
  return text => clipboard.writeText(text);
}

/** The async Clipboard API exists only in a secure context. `execCommand`
 *  still writes there and reports whether the browser took the selection;
 *  it never turns an unobserved copy into a success. */
function defaultLegacyCopyText(): ((text: string) => boolean) | undefined {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return undefined;
  return text => {
    const active = document.activeElement;
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.inset = "0";
    area.style.opacity = "0";
    (document.body ?? document.documentElement).append(area);
    let copied = false;
    try {
      area.select();
      area.setSelectionRange(0, text.length);
      copied = document.execCommand("copy");
    } finally {
      area.remove();
      if (active !== null && typeof (active as HTMLElement).focus === "function") (active as HTMLElement).focus();
    }
    return copied;
  };
}

function defaultOpenWindow(): ((url: string) => OpenedWindow | null) | undefined {
  if (typeof window === "undefined" || typeof window.open !== "function") return undefined;
  return url => window.open(url, "_blank");
}

export function createBrowserActions(env: BrowserActionEnv = {}): BrowserActions {
  return {
    async copyText(text: string): Promise<CopyOutcome> {
      const writeText = env.writeText ?? defaultWriteText();
      if (writeText !== undefined) {
        try {
          // writeText resolves only once the clipboard is actually updated.
          await writeText(text);
          return "copied";
        } catch {
          // A rejected write falls through: the legacy path uses a different
          // permission model (and is the only path on a non-secure origin).
        }
      }
      const legacyCopyText = env.legacyCopyText ?? defaultLegacyCopyText();
      if (legacyCopyText === undefined) return "copy-failed";
      try {
        return legacyCopyText(text) ? "copied" : "copy-failed";
      } catch {
        return "copy-failed";
      }
    },

    saveText(name, text) {
      const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 60_000); // the download reads it after the click
    },

    openSafeLink(url: string): OpenOutcome {
      // Refuse every non-http(s) scheme before the opener is even resolved.
      if (!allowedScheme(url)) return "blocked";
      const openWindow = env.openWindow ?? defaultOpenWindow();
      if (openWindow === undefined) return "blocked";
      let handle: OpenedWindow | null;
      try {
        // No "noopener"/"noreferrer" token: either makes window.open return
        // null on success, which would make blocked detection impossible.
        handle = openWindow(url);
      } catch {
        return "blocked";
      }
      if (handle === null) return "blocked";
      try {
        handle.opener = null;
      } catch {
        /* already severed */
      }
      return "opened";
    },
  };
}
