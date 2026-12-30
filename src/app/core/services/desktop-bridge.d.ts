export type DesktopAppLanguage = 'en' | 'fr' | 'es';

export interface DesktopBridge {
  getSystemLanguages(): Promise<string[]>;
  getPerformanceInfo(): Promise<{
    electronVersion: string;
    unavailable?: boolean;
    featureStatus?: Record<string, string>;
    devices?: Array<{
      vendorId?: number;
      deviceId?: number;
      vendorString?: string;
      deviceString?: string;
      driverVersion?: string;
    }>;
  }>;
  setLanguagePreference(preference: 'auto' | DesktopAppLanguage): Promise<boolean>;
  onMenuAction(listener: (action: string) => void): () => void;
  onMenuLanguage(listener: (preference: string) => void): () => void;
  openProject(): Promise<string | null>;
  saveProject(json: string, name: string): Promise<boolean>;
  exportPng(frames: string[], fps: number): Promise<unknown>;
  checkFfmpeg(): Promise<{
    available: boolean;
    version?: string;
    ffprobeAvailable: boolean;
    qtrleAvailable: boolean;
    libx264Available: boolean;
  }>;
  startVideoExport(options: {
    format: 'mov' | 'mp4';
    quality: 'standard' | 'high' | 'maximum';
    width: number;
    height: number;
    fps: number;
    frameCount: number;
    backgroundColor: string;
    projectName: string;
  }): Promise<{ outputPath: string; width: number; height: number; totalFrames: number } | null>;
  writeVideoFrame(frame: Uint8Array): Promise<void>;
  finishVideoExport(): Promise<{
    outputPath: string;
    size: number;
    probe: { streams?: Record<string, unknown>[]; format?: Record<string, unknown> };
  }>;
  cancelVideoExport(): Promise<void>;
  openExportFolder(filePath: string): Promise<void>;
  onVideoExportProgress(listener: (progress: VideoExportProgress) => void): () => void;
}

export interface VideoExportProgress {
  generatedFrames: number;
  encodedFrames: number;
  totalFrames: number;
  elapsedSeconds: number;
  remainingSeconds: number | null;
  percent: number;
}

declare global {
  interface Window {
    lae?: DesktopBridge;
  }
}
