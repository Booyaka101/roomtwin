import * as THREE from "three";
import { expect, test } from "vitest";
import type { RoomPortal } from "../src/config";
import { Flight, PLY_WARN_BYTES, PortalStreamer, SplatLoadError, httpErrorMessage, inspectSpzHeader, plyWarning, savingData, streamModeFor, type PortalMeshHandle } from "../src/scene";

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
