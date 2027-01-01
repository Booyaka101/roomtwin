import * as THREE from "three";
import { expect, test } from "vitest";
import type { RoomPortal } from "../src/config";
import { Flight, PLY_WARN_BYTES, PortalStreamer, SplatLoadError, capsuleTransform, httpErrorMessage, inspectSpzHeader, plyWarning, portalFallbackCamera, savingData, streamModeFor, type PortalMeshHandle } from "../src/scene";

test("a 404 under /local names the URL and the folder it maps to", () => {
  expect(httpErrorMessage("/local/roomtwin/living.spz", 404, "Not Found")).toBe(
    "Could not load /local/roomtwin/living.spz (HTTP 404 Not Found). Files in /config/www/ are served at /local/, so this URL expects /config/www/roomtwin/living.spz. If you just created the www folder, restart Home Assistant once.",
  );
});

test("other HTTP errors just name the URL and status", () => {
  expect(httpErrorMessage("https://example.com/a.spz", 503, "")).toBe("Could not load https://example.com/a.spz (HTTP 503).");
  expect(httpErrorMessage("https://example.com/a.spz", 404, "")).toBe("Could not load https://example.com/a.spz (HTTP 404).");
});

test("large .ply files get a warning recommending .spz", () => {
  expect(plyWarning("/local/roomtwin/big.ply", PLY_WARN_BYTES + 1)).toMatch(
    /^\/local\/roomtwin\/big\.ply is a 150 MB \.ply\. Export \.spz/,
  );
  expect(plyWarning("/local/roomtwin/big.ply", PLY_WARN_BYTES)).toBeUndefined();
  expect(plyWarning("/local/roomtwin/big.spz", PLY_WARN_BYTES * 3)).toBeUndefined();
});

test("data saver only defers a load when the connection says so", () => {
  expect(savingData({ saveData: true })).toBe(true);
  expect(savingData({ saveData: false })).toBe(false);
  expect(savingData({})).toBe(false);
  expect(savingData(undefined)).toBe(false);
});

const around = (theta: number) => new THREE.Vector3().setFromSpherical(new THREE.Spherical(2, Math.PI / 2, theta));

test("a flight starts at the first view, ends at the second and says when it is over", () => {
  const flight = new Flight(new THREE.Vector3(0, 0, 5), new THREE.Vector3(), new THREE.Vector3(1, 2, 3), new THREE.Vector3(1, 1, 1), 700, (t) => t);
  const position = new THREE.Vector3();
  const target = new THREE.Vector3();
  expect(flight.pose(0, position, target)).toBe(false);
  expect(position.distanceTo(new THREE.Vector3(0, 0, 5))).toBeLessThan(1e-9);
  expect(target.length()).toBeLessThan(1e-9);
  expect(flight.pose(700, position, target)).toBe(true);
  expect(position.distanceTo(new THREE.Vector3(1, 2, 3))).toBeLessThan(1e-9);
  expect(target.distanceTo(new THREE.Vector3(1, 1, 1))).toBeLessThan(1e-9);
});

test("a flight swings the short way round and keeps its distance", () => {
  const flight = new Flight(around(3), new THREE.Vector3(), around(-3), new THREE.Vector3(), 100, (t) => t);
  const position = new THREE.Vector3();
  flight.pose(50, position, new THREE.Vector3());
  expect(position.distanceTo(around(Math.PI))).toBeLessThan(1e-9);
  expect(position.length()).toBeCloseTo(2);
});

test("streamModeFor chooses paged-rad for .rad with LoD, stream-spz for .spz, stream-sog for .sog, and buffered otherwise", () => {
  expect(streamModeFor("/local/roomtwin/living.rad", true)).toBe("paged-rad");
  expect(streamModeFor("/local/roomtwin/living.rad?v=1", false)).toBe("buffered");
  expect(streamModeFor("/local/roomtwin/kitchen.sog", true)).toBe("stream-sog");
  expect(streamModeFor("/local/roomtwin/kitchen.sog", false)).toBe("stream-sog");
  expect(streamModeFor("/local/roomtwin/hall.spz", true)).toBe("stream-spz");
  expect(streamModeFor("/local/roomtwin/raw.ply", true)).toBe("buffered");
});

test("inspectSpzHeader recognizes gzip v2/v3, NGSP v4+, HTML error pages, and malformed payloads", () => {
  const gzip = new Uint8Array(16);
  gzip[0] = 0x1f;
  gzip[1] = 0x8b;
  expect(inspectSpzHeader(gzip, "/local/room.spz")).toEqual({ container: "gzip" });

  const v4 = new Uint8Array(32);
  const view = new DataView(v4.buffer);
  view.setUint32(0, 0x5053474e, true); // "NGSP"
  view.setUint32(4, 4, true);
  expect(inspectSpzHeader(v4, "/local/room.spz")).toEqual({ container: "ngsp", version: 4 });

  view.setUint32(4, 5, true);
  expect(inspectSpzHeader(v4, "/local/room.spz")).toEqual({ container: "ngsp", version: 5 });

  const html = new TextEncoder().encode("<!doctype html><html><body>404</body></html>");
  expect(() => inspectSpzHeader(html, "/local/room.spz")).toThrow(SplatLoadError);
  expect(() => inspectSpzHeader(html, "/local/room.spz")).toThrow(/HTML instead of an \.spz/);

  const bomHtml = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode("  <html>404</html>")]);
  expect(() => inspectSpzHeader(bomHtml, "/local/room.spz")).toThrow(/HTML instead of an \.spz/);

  expect(() => inspectSpzHeader(new Uint8Array(4), "/local/room.spz")).toThrow(/too short/);
  expect(() => inspectSpzHeader(new Uint8Array(16), "/local/room.spz")).toThrow(/unrecognized \.spz header/);
});

test("PortalStreamer prefetches within threshold, holds hysteresis, and evicts beyond unload_distance", async () => {
  const attached: string[] = [];
  const detached: string[] = [];
  const disposed: string[] = [];
  const portals: RoomPortal[] = [
    { id: "kitchen", name: "Kitchen", splat: "/local/kitchen.rad", anchor: [3, 0, 0], offset: [3, 0, 0], prefetch_distance: 2.5, unload_distance: 5.0 },
    { id: "study", name: "Study", splat: "/local/study.sog", anchor: [-6, 0, 0], prefetch_distance: 2.0, unload_distance: 4.5 },
  ];

  const streamer = new PortalStreamer<PortalMeshHandle>({
    lod: true,
    maxLoaded: 2,
    loader: async (portal) => ({
      dispose: () => {
        disposed.push(portal.id);
      },
      position: { set: () => {} },
    }),
    onAttach: (p) => attached.push(p.id),
    onDetach: (p) => detached.push(p.id),
  });
  streamer.setPortals(portals);

  // Near kitchen (distance 1.5 <= 2.5): kitchen streams in as paged-rad; study stays idle.
  streamer.update([1.5, 0, 0]);
  await Promise.resolve();
  expect(attached).toEqual(["kitchen"]);
  expect(streamer.snapshots().find((s) => s.id === "kitchen")).toMatchObject({ status: "ready", mode: "paged-rad" });
  expect(streamer.snapshots().find((s) => s.id === "study")).toMatchObject({ status: "idle", mode: "stream-sog" });

  // Hysteresis band (distance 4.0, between prefetch 2.5 and unload 5.0): kitchen stays loaded.
  streamer.update([-1.0, 0, 0]);
  expect(detached).toEqual([]);
  expect(streamer.snapshots().find((s) => s.id === "kitchen")?.status).toBe("ready");

  // Beyond unload_distance (distance 5.5 > 5.0): kitchen detaches and disposes; study (distance 3.5) stays idle.
  streamer.update([-2.5, 0, 0]);
  expect(detached).toEqual(["kitchen"]);
  expect(disposed).toEqual(["kitchen"]);
  expect(streamer.snapshots().find((s) => s.id === "kitchen")?.status).toBe("idle");

  streamer.dispose();
});

test("PortalStreamer enforces LRU maxLoaded room budget and aborts retreated loads", async () => {
  const aborted: string[] = [];
  const disposed: string[] = [];
  let resolveSlow!: (handle: PortalMeshHandle) => void;
  const portals: RoomPortal[] = [
    { id: "a", name: "A", splat: "/local/a.rad", anchor: [0, 0, 0], prefetch_distance: 3, unload_distance: 10 },
    { id: "b", name: "B", splat: "/local/b.sog", anchor: [2, 0, 0], prefetch_distance: 3, unload_distance: 10 },
    { id: "c", name: "C", splat: "/local/c.rad", anchor: [5, 0, 0], prefetch_distance: 3, unload_distance: 10 },
  ];

  const streamer = new PortalStreamer<PortalMeshHandle>({
    maxLoaded: 1,
    loader: (portal, { signal }) => {
      if (portal.id === "c") {
        signal.addEventListener("abort", () => aborted.push(portal.id));
        return new Promise<PortalMeshHandle>((resolve) => {
          resolveSlow = resolve;
        });
      }
      return Promise.resolve({ dispose: () => { disposed.push(portal.id); } });
    },
  });
  streamer.setPortals(portals);

  streamer.update([0, 0, 0]);
  await Promise.resolve();
  expect(streamer.snapshots().find((s) => s.id === "a")?.status).toBe("ready");

  // Moving to B evicts LRU room A because maxLoaded is 1.
  streamer.update([2, 0, 0]);
  await Promise.resolve();
  expect(disposed).toContain("a");
  expect(streamer.snapshots().find((s) => s.id === "b")?.status).toBe("ready");

  // Start loading C, then retreat far past unload_distance: aborts C and disposes late resolution.
  streamer.enterPortal("c");
  expect(streamer.snapshots().find((s) => s.id === "c")?.status).toBe("loading");
  streamer.update([-20, 0, 0]);
  expect(aborted).toEqual(["c"]);
  let lateDisposed = false;
  resolveSlow({ dispose: () => { lateDisposed = true; } });
  await Promise.resolve();
  expect(lateDisposed).toBe(true);
  streamer.dispose();
});

test("capsuleTransform aligns local +Y along the capsule direction including horizontal, downward, and zero-length edges", () => {
  const yUp = new THREE.Vector3(0, 1, 0);

  // Horizontal hallway capsule from [0, 1, 0] to [4, 1, 0] aligns +Y onto +X (not +Z).
  const hall = capsuleTransform(new THREE.Vector3(0, 1, 0), new THREE.Vector3(4, 1, 0));
  expect(hall.position.toArray()).toEqual([2, 1, 0]);
  expect(hall.length).toBe(4);
  const hallDir = yUp.clone().applyQuaternion(hall.quaternion);
  expect(hallDir.x).toBeCloseTo(1, 6);
  expect(hallDir.y).toBeCloseTo(0, 6);
  expect(hallDir.z).toBeCloseTo(0, 6);

  // Straight up (+Y): identity quaternion.
  const up = capsuleTransform(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 3, 0));
  expect(yUp.clone().applyQuaternion(up.quaternion).toArray()).toEqual([0, 1, 0]);

  // Antiparallel straight down (0, -1, 0): valid 180-degree rotation without NaN.
  const down = capsuleTransform(new THREE.Vector3(0, 4, 0), new THREE.Vector3(0, 0, 0));
  const downDir = yUp.clone().applyQuaternion(down.quaternion);
  expect(downDir.x).toBeCloseTo(0, 6);
  expect(downDir.y).toBeCloseTo(-1, 6);
  expect(downDir.z).toBeCloseTo(0, 6);
  expect(Number.isFinite(down.quaternion.w)).toBe(true);

  // Zero-length capsule: identity quaternion at anchor.
  const zero = capsuleTransform(new THREE.Vector3(1, 2, 3), new THREE.Vector3(1, 2, 3));
  expect(zero.length).toBe(0);
  expect(zero.position.toArray()).toEqual([1, 2, 3]);
  expect(zero.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 6);
});

test("portalFallbackCamera glides horizontally toward doorway and handles anchor-equals-camera safely", () => {
  const moved = portalFallbackCamera(
    { position: [0, 1.6, 4], target: [0, 1.6, 2] },
    [0, 1.0, 0],
    [0, 1, 0],
    0.5,
  );
  // Moves 3.5 units closer along -Z keeping eye height, looks through doorway past z = 0.
  expect(moved.position).toEqual([0, 1.6, 0.5]);
  expect(moved.target[0]).toBe(0);
  expect(moved.target[1]).toBe(1.0);
  expect(moved.target[2]).toBeLessThan(0);

  // Default Scaniverse inverted up=[0, -1, 0] produces identical horizontal approach.
  const inverted = portalFallbackCamera(
    { position: [0, 1.6, 4], target: [0, 1.6, 2] },
    [0, 1.0, 0],
    [0, -1, 0],
    0.5,
  );
  expect(inverted).toEqual(moved);

  // Closer than clearance: does not jump backwards.
  const close = portalFallbackCamera(
    { position: [0, 1.6, 0.3], target: [0, 1.6, -1] },
    [0, 1.2, 0],
    [0, 1, 0],
    0.5,
  );
  expect(close.position).toEqual([0, 1.6, 0.3]);
  expect(close.target[2]).toBeLessThan(0);

  // Anchor equals camera position: keeps position and picks valid distinct look-ahead target.
  const same = portalFallbackCamera(
    { position: [1, 1.6, 2], target: [1, 1.6, 0] },
    [1, 1.6, 2],
    [0, 1, 0],
    0.5,
  );
  expect(same.position).toEqual([1, 1.6, 2]);
  expect(Math.hypot(same.target[0] - same.position[0], same.target[1] - same.position[1], same.target[2] - same.position[2])).toBeGreaterThan(0.1);

  // Top-down view with anchor directly beneath camera: deterministic orthogonal fallback with no NaN.
  const topDown = portalFallbackCamera(
    { position: [0, 5, 0], target: [0, 0, 0] },
    [0, 0, 0],
    [0, 1, 0],
    0.5,
  );
  expect(topDown.target.every(Number.isFinite)).toBe(true);
  expect(Math.hypot(topDown.target[0] - topDown.position[0], topDown.target[1] - topDown.position[1], topDown.target[2] - topDown.position[2])).toBeGreaterThan(0.1);
});
