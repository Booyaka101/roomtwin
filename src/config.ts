export type Vec3 = [number, number, number];

/** A Home Assistant card action like { action: "navigate", navigation_path: "/lovelace/1" }, handled by HA itself. */
export type ActionConfig = Record<string, unknown> & { action: string };

export interface PinBinding {
  entity: string;
  anchor: Vec3;
  name?: string;
  icon?: string;
  tap_action?: ActionConfig;
  hold_action?: ActionConfig;
  double_tap_action?: ActionConfig;
}

export interface OcclusionProbe {
  /** Unit directions sampled from the light anchor in capture coordinates. */
  directions: Vec3[];
  /** Unoccluded reach measured along each direction (capture units). */
  distances: number[];
  /** Per-direction visibility factor in [0, 1] (distance / radius). */
  visibility: number[];
  /** Mean visibility ratio in [0, 1] across sampled directions. */
  mean_visibility: number;
  /** Conservative effective radius clipped by nearby occluders. */
  effective_radius: number;
}

export interface LightBinding extends PinBinding {
  radius: number;
  soft_edge: number;
  off_dim: number;
  /** When set, the light is a capsule from `anchor` to here, for stairs and hallways. */
  end?: Vec3;
  /** When true, bake a directional visibility probe from the splat on load so light stops at walls. */
  occlude?: boolean;
  /** Optional pre-baked directional light-occlusion visibility probe. */
  occlusion_probe?: OcclusionProbe;
}

export interface RoomPortal {
  id: string;
  name: string;
  splat: string;
  /** Portal doorway centre in the primary room's capture coordinates. */
  anchor: Vec3;
  /** Optional offset placing the linked room's capture frame in the primary room's capture coordinates. */
  offset?: Vec3;
  /** Camera distance (capture units) within which the linked room begins streaming. */
  prefetch_distance: number;
  /** Camera distance (capture units) beyond which the linked room is evicted from WebGL2 memory. */
  unload_distance: number;
  /** Optional camera viewpoint when stepping through the portal. */
  camera?: CameraView;
}

export interface CameraView {
  position: Vec3;
  target: Vec3;
}

export interface CameraPreset extends CameraView {
  name: string;
  icon?: string;
  ceiling_cut?: number;
}

export interface AmbientConfig {
  entity: string;
  night_dim: number;
  day_dim: number;
  min_lux?: number;
  max_lux?: number;
}

export interface RoomTwinConfig {
  type: string;
  splat: string;
  up: Vec3;
  floor: number;
  ceiling_cut?: number;
  aspect_ratio?: string | number;
  lod: boolean;
  lod_scale: number;
  /** Spark CPU sort precision: 32 (default) or 16 (faster float16 sorting for low-power tablets). */
  sort_precision?: 16 | 32;
  /** Dim pins that are behind walls from the camera's point of view. */
  occlude_pins: boolean;
  camera?: CameraView;
  ambient?: AmbientConfig;
  views?: CameraPreset[];
  portals?: RoomPortal[];
  lights: LightBinding[];
  pins: PinBinding[];
  view_layout?: unknown;
  grid_options?: unknown;
  layout_options?: unknown;
  visibility?: unknown;
  card_mod?: unknown;
  disabled?: unknown;
}

// Added by the dashboard editor on any card, or by card-mod; kept as-is so emitted YAML doesn't drop them.
const PASSTHROUGH = ["view_layout", "grid_options", "layout_options", "visibility", "card_mod", "disabled"] as const;

// Scaniverse .spz and COLMAP-based .ply captures (Brush, gsplat, Postshot) all load into Spark with Y pointing down.
export const DEFAULT_UP: Vec3 = [0, -1, 0];

export const LIGHT_DEFAULTS = { radius: 1.0, soft_edge: 0.5, off_dim: 0.45 };

export const AMBIENT_DEFAULTS = { night_dim: 0.45, day_dim: 1.0, min_lux: 5, max_lux: 300 };

export const MAX_VIEWS = 12;

export const MAX_PORTALS = 16;

export const PORTAL_DEFAULTS = { prefetch_distance: 4.0, unload_distance: 8.0 };

export const SPLAT_EXTENSIONS = ["spz", "ply", "splat", "ksplat", "sog", "rad"];

export const ENTITY_ID = /^[a-z0-9_]+\.[a-z0-9_]+$/;
export const ICON = /^[\w-]+:[\w-]+$/;

const TOP_KEYS = [
  "type", "splat", "up", "floor", "ceiling_cut", "aspect_ratio", "lod", "lod_scale", "sort_precision", "occlude_pins", "camera", "ambient", "views", "portals", "lights", "pins",
  ...PASSTHROUGH,
];
const PIN_KEYS = ["entity", "anchor", "name", "icon", "tap_action", "hold_action", "double_tap_action"];
const LIGHT_KEYS = [...PIN_KEYS, "radius", "soft_edge", "off_dim", "end", "occlude", "occlusion_probe"];
const PROBE_KEYS = ["directions", "distances", "visibility", "mean_visibility", "effective_radius"];
const AMBIENT_KEYS = ["entity", "night_dim", "day_dim", "min_lux", "max_lux"];
const VIEW_KEYS = ["name", "icon", "position", "target", "ceiling_cut"];
const PORTAL_KEYS = ["id", "name", "splat", "anchor", "offset", "prefetch_distance", "unload_distance", "camera"];

export interface BindingRef extends PinBinding {
  kind: "light" | "pin";
  index: number;
}

/** Lights then pins, the order the card draws them and the editor lists them in. */
export function bindingRefs(config: RoomTwinConfig): BindingRef[] {
  const ref =
    (kind: "light" | "pin") =>
    ({ entity, anchor, name, icon, tap_action, hold_action, double_tap_action }: PinBinding, index: number): BindingRef => ({
      kind, index, entity, anchor, name, icon, tap_action, hold_action, double_tap_action,
    });
  return [...config.lights.map(ref("light")), ...config.pins.map(ref("pin"))];
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export function round4(n: number): number {
  const r = Math.round(n * 10_000) / 10_000;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Computes unit `up` normal and `floor` offset from three non-collinear floor points, oriented
 * towards `viewer`. Returns null when the three points are collinear or degenerate.
 */
export function floorPlaneFromPoints(points: [Vec3, Vec3, Vec3], viewer: Vec3): { up: Vec3; floor: number } | null {
  const [a, b, c] = points;
  const ab: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const bc: Vec3 = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
  const nx = ab[1] * ac[2] - ab[2] * ac[1];
  const ny = ab[2] * ac[0] - ab[0] * ac[2];
  const nz = ab[0] * ac[1] - ab[1] * ac[0];
  const nLen = Math.hypot(nx, ny, nz);
  const longest = Math.max(Math.hypot(...ab), Math.hypot(...ac), Math.hypot(...bc));
  if (longest < 1e-4 || nLen / longest ** 2 < 0.05) return null;
  let up: Vec3 = [nx / nLen, ny / nLen, nz / nLen];
  const toViewer = (viewer[0] - a[0]) * up[0] + (viewer[1] - a[1]) * up[1] + (viewer[2] - a[2]) * up[2];
  if (toViewer < 0) up = [-up[0], -up[1], -up[2]];
  const floor =
    (up[0] * (a[0] + b[0] + c[0]) + up[1] * (a[1] + b[1] + c[1]) + up[2] * (a[2] + b[2] + c[2])) / 3;
  return { up: [round4(up[0]), round4(up[1]), round4(up[2])], floor: round4(floor) };
}

/** Lower-cased extension of a URL's path, ignoring any query string or fragment. */
export function splatExtension(url: string): string {
  const path = url.split(/[?#]/)[0];
  const dot = path.lastIndexOf(".");
  return dot < 0 || dot < path.lastIndexOf("/") ? "" : path.slice(dot + 1).toLowerCase();
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function describe(value: unknown): string {
  if (value === undefined) return "nothing";
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  return JSON.stringify(value);
}

// An option left empty in YAML ("floor:") arrives as null.
function unset(value: unknown): value is undefined | null {
  return value === undefined || value === null;
}

/** Edits between two strings, counting a swap of neighbouring letters as one. */
function editDistance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => Array.from({ length: b.length + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  }
  return d[a.length][b.length];
}

function checkKeys(value: Record<string, unknown>, known: readonly string[], path: string): void {
  const unknown = Object.keys(value).filter((key) => !known.includes(key));
  if (unknown.length === 0) return;
  const typo = unknown[0].toLowerCase();
  const distances = known.map((key) => editDistance(typo, key));
  const best = Math.min(...distances);
  const hint = unknown.length === 1 && best <= Math.min(2, typo.length / 3) ? `. Did you mean "${path}${known[distances.indexOf(best)]}"?` : "";
  throw new ConfigError(`Unknown option ${unknown.map((k) => `"${path}${k}"`).join(", ")}${hint}`);
}

function vec3(value: unknown, path: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((n) => typeof n === "number" && Number.isFinite(n))
  ) {
    throw new ConfigError(`${path} must be a list of three numbers like [0, 1.2, -0.5], got ${describe(value)}`);
  }
  return [value[0], value[1], value[2]];
}

function number(
  value: unknown,
  path: string,
  { min, max, fallback }: { min?: number; max?: number; fallback?: number },
): number {
  if (unset(value) && fallback !== undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ConfigError(`${path} must be a number, got ${describe(value)}`);
  }
  if (min !== undefined && value < min) throw new ConfigError(`${path} must be at least ${min}, got ${value}`);
  if (max !== undefined && value > max) throw new ConfigError(`${path} must be at most ${max}, got ${value}`);
  return value;
}

function entityId(value: unknown, path: string): string {
  if (typeof value !== "string" || !ENTITY_ID.test(value)) {
    throw new ConfigError(`${path} must be an entity id like light.floor_lamp, got ${describe(value)}`);
  }
  return value;
}

function list(value: unknown, path: string): unknown[] {
  if (unset(value)) return [];
  if (!Array.isArray(value)) throw new ConfigError(`${path} must be a list, got ${describe(value)}`);
  return value;
}

/** Width over height for a validated aspect_ratio value; 16:9 when unset. */
export function aspectRatio(value: unknown): number {
  if (unset(value)) return 16 / 9;
  const match = typeof value === "string" ? /^\s*(\d+(?:\.\d+)?)\s*(?:[:/x]\s*(\d+(?:\.\d+)?)\s*)?$/.exec(value) : null;
  const ratio = match ? Number(match[1]) / Number(match[2] ?? 1) : typeof value === "number" ? value : NaN;
  if (ratio >= 0.1 && ratio <= 10) return ratio;
  if (typeof value === "number" && Number.isInteger(value) && value > 60) {
    // YAML 1.1, which YAML-mode dashboards use, reads an unquoted 16:9 as the base-60 number 969.
    const guess = `${Math.floor(value / 60)}:${value % 60}`;
    throw new ConfigError(`aspect_ratio ${value} is how YAML reads an unquoted ${guess}. Put it in quotes: "${guess}"`);
  }
  throw new ConfigError(`aspect_ratio must look like "16:9" or be a number from 0.1 to 10, got ${describe(value)}`);
}

/** The name, icon and action overrides both kinds of binding share. */
function overrides(value: Record<string, unknown>, path: string): Omit<PinBinding, "entity" | "anchor"> {
  const result: Omit<PinBinding, "entity" | "anchor"> = {};
  if (!unset(value.name) && value.name !== "") {
    // An unquoted number in YAML, like a room number, is still meant as text.
    if (typeof value.name !== "string" && typeof value.name !== "number") {
      throw new ConfigError(`${path}.name must be text, got ${describe(value.name)}`);
    }
    result.name = String(value.name);
  }
  if (!unset(value.icon) && value.icon !== "") {
    if (typeof value.icon !== "string" || !ICON.test(value.icon)) {
      throw new ConfigError(`${path}.icon must be an icon like mdi:lamp, got ${describe(value.icon)}`);
    }
    result.icon = value.icon;
  }
  for (const key of ["tap_action", "hold_action", "double_tap_action"] as const) {
    const action = value[key];
    if (unset(action)) continue;
    if (!isObject(action) || typeof action.action !== "string") {
      throw new ConfigError(`${path}.${key} must be a card action like { action: more-info }, got ${describe(action)}`);
    }
    result[key] = action as ActionConfig;
  }
  return result;
}

function binding(value: unknown, path: string, keys: readonly string[]) {
  if (!isObject(value)) throw new ConfigError(`${path} must be a mapping with entity and anchor, got ${describe(value)}`);
  checkKeys(value, keys, `${path}.`);
  return { raw: value, entity: entityId(value.entity, `${path}.entity`), anchor: vec3(value.anchor, `${path}.anchor`) };
}

function parseOcclusionProbe(value: unknown, path: string): OcclusionProbe {
  if (!isObject(value)) throw new ConfigError(`${path} must be a mapping with directions and distances, got ${describe(value)}`);
  checkKeys(value, PROBE_KEYS, `${path}.`);
  const rawDirs = list(value.directions, `${path}.directions`);
  const rawDists = list(value.distances, `${path}.distances`);
  if (rawDirs.length === 0 || rawDirs.length !== rawDists.length) {
    throw new ConfigError(`${path}.directions and ${path}.distances must be non-empty lists of equal length`);
  }
  const directions = rawDirs.map((d, idx) => vec3(d, `${path}.directions[${idx}]`));
  const distances = rawDists.map((d, idx) => number(d, `${path}.distances[${idx}]`, { min: 0 }));
  const rawVis = unset(value.visibility) ? undefined : list(value.visibility, `${path}.visibility`);
  if (rawVis && rawVis.length !== directions.length) {
    throw new ConfigError(`${path}.visibility must match ${path}.directions length (${directions.length}), got ${rawVis.length}`);
  }
  const maxDist = Math.max(...distances, 1e-6);
  const visibility = rawVis
    ? rawVis.map((v, idx) => number(v, `${path}.visibility[${idx}]`, { min: 0, max: 1 }))
    : distances.map((d) => Math.min(1, d / maxDist));
  const meanFallback = visibility.reduce((sum, v) => sum + v, 0) / visibility.length;
  const mean_visibility = number(value.mean_visibility, `${path}.mean_visibility`, { min: 0, max: 1, fallback: meanFallback });
  const effectiveFallback = distances.reduce((sum, d) => sum + d, 0) / distances.length;
  const effective_radius = number(value.effective_radius, `${path}.effective_radius`, { min: 0.01, fallback: Math.max(0.01, effectiveFallback) });
  return { directions, distances, visibility, mean_visibility, effective_radius };
}

function cameraView(value: unknown, path: string): CameraView {
  if (!isObject(value)) throw new ConfigError(`${path} must have position and target, got ${describe(value)}`);
  checkKeys(value, ["position", "target"], `${path}.`);
  const position = vec3(value.position, `${path}.position`);
  const target = vec3(value.target, `${path}.target`);
  if (Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) < 1e-4) {
    throw new ConfigError(`${path}.position and ${path}.target are the same point, and the camera has nowhere to look.`);
  }
  return { position, target };
}

function light(value: unknown, i: number): LightBinding {
  const path = `lights[${i}]`;
  const { raw, entity, anchor } = binding(value, path, LIGHT_KEYS);
  const end = unset(raw.end) ? undefined : vec3(raw.end, `${path}.end`);
  if (end && Math.hypot(end[0] - anchor[0], end[1] - anchor[1], end[2] - anchor[2]) < 1e-6) {
    throw new ConfigError(`${path}.end must be a different point from ${path}.anchor, or left out for a round light`);
  }
  if (!unset(raw.occlude) && typeof raw.occlude !== "boolean") {
    throw new ConfigError(`${path}.occlude must be true or false, got ${describe(raw.occlude)}`);
  }
  const result: LightBinding = {
    entity,
    anchor,
    end,
    radius: number(raw.radius, `${path}.radius`, { min: 0.01, fallback: LIGHT_DEFAULTS.radius }),
    soft_edge: number(raw.soft_edge, `${path}.soft_edge`, { min: 0, fallback: LIGHT_DEFAULTS.soft_edge }),
    off_dim: number(raw.off_dim, `${path}.off_dim`, { min: 0, max: 1, fallback: LIGHT_DEFAULTS.off_dim }),
    ...overrides(raw, path),
  };
  if (raw.occlude === true) result.occlude = true;
  if (!unset(raw.occlusion_probe)) {
    result.occlusion_probe = parseOcclusionProbe(raw.occlusion_probe, `${path}.occlusion_probe`);
  }
  return result;
}

function portal(value: unknown, i: number): RoomPortal {
  const path = `portals[${i}]`;
  if (!isObject(value)) throw new ConfigError(`${path} must be a mapping with id, splat and anchor, got ${describe(value)}`);
  checkKeys(value, PORTAL_KEYS, `${path}.`);
  if (unset(value.id) || typeof value.id !== "string" || value.id.trim() === "") {
    throw new ConfigError(`${path}.id must be non-empty text, got ${describe(value.id)}`);
  }
  const id = value.id.trim();
  const name = unset(value.name) || String(value.name).trim() === "" ? id : String(value.name).trim();
  if (typeof value.splat !== "string" || value.splat.trim() === "") {
    throw new ConfigError(`${path}.splat is required: the URL of the linked room capture`);
  }
  const splat = value.splat.trim();
  const ext = splatExtension(splat);
  if (!SPLAT_EXTENSIONS.includes(ext)) {
    throw new ConfigError(`${path}.splat must end in ${SPLAT_EXTENSIONS.map((e) => "." + e).join(", ")}, got "${splat}"`);
  }
  const anchor = vec3(value.anchor, `${path}.anchor`);
  const prefetch_distance = number(value.prefetch_distance, `${path}.prefetch_distance`, {
    min: 0.1,
    fallback: PORTAL_DEFAULTS.prefetch_distance,
  });
  const unload_distance = number(value.unload_distance, `${path}.unload_distance`, {
    min: prefetch_distance,
    fallback: Math.max(PORTAL_DEFAULTS.unload_distance, prefetch_distance),
  });
  const result: RoomPortal = { id, name, splat, anchor, prefetch_distance, unload_distance };
  if (!unset(value.offset)) result.offset = vec3(value.offset, `${path}.offset`);
  if (!unset(value.camera)) result.camera = cameraView(value.camera, `${path}.camera`);
  return result;
}

function pin(value: unknown, i: number): PinBinding {
  const path = `pins[${i}]`;
  const { raw, entity, anchor } = binding(value, path, PIN_KEYS);
  return { entity, anchor, ...overrides(raw, path) };
}

function ambientConfig(value: unknown): AmbientConfig {
  if (!isObject(value)) throw new ConfigError(`ambient must be a mapping with an entity, got ${describe(value)}`);
  checkKeys(value, AMBIENT_KEYS, "ambient.");
  const entity = entityId(value.entity, "ambient.entity");
  const night_dim = number(value.night_dim, "ambient.night_dim", { min: 0, max: 1, fallback: AMBIENT_DEFAULTS.night_dim });
  const day_dim = number(value.day_dim, "ambient.day_dim", { min: 0, max: 1, fallback: AMBIENT_DEFAULTS.day_dim });
  const min_lux = number(value.min_lux, "ambient.min_lux", { min: 0, fallback: AMBIENT_DEFAULTS.min_lux });
  const max_lux = number(value.max_lux, "ambient.max_lux", { min: 0, fallback: AMBIENT_DEFAULTS.max_lux });
  if (max_lux <= min_lux) {
    throw new ConfigError(`ambient.max_lux must be greater than ambient.min_lux (${min_lux}), got ${max_lux}`);
  }
  return { entity, night_dim, day_dim, min_lux, max_lux };
}

function viewPreset(value: unknown, i: number): CameraPreset {
  const path = `views[${i}]`;
  if (!isObject(value)) throw new ConfigError(`${path} must be a mapping with name, position and target, got ${describe(value)}`);
  checkKeys(value, VIEW_KEYS, `${path}.`);
  if (unset(value.name) || (typeof value.name !== "string" && typeof value.name !== "number") || String(value.name).trim() === "") {
    throw new ConfigError(`${path}.name must be non-empty text, got ${describe(value.name)}`);
  }
  const name = String(value.name).trim();
  const position = vec3(value.position, `${path}.position`);
  const target = vec3(value.target, `${path}.target`);
  if (Math.hypot(position[0] - target[0], position[1] - target[1], position[2] - target[2]) < 1e-4) {
    throw new ConfigError(`${path}.position and ${path}.target are the same point, and the camera has nowhere to look.`);
  }
  const preset: CameraPreset = { name, position, target };
  if (!unset(value.icon) && value.icon !== "") {
    if (typeof value.icon !== "string" || !ICON.test(value.icon)) {
      throw new ConfigError(`${path}.icon must be an icon like mdi:sofa, got ${describe(value.icon)}`);
    }
    preset.icon = value.icon;
  }
  if (!unset(value.ceiling_cut)) {
    preset.ceiling_cut = number(value.ceiling_cut, `${path}.ceiling_cut`, { min: 0 });
  }
  return preset;
}

/** Resolves a keyboard shortcut ("1"-"9") to a preset index, or undefined when outside the configured views. */
export function viewIndexForKey(key: string, viewCount: number): number | undefined {
  if (!/^[1-9]$/.test(key)) return undefined;
  const index = Number(key) - 1;
  return index < viewCount ? index : undefined;
}

/** The camera view and ceiling cut for a selected preset index, or the default card view when "default". */
export function resolveViewTarget(
  config: RoomTwinConfig,
  selection: "default" | number,
): { camera: CameraView | undefined; ceiling_cut: number | undefined } {
  if (selection === "default") {
    return { camera: config.camera, ceiling_cut: config.ceiling_cut };
  }
  const preset = config.views?.[selection];
  if (!preset) return { camera: config.camera, ceiling_cut: config.ceiling_cut };
  return {
    camera: { position: preset.position, target: preset.target },
    ceiling_cut: preset.ceiling_cut !== undefined ? preset.ceiling_cut : config.ceiling_cut,
  };
}

/**
 * Ceiling cut height to apply for `config` given the active view selection.
 * Preserves an active preset's own `ceiling_cut` across unrelated edits, while still letting
 * direct changes to the card's `ceiling_cut` or a preset's `ceiling_cut` preview immediately.
 */
export function effectiveCeilingCut(
  config: RoomTwinConfig,
  activeView: "default" | number | null,
  prev?: RoomTwinConfig,
): number | undefined {
  if (prev && prev.ceiling_cut !== config.ceiling_cut) return config.ceiling_cut;
  if (prev && config.views && prev.views && config.views.length === prev.views.length) {
    const edited = config.views.find((v, i) => v.ceiling_cut !== prev.views![i].ceiling_cut);
    if (edited) return edited.ceiling_cut !== undefined ? edited.ceiling_cut : config.ceiling_cut;
  }
  if (typeof activeView === "number") return resolveViewTarget(config, activeView).ceiling_cut;
  return config.ceiling_cut;
}

/** Validates a raw card config and fills in defaults. Throws ConfigError with a message meant for the user. */
export function parseConfig(raw: unknown): RoomTwinConfig {
  if (!isObject(raw)) throw new ConfigError("RoomTwin card config must be a mapping");

  checkKeys(raw, TOP_KEYS, "");

  if (typeof raw.splat !== "string" || raw.splat.trim() === "") {
    throw new ConfigError("splat is required: the URL of your capture, e.g. /local/roomtwin/living.spz");
  }
  const splat = raw.splat.trim();
  const ext = splatExtension(splat);
  if (!SPLAT_EXTENSIONS.includes(ext)) {
    throw new ConfigError(`splat must end in ${SPLAT_EXTENSIONS.map((e) => "." + e).join(", ")}, got "${splat}"`);
  }

  const up = unset(raw.up) ? DEFAULT_UP : vec3(raw.up, "up");
  // The card writes up with four decimals, so anything shorter would not survive a copy.
  if (Math.hypot(...up) < 1e-3) throw new ConfigError(`up must point somewhere, like [0, 1, 0], got ${describe(up)}`);

  if (!unset(raw.lod) && typeof raw.lod !== "boolean") {
    throw new ConfigError(`lod must be true or false, got ${describe(raw.lod)}`);
  }
  if (!unset(raw.sort_precision) && raw.sort_precision !== 16 && raw.sort_precision !== 32) {
    throw new ConfigError(`sort_precision must be 16 or 32, got ${describe(raw.sort_precision)}`);
  }
  if (!unset(raw.occlude_pins) && typeof raw.occlude_pins !== "boolean") {
    throw new ConfigError(`occlude_pins must be true or false, got ${describe(raw.occlude_pins)}`);
  }

  const config: RoomTwinConfig = {
    type: typeof raw.type === "string" ? raw.type : "custom:roomtwin-card",
    splat,
    up,
    floor: number(raw.floor, "floor", { fallback: 0 }),
    lod: raw.lod !== false,
    lod_scale: number(raw.lod_scale, "lod_scale", { min: 0.1, max: 8, fallback: 1 }),
    ...(raw.sort_precision === 16 || raw.sort_precision === 32 ? { sort_precision: raw.sort_precision } : {}),
    occlude_pins: raw.occlude_pins === true,
    lights: list(raw.lights, "lights").map(light),
    pins: list(raw.pins, "pins").map(pin),
  };

  // HA's visual editor leaves an emptied text field as "".
  if (!unset(raw.aspect_ratio) && raw.aspect_ratio !== "") {
    aspectRatio(raw.aspect_ratio);
    config.aspect_ratio = raw.aspect_ratio as string | number;
  }

  if (!unset(raw.ceiling_cut)) {
    config.ceiling_cut = number(raw.ceiling_cut, "ceiling_cut", { min: 0 });
  }

  if (!unset(raw.camera)) {
    if (!isObject(raw.camera)) throw new ConfigError(`camera must have position and target, got ${describe(raw.camera)}`);
    checkKeys(raw.camera, ["position", "target"], "camera.");
    const camera: CameraView = {
      position: vec3(raw.camera.position, "camera.position"),
      target: vec3(raw.camera.target, "camera.target"),
    };
    const [px, py, pz] = camera.position;
    if (Math.hypot(px - camera.target[0], py - camera.target[1], pz - camera.target[2]) < 1e-4) {
      throw new ConfigError("camera.position and camera.target are the same point, and the camera has nowhere to look. Save a view with the card's editor instead of writing one by hand.");
    }
    config.camera = camera;
  }

  if (!unset(raw.ambient)) {
    config.ambient = ambientConfig(raw.ambient);
  }

  if (!unset(raw.views)) {
    const rawViews = list(raw.views, "views");
    if (rawViews.length > MAX_VIEWS) {
      throw new ConfigError(`views can have at most ${MAX_VIEWS} entries, got ${rawViews.length}`);
    }
    if (rawViews.length > 0) {
      config.views = rawViews.map(viewPreset);
    }
  }

  if (!unset(raw.portals)) {
    const rawPortals = list(raw.portals, "portals");
    if (rawPortals.length > MAX_PORTALS) {
      throw new ConfigError(`portals can have at most ${MAX_PORTALS} entries, got ${rawPortals.length}`);
    }
    if (rawPortals.length > 0) {
      const portals = rawPortals.map(portal);
      const seen = new Set<string>();
      for (const p of portals) {
        if (seen.has(p.id)) throw new ConfigError(`Duplicate portal id "${p.id}"`);
        seen.add(p.id);
      }
      config.portals = portals;
    }
  }

  for (const key of PASSTHROUGH) if (raw[key] !== undefined) config[key] = raw[key];

  return config;
}
