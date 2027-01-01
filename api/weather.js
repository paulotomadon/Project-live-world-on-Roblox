import { clamp, fetchJson } from '../lib/geo.js';

const WMO_PT = {
  0: 'Céu limpo', 1: 'Predominantemente limpo', 2: 'Parcialmente nublado', 3: 'Encoberto',
  45: 'Neblina', 48: 'Neblina densa', 51: 'Garoa leve', 53: 'Garoa moderada', 55: 'Garoa forte',
  61: 'Chuva leve', 63: 'Chuva moderada', 65: 'Chuva forte', 71: 'Neve leve', 73: 'Neve moderada', 75: 'Neve intensa',
  80: 'Pancadas leves', 81: 'Pancadas moderadas', 82: 'Pancadas fortes', 85: 'Neve esparsa',
  95: 'Tempestade elétrica', 96: 'Tempestade com granizo', 99: 'Tempestade severa'
};

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') return res.status(200).end();

  const lat = clamp(parseFloat(req.query.lat ?? '-22.9164') || -22.9164, -85, 85);
  const lon = clamp(parseFloat(req.query.lon ?? '-43.1625') || -43.1625, -180, 180);

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,dew_point_2m,relative_humidity_2m,precipitation,rain,snowfall,weather_code,` +
    `cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,pressure_msl,wind_speed_10m,wind_direction_10m,wind_gusts_10m,visibility&timezone=auto`;

  const d = await fetchJson(url, 3800);
  if (!d?.current) {
    return res.status(502).json({ ok: false, error: 'Open-Meteo unavailable' });
  }

  const c = d.current;
  const code = c.weather_code ?? 0;
  const storm = code >= 95;
  const tempC = c.temperature_2m ?? 22;
  const dewC = c.dew_point_2m ?? (tempC - 7);
  const cloudBaseM = clamp((tempC - dewC) * 125.0, 650, 2800);
  const rMm = (c.rain ?? 0) + (c.precipitation ?? 0) * 0.5;
  const sCm = c.snowfall ?? 0;

  let rain = clamp(rMm / 3.2 + (code >= 51 && code <= 67 ? 0.35 : 0) + (code >= 80 && code <= 82 ? 0.52 : 0), 0, 1);
  if (storm) rain = Math.max(rain, 0.85);
  const snow = clamp(sCm / 1.5 + (code >= 71 && code <= 77 ? 0.45 : 0) + (code >= 85 && code <= 86 ? 0.60 : 0), 0, 1);
  const visKm = clamp((typeof c.visibility === 'number' ? c.visibility : 42000) / 1000, 1.5, 75);
  const windKts = (c.wind_speed_10m ?? 10) * 0.539957;
  const gustKts = (c.wind_gusts_10m ?? c.wind_speed_10m ?? 12) * 0.539957;

  res.setHeader('Cache-Control', 'public, s-maxage=180, stale-while-revalidate=600');
  return res.status(200).json({
    ok: true,
    tz: d.timezone || 'UTC',
    tzAbbr: d.timezone_abbreviation || 'LOC',
    utcOff: typeof d.utc_offset_seconds === 'number' ? d.utc_offset_seconds : Math.round(lon / 15) * 3600,
    code,
    desc: WMO_PT[code] || 'Condições variáveis',
    storm,
    tempC: Number(tempC.toFixed(1)),
    dewC: Number(dewC.toFixed(1)),
    humidity: Number(clamp((c.relative_humidity_2m ?? 55) / 100, 0.1, 1).toFixed(2)),
    qnh: Math.round(c.pressure_msl ?? 1013),
    windKts: Number(windKts.toFixed(1)),
    gustKts: Number(gustKts.toFixed(1)),
    windDir: Math.round(c.wind_direction_10m ?? 120),
    cloudLow: Number(clamp((c.cloud_cover_low ?? c.cloud_cover ?? 20) / 100, 0, 1).toFixed(2)),
    cloudMid: Number(clamp((c.cloud_cover_mid ?? (c.cloud_cover || 15) * 0.6) / 100, 0, 1).toFixed(2)),
    cloudHigh: Number(clamp((c.cloud_cover_high ?? 15) / 100, 0, 1).toFixed(2)),
    cloudBaseM: Math.round(cloudBaseM),
    rain: Number(rain.toFixed(2)),
    snow: Number(snow.toFixed(2)),
    visKm: Number(visKm.toFixed(1)),
    turb: Number(clamp((gustKts - windKts) / 26 + windKts / 48 + (storm ? 0.48 : 0), 0.04, 0.78).toFixed(2))
  });
}
