import {
  ChangeDetectionStrategy,
  Component,
  effect,
  EventEmitter,
  HostListener,
  Output,
  inject,
} from '@angular/core';
import type { OnDestroy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { TranslatePipe } from '../../core/services/translate.pipe';
import { I18nService } from '../../core/services/i18n.service';
import { TutorialService } from './tutorial.service';

@Component({
  selector: 'lae-tutorial-overlay',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslatePipe],
  templateUrl: './tutorial-overlay.component.html',
  styleUrl: './tutorial-overlay.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TutorialOverlayComponent implements OnDestroy {
  readonly tutorial = inject(TutorialService);
  readonly i18n = inject(I18nService);
  @Output() readonly startTutorial = new EventEmitter<void>();
  @Output() readonly exploreDemo = new EventEmitter<void>();
  @Output() readonly exitTutorial = new EventEmitter<void>();
  @Output() readonly keepDemo = new EventEmitter<void>();
  @Output() readonly restartTutorial = new EventEmitter<void>();
  @Output() readonly newProject = new EventEmitter<void>();
  @Output() readonly openProject = new EventEmitter<void>();
  @Output() readonly saveAsProject = new EventEmitter<void>();
  popupStyle: Record<string, string> = {};
  focusStyle: Record<string, string> = {};
  dontShowAgain = false;
  private scheduledFrame = 0;
  private readonly onCapturedScroll = () => this.updatePosition();

  constructor() {
    document.addEventListener('scroll', this.onCapturedScroll, true);
    effect(() => {
      this.tutorial.active();
      this.tutorial.currentIndex();
      this.tutorial.welcomeOpen();
      this.updatePosition();
    });
  }

  ngOnDestroy(): void {
    document.removeEventListener('scroll', this.onCapturedScroll, true);
    cancelAnimationFrame(this.scheduledFrame);
  }

  @HostListener('window:resize')
  @HostListener('window:scroll')
  updatePosition(): void {
    cancelAnimationFrame(this.scheduledFrame);
    this.scheduledFrame = requestAnimationFrame(() => {
      const target = this.tutorial.step()?.target;
      const element = target
        ? document.querySelector<HTMLElement>(`[data-tutorial-target="${target}"]`)
        : null;
      if (!element) {
        this.popupStyle = { top: '50%', left: '50%', transform: 'translate(-50%, -50%)' };
        this.focusStyle = { display: 'none' };
        return;
      }
      const bounds = element.getBoundingClientRect();
      const cardHeight = document.querySelector<HTMLElement>('.step-card')?.offsetHeight ?? 360;
      this.focusStyle = {
        display: 'block',
        top: `${bounds.top - 4}px`,
        left: `${bounds.left - 4}px`,
        width: `${bounds.width + 8}px`,
        height: `${bounds.height + 8}px`,
      };
      const margin = 16;
      const maximumWidth = Math.min(350, window.innerWidth - margin * 2);
      const leftSpace = Math.max(0, bounds.left - margin);
      const rightSpace = Math.max(0, window.innerWidth - bounds.right - margin);
      const useRight = rightSpace >= leftSpace;
      let availableSideSpace = useRight ? rightSpace : leftSpace;
      let width = Math.min(maximumWidth, availableSideSpace);
      let left = useRight ? bounds.right + margin : bounds.left - margin - width;
      let top = Math.max(margin, Math.min(window.innerHeight - cardHeight - margin, bounds.top));

      if (availableSideSpace < Math.min(maximumWidth, 220)) {
        const belowSpace = window.innerHeight - bounds.bottom - margin;
        const aboveSpace = bounds.top - margin;
        if (belowSpace >= cardHeight) {
          width = maximumWidth;
          left = margin;
          top = bounds.bottom + margin;
          availableSideSpace = width;
        } else if (aboveSpace >= cardHeight) {
          width = maximumWidth;
          left = margin;
          top = bounds.top - cardHeight - margin;
          availableSideSpace = width;
        }
      }

      if (availableSideSpace === 0) {
        width = maximumWidth;
        left = margin;
        top = Math.max(margin, Math.min(window.innerHeight - cardHeight - margin, bounds.bottom + margin));
      }
      this.popupStyle = { top: `${top}px`, left: `${left}px`, width: `${width}px` };
    });
  }

  dismissWelcome(): void {
    if (this.dontShowAgain) this.tutorial.setWelcomeEnabled(false);
    this.tutorial.skipWelcome();
  }

  beginTutorial(): void {
    if (this.dontShowAgain) this.tutorial.setWelcomeEnabled(false);
    this.tutorial.skipWelcome();
    this.startTutorial.emit();
  }

  beginExplore(): void {
    if (this.dontShowAgain) this.tutorial.setWelcomeEnabled(false);
    this.tutorial.skipWelcome();
    this.exploreDemo.emit();
  }

  next(): void {
    this.tutorial.next();
    this.updatePosition();
  }
  previous(): void {
    this.tutorial.previous();
    this.updatePosition();
  }
  retry(): void {
    this.tutorial.retry();
  }
  replay(): void {
    this.tutorial.replay();
  }

  get chapterProgress(): string {
    const step = this.tutorial.step();
    if (!step) return '';
    return this.i18n.translate('tutorial.progress', { current: step.chapter, total: 12 });
  }
}
