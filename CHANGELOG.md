# Changelog

## 0.5.2

- Upgraded the card, live editor, and live demo to the Booyaka v3 design system (Pure Paper Light and Crisp Obsidian Dark palettes, updated Signal Terracotta accent `#d94e2a` / `#f06a43`, translucent hairline borders, subtle `--shadow-sm` / `--shadow-md` elevation, and refined corner radii).
- Replaced demo top-bar and dialog glyph icons with inline 1.5px stroke SVGs (`SUN_ICON`, `MOON_ICON`, `CLOSE_ICON`), and cleared the static fallback SVG in `#theme-btn` once before Lit's first render so toggling never leaves duplicate icons.
- Added a proportional lights meter (`#m-lights-bar`) and live status pill (`#home-summary`) to the demo, plus `[data-hide-embed]` support for embedded frames.
- Updated README default theme variable docs, shields.io badge colors, manual install `?v=0.5.2` snippets, release badge alt text, and the demo version badge.

## 0.5.1

- Fixed capsule light edit wireframes in `src/scene.ts`: extracted `capsuleTransform()` to align Three.js `CapsuleGeometry` from `Y_UP` (`[0, 1, 0]`) instead of `Z_AXIS`, matching Spark's `+Y` `SplatEditSdfType.CAPSULE` SDF and guarding zero-length and straight-down `(0, -1, 0)` vectors.
- Fixed capsule occlusion probe origin mismatch in `src/lights.ts`: extracted `probeOrigin()` so both `bakeProbes()` and `visibilityAt()` use the capsule midpoint `(anchor + end) / 2` when `end` is set (and `anchor` otherwise). Added `onlyOccluded` to `ProbeBakeOptions` so re-baking only refreshes `occlude: true` lights.
- Preserved `sort_precision` in `src/calibration.ts` when importing roomscale calibration YAML manifests so tablet float16 sorting configs are no longer dropped.
- Improved doorway portal navigation in `src/roomtwin-card.ts` and `src/scene.ts`: extracted `portalFallbackCamera()` so portals without an explicit `portal.camera` glide horizontally closer to and look through the doorway with safe minimum clearance (and handle `anchor == camera` and top-down views cleanly). Explicit `portal.camera` remains authoritative.
- Added `04 / Portals` to the live editor in `src/editor.ts` (shifting Room & performance to `05 / Room & performance`) with doorway tap placement, `name`, `splat`, `prefetch_distance`, `unload_distance`, **Save current camera**, **Clear camera**, **Remove**, and undo/redo via shared `followIndexSelection()`. Added **Re-bake occlusion probes** in `05 / Room & performance` when any light has `occlude: true`.
- Updated manual install `?v=0.5.1` snippets and release badge alt text in `README.md`, and updated the demo version badge in `demo/index.html`.

## 0.5.0

- Upgraded `@sparkjsdev/spark` from `2.2.0` to `2.5.0` (Dec 25, 2026): native Niantic SPZ v4 (ZSTD multi-stream via `zrip`) and streaming `.spz` decode (`stream-spz`), native SOG v3 support, shared `SplatEditSdf` texture upload across multi-room portals and multi-light scenes, fixed on-demand paged LoD rendering, SH color precision fixes, and `trimAccumulators()` VRAM cleanup on portal eviction.
- Added zero-dependency SPZ header validation (`inspectSpzHeader` in `src/scene.ts`) to distinguish GZip v2/v3 captures, plaintext 32-byte `NGSP` v4+ headers, HTML proxy/404 responses, and truncated buffers with actionable `SplatLoadError` messages.
- Added `sort_precision` (`16 | 32`, default `32`) for faster float16 CPU depth sorting on low-power Home Assistant wall tablets, exposed in YAML, Home Assistant's visual card form, and the live editor.
- Added Home Assistant Sections view `rows` / `min_rows` sizing in `getGridOptions()`, clickable doorway portal buttons in the bottom toolbar when `portals` are configured, and live editor tactile switches for `lights[].occlude`, `occlude_pins`, and `sort_precision`.
- Updated `tools/capture/ply-to-spz.mjs` with optional `--version 2|3` SPZ encoder selection.
- Refreshed the card, live editor, and live demo (`demo/index.html`, `demo/demo.ts`) with the Booyaka Instrument design system (Warm Stone Light and Matte Carbon Dark modes with `localStorage["booyaka:theme"]` persistence, Signal Terracotta accent, 46px Top Instrument Bar, inline hairline Metric Ledger, tactile `.sw-control` switches, disciplined 4px/6px geometry, zero glassmorphism/gradients, and `?` keyboard shortcuts popover).

## 0.4.0

- Step-1 baked light-occlusion visibility probes (`src/lights.ts`): deterministic Fibonacci-sphere directional ray visibility baking (`bakeLightOcclusionProbe`, `fitOcclusionEllipsoid`, `evaluateProbeVisibility`), opt-in `occlude: true` runtime baking and pre-baked `occlusion_probe` support using native WebGL2 Spark `SplatEditSdfType.ELLIPSOID` volumes and conservative capsule radii so lights stop at walls without WebGPU relighting.
- Progressive `.rad`/`.sog` multi-room portal streaming (`src/scene.ts`): native Spark chunked LoD paging (`paged: true`) for `.rad` captures and `ReadableStream` ingestion for `.sog` captures, plus `PortalStreamer` and `portals` card configuration with proximity hysteresis, concurrent stream caps, abort-on-retreat, and WebGL2 VRAM LRU room eviction.
- Zero-dependency roomscale calibration and anchor YAML config importer (`src/calibration.ts`): parses calibration manifests (`parseCalibrationYaml`, `importRoomscaleCalibration`), resolves 3-point `floor_points` via shared `floorPlaneFromPoints` geometry, applies metric `scale`, `origin` and `rotation_y_deg` transforms, and validates through `parseConfig`.

## 0.3.0

- Optional ambient daylight lighting (`ambient`): bind `sun.sun` (smooth elevation ramp across civil twilight from -6 degrees to +15 degrees) or an illuminance `sensor.` entity (linear ramp between `min_lux` and `max_lux`) so the whole room dims softly at night and brightens during daytime. Bound lamps that are on compensate for ambient dimming so turning on a lamp at night genuinely lights its area instead of double-dimming.
- Saved multi-angle camera viewpoints (`views`, up to 12 presets): adds a compact translucent pill bar at the bottom of the card showing the default Home view plus each named preset with an optional icon and per-view `ceiling_cut`. Switching viewpoints eases both the camera and ceiling cut smoothly (instant with reduced motion), manual orbiting clears the active highlight, and keys `1`-`9` jump to presets when the room is focused.
- Edit-mode controls for **Views** (save current angle and active ceiling cut, rename, icon, per-view ceiling cut, update angle, reorder, preview, remove) and **Ambient daylight** (toggle, entity picker, night and day brightness sliders, lux thresholds), all wired to undo/redo, Copy YAML and dashboard save.
- Live demo updated with a Day/Night `sun.sun` control (and elevation slider in more-info) plus three sample viewpoints (Stairs, Window, Top down).

## 0.2.1

- In Home Assistant, the editor's entity field is HA's own entity picker, which searches friendly names, and the icon field is HA's icon picker. Elsewhere (the live demo) the plain input and its suggestion list remain, and Enter there still adds the entity the fitting way.
- A light that reports only `brightness_pct` now scales its region of the room correctly instead of always reading full brightness.
- The dashboard editor's card preview no longer waits out the data-saver **Load room** gate: opening that dialog is already asking for the file.

## 0.2.0

- A light can stretch: `end` turns it into a capsule from `anchor` to there, for stairs and hallways, with **Stretch along the room**, **Move the far end** and **Make it round** in the editor and a wire capsule shown while editing.
- Pins behind walls can dim to a quarter once the view stops moving, and come back on hover, keyboard focus or selection in the editor, with `occlude_pins: true` on the card. Off by default, since a thin or dark object can shade a pin that is really in plain sight.
- A card that stays off-screen or on a hidden tab for a few minutes lets its room's graphics memory go, and downloads it again on return. Dashboards with many room cards hold much less at once.
- A `camera` whose position and target are the same point is now a configuration error naming both, instead of a black room.

## 0.1.1

- With the browser's data-saver setting on, a card waits for a **Load room** tap instead of downloading the scan on its own, since a scan can be tens of megabytes.
- Undo and redo keep the editor's selection on the same light or pin wherever it moved, so two bindings on one entity can no longer swap selection.
- Pressing Enter in the editor's entity field adds it: as a light for `light.` and `switch.` entities, as a pin for anything else.
- The demo page ships a preview image (`og:image`), so links to it show the card in action.

## 0.1.0

First release.

- Renders a Gaussian splat of one room (`.spz`, `.ply`, `.splat`, `.ksplat`, `.sog`, `.rad`) with Spark 2.2.0, with orbit, pan and zoom by mouse or touch. Scrolling and vertical swipes over the card scroll the dashboard; Ctrl+scroll or a pinch zooms.
- Pins for any entity, projected from their place in the room. A thermostat's pin shows its mode and the room's temperature, and pins count as active by the same rules as Home Assistant's tiles. Tap toggles lights, switches, covers, fans and input_booleans, runs scenes and scripts, and presses buttons. Garage, gate and door covers open more-info instead of moving. Long-press opens more-info; sensors show their live state and unit; an open door or window, smoke, a leak, a jammed lock or a triggered alarm turns its pin red; missing entities show as a grey pin.
- Active pins take the theme's state colours, as on Home Assistant's tiles, and a coloured light's pin shows its colour. Nearer pins draw over farther ones.
- Pins work from the keyboard: Enter or Space taps, Shift+Enter or the menu key does what a long-press does, and screen readers hear the name and state. The room view takes focus too: arrow keys move around, plus and minus zoom, and Home resets the view.
- Optional `name` and `icon` on every light and pin, editable in edit mode.
- Light bindings darken or tint a soft sphere of the room to follow each light's state, brightness and colour.
- Optional ceiling cut to look into the room from above.
- `tap_action`, `hold_action` and `double_tap_action` on any light or pin, with the same actions as Home Assistant's built-in cards.
- Pins sit on dark pills with the icon on the device's spot. They pop in when the room loads, an active pin's icon fills with its state colour, an alert pin pulses red, and pins are a little smaller on narrow cards. Where pins overlap on screen, the one further back hides its label until hovered or focused, and a pin near the right edge puts its label on the left.
- The camera eases into the room on first load and back to the saved view on reset. With the system's reduce motion setting on, both are instant and pins don't animate.
- CSS variables for the pin size and colours and the background behind the room, for themes and card-mod.
- Edit mode for admins, with the selected light or pin ringed in the room: tap the room to place lights and pins, tune them with sliders, set the floor from three taps, save the current view as the default, undo and redo step by step (Ctrl+Z and Ctrl+Y, with Esc and Delete for the selection, from the panel, a pin or the room), and save straight into the dashboard (Ctrl+S). Saving finds the card in the view on screen when another view holds an identical copy. On a YAML-mode dashboard, where the card can't save, it copies the result as YAML instead.
- A visual editor in the dashboard's card dialog for the splat file, aspect ratio (with common presets), detail and ceiling cut.
- Clear messages for a missing file, an unreachable server, an oversized `.ply`, no WebGL2 and a lost graphics context. A lost context reloads the room by itself once a minute at most. Unknown options are rejected by name with a guess at the one you meant, so typos don't go unnoticed. Home Assistant's own `disabled` and `visibility` options are kept.
- Cards load their room when first scrolled into view, and stop rendering while off-screen or on a hidden tab.
- A live demo (`npm run demo`) that runs the card on a real room with a simulated home, ready to publish on GitHub Pages.
- `tools/capture/capture.ps1` turns a video or photos into a splat with ffmpeg, COLMAP and Brush, and `tools/capture/ply-to-spz.mjs` converts `.ply` to `.spz`.
