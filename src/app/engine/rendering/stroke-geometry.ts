export interface StrokePoint {
  x: number;
  y: number;
}

export interface StrokePathSample extends StrokePoint {
  tangentX: number;
  tangentY: number;
}

interface MeasuredStrokePath {
  ordered: StrokePoint[];
  lengths: number[];
  totalLength: number;
}

function measureStrokePath(
  points: readonly StrokePoint[],
  direction: 'normal' | 'reverse',
  closed: boolean,
): MeasuredStrokePath {
  let ordered = [...points];
  if (closed) {
    if (direction === 'reverse') ordered = [points[0]!, ...points.slice(1).reverse()];
    if (ordered.length) ordered.push(ordered[0]!);
  } else if (direction === 'reverse') ordered.reverse();
  const lengths = ordered
    .slice(1)
    .map((point, index) => Math.hypot(point.x - ordered[index]!.x, point.y - ordered[index]!.y));
  return { ordered, lengths, totalLength: lengths.reduce((sum, length) => sum + length, 0) };
}

export function createStrokePathSampler(
  points: readonly StrokePoint[],
  direction: 'normal' | 'reverse',
  closed = false,
): (percentage: number) => StrokePathSample | undefined {
  const { ordered, lengths, totalLength } = measureStrokePath(points, direction, closed);

  return (percentage) => {
    if (ordered.length < 2 || !Number.isFinite(percentage) || totalLength <= 1e-10) return undefined;
    const targetLength = totalLength * Math.max(0, Math.min(1, percentage / 100));
    let traversed = 0;
    for (let index = 0; index < lengths.length; index += 1) {
      const length = lengths[index]!;
      if (length <= 1e-10) continue;
      const start = ordered[index]!;
      const end = ordered[index + 1]!;
      if (targetLength > traversed + length + 1e-10) {
        traversed += length;
        continue;
      }
      const ratio = Math.max(0, Math.min(1, (targetLength - traversed) / length));
      return {
        x: start.x + (end.x - start.x) * ratio,
        y: start.y + (end.y - start.y) * ratio,
        tangentX: (end.x - start.x) / length,
        tangentY: (end.y - start.y) / length,
      };
    }
    return undefined;
  };
}

/** Returns the prefix whose local arc length matches the requested percentage. */
export function visibleStrokePath(
  points: readonly StrokePoint[],
  percentage: number,
  direction: 'normal' | 'reverse',
  closed = false,
): StrokePoint[] {
  if (!Number.isFinite(percentage) || percentage <= 0 || points.length < 2) return [];

  const { ordered, lengths, totalLength } = measureStrokePath(points, direction, closed);
  if (!Number.isFinite(totalLength) || totalLength <= 1e-10) return [];

  const targetLength = (totalLength * Math.min(100, percentage)) / 100;
  const result = [ordered[0]!];
  let traversed = 0;
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index]!;
    const start = ordered[index]!;
    const end = ordered[index + 1]!;
    if (length <= 1e-10) continue;
    if (traversed + length < targetLength - 1e-10) {
      result.push(end);
      traversed += length;
      continue;
    }
    const ratio = Math.max(0, Math.min(1, (targetLength - traversed) / length));
    const partial = { x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio };
    const last = result.at(-1)!;
    if (Math.hypot(last.x - partial.x, last.y - partial.y) > 1e-10) result.push(partial);
    break;
  }
  return result;
}
