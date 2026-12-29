export type DrawingTool =
  | 'rectangle'
  | 'ellipse'
  | 'triangle'
  | 'free-line'
  | 'horizontal-line'
  | 'vertical-line'
  | 'polyline'
  | 'polygon'
  | 'bezier'
  | 'arrow';

export type DrawnShapeKind =
  'rect' | 'circle' | 'triangle' | 'polygon' | 'line' | 'polyline' | 'bezier' | 'arrow';

export interface DrawingPoint {
  x: number;
  y: number;
}

export interface DrawnGeometryPoint extends DrawingPoint {
  id: string;
  incomingTangent?: { id: string; x: number; y: number };
  outgoingTangent?: { id: string; x: number; y: number };
  tangentMode?: 'symmetric' | 'aligned' | 'independent';
}

export interface DrawingPreview {
  tool: DrawingTool;
  placed: DrawingPoint[];
  cursor?: DrawingPoint;
  closeReady?: boolean;
}

export interface DrawnShapeGeometry {
  kind: DrawnShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  geometryPoints?: DrawnGeometryPoint[];
}

const toolLabels: Record<DrawingTool, string> = {
  rectangle: 'Rectangle',
  ellipse: 'Ellipse',
  triangle: 'Triangle',
  'free-line': 'Ligne libre',
  'horizontal-line': 'Ligne horizontale',
  'vertical-line': 'Ligne verticale',
  polyline: 'Polyligne',
  polygon: 'Polygone',
  bezier: 'Courbe de Bézier',
  arrow: 'Flèche',
};

export class ShapeDrawingController {
  tool: DrawingTool | null = null;
  private readonly placed: DrawingPoint[] = [];
  private cursor?: DrawingPoint;
  private closeRadius = 0;

  get hasConstruction(): boolean {
    return this.placed.length > 0;
  }

  get constructionPointCount(): number {
    return this.placed.length;
  }

  get instruction(): string | null {
    if (!this.tool) return null;
    const instruction =
      this.tool === 'triangle'
        ? this.placed.length === 0
          ? 'Sélectionnez le premier sommet'
          : this.placed.length === 1
            ? 'Sélectionnez le deuxième sommet'
            : 'Sélectionnez le troisième sommet'
        : this.tool === 'polyline' || this.tool === 'polygon' || this.tool === 'bezier'
          ? this.placed.length < 2
            ? this.tool === 'polygon'
              ? 'Cliquez pour ajouter des sommets · 3 minimum · Entrée pour fermer'
              : 'Cliquez pour ajouter des sommets · Entrée pour valider'
            : this.tool === 'polygon'
              ? 'Cliquez le premier sommet ou appuyez sur Entrée pour fermer'
              : 'Cliquez pour ajouter des sommets · Entrée pour terminer'
          : this.placed.length === 0
            ? 'Sélectionnez le premier point'
            : this.tool === 'rectangle' || this.tool === 'ellipse'
              ? 'Sélectionnez le coin opposé'
              : 'Sélectionnez le point d’arrivée';
    return `${toolLabels[this.tool]} — ${instruction}`;
  }

  get preview(): DrawingPreview | undefined {
    return this.tool
      ? {
          tool: this.tool,
          placed: [...this.placed],
          cursor: this.cursor,
          closeReady: this.isNearFirst(this.cursor, this.closeRadius) && this.distinctPointCount() >= 3,
        }
      : undefined;
  }

  activate(tool: DrawingTool): void {
    this.tool = tool;
    this.cancelConstruction();
  }

  deactivate(): void {
    this.cancelConstruction();
    this.tool = null;
  }

  cancelConstruction(): void {
    this.placed.length = 0;
    this.cursor = undefined;
    this.closeRadius = 0;
  }

  move(point: DrawingPoint, shift = false, closeRadius = 0): void {
    if (!this.tool) return;
    this.cursor = this.constrain(point, shift);
    this.closeRadius = closeRadius;
  }

  click(point: DrawingPoint, shift = false, closeRadius = 0): DrawnShapeGeometry | undefined {
    if (!this.tool) return undefined;
    const constrained = this.constrain(point, shift);
    this.cursor = constrained;
    this.closeRadius = closeRadius;
    if (this.tool === 'polygon' && this.placed.length && this.isNearFirst(constrained, closeRadius)) {
      return this.finish();
    }
    if (this.tool === 'polyline' || this.tool === 'bezier') {
      this.placed.push(constrained);
      return undefined;
    }
    if (this.tool === 'polygon') {
      this.placed.push(constrained);
      return undefined;
    }
    if (this.tool === 'triangle') {
      this.placed.push(constrained);
      if (this.placed.length < 3) return undefined;
      const shape = shapeFromPoints('triangle', this.placed);
      this.cancelConstruction();
      return shape;
    }
    if (!this.placed.length) {
      this.placed.push(constrained);
      return undefined;
    }
    const start = this.placed[0]!;
    const kind =
      this.tool === 'rectangle'
        ? 'rect'
        : this.tool === 'ellipse'
          ? 'circle'
          : this.tool === 'arrow'
            ? 'arrow'
            : 'line';
    const shape = shapeFromPoints(kind, [start, constrained]);
    this.cancelConstruction();
    return shape;
  }

  finish(): DrawnShapeGeometry | undefined {
    if (this.tool === 'polygon') {
      if (this.distinctPointCount() < 3) return undefined;
      const shape = shapeFromPoints('polygon', this.placed);
      this.cancelConstruction();
      return shape;
    }
    if ((this.tool !== 'polyline' && this.tool !== 'bezier') || this.placed.length < 2) return undefined;
    const shape = shapeFromPoints(this.tool, this.placed);
    this.cancelConstruction();
    return shape;
  }

  private isNearFirst(point: DrawingPoint | undefined, radius: number): boolean {
    const first = this.placed[0];
    return !!first && !!point && Math.hypot(point.x - first.x, point.y - first.y) <= radius;
  }

  private distinctPointCount(): number {
    const unique: DrawingPoint[] = [];
    for (const point of this.placed) {
      if (!unique.some((existing) => Math.hypot(existing.x - point.x, existing.y - point.y) <= 1e-8)) {
        unique.push(point);
      }
    }
    return unique.length;
  }

  private constrain(point: DrawingPoint, shift: boolean): DrawingPoint {
    const start = this.placed.at(-1);
    if (!start || !this.tool) return point;
    if (this.tool === 'horizontal-line') return { x: point.x, y: start.y };
    if (this.tool === 'vertical-line') return { x: start.x, y: point.y };
    if ((this.tool === 'rectangle' || this.tool === 'ellipse') && shift) {
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      const size = Math.max(Math.abs(dx), Math.abs(dy));
      return {
        x: start.x + Math.sign(dx || 1) * size,
        y: start.y + Math.sign(dy || 1) * size,
      };
    }
    if (shift && (this.tool === 'free-line' || this.tool === 'arrow' || this.tool === 'polyline')) {
      const dx = point.x - start.x;
      const dy = point.y - start.y;
      const length = Math.hypot(dx, dy);
      const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
      return { x: start.x + Math.cos(angle) * length, y: start.y + Math.sin(angle) * length };
    }
    return point;
  }
}

function shapeFromPoints(kind: DrawnShapeKind, points: readonly DrawingPoint[]): DrawnShapeGeometry {
  const minX = Math.min(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxX = Math.max(...points.map((point) => point.x));
  const maxY = Math.max(...points.map((point) => point.y));
  const width = maxX - minX;
  const height = maxY - minY;
  return {
    kind,
    x: minX + width / 2,
    y: minY + height / 2,
    width,
    height,
    ...(kind === 'triangle' ||
    kind === 'polygon' ||
    kind === 'line' ||
    kind === 'polyline' ||
    kind === 'bezier' ||
    kind === 'arrow'
      ? {
          geometryPoints:
            kind === 'bezier'
              ? initializeBezierPoints(points, minX, minY)
              : points.map((point) => ({
                  id: crypto.randomUUID(),
                  x: point.x - minX,
                  y: point.y - minY,
                })),
        }
      : {}),
  };
}

function initializeBezierPoints(
  points: readonly DrawingPoint[],
  minX: number,
  minY: number,
): DrawnGeometryPoint[] {
  return points.map((point, index) => {
    const previous = points[index - 1];
    const next = points[index + 1];
    let incomingTangent: DrawnGeometryPoint['incomingTangent'];
    let outgoingTangent: DrawnGeometryPoint['outgoingTangent'];

    if (!previous && next) {
      outgoingTangent = tangent(next.x - point.x, next.y - point.y, 1 / 3);
    } else if (previous && !next) {
      incomingTangent = tangent(previous.x - point.x, previous.y - point.y, 1 / 3);
    } else if (previous && next) {
      const directionX = next.x - previous.x;
      const directionY = next.y - previous.y;
      const directionLength = Math.hypot(directionX, directionY);
      const handleLength =
        Math.min(
          Math.hypot(point.x - previous.x, point.y - previous.y),
          Math.hypot(next.x - point.x, next.y - point.y),
        ) / 3;
      if (directionLength > 1e-8 && handleLength > 1e-8) {
        const x = (directionX / directionLength) * handleLength;
        const y = (directionY / directionLength) * handleLength;
        incomingTangent = tangent(-x, -y, 1);
        outgoingTangent = tangent(x, y, 1);
      } else {
        incomingTangent = tangent(0, 0, 1);
        outgoingTangent = tangent(0, 0, 1);
      }
    }

    return {
      id: crypto.randomUUID(),
      x: point.x - minX,
      y: point.y - minY,
      ...(incomingTangent ? { incomingTangent } : {}),
      ...(outgoingTangent ? { outgoingTangent } : {}),
      tangentMode: 'aligned',
    };
  });
}

function tangent(x: number, y: number, factor: number): NonNullable<DrawnGeometryPoint['outgoingTangent']> {
  return { id: crypto.randomUUID(), x: x * factor, y: y * factor };
}
