import { html, nothing, render, svg } from "lit";
import { domainOf, type HassEntity, type HomeAssistant } from "../src/hass";
import { activeColor, pinState } from "../src/pins";
import { VERSION } from "../src/version";
import { SimHome, formatState, type StateOverrides } from "./home";
import { defaultIcon } from "./icons";

interface Binding {
  entity: string;
  icon?: string;
}

interface DemoFile {
  config: {
    ambient?: { entity: string };
    views?: { icon?: string }[];
    lights?: Binding[];
    pins?: Binding[];
  } & Record<string, unknown>;
  states: StateOverrides;
  yaml: string;
}

interface ActionConfig {
  action: string;
  entity?: string;
  perform_action?: string;
  service?: string;
  data?: Record<string, unknown>;
  service_data?: Record<string, unknown>;
  target?: Record<string, unknown>;
}

interface RoomTwinCardElement extends HTMLElement {
  setConfig(config: unknown): void;
  hass: HomeAssistant;
  telemetry?: { renders: number; mode: string; activeSplats: number; status: string };
}

let icons: Record<string, string> = {};

function iconSvg(name: string) {
  return svg`<svg viewBox="0 0 24 24" aria-hidden="true"><path d=${icons[name]}></path></svg>`;
}

/** The binding's icon when the page packed it, otherwise the one HA would pick for the entity. */
function iconFor(stateObj: HassEntity, icon: string | undefined): string {
  return icon && icons[icon] ? icon : defaultIcon(stateObj);
}

// Stand-ins for the three Home Assistant elements the card renders. Everything else is the shipped card.
class DemoStateIcon extends HTMLElement {
  private _stateObj?: HassEntity;
  private _icon?: string;
  hass?: HomeAssistant;
  set stateObj(value: HassEntity) {
    this._stateObj = value;
    this.draw();
  }
  set icon(value: string | undefined) {
    this._icon = value;
    this.draw();
  }
  private draw(): void {
    if (!this._stateObj) return;
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    render(
      html`<style>
          svg { display: block; width: var(--mdc-icon-size, 24px); height: var(--mdc-icon-size, 24px); fill: currentColor; }
        </style>
        ${iconSvg(iconFor(this._stateObj, this._icon))}`,
      root,
    );
  }
}

class DemoIcon extends HTMLElement {
  private _icon?: string;
  set icon(value: string | undefined) {
    this._icon = value;
    this.draw();
  }
  get icon(): string | undefined {
    return this._icon;
  }
  connectedCallback(): void {
    this.draw();
  }
  private draw(): void {
    const name = this._icon ?? this.getAttribute("icon") ?? "";
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    render(
      html`<style>
          :host { display: inline-flex; align-items: center; justify-content: center; }
          svg { display: block; width: var(--mdc-icon-size, 24px); height: var(--mdc-icon-size, 24px); fill: currentColor; }
        </style>
        ${name && icons[name] ? iconSvg(name) : nothing}`,
      root,
    );
  }
}

/** An element that is just a styled box around its children, which is all ha-card and ha-alert need to be here. */
function box(style: (host: HTMLElement) => string): CustomElementConstructor {
  return class extends HTMLElement {
    connectedCallback(): void {
      if (this.shadowRoot) return;
      this.attachShadow({ mode: "open" }).innerHTML = `<style>:host { display: block; ${style(this)} }</style><slot></slot>`;
    }
  };
}

const DemoCard = box(() => "background: var(--card-background-color); border-radius: var(--radius, 10px);");

const DemoAlert = box((host) => {
  const warning = host.getAttribute("alert-type") === "warning";
  const [edge, fill, ink] = warning
    ? ["var(--ochre)", "var(--ochre-soft)", "var(--ochre-ink)"]
    : ["var(--crimson)", "var(--crimson-soft)", "var(--crimson-ink)"];
  return `padding: 8px 12px; border-radius: var(--radius-sm, 6px); text-align: left; border: 1px solid var(--border); border-left: 2px solid ${edge}; background: ${fill}; color: ${ink}; font-size: 12px;`;
});

function switchControl(checked: boolean, label: string, onChange: () => void) {
  return html`<label class="sw-control" title=${label}>
    <input class="sw-input" type="checkbox" aria-label=${label} .checked=${checked} @change=${onChange} />
    <span class="sw-track"><span class="sw-thumb"></span></span>
  </label>`;
}

function controls(home: SimHome, stateObj: HassEntity, detailed: boolean) {
  const id = stateObj.entity_id;
  const domain = domainOf(id);
  const call = (d: string, s: string, data: Record<string, unknown> = {}) =>
    home.callService(d, s, { entity_id: id, ...data }).catch((err: Error) => toast(err.message));
  const on = stateObj.state === "on";
  if (["light", "switch", "fan", "input_boolean"].includes(domain)) {
    const light = detailed && domain === "light" && on;
    return html`${detailed
        ? html`<button class=${on ? "btn primary" : "btn"} @click=${() => call(domain, "toggle")}>${on ? "Turn off" : "Turn on"}</button>`
        : switchControl(on, `${on ? "Turn off" : "Turn on"} ${stateObj.attributes.friendly_name}`, () => call(domain, "toggle"))}
      ${light
        ? html`<label class="slider">Brightness
              <input type="range" min="1" max="255" .value=${String(stateObj.attributes.brightness ?? 255)}
                @input=${(e: Event) => call("light", "turn_on", { brightness: Number((e.target as HTMLInputElement).value) })} />
            </label>
            <div class="swatches" role="group" aria-label="Colour">
              ${[
                ["White", null],
                ["Warm", [255, 180, 110]],
                ["Red", [255, 60, 40]],
                ["Green", [80, 255, 120]],
                ["Blue", [70, 120, 255]],
              ].map(
                ([name, rgb]) => html`<button
                  title=${name as string}
                  aria-label=${name as string}
                  aria-pressed=${String(
                    rgb
                      ? stateObj.attributes.color_mode === "hs" && String(stateObj.attributes.rgb_color) === String(rgb)
                      : stateObj.attributes.color_mode === "color_temp",
                  )}
                  style="background: rgb(${((rgb as number[] | null) ?? [255, 255, 255]).join(",")})"
                  @click=${() => call("light", "turn_on", rgb ? { rgb_color: rgb } : { color_temp_kelvin: 3000 })}
                ></button>`,
              )}
            </div>`
        : nothing}`;
  }
  if (domain === "cover") {
    // One button that changes its label, so keyboard focus stays on it while the cover moves.
    const moving = stateObj.state === "opening" || stateObj.state === "closing";
    const [service, label] = moving ? ["stop_cover", "Stop"] : stateObj.state === "open" ? ["close_cover", "Close"] : ["open_cover", "Open"];
    return html`<button class="btn" @click=${() => call("cover", service)}>${label}</button>`;
  }
  if (domain === "lock") {
    const locked = stateObj.state === "locked";
    return html`<button class="btn" @click=${() => call("lock", locked ? "unlock" : "lock")}>${locked ? "Unlock" : "Lock"}</button>`;
  }
  if (domain === "binary_sensor") {
    const opening = ["door", "garage_door", "window", "opening"].includes(String(stateObj.attributes.device_class));
    const label = opening ? (on ? "Close" : "Open") : on ? "Clear" : "Trigger";
    return html`<button class="btn" @click=${() => home.set(id, on ? "off" : "on")}>${label}</button>`;
  }
  if (domain === "media_player") {
    const playing = stateObj.state === "playing";
    return html`<button class=${playing ? "btn primary" : "btn"} @click=${() => call(domain, "media_play_pause")}>${playing ? "Pause" : "Play"}</button>`;
  }
  if (domain === "climate") {
    const target = Number(stateObj.attributes.temperature);
    const nudge = (step: number) => call(domain, "set_temperature", { temperature: target + step });
    return html`<span class="stepper">
      <button class="btn" aria-label="Lower the target" @click=${() => nudge(-0.5)}>-</button>
      <span aria-live="polite">${target} °C</span>
      <button class="btn" aria-label="Raise the target" @click=${() => nudge(0.5)}>+</button>
    </span>`;
  }
  if (domain === "sun") {
    const day = stateObj.state === "above_horizon";
    const elev = typeof stateObj.attributes.elevation === "number" ? stateObj.attributes.elevation : day ? 35 : -12;
    return html`<button
        class=${day ? "btn primary" : "btn"}
        @click=${() => home.set(id, day ? "below_horizon" : "above_horizon", { elevation: day ? -12 : 35 })}
      >
        ${day ? "Night" : "Day"}
      </button>
      ${detailed
        ? html`<label class="slider"
            >Sun elevation (${Math.round(elev)}°)
            <input
              type="range"
              min="-15"
              max="45"
              step="1"
              .value=${String(elev)}
              @input=${(e: Event) => {
                const next = Number((e.target as HTMLInputElement).value);
                home.set(id, next >= 0 ? "above_horizon" : "below_horizon", { elevation: next });
              }}
            />
          </label>`
        : nothing}`;
  }
  if (domain === "scene" || domain === "script") return html`<button class="btn" @click=${() => call(domain, "turn_on")}>Run</button>`;
  if (domain === "button" || domain === "input_button") return html`<button class="btn" @click=${() => call(domain, "press")}>Press</button>`;
  return nothing;
}

/** The entity's icon, coloured the way the card colours its pin. */
function badge(stateObj: HassEntity, icon: string) {
  const state = pinState(stateObj);
  return html`<span class="icon ${state}" style=${state === "active" ? `--c: ${activeColor(stateObj)}` : ""}>${iconSvg(icon)}</span>`;
}

/** What Home Assistant's toggle action calls for an entity. */
function toggleService(stateObj: HassEntity): [string, string] {
  const domain = domainOf(stateObj.entity_id);
  if (domain === "lock") return [domain, stateObj.state === "locked" ? "unlock" : "lock"];
  if (domain === "cover") return [domain, stateObj.state === "closed" ? "open_cover" : "close_cover"];
  if (domain === "scene" || domain === "script") return [domain, "turn_on"];
  if (domain === "button" || domain === "input_button") return [domain, "press"];
  return [domain, "toggle"];
}

function row(home: SimHome, stateObj: HassEntity, icon: string) {
  const state = pinState(stateObj);
  const severity = state === "alert" ? "err" : state === "active" ? "ok" : state === "unavailable" || state === "missing" ? "warn" : "muted";
  return html`<li class="entity-row" data-severity=${severity}>
    ${badge(stateObj, icon)}
    <span class="name">${stateObj.attributes.friendly_name}<small>${formatState(stateObj)}</small></span>
    <span class="controls" role="group" aria-label=${String(stateObj.attributes.friendly_name)}>${controls(home, stateObj, false)}</span>
  </li>`;
}

const SUN_ICON = svg`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="8" cy="8" r="3" />
  <path d="M8 1.75v1.5M8 12.75v1.5M1.75 8h1.5M12.75 8h1.5M3.6 3.6l1.05 1.05M11.35 11.35l1.05 1.05M12.4 3.6l-1.05 1.05M4.65 11.35 3.6 12.4" />
</svg>`;

const MOON_ICON = svg`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <path d="M13.2 9.8A5.6 5.6 0 0 1 6.2 2.8a5.6 5.6 0 1 0 7 7Z" />
</svg>`;

const CLOSE_ICON = svg`<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
  <path d="M4 4l8 8M12 4l-8 8" />
</svg>`;

/** Syncs Pure Paper Light / Crisp Obsidian Dark with localStorage["booyaka:theme"], <meta name="color-scheme">, and same-origin iframes. */
function initTheme(): void {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  const themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const btn = document.getElementById("theme-btn");
  const systemDark = () => window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = (): "light" | "dark" => {
    const explicit = document.documentElement.dataset.theme;
    if (explicit === "light" || explicit === "dark") return explicit;
    return systemDark() ? "dark" : "light";
  };
  const apply = (theme: "light" | "dark" | null) => {
    if (theme === "light" || theme === "dark") {
      document.documentElement.dataset.theme = theme;
      if (meta) meta.content = theme;
    } else {
      delete document.documentElement.dataset.theme;
      if (meta) meta.content = "light dark";
    }
    const active = resolved();
    if (themeColor) themeColor.content = active === "dark" ? "#0c0c0d" : "#f8f8f9";
    if (btn) {
      render(active === "dark" ? SUN_ICON : MOON_ICON, btn);
      btn.title = active === "dark" ? "Switch to Pure Paper Light" : "Switch to Crisp Obsidian Dark";
    }
  };
  // Clear the static fallback SVG once so Lit's first render does not leave two icons in the button.
  btn?.replaceChildren();
  apply((document.documentElement.dataset.theme as "light" | "dark" | undefined) ?? null);
  btn?.addEventListener("click", () => {
    const next: "light" | "dark" = resolved() === "dark" ? "light" : "dark";
    const matchesSystem = (next === "dark") === systemDark();
    try {
      if (matchesSystem) localStorage.removeItem("booyaka:theme");
      else localStorage.setItem("booyaka:theme", next);
    } catch {
      // Storage disabled; still apply for this session.
    }
    apply(matchesSystem ? null : next);
  });
  window.addEventListener("storage", (e) => {
    if (e.key === "booyaka:theme") {
      apply(e.newValue === "light" || e.newValue === "dark" ? e.newValue : null);
    }
  });
  window.addEventListener("message", (ev) => {
    if (ev.origin !== window.location.origin) return;
    if (ev.data?.type === "booyaka:theme" && (ev.data.theme === "light" || ev.data.theme === "dark")) {
      apply(ev.data.theme);
    }
  });
}

/** Wires mode tabs, keyboard shortcuts popover (?), and YAML copy button. */
function initChrome(yamlText: string): void {
  const ver = document.getElementById("ver-badge");
  if (ver) ver.textContent = `v${VERSION}`;

  const stagePanel = document.getElementById("stage-panel");
  const yamlPanel = document.getElementById("yaml-panel");
  const tabs = [...document.querySelectorAll<HTMLButtonElement>(".mode-tab")];
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      const target = tab.dataset.tab;
      for (const other of tabs) {
        const active = other === tab;
        other.classList.toggle("active", active);
        other.setAttribute("aria-selected", String(active));
      }
      stagePanel?.classList.toggle("hidden", target !== "stage");
      yamlPanel?.classList.toggle("hidden", target !== "yaml");
    });
  }

  document.getElementById("copy-yaml-btn")?.addEventListener("click", async () => {
    let ok = false;
    if (window.isSecureContext && navigator.clipboard) {
      try {
        await navigator.clipboard.writeText(yamlText);
        ok = true;
      } catch {
        // Fall through to execCommand on restricted origins.
      }
    }
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = yamlText;
      ta.readOnly = true;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand("copy");
      } catch {
        ok = false;
      } finally {
        ta.remove();
      }
    }
    toast(ok ? "Card YAML copied to clipboard." : "Select the YAML text to copy it.");
  });

  const popover = document.getElementById("shortcuts-popover") as (HTMLElement & { togglePopover?: () => void; hidePopover?: () => void }) | null;
  const toggleShortcuts = () => {
    if (!popover) return;
    if (typeof popover.togglePopover === "function") popover.togglePopover();
    else popover.classList.toggle("open");
  };
  document.getElementById("shortcuts-btn")?.addEventListener("click", toggleShortcuts);
  window.addEventListener("keydown", (e) => {
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      toggleShortcuts();
    } else if (e.key === "Escape" && popover?.classList.contains("open")) {
      popover.classList.remove("open");
    }
  });
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
function toast(message: string): void {
  const el = document.getElementById("toast")!;
  el.textContent = message;
  el.classList.add("shown");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.classList.remove("shown");
    // Emptied once it has slid away, so screen readers don't find a stale message later.
    toastTimer = setTimeout(() => (el.textContent = ""), 300);
  }, 4000);
}

async function main(): Promise<void> {
  const slot = document.getElementById("card")!;
  try {
    const [demo, iconFile] = await Promise.all(
      ["config.json", "icons.json"].map(async (file) => {
        const res = await fetch(file);
        if (!res.ok) throw new Error(`Could not load ${file} (HTTP ${res.status}).`);
        return res.json();
      }),
    );
    icons = iconFile;
    customElements.define("ha-state-icon", DemoStateIcon);
    customElements.define("ha-icon", DemoIcon);
    customElements.define("ha-card", DemoCard);
    customElements.define("ha-alert", DemoAlert);
    await import(/* the real card, as HACS installs it */ new URL("roomtwin-card.js", import.meta.url).href);
    start(demo as DemoFile, slot);
  } catch (err) {
    slot.textContent = `The demo could not start: ${(err as Error).message}`;
  }
}

function start({ config, states, yaml }: DemoFile, slot: HTMLElement): void {
  const card = document.createElement("roomtwin-card") as RoomTwinCardElement;
  const panel = document.getElementById("home-list")!;
  const dialog = document.getElementById("more-info") as HTMLDialogElement;
  let moreInfo = "";

  const bindings = [...(config.lights ?? []), ...(config.pins ?? [])];
  const iconOf = (stateObj: HassEntity) => iconFor(stateObj, bindings.find((b) => b.entity === stateObj.entity_id)?.icon);
  const entityIds = [...(config.ambient ? [config.ambient.entity] : []), ...bindings.map((b) => b.entity)];
  const home = new SimHome(entityIds, states, (hass) => {
    card.hass = hass;
    draw();
  });

  const mLights = document.getElementById("m-lights");
  const mLightsBar = document.getElementById("m-lights-bar");
  const mPins = document.getElementById("m-pins");
  const mAmbient = document.getElementById("m-ambient");
  const mRenders = document.getElementById("m-renders");
  const mMode = document.getElementById("m-mode");
  const homeSummary = document.getElementById("home-summary");

  function updateMetrics(): void {
    const lights = config.lights ?? [];
    const onCount = lights.filter((l) => home.states[l.entity]?.state === "on").length;
    if (mLights) mLights.textContent = `${onCount}/${lights.length}`;
    if (mLightsBar) {
      const pct = lights.length ? Math.round((onCount / lights.length) * 100) : 0;
      mLightsBar.style.width = `${pct}%`;
    }
    if (mPins) mPins.textContent = String((config.pins ?? []).length);
    if (mAmbient) {
      const amb = config.ambient ? home.states[config.ambient.entity] : undefined;
      mAmbient.textContent = amb ? (amb.state === "above_horizon" ? "Day" : amb.state === "below_horizon" ? "Night" : formatState(amb)) : "Off";
    }
    if (homeSummary) {
      const entities = Object.values(home.states);
      const alertCount = entities.filter((s) => pinState(s) === "alert").length;
      const activeCount = entities.filter((s) => pinState(s) === "active").length;
      homeSummary.classList.toggle("is-alert", alertCount > 0);
      homeSummary.classList.toggle("is-idle", alertCount === 0 && activeCount === 0);
      homeSummary.textContent = alertCount > 0 ? `${alertCount} alert` : `${activeCount} active`;
    }
    const t = card.telemetry;
    if (mRenders && t) mRenders.textContent = String(t.renders);
    if (mMode && t?.mode) mMode.textContent = t.mode;
  }

  function draw(): void {
    render(Object.values(home.states).map((s) => row(home, s, iconOf(s))), panel);
    updateMetrics();
    const stateObj = home.states[moreInfo];
    if (!stateObj) return;
    render(
      html`<header>
          ${badge(stateObj, iconOf(stateObj))}
          <h2 id="more-info-title">${stateObj.attributes.friendly_name}</h2>
          <button class="icon-btn" aria-label="Close" @click=${() => dialog.close()}>${CLOSE_ICON}</button>
        </header>
        <p class="state">${formatState(stateObj)}</p>
        <div class="controls">${controls(home, stateObj, true)}</div>
        <p class="entity">${stateObj.entity_id}</p>`,
      dialog,
    );
  }

  initTheme();
  initChrome(yaml);
  card.setConfig(config);
  card.hass = home.hass;
  card.addEventListener("roomtwin-render", () => updateMetrics());
  const openMoreInfo = (entityId: string) => {
    moreInfo = entityId;
    if (!home.states[moreInfo]) return toast(`${moreInfo} is not in this demo home`);
    draw();
    if (!dialog.open) dialog.showModal();
  };
  card.addEventListener("hass-more-info", (e) => openMoreInfo((e as CustomEvent<{ entityId: string }>).detail.entityId));
  // A pin's tap_action or hold_action. Home Assistant runs every kind; the demo only has the ones that stay on this page.
  card.addEventListener("hass-action", (e) => {
    const { config: pin, action } = (e as CustomEvent<{ config: Record<string, unknown> & { entity: string }; action: string }>).detail;
    const { action: kind, entity = pin.entity, ...rest } = pin[`${action}_action`] as ActionConfig;
    const perform = rest.perform_action ?? rest.service;
    const call = (domain: string, service: string, data: Record<string, unknown>) =>
      home.callService(domain, service, data).catch((err: Error) => toast(err.message));
    if (kind === "more-info") openMoreInfo(entity);
    else if (kind === "toggle" && home.states[entity]) call(...toggleService(home.states[entity]), { entity_id: entity });
    else if (kind === "toggle") toast(`${entity} is not in this demo home`);
    else if ((kind === "perform-action" || kind === "call-service") && perform?.includes(".")) {
      const [domain, service] = perform.split(".");
      call(domain, service, { ...rest.service_data, ...rest.data, ...rest.target });
    } else if (kind !== "none") toast(`${kind} works in Home Assistant, not in this demo`);
  });
  card.addEventListener("hass-notification", (e) => toast((e as CustomEvent<{ message: string }>).detail.message));
  dialog.addEventListener("close", () => (moreInfo = ""));
  // Fallback light-dismiss only for browsers without native <dialog closedby="any"> support.
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    const outside = (e: MouseEvent) => {
      const box = dialog.getBoundingClientRect();
      return e.target === dialog && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom);
    };
    let pressedOutside = false;
    dialog.addEventListener("pointerdown", (e) => (pressedOutside = outside(e)));
    dialog.addEventListener("click", (e) => {
      if (pressedOutside && outside(e)) dialog.close();
    });
  }
  document.getElementById("yaml")!.textContent = yaml;
  slot.replaceChildren(card);
  draw();
  setInterval(() => {
    home.drift();
    home.stir();
  }, 5000);
}

main();
