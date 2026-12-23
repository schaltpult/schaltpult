import { createBoundedContentStore } from "./boundedContentStore.js";

export const ACP_LOCATION_SCHEME = "acp-location";

/** Resolution lives in the explicit path-family module. */


export type LocationUri = { scheme: string; path: string; query: string };
export type LocationServiceEnv = {
  capture(path: string): Promise<{ text: string; languageId: string; label: string }>;
  registerContentProvider(scheme: string, provider: {
    provideTextDocumentContent(uri: LocationUri): string | undefined;
  }): { dispose(): void };
  showText(uri: LocationUri, languageId: string, line?: number): Promise<void>;
  randomToken(): string;
};

/** Read-only location snapshots; captures are registered only by the host. */
export function createLocationService(env: LocationServiceEnv) {
  const captures = createBoundedContentStore<{ path: string; text: string }>();
  let state: "active" | "disposed" = "active";
  const assertActive = () => {
    if (state === "disposed") throw new Error("location provider disposed");
  };
  const registration = env.registerContentProvider(ACP_LOCATION_SCHEME, {
    provideTextDocumentContent(uri) {
      if (state !== "active" || uri.scheme !== ACP_LOCATION_SCHEME) return undefined;
      const capture = captures.get(uri.query);
      return capture?.path === uri.path ? capture.text : undefined;
    },
  });
  return {
    registration: {
      dispose() {
        if (state === "disposed") return;
        state = "disposed";
        captures.clear();
        registration.dispose();
      },
    },
    async openLocation(path: string, line?: number): Promise<void> {
      assertActive();
      const captured = await env.capture(path);
      assertActive();
      const token = env.randomToken();
      const uri = { scheme: ACP_LOCATION_SCHEME, path: `/${captured.label}`, query: token };
      captures.set(token, { path: uri.path, text: captured.text });
      try {
        await env.showText(uri, captured.languageId, line);
      } catch (error) {
        captures.delete(token);
        throw error;
      }
    },
  };
}
