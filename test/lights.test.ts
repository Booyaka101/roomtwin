import { describe, expect, test } from "vitest";
import * as THREE from "three";
import { SplatEdit, SplatEditRgbaBlendMode, SplatEditSdf, SplatEditSdfType } from "@sparkjsdev/spark";
import {
  LightRig,
  ambientFactor,
  bakeLightOcclusionProbe,
  compensatedLightColor,
  evaluateProbeVisibility,
  fibonacciDirections,
  fitOcclusionEllipsoid,
  lightColor,
  probeOrigin,
  type Rgb,
} from "../src/lights";
import type { AmbientConfig, Vec3 } from "../src/config";
import { entity } from "./helpers";

function expectRgb(actual: number[], expected: number[]) {
  expected.forEach((value, i) => expect(Math.abs(actual[i] - value)).toBeLessThan(1e-4));
}

describe("lightColor", () => {
  test("off dims to off_dim", () => {
    expectRgb(lightColor(entity("light.lamp", "off"), 0.45), [0.45, 0.45, 0.45]);
  });

  test("full brightness without colour is untouched", () => {
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: 255 }), 0.45), [1, 1, 1]);
  });

  test("half brightness with a warm colour", () => {
    const color = lightColor(entity("light.lamp", "on", { brightness: 128, rgb_color: [255, 180, 120] }), 0.45);
    expectRgb(color, [0.72608, 0.56592, 0.43779]);
    const hs = { brightness: 128, rgb_color: [255, 180, 120] as Rgb, color_mode: "hs" };
    expectRgb(lightColor(entity("light.lamp", "on", hs), 0.45), [0.72608, 0.56592, 0.43779]);
  });

  test("a saturated colour tints the room without blacking out the other channels", () => {
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: 255, rgb_color: [255, 0, 0], color_mode: "hs" }), 0.45), [1, 0.25, 0.25]);
  });

  test("a white bulb in color_temp mode is not tinted by the rgb_color HA derives for it", () => {
    const warm = { brightness: 255, color_mode: "color_temp", color_temp_kelvin: 2700, rgb_color: [255, 167, 87] as Rgb };
    expectRgb(lightColor(entity("light.lamp", "on", warm), 0.45), [1, 1, 1]);
  });

  test("unavailable and missing entities count as off", () => {
    expectRgb(lightColor(entity("light.lamp", "unavailable"), 0.3), [0.3, 0.3, 0.3]);
    expectRgb(lightColor(undefined, 0.3), [0.3, 0.3, 0.3]);
  });

  test("an on switch has no brightness and counts as full", () => {
    expectRgb(lightColor(entity("switch.lamp", "on"), 0.45), [1, 1, 1]);
  });

  test("a light reporting only brightness_pct still scales the room", () => {
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: null, brightness_pct: 50 }), 0.45), [0.725, 0.725, 0.725]);
    expectRgb(lightColor(entity("light.lamp", "on", { brightness_pct: 100 }), 0.45), [1, 1, 1]);
    // brightness wins when both are there, as in HA.
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: 128, brightness_pct: 100 }), 0.45), [0.72608, 0.72608, 0.72608]);
  });

  test("null brightness or a black rgb_color fall back to plain white", () => {
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: null, rgb_color: [0, 0, 0] }), 0.45), [1, 1, 1]);
  });

  test("off_dim of 1 means the light never changes the room", () => {
    expectRgb(lightColor(entity("light.lamp", "off"), 1), [1, 1, 1]);
    expectRgb(lightColor(entity("light.lamp", "on", { brightness: 1 }), 1), [1, 1, 1]);
  });
});

describe("LightRig", () => {
  const binding = (entity: string, x: number) => ({
    entity,
    anchor: [x, 1, 2] as Vec3,
    radius: 1.5,
    soft_edge: 0.4,
    off_dim: 0.45,
  });

  function sdfs(parent: THREE.Object3D): SplatEditSdf[] {
    return parent.children.map((edit) => {
      expect(edit).toBeInstanceOf(SplatEdit);
      expect((edit as SplatEdit).rgbaBlendMode).toBe(SplatEditRgbaBlendMode.MULTIPLY);
      expect(edit.children).toHaveLength(1);
      return edit.children[0] as SplatEditSdf;
    });
  }

  test("one soft multiply sphere per light, placed at its anchor", () => {
    const parent = new THREE.Object3D();
    new LightRig(parent).setBindings([binding("light.a", 0), binding("light.b", 3)]);
    const [a, b] = sdfs(parent);
    expect(a.type).toBe(SplatEditSdfType.SPHERE);
    expect(a.radius).toBe(1.5);
    expect(b.position.toArray()).toEqual([3, 1, 2]);
    expect((parent.children[0] as SplatEdit).softEdge).toBe(0.4);
  });

  test("a soft edge wider than the sphere is narrowed so its middle still takes the full colour", () => {
    const parent = new THREE.Object3D();
    new LightRig(parent).setBindings([{ ...binding("light.a", 0), radius: 0.2, soft_edge: 1 }]);
    expect((parent.children[0] as SplatEdit).softEdge).toBe(0.4);
  });

  test("an end point turns the light into a capsule between the two", () => {
    const parent = new THREE.Object3D();
    new LightRig(parent).setBindings([{ ...binding("light.a", 0), end: [0, 4, 2] }]);
    const [sdf] = sdfs(parent);
    expect(sdf.type).toBe(SplatEditSdfType.CAPSULE);
    // Spark's SDF takes a segment of full length along local +Y, centred on the shape.
    expect(sdf.scale.y).toBe(3);
    expect(sdf.position.toArray()).toEqual([0, 2.5, 2]);
    expect(sdf.radius).toBe(1.5);
    // The far end straight up: no rotation away from +Y.
    expect(sdf.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
    // A capsule across the room rotates +Y onto the direction between the ends.
    const other = new THREE.Object3D();
    new LightRig(other).setBindings([{ ...binding("light.a", 0), end: [3, 1, 2] }]);
    const [across] = sdfs(other);
    expect(across.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(Math.PI / 2, 6);
    expect(across.position.toArray()).toEqual([1.5, 1, 2]);
  });

  test("a capsule turns back into a sphere at its anchor when the end is removed", () => {
    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    rig.setBindings([{ ...binding("light.a", 0), end: [4, 1, 2] }]);
    rig.setBindings([binding("light.a", 0)]);
    const [sdf] = sdfs(parent);
    expect(sdf.type).toBe(SplatEditSdfType.SPHERE);
    expect(sdf.position.toArray()).toEqual([0, 1, 2]);
    expect(sdf.scale.toArray()).toEqual([1, 1, 1]);
    expect(sdf.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
  });

  test("applyStates recolours and reports whether anything changed", () => {
    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    rig.setBindings([binding("light.a", 0)]);
    const states = { "light.a": entity("light.a", "off") };
    expect(rig.applyStates(states)).toBe(true);
    expect(sdfs(parent)[0].color.toArray()).toEqual([0.45, 0.45, 0.45]);
    expect(rig.applyStates(states)).toBe(false);
    expect(rig.applyStates({ "light.a": entity("light.a", "on", { brightness: 255 }) })).toBe(true);
    expect(sdfs(parent)[0].color.toArray()).toEqual([1, 1, 1]);
  });

  test("more than 16 lights each get their own edit, and removing bindings removes edits", () => {
    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    rig.setBindings(Array.from({ length: 24 }, (_, i) => binding(`light.l${i}`, i)));
    expect(sdfs(parent)).toHaveLength(24);
    rig.setBindings([binding("light.l0", 0)]);
    expect(sdfs(parent)).toHaveLength(1);
    rig.dispose();
    expect(parent.children).toHaveLength(0);
  });

  test("ambient creates a whole-room ALL edit and compensates ON lamps at night", () => {
    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    const ambient: AmbientConfig = { entity: "sun.sun", night_dim: 0.4, day_dim: 1 };
    rig.setAmbient(ambient);
    rig.setBindings([binding("light.a", 0)]);

    // Two edits: ambient (ALL, ordering 0) + light.a (SPHERE).
    expect(parent.children).toHaveLength(2);
    const ambientEdit = parent.children[0] as SplatEdit;
    const ambientSdf = ambientEdit.children[0] as SplatEditSdf;
    const lampSdf = parent.children[1].children[0] as SplatEditSdf;
    expect(ambientEdit.ordering).toBe(0);
    expect(ambientSdf.type).toBe(SplatEditSdfType.ALL);

    // Night + lamp OFF: room dims to 0.4, lamp avoids double-dimming (final = 0.4 * 1.0 = 0.4).
    const nightOff = {
      "sun.sun": entity("sun.sun", "below_horizon", { elevation: -12 }),
      "light.a": entity("light.a", "off"),
    };
    expect(rig.applyStates(nightOff)).toBe(true);
    expectRgb(ambientSdf.color.toArray(), [0.4, 0.4, 0.4]);
    expectRgb(lampSdf.color.toArray(), [1, 1, 1]);
    expect(ambientSdf.color.r * lampSdf.color.r).toBeCloseTo(0.4, 4);
    expect(rig.applyStates(nightOff)).toBe(false);

    // Night + lamp ON: room stays 0.4, lamp lifts its region back to 1.0 (0.4 * 2.5 = 1.0).
    const nightOn = {
      "sun.sun": entity("sun.sun", "below_horizon", { elevation: -12 }),
      "light.a": entity("light.a", "on", { brightness: 255 }),
    };
    expect(rig.applyStates(nightOn)).toBe(true);
    expectRgb(ambientSdf.color.toArray(), [0.4, 0.4, 0.4]);
    expectRgb(lampSdf.color.toArray(), [2.5, 2.5, 2.5]);
    expect(ambientSdf.color.r * lampSdf.color.r).toBeCloseTo(1.0, 4);

    // Night + coloured lamp ON: final tint inside sphere equals lightColor ([1, 0.25, 0.25]).
    const nightRed = {
      "sun.sun": entity("sun.sun", "below_horizon", { elevation: -12 }),
      "light.a": entity("light.a", "on", { brightness: 255, rgb_color: [255, 0, 0], color_mode: "hs" }),
    };
    expect(rig.applyStates(nightRed)).toBe(true);
    expectRgb(
      [
        ambientSdf.color.r * lampSdf.color.r,
        ambientSdf.color.g * lampSdf.color.g,
        ambientSdf.color.b * lampSdf.color.b,
      ],
      [1, 0.25, 0.25],
    );

    // Daytime + lamp OFF: room is 1.0, lamp dims its sphere to off_dim (0.45).
    const dayOff = {
      "sun.sun": entity("sun.sun", "above_horizon", { elevation: 30 }),
      "light.a": entity("light.a", "off"),
    };
    expect(rig.applyStates(dayOff)).toBe(true);
    expectRgb(ambientSdf.color.toArray(), [1, 1, 1]);
    expectRgb(lampSdf.color.toArray(), [0.45, 0.45, 0.45]);

    // Pitch-black night (night_dim: 0) with lamp ON still lifts the lit region to 1.0 instead of 0.
    rig.setAmbient({ entity: "sun.sun", night_dim: 0, day_dim: 1 });
    expect(rig.applyStates(nightOn)).toBe(true);
    expect(ambientSdf.color.r).toBeGreaterThan(0);
    expect(ambientSdf.color.r * lampSdf.color.r).toBeCloseTo(1.0, 4);

    // Clearing ambient removes the ambient edit, leaving only the lamp edit.
    rig.setAmbient(undefined);
    expect(parent.children).toHaveLength(1);
    rig.dispose();
    expect(parent.children).toHaveLength(0);
  });
});

describe("ambientFactor", () => {
  const sunCfg: AmbientConfig = { entity: "sun.sun", night_dim: 0.4, day_dim: 1.0 };
  const luxCfg: AmbientConfig = { entity: "sensor.room_lux", night_dim: 0.3, day_dim: 1.0, min_lux: 5, max_lux: 300 };

  test("maps sun elevation smoothly from civil twilight (-6 deg) to daylight (+15 deg)", () => {
    expect(ambientFactor(entity("sun.sun", "below_horizon", { elevation: -15 }), sunCfg)).toBeCloseTo(0.4, 5);
    expect(ambientFactor(entity("sun.sun", "below_horizon", { elevation: -6 }), sunCfg)).toBeCloseTo(0.4, 5);
    // Midpoint (+4.5 deg) of smoothstep is exactly halfway between night_dim and day_dim.
    expect(ambientFactor(entity("sun.sun", "above_horizon", { elevation: 4.5 }), sunCfg)).toBeCloseTo(0.7, 5);
    expect(ambientFactor(entity("sun.sun", "above_horizon", { elevation: 15 }), sunCfg)).toBeCloseTo(1.0, 5);
    expect(ambientFactor(entity("sun.sun", "above_horizon", { elevation: 45 }), sunCfg)).toBeCloseTo(1.0, 5);
    // Strictly increasing across twilight.
    const low = ambientFactor(entity("sun.sun", "below_horizon", { elevation: -2 }), sunCfg);
    const horizon = ambientFactor(entity("sun.sun", "above_horizon", { elevation: 0 }), sunCfg);
    const high = ambientFactor(entity("sun.sun", "above_horizon", { elevation: 10 }), sunCfg);
    expect(low).toBeGreaterThan(0.4);
    expect(horizon).toBeGreaterThan(low);
    expect(high).toBeGreaterThan(horizon);
    expect(high).toBeLessThan(1.0);
  });

  test("falls back to above_horizon / below_horizon when elevation is absent", () => {
    expect(ambientFactor(entity("sun.sun", "above_horizon"), sunCfg)).toBe(1.0);
    expect(ambientFactor(entity("sun.sun", "below_horizon"), sunCfg)).toBe(0.4);
  });

  test("maps numeric lux sensor linearly between min_lux and max_lux", () => {
    expect(ambientFactor(entity("sensor.room_lux", "0"), luxCfg)).toBeCloseTo(0.3, 5);
    expect(ambientFactor(entity("sensor.room_lux", "5"), luxCfg)).toBeCloseTo(0.3, 5);
    expect(ambientFactor(entity("sensor.room_lux", "152.5"), luxCfg)).toBeCloseTo(0.65, 5);
    expect(ambientFactor(entity("sensor.room_lux", "300"), luxCfg)).toBeCloseTo(1.0, 5);
    expect(ambientFactor(entity("sensor.room_lux", "800"), luxCfg)).toBeCloseTo(1.0, 5);
  });

  test("returns day_dim safely when entity is missing, unavailable, unknown, or non-numeric", () => {
    expect(ambientFactor(undefined, sunCfg)).toBe(1.0);
    expect(ambientFactor(entity("sun.sun", "unavailable"), sunCfg)).toBe(1.0);
    expect(ambientFactor(entity("sensor.room_lux", "unknown"), luxCfg)).toBe(1.0);
    expect(ambientFactor(entity("sensor.room_lux", "not-a-number"), luxCfg)).toBe(1.0);
    expect(ambientFactor(entity("sensor.room_lux", ""), luxCfg)).toBe(1.0);
  });
});

describe("compensatedLightColor", () => {
  test("passes through unchanged when ambient is undefined", () => {
    expectRgb(compensatedLightColor(entity("light.a", "off"), 0.45, undefined), [0.45, 0.45, 0.45]);
    expectRgb(compensatedLightColor(entity("light.a", "on", { brightness: 128 }), 0.45, undefined), [0.72608, 0.72608, 0.72608]);
  });

  test("keeps a darker off_dim respected when off_dim < ambient", () => {
    const mult = compensatedLightColor(entity("light.a", "off"), 0.25, 0.5);
    expectRgb(mult, [0.5, 0.5, 0.5]);
    expect(0.5 * mult[0]).toBeCloseTo(0.25, 4);
  });
});

describe("baked light-occlusion visibility probes", () => {
  test("fibonacciDirections produces deterministic unit vectors covering all axes", () => {
    const dirs = fibonacciDirections(24);
    expect(dirs).toHaveLength(24);
    for (const d of dirs) {
      expect(Math.hypot(d[0], d[1], d[2])).toBeCloseTo(1, 3);
    }
    expect(dirs.some((d) => d[0] > 0.7)).toBe(true);
    expect(dirs.some((d) => d[0] < -0.7)).toBe(true);
    expect(dirs.some((d) => d[1] > 0.7)).toBe(true);
    expect(dirs.some((d) => d[1] < -0.7)).toBe(true);
  });

  test("bakeLightOcclusionProbe clips rays against a wall plane and preserves open directions", () => {
    // Wall plane at x = 0.6; open space in all other directions.
    const wallAt = 0.6;
    const probe = bakeLightOcclusionProbe(
      [0, 1, 0],
      2.0,
      (origin, dir, maxDist) => {
        if (dir.x <= 1e-4) return null;
        const t = (wallAt - origin.x) / dir.x;
        return t > 0 && t < maxDist ? t : null;
      },
      { samples: 32, wallBias: 0.02 },
    );
    expect(probe.directions).toHaveLength(32);
    expect(probe.mean_visibility).toBeLessThan(1);
    expect(probe.mean_visibility).toBeGreaterThan(0.5);

    const fit = fitOcclusionEllipsoid([0, 1, 0], 2.0, probe);
    expect(fit.occluded).toBe(true);
    // +X stops near wallAt - wallBias (~0.58), -X still reaches -2.0.
    expect(fit.center[0] + fit.semiAxes[0]).toBeLessThanOrEqual(wallAt);
    expect(fit.center[0] - fit.semiAxes[0]).toBeCloseTo(-2.0, 2);
    // Open Y and Z axes keep full radius.
    expect(fit.semiAxes[1]).toBeCloseTo(2.0, 2);
    expect(fit.semiAxes[2]).toBeCloseTo(2.0, 2);

    // Visibility behind the wall (x = 1.2) drops to 0, while open side (-1.2) stays 1.
    expect(evaluateProbeVisibility(probe, [0, 1, 0], [-1.2, 1, 0], 2.0)).toBe(1);
    expect(evaluateProbeVisibility(probe, [0, 1, 0], [1.2, 1, 0], 2.0)).toBe(0);
  });

  test("LightRig fits WebGL2 ELLIPSOID for occluded spherical light and shrinks radius for occluded capsule", () => {
    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    rig.setBindings([
      { entity: "light.wall_lamp", anchor: [0, 1, 0], radius: 2.0, soft_edge: 0.5, off_dim: 0.45, occlude: true },
      { entity: "light.hall_strip", anchor: [0, 2, 0], end: [0, 2, 3], radius: 1.5, soft_edge: 0.4, off_dim: 0.45, occlude: true },
      { entity: "light.open_lamp", anchor: [0, 1, 0], radius: 1.5, soft_edge: 0.4, off_dim: 0.45 },
    ]);

    // Wall at x = 0.5 and box around hall strip at radius 0.6.
    const baked = rig.bakeProbes((origin, dir, maxDist) => {
      if (origin.z > 1) return Math.min(0.6, maxDist);
      if (dir.x > 1e-4) {
        const t = (0.5 - origin.x) / dir.x;
        return t > 0 && t < maxDist ? t : null;
      }
      return null;
    });
    expect(baked).toBe(2);
    expect(rig.getProbe(0)).toBeDefined();
    expect(rig.getProbe(1)).toBeDefined();
    expect(rig.getProbe(2)).toBeUndefined();

    const sphereSdf = parent.children[0].children[0] as SplatEditSdf;
    expect(sphereSdf.type).toBe(SplatEditSdfType.ELLIPSOID);
    expect(sphereSdf.position.x + sphereSdf.scale.x).toBeLessThanOrEqual(0.5);
    expect(rig.visibilityAt(0, [1.2, 1, 0])).toBe(0);
    expect(rig.visibilityAt(0, [-1.0, 1, 0])).toBe(1);

    const capsuleSdf = parent.children[1].children[0] as SplatEditSdf;
    expect(capsuleSdf.type).toBe(SplatEditSdfType.CAPSULE);
    expect(capsuleSdf.radius).toBeLessThan(0.65);

    const openSdf = parent.children[2].children[0] as SplatEditSdf;
    expect(openSdf.type).toBe(SplatEditSdfType.SPHERE);
    expect(rig.visibilityAt(2, [5, 5, 5])).toBe(1);
  });

  test("probeOrigin returns capsule midpoint and matches visibilityAt evaluation", () => {
    expect(probeOrigin({ anchor: [1, 2, 3] })).toEqual([1, 2, 3]);
    expect(probeOrigin({ anchor: [0, 1, 0], end: [4, 1, 0] })).toEqual([2, 1, 0]);
    expect(probeOrigin({ anchor: [2, 3, 4], end: [2, 3, 4] })).toEqual([2, 3, 4]);

    const parent = new THREE.Object3D();
    const rig = new LightRig(parent);
    rig.setBindings([
      { entity: "light.hall", anchor: [0, 1, 0], end: [4, 1, 0], radius: 2.5, soft_edge: 0.4, off_dim: 0.45, occlude: true },
      { entity: "light.plain", anchor: [0, 1, 0], radius: 1.5, soft_edge: 0.4, off_dim: 0.45 },
    ]);

    const seenOrigins: Vec3[] = [];
    // Wall at z = 0.8 blocking the +Z side of the hallway capsule around its midpoint [2, 1, 0].
    const baked = rig.bakeProbes((origin, dir, maxDist) => {
      seenOrigins.push([origin.x, origin.y, origin.z]);
      if (dir.z <= 1e-4) return null;
      const t = (0.8 - origin.z) / dir.z;
      return t > 0 && t < maxDist ? t : null;
    });
    expect(baked).toBe(1);
    expect(seenOrigins.every(([x, y, z]) => x === 2 && y === 1 && z === 0)).toBe(true);

    // [2, 1, 2] is directly behind the z = 0.8 wall from midpoint [2, 1, 0] (radius 2.5).
    expect(rig.visibilityAt(0, [2, 1, 2])).toBe(0);
    // [2, 1, -1.5] is on the open -Z side within radius 2.5 from midpoint [2, 1, 0].
    expect(rig.visibilityAt(0, [2, 1, -1.5])).toBe(1);
    // Re-baking with force + onlyOccluded refreshes occluded lights without baking plain lights.
    const firstProbe = rig.getProbe(0);
    const rebaked = rig.bakeProbes(() => null, { force: true, onlyOccluded: true });
    expect(rebaked).toBe(1);
    expect(rig.getProbe(0)).not.toBe(firstProbe);
    expect(rig.getProbe(0)?.mean_visibility).toBe(1);
    expect(rig.getProbe(1)).toBeUndefined();
  });
});
