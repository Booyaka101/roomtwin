import * as THREE from "three";
import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from "@sparkjsdev/spark";
import { AMBIENT_DEFAULTS, type AmbientConfig, type LightBinding } from "./config";
import type { HassEntity } from "./hass";

export type Rgb = [number, number, number];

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

interface LightEdit {
  edit: SplatEdit;
  sdf: SplatEditSdf;
}

/**
 * One MULTIPLY SplatEdit with a single soft shape per bound light: a sphere, or a capsule from
 * `anchor` to `end` for lights along stairs and hallways. The edits are children of `parent`
 * (the SplatMesh), so anchors are in the capture's own coordinates.
 */
export class LightRig {
  private edits: LightEdit[] = [];
  private bindings: LightBinding[] = [];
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

  /** Creates, moves or removes edits to match `bindings`, reusing existing ones by index. */
  setBindings(bindings: LightBinding[]): void {
    this.bindings = bindings;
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
    bindings.forEach((binding, i) => {
      const { edit, sdf } = this.edits[i];
      edit.name = `roomtwin ${binding.entity}`;
      // The fade is centred on the surface, so any wider and even the middle of the shape stops taking the full colour.
      edit.softEdge = Math.min(binding.soft_edge, 2 * binding.radius);
      sdf.radius = binding.radius;
      if (binding.end) {
        // A capsule: Spark's SDF takes a segment of full length scale.y along local +Y.
        this.dir.fromArray(binding.end).sub(this.start.fromArray(binding.anchor));
        const length = this.dir.length();
        sdf.type = SplatEditSdfType.CAPSULE;
        sdf.scale.set(1, length, 1);
        sdf.quaternion.setFromUnitVectors(Y_AXIS, this.dir.normalize());
        sdf.position.copy(this.start).addScaledVector(this.dir, length / 2);
      } else {
        sdf.type = SplatEditSdfType.SPHERE;
        sdf.scale.set(1, 1, 1);
        sdf.quaternion.identity();
        sdf.position.copy(this.start.fromArray(binding.anchor));
      }
    });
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
