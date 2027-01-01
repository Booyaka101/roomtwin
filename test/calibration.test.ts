import { describe, expect, test } from "vitest";
import { importRoomscaleCalibration, parseCalibrationYaml } from "../src/calibration";
import { ConfigError, parseConfig } from "../src/config";
import { toYaml } from "../src/editor";

describe("roomscale calibration YAML importer", () => {
  const sampleYaml = `
# Roomscale capture manifest
splat: /local/roomtwin/living.rad
calibration:
  scale: 2.0
  origin: [1, 0, -1]
  floor_points:
    - [0, 0, 0]
    - [2, 0, 0]
    - [0, 0, 2]
  viewer: [1, 1.5, 1]
  ceiling_cut: 2.4
camera:
  position: [0, 1.5, 2]
  target: [0, 1.0, 0]
anchors:
  - entity: light.ceiling
    position: [0.5, 2.2, 0]
    radius: 1.5
    soft_edge: 0.4
    occlude: true
    name: Main Ceiling
  - entity: sensor.living_temp
    position: [1.0, 1.1, 0.5]
    name: "Temp: living #1"
    icon: mdi:thermometer
portals:
  - id: kitchen
    name: Kitchen
    splat: /local/roomtwin/kitchen.sog
    anchor: [2, 1, 0]
    prefetch_distance: 2.5
    unload_distance: 5.0
`;

  test("parses YAML subset with comments, inline vectors, quoted strings and nested lists", () => {
    const parsed = parseCalibrationYaml(sampleYaml);
    expect(parsed.splat).toBe("/local/roomtwin/living.rad");
    expect((parsed.calibration as Record<string, unknown>).scale).toBe(2);
    expect((parsed.anchors as unknown[])).toHaveLength(2);
  });

  test("imports roomscale calibration, resolves 3-point floor, scales anchors and validates via parseConfig", () => {
    const config = importRoomscaleCalibration(sampleYaml);
    expect(config.splat).toBe("/local/roomtwin/living.rad");
    expect(config.up).toEqual([0, 1, 0]);
    expect(config.floor).toBe(0);
    expect(config.ceiling_cut).toBeCloseTo(4.8, 4);

    // scale=2, origin=[1, 0, -1]: [0.5, 2.2, 0] -> [2, 4.4, -1]
    expect(config.lights).toHaveLength(1);
    expect(config.lights[0]).toMatchObject({
      entity: "light.ceiling",
      anchor: [2, 4.4, -1],
      radius: 3.0,
      soft_edge: 0.8,
      occlude: true,
      name: "Main Ceiling",
    });

    expect(config.pins).toHaveLength(1);
    expect(config.pins[0]).toMatchObject({
      entity: "sensor.living_temp",
      anchor: [3, 2.2, 0],
      name: "Temp: living #1",
      icon: "mdi:thermometer",
    });

    expect(config.portals).toHaveLength(1);
    expect(config.portals![0]).toMatchObject({
      id: "kitchen",
      splat: "/local/roomtwin/kitchen.sog",
      anchor: [5, 2, -1],
      prefetch_distance: 5,
      unload_distance: 10,
    });

    // Round-trips cleanly through RoomTwin's YAML serializer and parseConfig.
    const serialized = toYaml(config);
    expect(parseConfig(parseCalibrationYaml(serialized))).toEqual(config);
  });

  test("applies rotation_y_deg around Y and respects explicit kind overrides", () => {
    const config = importRoomscaleCalibration({
      splat: "/local/roomtwin/hall.spz",
      calibration: { rotation_y_deg: 90 },
      anchors: [
        { entity: "light.indicator", kind: "pin", position: [1, 0.5, 0] },
        { entity: "input_boolean.strip", kind: "light", position: [0, 1, 1], radius: 0.8 },
      ],
    });
    expect(config.pins).toHaveLength(1);
    expect(config.pins[0].anchor).toEqual([0, 0.5, -1]);
    expect(config.lights).toHaveLength(1);
    expect(config.lights[0].anchor).toEqual([1, 1, 0]);
  });

  test("rejects collinear floor_points, bad scale, and duplicate portal ids", () => {
    expect(() =>
      importRoomscaleCalibration({
        splat: "/local/a.spz",
        calibration: { floor_points: [[0, 0, 0], [1, 0, 0], [2, 0, 0]] },
      }),
    ).toThrow(ConfigError);

    expect(() =>
      importRoomscaleCalibration({
        splat: "/local/a.spz",
        calibration: { scale: 0 },
      }),
    ).toThrow(ConfigError);

    expect(() =>
      importRoomscaleCalibration({
        splat: "/local/a.spz",
        portals: [
          { id: "dup", splat: "/local/b.rad", anchor: [1, 0, 0] },
          { id: "dup", splat: "/local/c.sog", anchor: [2, 0, 0] },
        ],
      }),
    ).toThrow(/Duplicate portal id/);
  });

  test("preserves sort_precision when importing tablet or desktop calibration YAML", () => {
    const tablet = importRoomscaleCalibration(`
splat: /local/roomtwin/hall.spz
sort_precision: 16
`);
    expect(tablet.sort_precision).toBe(16);

    const desktop = importRoomscaleCalibration(`
splat: /local/roomtwin/hall.spz
sort_precision: 32
`);
    expect(desktop.sort_precision).toBe(32);
  });
});
