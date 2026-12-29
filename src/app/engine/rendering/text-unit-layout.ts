import type { TextAnimationOrder, TextAnimationUnit } from '../../core/models/project.model';

export interface TextUnitSegment {
  lineIndex: number;
  start: number;
  end: number;
}

export interface TextUnitLayout {
  segments: TextUnitSegment[];
}

/** Segment already-wrapped Pixi text lines, without changing the source text. */
export function segmentTextUnits(lines: readonly string[], unit: TextAnimationUnit): TextUnitLayout[] {
  const layouts: TextUnitLayout[] = [];
  const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const words = unit === 'word' ? new Intl.Segmenter(undefined, { granularity: 'word' }) : undefined;

  for (const [lineIndex, line] of lines.entries()) {
    if (unit === 'line') {
      if (/\S/u.test(line)) layouts.push({ segments: [{ lineIndex, start: 0, end: line.length }] });
      continue;
    }

    if (unit === 'character') {
      const lineLayouts: TextUnitLayout[] = [];
      for (const part of graphemes.segment(line)) {
        const end = part.index + part.segment.length;
        if (/^\s+$/u.test(part.segment)) {
          const previous = lineLayouts.at(-1)?.segments[0];
          if (previous) previous.end = end;
          continue;
        }
        lineLayouts.push({ segments: [{ lineIndex, start: part.index, end }] });
      }
      layouts.push(...lineLayouts);
      continue;
    }

    if (!words) continue;
    let previous: TextUnitSegment | undefined;
    for (const part of words.segment(line)) {
      const end = part.index + part.segment.length;
      if (/^\s+$/u.test(part.segment)) continue;
      if (part.isWordLike) {
        previous = { lineIndex, start: part.index, end };
        layouts.push({ segments: [previous] });
      } else if (previous && previous.end === part.index) {
        previous.end = end;
      } else {
        previous = { lineIndex, start: part.index, end };
        layouts.push({ segments: [previous] });
      }
    }
  }
  return layouts;
}

/** Return a rank for each visual unit. Random order uses a seeded, render-order-independent shuffle. */
export function textUnitRanks(count: number, order: TextAnimationOrder, seed: number): number[] {
  const ranks = Array.from({ length: count }, (_value, index) => index);
  if (order === 'reverse') return ranks.map((_rank, index) => count - index - 1);
  if (order !== 'random') return ranks;

  let state = seed >>> 0;
  if (state === 0) state = 0x6d2b79f5;
  for (let index = count - 1; index > 0; index -= 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    const swapIndex = (state >>> 0) % (index + 1);
    [ranks[index], ranks[swapIndex]] = [ranks[swapIndex]!, ranks[index]!];
  }

  const unitRanks = new Array<number>(count);
  ranks.forEach((unitIndex, rank) => (unitRanks[unitIndex] = rank));
  return unitRanks;
}

/** Map global progress to one unit; overlap keeps the final unit complete at 100%. */
export function textUnitProgress(progress: number, rank: number, count: number, overlap: number): number {
  if (count <= 0) return 0;
  const global = Math.max(0, Math.min(1, progress / 100));
  const coverage = Math.max(0, Math.min(1, overlap / 100));
  const unitDuration = 1 / (1 + (count - 1) * (1 - coverage));
  const unitStart = rank * unitDuration * (1 - coverage);
  return Math.max(0, Math.min(1, (global - unitStart) / unitDuration));
}
