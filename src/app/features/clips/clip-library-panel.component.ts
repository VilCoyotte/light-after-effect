import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, EventEmitter, HostListener, inject, Input, Output } from '@angular/core';
import type { OnDestroy, OnInit } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ClipLibraryService } from '../../core/services/clip-library.service';
import { TranslatePipe } from '../../core/services/translate.pipe';
import { I18nService } from '../../core/services/i18n.service';
import { ClipLibraryRenderService } from '../../core/services/clip-library-render.service';
import type { ClipPreviewSession } from '../../core/services/clip-library-render.service';
import { serializeAnimatedClipFile } from '../../core/models/animated-clip';

@Component({
  selector: 'lae-clip-library-panel',
  standalone: true,
  imports: [CommonModule, FormsModule, TranslatePipe],
  templateUrl: './clip-library-panel.component.html',
  styleUrl: './clip-library-panel.component.scss',
})
export class ClipLibraryPanelComponent implements OnInit, OnDestroy {
  @Input() hasSelection = false;
  @Input() canAddComposition = true;
  @Input() compositionName = '';
  @Input() selectionName = '';
  @Output() addComposition = new EventEmitter<string>();
  @Output() addSelection = new EventEmitter<string>();
  @Output() importClip = new EventEmitter<void>();
  @Output() insert = new EventEmitter<string>();
  @Output() exportClip = new EventEmitter<string>();
  @Output() editClip = new EventEmitter<string>();
  @Output() openAsComposition = new EventEmitter<string>();
  @Output() widthChange = new EventEmitter<number>();
  @Output() close = new EventEmitter<void>();
  readonly library = inject(ClipLibraryService);
  private readonly clipRenderer = inject(ClipLibraryRenderService);
  private readonly i18n = inject(I18nService);
  private readonly changeDetector = inject(ChangeDetectorRef);
  query = '';
  folderId: string | null = null;
  errorMessage = '';
  previews: Record<string, string> = {};
  previewErrorId?: string;
  selectedClipId: string | null = null;
  addMenuOpen = false;
  pendingAdd: 'composition' | 'selection' | null = null;
  dialog: 'rename' | 'move' | 'properties' | 'delete' | null = null;
  dialogClipId = '';
  dialogName = '';
  dialogFolderId: string | null = null;
  dialogError = '';
  menuPosition = { x: 0, y: 0 };
  menuClipId = '';
  menuIndex = 0;
  toast = '';
  propertyContent?: Awaited<ReturnType<ClipLibraryService['readClip']>>;
  propertyJsonSize = 0;
  private toastTimer?: ReturnType<typeof setTimeout>;
  private destroyed = false;
  nameDraft = '';
  private previewSession?: ClipPreviewSession;
  private previewTimer?: ReturnType<typeof setTimeout>;
  private previewDelay?: ReturnType<typeof setTimeout>;
  private activePreviewId?: string;
  private explicitPreviewId?: string;
  private previewGeneration = 0;
  private resizeStartX = 0;
  private resizeStartWidth = 0;
  private readonly resizeMove = (event: PointerEvent) =>
    this.widthChange.emit(
      Math.max(220, Math.min(480, this.resizeStartWidth + event.clientX - this.resizeStartX)),
    );
  private readonly resizeEnd = () => {
    window.removeEventListener('pointermove', this.resizeMove);
    window.removeEventListener('pointerup', this.resizeEnd);
  };
  async ngOnInit(): Promise<void> {
    try {
      await this.library.refresh();
    } catch {
      this.errorMessage = this.i18n.translate('library.storageUnavailable');
      return;
    }
    for (const clip of this.library.snapshot().clips) {
      try {
        const thumbnail = await this.library.readThumbnail(clip.id);
        if (!thumbnail) void this.generateThumbnail(clip.id);
      } catch {
        this.library.setThumbnailState(clip.id, 'error');
      }
    }
  }
  startPreview(id: string, explicit = false): void {
    if (this.activePreviewId === id && this.explicitPreviewId === id && !explicit) return;
    if (explicit && this.explicitPreviewId === id) { this.stopPreview(); return; }
    this.stopPreview();
    this.activePreviewId = id;
    this.explicitPreviewId = explicit ? id : undefined;
    this.previewErrorId = undefined;
    const generation = this.previewGeneration;
    this.previewDelay = setTimeout(() => void this.playPreview(id, generation), 350);
  }
  private async playPreview(id: string, generation: number): Promise<void> {
    try {
      const content = await this.library.readClip(id);
      if (generation !== this.previewGeneration) return;
      this.previewSession = await this.clipRenderer.createPreviewSession(id, content);
      const session = this.previewSession;
      const started = performance.now();
      const render = async () => {
        if (generation !== this.previewGeneration || this.previewSession !== session) return;
        const time = ((performance.now() - started) / 1000) % content.duration;
        const thumbnail = await session.render(time);
        if (generation !== this.previewGeneration) return;
        this.previews = { [id]: thumbnail };
        this.previewTimer = setTimeout(() => void render(), 100);
      };
      await render();
    } catch {
      if (generation === this.previewGeneration) {
        this.previewErrorId = id;
        this.stopPreview();
      }
    }
  }
  stopPreview(): void {
    this.previewGeneration += 1;
    if (this.previewDelay) clearTimeout(this.previewDelay);
    this.previewDelay = undefined;
    if (this.previewTimer) clearTimeout(this.previewTimer);
    this.previewTimer = undefined;
    this.activePreviewId = undefined;
    this.explicitPreviewId = undefined;
    this.previews = {};
    const session = this.previewSession;
    this.previewSession = undefined;
    if (session) void session.destroy();
  }
  ngOnDestroy(): void {
    this.destroyed = true;
    this.stopPreview();
    this.resizeEnd();
    if (this.toastTimer) clearTimeout(this.toastTimer);
  }
  async generateThumbnail(id: string, retry = false): Promise<void> {
    const state = this.library.thumbnailStates()[id];
    if (state === 'generating' || (!retry && state === 'ready')) return;
    this.library.setThumbnailState(id, 'generating');
    try {
      const content = await this.library.readClip(id);
      const thumbnail = await this.clipRenderer.renderThumbnail(id, content);
      await this.library.writeThumbnail(id, thumbnail);
    } catch {
      this.library.setThumbnailState(id, 'error');
    }
  }
  beginResize(event: PointerEvent): void {
    event.preventDefault();
    this.resizeStartX = event.clientX;
    this.resizeStartWidth = this.hostWidth();
    window.addEventListener('pointermove', this.resizeMove);
    window.addEventListener('pointerup', this.resizeEnd, { once: true });
  }
  private hostWidth(): number {
    return this.libraryPanelWidth || 300;
  }
  @Input() libraryPanelWidth = 300;
  get visibleClips() {
    const query = this.query.trim().toLocaleLowerCase();
    const clips = this.library.snapshot().clips;
    return clips.filter((clip) => {
      if (query) return clip.name.toLocaleLowerCase().includes(query);
      return clip.folderId === this.folderId;
    });
  }
  onSearchChange(): void {
    if (this.menuClipId && !this.visibleClips.some((clip) => clip.id === this.menuClipId)) this.closeClipMenu();
    if (this.activePreviewId && !this.visibleClips.some((clip) => clip.id === this.activePreviewId)) {
      this.stopPreview();
    }
  }
  trackById(_index: number, item: { id: string }): string {
    return item.id;
  }
  get currentFolder() {
    return this.folderId
      ? this.library.snapshot().folders.find((folder) => folder.id === this.folderId)
      : undefined;
  }
  isPreviewActive(id: string): boolean { return this.activePreviewId === id; }
  shouldStopHoverPreview(id: string): boolean { return this.activePreviewId === id && this.explicitPreviewId !== id; }
  openFolder(id: string): void {
    this.stopPreview();
    this.closeClipMenu();
    this.folderId = id;
    this.selectedClipId = null;
  }
  goToParent(): void {
    this.stopPreview();
    this.closeClipMenu();
    this.folderId = this.currentFolder?.parentId ?? null;
    this.selectedClipId = null;
  }
  selectClip(id: string): void {
    this.selectedClipId = id;
  }
  focusClip(id: string, folderId: string | null): void {
    this.stopPreview();
    this.closeClipMenu();
    this.query = '';
    this.folderId = folderId;
    this.selectedClipId = id;
  }
  openClipMenu(event: MouseEvent, id: string): void {
    event.preventDefault();
    event.stopPropagation();
    this.selectedClipId = id;
    this.stopPreview();
    this.menuClipId = id;
    this.menuIndex = 0;
    const width = 270;
    const height = 430;
    this.menuPosition = {
      x: Math.max(8, Math.min(event.clientX, window.innerWidth - width - 8)),
      y: Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8)),
    };
  }
  closeClipMenu(): void { this.menuClipId = ''; }
  @HostListener('document:pointerdown', ['$event'])
  onDocumentPointerDown(event: PointerEvent): void {
    if (this.menuClipId && !(event.target as HTMLElement).closest('.clip-context-menu, .clip-menu-trigger')) this.closeClipMenu();
  }
  @HostListener('document:keydown', ['$event'])
  onDocumentKeyDown(event: KeyboardEvent): void {
    if (this.menuClipId && !(event.target as HTMLElement).closest('.library, .clip-context-menu')) this.closeClipMenu();
  }
  handleLibraryKey(event: KeyboardEvent): void {
    if (this.menuClipId) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeClipMenu(); }
      else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault(); this.menuIndex = (this.menuIndex + (event.key === 'ArrowDown' ? 1 : 9)) % 10;
        document.querySelectorAll<HTMLElement>('.clip-context-menu [role="menuitem"]')[this.menuIndex]?.focus();
      }
      return;
    }
    const target = event.target as HTMLElement;
    if (target.closest('input,textarea,select,[role="dialog"]')) return;
    if (this.dialog) {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closeDialog(); }
      return;
    }
    if (!this.selectedClipId) return;
    if (event.key === 'F2') { event.preventDefault(); this.openDialog('rename', this.selectedClipId); }
    if (event.key === 'Delete') { event.preventDefault(); event.stopPropagation(); this.openDialog('delete', this.selectedClipId); }
    if (event.key === 'Escape' && this.activePreviewId) { event.preventDefault(); event.stopPropagation(); this.stopPreview(); }
  }
  performClipAction(action: string): void {
    const id = this.menuClipId;
    this.closeClipMenu();
    if (!id) return;
    if (action === 'insert') this.insert.emit(id);
    else if (action === 'preview') this.startPreview(id, true);
    else if (action === 'edit') this.editClip.emit(id);
    else if (action === 'open-composition') this.openAsComposition.emit(id);
    else if (action === 'rename' || action === 'move' || action === 'properties' || action === 'delete') this.openDialog(action, id);
    else if (action === 'export') this.exportClip.emit(id);
    else if (action === 'duplicate') void this.duplicateClip(id);
  }
  openDialog(kind: 'rename' | 'move' | 'properties' | 'delete', id: string): void {
    this.stopPreview(); this.dialog = kind; this.dialogClipId = id; this.dialogError = '';
    const entry = this.library.snapshot().clips.find((clip) => clip.id === id);
    this.dialogName = entry?.name ?? '';
    this.dialogFolderId = entry?.folderId ?? null;
    this.propertyContent = undefined;
    this.propertyJsonSize = 0;
    if (kind === 'properties') void this.loadProperties(id);
  }
  private async loadProperties(id: string): Promise<void> {
    try {
      const content = await this.library.readClip(id);
      if (this.destroyed || this.dialog !== 'properties' || this.dialogClipId !== id) return;
      this.propertyContent = content;
      this.propertyJsonSize = new TextEncoder().encode(serializeAnimatedClipFile(content)).byteLength;
      this.changeDetector.detectChanges();
    } catch {
      if (this.destroyed) return;
      this.dialogError = this.i18n.translate('library.operationFailed');
      this.changeDetector.detectChanges();
    }
  }
  closeDialog(): void { this.dialog = null; this.dialogError = ''; }
  async confirmDialog(): Promise<void> {
    const id = this.dialogClipId;
    try {
      if (this.dialog === 'rename') await this.library.renameClip(id, this.dialogName);
      else if (this.dialog === 'move') await this.library.moveClip(id, this.dialogFolderId);
      else if (this.dialog === 'delete') {
        await this.library.deleteClip(id);
        this.selectedClipId = null;
        this.showToast(this.i18n.translate('library.deleted'));
      }
      this.closeDialog();
    } catch (error) {
      const errorKey = error instanceof Error && error.message === 'name.invalid'
        ? 'library.invalidName'
        : error instanceof Error && error.message === 'clip.duplicate'
          ? 'library.nameConflict'
          : 'library.operationFailed';
      this.dialogError = this.i18n.translate(errorKey);
    }
  }
  async duplicateClip(id: string): Promise<void> {
    try {
      const duplicate = await this.library.duplicateClip(id, this.i18n.translate('library.copySuffix'));
      this.selectedClipId = duplicate.id;
      if (!this.library.thumbnails()[duplicate.id]) void this.generateThumbnail(duplicate.id);
      this.showToast(this.i18n.translate('library.duplicated'));
    } catch { this.errorMessage = this.i18n.translate('library.operationFailed'); }
  }
  showToast(message: string): void {
    this.toast = message;
    if (this.toastTimer) clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => this.toast = '', 2500);
  }
  get dialogEntry() { return this.library.snapshot().clips.find((clip) => clip.id === this.dialogClipId); }
  get folderChoices() {
    const rows: Array<{ id: string; label: string }> = [];
    const folders = this.library.snapshot().folders;
    const visit = (parentId: string | null, prefix: string) => {
      for (const folder of folders.filter((item) => item.parentId === parentId)) {
        rows.push({ id: folder.id, label: `${prefix}${folder.name}` });
        visit(folder.id, `${prefix}  `);
      }
    };
    visit(null, ''); return rows;
  }
  get currentFolders() {
    return this.library.snapshot().folders.filter((folder) => folder.parentId === this.folderId);
  }
  newFolder(): void {
    const name = window.prompt(this.i18n.translate('library.folderName'));
    if (name?.trim()) void this.run(() => this.library.createFolder(name, this.folderId));
  }
  beginAdd(kind: 'composition' | 'selection'): void {
    this.addMenuOpen = false;
    this.pendingAdd = kind;
    this.nameDraft = kind === 'composition' ? this.compositionName : this.selectionName;
  }
  confirmAdd(): void {
    const name = this.nameDraft.trim();
    if (!name || !this.pendingAdd) return;
    if (this.pendingAdd === 'composition') this.addComposition.emit(name);
    else this.addSelection.emit(name);
    this.pendingAdd = null;
  }
  cancelAdd(): void {
    this.pendingAdd = null;
  }
  clipMenu(event: MouseEvent, id: string): void { this.openClipMenu(event, id); }
  folderMenu(event: MouseEvent, id: string, currentName: string): void {
    event.preventDefault();
    const choice = window.prompt(this.i18n.translate('library.folderActions'), currentName);
    if (choice?.toLocaleLowerCase() === this.i18n.translate('library.delete').toLocaleLowerCase()) {
      if (window.confirm(this.i18n.translate('library.deleteFolderConfirm')))
        void this.run(() => this.library.deleteFolder(id));
    } else if (choice?.trim()) void this.run(() => this.library.renameFolder(id, choice));
  }
  allowClipDrop(event: DragEvent): void {
    if (event.dataTransfer?.types.includes('application/x-lae-clip-library-id')) event.preventDefault();
  }
  dropClip(event: DragEvent, folderId: string | null): void {
    const id = event.dataTransfer?.getData('application/x-lae-clip-library-id');
    if (!id) return;
    event.preventDefault();
    void this.run(() => this.library.moveClip(id, folderId));
  }
  private async run(operation: () => Promise<unknown>): Promise<void> {
    this.errorMessage = '';
    try {
      await operation();
    } catch {
      this.errorMessage = this.i18n.translate('library.operationFailed');
    }
  }
  chooseStorageFolder(): void {
    void this.run(() => this.library.chooseStorageFolder());
  }
  openStorageFolder(): void {
    void this.run(() => this.library.openStorageFolder());
  }
  dragClip(event: DragEvent, id: string): void {
    this.stopPreview();
    event.dataTransfer?.setData('application/x-lae-clip-library-id', id);
    if (event.dataTransfer) event.dataTransfer.effectAllowed = 'copy';
  }
}
