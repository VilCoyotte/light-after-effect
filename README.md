# Light After Effect

A local 2D animation prototype for Linux. The versioned JSON project is the source of truth; PixiJS renders the scene, and Electron provides native file dialogs. The original specification is kept in the project root.

## Requirements

- Node.js 20.19+ and npm
- FFmpeg and FFprobe with QTRLE and libx264 encoders (`sudo apt install ffmpeg` on Linux Mint)
- A graphical environment compatible with Electron

## Install and run

```bash
npm install
npm run electron
```

To run the Angular application, use `npm start` and open the local address it displays. This command starts the Angular interface and the local FFmpeg service required for video export. MOV preserves the composition's alpha channel; MP4 uses the selected background.

## Checks and code quality

```bash
npm test
npm run test:regression
npm run lint
npm run format:check
npm run build
```

Engine tests are compiled to the system temporary directory and run with `node --test`. `npm run test:regression` also runs end-to-end browser interactions in Chromium; set `CHROMIUM_PATH` if the browser is not installed at `/usr/bin/chromium`.

## Available features

- Configurable compositions (dimensions, frame rate, duration) with a transparency checkerboard.
- Blank project creation and click-based drawing of rectangles, ellipses, triangles, custom polygons, polylines, horizontal, vertical and free lines, and arrows. Shapes support fills and solid, dashed, or dotted strokes. Vertices of lines, arrows, polylines, polygons, and triangles can be edited; vertex animations are independent. Text and PNG/JPEG/SVG images are supported, with images embedded in the JSON project.
- Layers with synchronized selection, visibility, locking, ordering, duplication, deletion, and undo/redo history.
- Direct scene selection, movement, handle-based resizing, mouse rotation, and proportion locking with Shift.
- Property editing in the inspector, including content, font, color, position, dimensions, scale, rotation, and opacity.
- A custom pivot, set as percentages and moved with the mouse or inspector, with visual compensation and undo/redo history.
- Move, rotate, scale, opacity, bounce, pulse, shake, and typewriter actions with linear and easing interpolation.
- Progressive drawing and erasing for vector outlines, with normal or reverse direction and keyframed timeline animation; closed-shape fills remain independent.
- Movable and resizable animation blocks in the timeline.
- The localized 30-second planetary-system showcase, with a 1920 × 1080 composition at 30 FPS, grouped planets, vector geometry, embedded original SVG artwork, and time-based text, stroke, transform, and lifetime animations.
- An interactive onboarding flow with 12 chapters, automatically replayable editor demonstrations, guided actions, and a Help menu entry. The onboarding works offline, can be hidden at startup, and uses an isolated demo copy so quitting restores the previous project and undo/redo history.
- JSON project opening and saving with data validation.
- Transparent PNG sequence export at composition resolution in desktop mode.
- Video export from Angular using local FFmpeg: MOV/QTRLE with an alpha channel and MP4/H.264, with progress, cancellation, and download.
- A transparent or colored composition background, independent of the editing checkerboard.

## Known limitations

- In browser mode, PNG sequence export downloads only the first frame.
- Angular video export requires FFmpeg with the QTRLE encoder for MOV and libx264 for MP4.
- Export has not yet been manually verified in Kdenlive 23.08.5 or in a real Linux Electron session.
- When the duration is not an exact multiple of the frame interval, export produces a partial final frame. The frame count is `ceil(duration × FPS)`, and rendered times remain strictly less than the duration.

## Interface languages

The interface is available in English, French, and Spanish. On first launch it follows the operating system language when supported and otherwise uses English. Use the language selector in the top toolbar, or the Electron **Language** menu, to choose Automatic, Français, English, or Español. The choice is stored as a local application preference and is not written into project files. All translation resources are bundled locally, so language switching works offline.

Check locale keys and interpolation parameters with `npm run test:translations`.

## MCP server

LAE includes a local stdio MCP server for clients such as Codex. Start the editor, enable MCP under **Help → MCP**, copy its token, then run `npm run build:mcp` and configure the MCP client using the steps in [docs/MCP.md](docs/MCP.md). The editor must remain open while commands that read or change its project run. Read-only access is the default. The current tool surface and uncovered editor features are listed in [docs/mcp-coverage.md](docs/mcp-coverage.md); this increment still has documented feature-coverage gaps.

Run the MCP transport and live-editor checks with `npm run test:mcp` (requires Chromium and local loopback listeners). Run the existing application regression suite with `npm run test:regression`.

The welcome panel appears on first use and offers the tutorial or free exploration of the showcase. The tutorial is always available from **Help → Interactive tutorial**. Its startup prompt preference is local to the application; changing UI language does not rewrite text in a project that is already open.
