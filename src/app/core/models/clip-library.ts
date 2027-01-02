export interface ClipLibraryFolder {
  id: string;
  name: string;
  parentId: string | null;
  updatedAt: number;
}

export interface ClipLibraryEntry {
  id: string;
  name: string;
  folderId: string | null;
  duration: number;
  updatedAt: number;
}

export interface ClipLibrarySnapshot {
  folders: ClipLibraryFolder[];
  clips: ClipLibraryEntry[];
  storageLabel?: string;
}

export interface ClipLibraryWrite {
  id: string;
  name: string;
  folderId: string | null;
  duration: number;
  json: string;
  expectedUpdatedAt?: number;
  invalidateThumbnail?: boolean;
}
