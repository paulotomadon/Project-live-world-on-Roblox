import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';

export const R_EARTH = 6378137.0;
export const DEG2RAD = Math.PI / 180;
export const RAD2DEG = 180 / Math.PI;

export function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function tileToLatLon(x, y, z) {
  const n = Math.pow(2, z);
  const lon = (x / n) * 360 - 180;
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * RAD2DEG;
  return { lat, lon };
}

export function getQuadKey(x, y, z) {
  let q = '';
  for (let i = z; i > 0; i--) {
    let d = 0;
    const m = 1 << (i - 1);
    if (x & m) d += 1;
    if (y & m) d += 2;
    q += d;
  }
  return q;
}

export async function fetchBuffer(url, timeoutMs = 4500, headers = {}) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'ProjectLiveWorldRoblox/2.0 (Educational Flight Simulator)',
        ...headers
      }
    });
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    return Buffer.from(ab);
  } catch {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

export async function fetchJson(url, timeoutMs = 4500, headers = {}) {
  const ctrl = new AbortController();
  const tid = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'ProjectLiveWorldRoblox/2.0 (Educational Flight Simulator)',
        Accept: 'application/json',
        ...headers
      }
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(tid);
  }
}

export function decodeImageRGBA(buf) {
  if (!buf || buf.length < 12) return null;
  try {
    // PNG magic: 89 50 4E 47
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      const png = PNG.sync.read(buf);
      return { width: png.width, height: png.height, data: png.data };
    }
    // JPEG magic: FF D8
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      const jpg = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxMemoryUsageInMB: 128 });
      return { width: jpg.width, height: jpg.height, data: jpg.data };
    }
  } catch {
    return null;
  }
  return null;
}

export function resampleRGBA(src, dstSize) {
  const { width: sw, height: sh, data } = src;
  const out = new Uint8Array(dstSize * dstSize * 4);
  for (let y = 0; y < dstSize; y++) {
    const sy = ((y + 0.5) / dstSize) * sh - 0.5;
    const y0 = clamp(Math.floor(sy), 0, sh - 1);
    const y1 = clamp(y0 + 1, 0, sh - 1);
    const ty = clamp(sy - y0, 0, 1);
    for (let x = 0; x < dstSize; x++) {
      const sx = ((x + 0.5) / dstSize) * sw - 0.5;
      const x0 = clamp(Math.floor(sx), 0, sw - 1);
      const x1 = clamp(x0 + 1, 0, sw - 1);
      const tx = clamp(sx - x0, 0, 1);

      const i00 = (y0 * sw + x0) * 4;
      const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4;
      const i11 = (y1 * sw + x1) * 4;
      const oi = (y * dstSize + x) * 4;

      for (let c = 0; c < 3; c++) {
        const top = data[i00 + c] * (1 - tx) + data[i10 + c] * tx;
        const bot = data[i01 + c] * (1 - tx) + data[i11 + c] * tx;
        out[oi + c] = Math.round(top * (1 - ty) + bot * ty);
      }
      out[oi + 3] = 255;
    }
  }
  return out;
}

export function encodeRGB565Base64(rgba, size) {
  const n = size * size;
  const buf = Buffer.allocUnsafe(n * 2);
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    const r = rgba[p] >> 3;
    const g = rgba[p + 1] >> 2;
    const b = rgba[p + 2] >> 3;
    const v = (r << 11) | (g << 5) | b;
    buf.writeUInt16LE(v, i * 2);
  }
  return buf.toString('base64');
}

export function sampleRGB(rgba, size, u, v) {
  const x = clamp(Math.floor(u * size), 0, size - 1);
  const y = clamp(Math.floor(v * size), 0, size - 1);
  const idx = (y * size + x) * 4;
  return [rgba[idx], rgba[idx + 1], rgba[idx + 2]];
}

// Classify pixel + elevation into surface class:
// 0=water, 1=forest, 2=grass, 3=urban, 4=sand, 5=rock, 6=snow
export function classifySurface(r, g, b, elevM, absLat) {
  const rf = r / 255, gf = g / 255, bf = b / 255;
  const lum = 0.299 * rf + 0.587 * gf + 0.114 * bf;
  const sat = Math.max(rf, gf, bf) - Math.min(rf, gf, bf);

  if (elevM <= 0.35) return 0; // sea level water
  if (elevM < 4.5 && (bf - rf) > 0.045 && rf < 0.38) return 0; // coastal bay/river water
  if (elevM > 3200 || (elevM > 2100 && absLat > 42 && lum > 0.62 && sat < 0.16)) return 6; // alpine snow
  if (lum > 0.78 && sat < 0.10 && absLat > 52) return 6; // polar snow

  // Vegetation (green dominance)
  if (gf > rf * 1.03 && gf > bf * 1.02 && lum < 0.56) {
    return lum < 0.28 ? 1 : 2; // 1=dense forest, 2=grass/park
  }
  // Sand / desert (warm yellow-tan)
  if (rf > 0.50 && gf > 0.40 && bf < gf * 0.85 && (rf - bf) > 0.12) {
    return 4;
  }
  // Bare mountain rock
  if (elevM > 700 && sat < 0.12 && lum < 0.52) {
    return 5;
  }
  // Urban / concrete / asphalt
  if (sat < 0.14 && lum >= 0.16 && lum <= 0.72) {
    return 3;
  }
  return elevM > 500 ? 5 : 2;
}

export function detectRegionProfile(lat, lon, avgElev, forestPct, sandPct) {
  const absLat = Math.abs(lat);
  let climate = 'temperate';
  if (avgElev > 1900 || absLat > 56) climate = 'alpine';
  else if (sandPct > 0.32 || (absLat > 15 && absLat < 35 && forestPct < 0.10 && ((lon > -18 && lon < 65) || (lon > -120 && lon < -104)))) climate = 'arid';
  else if (absLat < 24.5) climate = 'tropical';

  let arch = 'modern';
  if (lat > 35 && lat < 60 && lon > -10 && lon < 30) {
    arch = avgElev > 450 ? 'alpine' : 'european';
  } else if (lat > 12 && lat < 36 && lon > 24 && lon < 62) {
    arch = 'desert';
  } else if (lat > -35 && lat < 15 && lon > -82 && lon < -34) {
    arch = 'latin';
  } else if (lat > 20 && lat < 46 && lon > 100 && lon < 150) {
    arch = 'asian';
  }
  return { climate, arch };
}

export function getSatelliteUrls(provider, z, x, y) {
  const arcgis = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
  const eox = `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2021_3857/default/GoogleMapsCompatible/${z}/${y}/${x}.jpg`;
  const bing = `https://ecn.t${(x + y) & 3}.tiles.virtualearth.net/tiles/a${getQuadKey(x, y, z)}.jpeg?g=14217`;
  const google = `https://mt${(x + y) & 3}.google.com/vt/lyrs=s&x=${x}&y=${y}&z=${z}`;
  if (provider === 'google') return [google, arcgis, bing, eox];
  if (provider === 'bing') return [bing, arcgis, eox];
  if (provider === 'eox') return [eox, arcgis];
  return [arcgis, bing, eox];
}

let cachedOfmTemplate = null;
let cachedOfmAt = 0;

export async function getOpenFreeMapTemplate() {
  if (cachedOfmTemplate && Date.now() - cachedOfmAt < 3600_000) return cachedOfmTemplate;
  const meta = await fetchJson('https://tiles.openfreemap.org/planet', 3200);
  if (meta?.tiles?.[0]) {
    cachedOfmTemplate = meta.tiles[0];
    cachedOfmAt = Date.now();
  }
  return cachedOfmTemplate;
}
