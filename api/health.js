export default function handler(req, res) {
  res.setHeader('Cache-Control', 'public, s-maxage=60');
  return res.status(200).json({
    ok: true,
    service: 'Project Live World — Roblox Geospatial Proxy',
    version: '2.0.0',
    zeroApiKeys: true,
    sources: {
      satellite: ['arcgis', 'eox', 'bing', 'google'],
      elevation: 'AWS Terrarium DEM (s3://elevation-tiles-prod)',
      vectors: 'OpenFreeMap Planet (OSM PBF)',
      weather: 'Open-Meteo Live API',
      knowledge: 'Nominatim + Wikipedia PT-BR'
    },
    timestamp: Date.now()
  });
}
