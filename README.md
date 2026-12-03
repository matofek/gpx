# ŠTRBINA // GPX v2 — Modulárne generatívne štúdio

Generatívny webový nástroj na tvorbu tlačových plagátov z reálnych `.gpx` trás až do formátu **ISO B1 (707 × 1000 mm, 150–300 DPI)**. Čisté **zero-build natívne ES moduly** priamo pre **GitHub Pages** (bez Reactu, Webpacku či `npm`).

## Míľniky v tomto balíku

1. **Míľnik 1 — Jadro, Zásobník vrstiev, Multi-GPX & Reálny štart**
   - `LayerStack`: Papier/Pozadie, Podkladové PNG, GPS Reliéf (DEM), Štrbina (GPX), Vektorová stopa, Švajčiarska pätka (poradie, opacity, blend modes, duplikovanie, viditeľnosť).
   - Prepínače `drawRoute` a `affectUnderlay` na každej vrstve Štrbina.
   - `IndexedDB` automaticky obnoví posledné nahrané GPX; pri prvom otvorení načíta `presets/default.gpx` + prepínač **Živý kúsok**.
   - Zamknutá fyzika 3 pôvodných štetcov z v1 (`impasto.js`, `stretch.js`, `toner.js`) a JSON záloha v4 (spätne kompatibilná s v3).
2. **Míľnik 2 — Univerzálna štrbina**
   - `angled-linear.js` (0°–359°, jednosmerne aj obojsmerne podľa GPX) + `normal-arc.js` (Catmull-Rom oblúky až do 1600 px, `edgeSoftness`, uhlový odklon čepele) + dynamická šírka riadená GPX metrikou.
3. **Míľnik 3 — GPS Reliéf (AWS Terrarium DEM)**
   - `dem-loader.js`, `solar.js`, `terrain-layer.js`: 1:1 zarovnanie s GPX projekciou, poloha slnka z GPS + času (alebo manuál), Hornove normály, Marching Squares vrstevnice a mierkovo nezávislý dithering (Bayer 4×4, 8×8, Atkinson).
4. **Míľnik 4 — Nové štetce**
   - `magnet.js` (Magnet +/− so Semi-Lagrangian spätným vzorkovaním bez dier) a `wet-ink.js` (2D anizotropná difúzia po vláknach papiera + *coffee-ring*).
5. **Míľnik 5 — Web Worker & B1 Export**
   - `export-worker.js`: natívny ES module Web Worker na ťažký ISO B1 export (72–300 DPI) bez zasekávania UI.

## Nasadenie na GitHub Pages

1. Rozbaľ archív a nahraj obsah priečinka `strbina-gpx-v2/` do repozitára na GitHube.
2. V **Settings → Pages** zvoľ **Source: Deploy from a branch** (`main` / `root`).
3. Lokálne testuj cez HTTP server (`python3 -m http.server 8080`).
