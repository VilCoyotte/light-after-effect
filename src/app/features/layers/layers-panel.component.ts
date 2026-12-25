import { Component, EventEmitter, HostListener, Input, Output, ViewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import { NgFor } from '@angular/common';
import type { SceneObject, SceneObjectKind } from '../../core/models/project.model';

@Component({
  selector: 'lae-layers-panel',
  standalone: true,
  imports: [NgFor],
  templateUrl: './layers-panel.component.html',
})
export class LayersPanelComponent {
  @ViewChild('addMenu') private addMenu?: ElementRef<HTMLDetailsElement>;
  @Input({ required: true }) objects: SceneObject[] = [];
  @Input() selectedId: string | null = null;
  @Output() selectObject = new EventEmitter<string>();
  @Output() toggleVisibility = new EventEmitter<SceneObject>();
  @Output() toggleLock = new EventEmitter<SceneObject>();
  @Output() removeObject = new EventEmitter<string>();
  @Output() addObject = new EventEmitter<SceneObjectKind>();
  @Output() moveObject = new EventEmitter<{ id: string; direction: number }>();
  @Output() duplicateObject = new EventEmitter<string>();

  get orderedObjects(): SceneObject[] {
    return [...this.objects].reverse();
  }

  chooseObject(kind: SceneObjectKind): void {
    this.addObject.emit(kind);
    if (this.addMenu) this.addMenu.nativeElement.open = false;
  }

  @HostListener('document:pointerdown', ['$event'])
  closeMenuOutside(event: PointerEvent): void {
    const menu = this.addMenu?.nativeElement;
    if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
  }

  @HostListener('document:keydown', ['$event'])
  closeMenuOnEscape(event: KeyboardEvent): void {
    const menu = this.addMenu?.nativeElement;
    if (event.key === 'Escape' && menu?.open) {
      menu.open = false;
      event.preventDefault();
    }
  }
}
