import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';
import { LocalAppBridge, type BridgeError } from './transport/local-app-bridge.mjs';

const VERSION = '0.1.0';
const bridge = new LocalAppBridge({
  token: process.env['LAE_MCP_TOKEN'] ?? '',
  port: Number(process.env['LAE_MCP_BRIDGE_PORT'] ?? 18765),
  allowedOrigins: (
    process.env['LAE_MCP_ALLOWED_ORIGINS'] ?? 'http://localhost:4200,http://127.0.0.1:4200,null'
  )
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean),
});

const server = new McpServer({
  name: 'light-after-effect',
  version: VERSION,
});
const objectKinds = [
  'empty',
  'rect',
  'circle',
  'triangle',
  'polygon',
  'line',
  'polyline',
  'bezier',
  'arrow',
  'text',
  'image',
  'group',
] as const;
const animationKinds = [
  'move',
  'zIndex',
  'rotate',
  'scale',
  'fade',
  'bounce',
  'pulse',
  'shake',
  'typewriter',
  'stroke',
  'textProgress',
  'pathProgress',
  'textPathOffset',
  'textPathDistance',
  'textPathSpacing',
] as const;
const creatableObjectKinds = [
  'empty',
  'rect',
  'circle',
  'triangle',
  'polygon',
  'line',
  'polyline',
  'bezier',
  'arrow',
  'text',
  'group',
] as const;

const geometryTangentSchema = z.object({ id: z.string().min(1), x: z.number(), y: z.number() }).strict();
const geometryPointSchema = z
  .object({
    id: z.string().min(1),
    x: z.number(),
    y: z.number(),
    incomingTangent: geometryTangentSchema.optional(),
    outgoingTangent: geometryTangentSchema.optional(),
    tangentMode: z.enum(['symmetric', 'aligned', 'independent']).optional(),
  })
  .strict();
const textAnimationSchema = z
  .object({
    unit: z.enum(['character', 'word', 'line']),
    effect: z.enum(['reveal', 'opacity', 'position', 'scale', 'rotation']),
    order: z.enum(['normal', 'reverse', 'random']),
    overlap: z.number().min(0).max(100),
    offsetX: z.number(),
    offsetY: z.number(),
    scaleStart: z.number(),
    rotationStart: z.number(),
    randomSeed: z.number().int(),
  })
  .strict();

// Keep this schema aligned with EditorComponent.applyMcpObjectChanges.
const objectPropertiesSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().nonnegative().optional(),
    height: z.number().nonnegative().optional(),
    rotation: z.number().optional(),
    scaleX: z.number().positive().optional(),
    scaleY: z.number().positive().optional(),
    opacity: z.number().min(0).max(1).optional(),
    zIndex: z.number().int().optional(),
    pivotX: z.number().optional(),
    pivotY: z.number().optional(),
    pivotLocked: z.boolean().optional(),
    fillEnabled: z.boolean().optional(),
    fillColor: z.string().optional(),
    strokeEnabled: z.boolean().optional(),
    strokeColor: z.string().optional(),
    strokeWidth: z.number().nonnegative().optional(),
    strokeStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
    strokeProgress: z.number().nonnegative().optional(),
    strokeDirection: z.enum(['normal', 'reverse']).optional(),
    text: z.string().optional(),
    color: z.string().optional(),
    fontFamily: z.string().optional(),
    visible: z.boolean().optional(),
    locked: z.boolean().optional(),
    lifetimeStart: z.number().optional(),
    lifetimeEnd: z.number().optional(),
    lifetimeEndLinked: z.boolean().optional(),
    geometryPoints: z.array(geometryPointSchema).optional(),
    textAnimation: textAnimationSchema.optional(),
    pathTargetId: z.string().nullable().optional(),
    pathProgress: z.number().optional(),
    pathDirection: z.enum(['normal', 'reverse']).optional(),
    pathOrientation: z.enum(['fixed', 'tangent']).optional(),
    textPathTargetId: z.string().nullable().optional(),
    textPathAlignment: z.enum(['start', 'center', 'end']).optional(),
    textPathOffset: z.number().optional(),
    textPathDistance: z.number().optional(),
    textPathSpacing: z.number().nonnegative().optional(),
    textPathReverse: z.boolean().optional(),
  })
  .strict();
const objectChangesSchema = objectPropertiesSchema.refine((value) => Object.keys(value).length > 0, {
  message: 'At least one object property is required.',
});

const animationKeyframeSchema = z
  .object({ time: z.number().nonnegative(), value: z.array(z.number()) })
  .strict();
const animationChangesSchema = z
  .object({
    start: z.number().nonnegative().optional(),
    duration: z.number().positive().optional(),
    locked: z.boolean().optional(),
    ease: z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut']).optional(),
    from: z.array(z.number()).optional(),
    to: z.array(z.number()).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: 'At least one animation property is required.',
  });
const createAnimationSchema = z
  .object({
    instanceId: z.string().optional(),
    expectedRevision: z.number().int().nonnegative().optional(),
    objectId: z.string(),
    kind: z.enum(animationKinds),
    start: z.number().nonnegative().optional(),
    duration: z.number().positive().optional(),
    from: z.array(z.number()).optional(),
    to: z.array(z.number()).optional(),
    ease: z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut']).optional(),
    keyframes: z.array(animationKeyframeSchema).min(2).max(100).optional(),
  })
  .superRefine((args, context) => {
    if (args.kind === 'move' && (args.from || args.to || args.ease)) {
      context.addIssue({
        code: 'custom',
        message: 'Move animations use position keyframes and do not accept from, to, or easing values.',
      });
    }
    if (args.kind === 'zIndex' && args.ease) {
      context.addIssue({
        code: 'custom',
        message: 'Z-index keyframes always use step interpolation; omit ease.',
      });
    }
    if (args.kind === 'zIndex') {
      for (const [field, values] of [
        ['from', args.from],
        ['to', args.to],
      ] as const) {
        if (values?.length && (values.length !== 1 || !Number.isInteger(values[0]))) {
          context.addIssue({
            code: 'custom',
            path: [field],
            message: 'Z-index values require one integer.',
          });
        }
      }
      for (const [index, frame] of (args.keyframes ?? []).entries()) {
        if (frame.value.length !== 1 || !Number.isInteger(frame.value[0])) {
          context.addIssue({
            code: 'custom',
            path: ['keyframes', index, 'value'],
            message: 'Z-index keyframes require one integer value.',
          });
        }
      }
    }
  });

function result(value: unknown) {
  return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
}

function structuredResult(value: unknown) {
  const structuredContent = value && typeof value === 'object' && !Array.isArray(value) ? value : { value };
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(value) }],
    structuredContent,
  };
}

function imageResult(value: unknown) {
  if (!value || typeof value !== 'object' || !('data' in value) || typeof value.data !== 'string') {
    return failure({ code: 'LAE_INVALID_IMAGE_RESULT', message: 'LAE returned an invalid preview image.' });
  }
  const image = value as { data: string; width: number; height: number; time?: number; times?: number[] };
  const match = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(image.data);
  if (!match)
    return failure({ code: 'LAE_INVALID_IMAGE_RESULT', message: 'LAE preview is not a PNG image.' });
  return {
    content: [
      { type: 'image' as const, data: match[1]!, mimeType: 'image/png' as const },
      {
        type: 'text' as const,
        text: JSON.stringify({
          width: image.width,
          height: image.height,
          ...(image.time !== undefined ? { time: image.time } : {}),
          ...(image.times ? { times: image.times } : {}),
        }),
      },
    ],
  };
}

function failure(error: unknown) {
  const known = error as Partial<BridgeError>;
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: JSON.stringify({
          code: known.code ?? 'LAE_MCP_INTERNAL',
          message: error instanceof Error ? error.message : 'The MCP operation failed.',
          ...(known.details ? { details: known.details } : {}),
        }),
      },
    ],
  };
}

async function appCommand<T>(
  method: string,
  params: Record<string, unknown> = {},
  write = false,
): Promise<T> {
  return bridge.request<T>(method, params, write);
}

server.registerTool(
  'lae_get_status',
  {
    description:
      'Report the MCP server and currently connected Light After Effect instances. This works when LAE is closed.',
    inputSchema: z.object({}),
  },
  async () => result({ server: { name: 'light-after-effect', version: VERSION }, ...bridge.status() }),
);

server.registerTool(
  'lae_get_capabilities',
  {
    description:
      'Describe supported objects, editable properties, animation kinds, path attachment settings, units, interpolation rules, and MCP operations.',
    inputSchema: z.object({}),
  },
  async () =>
    result({
      coordinateSpace: 'composition pixels; origin at top left; positive y downward',
      time: 'seconds; fps is project-specific',
      rotation: 'degrees, cumulative values are preserved',
      objectKinds,
      animationKinds,
      pathSupportKinds: ['line', 'arrow', 'polyline', 'bezier', 'circle', 'rect', 'triangle', 'polygon'],
      objectProperties: {
        common: [
          'name',
          'x',
          'y',
          'width',
          'height',
          'rotation',
          'scaleX',
          'scaleY',
          'opacity',
          'zIndex',
          'visible',
          'locked',
          'lifetimeStart',
          'lifetimeEnd',
          'lifetimeEndLinked',
        ],
        geometry: [
          'fillEnabled',
          'fillColor',
          'strokeEnabled',
          'strokeColor',
          'strokeWidth',
          'strokeStyle',
          'strokeProgress',
          'strokeDirection',
          'geometryPoints',
        ],
        text: ['text', 'color', 'fontFamily', 'textAnimation'],
        followPath: {
          fields: ['pathTargetId', 'pathProgress', 'pathDirection', 'pathOrientation'],
          pathTargetId:
            'Stable ID of a line, arrow, polyline, Bezier, circle, rectangle, triangle, or polygon. Set null to detach.',
          pathProgress:
            'Percent of path length. Closed paths wrap; 100 is one revolution and values such as 200 perform multiple revolutions. Open paths clamp to 0–100.',
          pathDirection: 'normal or reverse; default normal.',
          pathOrientation: 'fixed or tangent; default fixed.',
          groupFollowers: true,
          hiddenPathSupports: true,
          classicMove:
            'A move animation is inactive while pathTargetId is set and becomes active again after detaching; creating a new move animation while attached is rejected.',
          animationKind:
            'pathProgress; animate percentage values with standard easing or explicit numeric keyframes.',
        },
        textOnPath: {
          fields: [
            'textPathTargetId',
            'textPathAlignment',
            'textPathOffset',
            'textPathDistance',
            'textPathSpacing',
            'textPathReverse',
          ],
          textPathTargetId: 'Stable ID of a supported path object. Set null to detach. Text objects only.',
          textPathAlignment: 'start, center, or end; default center.',
          textPathOffset: 'Percent of path length, wrapping on closed paths; default 0.',
          textPathDistance: 'Composition pixels away from the support; default 0.',
          textPathSpacing:
            'Additional composition pixels between text units; default 0 and must be nonnegative.',
          textPathReverse: 'Boolean that reverses glyph order and orientation; default false.',
          animationKinds: ['textPathOffset', 'textPathDistance', 'textPathSpacing'],
          textProgress: 'Existing textProgress and typewriter effects remain available for character reveal.',
        },
      },
      animatedClips: {
        projectSchemaVersion: 5,
        fileExtension: '.laeclip',
        fileVersion: 1,
        clock:
          'Local time is composition time modulo the positive clip duration; keyframes are not duplicated.',
        tools: [
          'lae_create_clip',
          'lae_get_clip',
          'lae_update_clip',
          'lae_enter_clip',
          'lae_exit_clip',
          'lae_import_clip',
          'lae_export_clip',
        ],
        nestedClips: false,
      },
      personalClipLibrary: {
        independentFromProject: true,
        storage: 'IndexedDB in browsers; local .laeclip files in Electron user storage.',
        tools: [
          'lae_list_clip_library',
          'lae_library_add_composition',
          'lae_library_add_selection',
          'lae_library_insert_clip',
          'lae_library_get_clip',
          'lae_library_edit_clip',
          'lae_library_open_clip_as_composition',
          'lae_library_update_edited_clip',
          'lae_library_save_edited_clip_as_new',
          'lae_library_rename_clip',
          'lae_library_duplicate_clip',
          'lae_library_move_clip',
          'lae_library_delete_clip',
          'lae_library_export_clip',
          'lae_library_create_folder',
          'lae_library_rename_folder',
          'lae_library_move_folder',
          'lae_library_delete_folder',
        ],
      },
      pointAnimationProperties: ['position', 'incomingTangent', 'outgoingTangent'],
      animationValueShapes: {
        move: '[x, y] position keyframes; not available while Follow Path or Text on Path is attached.',
        pathProgress: '[percentage]; unbounded on closed paths, clamped to 0–100 on open paths.',
        zIndex: '[integer]; step interpolation switches exactly at each keyframe time; ease is not accepted.',
        textPathOffset: '[percent of path length]',
        textPathDistance: '[composition pixels]',
        textPathSpacing: '[additional composition pixels between text units]',
      },
      interpolationKinds: ['linear', 'easeIn', 'easeOut', 'easeInOut'],
      batchCommandTypes: [
        'create_object',
        'update_object',
        'delete_object',
        'create_animation',
        'update_animation',
        'delete_animation',
      ],
      implementedOperations: [
        'project and scene inspection',
        'object creation, property updates and deletion',
        'animation creation and listing',
        'timeline seeking',
        'undo and redo',
        'single-frame and contact-sheet previews',
        'atomic object and animation batch with temporary aliases',
        'selection, duplication, grouping, stacking, alignment, and distribution operations',
        'playback control and imported-image resource inventory',
        'geometry inspection and stable-ID point/tangent edits',
        'animated clip creation, inspection, internal editing, duration changes, standalone import/export, and direct composition/selection export',
      ],
      limitations: [
        'MCP image import accepts base64 PNG, JPEG, and restricted SVG data up to 20 MB; project open/save dialogs remain user-driven. PNG sequence export is not exposed through MCP.',
      ],
    }),
);

server.registerTool(
  'lae_get_project',
  {
    description:
      'Read the active project summary, including its stable session ID, dimensions, FPS, duration, and dirty state.',
    inputSchema: z.object({ instanceId: z.string().optional() }),
  },
  async ({ instanceId }) => {
    try {
      return result(await appCommand('project.get', { instanceId }));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_create_project',
  {
    description:
      'Create a new project through LAE’s existing new-project workflow. Unsaved-project protection remains active.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      name: z.string().min(1).max(200).optional(),
      width: z.number().int().min(1).max(8192).optional(),
      height: z.number().int().min(1).max(8192).optional(),
      fps: z.number().int().min(1).max(240).optional(),
      duration: z.number().positive().max(3600).optional(),
      backgroundColor: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .nullable()
        .optional(),
    }),
  },
  async ({ instanceId, expectedRevision, ...settings }) => {
    try {
      return result(await appCommand('project.create', { instanceId, expectedRevision, settings }, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_update_project',
  {
    description:
      'Update the active project name, dimensions, FPS, duration, or background. Composition dimensions are integer pixels; duration is seconds.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      changes: z
        .object({
          name: z.string().min(1).max(200).optional(),
          width: z.number().int().min(1).max(8192).optional(),
          height: z.number().int().min(1).max(8192).optional(),
          fps: z.number().int().min(1).max(240).optional(),
          duration: z.number().positive().max(3600).optional(),
          backgroundColor: z
            .string()
            .regex(/^#[0-9a-fA-F]{6}$/)
            .nullable()
            .optional(),
        })
        .strict(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('project.update', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_open_project',
  {
    description:
      'Open a project using the existing LAE file picker and unsaved-project protection. The tool does not accept a filesystem path.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('project.open', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_save_project',
  {
    description:
      'Save the active project to its previously authorized destination. Returns structured status values for success, destination-required, cancellation, downloads, and write errors. If none exists, returns destination-required without opening or waiting for a file picker. Never accepts arbitrary filesystem paths.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return structuredResult(await appCommand('project.save', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_save_project_as',
  {
    description:
      'Request a new project destination without blocking on a file picker. Returns new-destination-required; the user must choose Save As in LAE, after which a later save uses that authorized destination. No filesystem path is accepted.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return structuredResult(await appCommand('project.save-as', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_load_example_project',
  {
    description:
      'Load the existing localized showcase project through LAE’s normal unsaved-change protection. Does not launch the tutorial.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('project.example', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_create_clip',
  {
    description:
      'Convert an existing group and its descendants into one reusable animated clip. Internal references outside the group are rejected.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      groupId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.create', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_get_clip',
  {
    description:
      'Inspect an animated clip, including its local duration, internal objects, animations, and embedded image resources.',
    inputSchema: z.object({ instanceId: z.string().optional(), clipId: z.string() }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.get', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_update_clip',
  {
    description:
      'Change an animated clip local duration. Duration must remain positive and cannot truncate an internal animation.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
      duration: z.number().positive().max(3600),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.update', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_enter_clip',
  {
    description:
      'Open a clip in the existing editor canvas, layer list, inspector, and timeline. Use the standard object and animation tools to edit its local content.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.enter', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_exit_clip',
  {
    description: 'Return from internal clip editing to its containing composition.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.exit', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_import_clip',
  {
    description:
      'Import and validate a standalone .laeclip using LAE’s authorized file picker. Each import remaps all internal IDs and embeds its resources.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.import', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_export_clip',
  {
    description:
      'Export one animated clip as a self-contained, versioned .laeclip file using LAE’s authorized save picker.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.export', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_export_composition_clip',
  {
    description:
      'Export the entire current composition, with its duration, objects, animations, and image resources, as a self-contained .laeclip using LAE’s save picker.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.export-composition', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_export_selection_clip',
  {
    description:
      'Export selected objects or groups and their required parent transforms and path supports as a self-contained .laeclip. If objectIds is omitted, the current selection is used.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      objectIds: z.array(z.string()).optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clips.export-selection', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_list_clip_library',
  {
    description: 'List personal library folders and animated clips without reading user files directly.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      query: z.string().optional(),
      folderId: z.string().nullable().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.list', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_add_composition',
  {
    description:
      'Copy the current full composition, animations and resources into the personal clip library.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.add-composition', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_add_selection',
  {
    description: 'Copy selected objects, groups, animations and dependencies into the personal clip library.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      objectIds: z.array(z.string()).optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.add-selection', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_insert_clip',
  {
    description:
      'Insert a personal library clip as an independent animated clip object into the current composition.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.insert', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_get_clip',
  {
    description: 'Read metadata and content-derived properties for a personal library clip.',
    inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), clipId: z.string() }),
  },
  async (args) => {
    try { return result(await appCommand('clip-library.properties', args)); }
    catch (error) { return failure(error); }
  },
);

server.registerTool(
  'lae_library_rename_clip',
  {
    description: 'Rename a clip stored in the personal library.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
      name: z.string().min(1).max(200),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.rename', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_duplicate_clip',
  {
    description: 'Create an independent copy of a personal library clip in the same folder.',
    inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), clipId: z.string() }),
  },
  async (args) => {
    try { return result(await appCommand('clip-library.duplicate', args, true)); }
    catch (error) { return failure(error); }
  },
);

server.registerTool(
  'lae_library_move_clip',
  {
    description: 'Move a personal library clip to a folder, or to the library root when folderId is null.',
    inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), clipId: z.string(), folderId: z.string().nullable().optional() }),
  },
  async (args) => {
    try { return result(await appCommand('clip-library.move', args, true)); }
    catch (error) { return failure(error); }
  },
);

server.registerTool(
  'lae_library_delete_clip',
  {
    description: 'Delete a clip and its thumbnail from the personal library.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.delete', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_export_clip',
  {
    description:
      'Export a personal library clip to a .laeclip file using LAE’s existing authorized save flow.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      clipId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.export', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool('lae_library_edit_clip', {
  description: 'Open a personal library clip as an editable composition with an explicit update context. Rejects unsaved current work.',
  inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), clipId: z.string() }),
}, async (args) => {
  try { return result(await appCommand('clip-library.open-edit', args, true)); }
  catch (error) { return failure(error); }
});

server.registerTool('lae_library_open_clip_as_composition', {
  description: 'Open independent editable contents from a library clip as an ordinary composition. Rejects unsaved current work.',
  inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), clipId: z.string() }),
}, async (args) => {
  try { return result(await appCommand('clip-library.open-composition', args, true)); }
  catch (error) { return failure(error); }
});

server.registerTool('lae_library_update_edited_clip', {
  description: 'Explicitly update the currently edited library clip. The active clip revision is checked to prevent overwriting concurrent changes.',
  inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional() }),
}, async (args) => {
  try { return result(await appCommand('clip-library.update-edited', args, true)); }
  catch (error) { return failure(error); }
});

server.registerTool('lae_library_save_edited_clip_as_new', {
  description: 'Save the currently edited clip contents as a separate library item and attach the editing session to the new item.',
  inputSchema: z.object({ instanceId: z.string().optional(), expectedRevision: z.number().int().nonnegative().optional(), name: z.string().min(1).max(200), folderId: z.string().nullable().optional() }),
}, async (args) => {
  try { return result(await appCommand('clip-library.save-edited-as-new', args, true)); }
  catch (error) { return failure(error); }
});

server.registerTool(
  'lae_library_create_folder',
  {
    description: 'Create a personal library folder, optionally nested under another folder.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      name: z.string().min(1).max(200),
      parentId: z.string().nullable().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.folder-create', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_rename_folder',
  {
    description: 'Rename a personal clip library folder.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      folderId: z.string(),
      name: z.string().min(1).max(200),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.folder-rename', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_move_folder',
  {
    description: 'Move a personal clip library folder under another folder or to the library root.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      folderId: z.string(),
      parentId: z.string().nullable(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.folder-move', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_library_delete_folder',
  {
    description: 'Delete a library folder and all clips and subfolders it contains.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      folderId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('clip-library.folder-delete', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_start_video_export',
  {
    description:
      'Start a video export through LAE’s existing export service and file picker. Returns a task ID for progress polling. MOV and MP4 are supported by the current application.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      format: z.enum(['mov', 'mp4']),
      fileName: z.string().min(1).max(200).default('composition'),
      quality: z.enum(['standard', 'high', 'maximum']).default('high'),
      resolution: z.enum(['hd', 'fullHd', 'qhd', 'uhd']).default('fullHd'),
      fps: z.number().int().min(1).max(240).optional(),
      backgroundColor: z
        .string()
        .regex(/^#[0-9a-fA-F]{6}$/)
        .optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('export.start', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_get_export_status',
  {
    description: 'Get the state, progress, and output details for a video export task.',
    inputSchema: z.object({ instanceId: z.string().optional(), taskId: z.string() }),
  },
  async (args) => {
    try {
      return result(await appCommand('export.status', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_cancel_video_export',
  {
    description: 'Cancel an active video export task through the existing LAE export service.',
    inputSchema: z.object({ instanceId: z.string().optional(), taskId: z.string() }),
  },
  async (args) => {
    try {
      return result(await appCommand('export.cancel', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_get_scene',
  {
    description:
      'Read the active scene summary and evaluated objects at the current or requested time. Time is in seconds.',
    inputSchema: z.object({ instanceId: z.string().optional(), time: z.number().nonnegative().optional() }),
  },
  async ({ instanceId, time }) => {
    try {
      return result(await appCommand('scene.get', { instanceId, time }));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_list_objects',
  {
    description: 'List scene objects with stable IDs. Optional parentId and kind filters reduce the result.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      parentId: z.string().nullable().optional(),
      kind: z.enum(objectKinds).optional(),
      offset: z.number().int().nonnegative().default(0),
      limit: z.number().int().min(1).max(500).default(100),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('objects.list', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_get_object',
  {
    description:
      'Read one object by stable ID, including base and evaluated path attachment properties, path support summaries, geometry, and related animations.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      objectId: z.string(),
      time: z.number().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('objects.get', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_create_object',
  {
    description:
      'Create a supported scene object. properties accepts the same documented object fields as lae_update_object, including pathTargetId/pathProgress/pathDirection/pathOrientation and textPathTargetId/textPathAlignment/textPathOffset/textPathDistance/textPathSpacing/textPathReverse. Coordinates and dimensions are composition pixels.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      kind: z.enum(creatableObjectKinds),
      name: z.string().min(1).max(200).optional(),
      properties: objectPropertiesSchema.optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('objects.create', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_update_object',
  {
    description:
      'Update documented base properties by stable ID. Set pathTargetId or textPathTargetId to a compatible path ID to associate/replace, or null to detach; path association settings are validated by LAE. Existing move actions are preserved but inactive while Follow Path is attached. This is one undoable operation.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      objectId: z.string(),
      changes: objectChangesSchema,
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('objects.update', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_delete_object',
  {
    description:
      'Delete an object by stable ID using LAE dependency handling. This is one undoable operation.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      objectId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('objects.delete', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_list_resources',
  {
    description:
      'List image resources embedded in the active project. Resources are identified by their owning object IDs; no file-system paths are returned.',
    inputSchema: z.object({ instanceId: z.string().optional() }),
  },
  async (args) => {
    try {
      return result(await appCommand('resources.list', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_import_image',
  {
    description:
      'Import PNG, JPEG, or SVG image data supplied by the caller into the active project, using LAE’s renderer and embedded-resource model. Supply a base64 data URL, not a local path or remote URL. Maximum encoded payload is 20 MB.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      name: z.string().min(1).max(200),
      data: z.string().min(32).max(20_000_000),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('resources.importImage', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_describe_geometry',
  {
    description:
      'Inspect evaluated geometry by stable object ID, returning point IDs, transformed path length in composition pixels, closed-path status, and composition-space bounds at the requested time.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      objectId: z.string(),
      time: z.number().nonnegative().optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('geometry.describe', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_edit_geometry',
  {
    description:
      'Edit path geometry by stable object, point, and handle IDs using existing editor point-edit operations. Supports point/tangent movement, insertion at segment progress from 0 to 1, deletion with an explicit animation-removal flag, and tangent mode changes.',
    inputSchema: z
      .object({
        instanceId: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        operation: z.enum(['set-point', 'set-tangent', 'insert-point', 'delete-point', 'set-tangent-mode']),
        objectId: z.string(),
        pointId: z.string().optional(),
        x: z.number().optional(),
        y: z.number().optional(),
        handleId: z.string().optional(),
        property: z.enum(['incomingTangent', 'outgoingTangent']).optional(),
        startPointId: z.string().optional(),
        endPointId: z.string().optional(),
        progress: z.number().min(0).max(1).optional(),
        removePointAnimations: z.boolean().default(false),
        mode: z.enum(['symmetric', 'aligned', 'independent']).optional(),
        confirmAnimatedChange: z.boolean().default(false),
      })
      .superRefine((args, context) => {
        if (
          args.operation === 'set-point' &&
          (!args.pointId || (args.x === undefined && args.y === undefined))
        )
          context.addIssue({ code: 'custom', message: 'set-point requires pointId and x or y.' });
        if (
          args.operation === 'set-tangent' &&
          (!args.pointId ||
            !args.handleId ||
            !args.property ||
            (args.x === undefined && args.y === undefined))
        )
          context.addIssue({
            code: 'custom',
            message: 'set-tangent requires pointId, handleId, property, and x or y.',
          });
        if (
          args.operation === 'insert-point' &&
          (!args.startPointId || !args.endPointId || args.progress === undefined)
        )
          context.addIssue({
            code: 'custom',
            message: 'insert-point requires both endpoint IDs and progress.',
          });
        if (['delete-point', 'set-tangent-mode'].includes(args.operation) && !args.pointId)
          context.addIssue({
            code: 'custom',
            message: `${args.operation} requires pointId.`,
          });
        if (args.operation === 'set-tangent-mode' && !args.mode)
          context.addIssue({ code: 'custom', message: 'set-tangent-mode requires mode.' });
      }),
  },
  async (args) => {
    try {
      return result(await appCommand('geometry.operation', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_scene_operation',
  {
    description:
      'Perform a semantic scene operation using existing LAE commands: set selection, duplicate/copy/paste/delete, align/distribute, change stacking, or group/reparent. IDs are stable object IDs; no UI events are simulated.',
    inputSchema: z
      .object({
        instanceId: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        operation: z.enum([
          'select',
          'duplicate',
          'copy',
          'paste',
          'delete',
          'align',
          'distribute',
          'stack',
          'group',
        ]),
        objectIds: z.array(z.string()).max(500).optional(),
        alignment: z.enum(['left', 'centerX', 'right', 'top', 'centerY', 'bottom']).optional(),
        reference: z.enum(['selection', 'composition', 'parent']).optional(),
        axis: z.enum(['horizontal', 'vertical']).optional(),
        direction: z.enum(['front', 'up', 'down', 'back']).optional(),
        groupOperation: z.enum(['create', 'dissolve', 'remove-from-group', 'reparent']).optional(),
        parentId: z.string().optional(),
      })
      .superRefine((value, context) => {
        if (
          ['align', 'distribute', 'stack'].includes(value.operation) &&
          (!value.objectIds || value.objectIds.length === 0)
        )
          context.addIssue({ code: 'custom', message: 'This operation requires objectIds.' });
        if (value.operation === 'align' && !value.alignment)
          context.addIssue({ code: 'custom', message: 'align requires alignment.' });
        if (value.operation === 'distribute' && !value.axis)
          context.addIssue({ code: 'custom', message: 'distribute requires axis.' });
        if (value.operation === 'stack' && !value.direction)
          context.addIssue({ code: 'custom', message: 'stack requires direction.' });
        if (value.operation === 'group' && !value.groupOperation)
          context.addIssue({ code: 'custom', message: 'group requires groupOperation.' });
      }),
  },
  async (args) => {
    try {
      return result(
        await appCommand('scene.operation', args, args.operation !== 'select' && args.operation !== 'copy'),
      );
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_list_animations',
  {
    description:
      'List animations, optionally filtered by object ID or animation kind. Times and durations are in seconds.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      objectId: z.string().optional(),
      kind: z.enum(animationKinds).optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('animations.list', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_create_animation',
  {
    description:
      'Create an animation using LAE validation. pathProgress requires a Follow Path association; textPathOffset/textPathDistance/textPathSpacing require a Text on Path association. Z-index keyframes use exact step interpolation; omit ease. Move uses [x,y] keyframes and is rejected while a path association is active. Times and durations are seconds.',
    inputSchema: createAnimationSchema,
  },
  async (args) => {
    try {
      return result(await appCommand('animations.create', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_create_point_animation',
  {
    description:
      'Create a position or tangent animation for one stable geometry point ID, reusing LAE’s point-animation validation and timeline data.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      objectId: z.string(),
      pointId: z.string(),
      property: z.enum(['position', 'incomingTangent', 'outgoingTangent']),
      handleId: z.string().optional(),
      start: z.number().nonnegative().optional(),
      duration: z.number().positive().optional(),
      keyframes: z
        .array(z.object({ time: z.number().nonnegative(), value: z.tuple([z.number(), z.number()]) }))
        .min(2)
        .max(100)
        .optional(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('animations.createPoint', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_update_animation',
  {
    description:
      'Update timing, lock state, easing, or endpoint values. Z-index always uses exact step interpolation, so changing ease on a zIndex animation is rejected. Use stable animation IDs.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      actionId: z.string(),
      changes: animationChangesSchema,
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('animations.update', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_delete_animation',
  {
    description: 'Delete one unlocked animation by stable ID.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      actionId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('animations.delete', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_update_keyframe',
  {
    description:
      'Move or update one existing animation keyframe by stable IDs. Values are numeric property values; move uses [x, y].',
    inputSchema: z
      .object({
        instanceId: z.string().optional(),
        expectedRevision: z.number().int().nonnegative().optional(),
        actionId: z.string(),
        keyframeId: z.string(),
        time: z.number().nonnegative().optional(),
        value: z.array(z.number()).optional(),
      })
      .refine(
        (value) => value.time !== undefined || value.value !== undefined,
        'At least one keyframe field must be provided.',
      ),
  },
  async (args) => {
    try {
      return result(await appCommand('keyframes.update', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_delete_keyframe',
  {
    description:
      'Delete one keyframe by stable animation and keyframe IDs, preserving the animation’s remaining keyframes.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      actionId: z.string(),
      keyframeId: z.string(),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('keyframes.delete', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_set_time',
  {
    description: 'Move the editor playhead without changing project data or history. Time is in seconds.',
    inputSchema: z.object({ instanceId: z.string().optional(), time: z.number().nonnegative() }),
  },
  async (args) => {
    try {
      return result(await appCommand('timeline.seek', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_set_playback',
  {
    description:
      'Start, pause, or stop playback in the active editor. Stop returns the playhead to zero; state is shared with the visible timeline.',
    inputSchema: z.object({ instanceId: z.string().optional(), state: z.enum(['play', 'pause', 'stop']) }),
  },
  async (args) => {
    try {
      return result(await appCommand('timeline.playback', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_history',
  {
    description:
      'Inspect undo/redo availability or execute one undo or redo operation in the active LAE instance.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      operation: z.enum(['status', 'undo', 'redo']),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('history.' + args.operation, args, args.operation !== 'status'));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_render_frame',
  {
    description:
      'Render one actual composition frame using the LAE PixiJS output renderer. Returns a PNG image without editor overlays. Resolution is capped at 1280×720; time is in seconds.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      time: z.number().nonnegative(),
      maxWidth: z.number().int().min(64).max(1280).default(1280),
      maxHeight: z.number().int().min(64).max(720).default(720),
      preserveTransparency: z.boolean().default(true),
    }),
  },
  async (args) => {
    try {
      return imageResult(await appCommand('render.frame', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_render_contact_sheet',
  {
    description:
      'Render and label up to 16 selected composition times as one PNG contact sheet using the LAE PixiJS output renderer. Time values are seconds.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      times: z.array(z.number().nonnegative()).min(1).max(16),
      maxWidth: z.number().int().min(160).max(1280).default(1280),
      maxHeight: z.number().int().min(120).max(720).default(720),
    }),
  },
  async (args) => {
    try {
      return imageResult(await appCommand('render.contactSheet', args));
    } catch (error) {
      return failure(error);
    }
  },
);

server.registerTool(
  'lae_execute_batch',
  {
    description:
      'Atomically create/update/delete objects and create/update/delete animations in up to 50 ordered commands. Temporary object and animation aliases can be referenced later in the same batch. All changes form one undo action; file operations and exports are not included.',
    inputSchema: z.object({
      instanceId: z.string().optional(),
      expectedRevision: z.number().int().nonnegative().optional(),
      commands: z
        .array(
          z.discriminatedUnion('type', [
            z.object({
              type: z.literal('create_object'),
              alias: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
              kind: z.enum(creatableObjectKinds),
              name: z.string().min(1).max(200).optional(),
              properties: objectPropertiesSchema.optional(),
            }),
            z.object({
              type: z.literal('update_object'),
              object: z.string(),
              changes: objectChangesSchema,
            }),
            z.object({
              type: z.literal('delete_object'),
              object: z.string(),
            }),
            z
              .object({
                type: z.literal('create_animation'),
                alias: z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/),
                object: z.string(),
                kind: z.enum(animationKinds),
                start: z.number().nonnegative().optional(),
                duration: z.number().positive().optional(),
                from: z.array(z.number()).optional(),
                to: z.array(z.number()).optional(),
                ease: z.enum(['linear', 'easeIn', 'easeOut', 'easeInOut']).optional(),
                keyframes: z.array(animationKeyframeSchema).min(2).max(100).optional(),
              })
              .superRefine((command, context) => {
                if (command.kind === 'move' && (command.from || command.to || command.ease)) {
                  context.addIssue({
                    code: 'custom',
                    message:
                      'Move animations use position keyframes and do not accept from, to, or easing values.',
                  });
                }
                if (command.kind === 'zIndex' && command.ease) {
                  context.addIssue({
                    code: 'custom',
                    message: 'Z-index keyframes always use step interpolation; omit ease.',
                  });
                }
                if (command.kind === 'zIndex') {
                  for (const [field, values] of [
                    ['from', command.from],
                    ['to', command.to],
                  ] as const) {
                    if (values?.length && (values.length !== 1 || !Number.isInteger(values[0]))) {
                      context.addIssue({
                        code: 'custom',
                        path: [field],
                        message: 'Z-index values require one integer.',
                      });
                    }
                  }
                  for (const [index, frame] of (command.keyframes ?? []).entries()) {
                    if (frame.value.length !== 1 || !Number.isInteger(frame.value[0])) {
                      context.addIssue({
                        code: 'custom',
                        path: ['keyframes', index, 'value'],
                        message: 'Z-index keyframes require one integer value.',
                      });
                    }
                  }
                }
              }),
            z.object({
              type: z.literal('update_animation'),
              animation: z.string(),
              changes: animationChangesSchema,
            }),
            z.object({
              type: z.literal('delete_animation'),
              animation: z.string(),
            }),
          ]),
        )
        .min(1)
        .max(50),
    }),
  },
  async (args) => {
    try {
      return result(await appCommand('batch.execute', args, true));
    } catch (error) {
      return failure(error);
    }
  },
);

const docs = `Light After Effect MCP guide\n\nCoordinates: composition pixels, origin top-left, positive y downward. Time: seconds. Rotation: cumulative degrees.\n\nWorkflow: inspect status and project; list objects; create or update; create animations; inspect evaluated state; undo/redo if needed; save with lae_save_project after the user has authorized a destination in LAE. If no destination exists, the save tool returns destination-required immediately. lae_save_project_as requests a new destination; the user must choose Save As in LAE before a later MCP save can use it. Browser-only downloads are reported as requested, not as verified writes.\n\nWrites require LAE MCP access enabled in Preferences and read/write mode. No file paths or shell commands are accepted by this server.\n`;
server.registerTool(
  'lae_get_guide',
  {
    description:
      'Return the concise MCP workflow and security guide for clients that do not support MCP resources.',
    inputSchema: z.object({}),
  },
  async () => result({ guide: docs }),
);
server.registerResource(
  'lae://guide',
  'LAE MCP guide',
  { mimeType: 'text/markdown', description: 'Units, permissions, and a concise recommended workflow.' },
  async () => ({
    contents: [{ uri: 'lae://guide', mimeType: 'text/markdown', text: docs }],
  }),
);

await bridge.start();
const transport = new StdioServerTransport();
await server.connect(transport);
process.stderr.write(
  `Light After Effect MCP server ${VERSION} ready on loopback bridge port ${bridge.port}.\n`,
);

const shutdown = async () => {
  await bridge.close();
  await server.close();
};
process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
