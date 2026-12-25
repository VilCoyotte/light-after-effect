export interface DesktopBridge {
  openProject(): Promise<string | null>;
  saveProject(json: string, name: string): Promise<boolean>;
  exportPng(frames: string[], fps: number): Promise<unknown>;
  checkFfmpeg(): Promise<{ available: boolean; version?: string }>;
}

declare global {
  interface Window {
    lae?: DesktopBridge;
  }
}
