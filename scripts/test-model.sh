#!/usr/bin/env bash
set -euo pipefail
TEMP_OUTPUT="$(mktemp -d "${TMPDIR:-/tmp}/light-after-effect-tests.XXXXXX")"
trap 'rm -rf "$TEMP_OUTPUT"' EXIT
./node_modules/.bin/tsc \
  src/app/engine/animation/animation-evaluator.test.ts \
  src/app/engine/animation/path-geometry.test.ts \
  src/app/engine/rendering/pivot-transform.test.ts \
  src/app/engine/rendering/shape-drawing.test.ts \
  src/app/engine/rendering/stroke-geometry.test.ts \
  src/app/engine/rendering/text-unit-layout.test.ts \
  src/app/core/services/video-export-settings.test.ts \
  src/app/core/models/project-migration.test.ts \
  src/app/core/models/animated-clip.test.ts \
  src/app/core/models/demo-project.test.ts \
  src/app/core/services/language-resolution.test.ts \
  src/app/core/services/performance-diagnostics.test.ts \
  --target ES2022 \
  --module commonjs \
  --moduleResolution node \
  --esModuleInterop \
  --skipLibCheck \
  --outDir "$TEMP_OUTPUT"
node --test \
  "$TEMP_OUTPUT/engine/animation/animation-evaluator.test.js" \
  "$TEMP_OUTPUT/engine/animation/path-geometry.test.js" \
  "$TEMP_OUTPUT/engine/rendering/pivot-transform.test.js" \
  "$TEMP_OUTPUT/engine/rendering/shape-drawing.test.js" \
  "$TEMP_OUTPUT/engine/rendering/stroke-geometry.test.js" \
  "$TEMP_OUTPUT/engine/rendering/text-unit-layout.test.js" \
  "$TEMP_OUTPUT/core/services/video-export-settings.test.js" \
  "$TEMP_OUTPUT/core/models/project-migration.test.js" \
  "$TEMP_OUTPUT/core/models/animated-clip.test.js" \
  "$TEMP_OUTPUT/core/models/demo-project.test.js" \
  "$TEMP_OUTPUT/core/services/language-resolution.test.js" \
  "$TEMP_OUTPUT/core/services/performance-diagnostics.test.js" \
  electron/services/video-export.test.cjs
node --test electron/services/clip-library-store.test.cjs
