import Pbf from 'pbf';
import earcut from 'earcut';
import { VectorTile } from '@mapbox/vector-tile';
import {
  clamp,
  tileToLatLon,
  fetchBuffer,
  decodeImageRGBA,
  resampleRGBA,
  encodeRGB565Base64,
  sampleRGB,
  classifySurface,
  detectRegionProfile,
  getSatelliteUrls,
  getOpenFreeMapTemplate
} from '../lib/geo.js';

function decodeTerrariumElev(png, u, v) {
  const fx = clamp(u, 0, 1) * (png.width - 1);
  const fy = clamp(v, 0, 1) * (png.height - 1);
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(png.width - 1, x0 + 1), y1 = Math.min(png.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const sampleAt = (px, py) => {
    const i = (py * png.width + px) * 4;
    const h = png.data[i] * 256 + png.data[i + 1] + png.data[i + 2] / 256 - 32768.0;
    return (h < -500 || h > 9500) ? 0 : h;
  };
  const h00 = sampleAt(x0, y0), h10 = sampleAt(x1, y0);
  const h01 = sampleAt(x0, y1), h11 = sampleAt(x1, y1);
  return (h00 * (1 - tx) + h10 * tx) * (1 - ty) + (h01 * (1 - tx) + h11 * tx) * ty;
}

// Compute Oriented Bounding Box (OBB) aligned with the building's longest wall (fallback mode)
function extractBuildingOBB(ring, ext, tileSizeM) {
  const n = ring.length - 1;
  if (n < 3) return null;

  let bestLen2 = 0, bestAng = 0;
  let sumX = 0, sumY = 0;
  for (let i = 0; i < n; i++) {
    const p0 = ring[i], p1 = ring[(i + 1) % n];
    sumX += p0.x; sumY += p0.y;
    const dx = p1.x - p0.x, dy = p1.y - p0.y;
    const l2 = dx * dx + dy * dy;
    if (l2 > bestLen2) {
      bestLen2 = l2;
      bestAng = Math.atan2(dy, dx);
    }
  }
  const cxN = sumX / (n * ext);
  const czN = sumY / (n * ext);
  if (cxN < -0.05 || cxN > 1.05 || czN < -0.05 || czN > 1.05) return null;

  const cosA = Math.cos(-bestAng), sinA = Math.sin(-bestAng);
  let minU = 1e9, maxU = -1e9, minV = 1e9, maxV = -1e9;
  for (let i = 0; i < n; i++) {
    const rx = (ring[i].x / ext - cxN) * tileSizeM;
    const rz = (ring[i].y / ext - czN) * tileSizeM;
    const u = rx * cosA - rz * sinA;
    const v = rx * sinA + rz * cosA;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
  }

  const w = clamp(maxU - minU, 4, 240);
  const d = clamp(maxV - minV, 4, 240);
  const rotDeg = Math.round(((-bestAng * 180) / Math.PI) % 180);
  return {
    cx: clamp(cxN, 0, 1),
    cz: clamp(czN, 0, 1),
    w: Math.round(w),
    d: Math.round(d),
    rotDeg,
    area: w * d
  };
}

// Extract exact simplified & triangulated OSM building polygon for EditableMesh extrusion!
function extractBuildingPoly(ring, ext, toLocalUV, tileSizeM) {
  const nRaw = ring.length - 1;
  if (nRaw < 3) return null;

  let sumU = 0, sumV = 0;
  const rawPts = [];
  for (let i = 0; i < nRaw; i++) {
    const [lu, lv] = toLocalUV(ring[i].x / ext, ring[i].y / ext);
    sumU += lu;
    sumV += lv;
    rawPts.push([lu, lv]);
  }
  const cx = sumU / nRaw;
  const cz = sumV / nRaw;
  if (cx < 0.005 || cx > 0.995 || cz < 0.005 || cz > 0.995) return null;

  // Deduplicate ultra-close vertices & cap complexity so EditableMesh stays ultra-fast
  const step = nRaw > 22 ? Math.ceil(nRaw / 22) : 1;
  const pts = [];
  let prevU = -999, prevV = -999;
  for (let i = 0; i < nRaw; i += step) {
    const uInt = Math.round(clamp(rawPts[i][0], 0, 1) * 1000);
    const vInt = Math.round(clamp(rawPts[i][1], 0, 1) * 1000);
    const du = uInt - prevU;
    const dv = vInt - prevV;
    if (du * du + dv * dv >= 4) {
      pts.push(uInt, vInt);
      prevU = uInt;
      prevV = vInt;
    }
  }
  const nPts = pts.length / 2;
  if (nPts < 3) return null;
  // Drop closing duplicate if rounded back onto vertex 0
  if (Math.abs(pts[0] - pts[pts.length - 2]) <= 1 && Math.abs(pts[1] - pts[pts.length - 1]) <= 1) {
    pts.pop();
    pts.pop();
  }
  const nFinal = pts.length / 2;
  if (nFinal < 3) return null;

  // Shoelace area in m^2
  let area2 = 0;
  for (let i = 0; i < nFinal; i++) {
    const j = (i + 1) % nFinal;
    area2 += pts[i * 2] * pts[j * 2 + 1] - pts[j * 2] * pts[i * 2 + 1];
  }
  const areaM2 = Math.abs(area2) * 0.5 * 1e-6 * tileSizeM * tileSizeM;
  if (areaM2 < 14) return null;

  let tris;
  try {
    tris = earcut(pts, null, 2);
  } catch {
    return null;
  }
  if (!tris || tris.length < 3) return null;

  return { cx: clamp(cx, 0, 1), cz: clamp(cz, 0, 1), pts, tris, area: areaM2 };
}

function classifyBuilding(props, h, area) {
  const cls = String(props?.class || props?.building || '').toLowerCase();
  if (h >= 46) return 2; // skyscraper
  if (cls.includes('industrial') || cls.includes('warehouse') || cls.includes('factory') || (h <= 14 && area > 1400)) return 3;
  if (cls.includes('church') || cls.includes('cathedral') || cls.includes('monument') || cls.includes('historic')) return 4;
  if (cls.includes('commercial') || cls.includes('office') || cls.includes('retail') || cls.includes('hotel') || h >= 20) return 1;
  return 0; // residential
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const z = clamp(parseInt(req.query.z || '15', 10) || 15, 7, 15);
  const maxT = (1 << z) - 1;
  const x = clamp(parseInt(req.query.x || '0', 10) || 0, 0, maxT);
  const y = clamp(parseInt(req.query.y || '0', 10) || 0, 0, maxT);
  const provider = String(req.query.sat || 'google').toLowerCase();
  const wantPoly = req.query.poly === '1';
  const resPx = clamp(parseInt(req.query.res || (wantPoly ? '128' : '64'), 10) || 128, 32, 256);
  const grid = clamp(parseInt(req.query.grid || '16', 10) || 16, 8, 24);
  const wantCity = req.query.city !== '0' && z >= 13;
  const wantTrees = req.query.trees !== '0' && z >= 13;

  const nw = tileToLatLon(x, y, z);
  const se = tileToLatLon(x + 1, y + 1, z);
  const centerLat = (nw.lat + se.lat) * 0.5;
  const centerLon = (nw.lon + se.lon) * 0.5;
  const tileSizeM = (40075016.686 * Math.cos((centerLat * Math.PI) / 180)) / Math.pow(2, z);

  // 1) Fetch DEM (AWS Terrarium max z=13), HD Satellite & OpenFreeMap PBF in parallel!
  const dz = Math.min(z, 13);
  const dShift = z - dz;
  const dx = x >> dShift;
  const dy = y >> dShift;
  const demUrl = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${dz}/${dx}/${dy}.png`;

  const satPromise = (async () => {
    const urls = getSatelliteUrls(provider, z, x, y);
    for (const u of urls) {
      const b = await fetchBuffer(u, 3800);
      const dec = decodeImageRGBA(b);
      if (dec && dec.width >= 32) return dec;
    }
    return null;
  })();

  const demPromise = fetchBuffer(demUrl, 3800).then((b) => decodeImageRGBA(b));

  const vecPromise = (wantCity || wantTrees)
    ? (async () => {
        const tmpl = await getOpenFreeMapTemplate();
        if (!tmpl) return null;
        const vz = 14;
        const vScale = Math.pow(2, z - vz);
        const vx = Math.floor(x / vScale);
        const vy = Math.floor(y / vScale);
        const buf = await fetchBuffer(
          tmpl.replace('{z}', String(vz)).replace('{x}', String(vx)).replace('{y}', String(vy)),
          3800
        );
        if (!buf) return null;
        try {
          return { vt: new VectorTile(new Pbf(buf)), vz, vx, vy, vScale };
        } catch {
          return null;
        }
      })()
    : Promise.resolve(null);

  const [satRaw, demRaw, vecInfo] = await Promise.all([satPromise, demPromise, vecPromise]);

  // 2) Resample HD satellite & build elevation + semantic surface classification grid
  const satRGBA = satRaw ? resampleRGBA(satRaw, resPx) : null;
  const satB64 = satRGBA ? encodeRGB565Base64(satRGBA, resPx) : null;

  const S = grid + 1;
  const elev = new Array(S * S);
  const surf = new Array(S * S);
  const demScale = Math.pow(2, z - dz);
  const absLat = Math.abs(centerLat);

  let elevSum = 0;
  let waterCnt = 0, forestCnt = 0, urbanCnt = 0, sandCnt = 0;

  for (let iy = 0; iy <= grid; iy++) {
    const ty = iy / grid;
    const demV = (y + ty) / demScale - dy;
    for (let ix = 0; ix <= grid; ix++) {
      const tx = ix / grid;
      const demU = (x + tx) / demScale - dx;
      const h = demRaw ? decodeTerrariumElev(demRaw, demU, demV) : 0;
      const idx = iy * S + ix;
      elev[idx] = Math.round(h * 2); // 0.5m precision half-meters
      elevSum += h;

      let sCls = h <= 0.35 ? 0 : 2;
      if (satRGBA) {
        const [r, g, b] = sampleRGB(satRGBA, resPx, tx, ty);
        sCls = classifySurface(r, g, b, h, absLat);
      }
      surf[idx] = sCls;
      if (sCls === 0) waterCnt++;
      else if (sCls === 1 || sCls === 2) forestCnt++;
      else if (sCls === 3) urbanCnt++;
      else if (sCls === 4) sandCnt++;
    }
  }

  const totalVerts = S * S;
  const avgElev = Math.round(elevSum / totalVerts);
  const waterPct = Number((waterCnt / totalVerts).toFixed(2));
  const forestPct = Number((forestCnt / totalVerts).toFixed(2));
  const urbanPct = Number((urbanCnt / totalVerts).toFixed(2));
  const sandPct = Number((sandCnt / totalVerts).toFixed(2));
  const region = detectRegionProfile(centerLat, centerLon, avgElev, forestPct, sandPct);

  const sampleGridElev = (u, v) => {
    const gx = clamp(u * grid, 0, grid);
    const gy = clamp(v * grid, 0, grid);
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    return elev[y0 * S + x0] * 0.5;
  };

  // 3) Extract Real OSM 3D Polygons (poly=1) or OBB Buildings, Bridges, Roads, Runways & Trees
  const polyBuildings = [];
  const buildings = [];
  const bridges = [];
  const roads = [];
  const trees = [];
  const runways = [];

  if (vecInfo?.vt) {
    const { vt, vx, vy, vScale } = vecInfo;
    const toLocalUV = (uVec, vVec) => [
      (vx + uVec) * vScale - x,
      (vy + vVec) * vScale - y
    ];

    // A) Real OSM Buildings (Exact Triangulated Footprints when poly=1, or OBB fallback)
    if (wantCity && vt.layers.building?.length) {
      const bLayer = vt.layers.building;
      const ext = bLayer.extent || 4096;
      const rawB = [];
      const limit = Math.min(bLayer.length, 1100);

      for (let i = 0; i < limit; i++) {
        const f = bLayer.feature(i);
        if (f.type !== 3 || f.properties?.hide_3d) continue;
        const g = f.loadGeometry();
        if (!g?.length || g[0].length < 4) continue;

        const hr = ((i * 2654435761) >>> 0) / 4294967295;
        const h = Math.round(clamp(Number(f.properties?.render_height) || Number(f.properties?.height) || (8 + hr * 18), 5, 480));

        if (wantPoly) {
          const poly = extractBuildingPoly(g[0], ext, toLocalUV, tileSizeM);
          if (!poly) continue;
          let r = 186, gr = 188, b = 194;
          if (satRGBA) {
            const rgb = sampleRGB(satRGBA, resPx, poly.cx, poly.cz);
            // Blend real satellite color into architectural facade tint
            r = Math.round(rgb[0] * 0.45 + 112);
            gr = Math.round(rgb[1] * 0.45 + 114);
            b = Math.round(rgb[2] * 0.45 + 120);
          }
          rawB.push({
            score: h * 2.8 + Math.sqrt(poly.area),
            item: { pts: poly.pts, tris: poly.tris, h, r, g: gr, b }
          });
        } else {
          const obb = extractBuildingOBB(g[0], ext, tileSizeM / vScale);
          if (!obb) continue;
          const [lu, lv] = toLocalUV(obb.cx, obb.cz);
          if (lu < 0.01 || lu > 0.99 || lv < 0.01 || lv > 0.99) continue;
          const clsIdx = classifyBuilding(f.properties, h, obb.area);
          let r = 165, gr = 162, b = 158;
          if (satRGBA) {
            const rgb = sampleRGB(satRGBA, resPx, lu, lv);
            r = rgb[0]; gr = rgb[1]; b = rgb[2];
          }
          rawB.push({
            score: h * 3 + Math.sqrt(obb.area),
            item: [Math.round(lu * 1000), Math.round(lv * 1000), obb.w, obb.d, obb.rotDeg, h, clsIdx, r, gr, b]
          });
        }
      }

      rawB.sort((a, b) => b.score - a.score);
      if (wantPoly) {
        const maxPoly = z >= 15 ? 115 : 60;
        for (let i = 0; i < Math.min(rawB.length, maxPoly); i++) {
          polyBuildings.push(rawB[i].item);
        }
      } else {
        const maxB = z >= 14 ? 95 : 45;
        for (let i = 0; i < Math.min(rawB.length, maxB); i++) {
          buildings.push(rawB[i].item);
        }
      }
    }

    // B) Real Bridges & Major Roads (night illumination & elevated spans)
    if (wantCity && vt.layers.transportation?.length) {
      const trL = vt.layers.transportation;
      const ext = trL.extent || 4096;
      for (let i = 0; i < Math.min(trL.length, 240); i++) {
        const f = trL.feature(i);
        if (f.type !== 2) continue;
        const cls = f.properties?.class || '';
        const isBridge = f.properties?.brunnel === 'bridge';
        if (!isBridge && !['motorway', 'trunk', 'primary'].includes(cls)) continue;
        const widthM = cls === 'motorway' ? 22 : cls === 'trunk' ? 16 : 12;
        for (const ln of f.loadGeometry()) {
          for (let p = 0; p < ln.length - 1; p++) {
            const [u0, v0] = toLocalUV(ln[p].x / ext, ln[p].y / ext);
            const [u1, v1] = toLocalUV(ln[p + 1].x / ext, ln[p + 1].y / ext);
            if ((u0 < 0 && u1 < 0) || (u0 > 1 && u1 > 1) || (v0 < 0 && v1 < 0) || (v0 > 1 && v1 > 1)) continue;
            const seg = [
              Math.round(clamp(u0, 0, 1) * 1000),
              Math.round(clamp(v0, 0, 1) * 1000),
              Math.round(clamp(u1, 0, 1) * 1000),
              Math.round(clamp(v1, 0, 1) * 1000),
              widthM
            ];
            if (isBridge && bridges.length < 28) bridges.push(seg);
            else if (!isBridge && roads.length < 36) roads.push(seg);
          }
        }
      }
    }

    // C) Real Airport Runways (aeroway)
    if (vt.layers.aeroway?.length) {
      const aL = vt.layers.aeroway;
      const ext = aL.extent || 4096;
      for (let i = 0; i < Math.min(aL.length, 40); i++) {
        const f = aL.feature(i);
        if (f.properties?.class !== 'runway') continue;
        if (f.type === 2) {
          for (const ln of f.loadGeometry()) {
            if (ln.length < 2) continue;
            const [u0, v0] = toLocalUV(ln[0].x / ext, ln[0].y / ext);
            const [u1, v1] = toLocalUV(ln[ln.length - 1].x / ext, ln[ln.length - 1].y / ext);
            runways.push([
              Math.round(clamp(u0, 0, 1) * 1000),
              Math.round(clamp(v0, 0, 1) * 1000),
              Math.round(clamp(u1, 0, 1) * 1000),
              Math.round(clamp(v1, 0, 1) * 1000),
              45
            ]);
          }
        }
      }
    }

    // D) Real OSM Parks & Forest Trees
    const lc = vt.layers.landcover || vt.layers.park;
    if (wantTrees && lc?.length) {
      const ext = lc.extent || 4096;
      for (let i = 0; i < Math.min(lc.length, 32) && trees.length < 40; i++) {
        const f = lc.feature(i);
        if (f.type !== 3) continue;
        const c = f.properties?.class || '';
        if (!['wood', 'forest', 'grass', 'park'].includes(c)) continue;
        const g = f.loadGeometry();
        if (!g?.length || g[0].length < 4) continue;
        const ring = g[0];
        let cxR = 0, cyR = 0;
        for (const q of ring) { cxR += q.x; cyR += q.y; }
        cxR /= ring.length; cyR /= ring.length;
        const step = Math.max(1, Math.floor(ring.length / 6));
        for (let p = 0; p < ring.length && trees.length < 40; p += step) {
          for (const b of [0.30, 0.72]) {
            if (trees.length >= 40) break;
            const [lu, lv] = toLocalUV((ring[p].x * (1 - b) + cxR * b) / ext, (ring[p].y * (1 - b) + cyR * b) / ext);
            if (lu < 0.03 || lu > 0.97 || lv < 0.03 || lv > 0.97) continue;
            const h = sampleGridElev(lu, lv);
            if (h < 1.8) continue;
            const tIdx = region.climate === 'alpine' || h > 1400
              ? 2
              : region.climate === 'arid'
                ? 4
                : region.climate === 'tropical'
                  ? (h < 18 && ((p + i) % 3 === 0) ? 1 : 0)
                  : 3;
            trees.push([Math.round(lu * 1000), Math.round(lv * 1000), 9 + ((p * 7 + i * 3) % 7), tIdx]);
          }
        }
      }
    }
  }

  // Only real OSM landcover/park trees (exact match to Project Live World original — zero synthetic pixel-grid filler)

  res.setHeader('Cache-Control', 'public, s-maxage=86400, stale-while-revalidate=604800');
  return res.status(200).json({
    z, x, y,
    grid,
    res: resPx,
    tileSizeM: Math.round(tileSizeM),
    elev,
    surf,
    sat: satB64,
    biome: {
      climate: region.climate,
      arch: region.arch,
      avgElev,
      waterPct,
      forestPct,
      urbanPct
    },
    polyBuildings,
    buildings,
    bridges,
    roads,
    trees,
    runways
  });
}
