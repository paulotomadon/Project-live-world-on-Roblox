import { clamp, fetchJson } from '../lib/geo.js';

function cleanWiki(s) {
  if (!s) return '';
  let t = String(s).replace(/\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  const dot = t.indexOf('. ');
  if (dot > 32 && dot < 210) t = t.slice(0, dot + 1);
  else if (t.length > 200) t = t.slice(0, 195).replace(/\s+\S*$/, '') + '.';
  return t;
}

// Split narration into natural chunks <= 265 chars (Roblox AudioTextToSpeech hard limit is 300 chars)
function splitForTts(text, maxLen = 265) {
  if (!text) return [];
  const sentences = text.split(/(?<=[.!?])\s+/);
  const chunks = [];
  let cur = '';
  for (const s of sentences) {
    if (!s) continue;
    if ((cur + ' ' + s).trim().length <= maxLen) {
      cur = (cur + ' ' + s).trim();
    } else {
      if (cur) chunks.push(cur);
      if (s.length <= maxLen) {
        cur = s;
      } else {
        chunks.push(s.slice(0, maxLen - 3).replace(/\s+\S*$/, '') + '...');
        cur = '';
      }
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const mode = String(req.query.mode || 'narrate').toLowerCase();

  if (mode === 'search') {
    const q = String(req.query.q || '').trim();
    if (!q) return res.status(400).json({ ok: false, results: [] });
    const arr = await fetchJson(
      `https://nominatim.openstreetmap.org/search?format=json&limit=6&accept-language=pt&q=${encodeURIComponent(q)}`,
      4200
    );
    const results = Array.isArray(arr)
      ? arr.map((it) => {
          const parts = String(it.display_name || '').split(',');
          return {
            title: parts.slice(0, 2).join(', ').trim(),
            sub: parts.slice(2, 4).join(', ').trim(),
            lat: parseFloat(it.lat),
            lon: parseFloat(it.lon)
          };
        })
      : [];
    res.setHeader('Cache-Control', 'public, s-maxage=3600');
    return res.status(200).json({ ok: true, results });
  }

  const lat = clamp(parseFloat(req.query.lat ?? '-22.9164') || -22.9164, -85, 85);
  const lon = clamp(parseFloat(req.query.lon ?? '-43.1625') || -43.1625, -180, 180);

  if (mode === 'elev') {
    const j = await fetchJson(
      `https://api.open-meteo.com/v1/elevation?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}`,
      3200
    );
    const elev = j?.elevation && typeof j.elevation[0] === 'number' ? Math.max(0, j.elevation[0]) : 0;
    res.setHeader('Cache-Control', 'public, s-maxage=86400');
    return res.status(200).json({ ok: true, elev: Math.round(elev) });
  }

  // Default mode === 'narrate' -> Nominatim Reverse + Wikipedia PT Geosearch + Summary
  const [rev, geo] = await Promise.all([
    fetchJson(
      `https://nominatim.openstreetmap.org/reverse?format=json&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}&zoom=10&accept-language=pt`,
      3200
    ),
    fetchJson(
      `https://pt.wikipedia.org/w/api.php?action=query&list=geosearch&gscoord=${lat.toFixed(4)}|${lon.toFixed(4)}&gsradius=10000&gslimit=6&format=json`,
      3200
    )
  ]);

  let place = `${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
  if (rev) {
    const a = rev.address || {};
    const c = a.city || a.town || a.village || a.municipality || a.state || '';
    const co = a.country || '';
    if (c && co) place = `${c}, ${co}`;
    else if (rev.name) place = rev.name;
  }

  let landmarks = [];
  let landmarkTitle = '';
  let fact = '';

  const list = geo?.query?.geosearch;
  if (Array.isArray(list) && list.length) {
    landmarks = list.slice(0, 5).map((it) => ({
      title: it.title,
      lat: it.lat,
      lon: it.lon,
      dist: Math.round(it.dist || 0)
    }));
    const pick =
      list.find((it) => it.title.length > 4 && !it.title.startsWith('Estação') && !it.title.startsWith('Rua')) ||
      list[0];
    if (pick) {
      landmarkTitle = pick.title;
      const sum = await fetchJson(
        `https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(pick.title.replace(/ /g, '_'))}`,
        2800
      );
      if (sum?.extract) fact = cleanWiki(sum.extract);
    }
  }

  res.setHeader('Cache-Control', 'public, s-maxage=1800, stale-while-revalidate=86400');
  return res.status(200).json({
    ok: true,
    place,
    landmarkTitle,
    fact,
    factChunks: splitForTts(fact, 260),
    landmarks
  });
}
