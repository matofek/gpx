/* ==========================================================================
 * ŠTRBINA // GPX v2 — Vrstva: GPS Reliéf (AWS Terrarium DEM)
 * Hornove normály + poloha slnka + Marching Squares vrstevnice + Dithering
 * ========================================================================== */

import { clamp, lerp, hexToRgb } from '../../core/utils.js?v=2.13';
import { loadDemGridForGeo } from '../../core/dem-loader.js';
import { resolveSolarForTrack } from '../../core/solar.js';

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const BAYER_8 = [
   0, 32,  8, 40,  2, 34, 10, 42, 48, 16, 56, 24, 50, 18, 58, 26,
  12, 44,  4, 36, 14, 46,  6, 38, 60, 28, 52, 20, 62, 30, 54, 22,
   3, 35, 11, 43,  1, 33,  9, 41, 51, 19, 59, 27, 49, 17, 57, 25,
  15, 47,  7, 39, 13, 45,  5, 37, 63, 31, 55, 23, 61, 29, 53, 21
];
const demGridCache = new Map();

function buildGeoCacheKey(geo, gridScale) {
  const b = geo.bounds;
  return [geo.W, geo.H, gridScale.toFixed(2), b.minLat.toFixed(5), b.maxLat.toFixed(5), b.minLon.toFixed(5), b.maxLon.toFixed(5), Math.round(geo.rotationDeg || 0)].join('|');
}

function computeHillshadeBuffer(dem, params, solar, rotationDeg) {
  const { gw, gh, heights, cellMeters } = dem;
  const out = new Float32Array(gw * gh);
  const zFactor = clamp(params.exaggeration ?? 1.8, 0.2, 8.0);
  const ambient = clamp((params.ambientLight ?? 22) / 100, 0, 0.85);
  const contrast = clamp((params.contrast ?? 120) / 100, 0.3, 3.0);

  const azRad = ((solar.azimuthDeg + (rotationDeg || 0)) * Math.PI) / 180;
  const elRad = (clamp(solar.elevationDeg, 2, 89) * Math.PI) / 180;
  const cosEl = Math.cos(elRad);
  const lx = Math.sin(azRad) * cosEl, ly = -Math.cos(azRad) * cosEl, lz = Math.sin(elRad);
  const inv8Cell = 1 / Math.max(0.5, 8 * cellMeters);

  for (let y = 0; y < gh; y++) {
    const ym = Math.max(0, y - 1) * gw, y0 = y * gw, yp = Math.min(gh - 1, y + 1) * gw;
    for (let x = 0; x < gw; x++) {
      const xm = Math.max(0, x - 1), xp = Math.min(gw - 1, x + 1);
      const a = heights[ym + xm], b = heights[ym + x], c = heights[ym + xp];
      const d = heights[y0 + xm], f = heights[y0 + xp];
      const g = heights[yp + xm], h = heights[yp + x], i = heights[yp + xp];
      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) * inv8Cell * zFactor;
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) * inv8Cell * zFactor;
      const invLen = 1 / Math.hypot(dzdx, dzdy, 1);
      const dot = Math.max(0, (-dzdx * lx - dzdy * ly + lz) * invLen);
      out[y0 + x] = clamp((ambient + (1 - ambient) * dot - 0.5) * contrast + 0.5, 0, 1);
    }
  }
  return out;
}

function applyDithering(shadeBuf, gw, gh, params, scaleF) {
  const mode = params.ditherMode || 'none';
  if (mode === 'none') return shadeBuf;
  const maxL = Math.max(1, Math.round(params.ditherLevels ?? 3) - 1);
  const stepCell = Math.max(1, Math.round((params.ditherScale ?? 1.0) * scaleF));
  const out = new Float32Array(gw * gh);

  if (mode === 'bayer4' || mode === 'bayer8') {
    const mat = mode === 'bayer8' ? BAYER_8 : BAYER_4, dim = mode === 'bayer8' ? 8 : 4, invN = 1 / (dim * dim);
    const phaseX = params._ditherPhaseX || 0;
    const phaseY = params._ditherPhaseY || 0;
    for (let y = 0; y < gh; y++) {
      const by = ((Math.floor((y + phaseY) / stepCell) % dim) + dim) % dim, rowOff = y * gw;
      for (let x = 0; x < gw; x++) {
        const bx = ((Math.floor((x + phaseX) / stepCell) % dim) + dim) % dim;
        const v = clamp(shadeBuf[rowOff + x] + ((mat[by * dim + bx] + 0.5) * invN - 0.5) / maxL, 0, 1);
        out[rowOff + x] = Math.round(v * maxL) / maxL;
      }
    }
    return out;
  }

  if (mode === 'atkinson') {
    const cw = Math.ceil(gw / stepCell), ch = Math.ceil(gh / stepCell);
    const work = new Float32Array(cw * ch);
    for (let cy = 0; cy < ch; cy++) {
      const sy = Math.min(gh - 1, cy * stepCell);
      for (let cx = 0; cx < cw; cx++) work[cy * cw + cx] = shadeBuf[sy * gw + Math.min(gw - 1, cx * stepCell)];
    }
    for (let cy = 0; cy < ch; cy++) {
      for (let cx = 0; cx < cw; cx++) {
        const idx = cy * cw + cx, oldV = clamp(work[idx], 0, 1), newV = Math.round(oldV * maxL) / maxL;
        work[idx] = newV;
        const err = (oldV - newV) / 8;
        if (cx + 1 < cw) work[idx + 1] += err;
        if (cx + 2 < cw) work[idx + 2] += err;
        if (cy + 1 < ch) {
          if (cx - 1 >= 0) work[idx + cw - 1] += err;
          work[idx + cw] += err;
          if (cx + 1 < cw) work[idx + cw + 1] += err;
        }
        if (cy + 2 < ch) work[idx + cw * 2] += err;
      }
    }
    for (let y = 0; y < gh; y++) {
      const cy = Math.min(ch - 1, Math.floor(y / stepCell)), rowOff = y * gw;
      for (let x = 0; x < gw; x++) out[rowOff + x] = work[cy * cw + Math.min(cw - 1, Math.floor(x / stepCell))];
    }
    return out;
  }
  return shadeBuf;
}

function drawMarchingSquaresContours(ctx, dem, W, H, params, scaleF) {
  const interval = Math.max(5, Math.round(params.contourInterval ?? 25));
  const majorEvery = Math.max(2, Math.round(params.contourMajorEvery ?? 5));
  const opacity = clamp((params.contourOpacity ?? 65) / 100, 0, 1);
  if (opacity <= 0.005) return;

  const { gw, gh, heights, minH, maxH } = dem;
  const firstLevel = Math.ceil(minH / interval) * interval;
  const lastLevel = Math.floor(maxH / interval) * interval;
  if (lastLevel < firstLevel) return;

  const effInterval = interval * Math.max(1, Math.ceil(((lastLevel - firstLevel) / interval) / 120));
  const sx = W / (gw - 1), sy = H / (gh - 1);
  const stride = Math.max(1, Math.floor(Math.max(gw, gh) / 420));
  const interp = (vA, vB, lv) => Math.abs(vB - vA) < 1e-6 ? 0.5 : clamp((lv - vA) / (vB - vA), 0, 1);

  ctx.save();
  ctx.strokeStyle = params.contourColor || '#18181b';
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';

  for (let level = firstLevel; level <= lastLevel; level += effInterval) {
    const isMajor = Math.round(level / interval) % majorEvery === 0;
    ctx.globalAlpha = isMajor ? opacity : opacity * 0.48;
    ctx.lineWidth = Math.max(0.7, (isMajor ? 1.45 : 0.75) * scaleF);
    ctx.beginPath();
    for (let y = 0; y < gh - stride; y += stride) {
      const r0 = y * gw, r1 = (y + stride) * gw;
      for (let x = 0; x < gw - stride; x += stride) {
        const v0 = heights[r0 + x], v1 = heights[r0 + x + stride], v2 = heights[r1 + x + stride], v3 = heights[r1 + x];
        let mask = 0;
        if (v0 >= level) mask |= 8; if (v1 >= level) mask |= 4; if (v2 >= level) mask |= 2; if (v3 >= level) mask |= 1;
        if (mask === 0 || mask === 15) continue;

        const px0 = x * sx, py0 = y * sy, dx = stride * sx, dy = stride * sy;
        const eT = [px0 + interp(v0, v1, level) * dx, py0];
        const eR = [px0 + dx, py0 + interp(v1, v2, level) * dy];
        const eB = [px0 + interp(v3, v2, level) * dx, py0 + dy];
        const eL = [px0, py0 + interp(v0, v3, level) * dy];
        const seg = (a, b) => { ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); };

        switch (mask) {
          case 1: case 14: seg(eL, eB); break;
          case 2: case 13: seg(eB, eR); break;
          case 3: case 12: seg(eL, eR); break;
          case 4: case 11: seg(eT, eR); break;
          case 5:          seg(eL, eT); seg(eB, eR); break;
          case 6: case 9:  seg(eT, eB); break;
          case 7: case 8:  seg(eL, eT); break;
          case 10:         seg(eT, eR); seg(eL, eB); break;
        }
      }
    }
    ctx.stroke();
  }
  ctx.restore();
}

export async function renderTerrainLayerToCanvas(layer, track, geo, W, H, scaleF, isExport = false, opts = null) {
  const params = layer.params || {};
  const defaultGridScale = isExport ? Math.min(0.65, 1600 / Math.max(W, H)) : Math.min(1.0, 720 / Math.max(W, H));
  const gridScale = (opts && opts.gridScaleOverride > 0) ? opts.gridScaleOverride : defaultGridScale;
  const key = buildGeoCacheKey(geo, gridScale);

  let dem = demGridCache.get(key);
  if (!dem) {
    dem = await loadDemGridForGeo(geo, gridScale);
    if (demGridCache.size > 8) demGridCache.delete(demGridCache.keys().next().value);
    demGridCache.set(key, dem);
  }

  const outCanvas = document.createElement('canvas');
  outCanvas.width = W; outCanvas.height = H;
  const ctx = outCanvas.getContext('2d');
  const mode = params.renderMode || 'hillshade-contours';
  const solar = resolveSolarForTrack(track, params);

  if (mode === 'hillshade' || mode === 'hillshade-contours') {
    const shadeRaw = computeHillshadeBuffer(dem, params, solar, geo.rotationDeg);
    const ditherScaleEff = Math.max(0.5, (params.ditherScale ?? 1.0) * (dem.gw / (W / scaleF)));
    const shade = applyDithering(shadeRaw, dem.gw, dem.gh, {
      ...params,
      ditherScale: ditherScaleEff,
      _ditherPhaseX: opts?.ditherPhaseX || 0,
      _ditherPhaseY: opts?.ditherPhaseY || 0
    }, 1);
    const darkRgb = hexToRgb(params.tintDark || '#1b1e24'), lightRgb = hexToRgb(params.tintLight || '#f3efe6');

    const tmp = document.createElement('canvas');
    tmp.width = dem.gw; tmp.height = dem.gh;
    const tctx = tmp.getContext('2d');
    const imgData = tctx.createImageData(dem.gw, dem.gh);
    const data = imgData.data;
    for (let i = 0; i < shade.length; i++) {
      const v = shade[i], j = i * 4;
      data[j] = Math.round(lerp(darkRgb[0], lightRgb[0], v));
      data[j + 1] = Math.round(lerp(darkRgb[1], lightRgb[1], v));
      data[j + 2] = Math.round(lerp(darkRgb[2], lightRgb[2], v));
      data[j + 3] = 255;
    }
    tctx.putImageData(imgData, 0, 0);
    ctx.imageSmoothingEnabled = params.ditherMode === 'none';
    ctx.drawImage(tmp, 0, 0, W, H);
    tmp.width = 0; tmp.height = 0;
  }

  if (mode === 'contours' || mode === 'hillshade-contours') {
    drawMarchingSquaresContours(ctx, dem, W, H, params, scaleF);
  }
  return { canvas: outCanvas, dem, solar };
}

export const terrainLayerPlugin = {
  id: 'terrain', name: 'GPS Reliéf (DEM)',
  description: 'AWS Terrarium tieňovaný reliéf, vrstevnice & dithering 1:1 s GPX', order: 30,
  params: [
    { key: 'renderMode', label: 'Režim reliéfu', type: 'select', default: 'hillshade-contours', options: [
      { value: 'hillshade-contours', label: 'Tieňovanie + Vrstevnice' },
      { value: 'hillshade', label: 'Iba tieňovaný reliéf' },
      { value: 'contours', label: 'Iba vrstevnice (priehľadné)' }
    ]},
    { key: 'exaggeration', label: 'Prevýšenie reliéfu (Z-faktor)', type: 'range', min: 0.4, max: 5.0, step: 0.1, default: 1.8, unit: '×' },
    { key: 'solarMode', label: 'Zdroj polohy slnka', type: 'select', default: 'auto', options: [
      { value: 'auto', label: 'Automaticky z GPS + času trasy' },
      { value: 'manual', label: 'Manuálny azimut & výška' }
    ]},
    { key: 'sunAzimuth', label: 'Azimut slnka (manuál)', type: 'range', min: 0, max: 359, step: 1, default: 315, unit: '°' },
    { key: 'sunElevation', label: 'Výška slnka (manuál)', type: 'range', min: 5, max: 85, step: 1, default: 38, unit: '°' },
    { key: 'ambientLight', label: 'Rozptýlené svetlo (tieň)', type: 'range', min: 0, max: 70, step: 2, default: 22, unit: '%' },
    { key: 'contrast', label: 'Kontrast reliéfu', type: 'range', min: 50, max: 240, step: 5, default: 120, unit: '%' },
    { key: 'tintDark', label: 'Farba tieňov reliéfu', type: 'color', default: '#1b1e24' },
    { key: 'tintLight', label: 'Farba svetiel reliéfu', type: 'color', default: '#f3efe6' },
    { key: 'contourInterval', label: 'Interval vrstevníc', type: 'range', min: 10, max: 100, step: 5, default: 25, unit: ' m' },
    { key: 'contourMajorEvery', label: 'Hlavná vrstevnica každá', type: 'range', min: 2, max: 10, step: 1, default: 5, unit: '.' },
    { key: 'contourOpacity', label: 'Krytie vrstevníc', type: 'range', min: 0, max: 100, step: 5, default: 65, unit: '%' },
    { key: 'contourColor', label: 'Farba vrstevníc', type: 'color', default: '#18181b' },
    { key: 'ditherMode', label: 'Dithering (mierkovo nezávislý)', type: 'select', default: 'none', options: [
      { value: 'none', label: 'Bez ditheringu (hladký)' },
      { value: 'bayer4', label: 'Bayer 4×4 (usporiadaný raster)' },
      { value: 'bayer8', label: 'Bayer 8×8 (jemný raster)' },
      { value: 'atkinson', label: 'Atkinson (difúzia chyby)' }
    ]},
    { key: 'ditherScale', label: 'Veľkosť zrna ditheringu', type: 'range', min: 0.5, max: 4.0, step: 0.25, default: 1.0, unit: '×' },
    { key: 'ditherLevels', label: 'Počet tónových úrovní', type: 'range', min: 2, max: 6, step: 1, default: 3, unit: '' }
  ],
  renderToCanvas: renderTerrainLayerToCanvas
};

export function register(registry) { registry.registerLayerType(terrainLayerPlugin); }
