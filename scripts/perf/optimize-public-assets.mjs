import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

const PUBLIC_ROOT = path.resolve(process.cwd(), "public");
const MAX_WEBP_WIDTH = 840;
const MAX_PNG_WIDTH = 1080;
const MAX_JPG_WIDTH = 1200;

const GEOJSON_FILES = new Set([
  path.join(PUBLIC_ROOT, "ru-regions.json"),
  path.join(PUBLIC_ROOT, "sco-regions.json"),
  path.join(PUBLIC_ROOT, "fr-regions.json"),
  path.join(PUBLIC_ROOT, "es-regions.json"),
  path.join(PUBLIC_ROOT, "japan-prefectures.json"),
  path.join(PUBLIC_ROOT, "japan-regions.json"),
]);

// Rounded to 4 decimals to trim excess precision without shifting shared borders.
const GEOJSON_4DP_FILES = new Set([
  path.join(PUBLIC_ROOT, "tr-regions.json"),
  path.join(PUBLIC_ROOT, "wal-regions.json"),
  path.join(PUBLIC_ROOT, "soviet-republic-regions.json"),
]);

function walkFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      out.push(fullPath);
    }
  }
  return out;
}

function isDigitOrDot(ch) {
  return (ch >= "0" && ch <= "9") || ch === ".";
}

function parseCoordPairs(segment) {
  const nums = [];
  let token = "";
  for (let i = 0; i < segment.length; i++) {
    const ch = segment[i];
    if (isDigitOrDot(ch) || (ch === "-" && token === "")) {
      token += ch;
    } else if (token) {
      const value = Number(token);
      if (Number.isFinite(value)) nums.push(value);
      token = ch === "-" ? "-" : "";
    }
  }
  if (token && token !== "-") {
    const value = Number(token);
    if (Number.isFinite(value)) nums.push(value);
  }
  const pairs = [];
  for (let i = 0; i + 1 < nums.length; i += 2) {
    pairs.push([nums[i], nums[i + 1]]);
  }
  return pairs;
}

/**
 * Removes sub-pixel micro-islands from projected SVG paths while keeping the
 * largest island and thinning redundant sub-pixel vertices on dense polygons.
 */
function ringTwiceArea(pairs) {
  let twiceArea = 0;
  for (let i = 0; i < pairs.length; i++) {
    const [x, y] = pairs[i];
    const [nextX, nextY] = pairs[(i + 1) % pairs.length];
    twiceArea += x * nextY - nextX * y;
  }
  return twiceArea;
}

function optimizeSvgPath(pathData, minSpan, minStep, decimals) {
  if (!pathData || typeof pathData !== "string") return pathData;
  const segments = pathData.split("M");
  if (segments.length <= 1) return pathData;

  const kept = [];
  let largest = "";
  let maxSpanOverall = -1;

  for (let sIdx = 1; sIdx < segments.length; sIdx++) {
    const seg = segments[sIdx];
    const hasClose = seg.includes("Z") || seg.includes("z");
    const pairs = parseCoordPairs(seg);
    if (pairs.length < 3) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < pairs.length; i++) {
      const [x, y] = pairs[i];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const span = Math.max(maxX - minX, maxY - minY);

    const thinned = [];
    for (let i = 0; i < pairs.length; i++) {
      const [rx, ry] = [
        Number(pairs[i][0].toFixed(decimals)),
        Number(pairs[i][1].toFixed(decimals)),
      ];
      if (i === 0 || i === pairs.length - 1 || pairs.length <= 8) {
        if (
          thinned.length === 0 ||
          thinned[thinned.length - 1][0] !== rx ||
          thinned[thinned.length - 1][1] !== ry
        ) {
          thinned.push([rx, ry]);
        }
        continue;
      }
      const prev = thinned[thinned.length - 1];
      const dx = rx - prev[0];
      const dy = ry - prev[1];
      if (dx * dx + dy * dy >= minStep * minStep) {
        thinned.push([rx, ry]);
      }
    }

    if (thinned.length < 3 || Math.abs(ringTwiceArea(thinned)) <= 0.0001) continue;
    let rebuilt = `M${thinned[0][0]},${thinned[0][1]}`;
    for (let i = 1; i < thinned.length; i++) {
      rebuilt += `L${thinned[i][0]},${thinned[i][1]}`;
    }
    if (hasClose) rebuilt += "Z";

    if (span > maxSpanOverall) {
      maxSpanOverall = span;
      largest = rebuilt;
    }
    if (span >= minSpan) {
      kept.push(rebuilt);
    }
  }

  if (kept.length === 0 && largest) kept.push(largest);
  return kept.join("");
}

function roundAndDedupeRing(ring, decimals) {
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const pt = ring[i];
    const rx = Number(pt[0].toFixed(decimals));
    const ry = Number(pt[1].toFixed(decimals));
    if (
      out.length === 0 ||
      i === ring.length - 1 ||
      out[out.length - 1][0] !== rx ||
      out[out.length - 1][1] !== ry
    ) {
      out.push([rx, ry]);
    }
  }
  return out.length >= 4
    ? out
    : ring.map((pt) => [Number(pt[0].toFixed(decimals)), Number(pt[1].toFixed(decimals))]);
}

function roundCoordinates(coords, decimals) {
  if (!Array.isArray(coords) || coords.length === 0) return coords;
  if (typeof coords[0]?.[0] === "number") {
    return roundAndDedupeRing(coords, decimals);
  }
  return coords.map((child) => roundCoordinates(child, decimals));
}

function loadCaOverviewLengths() {
  const caPath = path.join(PUBLIC_ROOT, "geo", "campaign-manager", "ca.json");
  if (!fs.existsSync(caPath)) return new Map();
  const geo = JSON.parse(fs.readFileSync(caPath, "utf8"));
  const lengths = new Map();
  for (const [id, region] of Object.entries(geo.regions ?? {})) {
    if (typeof region?.d === "string") lengths.set(`${id}.json`, region.d.length);
  }
  return lengths;
}

const CA_OVERVIEW_D_LENGTHS = loadCaOverviewLengths();

function optimizeGeoJson(filePath) {
  const raw = fs.readFileSync(filePath, "utf8");
  const json = JSON.parse(raw);

  if (filePath.includes(`${path.sep}campaign-manager${path.sep}ca${path.sep}`)) {
    if (typeof json.d === "string") {
      const optimizedClip = optimizeSvgPath(json.d, 0.35, 0.55, 1);
      const minLength = CA_OVERVIEW_D_LENGTHS.get(path.basename(filePath)) ?? 0;
      if (optimizedClip.length > minLength) {
        json.d = optimizedClip;
      }
    }
    if (json.unitsByLayer) {
      for (const list of Object.values(json.unitsByLayer)) {
        for (const unit of list) {
          if (typeof unit.d === "string") unit.d = optimizeSvgPath(unit.d, 0.35, 0.55, 1);
        }
      }
    }
  } else if (filePath.endsWith(`${path.sep}uk.json`) || filePath.endsWith(`${path.sep}jp.json`)) {
    if (json.regions) {
      for (const region of Object.values(json.regions)) {
        if (typeof region.d === "string") region.d = optimizeSvgPath(region.d, 0.3, 0.55, 1);
      }
    }
    if (json.units) {
      for (const list of Object.values(json.units)) {
        for (const unit of list) {
          if (typeof unit.d === "string") unit.d = optimizeSvgPath(unit.d, 0.3, 0.55, 1);
        }
      }
    }
  } else if (GEOJSON_FILES.has(filePath) && Array.isArray(json.features)) {
    for (const feature of json.features) {
      if (feature.geometry?.coordinates) {
        feature.geometry.coordinates = roundCoordinates(feature.geometry.coordinates, 3);
      }
    }
  } else if (GEOJSON_4DP_FILES.has(filePath) && Array.isArray(json.features)) {
    for (const feature of json.features) {
      if (feature.geometry?.coordinates) {
        feature.geometry.coordinates = roundCoordinates(feature.geometry.coordinates, 4);
      }
    }
  } else {
    return { before: Buffer.byteLength(raw), after: Buffer.byteLength(raw), updated: false };
  }

  const next = JSON.stringify(json);
  const before = Buffer.byteLength(raw);
  const after = Buffer.byteLength(next);
  if (after < before) {
    fs.writeFileSync(filePath, next, "utf8");
    return { before, after, updated: true };
  }
  return { before, after: before, updated: false };
}

async function optimizeImage(filePath) {
  const buf = fs.readFileSync(filePath);
  const before = buf.length;
  const lower = filePath.toLowerCase();
  try {
    const meta = await sharp(buf).metadata();
    let pipeline = sharp(buf);
    let out;
    if (lower.endsWith(".webp")) {
      if (meta.width && meta.width > MAX_WEBP_WIDTH) {
        pipeline = pipeline.resize({ width: MAX_WEBP_WIDTH, withoutEnlargement: true });
      }
      out = await pipeline.webp({ quality: 68, effort: 5 }).toBuffer();
    } else if (lower.endsWith(".png")) {
      if (meta.width && meta.width > MAX_PNG_WIDTH) {
        pipeline = pipeline.resize({ width: MAX_PNG_WIDTH, withoutEnlargement: true });
      }
      out = await pipeline.png({ compressionLevel: 9, palette: true, quality: 75 }).toBuffer();
    } else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
      if (meta.width && meta.width > MAX_JPG_WIDTH) {
        pipeline = pipeline.resize({ width: MAX_JPG_WIDTH, withoutEnlargement: true });
      }
      out = await pipeline.jpeg({ mozjpeg: true, quality: 78 }).toBuffer();
    } else {
      return { before, after: before, updated: false };
    }
    if (out.length < before) {
      fs.writeFileSync(filePath, out);
      return { before, after: out.length, updated: true };
    }
  } catch {
    // Keep original file if decoding fails.
  }
  return { before, after: before, updated: false };
}

async function main() {
  const allFiles = walkFiles(PUBLIC_ROOT);
  let totalBefore = 0;
  let totalAfter = 0;
  let updatedCount = 0;
  const imagePaths = [];

  for (const filePath of allFiles) {
    if (filePath.endsWith(".json")) {
      const res = optimizeGeoJson(filePath);
      totalBefore += res.before;
      totalAfter += res.after;
      if (res.updated) updatedCount++;
    } else {
      const lower = filePath.toLowerCase();
      if (
        lower.endsWith(".webp") ||
        lower.endsWith(".png") ||
        lower.endsWith(".jpg") ||
        lower.endsWith(".jpeg")
      ) {
        imagePaths.push(filePath);
      } else {
        const size = fs.statSync(filePath).size;
        totalBefore += size;
        totalAfter += size;
      }
    }
  }

  const batchSize = 16;
  for (let i = 0; i < imagePaths.length; i += batchSize) {
    const batch = imagePaths.slice(i, i + batchSize);
    const results = await Promise.all(batch.map(optimizeImage));
    for (const res of results) {
      totalBefore += res.before;
      totalAfter += res.after;
      if (res.updated) updatedCount++;
    }
  }

  const toMiB = (bytes) => (bytes / (1024 * 1024)).toFixed(2);
  console.log(
    `Optimized ${updatedCount} files in public/: ${toMiB(totalBefore)} MiB -> ${toMiB(totalAfter)} MiB (${totalAfter} bytes)`
  );
}

void main();
