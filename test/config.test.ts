import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import readme from "../README.md?raw";
import { ConfigError, aspectRatio, bindingRefs, effectiveCeilingCut, parseConfig, resolveViewTarget, splatExtension, viewIndexForKey } from "../src/config";

const base = { type: "custom:roomtwin-card", splat: "/local/roomtwin/living.spz" };

function error(raw: unknown): string {
  try {
    parseConfig(raw);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as Error).message;
  }
  throw new Error("expected parseConfig to throw");
}

describe("parseConfig", () => {
  test("only splat is required, and defaults are filled in", () => {
    expect(parseConfig(base)).toEqual({
      type: "custom:roomtwin-card",
      splat: "/local/roomtwin/living.spz",
      up: [0, -1, 0],
      floor: 0,
      lod: true,
      lod_scale: 1,
      occlude_pins: false,
      lights: [],
      pins: [],
    });
  });

  test("the example from the README parses", () => {
    const example = readme.split("## Configuration reference")[1].match(/```yaml\r?\n([\s\S]*?)```/)![1];
    const config = parseConfig(parse(example));
    expect(config.lights.length).toBeGreaterThan(0);
    expect(config.pins.length).toBeGreaterThan(0);
  });

  test("light options default when left out", () => {
    const config = parseConfig({ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0] }] });
    expect(config.lights[0]).toMatchObject({ radius: 1, soft_edge: 0.5, off_dim: 0.45 });
  });

  test.each([
    [{}, "splat is required: the URL of your capture, e.g. /local/roomtwin/living.spz"],
    [{ splat: "  " }, "splat is required"],
    [{ splat: "/local/room.glb" }, 'splat must end in .spz, .ply, .splat, .ksplat, .sog, .rad, got "/local/room.glb"'],
    [{ ...base, up: [0, 1] }, "up must be a list of three numbers like [0, 1.2, -0.5], got [0,1]"],
    [{ ...base, up: [0, 0, 0] }, "up must point somewhere, like [0, 1, 0], got [0,0,0]"],
    [{ ...base, up: [0, 0.0001, 0] }, "up must point somewhere"],
    [{ ...base, floor: Number.NaN }, "floor must be a number"],
    [{ ...base, lod_scale: Number.POSITIVE_INFINITY }, "lod_scale must be a number"],
    [{ ...base, aspect_ratio: Number.POSITIVE_INFINITY }, "aspect_ratio must look like"],
    [{ ...base, camera: { position: [0, 1, 2], target: [0, 0, 0], fov: 50 } }, 'Unknown option "camera.fov"'],
    [{ ...base, lod: "yes" }, 'lod must be true or false, got "yes"'],
    [{ ...base, occlude_pins: "no" }, 'occlude_pins must be true or false, got "no"'],
    [{ ...base, lod_scale: 20 }, "lod_scale must be at most 8, got 20"],
    [{ ...base, ceiling_cut: -1 }, "ceiling_cut must be at least 0, got -1"],
    [{ ...base, ceiling_cut: "2.3" }, 'ceiling_cut must be a number, got "2.3"'],
    [{ ...base, aspect_ratio: "wide" }, 'aspect_ratio must look like "16:9" or be a number from 0.1 to 10, got "wide"'],
    [{ ...base, aspect_ratio: 969 }, 'aspect_ratio 969 is how YAML reads an unquoted 16:9. Put it in quotes: "16:9"'],
    [{ ...base, aspect_ratio: 40 }, "aspect_ratio must look like"],
    [{ ...base, camera: { position: [0, 1, 2] } }, "camera.target must be a list of three numbers"],
    [{ ...base, camera: { position: [1, 2, 3], target: [1, 2, 3] } }, "camera.position and camera.target are the same point"],
    [{ ...base, camera: { position: [1, 2, 3.00004], target: [1, 2, 3] } }, "camera.position and camera.target are the same point"],
    [{ ...base, lights: { entity: "light.a" } }, "lights must be a list"],
    [{ ...base, lights: ["light.a"] }, 'lights[0] must be a mapping with entity and anchor, got "light.a"'],
    [
      { ...base, lights: [{ entity: "Light A", anchor: [0, 0, 0] }] },
      'lights[0].entity must be an entity id like light.floor_lamp, got "Light A"',
    ],
    [
      { ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0] }, { entity: "light.b" }] },
      "lights[1].anchor must be a list of three numbers like [0, 1.2, -0.5], got nothing",
    ],
    [{ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0], off_dim: 1.5 }] }, "lights[0].off_dim must be at most 1, got 1.5"],
    [{ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0], radius: 0 }] }, "lights[0].radius must be at least 0.01, got 0"],
    [
      { ...base, lights: [{ entity: "light.a", anchor: [1, 2, 3], end: [1, 2] }] },
      "lights[0].end must be a list of three numbers",
    ],
    [
      { ...base, lights: [{ entity: "light.a", anchor: [1, 2, 3], end: [1, 2, 3] }] },
      "lights[0].end must be a different point from lights[0].anchor",
    ],
    [
      { ...base, pins: [{ entity: "sensor.t", anchor: [0, 0, "1"] }] },
      'pins[0].anchor must be a list of three numbers like [0, 1.2, -0.5], got [0,0,"1"]',
    ],
    [{ ...base, pins: [{ entity: "sensor.t", anchor: [0, 0, 1], name: ["a"] }] }, 'pins[0].name must be text, got ["a"]'],
    [{ ...base, pins: [{ entity: "sensor.t", anchor: [0, 0, 1], icon: "lamp" }] }, "pins[0].icon must be an icon like mdi:lamp"],
    [{ ...base, pins: [{ entity: "sensor.t", anchor: [0, 0, 1], nmae: "T" }] }, 'Unknown option "pins[0].nmae". Did you mean "pins[0].name"?'],
    [{ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0], raduis: 2 }] }, 'Unknown option "lights[0].raduis". Did you mean "lights[0].radius"?'],
    [{ ...base, light: [] }, 'Unknown option "light". Did you mean "lights"?'],
    [{ ...base, Splat: "/a.spz" }, 'Unknown option "Splat". Did you mean "splat"?'],
    [{ ...base, ambient: "sun.sun" }, 'ambient must be a mapping with an entity, got "sun.sun"'],
    [{ ...base, ambient: { entity: "Sun" } }, 'ambient.entity must be an entity id like light.floor_lamp, got "Sun"'],
    [{ ...base, ambient: { entity: "sun.sun", night_dmi: 0.4 } }, 'Unknown option "ambient.night_dmi". Did you mean "ambient.night_dim"?'],
    [{ ...base, ambient: { entity: "sun.sun", night_dim: 1.2 } }, "ambient.night_dim must be at most 1, got 1.2"],
    [{ ...base, ambient: { entity: "sun.sun", day_dim: -0.1 } }, "ambient.day_dim must be at least 0, got -0.1"],
    [{ ...base, ambient: { entity: "sensor.lux", min_lux: -5 } }, "ambient.min_lux must be at least 0, got -5"],
    [{ ...base, ambient: { entity: "sensor.lux", min_lux: 300, max_lux: 300 } }, "ambient.max_lux must be greater than ambient.min_lux (300), got 300"],
    [{ ...base, views: "overview" }, 'views must be a list, got "overview"'],
    [{ ...base, views: ["overview"] }, 'views[0] must be a mapping with name, position and target, got "overview"'],
    [{ ...base, views: [{ name: "  ", position: [1, 2, 3], target: [0, 0, 0] }] }, "views[0].name must be non-empty text"],
    [{ ...base, views: [{ name: "Desk", position: [1, 2, 3], target: [1, 2, 3] }] }, "views[0].position and views[0].target are the same point"],
    [{ ...base, views: [{ name: "Desk", position: [1, 2, 3], target: [0, 0, 0], icon: "sofa" }] }, "views[0].icon must be an icon like mdi:sofa"],
    [{ ...base, views: [{ name: "Desk", position: [1, 2, 3], target: [0, 0, 0], ceiling_cut: -0.5 }] }, "views[0].ceiling_cut must be at least 0, got -0.5"],
    [{ ...base, views: [{ name: "Desk", position: [1, 2, 3], target: [0, 0, 0], celling_cut: 2 }] }, 'Unknown option "views[0].celling_cut". Did you mean "views[0].ceiling_cut"?'],
    [
      {
        ...base,
        views: Array.from({ length: 13 }, (_, i) => ({ name: `V${i}`, position: [i + 1, 1, 1], target: [0, 0, 0] })),
      },
      "views can have at most 12 entries, got 13",
    ],
  ])("rejects %j", (raw, message) => {
    expect(error(raw)).toContain(message);
  });

  test("not a mapping", () => {
    expect(error(null)).toBe("RoomTwin card config must be a mapping");
    expect(error([base])).toBe("RoomTwin card config must be a mapping");
  });

  test("keys the dashboard adds are kept, not rejected", () => {
    const config = parseConfig({
      ...base,
      grid_options: { columns: 12 },
      visibility: [{ condition: "screen", media_query: "(min-width: 0px)" }],
    });
    expect(config.grid_options).toEqual({ columns: 12 });
    expect(config.visibility).toHaveLength(1);
  });

  test("an unknown option far from any known one gets no guess", () => {
    expect(error({ ...base, x: 1 })).toBe('Unknown option "x"');
    expect(error({ ...base, colour: "red" })).toBe('Unknown option "colour"');
    expect(error({ ...base, lihgt: [], pinz: [] })).toBe('Unknown option "lihgt", "pinz"');
  });

  test("HA's disabled flag is kept", () => {
    expect(parseConfig({ ...base, disabled: true }).disabled).toBe(true);
  });

  test("card_mod styling is kept", () => {
    expect(parseConfig({ ...base, card_mod: { style: "ha-card { border: none; }" } }).card_mod).toBeDefined();
  });

  test("an option left empty in YAML falls back to its default", () => {
    const config = parseConfig({ ...base, floor: null, lod_scale: null, ceiling_cut: null, occlude_pins: null });
    expect([config.floor, config.lod_scale, config.ceiling_cut, config.occlude_pins]).toEqual([0, 1, undefined, false]);
    const more = parseConfig({ ...base, up: null, lod: null, camera: null, aspect_ratio: null });
    expect([more.up, more.lod, more.camera, more.aspect_ratio]).toEqual([[0, -1, 0], true, undefined, undefined]);
  });

  test("a light stretches to an end point, and occlude_pins turns on", () => {
    const config = parseConfig({
      ...base,
      occlude_pins: true,
      lights: [{ entity: "light.stairs", anchor: [1, 2, 3], end: [1, -2, 3], radius: 0.8, soft_edge: 0.4, off_dim: 0.4 }],
    });
    expect(config.occlude_pins).toBe(true);
    expect(config.lights[0].end).toEqual([1, -2, 3]);
    // A light with no end reports undefined, not a copy of the anchor.
    expect(parseConfig({ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0] }] }).lights[0].end).toBeUndefined();
  });

  test("an empty name or icon counts as none", () => {
    const config = parseConfig({ ...base, pins: [{ entity: "sensor.t", anchor: [0, 0, 1], name: "", icon: "" }] });
    expect(config.pins[0]).toEqual({ entity: "sensor.t", anchor: [0, 0, 1] });
  });

  test("lights and pins take a name and an icon", () => {
    const config = parseConfig({
      ...base,
      lights: [{ entity: "light.a", anchor: [0, 0, 0], name: "Lamp", icon: "mdi:floor-lamp" }],
      pins: [{ entity: "sensor.t", anchor: [0, 0, 1], name: 21, icon: "local:ceiling_fan" }],
    });
    expect(config.lights[0]).toMatchObject({ name: "Lamp", icon: "mdi:floor-lamp" });
    expect(config.pins[0]).toEqual({ entity: "sensor.t", anchor: [0, 0, 1], name: "21", icon: "local:ceiling_fan" });
  });

  test("lights and pins take Home Assistant tap, hold and double tap actions", () => {
    const tap = { action: "navigate", navigation_path: "/lovelace/garage" };
    const hold = { action: "perform-action", perform_action: "cover.open_cover", confirmation: { text: "Open?" } };
    const double = { action: "more-info" };
    const pin = { entity: "cover.garage", anchor: [0, 0, 0], tap_action: tap, hold_action: hold, double_tap_action: double };
    const config = parseConfig({ ...base, pins: [pin] });
    expect(config.pins[0]).toMatchObject({ tap_action: tap, hold_action: hold, double_tap_action: double });
    expect(bindingRefs(config)[0]).toMatchObject({ double_tap_action: double });
    expect(error({ ...base, pins: [{ entity: "cover.garage", anchor: [0, 0, 0], tap_action: "toggle" }] })).toBe(
      'pins[0].tap_action must be a card action like { action: more-info }, got "toggle"',
    );
    expect(error({ ...base, lights: [{ entity: "light.a", anchor: [0, 0, 0], hold_action: { navigation_path: "/" } }] })).toMatch(
      /^lights\[0\]\.hold_action must be a card action/,
    );
  });

  test("an aspect ratio emptied in the visual editor counts as unset", () => {
    expect(parseConfig({ ...base, aspect_ratio: "" }).aspect_ratio).toBeUndefined();
  });

  test("layout keys from older dashboards are kept", () => {
    const config = parseConfig({ ...base, view_layout: { position: "main" }, layout_options: { grid_columns: 4 } });
    expect(config.view_layout).toEqual({ position: "main" });
    expect(config.layout_options).toEqual({ grid_columns: 4 });
  });

  test("ambient fills in defaults and accepts custom thresholds", () => {
    expect(parseConfig({ ...base, ambient: { entity: "sun.sun" } }).ambient).toEqual({
      entity: "sun.sun",
      night_dim: 0.45,
      day_dim: 1,
      min_lux: 5,
      max_lux: 300,
    });
    expect(
      parseConfig({
        ...base,
        ambient: { entity: "sensor.living_lux", night_dim: 0.3, day_dim: 0.95, min_lux: 10, max_lux: 500 },
      }).ambient,
    ).toEqual({
      entity: "sensor.living_lux",
      night_dim: 0.3,
      day_dim: 0.95,
      min_lux: 10,
      max_lux: 500,
    });
    expect(parseConfig({ ...base, ambient: null }).ambient).toBeUndefined();
  });

  test("views accepts up to 12 presets and omits empty lists", () => {
    const config = parseConfig({
      ...base,
      views: [
        { name: "Overview", position: [1, 2, 3], target: [0, 0, 0] },
        { name: "Desk", icon: "mdi:desk", position: [2, 1, 1], target: [2, 0.8, 0], ceiling_cut: 2.2 },
      ],
    });
    expect(config.views).toEqual([
      { name: "Overview", position: [1, 2, 3], target: [0, 0, 0] },
      { name: "Desk", icon: "mdi:desk", position: [2, 1, 1], target: [2, 0.8, 0], ceiling_cut: 2.2 },
    ]);
    expect(parseConfig({ ...base, views: [] }).views).toBeUndefined();
    expect(parseConfig({ ...base, views: null }).views).toBeUndefined();
    const twelve = parseConfig({
      ...base,
      views: Array.from({ length: 12 }, (_, i) => ({ name: `V${i + 1}`, position: [i + 1, 1, 1], target: [0, 0, 0] })),
    });
    expect(twelve.views).toHaveLength(12);
  });
});

describe("view selection helpers", () => {
  const config = parseConfig({
    ...base,
    ceiling_cut: 2.5,
    camera: { position: [0, 2, 4], target: [0, 1, 0] },
    views: [
      { name: "Desk", position: [2, 1.5, 2], target: [2, 1, 0] },
      { name: "Top down", position: [0, 6, 0.1], target: [0, 0, 0], ceiling_cut: 1.9 },
    ],
  });

  test("viewIndexForKey maps digits 1-9 within bounds", () => {
    expect(viewIndexForKey("1", 3)).toBe(0);
    expect(viewIndexForKey("3", 3)).toBe(2);
    expect(viewIndexForKey("4", 3)).toBeUndefined();
    expect(viewIndexForKey("0", 3)).toBeUndefined();
    expect(viewIndexForKey("Home", 3)).toBeUndefined();
    expect(viewIndexForKey("a", 3)).toBeUndefined();
  });

  test("resolveViewTarget resolves default, inherited ceiling_cut, and preset override", () => {
    expect(resolveViewTarget(config, "default")).toEqual({
      camera: { position: [0, 2, 4], target: [0, 1, 0] },
      ceiling_cut: 2.5,
    });
    expect(resolveViewTarget(config, 0)).toEqual({
      camera: { position: [2, 1.5, 2], target: [2, 1, 0] },
      ceiling_cut: 2.5,
    });
    expect(resolveViewTarget(config, 1)).toEqual({
      camera: { position: [0, 6, 0.1], target: [0, 0, 0] },
      ceiling_cut: 1.9,
    });
    expect(resolveViewTarget(config, 99)).toEqual({
      camera: { position: [0, 2, 4], target: [0, 1, 0] },
      ceiling_cut: 2.5,
    });
  });

  test("effectiveCeilingCut preserves active preset ceiling_cut and previews live edits", () => {
    const noRoomCut = parseConfig({
      ...base,
      views: [
        { name: "Stairs", position: [1, 1, 1], target: [0, 0, 0] },
        { name: "Top down", position: [0, 6, 1], target: [0, 0, 0], ceiling_cut: 7.4 },
      ],
    });
    // Opening editor or making unrelated edits while Top down (index 1) is active preserves 7.4.
    expect(effectiveCeilingCut(noRoomCut, 1, noRoomCut)).toBe(7.4);
    expect(effectiveCeilingCut(noRoomCut, 1, undefined)).toBe(7.4);

    // Dragging Top down's View ceiling cut slider previews immediately even if activeView was cleared by orbit.
    const adjusted = {
      ...noRoomCut,
      views: noRoomCut.views!.map((v, i) => (i === 1 ? { ...v, ceiling_cut: 6.2 } : v)),
    };
    expect(effectiveCeilingCut(adjusted, null, noRoomCut)).toBe(6.2);
    expect(effectiveCeilingCut(adjusted, 1, noRoomCut)).toBe(6.2);

    // Turning off Top down's View ceiling cut reverts to card ceiling_cut (undefined).
    const cleared = {
      ...noRoomCut,
      views: noRoomCut.views!.map((v, i) => (i === 1 ? { ...v, ceiling_cut: undefined } : v)),
    };
    expect(effectiveCeilingCut(cleared, 1, noRoomCut)).toBeUndefined();

    // Dragging the Room ceiling_cut slider previews the card ceiling_cut directly.
    const roomCutChanged = { ...noRoomCut, ceiling_cut: 5.5 };
    expect(effectiveCeilingCut(roomCutChanged, 1, noRoomCut)).toBe(5.5);
  });
});

test("splatExtension ignores query strings and dots in folders", () => {
  expect(splatExtension("/local/roomtwin/living.SPZ?v=2")).toBe("spz");
  expect(splatExtension("/local/room.twin/living")).toBe("");
  expect(splatExtension("https://example.com/a.ply#x")).toBe("ply");
});

test("aspectRatio", () => {
  expect(aspectRatio(undefined)).toBeCloseTo(16 / 9);
  expect(aspectRatio("4:3")).toBeCloseTo(4 / 3);
  expect(aspectRatio("21/9")).toBeCloseTo(21 / 9);
  expect(aspectRatio(1.5)).toBe(1.5);
  expect(() => aspectRatio(0)).toThrow(ConfigError);
  expect(() => aspectRatio("0:1")).toThrow(ConfigError);
  expect(() => aspectRatio("1:0")).toThrow(ConfigError);
  // HA's visual editor sends text, so a plain number arrives as a string.
  expect(aspectRatio("1.5")).toBe(1.5);
  expect(aspectRatio(" 2 ")).toBe(2);
  expect(aspectRatio("4x3")).toBeCloseTo(4 / 3);
  expect(() => aspectRatio(61)).toThrow('Put it in quotes: "1:1"');
  expect(() => aspectRatio(243)).toThrow('unquoted 4:3. Put it in quotes: "4:3"');
});

test("sort_precision accepts 16 or 32 and rejects other values", () => {
  expect(parseConfig({ splat: "/local/room.spz" }).sort_precision).toBeUndefined();
  expect(parseConfig({ splat: "/local/room.spz", sort_precision: 16 }).sort_precision).toBe(16);
  expect(parseConfig({ splat: "/local/room.spz", sort_precision: 32 }).sort_precision).toBe(32);
  expect(() => parseConfig({ splat: "/local/room.spz", sort_precision: 8 })).toThrow(/sort_precision must be 16 or 32/);
  expect(() => parseConfig({ splat: "/local/room.spz", sort_precision: "16" })).toThrow(/sort_precision must be 16 or 32/);
});
