import {
  clamp,
  fetchBuffer,
  decodeImageRGBA,
  resampleRGBA,
  encodeRGB565Base64,
  getSatelliteUrls
} from '../lib/geo.js';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const z = clamp(parseInt(req.query.z || '3', 10) || 3, 1, 14);
  const maxT = (1 << z) - 1;
  const x = clamp(parseInt(req.query.x || '0', 10) || 0, 0, maxT);
  const y = clamp(parseInt(req.query.y || '0', 10) || 0, 0, maxT);
  const resPx = clamp(parseInt(req.query.res || '64', 10) || 64, 32, 128);
  const provider = String(req.query.sat || 'google').toLowerCase();

  let dec = null;
  for (const url of getSatelliteUrls(provider, z, x, y)) {
    const buf = await fetchBuffer(url, 3600);
    dec = decodeImageRGBA(buf);
    if (dec && dec.width >= 32) break;
  }
  if (!dec) {
    return res.status(502).json({ ok: false, error: 'Satellite tile fetch failed' });
  }

  const rgba = resampleRGBA(dec, resPx);
  const sat = encodeRGB565Base64(rgba, resPx);

  res.setHeader('Cache-Control', 'public, s-maxage=604800, stale-while-revalidate=2592000');
  return res.status(200).json({ ok: true, z, x, y, res: resPx, sat });
}
