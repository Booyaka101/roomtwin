import * as THREE from "three";
import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from "@sparkjsdev/spark";
import { AMBIENT_DEFAULTS, round4, type AmbientConfig, type LightBinding, type OcclusionProbe, type Vec3 } from "./config";
import type { HassEntity } from "./hass";

export type Rgb = [number, number, number];

/** Capture-space visibility raycast returning the nearest occluder distance, or null if clear up to maxDistance. */
export type VisibilityRaycast = (origin: THREE.Vector3, direction: THREE.Vector3, maxDistance: number) => number | null;

export interface ProbeBakeOptions {
  /** Number of Fibonacci-sphere ray directions to sample (default 24). */
  samples?: number;
  /** Minimum distance ignored around the lamp fixture itself (default min(0.08, radius * 0.1)). */
  minDistance?: number;
  /** Small setback from detected surfaces so light does not bleed through thin walls (default 0.02). */
  wallBias?: number;
  /** Re-bake even lights that already carry a baked probe or have occlude unset. */
  force?: boolean;
  /** Restrict baking to lights with `occlude: true` (useful when re-baking with `force: true`). */
  onlyOccluded?: boolean;
}

export const DEFAULT_PROBE_SAMPLES = 24;
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));
const MIN_PROBE_EXTENT = 0.05;
const AXIS_CONE_COS = 0.7;

// HA also reports rgb_color for a white bulb in color_temp mode, but the capture already shows that warmth.
const COLOR_MODES = new Set(["hs", "xy", "rgb", "rgbw", "rgbww"]);
// How far a colour pulls the other channels down. At 1 a saturated bulb would black out the other channels.
const TINT = 0.75;
const Y_AXIS = new THREE.Vector3(0, 1, 0);
// Solar elevation bounds (degrees): civil dusk (-6 deg) to comfortable daylight (+15 deg).
const SUN_NIGHT_DEG = -6;
const SUN_DAY_DEG = 15;
// Floor used when compensating ON lamps so division never blows up or multiplies against zero.
const AMBIENT_MIN_COMP = 0.05;
const MAX_LAMP_COMP = 20;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Whole-room ambient brightness multiplier derived from a daylight source:
 * - `sun.sun` (or any entity with numeric `attributes.elevation`): smoothstep from -6° (civil dusk -> night_dim)
 *   to +15° (daylight -> day_dim), falling back to above_horizon / below_horizon if elevation is missing.
 * - Numeric `sensor.` entities (illuminance/lux): linear clamped ramp between `min_lux` and `max_lux`.
 * - Missing, unavailable, unknown, or non-numeric states return `day_dim` so the room never goes unexpectedly dark.
 */
export function ambientFactor(state: HassEntity | undefined, config: AmbientConfig): number {
  const { night_dim: night, day_dim: day } = config;
  if (!state || state.state === "unavailable" || state.state === "unknown") return day;

  const elevation = state.attributes.elevation;
  if (typeof elevation === "number" && Number.isFinite(elevation)) {
    return night + (day - night) * smoothstep(SUN_NIGHT_DEG, SUN_DAY_DEG, elevation);
  }

  if (state.entity_id.startsWith("sun.") || state.state === "above_horizon" || state.state === "below_horizon") {
    return state.state === "above_horizon" ? day : night;
  }

  const trimmed = state.state.trim();
  if (trimmed === "") return day;
  const lux = Number(trimmed);
  if (!Number.isFinite(lux)) return day;
  const minLux = config.min_lux ?? AMBIENT_DEFAULTS.min_lux;
  const maxLux = config.max_lux ?? AMBIENT_DEFAULTS.max_lux;
  const span = maxLux - minLux;
  const t = span > 0 ? Math.min(1, Math.max(0, (lux - minLux) / span)) : lux >= maxLux ? 1 : 0;
  return night + (day - night) * t;
}

/**
 * Local SplatEdit multiplier for a bound light when a whole-room ambient factor is active.
 * Without ambient (`ambient === undefined`), returns `lightColor(state, offDim)` unchanged.
 * With ambient active:
 * - OFF lamps target `min(ambient, offDim)` so a night room is not double-dimmed into a black hole.
 * - ON lamps divide their target `lightColor` by the ambient factor so turning on a lamp at night
 *   genuinely brightens its region back toward full brightness and colour instead of staying dimmed.
 */
export function compensatedLightColor(
  state: HassEntity | undefined,
  offDim: number,
  ambient: number | undefined,
): Rgb {
  const target = lightColor(state, offDim);
  if (ambient === undefined) return target;
  const denom = Math.max(ambient, AMBIENT_MIN_COMP);
  if (!state || state.state !== "on") {
    const desired = Math.min(ambient, offDim);
    const m = Math.min(desired / denom, MAX_LAMP_COMP);
    return [m, m, m];
  }
  const scale = 1 / denom;
  return [
    Math.min(target[0] * scale, MAX_LAMP_COMP),
    Math.min(target[1] * scale, MAX_LAMP_COMP),
    Math.min(target[2] * scale, MAX_LAMP_COMP),
  ];
}

function validRgb(value: unknown): value is Rgb {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) &&
    Math.max(...value) > 0
  );
}

/**
 * Multiplier applied to the splats around a light. Anything but "on" (off, unavailable,
 * a missing entity) dims to off_dim; "on" scales from off_dim up to 1 with brightness and,
 * in a colour mode, takes most of its hue from rgb_color normalised so the brightest channel is 1.
 */
export function lightColor(state: HassEntity | undefined, offDim: number): Rgb {
  if (!state || state.state !== "on") return [offDim, offDim, offDim];
  // A light may report either scale; HA's own frontend takes brightness first, like this.
  const raw = state.attributes.brightness;
  const pct = state.attributes.brightness_pct;
  const scale = typeof raw === "number" && Number.isFinite(raw) ? raw : typeof pct === "number" && Number.isFinite(pct) ? pct * 2.55 : 255;
  const brightness = Math.min(Math.max(scale, 0), 255);
  const f = offDim + (1 - offDim) * (brightness / 255);
  const rgb = colorOf(state);
  if (!rgb) return [f, f, f];
  const max = Math.max(...rgb);
  const tint = (c: number) => f * (1 - TINT * (1 - c / max));
  return [tint(rgb[0]), tint(rgb[1]), tint(rgb[2])];
}

/** The colour a light is set to, or undefined for a white bulb or one that doesn't report a colour. */
export function colorOf(state: HassEntity): Rgb | undefined {
  const rgb = state.attributes.rgb_color;
  const mode = state.attributes.color_mode;
  return validRgb(rgb) && !(typeof mode === "string" && !COLOR_MODES.has(mode)) ? rgb : undefined;
}

/** Deterministic, nearly uniform unit directions distributed over the sphere via a Fibonacci spiral. */
export function fibonacciDirections(count: number): Vec3[] {
  const n = Math.max(6, Math.floor(count));
  const dirs: Vec3[] = [];
  for (let i = 0; i < n; i++) {
    const y = 1 - (2 * (i + 0.5)) / n;
    const radial = Math.sqrt(Math.max(0, 1 - y * y));
    const theta = GOLDEN_ANGLE * i;
    dirs.push([round4(Math.cos(theta) * radial), round4(y), round4(Math.sin(theta) * radial)]);
  }
  return dirs;
}

/** Returns the occlusion probe origin: capsule midpoint when `end` is set, otherwise `anchor`. */
export function probeOrigin(binding: Pick<LightBinding, "anchor" | "end">): Vec3 {
  if (!binding.end) return binding.anchor;
  return [
    (binding.anchor[0] + binding.end[0]) / 2,
    (binding.anchor[1] + binding.end[1]) / 2,
    (binding.anchor[2] + binding.end[2]) / 2,
  ];
}

/**
 * Step-1 baked light-occlusion visibility probe: casts directional rays from `origin` up to `radius`
 * in capture coordinates and records per-direction clear distance, visibility ratio and conservative
 * effective radius. Fully WebGL2-compatible (no WebGPU shaders required).
 */
export function bakeLightOcclusionProbe(
  origin: Vec3,
  radius: number,
  raycast: VisibilityRaycast,
  options: ProbeBakeOptions = {},
): OcclusionProbe {
  const samples = options.samples ?? DEFAULT_PROBE_SAMPLES;
  const minDistance = options.minDistance ?? Math.min(0.08, radius * 0.1);
  const wallBias = options.wallBias ?? 0.02;
  const directions = fibonacciDirections(samples);
  const o = new THREE.Vector3().fromArray(origin);
  const d = new THREE.Vector3();
  const distances: number[] = [];
  const visibility: number[] = [];

  for (const dir of directions) {
    d.fromArray(dir).normalize();
    const hit = raycast(o, d, radius);
    const clear =
      hit !== null && Number.isFinite(hit) && hit > minDistance && hit < radius
        ? Math.max(minDistance, hit - wallBias)
        : radius;
    distances.push(round4(clear));
    visibility.push(round4(Math.min(1, Math.max(0, clear / radius))));
  }

  const mean_visibility = round4(visibility.reduce((sum, v) => sum + v, 0) / visibility.length);
  const sorted = [...distances].sort((a, b) => a - b);
  // 75th percentile preserves open-room reach while shrinking a fixture boxed into a tight alcove.
  const p75 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.75))];
  const effective_radius = round4(Math.max(Math.min(MIN_PROBE_EXTENT, radius), p75));

  return { directions, distances, visibility, mean_visibility, effective_radius };
}

/**
 * Fits an axis-aligned WebGL2 ellipsoid (centre + semi-axes) from a baked occlusion probe so a
 * spherical light stops cleanly at nearby walls while keeping full reach into open directions.
 */
export function fitOcclusionEllipsoid(
  origin: Vec3,
  radius: number,
  probe: OcclusionProbe,
): { center: Vec3; semiAxes: Vec3; occluded: boolean } {
  const minExtent = Math.min(radius, MIN_PROBE_EXTENT);
  const posMax: Vec3 = [-1, -1, -1];
  const negMax: Vec3 = [-1, -1, -1];

  for (let i = 0; i < probe.directions.length; i++) {
    const dist = Math.min(radius, Math.max(0, probe.distances[i]));
    const clear = dist >= radius - 1e-4;
    const dir = probe.directions[i];
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (len < 1e-6) continue;
    for (let axis = 0; axis < 3; axis++) {
      const comp = dir[axis] / len;
      if (comp >= AXIS_CONE_COS) {
        const reach = clear ? radius : Math.max(minExtent, comp * dist);
        posMax[axis] = Math.max(posMax[axis], reach);
      } else if (comp <= -AXIS_CONE_COS) {
        const reach = clear ? radius : Math.max(minExtent, -comp * dist);
        negMax[axis] = Math.max(negMax[axis], reach);
      }
    }
  }

  const posReach: Vec3 = [
    posMax[0] >= 0 ? posMax[0] : radius,
    posMax[1] >= 0 ? posMax[1] : radius,
    posMax[2] >= 0 ? posMax[2] : radius,
  ];
  const negReach: Vec3 = [
    negMax[0] >= 0 ? negMax[0] : radius,
    negMax[1] >= 0 ? negMax[1] : radius,
    negMax[2] >= 0 ? negMax[2] : radius,
  ];
  const occluded =
    posReach.some((r) => r < radius - 1e-4) || negReach.some((r) => r < radius - 1e-4);

  const center: Vec3 = [
    origin[0] + (posReach[0] - negReach[0]) / 2,
    origin[1] + (posReach[1] - negReach[1]) / 2,
    origin[2] + (posReach[2] - negReach[2]) / 2,
  ];
  const semiAxes: Vec3 = [
    Math.max(minExtent, (posReach[0] + negReach[0]) / 2),
    Math.max(minExtent, (posReach[1] + negReach[1]) / 2),
    Math.max(minExtent, (posReach[2] + negReach[2]) / 2),
  ];
  return { center, semiAxes, occluded };
}

/**
 * Estimates visibility in [0, 1] from a light at `origin` to `target` against a baked probe using
 * cosine-weighted directional interpolation of the probe's measured clear distances.
 */
export function evaluateProbeVisibility(
  probe: OcclusionProbe,
  origin: Vec3,
  target: Vec3,
  radius: number,
): number {
  const dx = target[0] - origin[0];
  const dy = target[1] - origin[1];
  const dz = target[2] - origin[2];
  const dist = Math.hypot(dx, dy, dz);
  if (dist < 1e-6) return 1;
  if (dist > radius) return 0;

  const ux = dx / dist;
  const uy = dy / dist;
  const uz = dz / dist;
  let weightSum = 0;
  let reachSum = 0;

  for (let i = 0; i < probe.directions.length; i++) {
    const dir = probe.directions[i];
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (len < 1e-6) continue;
    const cos = (ux * dir[0] + uy * dir[1] + uz * dir[2]) / len;
    if (cos <= 0.25) continue;
    const w = cos * cos * cos * cos;
    weightSum += w;
    reachSum += w * probe.distances[i];
  }

  if (weightSum === 0) return probe.mean_visibility;
  const expectedReach = reachSum / weightSum;
  if (dist <= expectedReach) return 1;
  // Soft penumbra falloff across 15% of radius beyond the blocker distance.
  const margin = Math.max(0.05, radius * 0.15);
  return Math.max(0, 1 - (dist - expectedReach) / margin);
}

interface LightEdit {
  edit: SplatEdit;
  sdf: SplatEditSdf;
}

/**
 * One MULTIPLY SplatEdit with a single soft shape per bound light: a sphere, an occlusion-fitted
 * ellipsoid when a visibility probe detects nearby walls, or a capsule from `anchor` to `end` for
 * lights along stairs and hallways. The edits are children of `parent` (the SplatMesh), so anchors
 * are in the capture's own coordinates.
 */
export class LightRig {
  private edits: LightEdit[] = [];
  private bindings: LightBinding[] = [];
  private probes: (OcclusionProbe | undefined)[] = [];
  private ambient?: AmbientConfig;
  private ambientEdit: SplatEdit | null = null;
  private ambientSdf: SplatEditSdf | null = null;
  private readonly start = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  constructor(private readonly parent: THREE.Object3D) {}

  /** Configures whole-room ambient modulation, or removes it when undefined. */
  setAmbient(ambient: AmbientConfig | undefined): void {
    this.ambient = ambient;
    if (!ambient) {
      if (this.ambientEdit) {
        this.parent.remove(this.ambientEdit);
        this.ambientEdit = null;
        this.ambientSdf = null;
      }
      return;
    }
    if (!this.ambientEdit || !this.ambientSdf) {
      this.ambientEdit = new SplatEdit({
        name: "roomtwin ambient",
        rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY,
        softEdge: 0,
      });
      // Runs before per-lamp edits (whose auto-assigned ordering starts at 1).
      this.ambientEdit.ordering = 0;
      this.ambientSdf = new SplatEditSdf({ type: SplatEditSdfType.ALL });
      this.ambientEdit.add(this.ambientSdf);
      this.parent.add(this.ambientEdit);
    }
  }

  private configureShape(index: number): void {
    const binding = this.bindings[index];
    const { edit, sdf } = this.edits[index];
    const probe = this.probes[index];
    edit.name = `roomtwin ${binding.entity}`;

    if (binding.end) {
      // A capsule: Spark's SDF takes a segment of full length scale.y along local +Y.
      const effectiveRadius = probe ? Math.min(binding.radius, probe.effective_radius) : binding.radius;
      edit.softEdge = Math.min(binding.soft_edge, 2 * effectiveRadius);
      sdf.radius = effectiveRadius;
      this.dir.fromArray(binding.end).sub(this.start.fromArray(binding.anchor));
      const length = this.dir.length();
      sdf.type = SplatEditSdfType.CAPSULE;
      sdf.scale.set(1, length, 1);
      sdf.quaternion.setFromUnitVectors(Y_AXIS, this.dir.normalize());
      sdf.position.copy(this.start).addScaledVector(this.dir, length / 2);
      return;
    }

    if (probe) {
      const { center, semiAxes, occluded } = fitOcclusionEllipsoid(binding.anchor, binding.radius, probe);
      if (occluded) {
        const minAxis = Math.min(...semiAxes);
        // Spark's ELLIPSOID uses scale as its semi-axes (rx, ry, rz) with unit base radius.
        edit.softEdge = Math.min(binding.soft_edge, 2 * minAxis);
        sdf.type = SplatEditSdfType.ELLIPSOID;
        sdf.radius = 1;
        sdf.scale.set(semiAxes[0], semiAxes[1], semiAxes[2]);
        sdf.quaternion.identity();
        sdf.position.fromArray(center);
        return;
      }
    }

    // The fade is centred on the surface, so any wider and even the middle of the shape stops taking the full colour.
    edit.softEdge = Math.min(binding.soft_edge, 2 * binding.radius);
    sdf.radius = binding.radius;
    sdf.type = SplatEditSdfType.SPHERE;
    sdf.scale.set(1, 1, 1);
    sdf.quaternion.identity();
    sdf.position.copy(this.start.fromArray(binding.anchor));
  }

  /** Creates, moves or removes edits to match `bindings`, reusing existing ones by index. */
  setBindings(bindings: LightBinding[]): void {
    this.bindings = bindings;
    this.probes = bindings.map((b) => b.occlusion_probe);
    while (this.edits.length > bindings.length) {
      const { edit } = this.edits.pop()!;
      this.parent.remove(edit);
    }
    while (this.edits.length < bindings.length) {
      const edit = new SplatEdit({ rgbaBlendMode: SplatEditRgbaBlendMode.MULTIPLY });
      const sdf = new SplatEditSdf({ type: SplatEditSdfType.SPHERE });
      edit.add(sdf);
      this.parent.add(edit);
      this.edits.push({ edit, sdf });
    }
    for (let i = 0; i < bindings.length; i++) {
      this.configureShape(i);
    }
  }

  /**
   * Bakes Step-1 directional visibility probes for lights with `occlude: true` (or all lights when
   * `options.force` is true without `options.onlyOccluded`) using `raycast`, and updates their WebGL2
   * SDF volumes immediately. Returns the number of probes baked.
   */
  bakeProbes(raycast: VisibilityRaycast, options: ProbeBakeOptions = {}): number {
    let baked = 0;
    const skipUnoccluded = options.onlyOccluded ?? !options.force;
    for (let i = 0; i < this.bindings.length; i++) {
      const binding = this.bindings[i];
      if (skipUnoccluded && !binding.occlude) continue;
      if (!options.force && this.probes[i]) continue;
      this.probes[i] = bakeLightOcclusionProbe(probeOrigin(binding), binding.radius, raycast, options);
      this.configureShape(i);
      baked++;
    }
    return baked;
  }

  /** Returns the active baked visibility probe for light `index`, if any. */
  getProbe(index: number): OcclusionProbe | undefined {
    return this.probes[index];
  }

  /** Visibility in [0, 1] from light `index` to `point`, or 1 when no occlusion probe is baked. */
  visibilityAt(index: number, point: Vec3): number {
    const binding = this.bindings[index];
    const probe = this.probes[index];
    if (!binding || !probe) return 1;
    return evaluateProbeVisibility(probe, probeOrigin(binding), point, binding.radius);
  }

  /** Recolours ambient and every light from `states`. Returns true if any colour changed. */
  applyStates(states: Record<string, HassEntity>): boolean {
    let changed = false;
    let activeAmbient: number | undefined;
    if (this.ambient && this.ambientSdf) {
      const factor = ambientFactor(states[this.ambient.entity], this.ambient);
      const anyOn = this.bindings.some((b) => states[b.entity]?.state === "on");
      // Keep a small positive floor when a lamp is ON so local compensation can lift its region out of darkness.
      activeAmbient = anyOn ? Math.max(factor, AMBIENT_MIN_COMP) : factor;
      const { color } = this.ambientSdf;
      if (color.r !== activeAmbient || color.g !== activeAmbient || color.b !== activeAmbient) {
        color.setRGB(activeAmbient, activeAmbient, activeAmbient, THREE.LinearSRGBColorSpace);
        changed = true;
      }
    }
    this.bindings.forEach((binding, i) => {
      const [r, g, b] = compensatedLightColor(states[binding.entity], binding.off_dim, activeAmbient);
      const { color } = this.edits[i].sdf;
      if (color.r !== r || color.g !== g || color.b !== b) {
        color.setRGB(r, g, b, THREE.LinearSRGBColorSpace);
        changed = true;
      }
    });
    return changed;
  }

  dispose(): void {
    this.setAmbient(undefined);
    this.setBindings([]);
  }
}
