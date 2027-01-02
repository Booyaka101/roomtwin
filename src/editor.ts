import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { live } from "lit/directives/live.js";
import {
  AMBIENT_DEFAULTS,
  ENTITY_ID,
  ICON,
  LIGHT_DEFAULTS,
  MAX_PORTALS,
  MAX_VIEWS,
  PORTAL_DEFAULTS,
  SPLAT_EXTENSIONS,
  bindingRefs,
  floorPlaneFromPoints,
  splatExtension,
  type AmbientConfig,
  type BindingRef,
  type CameraPreset,
  type CameraView,
  type LightBinding,
  type PinBinding,
  type RoomPortal,
  type RoomTwinConfig,
  type Vec3,
} from "./config";
import { SaveError } from "./dashboard";
import { domainOf, type HomeAssistant } from "./hass";

export class CollinearError extends Error {}

const MDI_LIGHTBULB =
  "M12,2A7,7 0 0,0 5,9C5,11.38 6.19,13.47 8,14.74V17A1,1 0 0,0 9,18H15A1,1 0 0,0 16,17V14.74C17.81,13.47 19,11.38 19,9A7,7 0 0,0 12,2M9,21A1,1 0 0,0 10,22H14A1,1 0 0,0 15,21V20H9V21Z";
const MDI_MAP_MARKER =
  "M12,11.5A2.5,2.5 0 0,1 9.5,9A2.5,2.5 0 0,1 12,6.5A2.5,2.5 0 0,1 14.5,9A2.5,2.5 0 0,1 12,11.5M12,2A7,7 0 0,0 5,9C5,14.25 12,22 12,22C12,22 19,14.25 19,9A7,7 0 0,0 12,2Z";
const MDI_CAMERA =
  "M4,4H7L9,2H15L17,4H20A2,2 0 0,1 22,6V18A2,2 0 0,1 20,20H4A2,2 0 0,1 2,18V6A2,2 0 0,1 4,4M12,7A5,5 0 0,0 7,12A5,5 0 0,0 12,17A5,5 0 0,0 17,12A5,5 0 0,0 12,7M12,9A3,3 0 0,1 15,12A3,3 0 0,1 12,15A3,3 0 0,1 9,12A3,3 0 0,1 12,9Z";
const MDI_DOOR = "M8,3C6.89,3 6,3.89 6,5V21H18V5C18,3.89 17.11,3 16,3H8M8,5H16V19H8V5M13,11V13H15V11H13Z";

export function round(n: number, places = 4): number {
  const f = 10 ** places;
  const r = Math.round(n * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

/**
 * Up axis and floor height from three points tapped on the floor. The normal is flipped to
 * point towards `viewer` (the camera, which is above the floor), and `floor` is the plane's
 * offset along it, so `dot(up, p) - floor` is a point's height above the floor.
 */
export function floorFromPoints(points: [Vec3, Vec3, Vec3], viewer: Vec3): { up: Vec3; floor: number } {
  const plane = floorPlaneFromPoints(points, viewer);
  if (!plane) {
    throw new CollinearError(
      "Those three points are in a line or on top of each other. Tap three spots spread out across the floor, like the corners of a rug.",
    );
  }
  return plane;
}

export interface RoomRanges {
  step: number;
  radiusMax: number;
  softEdgeMax: number;
  cutMax: number;
  suggestedCut: number;
  /** Starting size of a new light: 1 m and 0.5 m in a 2.5 m room. */
  radius: number;
  softEdge: number;
}

/**
 * Slider ranges for lengths, from the room's measured height. Captures without real-world scale
 * can be any size, so fixed ranges in metres would not fit them.
 */
export function roomRanges(roomHeight: number): RoomRanges {
  const height = roomHeight > 0 ? roomHeight : 2.5;
  const places = Math.max(0, 2 - Math.floor(Math.log10(height)));
  const coarse = 10 ** (places - 1);
  const roundUp = (n: number) => round(Math.ceil(n * coarse - 1e-9) / coarse, places);
  return {
    step: 1 / 10 ** places,
    radiusMax: roundUp(height * 2),
    softEdgeMax: roundUp(height),
    cutMax: roundUp(height * 1.2),
    suggestedCut: round(height * 0.9, places),
    radius: round(height * 0.4, places - 1),
    softEdge: round(height * 0.2, places - 1),
  };
}

const RESERVED = /^(true|false|yes|no|on|off|y|n|null|~)$/i;

function yamlString(s: string): string {
  const plain = /^[A-Za-z_/][\w/.:-]*$/.test(s) && !s.endsWith(":") && !RESERVED.test(s);
  return plain ? s : JSON.stringify(s);
}

function yamlScalar(value: unknown): string {
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return yamlString(value);
  if (typeof value === "boolean") return String(value);
  if (value === null || value === undefined) return "null";
  throw new Error(`Cannot write ${typeof value} as YAML`);
}

function isScalar(value: unknown): boolean {
  return value === null || typeof value !== "object";
}

function definedEntries(value: object): [string, unknown][] {
  return Object.entries(value).filter(([, v]) => v !== undefined);
}

/** Values written on the same line as their key or list dash. */
function isInline(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isScalar);
  return isScalar(value) || definedEntries(value as object).length === 0;
}

function yamlLines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    if (value.every(isScalar)) return [`[${value.map(yamlScalar).join(", ")}]`];
    return value.flatMap((item) => {
      const [first, ...rest] = yamlLines(item, indent + "  ");
      return [`${indent}- ${first.trimStart()}`, ...rest];
    });
  }
  if (typeof value === "object" && value !== null) {
    const entries = definedEntries(value);
    if (entries.length === 0) return [`${indent}{}`];
    return entries.flatMap(([key, v]) => {
      if (isInline(v)) return [`${indent}${yamlString(key)}: ${yamlLines(v, "")[0]}`];
      return [`${indent}${yamlString(key)}:`, ...yamlLines(v, indent + "  ")];
    });
  }
  return [yamlScalar(value)];
}

/** The card config as the dashboard should store it, leaving out options that are at their default. */
export function toCardConfig(config: RoomTwinConfig): Record<string, unknown> {
  const { type, splat, up, floor, ceiling_cut, aspect_ratio, lod, lod_scale, sort_precision, occlude_pins, camera, ambient, views, portals, lights, pins, ...rest } = config;
  // Only the card's own numbers pick up float noise from sliders and taps. Actions and other cards' options stay exact.
  const point = (v: Vec3) => v.map((n) => round(n));
  const serializedAmbient = ambient
    ? {
        entity: ambient.entity,
        night_dim: round(ambient.night_dim) === AMBIENT_DEFAULTS.night_dim ? undefined : round(ambient.night_dim),
        day_dim: round(ambient.day_dim) === AMBIENT_DEFAULTS.day_dim ? undefined : round(ambient.day_dim),
        min_lux:
          ambient.min_lux === undefined || round(ambient.min_lux) === AMBIENT_DEFAULTS.min_lux
            ? undefined
            : round(ambient.min_lux),
        max_lux:
          ambient.max_lux === undefined || round(ambient.max_lux) === AMBIENT_DEFAULTS.max_lux
            ? undefined
            : round(ambient.max_lux),
      }
    : undefined;
  const serializedViews = views?.length
    ? views.map((v) => ({
        name: v.name,
        icon: v.icon,
        position: point(v.position),
        target: point(v.target),
        ceiling_cut: v.ceiling_cut === undefined ? undefined : round(v.ceiling_cut),
      }))
    : undefined;
  const serializedPortals = portals?.length
    ? portals.map((p) => ({
        id: p.id,
        name: p.name === p.id ? undefined : p.name,
        splat: p.splat,
        anchor: point(p.anchor),
        offset: p.offset ? point(p.offset) : undefined,
        prefetch_distance: round(p.prefetch_distance),
        unload_distance: round(p.unload_distance),
        camera: p.camera && { position: point(p.camera.position), target: point(p.camera.target) },
      }))
    : undefined;
  const ordered = {
    type,
    splat,
    up: point(up),
    floor: floor === 0 ? undefined : round(floor),
    ceiling_cut: ceiling_cut === undefined ? undefined : round(ceiling_cut),
    aspect_ratio,
    lod: lod ? undefined : false,
    lod_scale: lod_scale === 1 ? undefined : round(lod_scale),
    sort_precision: sort_precision === 16 ? 16 : undefined,
    occlude_pins: occlude_pins ? true : undefined,
    camera: camera && { position: point(camera.position), target: point(camera.target) },
    ambient: serializedAmbient,
    views: serializedViews,
    portals: serializedPortals,
    lights: lights.length
      ? lights.map((b) => ({
          ...b,
          anchor: point(b.anchor),
          end: b.end ? point(b.end) : undefined,
          radius: round(b.radius),
          soft_edge: round(b.soft_edge),
          off_dim: round(b.off_dim),
          occlude: b.occlude ? true : undefined,
        }))
      : undefined,
    pins: pins.length ? pins.map((b) => ({ ...b, anchor: point(b.anchor) })) : undefined,
    ...rest,
  };
  // The round trip drops options left undefined, down to a cleared label on one pin.
  return JSON.parse(JSON.stringify(ordered));
}

/** Card YAML for the dashboard's code editor. */
export function toYaml(config: RoomTwinConfig): string {
  return yamlLines(toCardConfig(config), "").join("\n") + "\n";
}

/** Copies text, falling back to execCommand because HA over plain http is not a secure context. */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied; try the old way.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.select();
  // iOS Safari ignores select() on its own.
  area.setSelectionRange(0, text.length);
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
  }
}

// Configs are replaced, never changed in place, so each one's YAML only needs working out once.
const yamlCache = new WeakMap<RoomTwinConfig, string>();
function yamlOf(config: RoomTwinConfig): string {
  let yaml = yamlCache.get(config);
  if (yaml === undefined) yamlCache.set(config, (yaml = toYaml(config)));
  return yaml;
}

/** Applies a light patch and clears any stale baked occlusion_probe when geometry (anchor, end, radius) changed. */
export function patchLightBinding(binding: LightBinding, patch: Partial<LightBinding>): LightBinding {
  const geometryChanged =
    ("anchor" in patch && patch.anchor !== binding.anchor) ||
    ("end" in patch && patch.end !== binding.end) ||
    ("radius" in patch && patch.radius !== binding.radius);
  const next: LightBinding = { ...binding, ...patch };
  if (geometryChanged && !("occlusion_probe" in patch)) {
    delete next.occlusion_probe;
  }
  return next;
}

export const LIGHT_DOMAINS = new Set(["light", "switch"]);

export type Selected = Pick<BindingRef, "kind" | "index">;

/**
 * Where a selection lands after an undo or redo moved the config from `before` to `after`: on the
 * same binding wherever it now sits, by object identity. The binding itself only misses that when
 * the step replaced it, in which case the slot still holding that binding's earlier self keeps the
 * selection. A same-entity neighbour that slid into the slot doesn't: two bindings on one entity
 * can't swap places unnoticed.
 */
export function followSelection(selected: Selected | null, before: RoomTwinConfig, after: RoomTwinConfig): Selected | null {
  if (!selected) return null;
  // Config fields are plural: lights and pins.
  const list = selected.kind === "light" ? before.lights : before.pins;
  const next = selected.kind === "light" ? after.lights : after.pins;
  const was = list[selected.index];
  if (!was) return null;
  const moved = next.indexOf(was);
  if (moved >= 0) return { kind: selected.kind, index: moved };
  const landed = next[selected.index];
  return landed && landed.entity === was.entity && !list.includes(landed) ? selected : null;
}

/** Updates only `position` and `target` on a saved preset, preserving its name, icon, and ceiling_cut. */
export function patchViewAngle(views: CameraPreset[], index: number, view: CameraView): CameraPreset[] {
  return views.map((preset, i) => (i === index ? { ...preset, position: view.position, target: view.target } : preset));
}

/** Keeps a selected item index aligned across undo/redo when a list is added to, reordered, or edited. */
export function followIndexSelection<T>(
  selected: number | null,
  before: readonly T[] | undefined,
  after: readonly T[] | undefined,
): number | null {
  if (selected === null) return null;
  const list = before ?? [];
  const next = after ?? [];
  const was = list[selected];
  if (!was) return null;
  const moved = next.indexOf(was);
  if (moved >= 0) return moved;
  const landed = next[selected];
  return landed && !list.includes(landed) ? selected : null;
}

/** Keeps a selected camera preset aligned across undo/redo when views are added, reordered, or edited. */
export function followViewSelection(selected: number | null, before: RoomTwinConfig, after: RoomTwinConfig): number | null {
  return followIndexSelection(selected, before.views, after.views);
}

/** Keeps a selected portal aligned across undo/redo when portals are added, reordered, or edited. */
export function followPortalSelection(selected: number | null, before: RoomTwinConfig, after: RoomTwinConfig): number | null {
  return followIndexSelection(selected, before.portals, after.portals);
}

/** Generates a unique portal id not yet present in `existing`. */
export function nextPortalId(existing: readonly RoomPortal[], preferred?: string): string {
  const taken = new Set(existing.map((p) => p.id));
  const slug = (preferred ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = slug || "portal";
  if (slug && !taken.has(base)) return base;
  let n = 1;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** Builds a valid default portal config anchored at a tapped doorway point. */
export function createPortalDraft(anchor: Vec3, existing: readonly RoomPortal[]): RoomPortal {
  const id = nextPortalId(existing);
  return {
    id,
    name: `Portal ${existing.length + 1}`,
    splat: `/local/roomtwin/${id}.spz`,
    anchor,
    prefetch_distance: PORTAL_DEFAULTS.prefetch_distance,
    unload_distance: PORTAL_DEFAULTS.unload_distance,
  };
}

/** Patches a portal entry while preserving `unload_distance >= prefetch_distance >= 0.1`. */
export function patchPortal(portals: RoomPortal[], index: number, patch: Partial<RoomPortal>): RoomPortal[] {
  return portals.map((portal, i) => {
    if (i !== index) return portal;
    const next: RoomPortal = { ...portal, ...patch };
    next.prefetch_distance = Math.max(0.1, round(next.prefetch_distance, 3));
    next.unload_distance = Math.max(next.prefetch_distance, round(next.unload_distance, 3));
    return next;
  });
}

export interface HelperDetail {
  anchor: Vec3 | null;
  radius: number;
  /** The far end of a capsule light, when it has one. */
  end?: Vec3 | null;
  selected: Selected | null;
}

/**
 * Edit panel under the room. It owns the selection and tap mode; the card forwards taps on the
 * splat to `handlePick` and applies every `draft-changed` config to the live scene.
 */
export class RoomTwinEditor extends LitElement {
  static properties = {
    hass: { attribute: false },
    config: { attribute: false },
    dirty: { attribute: false },
    getView: { attribute: false },
    getRoomHeight: { attribute: false },
    getCeilingCut: { attribute: false },
    rebakeProbes: { attribute: false },
    save: { attribute: false },
    _selected: { state: true },
    _selectedView: { state: true },
    _selectedPortal: { state: true },
    _placingPortal: { state: true },
    _pending: { state: true },
    _floorPoints: { state: true },
    _stretching: { state: true },
    _entity: { state: true },
    _message: { state: true },
    _copied: { state: true },
    _saving: { state: true },
    _saveError: { state: true },
    _history: { state: true },
    _future: { state: true },
    _typing: { state: true },
    _viewTyping: { state: true },
    _portalTyping: { state: true },
    _ambientTyping: { state: true },
  };

  hass!: HomeAssistant;
  config!: RoomTwinConfig;
  /** The draft differs from the saved card config. */
  dirty = false;
  getView!: () => CameraView;
  /** Height of the room's top above the floor, from the splat itself. */
  getRoomHeight!: () => number;
  /** Currently active ceiling cut in the live scene (from either the card or an active view preset). */
  getCeilingCut?: () => number | undefined;
  /** Re-bakes directional visibility probes for all lights with `occlude: true`. */
  rebakeProbes?: () => number;
  private _selected: Selected | null = null;
  private _selectedView: number | null = null;
  private _selectedPortal: number | null = null;
  private _placingPortal = false;
  private _pending: Vec3 | null = null;
  private _floorPoints: Vec3[] | null = null;
  // While setting a capsule light's far end with a stage tap.
  private _stretching = false;
  private _entity = "";
  private _message = "";
  private _copied: "" | "ok" | "failed" = "";
  /** Writes the draft into the dashboard. Missing where the card can't save itself, like in the demo or a preview. */
  save?: () => Promise<void>;
  private _saving = false;
  private _saveError = "";
  private _history: RoomTwinConfig[] = [];
  private _future: RoomTwinConfig[] = [];
  /** Text as typed, so a live update can't strip a trailing space or an icon name that isn't finished. */
  private _typing: { for: Selected; key: "name" | "icon"; value: string } | null = null;
  private _viewTyping: { index: number; key: "name" | "icon"; value: string } | null = null;
  private _portalTyping: { index: number; key: "name" | "splat"; value: string } | null = null;
  private _ambientTyping: string | null = null;
  // A slider drag is one step to undo, not one per pixel.
  private dragging = "";
  // Sorted when the entity picker opens, not on every state update while it's open.
  private ids: string[] = [];
  // The button that was pressed goes away with its task, so focus moves back into the task.
  // Only to its first field when the keyboard pressed it: a phone would pop its keyboard up.
  private refocus: "" | "task" | "field" = "";

  connectedCallback(): void {
    super.connectedCallback();
    this.addEventListener("keydown", this.handleKey);
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    this.removeEventListener("keydown", this.handleKey);
  }

  /** The editor's shortcuts. The card forwards keys from a focused pin or the room here too. */
  handleKey = (e: KeyboardEvent): void => {
    const target = e.composedPath()[0] as HTMLElement;
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName ?? "");
    // Sliders and checkboxes have no undo of their own to leave alone.
    const text = typing && !(target instanceof HTMLInputElement && (target.type === "range" || target.type === "checkbox"));
    const command = e.ctrlKey || e.metaKey;
    // Layouts without Latin letters, like Cyrillic, still mean Ctrl+Z by the key where Z would be.
    const letter = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : e.code.replace(/^Key/, "").toLowerCase();
    if (e.key === "Escape" && (this._selected || this._selectedView !== null || this._selectedPortal !== null || this._placingPortal || this._pending || this._floorPoints || this._stretching)) {
      e.preventDefault();
      e.stopPropagation();
      this.endTask();
    } else if (command && letter === "s" && this.save) {
      e.preventDefault();
      if (this.dirty && !this._saving) void this.onSave();
    } else if (text) return;
    else if (command && (letter === "y" || (letter === "z" && e.shiftKey))) {
      e.preventDefault();
      this.redo();
    } else if (command && letter === "z") {
      e.preventDefault();
      this.undo();
    } else if ((e.key === "Delete" || e.key === "Backspace") && (this._selected || this._selectedView !== null || this._selectedPortal !== null) && !typing) {
      e.preventDefault();
      if (this._selected) this.removeSelected();
      else if (this._selectedView !== null) this.removeListEntry("views", this._selectedView);
      else this.removeListEntry("portals", this._selectedPortal);
    }
  };

  /** Moves the keyboard into the panel, for when it opens. */
  focusTask(): void {
    void this.updateComplete.then(() => this.renderRoot.querySelector<HTMLElement>(".task")?.focus({ preventScroll: true }));
  }

  /** A tap on the splat landed on `point` (capture coordinates), or on nothing solid when null. */
  handlePick(point: Vec3 | null): void {
    this._copied = "";
    if (!point) {
      this._message = "Nothing solid under that spot. Tap on a surface in the room.";
      return;
    }
    this._message = "";
    if (this._floorPoints) {
      const points = [...this._floorPoints, point];
      if (points.length < 3) {
        this._floorPoints = points;
        return;
      }
      this._floorPoints = null;
      try {
        const { up, floor } = floorFromPoints(points as [Vec3, Vec3, Vec3], this.getView().position);
        this.commit({ ...this.config, up, floor });
        this._message = "Floor set. The room is now upright with the floor at height 0.";
      } catch (err) {
        if (!(err instanceof CollinearError)) throw err;
        this._message = err.message;
      }
      return;
    }
    if (this._stretching) {
      this._stretching = false;
      this.refocus = "task";
      if (!this._selected) return;
      this.commit(this.withBinding("light", this._selected.index, { end: point }));
      this._message = "The light now stretches between its two dots.";
      return;
    }
    if (this._placingPortal) {
      this._placingPortal = false;
      const existing = this.config.portals ?? [];
      if (existing.length >= MAX_PORTALS) {
        this._message = `You can add at most ${MAX_PORTALS} portals.`;
        return;
      }
      const portal = createPortalDraft(point, existing);
      this.commit({ ...this.config, portals: [...existing, portal] });
      this._selectedPortal = existing.length;
      this._message = `Portal placed at [${point.join(", ")}]. Set its name and splat URL below.`;
      this.refocus = "field";
      return;
    }
    if (this._selected) {
      const { kind, index } = this._selected;
      this.commit(this.withBinding(kind, index, { anchor: point }));
      return;
    }
    if (this._selectedPortal !== null && this.config.portals?.[this._selectedPortal]) {
      this.commit(this.withPortal(this._selectedPortal, { anchor: point }));
      this._message = `Moved portal doorway to [${point.join(", ")}].`;
      return;
    }
    this._pending = point;
    this.ids = Object.keys(this.hass.states).sort();
  }

  /** Selects the binding for a pin tapped on the stage. */
  select(kind: "light" | "pin", index: number): void {
    this.clearTask();
    this._selected = { kind, index };
  }

  private clearTask(): void {
    this._selected = null;
    this._selectedView = null;
    this._selectedPortal = null;
    this._placingPortal = false;
    this._pending = null;
    this._floorPoints = null;
    this._stretching = false;
    this._entity = "";
    this._message = "";
    this._typing = null;
    this._viewTyping = null;
    this._portalTyping = null;
    this.dragging = "";
  }

  /** Clears the task from one of its own buttons or a key, keeping the keyboard in the panel. */
  private endTask(): void {
    this.clearTask();
    this.refocus = "task";
  }

  protected updated(changed: PropertyValues): void {
    if (changed.has("_pending") && this._pending) this.focusEntityField();
    else if (this.refocus) {
      const task = this.renderRoot.querySelector<HTMLElement>(".task");
      ((this.refocus === "field" && task?.querySelector<HTMLElement>("input, ha-entity-picker, ha-icon-picker")) || task)?.focus();
    }
    this.refocus = "";
    if (changed.has("_selected") || changed.has("_selectedPortal") || changed.has("_pending") || changed.has("_stretching") || changed.has("config")) {
      this.dispatchEvent(new CustomEvent<HelperDetail>("helper-changed", { detail: this.helper() }));
    }
  }

  /** Focuses the entity field after a pick. ha-entity-picker keeps its input in a shadow root of its own. */
  private focusEntityField(): void {
    void this.updateComplete.then(() => {
      const el = this.renderRoot.querySelector<HTMLElement>("input.entity, ha-entity-picker");
      el?.focus();
      if (el && el.tagName !== "INPUT" && document.activeElement !== el) {
        (el.shadowRoot?.querySelector("input") as HTMLElement | null)?.focus();
      }
    });
  }

  private helper(): HelperDetail {
    if (this._pending) return { anchor: this._pending, radius: 0, selected: null };
    const portal = this.selectedPortal();
    if (portal) return { anchor: portal.anchor, radius: 0, selected: null };
    const binding = this.selectedBinding();
    if (this._stretching && binding) return { ...this.shapeOf(binding), selected: null };
    if (!binding) return { anchor: null, radius: 0, selected: null };
    return { ...this.shapeOf(binding), selected: this._selected };
  }

  /** The helper ring for a binding: a bare point for a pin, the shape for a light. */
  private shapeOf(binding: LightBinding | PinBinding): { anchor: Vec3; radius: number; end?: Vec3 | null } {
    if (!("radius" in binding)) return { anchor: binding.anchor, radius: 0 };
    return { anchor: binding.anchor, radius: binding.radius, end: binding.end ?? null };
  }

  private selectedBinding(): LightBinding | PinBinding | undefined {
    if (!this._selected) return undefined;
    const { kind, index } = this._selected;
    return kind === "light" ? this.config.lights[index] : this.config.pins[index];
  }

  private withBinding(kind: "light" | "pin", index: number, patch: Partial<LightBinding & PinBinding>): RoomTwinConfig {
    if (kind === "light") {
      return { ...this.config, lights: this.config.lights.map((b, i) => (i === index ? patchLightBinding(b, patch) : b)) };
    }
    return { ...this.config, pins: this.config.pins.map((b, i) => (i === index ? { ...b, ...patch } : b)) };
  }

  private commit(config: RoomTwinConfig, drag = ""): void {
    if (!drag || drag !== this.dragging) this._history = [...this.steps(), this.config];
    this._future = [];
    this.dragging = drag;
    this.show(config);
  }

  /** The undo history, minus a last step that changed nothing, like a slider let go where it started. */
  private steps(): RoomTwinConfig[] {
    const last = this._history[this._history.length - 1];
    return last && yamlOf(last) === yamlOf(this.config) ? this._history.slice(0, -1) : this._history;
  }

  private undo(): void {
    const steps = this.steps();
    const previous = steps[steps.length - 1];
    if (!previous) return;
    this._history = steps.slice(0, -1);
    this._future = [...this._future, this.config];
    this.restore(previous);
  }

  private redo(): void {
    const next = this._future[this._future.length - 1];
    if (!next) return;
    this._history = [...this.steps(), this.config];
    this._future = this._future.slice(0, -1);
    this.restore(next);
  }

  private restore(config: RoomTwinConfig): void {
    const before = this.config;
    this.dragging = "";
    this._typing = null;
    this._viewTyping = null;
    this._portalTyping = null;
    this._ambientTyping = null;
    this._message = "";
    this.show(config);
    // Undoing a removal shifts the indexes, so the selection follows the binding itself.
    this._selected = followSelection(this._selected, before, config);
    this._selectedView = followViewSelection(this._selectedView, before, config);
    this._selectedPortal = followPortalSelection(this._selectedPortal, before, config);
  }

  private endDrag(): void {
    this.dragging = "";
  }

  private show(config: RoomTwinConfig): void {
    this.config = config;
    this._copied = "";
    this._saveError = "";
    this.dispatchEvent(new CustomEvent<RoomTwinConfig>("draft-changed", { detail: config }));
  }

  private add(kind: "light" | "pin", e: { detail: number }): void {
    if (!this._pending) return;
    const entity = this._entity.trim();
    const anchor = this._pending;
    if (kind === "light") {
      const { radius, softEdge } = roomRanges(this.getRoomHeight());
      // Rooms captured at a tiny scale would otherwise start below the smallest radius the card accepts.
      const light = { entity, anchor, radius: Math.max(radius, 0.01), soft_edge: softEdge, off_dim: LIGHT_DEFAULTS.off_dim };
      this.commit({ ...this.config, lights: [...this.config.lights, light] });
      this._selected = { kind, index: this.config.lights.length - 1 };
    } else {
      this.commit({ ...this.config, pins: [...this.config.pins, { entity, anchor }] });
      this._selected = { kind, index: this.config.pins.length - 1 };
    }
    this._pending = null;
    this._entity = "";
    this._message = "";
    this.refocus = e.detail === 0 ? "field" : "task";
  }

  private removeSelected(): void {
    if (!this._selected) return;
    const { kind, index } = this._selected;
    this.endTask();
    if (kind === "light") this.commit({ ...this.config, lights: this.config.lights.filter((_, i) => i !== index) });
    else this.commit({ ...this.config, pins: this.config.pins.filter((_, i) => i !== index) });
  }

  private selectListEntry(kind: "view" | "portal", index: number): void {
    this.clearTask();
    if (kind === "view") this._selectedView = index;
    else this._selectedPortal = index;
  }

  private removeListEntry(key: "views" | "portals", index: number | null): void {
    const list = this.config[key];
    if (index === null || !list) return;
    const next = list.filter((_, i) => i !== index);
    this.endTask();
    this.commit({ ...this.config, [key]: next.length ? next : undefined });
  }

  private selectedViewPreset(): CameraPreset | undefined {
    return this._selectedView !== null ? this.config.views?.[this._selectedView] : undefined;
  }

  private withView(index: number, patch: Partial<CameraPreset>): RoomTwinConfig {
    const views = (this.config.views ?? []).map((v, i) => (i === index ? { ...v, ...patch } : v));
    return { ...this.config, views };
  }

  private saveCurrentView(): void {
    const existing = this.config.views ?? [];
    if (existing.length >= MAX_VIEWS) return;
    const { position, target } = this.getView();
    const activeCut = this.getCeilingCut ? this.getCeilingCut() : this.config.ceiling_cut;
    const preset: CameraPreset = {
      name: `View ${existing.length + 1}`,
      position,
      target,
      ...(activeCut !== undefined ? { ceiling_cut: activeCut } : {}),
    };
    this.clearTask();
    this.commit({ ...this.config, views: [...existing, preset] });
    this._selectedView = existing.length;
    this.refocus = "field";
  }

  private updateSelectedViewAngle(): void {
    if (this._selectedView === null || !this.config.views) return;
    this.commit({ ...this.config, views: patchViewAngle(this.config.views, this._selectedView, this.getView()) });
    this._message = "Updated this view's camera angle.";
  }

  private moveSelectedView(delta: -1 | 1): void {
    if (this._selectedView === null || !this.config.views) return;
    const from = this._selectedView;
    const to = from + delta;
    if (to < 0 || to >= this.config.views.length) return;
    const views = [...this.config.views];
    [views[from], views[to]] = [views[to], views[from]];
    this._selectedView = to;
    this.commit({ ...this.config, views });
  }

  private previewSelectedView(): void {
    if (this._selectedView === null) return;
    this.dispatchEvent(new CustomEvent<number>("preview-view", { detail: this._selectedView }));
  }

  private startPortalPlacement(): void {
    this.clearTask();
    this._placingPortal = true;
    this.refocus = "task";
  }

  private selectedPortal(): RoomPortal | undefined {
    return this._selectedPortal !== null ? this.config.portals?.[this._selectedPortal] : undefined;
  }

  private withPortal(index: number, patch: Partial<RoomPortal>): RoomTwinConfig {
    if (!this.config.portals) return this.config;
    return { ...this.config, portals: patchPortal(this.config.portals, index, patch) };
  }

  private saveSelectedPortalCamera(): void {
    if (this._selectedPortal === null || !this.config.portals) return;
    this.commit(this.withPortal(this._selectedPortal, { camera: this.getView() }));
    this._message = "Saved the current camera as this portal's landing view.";
  }

  private clearSelectedPortalCamera(): void {
    if (this._selectedPortal === null || !this.config.portals) return;
    this.commit(this.withPortal(this._selectedPortal, { camera: undefined }));
    this._message = "Cleared portal camera. Clicking this portal glides toward the doorway.";
  }

  private onRebakeProbes(): void {
    if (!this.rebakeProbes) return;
    const count = this.rebakeProbes();
    this._message =
      count > 0
        ? `Re-baked ${count} occlusion probe${count === 1 ? "" : "s"}.`
        : "No lights have occlusion probes enabled.";
  }

  private defaultAmbientEntity(): string {
    if ("sun.sun" in this.hass.states) return "sun.sun";
    const lux = Object.values(this.hass.states).find(
      (s) => domainOf(s.entity_id) === "sensor" && s.attributes.device_class === "illuminance",
    );
    return lux?.entity_id ?? "sun.sun";
  }

  private ambientCandidates(): string[] {
    const ids = Object.keys(this.hass.states).filter((id) => {
      const domain = domainOf(id);
      return domain === "sun" || domain === "sensor";
    });
    return ids.sort((a, b) => (a === "sun.sun" ? -1 : b === "sun.sun" ? 1 : a.localeCompare(b)));
  }

  private toggleAmbient(enabled: boolean): void {
    this._ambientTyping = null;
    if (!enabled) {
      this.commit({ ...this.config, ambient: undefined });
      return;
    }
    this.commit({
      ...this.config,
      ambient: { entity: this.defaultAmbientEntity(), ...AMBIENT_DEFAULTS },
    });
  }

  private withAmbient(patch: Partial<AmbientConfig>): RoomTwinConfig {
    if (!this.config.ambient) return this.config;
    return { ...this.config, ambient: { ...this.config.ambient, ...patch } };
  }

  private ambientEntityField(ambient: AmbientConfig) {
    const onCommit = (raw: string) => {
      const value = raw.trim();
      if (!ENTITY_ID.test(value)) return;
      this._message = "";
      this.commit(this.withAmbient({ entity: value }), "ambient:entity");
    };
    if (customElements.get("ha-entity-picker")) {
      return html`<label class="slider"
        ><span>Daylight entity</span
        ><ha-entity-picker
          .hass=${this.hass}
          .value=${ambient.entity}
          .includeDomains=${["sun", "sensor"]}
          label="Daylight entity"
          allow-custom-entity
          @value-changed=${(e: CustomEvent<{ value: string }>) => {
            if (e.detail.value) onCommit(e.detail.value);
          }}
        ></ha-entity-picker
      ></label>`;
    }
    const typed = this._ambientTyping ?? ambient.entity;
    const candidates = this.ambientCandidates();
    return html`<label class="slider"
        ><span>Daylight entity</span
        ><input
          list="ambient-entities"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          placeholder="sun.sun"
          .value=${live(typed)}
          @input=${(e: Event) => {
            const value = (e.target as HTMLInputElement).value;
            this._ambientTyping = value;
            onCommit(value);
          }}
          @change=${(e: Event) => {
            const value = (e.target as HTMLInputElement).value.trim();
            this.endDrag();
            if (!ENTITY_ID.test(value)) {
              this._message = `${value || "That"} is not an entity id. Use sun.sun or a sensor like sensor.room_lux.`;
              this._ambientTyping = null;
              return;
            }
            this._ambientTyping = null;
          }}
        /></label
      ><datalist id="ambient-entities">
        ${candidates.map((id) => {
          const name = this.hass.states[id]?.attributes.friendly_name ?? "";
          return html`<option value=${id}>${name}</option>`;
        })}
      </datalist>`;
  }

  private viewIconField(index: number, preset: CameraPreset) {
    const commit = (value: string) => this.commit(this.withView(index, { icon: value.trim() || undefined }), `view-icon:${index}`);
    if (customElements.get("ha-icon-picker")) {
      return html`<label class="slider"
        ><span>Icon</span
        ><ha-icon-picker
          .value=${preset.icon ?? ""}
          label="Icon"
          @value-changed=${(e: CustomEvent<{ value: string }>) => commit(e.detail.value)}
        ></ha-icon-picker
      ></label>`;
    }
    const typed = this._viewTyping?.index === index && this._viewTyping.key === "icon" ? this._viewTyping.value : undefined;
    return html`<label class="slider"
      ><span>Icon</span
      ><input
        .value=${live(typed ?? preset.icon ?? "")}
        placeholder="mdi:sofa (optional)"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        @input=${(e: Event) => {
          const raw = (e.target as HTMLInputElement).value;
          const value = raw.trim();
          this._viewTyping = { index, key: "icon", value: raw };
          if (value && !ICON.test(value)) return;
          this._message = "";
          commit(value);
        }}
        @change=${(e: Event) => {
          const value = (e.target as HTMLInputElement).value.trim();
          this.endDrag();
          if (value && !ICON.test(value)) {
            this._message = `${value} is not an icon name. Icons look like mdi:sofa.`;
            commit("");
            this._viewTyping = null;
            return;
          }
          this._viewTyping = null;
        }}
    /></label>`;
  }

  private async copy(): Promise<void> {
    this._saveError = "";
    this._copied = (await copyText(yamlOf(this.config))) ? "ok" : "failed";
  }

  private async onSave(): Promise<void> {
    this._saving = true;
    this._copied = "";
    this._saveError = "";
    try {
      await this.save!();
    } catch (err) {
      this._saveError = err instanceof SaveError ? err.message : `Couldn't save: ${(err as Error)?.message ?? err}.`;
    } finally {
      this._saving = false;
    }
  }

  private close(): void {
    this.clearTask();
    this.dispatchEvent(new CustomEvent("editor-closed"));
  }

  private discard(): void {
    this.clearTask();
    this._copied = "";
    this._saveError = "";
    // The card puts the saved config back, which makes this one more step to undo.
    this._history = [...this.steps(), this.config];
    this._future = [];
    this.dispatchEvent(new CustomEvent("draft-discarded"));
  }

  private name(entity: string): string {
    const name = this.hass.states[entity]?.attributes.friendly_name;
    return name ? `${name} (${entity})` : entity;
  }

  private slider(label: string, key: "radius" | "soft_edge" | "off_dim", min: number, max: number, step: number) {
    const binding = this.selectedBinding() as LightBinding;
    const index = this._selected!.index;
    return html`<label class="slider">
      <span>${label}</span>
      <input
        type="range"
        min=${Math.min(min, binding[key])}
        max=${Math.max(max, binding[key])}
        step=${step}
        .value=${String(binding[key])}
        @input=${(e: Event) =>
          this.commit(this.withBinding("light", index, { [key]: Number((e.target as HTMLInputElement).value) }), `${key}:${index}`)}
        @change=${this.endDrag}
      />
      <output>${binding[key]}</output>
    </label>`;
  }

  private textField(label: string, key: "name" | "icon", placeholder: string) {
    const selected = this._selected!;
    const typed = this._typing?.for === selected && this._typing.key === key ? this._typing.value : undefined;
    return html`<label class="slider"
      ><span>${label}</span
      ><input
        .value=${live(typed ?? this.selectedBinding()?.[key] ?? "")}
        placeholder=${placeholder}
        autocapitalize=${key === "icon" ? "off" : nothing}
        autocorrect=${key === "icon" ? "off" : nothing}
        spellcheck=${key === "icon" ? "false" : nothing}
        @input=${(e: Event) => {
          const typed = (e.target as HTMLInputElement).value;
          const value = typed.trim();
          this._typing = { for: selected, key, value: typed };
          if (key === "icon" && value && !ICON.test(value)) return;
          this._message = "";
          this.commit(this.withBinding(selected.kind, selected.index, { [key]: value || undefined }), `${key}:${selected.kind}:${selected.index}`);
        }}
        @change=${(e: Event) => {
          const value = (e.target as HTMLInputElement).value.trim();
          this.endDrag();
          if (key === "icon" && value && !ICON.test(value)) {
            this._message = `${value} is not an icon name. Icons look like mdi:lamp.`;
            this.commit(this.withBinding(selected.kind, selected.index, { icon: undefined }));
            return;
          }
          this._typing = null;
        }}
    /></label>`;
  }

  /** Enter adds the entity where it fits: a light or switch as a light, anything else as a pin. */
  private onEntityKey(e: KeyboardEvent): void {
    if (e.key !== "Enter") return;
    const entity = this._entity.trim();
    if (!ENTITY_ID.test(entity)) return;
    e.preventDefault();
    this.add(LIGHT_DOMAINS.has(domainOf(entity)) ? "light" : "pin", e);
  }

  /** The entity field: Home Assistant's own searching picker, or a plain input with a suggestion list. */
  private entityField(placed: Set<string>) {
    const onValue = (value: string) => {
      this._entity = value;
      this.requestUpdate();
    };
    if (customElements.get("ha-entity-picker")) {
      return html`<ha-entity-picker
        class="entity"
        .hass=${this.hass}
        .value=${this._entity}
        label="Entity"
        allow-custom-entity
        @value-changed=${(e: CustomEvent<{ value: string }>) => onValue(e.detail.value)}
      ></ha-entity-picker>`;
    }
    return html`<input
        class="entity"
        list="entities"
        aria-label="Entity id"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        placeholder="light.floor_lamp"
        .value=${this._entity}
        @input=${(e: Event) => onValue((e.target as HTMLInputElement).value)}
        @keydown=${this.onEntityKey}
      />
      <datalist id="entities">
        ${this.ids.map((id) => {
          const name = this.hass.states[id]?.attributes.friendly_name ?? "";
          return html`<option value=${id}>${placed.has(id) ? `${name} (already in this room)`.trimStart() : name}</option>`;
        })}
      </datalist>`;
  }

  /** The icon field: Home Assistant's own icon picker, or a plain input that checks the name as it's typed. */
  private iconField(selected: Selected, placeholder: string) {
    const commit = (value: string) =>
      this.commit(this.withBinding(selected.kind, selected.index, { icon: value.trim() || undefined }), `icon:${selected.kind}:${selected.index}`);
    if (customElements.get("ha-icon-picker")) {
      return html`<label class="slider"
        ><span>Icon</span
        ><ha-icon-picker
          .value=${this.selectedBinding()?.icon ?? ""}
          label="Icon"
          @value-changed=${(e: CustomEvent<{ value: string }>) => commit(e.detail.value)}
      /></label>`;
    }
    return this.textField("Icon", "icon", placeholder);
  }

  /** Custom tactile switch matching the Booyaka v3 design system (zero OS blue checkbox chrome). */
  private toggleSwitch(label: string, checked: boolean, onChange: (checked: boolean) => void, sub?: string) {
    return html`<label class="switch-row">
      <span class="switch-copy">
        <span class="switch-title">${label}</span>
        ${sub ? html`<span class="switch-sub">${sub}</span>` : nothing}
      </span>
      <span class="sw-control">
        <input class="sw-input" type="checkbox" .checked=${checked} @change=${(e: Event) => onChange((e.target as HTMLInputElement).checked)} />
        <span class="sw-track"><span class="sw-thumb"></span></span>
      </span>
    </label>`;
  }

  private renderTask() {
    if (this._floorPoints) {
      return html`<p>Tap ${3 - this._floorPoints.length} more point${this._floorPoints.length === 2 ? "" : "s"} on the floor, spread out.</p>
        <div class="row"><button @click=${this.endTask}>Cancel</button></div>`;
    }
    if (this._placingPortal) {
      return html`<p>Tap the doorway in the room where this portal leads.</p>
        <div class="row"><button @click=${this.endTask}>Cancel</button></div>`;
    }
    if (this._stretching) {
      return html`<p>Tap where <strong>${this.name(this.selectedBinding()?.entity ?? "the light")}</strong> should reach. It lights the stretch from where it is to there, for stairs and hallways.</p>
        <div class="row"><button @click=${this.endTask}>Cancel</button></div>`;
    }
    if (this._pending) {
      const entity = this._entity.trim();
      const valid = ENTITY_ID.test(entity);
      const known = valid && entity in this.hass.states;
      const placed = new Set(bindingRefs(this.config).map((b) => b.entity));
      return html`<p>New point at [${this._pending.join(", ")}]. Which entity goes here?</p>
        ${this.entityField(placed)}
        ${entity && !valid
          ? html`<p class="note">Entity ids look like light.floor_lamp: a domain, a dot, then lowercase letters, digits and underscores.</p>`
          : valid && !known
            ? html`<p class="note">${entity} is not in Home Assistant right now. It will show as a grey pin.</p>`
            : nothing}
        <div class="row">
          <button ?disabled=${!valid || !LIGHT_DOMAINS.has(domainOf(entity))} @click=${(e: MouseEvent) => this.add("light", e)}>Add as light</button>
          <button ?disabled=${!valid} @click=${(e: MouseEvent) => this.add("pin", e)}>Add as pin</button>
          <button @click=${this.endTask}>Cancel</button>
        </div>`;
    }
    const view = this.selectedViewPreset();
    if (view && this._selectedView !== null) {
      const idx = this._selectedView;
      const views = this.config.views ?? [];
      const { step, cutMax, suggestedCut } = roomRanges(this.getRoomHeight());
      const typedName = this._viewTyping?.index === idx && this._viewTyping.key === "name" ? this._viewTyping.value : undefined;
      return html`<p><strong>View: ${view.name}</strong>. Orbit the room and press Update angle to change where it looks.</p>
        <label class="slider"
          ><span>Name</span
          ><input
            .value=${live(typedName ?? view.name)}
            placeholder="Overview"
            @input=${(e: Event) => {
              const raw = (e.target as HTMLInputElement).value;
              const value = raw.trim();
              this._viewTyping = { index: idx, key: "name", value: raw };
              if (!value) return;
              this._message = "";
              this.commit(this.withView(idx, { name: value }), `view-name:${idx}`);
            }}
            @change=${(e: Event) => {
              const value = (e.target as HTMLInputElement).value.trim();
              this.endDrag();
              if (!value) {
                this._message = "View names cannot be empty.";
              }
              this._viewTyping = null;
            }}
        /></label>
        ${this.viewIconField(idx, view)}
        <div class="slider">
          <label class="sw-inline">
            <span class="sw-control sw-compact">
              <input
                class="sw-input"
                type="checkbox"
                .checked=${view.ceiling_cut !== undefined}
                @change=${(e: Event) =>
                  this.commit(
                    this.withView(idx, {
                      ceiling_cut: (e.target as HTMLInputElement).checked ? (this.config.ceiling_cut ?? suggestedCut) : undefined,
                    }),
                  )}
              />
              <span class="sw-track"><span class="sw-thumb"></span></span>
            </span>
            <span>View ceiling cut</span>
          </label>
          <input
            type="range"
            min=${Math.min(step * 10, view.ceiling_cut ?? Infinity)}
            max=${Math.max(cutMax, view.ceiling_cut ?? 0)}
            step=${step}
            ?disabled=${view.ceiling_cut === undefined}
            aria-label="View ceiling cut height"
            .value=${String(view.ceiling_cut ?? this.config.ceiling_cut ?? suggestedCut)}
            @input=${(e: Event) =>
              this.commit(this.withView(idx, { ceiling_cut: Number((e.target as HTMLInputElement).value) }), `view-cut:${idx}`)}
            @change=${this.endDrag}
          />
          <output>${view.ceiling_cut === undefined ? "inherit" : `${view.ceiling_cut} m`}</output>
        </div>
        <div class="row">
          <button @click=${this.updateSelectedViewAngle}>Update angle</button>
          <button @click=${this.previewSelectedView}>Go to view</button>
          <button ?disabled=${idx === 0} @click=${() => this.moveSelectedView(-1)}>Move left</button>
          <button ?disabled=${idx >= views.length - 1} @click=${() => this.moveSelectedView(1)}>Move right</button>
          <button @click=${this.endTask}>Done</button>
          <button class="danger" @click=${() => this.removeListEntry("views", this._selectedView)}>Remove</button>
        </div>`;
    }
    const portal = this.selectedPortal();
    if (portal && this._selectedPortal !== null) {
      const idx = this._selectedPortal;
      const typedName = this._portalTyping?.index === idx && this._portalTyping.key === "name" ? this._portalTyping.value : undefined;
      const typedSplat = this._portalTyping?.index === idx && this._portalTyping.key === "splat" ? this._portalTyping.value : undefined;
      return html`<p><strong>Portal: ${portal.name}</strong> at [${portal.anchor.join(", ")}]. Tap the room to move the doorway. ${portal.camera ? "Custom camera saved." : "Uses automatic doorway glide."}</p>
        <label class="slider"
          ><span>Name</span
          ><input
            .value=${live(typedName ?? portal.name)}
            placeholder=${portal.id}
            @input=${(e: Event) => {
              const raw = (e.target as HTMLInputElement).value;
              const value = raw.trim();
              this._portalTyping = { index: idx, key: "name", value: raw };
              this._message = "";
              this.commit(this.withPortal(idx, { name: value || portal.id }), `portal-name:${idx}`);
            }}
            @change=${() => {
              this.endDrag();
              this._portalTyping = null;
            }}
        /></label>
        <label class="slider"
          ><span>Splat URL</span
          ><input
            .value=${live(typedSplat ?? portal.splat)}
            placeholder="/local/roomtwin/kitchen.spz"
            autocapitalize="off"
            autocorrect="off"
            spellcheck="false"
            @input=${(e: Event) => {
              const raw = (e.target as HTMLInputElement).value;
              const value = raw.trim();
              this._portalTyping = { index: idx, key: "splat", value: raw };
              if (!value || !SPLAT_EXTENSIONS.includes(splatExtension(value))) return;
              this._message = "";
              this.commit(this.withPortal(idx, { splat: value }), `portal-splat:${idx}`);
            }}
            @change=${(e: Event) => {
              const value = (e.target as HTMLInputElement).value.trim();
              this.endDrag();
              if (!value || !SPLAT_EXTENSIONS.includes(splatExtension(value))) {
                this._message = `Splat URL must end in ${SPLAT_EXTENSIONS.map((ext) => "." + ext).join(", ")}.`;
                return;
              }
              this._message = "";
              this._portalTyping = null;
            }}
        /></label>
        <label class="slider">
          <span>Prefetch distance</span>
          <input
            type="number"
            min="0.1"
            step="0.1"
            .value=${String(portal.prefetch_distance)}
            @change=${(e: Event) => {
              const val = Number((e.target as HTMLInputElement).value);
              if (!Number.isFinite(val) || val < 0.1) {
                this._message = "Prefetch distance must be at least 0.1.";
                return;
              }
              const nextConfig = this.withPortal(idx, { prefetch_distance: val });
              const adjusted = nextConfig.portals?.[idx];
              this._message =
                adjusted && adjusted.unload_distance > portal.unload_distance
                  ? `Unload distance adjusted to ${adjusted.unload_distance} m to stay at least prefetch distance.`
                  : "";
              this.commit(nextConfig);
            }}
          />
          <output>m</output>
        </label>
        <label class="slider">
          <span>Unload distance</span>
          <input
            type="number"
            min=${String(portal.prefetch_distance)}
            step="0.1"
            .value=${String(portal.unload_distance)}
            @change=${(e: Event) => {
              const val = Number((e.target as HTMLInputElement).value);
              if (!Number.isFinite(val) || val < portal.prefetch_distance) {
                this._message = `Unload distance must be at least ${portal.prefetch_distance}.`;
                return;
              }
              this._message = "";
              this.commit(this.withPortal(idx, { unload_distance: val }));
            }}
          />
          <output>m</output>
        </label>
        <div class="row">
          <button @click=${this.saveSelectedPortalCamera}>Save current camera</button>
          ${portal.camera ? html`<button @click=${this.clearSelectedPortalCamera}>Clear camera</button>` : nothing}
          <button @click=${this.endTask}>Done</button>
          <button class="danger" @click=${() => this.removeListEntry("portals", this._selectedPortal)}>Remove</button>
        </div>`;
    }
    const binding = this.selectedBinding();
    if (binding && this._selected) {
      const ranges = roomRanges(this.getRoomHeight());
      const light = this._selected.kind === "light" ? (binding as LightBinding) : null;
      return html`<p><strong>${this.name(binding.entity)}</strong>. Tap the room to move it.</p>
        ${light
          ? html`${this.slider("Radius (m)", "radius", Math.max(0.01, ranges.step * 10), ranges.radiusMax, ranges.step)}
            ${this.slider("Soft edge (m)", "soft_edge", 0, ranges.softEdgeMax, ranges.step)}
            ${this.slider("Brightness when off", "off_dim", 0, 1, 0.01)}
            ${this.toggleSwitch(
              "Stop light at walls (occlusion probe)",
              !!light.occlude,
              (checked) =>
                this.commit(
                  this.withBinding("light", this._selected!.index, {
                    occlude: checked ? true : undefined,
                    occlusion_probe: checked ? light.occlusion_probe : undefined,
                  }),
                ),
              "Bakes a directional visibility probe so this lamp does not bleed through walls.",
            )}
            <div class="row">
              <button
                @click=${() => {
                  // Keeps the selection: the far end is set on this light.
                  this._pending = null;
                  this._floorPoints = null;
                  this._stretching = true;
                }}
              >
                ${light.end ? "Move the far end" : "Stretch along the room"}
              </button>
              ${light.end
                ? html`<button @click=${() => this.commit(this.withBinding("light", this._selected!.index, { end: undefined }))}>Make it round</button>`
                : nothing}
            </div>`
          : nothing}
        ${this.textField("Label", "name", this.hass.states[binding.entity]?.attributes.friendly_name ?? "")}
        ${this.iconField(this._selected, String(this.hass.states[binding.entity]?.attributes.icon ?? "The entity's icon"))}
        <div class="row">
          <button @click=${this.endTask}>Done</button>
          <button class="danger" @click=${this.removeSelected}>Remove</button>
        </div>`;
    }
    return html`<p>Tap the room to place a light or a pin. Tap an existing pin to select it.</p>`;
  }

  private footerNote() {
    if (this._saveError) {
      return html`<p class="note error" role="alert">${this._saveError} Copy the YAML into the card's code editor instead.</p>`;
    }
    if (this._copied === "ok") {
      return html`<p class="note" role="status">Copied. Paste it over this card's config, in the card's code editor or the dashboard's YAML file, and save.</p>`;
    }
    if (!this.dirty) return nothing;
    return html`<p class="note">
      ${this.save
        ? "Changes live only in this browser tab until you save."
        : "Changes live only in this browser tab until you copy the YAML into the card and save."}
    </p>`;
  }

  protected render() {
    const cut = this.config.ceiling_cut;
    const { step, cutMax, suggestedCut } = roomRanges(this.getRoomHeight());
    const bindings = bindingRefs(this.config);
    const views = this.config.views ?? [];
    const ambient = this.config.ambient;
    const isLuxSensor = ambient && domainOf(ambient.entity) === "sensor";
    return html`
      <section class="task" tabindex="-1">
        ${this.renderTask()}
        <p class="note" role="status">${this._message}</p>
      </section>
      ${bindings.length
        ? html`<h3>01 / In this room</h3>
          <section class="chips">
            ${bindings.map(
              (b) => html`<button
                class=${this._selected?.kind === b.kind && this._selected.index === b.index ? "chip selected" : "chip"}
                aria-pressed=${String(this._selected?.kind === b.kind && this._selected.index === b.index)}
                @click=${() => this.select(b.kind, b.index)}
              >
                <svg class=${b.kind} viewBox="0 0 24 24" aria-hidden="true"><path d=${b.kind === "light" ? MDI_LIGHTBULB : MDI_MAP_MARKER}></path></svg>
                ${b.name ?? this.hass.states[b.entity]?.attributes.friendly_name ?? b.entity}
              </button>`,
            )}
          </section>`
        : nothing}
      <h3>02 / Views</h3>
      <section class="room">
        ${views.length
          ? html`<div class="chips">
              ${views.map(
                (v, i) => html`<button
                  class=${this._selectedView === i ? "chip selected" : "chip"}
                  aria-pressed=${String(this._selectedView === i)}
                  @click=${() => this.selectListEntry("view", i)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d=${MDI_CAMERA}></path></svg>
                  ${v.name}
                </button>`,
              )}
            </div>`
          : nothing}
        <div class="row">
          <button ?disabled=${views.length >= MAX_VIEWS} @click=${this.saveCurrentView}>Save current view as preset</button>
        </div>
      </section>
      <h3>03 / Ambient daylight</h3>
      <section class="room">
        ${this.toggleSwitch(
          "Follow daylight (sun or illuminance sensor)",
          !!ambient,
          (checked) => this.toggleAmbient(checked),
          "Dims the room smoothly at night while compensating active lamps.",
        )}
        ${ambient
          ? html`${this.ambientEntityField(ambient)}
              <label class="slider">
                <span>Night brightness</span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  .value=${String(ambient.night_dim)}
                  @input=${(e: Event) =>
                    this.commit(this.withAmbient({ night_dim: Number((e.target as HTMLInputElement).value) }), "ambient:night_dim")}
                  @change=${this.endDrag}
                />
                <output>${ambient.night_dim}</output>
              </label>
              <label class="slider">
                <span>Day brightness</span>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.01"
                  .value=${String(ambient.day_dim)}
                  @input=${(e: Event) =>
                    this.commit(this.withAmbient({ day_dim: Number((e.target as HTMLInputElement).value) }), "ambient:day_dim")}
                  @change=${this.endDrag}
                />
                <output>${ambient.day_dim}</output>
              </label>
              ${isLuxSensor
                ? html`<label class="slider">
                      <span>Dark below (lx)</span>
                      <input
                        type="number"
                        min="0"
                        step="1"
                        .value=${String(ambient.min_lux ?? AMBIENT_DEFAULTS.min_lux)}
                        @change=${(e: Event) => {
                          const val = Number((e.target as HTMLInputElement).value);
                          const max = ambient.max_lux ?? AMBIENT_DEFAULTS.max_lux;
                          if (!Number.isFinite(val) || val < 0 || val >= max) {
                            this._message = `Dark below must be at least 0 and less than ${max} lx.`;
                            return;
                          }
                          this._message = "";
                          this.commit(this.withAmbient({ min_lux: val }));
                        }}
                      />
                      <output>lx</output>
                    </label>
                    <label class="slider">
                      <span>Bright above (lx)</span>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        .value=${String(ambient.max_lux ?? AMBIENT_DEFAULTS.max_lux)}
                        @change=${(e: Event) => {
                          const val = Number((e.target as HTMLInputElement).value);
                          const min = ambient.min_lux ?? AMBIENT_DEFAULTS.min_lux;
                          if (!Number.isFinite(val) || val <= min) {
                            this._message = `Bright above must be greater than ${min} lx.`;
                            return;
                          }
                          this._message = "";
                          this.commit(this.withAmbient({ max_lux: val }));
                        }}
                      />
                      <output>lx</output>
                    </label>`
                : nothing}`
          : nothing}
      </section>
      <h3>04 / Portals</h3>
      <section class="room">
        ${(this.config.portals ?? []).length
          ? html`<div class="chips">
              ${(this.config.portals ?? []).map(
                (p, i) => html`<button
                  class=${this._selectedPortal === i ? "chip selected" : "chip"}
                  aria-pressed=${String(this._selectedPortal === i)}
                  @click=${() => this.selectListEntry("portal", i)}
                >
                  <svg viewBox="0 0 24 24" aria-hidden="true"><path d=${MDI_DOOR}></path></svg>
                  ${p.name}
                </button>`,
              )}
            </div>`
          : nothing}
        <div class="row">
          <button ?disabled=${(this.config.portals?.length ?? 0) >= MAX_PORTALS} @click=${this.startPortalPlacement}>
            Add portal (tap doorway)
          </button>
        </div>
      </section>
      <h3>05 / Room &amp; performance</h3>
      <section class="room">
        <div class="slider">
          <label class="sw-inline">
            <span class="sw-control sw-compact">
              <input
                class="sw-input"
                type="checkbox"
                .checked=${cut !== undefined}
                @change=${(e: Event) =>
                  this.commit({ ...this.config, ceiling_cut: (e.target as HTMLInputElement).checked ? suggestedCut : undefined })}
              />
              <span class="sw-track"><span class="sw-thumb"></span></span>
            </span>
            <span>Ceiling cut</span>
          </label>
          <input
            type="range"
            min=${Math.min(step * 10, cut ?? Infinity)}
            max=${Math.max(cutMax, cut ?? 0)}
            step=${step}
            ?disabled=${cut === undefined}
            aria-label="Ceiling cut height"
            .value=${String(cut ?? suggestedCut)}
            @input=${(e: Event) => this.commit({ ...this.config, ceiling_cut: Number((e.target as HTMLInputElement).value) }, "ceiling_cut")}
            @change=${this.endDrag}
          />
          <output>${cut === undefined ? "off" : `${cut} m`}</output>
        </div>
        ${this.toggleSwitch(
          "Dim pins behind walls",
          this.config.occlude_pins,
          (checked) => this.commit({ ...this.config, occlude_pins: checked }),
          "Fades pins blocked by room geometry once the camera settles.",
        )}
        ${this.toggleSwitch(
          "16-bit tablet sort",
          this.config.sort_precision === 16,
          (checked) => this.commit({ ...this.config, sort_precision: checked ? 16 : undefined }),
          "Uses Spark 2.5 float16 depth sorting for lower-power wall tablets.",
        )}
        <div class="row">
          <button @click=${() => (this.clearTask(), (this._floorPoints = []))}>
            Set floor (tap 3 points)
          </button>
          <button @click=${() => this.commit({ ...this.config, camera: this.getView() })}>Use this view as default</button>
          ${this.config.lights.some((l) => l.occlude) && this.rebakeProbes
            ? html`<button @click=${this.onRebakeProbes}>Re-bake occlusion probes</button>`
            : nothing}
        </div>
      </section>
      <section class="row footer">
        ${this.save
          ? html`<button class="primary" ?disabled=${this._saving || !this.dirty} @click=${this.onSave}>
              ${this._saving ? "Saving…" : "Save"}
            </button>`
          : nothing}
        <button class=${this.save ? "" : "primary"} @click=${this.copy}>Copy YAML</button>
        <button ?disabled=${!this.steps().length} @click=${this.undo}>Undo</button>
        <button ?disabled=${!this._future.length} @click=${this.redo}>Redo</button>
        <button ?disabled=${!this.dirty} @click=${this.discard}>Discard changes</button>
        <button @click=${this.close}>Close</button>
      </section>
      ${this.footerNote()}
      <p class="note keys">Keys: Esc lets go, Delete removes, Ctrl+Z undoes, Ctrl+Y redoes${this.save ? ", Ctrl+S saves" : ""}.</p>
      <details ?open=${this._copied === "failed"}>
        <summary>${this._copied === "failed" ? "Couldn't reach the clipboard. Select and copy this:" : "YAML"}</summary>
        <textarea readonly rows="10" .value=${yamlOf(this.config)}></textarea>
      </details>
    `;
  }

  static styles = css`
    :host {
      display: block;
      padding: 12px 16px 16px;
      font-size: 13.5px;
      line-height: 1.45;
      color: var(--primary-text-color, var(--ink, #111113));
      background: var(--card-background-color, var(--surface, #ffffff));
      border-top: 1px solid var(--divider-color, var(--border, rgba(15, 15, 20, 0.08)));
      --_accent: var(--primary-color, var(--accent, #d94e2a));
      --_on-accent: var(--text-primary-color, var(--on-accent, #ffffff));
      --_surface: var(--card-background-color, var(--surface, #ffffff));
      --_subtle: var(--secondary-background-color, var(--surface-subtle, #f1f1f3));
      --_border: var(--divider-color, var(--border, rgba(15, 15, 20, 0.08)));
      --_border-strong: var(--border-strong, var(--divider-color, rgba(15, 15, 20, 0.16)));
      --_ink-2: var(--secondary-text-color, var(--ink-2, #52525b));
      --_ink-3: var(--ink-3, var(--secondary-text-color, #71717a));
      --_err: var(--error-color, var(--crimson, #dc2626));
      --_font-mono: var(--code-font-family, var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace));
      accent-color: var(--_accent);
    }
    section {
      margin: 8px 0;
    }
    p {
      margin: 4px 0;
    }
    h3 {
      margin: 16px 0 8px;
      padding-top: 10px;
      border-top: 1px solid var(--_border);
      font-family: var(--_font-mono);
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.09em;
      text-transform: uppercase;
      color: var(--_ink-3);
    }
    .task {
      margin-top: 0;
      padding: 10px 12px;
      border-radius: 6px;
      border: 1px solid var(--_border);
      border-left: 2px solid var(--_accent);
      background: var(--_subtle);
    }
    :host([hidden]) {
      display: none;
    }
    .task:focus {
      outline: none;
    }
    .note {
      font-size: 12px;
      color: var(--_ink-2);
    }
    .note:empty {
      margin: 0;
    }
    @media (hover: none) {
      .keys {
        display: none;
      }
    }
    .note.error {
      color: var(--_err);
    }
    .row {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 8px;
    }
    button {
      font: inherit;
      font-size: 12.5px;
      font-weight: 600;
      min-height: 32px;
      padding: 0 12px;
      border-radius: 6px;
      border: 1px solid var(--_border-strong);
      background: var(--_surface);
      color: inherit;
      cursor: pointer;
      transition:
        background-color 0.12s ease,
        border-color 0.12s ease,
        color 0.12s ease;
    }
    button:hover:not(:disabled) {
      border-color: var(--_accent);
      background: var(--_subtle);
    }
    button:focus-visible {
      outline: 2px solid var(--_accent);
      outline-offset: 1px;
    }
    button:disabled {
      background: var(--_subtle);
      color: var(--_ink-3);
      border-color: var(--_border);
      opacity: 1;
      cursor: not-allowed;
    }
    button.primary,
    .chip.selected,
    button.primary:hover:not(:disabled),
    .chip.selected:hover {
      background: var(--_accent);
      border-color: var(--_accent);
      color: var(--_on-accent);
    }
    button.primary:disabled {
      background: var(--_subtle);
      border-color: var(--_border);
      color: var(--_ink-3);
      opacity: 1;
    }
    button.danger {
      color: var(--_err);
      border-color: var(--_border-strong);
    }
    button.danger:hover:not(:disabled) {
      border-color: var(--_err);
    }
    .chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-top: 0;
    }
    .chip {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 0 10px 0 8px;
    }
    .chip svg {
      width: 16px;
      height: 16px;
      flex: none;
      fill: var(--_accent);
    }
    .chip svg.light {
      fill: var(--state-light-active-color, var(--ochre, #b45309));
    }
    .chip.selected svg {
      fill: currentColor;
    }
    .slider {
      display: grid;
      grid-template-columns: 12em 1fr 4.5em;
      align-items: center;
      gap: 8px;
      min-height: 32px;
    }
    .slider output {
      text-align: right;
      font-family: var(--_font-mono);
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--_ink-2);
    }
    .switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 5px 0;
      cursor: pointer;
      user-select: none;
    }
    .switch-copy {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .switch-title {
      font-size: 12.5px;
      font-weight: 500;
    }
    .switch-sub {
      font-size: 11px;
      color: var(--_ink-3);
    }
    .sw-inline {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      cursor: pointer;
      user-select: none;
      font-size: 12.5px;
    }
    .sw-control {
      position: relative;
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
    }
    .sw-input {
      position: absolute;
      opacity: 0;
      width: 34px;
      height: 18px;
      margin: 0;
      cursor: pointer;
    }
    .sw-track {
      width: 34px;
      height: 18px;
      border-radius: 999px;
      background: var(--switch-off, #71717a);
      border: 1px solid var(--_border-strong);
      position: relative;
      transition: background 0.14s ease, border-color 0.14s ease;
    }
    .sw-thumb {
      position: absolute;
      top: 1px;
      left: 1px;
      width: 14px;
      height: 14px;
      border-radius: 50%;
      background: var(--switch-thumb, #ffffff);
      transition: transform 0.14s cubic-bezier(0.2, 0.8, 0.2, 1);
    }
    .sw-input:checked + .sw-track {
      background: var(--_accent);
      border-color: var(--_accent);
    }
    .sw-input:checked + .sw-track .sw-thumb {
      transform: translateX(16px);
    }
    .sw-input:focus-visible + .sw-track {
      outline: 2px solid var(--_accent);
      outline-offset: 2px;
    }
    .sw-compact .sw-input,
    .sw-compact .sw-track {
      width: 28px;
      height: 16px;
    }
    .sw-compact .sw-thumb {
      width: 12px;
      height: 12px;
    }
    .sw-compact .sw-input:checked + .sw-track .sw-thumb {
      transform: translateX(12px);
    }
    input[type="range"] {
      accent-color: var(--_accent);
    }
    input.entity,
    .slider input:not([type]),
    .slider input[type="number"] {
      font: inherit;
      font-size: 12.5px;
      padding: 6px 9px;
      border-radius: 6px;
      border: 1px solid var(--_border-strong);
      background: var(--_surface);
      color: inherit;
    }
    input.entity:focus,
    .slider input:not([type]):focus,
    .slider input[type="number"]:focus {
      outline: none;
      border-color: var(--_accent);
    }
    input.entity {
      width: 100%;
      box-sizing: border-box;
      font-family: var(--_font-mono);
    }
    /* HA's own pickers bring their own field styling; they just need to fill the row. */
    .slider ha-entity-picker,
    .slider ha-icon-picker,
    .task ha-entity-picker {
      width: 100%;
      box-sizing: border-box;
    }
    .footer {
      margin-top: 16px;
      padding-top: 12px;
      border-top: 1px solid var(--_border);
    }
    details {
      margin-top: 8px;
    }
    summary {
      cursor: pointer;
      font-family: var(--_font-mono);
      font-size: 11px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: var(--_ink-2);
    }
    textarea {
      width: 100%;
      box-sizing: border-box;
      margin-top: 6px;
      padding: 8px;
      border-radius: 6px;
      border: 1px solid var(--_border-strong);
      background: var(--_subtle);
      color: inherit;
      font-family: var(--_font-mono);
      font-size: 12px;
      font-variant-numeric: tabular-nums;
    }
  `;
}

if (!customElements.get("roomtwin-editor")) customElements.define("roomtwin-editor", RoomTwinEditor);
