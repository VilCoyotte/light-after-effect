# Architecture

## MCP access

`mcp/server.mts` is an official TypeScript MCP SDK stdio server. `mcp/transport/local-app-bridge.mts` authenticates a loopback-only command queue; the Angular `McpBridgeClient` polls it and `McpControlService` adapts typed requests to the active editor's canonical project and existing editor commands. Project revisions and history transaction checks reject stale or conflicting writes. Rendering asks the existing PixiJS output renderer for frames. MCP coverage and limitations are tracked in `docs/mcp-coverage.md`; this is intentionally a live-editor bridge and does not maintain a second project model or evaluator.

## Showcase and interactive tutorial

`src/app/core/models/demo-project.ts` builds the planetary showcase from one shared object/action definition and localized copy for English, French, and Spanish. Technical object/action IDs and animation geometry stay identical across variants. The scene uses local native shapes and an embedded original SVG data URL.

`src/app/features/tutorial/tutorial.service.ts` owns a declarative 12-chapter, 36-step path and progression signals. `tutorial-overlay.component.*` renders welcome, progress, target highlight, navigation and conclusion as UI-only elements. Stable `data-tutorial-target` attributes identify UI targets; guided validation is recorded by the editor only after the associated model operation succeeds. Demonstrations call the editor selection/render/time commands and can be replayed.

The feature matrix is maintained in `docs/TUTORIAL_COVERAGE.md`.

Starting the tutorial snapshots the current project, selection, time, dirty flag and undo/redo stacks, then opens a fresh localized showcase copy. Quitting restores that snapshot and the history stacks. Keeping the demonstration discards only this in-memory return snapshot, leaving the editable demo open. The startup welcome preference is stored in local storage, separate from project JSON. To add a chapter, extend the shared chapter/action definitions and all three `tutorial` locale dictionaries, then keep target IDs and model action validation aligned with the editor operation.

## Source tree

- `src/app/core/models/` defines the JSON project schema and built-in demonstration scene. These files have no Angular or PixiJS dependency.
- `src/app/core/services/` owns project file operations, deterministic video frame scheduling, output dimensions and the typed contract for the Electron preload bridge.
- `src/app/engine/animation/animation-evaluator.ts` computes the scene at an absolute time. Actions apply in project order; later actions override the same property. Evaluating a frame never mutates base object data.
- `src/app/engine/rendering/pixi-scene-renderer.ts` preloads image textures and fonts, reuses PixiJS display objects, performs scene hit testing and selection overlays, and renders isolated export frames using the shared evaluator.
- `src/app/engine/rendering/shape-drawing.ts` owns click-by-click vector construction state, Shift constraints, cancellation, and geometry bounds. The editor commits completed geometry as project objects; PixiJS keeps its temporary preview in a separate overlay.
- `src/app/features/editor/` coordinates project state, file actions, playback, and the canvas interaction.
- `src/app/features/layers/`, `inspector/`, and `timeline/` each contain a focused Angular component with separate TypeScript and template files.
- `src/app/features/clips/` presents the personal clip library. `ClipLibraryService` owns its independent content, folder and thumbnail operations; browser data uses IndexedDB, while Electron delegates storage to a narrow preload API and a main-process file store rooted in the user's library folder. Library clips use the existing versioned `.laeclip` representation and isolated Pixi frame renderer for cached thumbnails and hover previews.

A library clip can be reconstructed as a normal editable project by cloning its objects and actions and reversing the clip export's composition-center offset on root positions and root `move` keyframes. Its stored dimensions, duration, and optional FPS are retained. `.laeclip` version 1 files created before FPS was stored use the project default of 30 FPS. Editing a library clip is a separate working project with an `updatedAt` revision check; its source changes only through an explicit update or save-as-new operation. Existing embedded clip instances remain independent snapshots.
- `src/styles/` contains the shared editor presentation; editor-specific host styling is in the editor component SCSS.
- `electron/main/` boots the desktop window, `electron/preload/` exposes a narrow typed IPC surface, and `electron/services/video-export.cjs` streams one RGBA frame at a time to FFmpeg with pipe backpressure. FFprobe verifies the completed temporary file before it atomically replaces the selected destination.
- `scripts/test-model.sh` compiles focused TypeScript tests to the system temporary directory and also runs real FFmpeg/FFprobe integration checks against generated MOV/MP4 files.

## Data flow

The project model is the source of truth. The editor sends a project and time to the animation evaluator; the renderer draws the returned state. The layer, inspector, and timeline components emit user actions to the editor. The timeline uses `OnPush`; the editor explicitly refreshes it for mutable project updates and sends playback time to it once per animation frame, without global Angular change detection each frame.

## Group hierarchy

Project schema version 5 adds reusable animated clip content to group objects. A clip stores its own composition dimensions, positive local duration, objects, and actions; nested clips are rejected. At evaluation time its local clock wraps with modulo duration, and evaluated members are composed through the outer group transform without mutating project data or duplicating keyframes. Versions 1 through 4 remain accepted. Groups remain scene objects, and `SceneObject.parentId` remains the only parent/child relation; member order comes from `Project.objects`.

Objects keep local transforms and animation data. `evaluateScene(project, time)` evaluates each object's own actions first, then composes parent group transforms recursively into a separate world-state result. Translation uses the parent pivot, rotation and scale compose along the hierarchy, opacity multiplies, and visibility/lifetime is intersected with ancestors. The evaluator does not mutate base objects, and the same evaluated scene feeds preview and export. Group records themselves are not drawn as content; the editor renderer uses descendant bounds for group selection and manipulation.

Sibling stacking is evaluated within each immediate parent, so a descendant cannot escape its group's position in the parent stack. The optional integer `zIndex` field and its stepped keyframed action control this order; legacy projects initialize it from their existing sibling order to preserve appearance. `stackOrder` is a stable tie breaker for equal Z values. The PixiJS renderer keeps scene objects in a persistent layer and reconciles child order only when the evaluated order changes.

Grouping recenters selected siblings into a neutral group and shifts each member's base position and position keyframes into the new local frame. Grouping is blocked across parent levels or non-contiguous siblings because the flat order cannot represent those selections without changing draw order. Dragging a sibling into a group is currently allowed only when the target's transform and inherited properties are neutral and no ancestor relationship changes; unsupported conversions are rejected instead of silently changing effective animation or appearance. Dissociation is blocked for animated groups and for group properties that cannot be transferred exactly.

Position animation is represented by a generic `AnimationKeyframe<TValue>` data shape, currently instantiated with an `[x, y]` tuple. The evaluator sorts and linearly interpolates those frames at absolute project time. Keyframe edits are routed through the editor so scene dragging, inspector edits, timeline edits, lock checks, and undo/redo share the same project data. Rotation, scale, fade, and stroke progress use the same keyframed tween representation.

Image files are decoded and their PixiJS textures loaded before the image object is inserted into the project. This keeps asynchronous resource errors visible and lets the layer list and renderer update together. Canvas objects are retained by project object ID and updated from evaluated state. Selection graphics are rendered in a separate overlay and excluded from export frames.

Vector objects persist their path points and fill/stroke settings in the project model. Closed shapes use fill and optional stroke; lines, arrows and polylines use the stroke settings. Point animation actions target stable geometry point IDs and are evaluated by the same deterministic animation evaluator for every vector path. Drawing previews are transient PixiJS graphics and are not added to project state or exported frames.

Stroke progress is stored as a bounded percentage and direction on supported vector objects. Its optional keyframed `stroke` action uses the ordinary timeline, lock, conflict, and history paths. The renderer measures the evaluated local path by cumulative segment length, then clips its prefix to that distance. Cubic Bezier paths use 96 deterministic samples per segment; ellipses use a 256-point perimeter approximation, while straight and polygonal paths use their exact segments. Closed paths start at their first vertex in either direction. A full-progress path keeps the existing full-path renderer; fill remains independent of outline progress. Lengths are recomputed for partial rendering instead of cached because the renderer receives freshly evaluated geometry and no measured benefit supports a more complex cache.

Follow-path associations are stored as a stable `pathTargetId` on any scene object, alongside cumulative `pathProgress`, direction, and orientation settings. The animation evaluator samples the complete evaluated support geometry in composition space, including its group transforms; support visibility and stroke-reveal progress do not affect that geometry. Open paths clamp progress to their ends, while closed paths apply modulo only when sampling the position, preserving full turns in saved keyframes. A bounded per-support sampler cache reuses cumulative segment lengths while its transformed geometry signature is unchanged. Position actions remain stored but are skipped while a path association is active. Selection overlays are editor-stage graphics and are not added to isolated export stages.

Custom polygons reuse the same point list and point animation actions as polylines and triangles. Their closing edge is derived between the last and first points. PixiJS 8.6.6 does not expose a fill-rule option for ordinary `Graphics.fill()` paths; its polygon tessellation therefore does not promise even-odd behavior for self-intersections. The editor keeps these geometries editable and sends the same path through preview and export rendering, but the exact filled regions of self-intersecting polygons follow PixiJS's default tessellation and can differ from a formal even-odd fill.

Composition background color is project data; a missing field migrates to transparent to preserve legacy appearance. The checkerboard remains an editor-only style. Video frame sessions have their own PixiJS application and canvas, share the deterministic scene evaluator, and release their resources after export. They emit unpremultiplied RGBA pixels one frame at a time. Electron pipes each frame to FFmpeg; the MOV path uses QTRLE/ARGB, while MP4 composites transparency onto the user-selected color before H.264/YUV420P encoding. Frame count is `ceil(duration × FPS)` and sampled timestamps are `index / FPS`, so the terminal duration itself is excluded.

## Object pivots

Objects default to a local pivot at `(50%, 50%)`; projects without pivot fields keep this behavior. The optional `pivotX` and `pivotY` fields are percentages of the unscaled local width and height. `x` and `y` remain the world position of the pivot, while `pivotOffsetX` and `pivotOffsetY` store a composition-space correction applied after animation evaluation.

When a pivot changes, the editor computes the local pivot displacement, applies the object's effective scale and rotation at the current playhead time, then adds that transformed displacement to the stored correction. This keeps the rendered geometry fixed at the edit time without changing animation IDs, keyframes, timing, easing, or lock state. Position actions still evaluate `x` and `y`; the pivot correction is preserved on the object state and added by PixiJS after evaluation, so a move keyframe cannot overwrite it. At other times, animated rotation, scale, and position use the same stored pivot and correction. Preview and export share the same evaluator and PixiJS transform setup.

Pivot editing is one history transaction. The editor snapshots the project when entering the mode, commits the final pivot correction once, or restores that snapshot on Escape. New and legacy objects are treated as centered and locked until the user enters pivot edit mode.

Project file operations pass through the typed preload bridge in desktop mode. Imported images remain embedded as data URLs in this prototype’s JSON format; loaded project files are checked against the supported version and model shape before use. Timeline action blocks use per-object lanes so simultaneous actions remain independently visible and editable. A drag or resize is committed as one undoable history operation.

Version 1 projects migrate movement `from/to` values to two linear position keyframes and default the movement lock to false. The old movement easing is discarded; legacy motion now follows linear interpolation, and time before the first migrated keyframe holds that first keyframe value.
