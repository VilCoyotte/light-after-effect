import { Injectable, computed, signal } from '@angular/core';

export type TutorialStepKind = 'presentation' | 'demonstration' | 'guided';
export type TutorialAction =
  | 'select-object'
  | 'create-shape'
  | 'transform-object'
  | 'create-keyframe'
  | 'seek-timeline'
  | 'edit-geometry'
  | 'change-lifetime'
  | 'group-objects'
  | 'toggle-snap'
  | 'align-objects'
  | 'undo-redo'
  | 'open-export';

export interface TutorialStep {
  id: string;
  chapter: number;
  kind: TutorialStepKind;
  titleKey: string;
  bodyKey: string;
  target?: string;
  expectedAction?: TutorialAction;
  expectedActions?: readonly TutorialAction[];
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

const guidedActions: TutorialAction[] = [
  'select-object',
  'select-object',
  'create-shape',
  'transform-object',
  'create-keyframe',
  'edit-geometry',
  'seek-timeline',
  'change-lifetime',
  'group-objects',
  'toggle-snap',
  'undo-redo',
  'open-export',
];

export const TUTORIAL_STEPS: readonly TutorialStep[] = chapterNames.flatMap((chapterName, index) => {
  const chapter = index + 1;
  const chapterKey = `tutorial.chapters.${chapterName}`;
  return [
    {
      id: `${chapterName}-intro`,
      chapter,
      kind: 'presentation',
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
      kind: 'demonstration',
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
    {
      id: `${chapterName}-practice`,
      chapter,
      kind: 'guided',
      titleKey: `${chapterKey}.practiceTitle`,
      bodyKey: `${chapterKey}.practice`,
      target: [
        'layers',
        'canvas',
        'shape-tool',
        'inspector',
        'timeline',
        'canvas',
        'timeline',
        'timeline',
        'layers',
        'precision',
        'undo',
        'export',
      ][index],
      expectedAction: guidedActions[index],
      ...(index === 9 ? { expectedActions: ['toggle-snap', 'align-objects'] as const } : {}),
    },
  ];
});

@Injectable({ providedIn: 'root' })
export class TutorialService {
  readonly active = signal(false);
  readonly welcomeOpen = signal(false);
  readonly currentIndex = signal(0);
  readonly actionValidated = signal(false);
  readonly conclusion = signal(false);
  readonly demoRunId = signal(0);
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
    this.actionValidated.set(false);
    this.conclusion.set(false);
    this.active.set(true);
  }

  stop(): void {
    this.active.set(false);
    this.conclusion.set(false);
    this.actionValidated.set(false);
  }

  next(): void {
    if (this.currentIndex() >= TUTORIAL_STEPS.length - 1) {
      this.active.set(false);
      this.conclusion.set(true);
      return;
    }
    this.currentIndex.update((index) => index + 1);
    this.actionValidated.set(false);
  }

  previous(): void {
    if (this.conclusion()) {
      this.conclusion.set(false);
      this.active.set(true);
      this.currentIndex.set(TUTORIAL_STEPS.length - 1);
      return;
    }
    if (this.currentIndex() > 0) this.currentIndex.update((index) => index - 1);
    this.actionValidated.set(false);
  }

  skipStep(): void {
    this.next();
  }
  retry(): void {
    this.actionValidated.set(false);
  }
  replay(): void {
    this.demoRunId.update((count) => count + 1);
  }
  record(action: TutorialAction): void {
    const step = this.step();
    if (step?.expectedAction === action || step?.expectedActions?.includes(action))
      this.actionValidated.set(true);
  }
}
