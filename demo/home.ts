import { domainOf, type HassEntity, type HomeAssistant } from "../src/hass";

/** Entity attributes and state the demo starts from, keyed by entity id. Anything missing is guessed. */
export type StateOverrides = Record<string, { state?: string; attributes?: Record<string, unknown> }>;

const SENSOR_CLASSES: Record<string, { state: string; unit: string; step: number }> = {
  temperature: { state: "21.5", unit: "°C", step: 0.1 },
  humidity: { state: "46", unit: "%", step: 1 },
  power: { state: "120", unit: "W", step: 5 },
  energy: { state: "3.2", unit: "kWh", step: 0 },
  illuminance: { state: "180", unit: "lx", step: 10 },
  battery: { state: "87", unit: "%", step: 0 },
  carbon_dioxide: { state: "620", unit: "ppm", step: 10 },
};
const OPENINGS = ["garage_door", "garage", "gate", "door", "window"];
const BINARY_CLASSES = [...OPENINGS, "motion", "occupancy", "moisture", "smoke"];
const COVER_CLASSES = [...OPENINGS, "blind", "curtain", "shade", "shutter"];
// Words in an entity id that name a device class without the usual spelling.
const CLASS_ALIASES: Record<string, string> = {
  temp: "temperature",
  lux: "illuminance",
  co2: "carbon_dioxide",
  blinds: "blind",
  curtains: "curtain",
  shades: "shade",
  shutters: "shutter",
};
const TOGGLES = new Set(["light", "switch", "fan", "input_boolean"]);
const MEDIA = new Map<string, (state: string) => string>([
  ["media_play", () => "playing"],
  ["media_pause", () => "paused"],
  ["media_play_pause", (state) => (state === "playing" ? "paused" : "playing")],
  ["media_stop", () => "idle"],
  ["turn_on", () => "idle"],
  ["turn_off", () => "off"],
  ["toggle", (state) => (state === "off" ? "idle" : "off")],
]);
const USER = { is_admin: true };
// HA clears these while a light is off and brings them back when it turns on again.
const OFF_LOOK = { brightness: null, rgb_color: null, color_temp_kelvin: null, color_mode: null };
const WARM_WHITE = { color_mode: "color_temp", color_temp_kelvin: 3000, rgb_color: [255, 180, 107] };
const MOTION_CLASSES = new Set(["motion", "occupancy"]);
// A motion sensor trips about every 75 seconds on average and clears 20 seconds later.
const TRIP_CHANCE = 5 / 75;
const TRIP_MS = 20_000;

const BINARY_TEXT: Record<string, [string, string]> = {
  door: ["Open", "Closed"],
  garage_door: ["Open", "Closed"],
  window: ["Open", "Closed"],
  opening: ["Open", "Closed"],
  motion: ["Detected", "Clear"],
  occupancy: ["Detected", "Clear"],
  moisture: ["Wet", "Dry"],
  smoke: ["Detected", "Clear"],
};

function titleCase(objectId: string): string {
  const words = objectId.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** HA's rgb_color for an hs_color, which it works out at full brightness. */
function hsToRgb([h, s]: number[]): number[] {
  const channel = (n: number) => {
    const k = (n + h / 60) % 6;
    return Math.round(255 * (1 - (s / 100) * Math.max(0, Math.min(k, 4 - k, 1))));
  };
  return [channel(5), channel(3), channel(1)];
}

function guessClass(entityId: string, classes: string[]): string | undefined {
  const words = entityId.split(".")[1].split("_").map((w) => CLASS_ALIASES[w] ?? w);
  const id = `_${words.join("_")}_`;
  return classes.find((c) => id.includes(`_${c}_`));
}

/** A plausible starting state for an entity the demo only knows by its id. */
export function guessEntity(entityId: string, now = new Date().toISOString()): HassEntity {
  const domain = domainOf(entityId);
  const attributes: HassEntity["attributes"] = { friendly_name: titleCase(entityId.split(".")[1]) };
  let state = "on";
  if (domain === "light") {
    Object.assign(attributes, { brightness: 255, ...WARM_WHITE, supported_color_modes: ["color_temp", "hs"] });
  } else if (domain === "sensor") {
    const cls = guessClass(entityId, Object.keys(SENSOR_CLASSES));
    const sensor = cls ? SENSOR_CLASSES[cls] : undefined;
    state = sensor?.state ?? "12";
    if (cls) Object.assign(attributes, { device_class: cls, unit_of_measurement: sensor!.unit });
  } else if (domain === "binary_sensor") {
    state = "off";
    const cls = guessClass(entityId, BINARY_CLASSES);
    if (cls) attributes.device_class = ({ garage: "garage_door", gate: "opening" } as Record<string, string>)[cls] ?? cls;
  } else if (domain === "cover") {
    state = "closed";
    const cls = guessClass(entityId, COVER_CLASSES);
    if (cls) attributes.device_class = cls === "garage_door" ? "garage" : cls;
  } else if (domain === "scene" || domain === "button" || domain === "input_button") {
    state = "unknown";
  } else if (domain === "script" || domain === "fan" || domain === "input_boolean") {
    state = "off";
  } else if (domain === "lock") {
    state = "locked";
  } else if (domain === "media_player") {
    state = "idle";
  } else if (domain === "climate") {
    state = "heat";
    Object.assign(attributes, { current_temperature: 20.5, temperature: 21, min_temp: 7, max_temp: 35 });
  } else if (domain === "sun") {
    state = "above_horizon";
    Object.assign(attributes, { elevation: 35 });
  }
  return { entity_id: entityId, state, attributes, last_changed: now, last_updated: now };
}

/** The text HA's frontend would show for a state, for the handful of domains the demo simulates. */
export function formatState(stateObj: HassEntity): string {
  const { state, attributes } = stateObj;
  const domain = domainOf(stateObj.entity_id);
  if (state === "unavailable") return "Unavailable";
  if (state === "unknown") return domain === "button" || domain === "input_button" ? "Never used" : "Unknown";
  const unit = attributes.unit_of_measurement;
  if (unit) return unit === "%" ? `${state}%` : `${state} ${unit}`;
  if (domain === "binary_sensor") {
    const [on, off] = BINARY_TEXT[String(attributes.device_class)] ?? ["On", "Off"];
    return state === "on" ? on : off;
  }
  if (domain === "sun") {
    const label = state === "above_horizon" ? "Daytime" : "Night";
    const elev = attributes.elevation;
    return typeof elev === "number" && Number.isFinite(elev) ? `${label} (${Math.round(elev)}°)` : label;
  }
  if (/^\d{4}-\d\d-\d\dT/.test(state)) return `Last run ${new Date(state).toLocaleTimeString()}`;
  return titleCase(state);
}

/**
 * The devices of a pretend home. Service calls change its states the way Home Assistant would, and every
 * change hands the page a new hass object, so the card sees exactly what it sees in a real dashboard.
 */
export class SimHome {
  states: Record<string, HassEntity> = {};
  // One pending transition per entity, so a newer command replaces an older one.
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly driftStart: Record<string, number> = {};
  private readonly lastLook: Record<string, Record<string, unknown>> = {};

  constructor(
    entityIds: string[],
    overrides: StateOverrides,
    private readonly onChange: (hass: HomeAssistant) => void,
  ) {
    for (const id of new Set([...entityIds, ...Object.keys(overrides)])) {
      const guess = guessEntity(id);
      const extra = overrides[id] ?? {};
      const stateObj = (this.states[id] = {
        ...guess,
        // YAML reads an unquoted 12 as a number, and HA states are always strings.
        state: extra.state == null ? guess.state : String(extra.state),
        attributes: { ...guess.attributes, ...extra.attributes },
      });
      if (domainOf(id) === "light" && stateObj.state === "off") this.dim(stateObj);
    }
  }

  get hass(): HomeAssistant {
    return {
      states: this.states,
      user: USER,
      callService: (domain, service, data) => this.callService(domain, service, data),
      formatEntityState: formatState,
      formatEntityAttributeValue: (stateObj, attribute) => `${stateObj.attributes[attribute]} °C`,
    };
  }

  /** Changes one entity and tells the page. Untouched entities keep their object, as they do in HA. */
  set(entityId: string, state: string, attributes: Record<string, unknown> = {}): void {
    if (this.write(entityId, state, attributes)) this.onChange(this.hass);
  }

  private write(entityId: string, state: string, attributes: Record<string, unknown> = {}): boolean {
    const old = this.states[entityId];
    if (!old) return false;
    const now = new Date().toISOString();
    this.states = {
      ...this.states,
      [entityId]: {
        ...old,
        state,
        attributes: { ...old.attributes, ...attributes },
        last_changed: state === old.state ? old.last_changed : now,
        last_updated: now,
      },
    };
    return true;
  }

  /** Remembers how a light looked and returns the attributes that clear it, as turning it off does in HA. */
  private dim(stateObj: HassEntity): typeof OFF_LOOK {
    this.lastLook[stateObj.entity_id] = Object.fromEntries(Object.keys(OFF_LOOK).map((key) => [key, stateObj.attributes[key]]));
    Object.assign(stateObj.attributes, OFF_LOOK);
    return OFF_LOOK;
  }

  async callService(domain: string, service: string, data: Record<string, unknown> = {}): Promise<void> {
    // HA also runs a script when it's called as a service of its own name, like script.goodnight.
    if (domain === "script" && !["turn_on", "turn_off", "toggle"].includes(service)) {
      return this.callService(domain, "turn_on", { ...data, entity_id: `script.${service}` });
    }
    // A target can name several entities, and HA runs the service on each.
    if (Array.isArray(data.entity_id)) {
      for (const entity_id of data.entity_id) await this.callService(domain, service, { ...data, entity_id });
      return;
    }
    const id = String(data.entity_id ?? "");
    const stateObj = this.states[id];
    if (!stateObj) throw new Error(id ? `${id} is not in this demo home` : `${domain}.${service} needs an entity_id in this demo`);
    if (domain === "homeassistant") {
      const own = domainOf(id);
      const cover = own === "cover" ? ({ turn_on: "open_cover", turn_off: "close_cover" } as Record<string, string>)[service] : undefined;
      return this.callService(own, cover ?? service, data);
    }
    const on = stateObj.state === "on";
    const { entity_id: _, brightness_pct, transition: __, ...attrs } = data;
    if (TOGGLES.has(domain) && ["toggle", "turn_on", "turn_off"].includes(service)) {
      if (brightness_pct != null) attrs.brightness = Math.round(Number(brightness_pct) * 2.55);
      // HA turns a light off when it's asked for brightness 0.
      const next = service === "toggle" ? !on : service === "turn_on" && (attrs.brightness == null || Number(attrs.brightness) > 0);
      if (!next) {
        this.set(id, "off", domain === "light" && on ? this.dim({ ...stateObj, attributes: { ...stateObj.attributes } }) : {});
        return;
      }
      if (Array.isArray(attrs.hs_color)) attrs.rgb_color = hsToRgb(attrs.hs_color.map(Number));
      if (attrs.rgb_color) Object.assign(attrs, { color_mode: "hs", color_temp_kelvin: null });
      if (attrs.color_temp_kelvin) Object.assign(attrs, { ...WARM_WHITE, color_temp_kelvin: attrs.color_temp_kelvin });
      if (domain === "light" && !on) Object.assign(attrs, { brightness: 255, ...this.lastLook[id], ...attrs });
      this.set(id, "on", attrs);
    } else if (domain === "media_player" && MEDIA.has(service)) {
      this.set(id, MEDIA.get(service)!(stateObj.state));
    } else if (domain === "climate" && service === "set_temperature") {
      const { min_temp, max_temp } = stateObj.attributes as { min_temp: number; max_temp: number };
      const target = Number(data.temperature);
      if (!(target >= min_temp && target <= max_temp)) {
        throw new Error(`Provided temperature ${data.temperature} is not valid. Accepted range is ${min_temp} to ${max_temp}.`);
      }
      this.set(id, stateObj.state, { temperature: target });
    } else if (domain === "climate" && ["turn_on", "turn_off", "toggle", "set_hvac_mode"].includes(service)) {
      const heat = service === "turn_on" || (service === "toggle" && stateObj.state === "off");
      this.set(id, service === "set_hvac_mode" ? String(data.hvac_mode ?? stateObj.state) : heat ? "heat" : "off");
    } else if (domain === "cover" && ["toggle", "open_cover", "close_cover", "stop_cover"].includes(service)) {
      const moving = stateObj.state === "opening" || stateObj.state === "closing";
      if (service === "stop_cover" || (service === "toggle" && moving)) {
        if (!moving) return;
        // A cover stopped part way reports open, as it does in HA.
        this.cancel(id);
        this.set(id, "open");
        return;
      }
      const open = service === "toggle" ? stateObj.state !== "open" : service === "open_cover";
      this.set(id, open ? "opening" : "closing");
      this.later(id, 1500, () => this.set(id, open ? "open" : "closed"));
    } else if ((domain === "scene" && service === "turn_on") || service === "press") {
      this.set(id, new Date().toISOString());
    } else if (domain === "script" && service === "turn_on") {
      this.set(id, "on");
      this.later(id, 1000, () => this.set(id, "off"));
    } else if (domain === "lock" && (service === "lock" || service === "unlock")) {
      this.set(id, service === "lock" ? "locked" : "unlocked");
    } else {
      throw new Error(`${domain}.${service} isn't simulated in this demo`);
    }
  }

  /** Nudges numeric sensors a little and thermostats toward their target, so pins visibly update the way live ones do. */
  drift(random = Math.random): void {
    let changed = false;
    for (const stateObj of Object.values(this.states)) {
      const { current_temperature: now, temperature: target } = stateObj.attributes;
      if (domainOf(stateObj.entity_id) === "climate") {
        if (stateObj.state === "off" || typeof now !== "number" || typeof target !== "number" || now === target) continue;
        const next = now + Math.sign(target - now) * Math.min(0.5, Math.abs(target - now));
        changed = this.write(stateObj.entity_id, stateObj.state, { current_temperature: next }) || changed;
        continue;
      }
      const step = SENSOR_CLASSES[String(stateObj.attributes.device_class)]?.step;
      const value = Number(stateObj.state);
      if (!step || !Number.isFinite(value)) continue;
      const decimals = (String(step).split(".")[1] ?? "").length;
      const start = (this.driftStart[stateObj.entity_id] ??= value);
      // A page left open for an hour should still show a believable room, so wander no more than five steps.
      const away = (value - start) / step;
      const up = away <= -4.5 || (away < 4.5 && random() >= 0.5);
      changed = this.write(stateObj.entity_id, (value + (up ? step : -step)).toFixed(decimals)) || changed;
    }
    if (changed) this.onChange(this.hass);
  }

  /** Now and then a motion sensor sees someone, the way a lived-in room would. */
  stir(random = Math.random): void {
    for (const stateObj of Object.values(this.states)) {
      const id = stateObj.entity_id;
      if (domainOf(id) !== "binary_sensor" || !MOTION_CLASSES.has(String(stateObj.attributes.device_class))) continue;
      if (stateObj.state !== "off" || this.timers.has(id) || random() >= TRIP_CHANCE) continue;
      this.set(id, "on");
      this.later(id, TRIP_MS, () => this.set(id, "off"));
    }
  }

  dispose(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }

  private later(entityId: string, ms: number, fn: () => void): void {
    this.cancel(entityId);
    this.timers.set(
      entityId,
      setTimeout(() => {
        this.timers.delete(entityId);
        fn();
      }, ms),
    );
  }

  private cancel(entityId: string): void {
    clearTimeout(this.timers.get(entityId));
    this.timers.delete(entityId);
  }
}
