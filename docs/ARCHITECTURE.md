# Architecture

## Source tree

- `src/app/core/models/` defines the JSON project schema and built-in demonstration scene. These files have no Angular or PixiJS dependency.
- `src/app/core/services/` owns project file operations and the typed contract for the Electron preload bridge.
- `src/app/engine/animation/animation-evaluator.ts` computes the scene at an absolute time. Actions apply in project order; later actions override the same property. Evaluating a frame never mutates base object data.
- `src/app/engine/rendering/pixi-scene-renderer.ts` preloads image textures, reuses PixiJS display objects, performs scene hit testing and selection overlays, and renders export frames at composition resolution.
- `src/app/features/editor/` coordinates project state, file actions, playback, and the canvas interaction.
- `src/app/features/layers/`, `inspector/`, and `timeline/` each contain a focused Angular component with separate TypeScript and template files.
- `src/styles/` contains the shared editor presentation; editor-specific host styling is in the editor component SCSS.
- `electron/main/` boots the desktop window, `electron/preload/` exposes approved calls, and `electron/services/` handles file dialogs and FFmpeg detection.
- `scripts/test-model.sh` compiles the focused TypeScript tests to the operating system temporary directory and runs them with Node’s built-in test runner.

## Data flow

The project model is the source of truth. The editor sends a project and time to the animation evaluator; the renderer draws the returned state. The layer, inspector, and timeline components emit user actions to the editor. The timeline uses `OnPush`; the editor explicitly refreshes it for mutable project updates and sends playback time to it once per animation frame, without global Angular change detection each frame.

Position animation is represented by a generic `AnimationKeyframe<TValue>` data shape, currently instantiated with an `[x, y]` tuple. The evaluator sorts and linearly interpolates those frames at absolute project time. Keyframe edits are routed through the editor so scene dragging, inspector edits, timeline edits, lock checks, and undo/redo share the same project data. Other animation kinds retain their existing from/to tween representation.

Image files are decoded and their PixiJS textures loaded before the image object is inserted into the project. This keeps asynchronous resource errors visible and lets the layer list and renderer update together. Canvas objects are retained by project object ID and updated from evaluated state. Selection graphics are rendered in a separate overlay and excluded from export frames.

Project file operations pass through the typed preload bridge in desktop mode. Imported images remain embedded as data URLs in this prototype’s JSON format; loaded project files are checked against the supported version and model shape before use. Timeline action blocks use per-object lanes so simultaneous actions remain independently visible and editable. A drag or resize is committed as one undoable history operation.

Version 1 projects migrate movement `from/to` values to two linear position keyframes and default the movement lock to false. The old movement easing is discarded; legacy motion now follows linear interpolation, and time before the first migrated keyframe holds that first keyframe value.
