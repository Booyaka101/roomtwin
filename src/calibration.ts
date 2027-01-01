import {
  ConfigError,
  LIGHT_DEFAULTS,
  floorPlaneFromPoints,
  parseConfig,
  round4,
  type RoomTwinConfig,
  type Vec3,
} from "./config";

/**
 * Roomscale calibration and anchor YAML config importer aligned with RoomTwin's card schema.
 *
 * Accepts either a parsed manifest object or a YAML string (using a compact zero-dependency
 * subset parser covering mappings, sequences, inline `[x, y, z]` vectors, scalars and comments)
 * and produces a validated `RoomTwinConfig`.
 */

const LIGHT_DOMAINS = new Set(["light", "switch"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitFlowItems(inner: string): string[] {
  const items: string[] = [];
  let current = "";
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && inner[i - 1] !== "\\") inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{") depth++;
      else if (ch === "]" || ch === "}") depth--;
      else if (ch === "," && depth === 0) {
        items.push(current.trim());
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current.trim() !== "") items.push(current.trim());
  return items;
}

function parseYamlScalar(raw: string): unknown {
  const text = raw.trim();
  if (text === "" || text === "null" || text === "~") return null;
  if (text === "true") return true;
  if (text === "false") return false;
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith("'") && text.endsWith("'"))) {
    if (text.startsWith('"')) {
      try {
        return JSON.parse(text);
      } catch {
        throw new ConfigError(`Invalid quoted string in calibration YAML: ${text}`);
      }
    }
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (text.startsWith("[") && text.endsWith("]")) {
    const inner = text.slice(1, -1).trim();
    if (inner === "") return [];
    return splitFlowItems(inner).map(parseYamlScalar);
  }
  if (text.startsWith("{") && text.endsWith("}")) {
    const inner = text.slice(1, -1).trim();
    const obj: Record<string, unknown> = {};
    if (inner === "") return obj;
    for (const part of splitFlowItems(inner)) {
      const colon = part.indexOf(":");
      if (colon < 0) throw new ConfigError(`Invalid inline mapping entry in calibration YAML: ${part}`);
      obj[part.slice(0, colon).trim()] = parseYamlScalar(part.slice(colon + 1));
    }
    return obj;
  }
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) {
    const n = Number(text);
    if (Number.isFinite(n)) return n;
  }
  return text;
}

interface YamlLine {
  indent: number;
  text: string;
}

function tokenizeYaml(source: string): YamlLine[] {
  const result: YamlLine[] = [];
  for (const rawLine of source.split(/\r?\n/)) {
    const cleaned = stripInlineComment(rawLine).replace(/\s+$/, "");
    if (cleaned.trim() === "" || cleaned.trim() === "---" || cleaned.trim() === "...") continue;
    const indent = cleaned.length - cleaned.trimStart().length;
    result.push({ indent, text: cleaned.trimStart() });
  }
  return result;
}

function parseBlock(lines: YamlLine[], index: number, minIndent: number): { value: unknown; next: number } {
  if (index >= lines.length) return { value: null, next: index };
  const first = lines[index];
  if (first.indent < minIndent) return { value: null, next: index };

  if (first.text.startsWith("- ") || first.text === "-") {
    const seq: unknown[] = [];
    const seqIndent = first.indent;
    let i = index;
    while (i < lines.length && lines[i].indent === seqIndent && (lines[i].text.startsWith("- ") || lines[i].text === "-")) {
      const rest = lines[i].text === "-" ? "" : lines[i].text.slice(2).trimStart();
      if (rest === "") {
        const nested = parseBlock(lines, i + 1, seqIndent + 1);
        seq.push(nested.value);
        i = nested.next;
      } else if (hasMappingKey(rest)) {
        const itemIndent = seqIndent + 2;
        const synthetic: YamlLine = { indent: itemIndent, text: rest };
        const subLines = [synthetic];
        let j = i + 1;
        while (j < lines.length && lines[j].indent >= itemIndent) {
          subLines.push(lines[j]);
          j++;
        }
        seq.push(parseBlock(subLines, 0, itemIndent).value);
        i = j;
      } else {
        seq.push(parseYamlScalar(rest));
        i++;
      }
    }
    return { value: seq, next: i };
  }

  const map: Record<string, unknown> = {};
  const mapIndent = first.indent;
  let i = index;
  while (i < lines.length && lines[i].indent === mapIndent) {
    const line = lines[i].text;
    const colon = findKeySeparator(line);
    if (colon < 0) throw new ConfigError(`Invalid calibration YAML line: "${line}"`);
    const key = line.slice(0, colon).trim().replace(/^["']|["']$/g, "");
    const rest = line.slice(colon + 1).trim();
    if (rest !== "") {
      map[key] = parseYamlScalar(rest);
      i++;
    } else if (i + 1 < lines.length && lines[i + 1].indent > mapIndent) {
      const nested = parseBlock(lines, i + 1, lines[i + 1].indent);
      map[key] = nested.value;
      i = nested.next;
    } else {
      map[key] = null;
      i++;
    }
  }
  return { value: map, next: i };
}

function findKeySeparator(line: string): number {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === ":" && !inSingle && !inDouble && (i === line.length - 1 || /\s/.test(line[i + 1]))) {
      return i;
    }
  }
  return -1;
}

function hasMappingKey(text: string): boolean {
  if (text.startsWith("[") || text.startsWith("{") || text.startsWith('"') || text.startsWith("'")) return false;
  return findKeySeparator(text) > 0;
}

/** Parses a roomscale calibration YAML string into a plain object without external dependencies. */
export function parseCalibrationYaml(yamlText: string): Record<string, unknown> {
  const lines = tokenizeYaml(yamlText);
  if (lines.length === 0) throw new ConfigError("Calibration YAML is empty");
  const { value } = parseBlock(lines, 0, 0);
  if (!isRecord(value)) throw new ConfigError("Calibration YAML root must be a mapping");
  return value;
}

function asVec3(value: unknown, path: string): Vec3 {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((n) => typeof n === "number" && Number.isFinite(n))) {
    throw new ConfigError(`${path} must be a list of three numbers`);
  }
  return [value[0], value[1], value[2]];
}

interface RigidTransform {
  scale: number;
  origin: Vec3;
  cosY: number;
  sinY: number;
}

function applyTransform(point: Vec3, tx: RigidTransform): Vec3 {
  const sx = point[0] * tx.scale;
  const sy = point[1] * tx.scale;
  const sz = point[2] * tx.scale;
  return [
    round4(sx * tx.cosY + sz * tx.sinY + tx.origin[0]),
    round4(sy + tx.origin[1]),
    round4(-sx * tx.sinY + sz * tx.cosY + tx.origin[2]),
  ];
}

/**
 * Imports a roomscale calibration and anchor YAML manifest (string or parsed object) into a
 * validated `RoomTwinConfig`. Applies optional metric `scale`, `origin` and `rotation_y_deg`
 * transforms, resolves 3-point `floor_points` into `up`/`floor`, and classifies `anchors` into
 * RoomTwin `lights` and `pins`.
 */
export function importRoomscaleCalibration(input: string | Record<string, unknown>): RoomTwinConfig {
  const raw = typeof input === "string" ? parseCalibrationYaml(input) : input;
  if (!isRecord(raw)) throw new ConfigError("Calibration config must be a mapping");

  const cal = isRecord(raw.calibration) ? raw.calibration : undefined;
  const scale = cal && cal.scale !== undefined && cal.scale !== null ? Number(cal.scale) : 1;
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new ConfigError(`calibration.scale must be a positive number, got ${String(cal?.scale)}`);
  }
  const origin: Vec3 = cal && cal.origin !== undefined && cal.origin !== null ? asVec3(cal.origin, "calibration.origin") : [0, 0, 0];
  const rotDeg = cal && cal.rotation_y_deg !== undefined && cal.rotation_y_deg !== null ? Number(cal.rotation_y_deg) : 0;
  if (!Number.isFinite(rotDeg)) {
    throw new ConfigError(`calibration.rotation_y_deg must be a number, got ${String(cal?.rotation_y_deg)}`);
  }
  const rad = (rotDeg * Math.PI) / 180;
  const tx: RigidTransform = { scale, origin, cosY: Math.cos(rad), sinY: Math.sin(rad) };

  const card: Record<string, unknown> = {
    type: raw.type ?? "custom:roomtwin-card",
    splat: raw.splat,
  };

  if (cal?.floor_points !== undefined && cal.floor_points !== null) {
    if (!Array.isArray(cal.floor_points) || cal.floor_points.length !== 3) {
      throw new ConfigError("calibration.floor_points must contain exactly three [x, y, z] points");
    }
    const pts = cal.floor_points.map((p, idx) => applyTransform(asVec3(p, `calibration.floor_points[${idx}]`), tx)) as [Vec3, Vec3, Vec3];
    const viewer =
      cal.viewer !== undefined && cal.viewer !== null
        ? applyTransform(asVec3(cal.viewer, "calibration.viewer"), tx)
        : ([pts[0][0], pts[0][1] + scale, pts[0][2]] as Vec3);
    const plane = floorPlaneFromPoints(pts, viewer);
    if (!plane) {
      throw new ConfigError("calibration.floor_points must be three spread-out, non-collinear points on the floor");
    }
    card.up = plane.up;
    card.floor = plane.floor;
  } else {
    if (cal?.up !== undefined) card.up = cal.up;
    else if (raw.up !== undefined) card.up = raw.up;
    if (cal?.floor !== undefined) card.floor = cal.floor;
    else if (raw.floor !== undefined) card.floor = raw.floor;
  }

  if (cal?.ceiling_cut !== undefined) card.ceiling_cut = Number(cal.ceiling_cut) * scale;
  else if (raw.ceiling_cut !== undefined) card.ceiling_cut = raw.ceiling_cut;

  for (const key of ["aspect_ratio", "lod", "lod_scale", "occlude_pins", "sort_precision", "ambient"] as const) {
    if (raw[key] !== undefined) card[key] = raw[key];
  }

  if (isRecord(raw.camera)) {
    card.camera = {
      position: applyTransform(asVec3(raw.camera.position, "camera.position"), tx),
      target: applyTransform(asVec3(raw.camera.target, "camera.target"), tx),
    };
  }

  if (Array.isArray(raw.views)) {
    card.views = raw.views.map((v, idx) => {
      if (!isRecord(v)) return v;
      return {
        ...v,
        position: applyTransform(asVec3(v.position, `views[${idx}].position`), tx),
        target: applyTransform(asVec3(v.target, `views[${idx}].target`), tx),
        ...(v.ceiling_cut !== undefined && v.ceiling_cut !== null ? { ceiling_cut: round4(Number(v.ceiling_cut) * scale) } : {}),
      };
    });
  }

  if (Array.isArray(raw.portals)) {
    card.portals = raw.portals.map((p, idx) => {
      if (!isRecord(p)) return p;
      const out: Record<string, unknown> = {
        ...p,
        anchor: applyTransform(asVec3(p.anchor, `portals[${idx}].anchor`), tx),
      };
      if (p.offset !== undefined && p.offset !== null) {
        out.offset = applyTransform(asVec3(p.offset, `portals[${idx}].offset`), tx);
      }
      if (p.prefetch_distance !== undefined && p.prefetch_distance !== null) {
        out.prefetch_distance = round4(Number(p.prefetch_distance) * scale);
      }
      if (p.unload_distance !== undefined && p.unload_distance !== null) {
        out.unload_distance = round4(Number(p.unload_distance) * scale);
      }
      if (isRecord(p.camera)) {
        out.camera = {
          position: applyTransform(asVec3(p.camera.position, `portals[${idx}].camera.position`), tx),
          target: applyTransform(asVec3(p.camera.target, `portals[${idx}].camera.target`), tx),
        };
      }
      return out;
    });
  }

  const lights: unknown[] = Array.isArray(raw.lights) ? [...raw.lights] : [];
  const pins: unknown[] = Array.isArray(raw.pins) ? [...raw.pins] : [];

  if (Array.isArray(raw.anchors)) {
    for (let i = 0; i < raw.anchors.length; i++) {
      const entry = raw.anchors[i];
      if (!isRecord(entry)) throw new ConfigError(`anchors[${i}] must be a mapping`);
      const posSource = entry.position ?? entry.anchor;
      const anchor = applyTransform(asVec3(posSource, `anchors[${i}].position`), tx);
      const entity = typeof entry.entity === "string" ? entry.entity : "";
      const domain = entity.split(".")[0];
      const kind = entry.kind ?? (LIGHT_DOMAINS.has(domain) ? "light" : "pin");
      if (kind !== "light" && kind !== "pin") {
        throw new ConfigError(`anchors[${i}].kind must be "light" or "pin", got ${JSON.stringify(kind)}`);
      }
      const shared: Record<string, unknown> = { entity: entry.entity, anchor };
      for (const k of ["name", "icon", "tap_action", "hold_action", "double_tap_action"] as const) {
        if (entry[k] !== undefined) shared[k] = entry[k];
      }
      if (kind === "light") {
        const radius = entry.radius !== undefined && entry.radius !== null ? round4(Number(entry.radius) * scale) : round4(LIGHT_DEFAULTS.radius * scale);
        const soft_edge = entry.soft_edge !== undefined && entry.soft_edge !== null ? round4(Number(entry.soft_edge) * scale) : round4(LIGHT_DEFAULTS.soft_edge * scale);
        const lightObj: Record<string, unknown> = { ...shared, radius, soft_edge };
        if (entry.off_dim !== undefined) lightObj.off_dim = entry.off_dim;
        if (entry.end !== undefined && entry.end !== null) {
          lightObj.end = applyTransform(asVec3(entry.end, `anchors[${i}].end`), tx);
        }
        if (entry.occlude !== undefined) lightObj.occlude = entry.occlude;
        if (entry.occlusion_probe !== undefined) lightObj.occlusion_probe = entry.occlusion_probe;
        lights.push(lightObj);
      } else {
        pins.push(shared);
      }
    }
  }

  if (lights.length > 0) card.lights = lights;
  if (pins.length > 0) card.pins = pins;

  return parseConfig(card);
}
