# Project Live World — Proxy Geoespacial (Vercel) para Roblox

Este backend conecta o servidor do **Projeto Mundo Vivo: Edição Roblox** às imagens reais de satélite em HD (`128×128`), relevo 3D real (`AWS Terrarium DEM`), edifícios 3D com contornos reais triangulados (`OpenFreeMap OSM + earcut`), pontes, florestas alinhadas ao satélite, clima 100% ao vivo por fuso horário (`Open-Meteo`) e narração geográfica (`Nominatim + Wikipedia PT-BR`) — **100% gratuito e sem precisar cadastrar ou criar chaves em nenhuma API externa**.

> **Privacidade**: O link do proxy fica exclusivamente no servidor (`ServerScriptService → LiveWorldProxyConfig`) e nunca é exibido na interface dos jogadores.

## Como colocar no ar na Vercel (2 minutos)

### Opção 1 — Pela CLI da Vercel (mais rápido)
1. Abra o terminal dentro desta pasta (`project-live-world-vercel`).
2. Rode:
   ```bash
   npx vercel --prod
   ```
3. Faça login na sua conta gratuita da Vercel e aceite os padrões.
4. Copie a URL final gerada (ex.: `https://project-live-world-proxy.vercel.app`).

### Opção 2 — Pelo site da Vercel (GitHub)
1. Crie um repositório no seu GitHub e envie os arquivos desta pasta.
2. Acesse [vercel.com/new](https://vercel.com/new), importe o repositório e clique em **Deploy**.
3. Copie a URL final gerada.

## Como conectar no Roblox Studio (1 linha!)

1. Abra o **Explorer** no Roblox Studio.
2. Vá em **`ServerScriptService` → `LiveWorldProxyConfig`**.
3. Cole a sua URL da Vercel na linha:
   ```lua
   ProxyConfig.VERCEL_PROXY_URL = "https://SEU-PROJETO.vercel.app"
   ```
4. Certifique-se de que **Allow HTTP Requests** (em *Game Settings → Security*) esteja ativado.
5. Dê **Play**! O servidor verifica automaticamente `/api/health` e passa a transmitir em tempo real para todos os jogadores do servidor multiplayer:
   - Satélite real em HD (`128×128`, Google Maps por padrão + ArcGIS / Bing / Sentinel) nos terrenos `EditableMesh`;
   - Relevo 3D real do `AWS Terrarium DEM`;
   - Prédios 3D reais com contornos exatos do OpenStreetMap (`earcut`), telhados com a foto real de satélite e fachadas arquitetônicas;
   - Florestas, pontes e iluminação noturna alinhados ao satélite;
   - Clima e horário solar 100% ao vivo (`Open-Meteo`) e Tutor de Voz Nativo PT-BR (`AudioTextToSpeech`).

## Endpoints incluídos
- `GET /api/health` — Verifica conexão e fontes ativas
- `GET /api/chunk?z=15&x=...&y=...&sat=arcgis&res=128&grid=16&city=1&trees=1&poly=1` — Pacote completo (relevo + satélite HD RGB565 + classificação semântica + polígonos reais OSM triangulados `polyBuildings` + pontes + estradas + árvores + pistas)
- `GET /api/weather?lat=...&lon=...` — Clima em tempo real por fuso horário (Open-Meteo)
- `GET /api/geo?mode=search|elev|narrate&...` — Busca global, elevação e tutor Wikipedia PT-BR pronto para TTS
- `GET /api/maptile?z=...&x=...&y=...&res=64` — Tiles compactos para o Mapa Global Interativo
