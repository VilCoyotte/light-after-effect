# Preview performance audit

## Scope and status

Increment 12.1 established the measurement path. Increment 12.2a optimizes Angular timeline updates only; animation evaluation, Pixi rendering, object culling, export, and the showcase project remain unchanged. Headless Chromium measurements are recorded below; they are not target-workstation Electron or visible-browser results.

## Confirmed execution path

1. `EditorComponent.loopFrame()` schedules one recursive `requestAnimationFrame` callback outside Angular. The callback runs continuously, including while paused; playback work only runs when `playing` is true.
2. During playback, elapsed time is derived from the callback timestamp. The simulation delta is capped at 100 ms. When a looping project reaches its duration, time is set to exactly zero, so any overshoot is discarded. Under a long stall this can make composition time advance more slowly than wall time. The measured render interval now uses the uncapped callback gap; this records the stall without changing playback behavior.
3. Each playback callback calls `EditorComponent.render()`, which calls `PixiSceneRenderer.render()`. The latter calls `evaluateScene()` once, rebuilds the scene result, synchronizes visible Pixi display objects and the hierarchy, redraws editor overlays, then calls `app.renderer.render(stage)` explicitly.
4. After the Pixi call, `TimelinePanelComponent.syncPlaybackState()` assigns time/play state/keyframe state and calls that component's `ChangeDetectorRef.detectChanges()`. This is a targeted timeline check; the loop is outside Angular. The diagnostic phase measures this method alone, not all Angular computations or all DOM work.

PixiJS 8.23.0's Application ticker plugin defaults to `autoStart: true` and registers `Application.render` on the ticker. `PixiSceneRenderer.initialize()` does not override `autoStart` or disable that callback. The editor also explicitly calls `app.renderer.render()` from its playback path. Therefore two render invocation paths are present in the implementation. This is code-confirmed; the ticker callback count is instrumented, but the diagnostic panel does not claim that every callback produced a physically displayed frame or quantify GPU work. No rendering-path change is included in this audit.

`evaluateScene()` maps project objects to new evaluated states, copies geometry point/tangent records, filters and sorts actions per object, walks actions and keyframes, evaluates lifetime/visibility, builds hierarchy maps, and recursively resolves group transforms. These are confirmed implementation behaviors, not proof that any one of them is the measured bottleneck.

`PixiSceneRenderer.render()` reuses `DisplayRecord`s for existing object IDs and removes records for deleted objects. It clears and rebuilds the root container hierarchy for each render. Each visible vector record calls `drawVectorShape()`, which clears and rebuilds its Pixi `Graphics` geometry on each render, including when its only animation is a transform. Text display records are reused; text/style cache updates are conditional, while text-unit synchronization is entered each render. Invisible evaluated objects are skipped by the Pixi synchronization loop; they still participate in `evaluateScene()`. Their descendants are evaluated and parent visibility is propagated before that loop.

The export path uses separate frame rendering and is not measured by this preview instrumentation. The fact that a previously exported video was smoother does not by itself identify a preview bottleneck.

## Instrumentation

The panel is opened from the **Help** menu in both Angular and Electron, alongside the tutorial and showcase project. It is absent from **View**. The panel is closed and collection is disabled by default. Collection starts only after **Start measurement**; the timing code is gated off while stopped. Playback samples are kept in a fixed 900-entry typed-array ring. UI refresh is every 500 ms, not per playback frame. There is no per-frame console logging or GPU synchronization.

Measured directly:

- Uncapped interval between explicit playback-render calls, count of explicit playback renders, and count of Editor `requestAnimationFrame` callbacks during a measurement.
- Mean, median, p95 and maximum interval over the most recent 900 samples, plus cumulative intervals longer than the composition's per-frame budget.
- CPU duration of `evaluateScene()`, renderer synchronization (exclusive of evaluation and the separately measured overlay block), per-visible-vector update time, per-visible-text update time, overlay time, synchronous CPU duration of `renderer.render()`, and the targeted `syncPlaybackState()` duration.
- Project object, visible object, action-target object and group counts; display records created/destroyed; vector geometry redraw calls; and root hierarchy add/remove operations.
- JavaScript heap at measurement start/current when `performance.memory` is exposed. The browser does not expose GC pause attribution through this API.
- Pixi ticker callback count during the active measurement.

Important measurement boundaries:

- Geometry/text durations are per-kind synchronization totals and are included in the broader synchronization duration. Do not add these phases together as if they were exclusive.
- Render CPU duration is synchronous JavaScript submission time. It is not GPU execution time or display presentation time.
- “Estimated skipped composition frames” compares evaluated composition-time frame indices. It is an estimate; loop wrap, frame display/compositor behavior, and the 100 ms playback delta cap prevent it from being a physical presentation count.
- Pixi display-record counts are available. Internal GPU texture allocation, Pixi internal object allocation, exact text raster/texture upload counts, Angular global cycle counts, DOM reconstruction counts, GPU time, and GC pauses are not isolated by the current architecture and are not fabricated.
- `performance.memory` is Chromium-specific/nonstandard. `null` means unavailable. A before/current difference is not a leak proof.
- Electron GPU feature status and basic GPU device/driver data are obtained through a narrow preload IPC request. Electron can enumerate multiple devices; this alone does not identify which device drove this window. In web Chromium, renderer backend is reported by Pixi but GPU identity/driver is unavailable. No GPU flags or security settings are changed.

## Reproducible reference procedure

Use the unmodified “Journey Through a Planetary System” showcase project.

For a repeatable Chromium development run, execute `npm run benchmark:preview` (at least three measured full passes after one warm-up). It starts a temporary Angular server and isolated Chromium profile, uses the unchanged localized English showcase, sets Fit composition, plays from start to finish, and prints JSON to stdout. It then performs a separate CPU-profiler pass and reports sampled leaf-function attribution (not self-time). Set `CHROMIUM_PATH` to choose another Chromium binary. `PERFORMANCE_RUNS` can increase the number of measured passes; values below three are raised to three. This headless development run is a repeatable diagnostic, not a substitute for the target user's desktop build/GPU run.

1. Start the intended build mode (`npm start` for development Chromium, or `npm run electron` for the desktop build). Record build mode separately. For Chromium, `npm run benchmark:preview` automates the warm-up and three full measured runs.
2. Keep the same display/window dimensions, composition zoom, OS power mode, language, selection, grid/guides, tutorial state and application background load for every run. Close the tutorial. Do not change the showcase content.
3. Open **Performance diagnostics**. Set the playhead to 0 and use **Fit composition**. Start playback and complete one full composition as warm-up. Do not include this pass.
4. Set the playhead back to 0, click **Start measurement**, play through one complete duration, then click **Stop measurement**. Copy and save the report externally. Repeat this measured pass at least three times, resetting before each run.
5. For per-sequence comparison, repeat separate measurements over the same sequence boundaries: introduction, orbit emergence, planet motion, annotation appearance, supplemental diagram, and conclusion. Compare only runs where other conditions match.
6. Repeat in Chromium and Electron on the target workstation if both are available. In either app, open **Help → Performance diagnostics**, start measurement, play the unchanged showcase through one full pass, stop, and copy the report. Record its backend, DPR, buffer size, Electron feature status, and device list. Do not infer the selected GPU from a list of multiple devices. Electron may report numeric PCI vendor/device IDs without descriptive names or a driver version; those unavailable values remain unavailable.
7. For panel-overhead comparison, run one pass with diagnostics stopped/closed and one with collection active, keeping all other settings equal. The stopped panel does not collect frame timings; compare cautiously because the active-measurement path itself adds clocks and counters.

Current environment inspection during implementation found Linux Mint, Chromium 159, an Intel UHD 630 and NVIDIA GTX 1050 Mobile enumerated by PCI, and an unavailable `nvidia-smi` connection to the NVIDIA driver. This does **not** establish which GPU Chromium/Electron used. Automated Chromium regression tests explicitly launch with `--disable-gpu`, so they are not valid acceleration benchmarks. No production/Electron reference timings or three-run target-workstation results are claimed by this report.

### Collected headless Chromium results

`npm run benchmark:preview` completed one warm-up and three full measured runs with unchanged demo content (1920×1080, 30 fps, 30 s). Runtime: Chromium 159, Angular development server, headless window requested at 1280×900, Pixi backend `Canvas`, canvas backing buffer 752×347, fit zoom 32.13%. These results describe this headless environment only; they do not represent the user's visible Chromium window, Electron, or either physical GPU.

| Run | Measured seconds | Explicit preview renders | Measured FPS | Mean interval | p95 interval | Max interval | Over budget | Estimated skipped composition frames |
| --- | ---------------: | -----------------------: | -----------: | ------------: | -----------: | -----------: | ----------: | -----------------------------------: |
| 1   |            32.03 |                      302 |         9.43 |     105.46 ms |    116.70 ms |    150.00 ms |   302 / 302 |                                  596 |
| 2   |            31.84 |                      302 |         9.48 |     104.80 ms |    116.70 ms |    133.40 ms |   302 / 302 |                                  596 |
| 3   |            31.83 |                      302 |         9.49 |     104.80 ms |    116.70 ms |    150.00 ms |   302 / 302 |                                  596 |

| Mean phase / count                                                           |     Run 1 |     Run 2 |     Run 3 |
| ---------------------------------------------------------------------------- | --------: | --------: | --------: |
| Scene evaluation                                                             |  0.293 ms |  0.297 ms |  0.285 ms |
| Renderer synchronization, excluding separately timed evaluation and overlays |  0.659 ms |  0.678 ms |  0.648 ms |
| Vector display updates (included in synchronization)                         |  0.518 ms |  0.543 ms |  0.522 ms |
| Text display updates (included in synchronization)                           |  0.021 ms |  0.023 ms |  0.020 ms |
| Pixi explicit render CPU submission                                          |  0.346 ms |  0.317 ms |  0.336 ms |
| Editor overlays                                                              |  0.102 ms |  0.086 ms |  0.076 ms |
| Timeline targeted Angular sync                                               |  41.25 ms |  41.06 ms |  41.13 ms |
| Average visible objects / 57 total                                           |     45.22 |     45.22 |     45.21 |
| Vector geometry redraw calls per explicit playback render                    |     41.26 |     41.26 |     41.26 |
| Pixi ticker callbacks / Editor rAF callbacks                                 | 305 / 305 | 305 / 305 | 304 / 304 |

In this environment, all sampled render intervals exceed the 33.33 ms budget. The timeline's targeted `detectChanges()` call is the largest phase measured in this run and exceeds that budget by itself. That is a strong profiling lead for the next increment, not a proof of which template binding or DOM operation consumes the time. The measured evaluator, renderer synchronization and CPU submission phases are much smaller here. Each explicit render rebuilds roughly 41 visible vector geometries. No display records were created or destroyed during these runs. The equal ticker and rAF callback counts, together with Pixi's default ticker render registration and the explicit render call, confirm two active render invocation paths in this playback run; the number of frames actually presented remains unavailable.

The JS heap values fluctuated between runs (including decreases), so these three readings do not establish a leak or identify garbage-collection activity. No GPU acceleration conclusion is possible from this `Canvas` backend. No isolated static/transform/geometry/text benchmark scenes and no panel-on versus panel-off comparison were run in this increment.

The separate Chromium CPU-profile pass sampled 31 s of a full showcase playback. Its largest sampled leaf attributions were `get timeAxisWidth` 12,396 ms, `formatTick` 4,636 ms, `(program)` 3,110 ms, `TimelinePanelComponent_…_Template` 627 ms, `setAttribute` 454 ms, `get timelineTimeExtent` 443 ms, `insertBefore` 390 ms, and native garbage-collector samples 447 ms. These are sample attribution weights from a separate profiled pass, not exact function self-time, total exclusive duration, or GC pause duration. The profile points to repeated timeline template/getter/formatting and DOM update work for inspection. The causes were confirmed in code: playback called `detectChanges()` on the complete timeline template each frame; getters then rebuilt rows/ticks and rescanned project data, read layout width repeatedly, and constructed an `Intl.NumberFormat` for each formatting call.

## Increment 12.2a — Angular timeline results

The user supplied a separate visible-browser reference of 5.74 FPS, 169.33 ms mean frame interval, and 69.049 ms Angular timeline synchronization. Those measurements are not mixed with the headless results below because the machines/builds differ; no post-change report from that workstation is available yet.

For an in-environment comparison, the same Chromium 159 headless development benchmark, unchanged 1920×1080/30 fps showcase, 1280×900 requested window, Canvas backend, 752×347 preview buffer and fitted zoom were used before and after. Each side includes one warm-up, three complete measured passes, then a separate CPU-profile pass. The benchmark also counted `timeAxisWidth` and `formatTick` invocations during each measured pass.

| Metric (mean of 3 runs)                 |             Before |           After |               Change |
| --------------------------------------- | -----------------: | --------------: | -------------------: |
| Preview FPS                             |               9.62 |           59.85 | +50.23 FPS (+522.2%) |
| Mean frame interval                     |          103.37 ms |        16.67 ms |   −86.70 ms (−83.9%) |
| Median interval                         |          100.00 ms |        16.70 ms |            −83.30 ms |
| p95 interval                            |          116.70 ms |        16.70 ms |           −100.00 ms |
| Maximum interval                        |          155.60 ms |        16.80 ms |           −138.80 ms |
| Frames over the 33.33 ms budget         | 303 / 303 per pass | 0 / 1,800–1,801 |            100% → 0% |
| Estimated skipped composition frames    |              595.7 |               0 |               −595.7 |
| Targeted Angular timeline sync          |          40.409 ms |        0.060 ms | −40.349 ms (−99.85%) |
| `timeAxisWidth` calls per measured pass |             37,149 |               0 |                −100% |
| `formatTick` calls per measured pass    |            149,814 |             984 |              −99.34% |

| Run | Before duration | Before FPS | Before mean interval | Before timeline sync | Before width/tick calls | After duration | After FPS | After mean interval | After timeline sync | After width/tick calls |
| --- | --------------: | ---------: | -------------------: | -------------------: | ----------------------: | -------------: | --------: | ------------------: | ------------------: | ---------------------: |
| 1   |         31.70 s |      9.557 |           104.011 ms |            40.666 ms |        37,149 / 149,814 |        30.10 s |    59.835 |           16.666 ms |            0.061 ms |                0 / 984 |
| 2   |         31.47 s |      9.628 |           103.296 ms |            40.391 ms |        37,149 / 149,814 |        30.04 s |    59.927 |           16.666 ms |            0.062 ms |                0 / 984 |
| 3   |         31.33 s |      9.671 |           102.801 ms |            40.171 ms |        37,149 / 149,814 |        30.12 s |    59.793 |           16.666 ms |            0.057 ms |                0 / 984 |

For all three runs, median/p95/max intervals were 100.0/116.7/166.7, 100.0/116.7/150.1, and 100.0/116.7/150.0 ms before; after they were 16.7/16.7/16.8 ms in each run. Over-budget frames were 303/303 before and 0 after. Estimated skipped frames were 596, 596, and 595 before and 0 after.

After optimization the measured preview intervals are near the headless display’s 16.7 ms cadence. This is a result for this Chromium environment, not a promise of 60 FPS on the user’s workstation. Mean phase timings (before → after) were: scene evaluation 0.292 → 0.553 ms, renderer synchronization 0.662 → 1.170 ms, vector updates 0.528 → 0.949 ms, text updates 0.021 → 0.036 ms, explicit render CPU submission 0.333 → 0.595 ms, and editor overlays 0.088 → 0.113 ms. These small phases varied between passes; their aggregate remains far below the 16.67 ms frame interval. About 14.2 ms per frame remains outside the measured CPU phases after the change. The profiler’s largest post-change leaves were idle/program samples; it no longer sampled `timeAxisWidth`, `formatTick`, or `timelineTimeExtent` among its top functions. This does not identify the residual as CPU time. No browser performance trace was collected to isolate layout, paint, long tasks, or GC pauses, so those causes remain unquantified.

Static timeline data is now cached between relevant edits: time extent/content width, tick numbers, visible rows, action-by-object lists, object lookup, and formatted tick strings. Cache rebuilds occur on project synchronization, project/expanded-group input changes, timeline resize, zoom, fit, and locale changes. Duration edits, actions/keyframes/lifetimes/lock changes and undo/redo pass through project synchronization; group expansion has its own input invalidation. A playhead-only seek does not rebuild static data. Playback no longer runs Angular change detection over the whole timeline: it updates the timecode and scrubber DOM properties directly, updates the Play/Pause glyph only when its state changes, and adjusts the selected-keyframe class only when that ID changes. Scrubbing and playhead time remain sourced from the editor’s existing composition time. No animation evaluation or Pixi render scheduling changed.

The diagnostic is now available from **Help** in Angular and Electron and absent from **View**. The visible-object average is formatted to at most two locale-aware fractional digits in English, French, and Spanish. The report keeps full precision internally.

## Candidate optimization work for a later increment

Order these only after target-machine reports confirm their cost:

1. Verify and decide whether the Pixi Application ticker should render during playback/idle when the editor already renders explicitly. Compare render call counts and frame pacing before/after.
2. Measure vector geometry rebuild cost; if significant, add invalidation keyed to geometry/style/progressive-stroke changes while keeping transforms independent.
3. Measure full-scene evaluation and per-object action sorting/copying; if significant, investigate cached sorted actions and data reuse without breaking deterministic scrubbing or hierarchy behavior.
4. Measure hidden/out-of-lifetime object evaluation before considering pruning. Any change must preserve random access and deterministic evaluation.

Each candidate needs before/after reports from identical runs, plus functional regression tests. No candidate optimization is part of this audit.

## Verification

- `npm run build`: passed (existing initial-bundle budget warning and PixiJS CommonJS dependency warning remain).
- `npm test`: passed, 74 tests.
- `npm run test:translations`, `npm run lint`, `npm run format:check`: passed.
- `npm run test:e2e:performance`: passed after the 12.2a changes in Chromium, including Help/View placement, locale-aware display formatting, cache invalidation for duration/zoom/window resize, playback sampling, stop, reset and report copy.
- `npm run benchmark:preview`: three before and three after full passes completed with the same environment and showcase; the exact per-run data and separate profiles are recorded above.
- `npm run test:regression`: passed in full. It includes all 74 unit tests and the E2E suite. The E2E confirmed both animated MOV and MP4 downloads and decoded pixels in both formats.
- The earlier MP4 E2E timeout came from the test’s fixed filesystem polling and download setup not observing Chromium’s completion. It now uses `Browser.setDownloadBehavior` and waits for matching `downloadWillBegin` and `downloadProgress` completion events, while still asserting a completed event and a non-empty file. No exporter code changed, and the complete regression run passed.
- Electron 35.7.5 was launched visibly from the current build with the host-required `--no-sandbox`. The native View menu showed only composition-fit and 100% commands; native Help showed the tutorial, demo project, and performance diagnostic. The native tutorial and demo entries were clicked, and the diagnostics panel was opened/closed/reopened. A sample was started, the demo was played, the sample was stopped, and the copied report was read back from the system clipboard. It reported WebGL, DPR 1, a 972×514 preview buffer, Electron GPU feature status, and PCI device IDs; it did not claim which listed GPU was in use. The sample recorded 27.01 FPS over 31.95 s, which is an Electron workstation observation, not comparable to the headless benchmark.
