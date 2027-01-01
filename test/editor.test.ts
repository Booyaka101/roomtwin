import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import { parseConfig, type RoomTwinConfig, type Vec3 } from "../src/config";
import {
  CollinearError,
  createPortalDraft,
  floorFromPoints,
  followPortalSelection,
  followSelection,
  followViewSelection,
  nextPortalId,
  patchLightBinding,
  patchPortal,
  patchViewAngle,
  roomRanges,
  toCardConfig,
  toYaml,
} from "../src/editor";

describe("floorFromPoints", () => {
  test("a level floor gives +Y up and its height", () => {
    const { up, floor } = floorFromPoints([[0, -1.2, 0], [2, -1.2, 0], [0, -1.2, 3]], [0, 1, 0]);
    expect(up).toEqual([0, 1, 0]);
    expect(floor).toBe(-1.2);
  });

  test("the normal points towards the viewer whatever order the taps came in", () => {
    const viewer: Vec3 = [0, 5, 0];
    expect(floorFromPoints([[0, 0, 0], [0, 0, 3], [2, 0, 0]], viewer).up).toEqual([0, 1, 0]);
    expect(floorFromPoints([[0, 0, 0], [2, 0, 0], [0, 0, 3]], viewer).up).toEqual([0, 1, 0]);
  });

  test("a Z-up capture", () => {
    const { up, floor } = floorFromPoints([[0, 0, 0.5], [1, 0, 0.5], [0, 1, 0.5]], [0, 0, 3]);
    expect(up).toEqual([0, 0, 1]);
    expect(floor).toBe(0.5);
  });

  test("a sloped capture: every tapped point ends up at height 0", () => {
    const points: [Vec3, Vec3, Vec3] = [[0.1, 0.3, -1], [2.2, 0.5, 0.4], [-1, 0.9, 2.5]];
    const { up, floor } = floorFromPoints(points, [0, 5, 0]);
    expect(Math.hypot(...up)).toBeCloseTo(1, 3);
    for (const p of points) expect(up[0] * p[0] + up[1] * p[1] + up[2] * p[2] - floor).toBeCloseTo(0, 3);
  });

  test.each([
    ["in a line", [[0, 0, 0], [1, 0, 0], [3, 0, 0]]],
    ["nearly in a line", [[0, 0, 0], [1, 0, 0.01], [3, 0, 0]]],
    ["with two the same", [[1, 0, 1], [1, 0, 1], [3, 0, 0]]],
    ["all the same", [[1, 0, 1], [1, 0, 1], [1, 0, 1]]],
    ["with two a centimetre apart", [[0, 0, 0], [0.01, 0, 0.001], [3, 0, 2]]],
  ])("rejects points %s", (_, points) => {
    expect(() => floorFromPoints(points as [Vec3, Vec3, Vec3], [0, 1, 0])).toThrow(CollinearError);
  });
});

describe("toYaml", () => {
  const full = {
    type: "custom:roomtwin-card",
    splat: "/local/roomtwin/living room.spz",
    up: [0.0012, 0.9999, -0.0105],
    floor: -1.234,
    ceiling_cut: 2.3,
    aspect_ratio: "4:3",
    lod: false,
    lod_scale: 0.5,
    camera: { position: [1, 1.6, 3], target: [0, 0.8, -1] },
    lights: [
      { entity: "light.floor_lamp", anchor: [1.42, 0.35, -2.1], radius: 1.6, soft_edge: 0.6, off_dim: 0.45 },
      { entity: "switch.fairy_lights", anchor: [-3, 2, 0], radius: 0.5, soft_edge: 0, off_dim: 1 },
    ],
    pins: [
      { entity: "sensor.living_temperature", anchor: [-0.8, 1.1, -2.9] },
      { entity: "binary_sensor.door", anchor: [0, 0, 0], name: "Door: front # main" },
      { entity: "sensor.yes", anchor: [0, 0, 0], name: "yes" },
      { entity: "sensor.quote", anchor: [0, 0, 0], name: 'Say "hi"\nthere' },
      {
        entity: "cover.garage",
        anchor: [2, 0, 1],
        tap_action: { action: "navigate", navigation_path: "/lovelace/garage" },
        hold_action: { action: "perform-action", perform_action: "cover.toggle", target: { entity_id: "cover.garage" }, confirmation: true },
      },
    ],
    grid_options: { columns: "full" },
    visibility: [{ condition: "screen", media_query: "(min-width: 600px)" }],
    card_mod: { style: "ha-card {\n  border: none;\n}\n" },
  };

  test("round-trips a full config through YAML and back into the card's parser", () => {
    const config = parseConfig(full);
    expect(parseConfig(parse(toYaml(config)))).toEqual(config);
  });

  test("round-trips the minimal config and leaves defaults out", () => {
    const config = parseConfig({ type: "custom:roomtwin-card", splat: "/local/roomtwin/living.spz" });
    const yaml = toYaml(config);
    expect(yaml).toBe("type: custom:roomtwin-card\nsplat: /local/roomtwin/living.spz\nup: [0, -1, 0]\n");
    expect(parseConfig(parse(yaml))).toEqual(config);
  });

  test("the stored card config leaves defaults and cleared options out", () => {
    const config = parseConfig({ ...full, floor: 0, lod: true, lod_scale: 1, lights: [], pins: [{ entity: "sensor.t", anchor: [0, 0, 0] }] });
    config.pins[0].name = undefined;
    const card = toCardConfig(config);
    expect(Object.keys(card)).toEqual(["type", "splat", "up", "ceiling_cut", "aspect_ratio", "camera", "pins", "grid_options", "visibility", "card_mod"]);
    expect(card.pins).toEqual([{ entity: "sensor.t", anchor: [0, 0, 0] }]);
  });

  test("writes anchors as flow lists and lights as a block list", () => {
    const yaml = toYaml(parseConfig(full));
    expect(yaml).toContain(
      [
        "lights:",
        "  - entity: light.floor_lamp",
        "    anchor: [1.42, 0.35, -2.1]",
        "    radius: 1.6",
        "    soft_edge: 0.6",
        "    off_dim: 0.45",
      ].join("\n"),
    );
    expect(yaml).toContain('splat: "/local/roomtwin/living room.spz"');
    expect(yaml).toContain('aspect_ratio: "4:3"');
  });

  test("float noise from sliders is rounded away", () => {
    const config = parseConfig({
      ...full,
      lights: [{ entity: "light.a", anchor: [0.1 + 0.2, 0, 0], radius: 0.30000000000000004 }],
    });
    const yaml = toYaml(config);
    expect(yaml).toContain("anchor: [0.3, 0, 0]");
    expect(yaml).toContain("radius: 0.3\n");
  });

  test("actions and other cards' options keep their numbers exactly", () => {
    const config = parseConfig({
      ...full,
      pins: [{ entity: "sensor.t", anchor: [0.1 + 0.2, 0, 0], tap_action: { action: "perform-action", perform_action: "light.turn_on", data: { brightness_pct: 0.123456789 } } }],
      visibility: [{ condition: "numeric_state", entity: "sensor.t", above: 20.000012345 }],
    });
    const card = toCardConfig(config) as { pins: { anchor: number[]; tap_action: { data: { brightness_pct: number } } }[]; visibility: { above: number }[] };
    expect(card.pins[0].anchor).toEqual([0.3, 0, 0]);
    expect(card.pins[0].tap_action.data.brightness_pct).toBe(0.123456789);
    expect(card.visibility[0].above).toBe(20.000012345);
    expect(parse(toYaml(config))).toEqual(card);
  });

  test("keys that YAML would misread are quoted, and empty mappings survive", () => {
    const config = parseConfig({
      ...full,
      card_mod: { style: { "#states > div": "padding: 0;", "": "x" } },
      grid_options: {},
      visibility: [{}],
    });
    const yaml = toYaml(config);
    expect(yaml).toContain('"#states > div": "padding: 0;"');
    expect(yaml).toContain("grid_options: {}");
    expect(parseConfig(parse(yaml))).toEqual(config);
  });

  test("round-trips ambient and views through YAML, omitting defaults", () => {
    const withExtras = parseConfig({
      type: "custom:roomtwin-card",
      splat: "/local/roomtwin/living.spz",
      ambient: { entity: "sun.sun", night_dim: 0.4 },
      views: [
        { name: "Overview", position: [1.1 + 0.2, 2, 3], target: [0, 0, 0] },
        { name: "Desk", icon: "mdi:desk", position: [2, 1.5, 1], target: [2, 1, 0], ceiling_cut: 2.1 },
      ],
    });
    const yaml = toYaml(withExtras);
    expect(yaml).toContain("ambient:\n  entity: sun.sun\n  night_dim: 0.4\n");
    expect(yaml).not.toContain("day_dim:");
    expect(yaml).not.toContain("min_lux:");
    expect(yaml).toContain("views:\n  - name: Overview\n    position: [1.3, 2, 3]");
    expect(yaml).toContain("icon: mdi:desk");
    expect(yaml).toContain("ceiling_cut: 2.1");
    expect(parseConfig(parse(yaml))).toEqual(withExtras);

    const withLux = parseConfig({
      type: "custom:roomtwin-card",
      splat: "/local/roomtwin/living.spz",
      ambient: { entity: "sensor.lux", night_dim: 0.45, day_dim: 0.9, min_lux: 10, max_lux: 400 },
    });
    const luxYaml = toYaml(withLux);
    expect(luxYaml).not.toContain("night_dim:");
    expect(luxYaml).toContain("day_dim: 0.9");
    expect(luxYaml).toContain("min_lux: 10");
    expect(luxYaml).toContain("max_lux: 400");
    expect(parseConfig(parse(luxYaml))).toEqual(withLux);
  });
});

describe("followViewSelection", () => {
  const baseViews = parseConfig({
    type: "custom:roomtwin-card",
    splat: "/local/roomtwin/living.spz",
    views: [
      { name: "A", position: [1, 1, 1], target: [0, 0, 0] },
      { name: "B", position: [2, 1, 1], target: [0, 0, 0] },
      { name: "C", position: [3, 1, 1], target: [0, 0, 0] },
    ],
  });

  test("follows a reordered or shifted view by identity", () => {
    const swapped: RoomTwinConfig = { ...baseViews, views: [baseViews.views![1], baseViews.views![0], baseViews.views![2]] };
    expect(followViewSelection(0, baseViews, swapped)).toBe(1);
    const trimmed: RoomTwinConfig = { ...baseViews, views: baseViews.views!.slice(1) };
    expect(followViewSelection(2, baseViews, trimmed)).toBe(1);
    expect(followViewSelection(0, baseViews, trimmed)).toBeNull();
  });

  test("keeps slot when view was edited in place, clears when removed", () => {
    const renamed: RoomTwinConfig = {
      ...baseViews,
      views: baseViews.views!.map((v, i) => (i === 1 ? { ...v, name: "Desk" } : v)),
    };
    expect(followViewSelection(1, baseViews, renamed)).toBe(1);
    expect(followViewSelection(null, baseViews, renamed)).toBeNull();
    expect(followViewSelection(0, baseViews, { ...baseViews, views: undefined })).toBeNull();
  });
});

describe("patchViewAngle", () => {
  test("updates position and target while preserving preset ceiling_cut, name, and icon", () => {
    const views = parseConfig({
      type: "custom:roomtwin-card",
      splat: "/local/roomtwin/living.spz",
      views: [
        { name: "Stairs", icon: "mdi:stairs", position: [1, 1, 1], target: [0, 0, 0] },
        { name: "Top down", icon: "mdi:floor-plan", position: [0, 8, 2], target: [0, 0, 0], ceiling_cut: 7.4 },
      ],
    }).views!;
    const updated = patchViewAngle(views, 1, { position: [1, 9, 3], target: [0.5, 1, -0.5] });
    expect(updated[1]).toEqual({
      name: "Top down",
      icon: "mdi:floor-plan",
      position: [1, 9, 3],
      target: [0.5, 1, -0.5],
      ceiling_cut: 7.4,
    });
    expect(updated[0]).toBe(views[0]);
  });
});

describe("followSelection", () => {
  const config = parseConfig({
    type: "custom:roomtwin-card",
    splat: "/local/roomtwin/living.spz",
    lights: [{ entity: "light.desk", anchor: [0, 0, 0], radius: 1, soft_edge: 0.5, off_dim: 0.45 }],
    pins: [
      { entity: "light.desk", anchor: [1, 0, 0] },
      { entity: "light.desk", anchor: [2, 0, 0] },
      { entity: "sensor.temperature", anchor: [3, 0, 0] },
    ],
  });

  test("follows the same binding when an undo removes one before it", () => {
    const after: RoomTwinConfig = { ...config, pins: config.pins.slice(1) };
    expect(followSelection({ kind: "pin", index: 2 }, config, after)).toEqual({ kind: "pin", index: 1 });
    expect(followSelection({ kind: "light", index: 0 }, config, { ...config, lights: [] })).toBeNull();
  });

  test("keeps the slot when the step only replaced the selected binding", () => {
    const moved: RoomTwinConfig = {
      ...config,
      pins: config.pins.map((p, i) => (i === 1 ? { ...p, anchor: [9, 9, 9] as Vec3 } : p)),
    };
    expect(followSelection({ kind: "pin", index: 1 }, moved, config)).toEqual({ kind: "pin", index: 1 });
  });

  test("clears when the binding is gone and a same-entity neighbour slid into its slot", () => {
    const added: RoomTwinConfig = { ...config, pins: [{ entity: "light.desk", anchor: [5, 0, 0] }, ...config.pins] };
    expect(followSelection({ kind: "pin", index: 0 }, added, config)).toBeNull();
  });

  test("clears when the selected binding itself was undone away", () => {
    const added: RoomTwinConfig = { ...config, pins: [...config.pins, { entity: "light.hall", anchor: [4, 0, 0] }] };
    expect(followSelection({ kind: "pin", index: 3 }, added, config)).toBeNull();
    expect(followSelection(null, config, config)).toBeNull();
    expect(followSelection({ kind: "pin", index: 9 }, config, config)).toBeNull();
  });
});

describe("roomRanges", () => {
  test("a metric room gets centimetre steps and a cut just under its ceiling", () => {
    expect(roomRanges(2.6)).toEqual({ step: 0.01, radiusMax: 5.2, softEdgeMax: 2.6, cutMax: 3.2, suggestedCut: 2.34, radius: 1, softEdge: 0.5 });
  });

  test("an unscaled COLMAP capture gets ranges that fit it", () => {
    expect(roomRanges(8.62)).toEqual({ step: 0.01, radiusMax: 17.3, softEdgeMax: 8.7, cutMax: 10.4, suggestedCut: 7.76, radius: 3.4, softEdge: 1.7 });
  });

  test("a capture in small units gets finer steps", () => {
    expect(roomRanges(0.4)).toEqual({ step: 0.001, radiusMax: 0.8, softEdgeMax: 0.4, cutMax: 0.48, suggestedCut: 0.36, radius: 0.16, softEdge: 0.08 });
  });

  test("very large and very small captures get whole or fine steps without float noise", () => {
    expect(roomRanges(150)).toMatchObject({ step: 1, radiusMax: 300, cutMax: 180, radius: 60, softEdge: 30 });
    expect(roomRanges(0.05).step).toBe(0.0001);
    expect(roomRanges(0.005).step).toBe(0.00001);
  });

  test("an empty or flat capture falls back to a normal room", () => {
    expect(roomRanges(0)).toEqual({ step: 0.01, radiusMax: 5, softEdgeMax: 2.5, cutMax: 3, suggestedCut: 2.25, radius: 1, softEdge: 0.5 });
  });
});

test("toCardConfig emits sort_precision only for 16-bit tablet mode and preserves light occlude flag", () => {
  const base = parseConfig({
    splat: "/local/room.spz",
    sort_precision: 32,
    lights: [{ entity: "light.lamp", anchor: [1, 2, 3], occlude: true }],
  });
  const card32 = toCardConfig(base);
  expect(card32.sort_precision).toBeUndefined();
  expect((card32.lights as { occlude?: boolean }[])[0].occlude).toBe(true);

  const card16 = toCardConfig({ ...base, sort_precision: 16 });
  expect(card16.sort_precision).toBe(16);
});

test("patchLightBinding clears stale occlusion_probe when geometry changes and keeps it for non-geometry edits", () => {
  const probe = {
    directions: [[1, 0, 0] as Vec3],
    distances: [1.5],
    visibility: [0.75],
    mean_visibility: 0.75,
    effective_radius: 1.5,
  };
  const light = { entity: "light.lamp", anchor: [1, 2, 3] as Vec3, radius: 2, soft_edge: 0.5, off_dim: 0.45, occlude: true, occlusion_probe: probe };
  expect(patchLightBinding(light, { name: "Desk" }).occlusion_probe).toBe(probe);
  expect(patchLightBinding(light, { off_dim: 0.3 }).occlusion_probe).toBe(probe);
  expect(patchLightBinding(light, { anchor: [2, 2, 3] }).occlusion_probe).toBeUndefined();
  expect(patchLightBinding(light, { radius: 3 }).occlusion_probe).toBeUndefined();
  expect(patchLightBinding(light, { end: [4, 2, 3] }).occlusion_probe).toBeUndefined();
});

describe("portal editor helpers", () => {
  test("nextPortalId and createPortalDraft produce unique valid configs that round-trip YAML", () => {
    expect(nextPortalId([])).toBe("portal-1");
    expect(nextPortalId([], "Kitchen Door")).toBe("kitchen-door");
    const first = createPortalDraft([1, 1.2, 2], []);
    expect(first).toMatchObject({
      id: "portal-1",
      name: "Portal 1",
      splat: "/local/roomtwin/portal-1.spz",
      anchor: [1, 1.2, 2],
      prefetch_distance: 4,
      unload_distance: 8,
    });
    const second = createPortalDraft([3, 1.2, 0], [first]);
    expect(second.id).toBe("portal-2");
    expect(nextPortalId([first, second], "portal-1")).toBe("portal-1-1");

    const config = parseConfig({ splat: "/local/roomtwin/living.spz", portals: [first, second] });
    expect(parseConfig(parse(toYaml(config)))).toEqual(config);
  });

  test("patchPortal enforces unload_distance >= prefetch_distance >= 0.1 and updates camera", () => {
    const initial = [createPortalDraft([1, 1, 1], [])];
    const raised = patchPortal(initial, 0, { prefetch_distance: 10 });
    expect(raised[0].prefetch_distance).toBe(10);
    expect(raised[0].unload_distance).toBe(10);

    const lowered = patchPortal(raised, 0, { unload_distance: 5 });
    expect(lowered[0].unload_distance).toBe(10);

    const tiny = patchPortal(initial, 0, { prefetch_distance: 0.01 });
    expect(tiny[0].prefetch_distance).toBe(0.1);

    const withCam = patchPortal(initial, 0, { camera: { position: [2, 1.5, 2], target: [2, 1, 0] } });
    expect(withCam[0].camera).toEqual({ position: [2, 1.5, 2], target: [2, 1, 0] });
    const cleared = patchPortal(withCam, 0, { camera: undefined });
    expect(cleared[0].camera).toBeUndefined();
  });

  test("followPortalSelection tracks identity across undo/redo of creation, edits, and deletion", () => {
    const p1 = createPortalDraft([1, 0, 0], []);
    const p2 = createPortalDraft([2, 0, 0], [p1]);
    const base = parseConfig({ splat: "/local/room.spz", portals: [p1, p2] });
    const [bp1, bp2] = base.portals!;

    // Undoing portal 0 removal moves selection for portal 2 back from 0 to 1.
    const removedFirst: RoomTwinConfig = { ...base, portals: [bp2] };
    expect(followPortalSelection(0, removedFirst, base)).toBe(1);

    // Undoing portal creation clears selection when portals becomes undefined.
    const created: RoomTwinConfig = { ...base, portals: [bp1] };
    expect(followPortalSelection(0, created, { ...base, portals: undefined })).toBeNull();

    // Undoing an in-place edit keeps the slot.
    const renamed: RoomTwinConfig = { ...base, portals: [{ ...bp1, name: "Hall" }, bp2] };
    expect(followPortalSelection(0, renamed, base)).toBe(0);
  });
});

