export type VideoResolutionPreset = 'hd' | 'fullHd' | 'qhd' | 'uhd';

const RESOLUTIONS: Record<VideoResolutionPreset, { width: number; height: number }> = {
  hd: { width: 1280, height: 720 },
  fullHd: { width: 1920, height: 1080 },
  qhd: { width: 2560, height: 1440 },
  uhd: { width: 3840, height: 2160 },
};

export function calculateVideoDimensions(
  projectWidth: number,
  projectHeight: number,
  preset: VideoResolutionPreset,
): { width: number; height: number } {
  const bounds = RESOLUTIONS[preset];
  const scale = Math.min(bounds.width / projectWidth, bounds.height / projectHeight);
  // Both codecs use even output dimensions. Rounding each scaled side to the nearest
  // even pixel keeps the original aspect ratio within one pixel without cropping.
  return {
    width: Math.min(bounds.width, Math.max(2, Math.round((projectWidth * scale) / 2) * 2)),
    height: Math.min(bounds.height, Math.max(2, Math.round((projectHeight * scale) / 2) * 2)),
  };
}

export function calculateVideoFrameCount(duration: number, fps: number): number {
  // Cover [0, duration) and never sample the terminal timestamp. A partial final
  // frame is included; exact whole-frame durations do not gain an extra frame.
  return Math.max(1, Math.ceil(duration * fps - 1e-8));
}
