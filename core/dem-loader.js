/* ==========================================================================
 * ŠTRBINA // GPX v2 — AWS Mapzen Terrarium DEM Loader (bez API kľúča)
 * Dekódovanie: h = (R * 256 + G + B / 256) - 32768
 * ========================================================================== */

import { clamp, lerp } from './utils.js';

const TERRARIUM_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const TILE_SIZE = 256;
const tileCache = new Map();
const pendingTiles = new Map();

export function lonToTileX(lon, z) { return ((lon + 180) / 360) * Math.pow(2, z); }

export function latToTileY(lat, z) {
  const latRad = clamp(lat, -85.0511, 85.0511) * Math.PI / 180;
  return (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) * 0.5 * Math.pow(2, z);
}

function chooseTileZoom(bounds, metersPerPx) {
  const cosLat = Math.max(0.1, Math.cos(((bounds.minLat + bounds.maxLat) * 0.5) * Math.PI / 180));
  let z = clamp(Math.round(Math.log2((156543.03 * cosLat) / Math.max(1, metersPerPx))), 7, 13);
  while (z > 7) {
    const x0 = Math.floor(lonToTileX(bounds.minLon, z)), x1 = Math.floor(lonToTileX(bounds.maxLon, z));
    const y0 = Math.floor(latToTileY(bounds.maxLat, z)), y1 = Math.floor(latToTileY(bounds.minLat, z));
    if ((x1 - x0 + 1) * (y1 - y0 + 1) <= 25) break;
    z -= 1;
  }
  return z;
}

function fetchTerrariumTile(z, x, y) {
  const maxTile = (1 << z) - 1;
  const tx = ((x % (maxTile + 1)) + (maxTile + 1)) % (maxTile + 1);
  const ty = clamp(y, 0, maxTile);
  const key = `${z}/${tx}/${ty}`;
  if (tileCache.has(key)) return Promise.resolve(tileCache.get(key));
  if (pendingTiles.has(key)) return pendingTiles.get(key);

  const url = TERRARIUM_URL.replace('{z}', String(z)).replace('{x}', String(tx)).replace('{y}', String(ty));
  const promise = new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const cvs = document.createElement('canvas');
        cvs.width = TILE_SIZE; cvs.height = TILE_SIZE;
        const ctx = cvs.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, TILE_SIZE, TILE_SIZE);
        const rgba = ctx.getImageData(0, 0, TILE_SIZE, TILE_SIZE).data;
        const heights = new Float32Array(TILE_SIZE * TILE_SIZE);
        for (let i = 0; i < heights.length; i++) {
          const j = i * 4;
          heights[i] = (rgba[j] * 256 + rgba[j + 1] + rgba[j + 2] / 256) - 32768;
        }
        tileCache.set(key, heights);
        pendingTiles.delete(key);
        resolve(heights);
      } catch (err) { pendingTiles.delete(key); reject(err); }
    };
    img.onerror = () => { pendingTiles.delete(key); reject(new Error(`Chyba DEM dlaždice ${key}`)); };
    img.src = url;
  });
  pendingTiles.set(key, promise);
  return promise;
}

function sampleTilesBilinear(tileMap, z, lat, lon) {
  const pxG = lonToTileX(lon, z) * TILE_SIZE, pyG = latToTileY(lat, z) * TILE_SIZE;
  const ix0 = Math.floor(pxG), iy0 = Math.floor(pyG);
  const fx = pxG - ix0, fy = pyG - iy0;
  const getAt = (gx, gy) => {
    const tile = tileMap.get(`${Math.floor(gx / TILE_SIZE)}/${Math.floor(gy / TILE_SIZE)}`);
    if (!tile) return 0;
    return tile[(((gy % TILE_SIZE) + TILE_SIZE) % TILE_SIZE) * TILE_SIZE + (((gx % TILE_SIZE) + TILE_SIZE) % TILE_SIZE)];
  };
  return lerp(lerp(getAt(ix0, iy0), getAt(ix0 + 1, iy0), fx), lerp(getAt(ix0, iy0 + 1), getAt(ix0 + 1, iy0 + 1), fx), fy);
}

export async function loadDemGridForGeo(geo, gridScale = 1) {
  if (!geo || !geo.bounds || !geo.canvasToLatLon) throw new Error('Chýba GPS projekcia pre DEM.');
  const z = chooseTileZoom(geo.bounds, geo.metersPerPx / Math.max(0.25, gridScale));
  const x0 = Math.floor(lonToTileX(geo.bounds.minLon, z)), x1 = Math.floor(lonToTileX(geo.bounds.maxLon, z));
  const y0 = Math.floor(latToTileY(geo.bounds.maxLat, z)), y1 = Math.floor(latToTileY(geo.bounds.minLat, z));

  const tileMap = new Map();
  const jobs = [];
  for (let ty = y0; ty <= y1; ty++) {
    for (let tx = x0; tx <= x1; tx++) {
      jobs.push(fetchTerrariumTile(z, tx, ty).then(buf => tileMap.set(`${tx}/${ty}`, buf)));
    }
  }
  await Promise.all(jobs);

  const gw = Math.max(32, Math.round(geo.W * gridScale)), gh = Math.max(32, Math.round(geo.H * gridScale));
  const heights = new Float32Array(gw * gh);
  const sx = geo.W / gw, sy = geo.H / gh;
  let minH = Infinity, maxH = -Infinity;

  for (let y = 0; y < gh; y++) {
    const cy = (y + 0.5) * sy, rowOff = y * gw;
    for (let x = 0; x < gw; x++) {
      const { lat, lon } = geo.canvasToLatLon((x + 0.5) * sx, cy);
      const h = sampleTilesBilinear(tileMap, z, lat, lon);
      heights[rowOff + x] = h;
      if (h < minH) minH = h; if (h > maxH) maxH = h;
    }
  }
  return {
    gw, gh, z, tileCount: tileMap.size, cellMeters: geo.metersPerPx * sx,
    minH: isFinite(minH) ? minH : 0, maxH: isFinite(maxH) ? maxH : 1000, heights
  };
}
