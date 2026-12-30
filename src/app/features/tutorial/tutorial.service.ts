import { Injectable, computed, signal } from '@angular/core';

export interface TutorialStep {
  id: string;
  chapter: number;
  titleKey: string;
  bodyKey: string;
  target?: string;
}

const chapterNames = [
  'discovery',
  'navigation',
  'creation',
  'transforms',
  'timeline',
  'geometry',
  'progressive',
  'lifetimes',
  'groups',
  'precision',
  'history',
  'export',
] as const;

export const TUTORIAL_STEPS: readonly TutorialStep[] = chapterNames.flatMap((chapterName, index) => {
  const chapter = index + 1;
  const chapterKey = `tutorial.chapters.${chapterName}`;
  return [
    {
      id: `${chapterName}-intro`,
      chapter,
      titleKey: `${chapterKey}.title`,
      bodyKey: `${chapterKey}.intro`,
      target: [
        'toolbar',
        'layers',
        'toolbar',
        'inspector',
        'timeline',
        'canvas',
        'timeline',
        'timeline',
        'layers',
        'precision',
        'toolbar',
        'export',
      ][index],
    },
    {
      id: `${chapterName}-demo`,
      chapter,
      titleKey: `${chapterKey}.demoTitle`,
      bodyKey: `${chapterKey}.demo`,
      target: [
        'canvas',
        'layers',
        'canvas',
        'canvas',
        'timeline',
        'canvas',
        'canvas',
        'timeline',
        'layers',
        'precision',
        'timeline',
        'export',
      ][index],
    },
  ];
});

@Injectable({ providedIn: 'root' })
export class TutorialService {
  readonly active = signal(false);
  readonly welcomeOpen = signal(false);
  readonly currentIndex = signal(0);
  readonly conclusion = signal(false);
  readonly step = computed(() => TUTORIAL_STEPS[this.currentIndex()] ?? null);
  readonly progress = computed(() =>
    TUTORIAL_STEPS.length ? (this.currentIndex() + 1) / TUTORIAL_STEPS.length : 0,
  );
  readonly stepCount = TUTORIAL_STEPS.length;
  private readonly welcomePreferenceKey = 'lae.tutorialWelcomeEnabled';

  initializeWelcome(): void {
    try {
      this.welcomeOpen.set(localStorage.getItem(this.welcomePreferenceKey) !== 'false');
    } catch {
      this.welcomeOpen.set(true);
    }
  }

  welcomeEnabled(): boolean {
    try {
      return localStorage.getItem(this.welcomePreferenceKey) !== 'false';
    } catch {
      return true;
    }
  }

  setWelcomeEnabled(enabled: boolean): void {
    try {
      localStorage.setItem(this.welcomePreferenceKey, String(enabled));
    } catch {
      /* Optional local preference. */
    }
  }

  skipWelcome(): void {
    this.welcomeOpen.set(false);
  }

  start(): void {
    this.welcomeOpen.set(false);
    this.currentIndex.set(0);
    this.conclusion.set(false);
    this.active.set(true);
  }

  stop(): void {
    this.active.set(false);
    this.conclusion.set(false);
  }

  next(): void {
    if (this.currentIndex() >= TUTORIAL_STEPS.length - 1) {
      this.active.set(false);
      this.conclusion.set(true);
      return;
    }
    this.currentIndex.update((index) => index + 1);
  }

  previous(): void {
    if (this.conclusion()) {
      this.conclusion.set(false);
      this.active.set(true);
      this.currentIndex.set(TUTORIAL_STEPS.length - 1);
      return;
    }
    if (this.currentIndex() > 0) this.currentIndex.update((index) => index - 1);
  }
}
