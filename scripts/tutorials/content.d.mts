export type TutorialSurface = "webapp" | "vscode" | "tui";

export interface TutorialStep {
  id: string;
  title: string;
  body: string;
  image: string;
}

export interface Tutorial {
  title: string;
  description: string;
  intro: string;
  outro: string;
  steps: readonly TutorialStep[];
}

export const TUTORIALS: Readonly<Record<TutorialSurface, Tutorial>>;
