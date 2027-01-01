import { Component, EventEmitter, HostListener, Input, Output, ViewChild } from '@angular/core';
import type { ElementRef } from '@angular/core';
import { NgFor, NgIf } from '@angular/common';
import { TranslatePipe } from '../../core/services/translate.pipe';
import type { SceneObject, SceneObjectKind } from '../../core/models/project.model';

type VisibleLayerRow = {
  object: SceneObject;
  depth: number;
  hasChildren: boolean;
  ancestorsVisible: boolean;
};

@Component({
  selector: 'lae-layers-panel',
  standalone: true,
  imports: [NgFor, NgIf, TranslatePipe],
  templateUrl: './layers-panel.component.html',
})
export class LayersPanelComponent {
  @ViewChild('addMenu') private addMenu?: ElementRef<HTMLDetailsElement>;
  @ViewChild('panel') private panel?: ElementRef<HTMLElement>;
  @Input({ required: true }) objects: SceneObject[] = [];
  @Input() selectedId: string | null = null;
  @Input() selectedIds: string[] = [];
  @Input() expandedGroupIds: string[] = [];
  @Output() selectObject = new EventEmitter<string>();
  @Output() selectionRequested = new EventEmitter<{ id: string; control: boolean; shift: boolean }>();
  @Output() toggleVisibility = new EventEmitter<SceneObject>();
  @Output() toggleLock = new EventEmitter<SceneObject>();
  @Output() removeObject = new EventEmitter<string>();
  @Output() addObject = new EventEmitter<SceneObjectKind>();
  @Output() moveObject = new EventEmitter<{ id: string; direction: number }>();
  @Output() duplicateObject = new EventEmitter<string>();
  @Output() groupExpansionRequested = new EventEmitter<string>();
  @Output() enterGroupRequested = new EventEmitter<string>();
  @Output() moveMemberRequested = new EventEmitter<{ id: string; parentId: string }>();
  @Output() contextActionRequested = new EventEmitter<
    'group' | 'dissolve' | 'remove-from-group' | 'create-clip'
  >();
  contextMenu: { x: number; y: number; object: SceneObject } | null = null;

  get visibleRows(): VisibleLayerRow[] {
    const children = new Map<string, SceneObject[]>();
    for (const object of this.objects) {
      if (!object.parentId) continue;
      const current = children.get(object.parentId) ?? [];
      current.unshift(object);
      children.set(object.parentId, current);
    }
    const rows: VisibleLayerRow[] = [];
    const append = (
      object: SceneObject,
      depth: number,
      ancestorsVisible: boolean,
      ancestors: Set<string>,
    ) => {
      const members = children.get(object.id) ?? [];
      rows.push({ object, depth, hasChildren: members.length > 0, ancestorsVisible });
      if (object.kind !== 'group' || !this.expandedGroupIds.includes(object.id) || ancestors.has(object.id))
        return;
      const nextAncestors = new Set(ancestors).add(object.id);
      for (const member of members) {
        append(member, depth + 1, ancestorsVisible && object.visible, nextAncestors);
      }
    };
    for (const object of [...this.objects].reverse()) {
      if (!object.parentId) append(object, 0, true, new Set());
    }
    return rows;
  }

  trackByObjectId(_index: number, row: VisibleLayerRow): string {
    return row.object.id;
  }

  toggleGroup(event: PointerEvent, id: string): void {
    event.stopPropagation();
    this.groupExpansionRequested.emit(id);
  }

  enterGroup(event: MouseEvent, object: SceneObject): void {
    if (event.detail < 2 || object.kind !== 'group') return;
    event.stopPropagation();
    this.enterGroupRequested.emit(object.id);
  }

  private draggedObjectId: string | null = null;

  startObjectDrag(event: DragEvent, id: string): void {
    this.draggedObjectId = id;
    event.dataTransfer?.setData('text/plain', id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
  }

  allowGroupDrop(event: DragEvent, object: SceneObject): void {
    if (object.kind !== 'group' || !this.draggedObjectId || this.draggedObjectId === object.id) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  }

  dropIntoGroup(event: DragEvent, object: SceneObject): void {
    event.preventDefault();
    event.stopPropagation();
    const id = this.draggedObjectId ?? event.dataTransfer?.getData('text/plain') ?? '';
    this.draggedObjectId = null;
    if (id && object.kind === 'group') this.moveMemberRequested.emit({ id, parentId: object.id });
  }

  selectLayer(event: MouseEvent, id: string): void {
    this.selectionRequested.emit({ id, control: event.ctrlKey || event.metaKey, shift: event.shiftKey });
  }

  openContextMenu(event: MouseEvent, object: SceneObject): void {
    event.preventDefault();
    event.stopPropagation();
    if (!this.selectedIds.includes(object.id)) {
      this.selectionRequested.emit({ id: object.id, control: false, shift: false });
    }
    const bounds =
      this.panel?.nativeElement.getBoundingClientRect() ??
      (event.currentTarget as HTMLElement).closest('.layers')?.getBoundingClientRect();
    if (!bounds) return;
    this.contextMenu = {
      x: Math.max(4, Math.min(event.clientX - bounds.left, bounds.width - 188)),
      y: Math.max(42, Math.min(event.clientY - bounds.top, bounds.height - 164)),
      object,
    };
  }

  chooseContextAction(action: 'group' | 'dissolve' | 'remove-from-group' | 'create-clip'): void {
    const object = this.contextMenu?.object;
    if (
      action !== 'group' &&
      object &&
      !this.selectedIds.includes(object.id)
    ) {
      this.selectionRequested.emit({ id: object.id, control: false, shift: false });
    }
    this.contextMenu = null;
    this.contextActionRequested.emit(action);
  }

  chooseObject(kind: SceneObjectKind): void {
    this.addObject.emit(kind);
    if (this.addMenu) this.addMenu.nativeElement.open = false;
  }

  @HostListener('document:pointerdown', ['$event'])
  closeMenuOutside(event: PointerEvent): void {
    const menu = this.addMenu?.nativeElement;
    if (menu?.open && !menu.contains(event.target as Node)) menu.open = false;
    if (!(event.target as HTMLElement | null)?.closest('.layer-context-menu')) this.contextMenu = null;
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
