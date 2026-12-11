/* ==========================================================================
 * ŠTRBINA // GPX v2 — Compositor (Per-layer cache + ISO B1 Export Pipeline)
 * Každá vrstva Štrbina má vlastnú perzistentnú pamäť (paintCanvas + bgCanvas),
 * takže prepínanie viditeľnosti, krytia, prelínania či poradia vrstiev nikdy
 * nevymaže vygenerovaný obraz.
 * ========================================================================== */

import {
  ASPECTS, DEFAULT_PALETTES, clamp, hexToRgb, isDarkColor,
  sampleColorStops, getPointMetricNorm, fastNoise, slugify
} from './utils.js?v=2.13';
import { registry } from './registry.js';
import { createSlitSimulation, stepSlitSimulation } from './slit-engine.js?v=2.13';
import { getScannerMaxCursor } from './slit-geometry.js';
import { renderTerrainLayerToCanvas } from '../modules/layers/terrain-layer.js?v=2.14.2';
import { renderBleedLayerToCanvas } from '../modules/layers/bleed-layer.js?v=2.13';
import { renderPowderLayerToCanvas, renderPowderLayerAsync } from '../modules/layers/powder-layer.js?v=2.13';
import { renderShapesLayerToCanvas, renderShapesLayerAsync } from '../modules/layers/shapes-layer.js?v=2.13';
import { renderOpticLayerToCanvas, renderOpticLayerAsync, drawOpticReticle, computeOpticSourceBounds } from '../modules/layers/optic-layer.js?v=2.14.2';
import { renderMatrixLayerToCanvas, drawMatrixLayerToCtx } from '../modules/layers/matrix-layer.js?v=2.16.1';
import { renderVectorLayerToCtx } from '../modules/layers/vector-renderer.js?v=2.13';
import { buildZipBlob, encodeCanvasToPsdLayer, buildPsdBlob, triggerBlobDownload } from './layered-export.js?v=2.13';
import {
  renderGazeLayerToCanvas, renderGazeLayerAsync,
  drawGazeTargetReticle, resolveGazeTarget, isGazeTargetUsed
} from '../modules/layers/gaze-layer.js?v=2.13.2';

const imageCache = new Map();

export function loadImageElement(dataUrl) {
  if (!dataUrl) return Promise.resolve(null);
  if (imageCache.has(dataUrl)) return Promise.resolve(imageCache.get(dataUrl));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => { imageCache.set(dataUrl, img); resolve(img); };
    img.onerror = () => reject(new Error('Nepodarilo sa načítať podkladový obrázok.'));
    img.src = dataUrl;
  });
}

export function resolveSlitPalette(params) {
  const palKey = params.palette || 'swiss';
  if (palKey === 'custom' && params.customColors) {
    const c = params.customColors;
    return {
      bg: hexToRgb(c.bg || '#f3efe6'),
      stops: [
        hexToRgb(c.c0 || '#18181b'),
        hexToRgb(c.c1 || '#be123c'),
        hexToRgb(c.c2 || '#f97316'),
        hexToRgb(c.c3 || '#facc15')
      ]
    };
  }
  return DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss;
}

export function drawPaperLayer(ctx, W, H, layer, offsetX = 0, offsetY = 0) {
  const colorRgb = hexToRgb(layer?.params?.color || '#f3efe6');
  const amp = (clamp(layer?.params?.paperGrain ?? 55, 0, 100) / 100) * 13;
  const imgData = ctx.createImageData(W, H);
  const data = imgData.data;
  const r0 = colorRgb[0], g0 = colorRgb[1], b0 = colorRgb[2];
  const hasOffset = (offsetX !== 0 || offsetY !== 0);
  if (!hasOffset) {
    const size = W * H;
    for (let i = 0; i < size; i++) {
      const n = amp > 0.05 ? fastNoise(i) * amp : 0;
      const j = i * 4;
      data[j]     = clamp(r0 + n, 0, 255);
      data[j + 1] = clamp(g0 + n, 0, 255);
      data[j + 2] = clamp(b0 + n, 0, 255);
      data[j + 3] = 255;
    }
  } else {
    for (let y = 0; y < H; y++) {
      const wy = y + offsetY;
      const rowOff = y * W;
      for (let x = 0; x < W; x++) {
        const wx = x + offsetX;
        const seed = (Math.imul(wx, 374761393) ^ Math.imul(wy, 668265263)) | 0;
        const n = amp > 0.05 ? fastNoise(seed) * amp : 0;
        const j = (rowOff + x) * 4;
        data[j]     = clamp(r0 + n, 0, 255);
        data[j + 1] = clamp(g0 + n, 0, 255);
        data[j + 2] = clamp(b0 + n, 0, 255);
        data[j + 3] = 255;
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

/** Vykreslí čistú farbu papiera bez zrna (pre presné blend modes pod rozmazávacou štrbinou bez falošných špachtľových rýh) */
export function drawPaperFlatColor(ctx, W, H, layer) {
  ctx.fillStyle = layer?.params?.color || '#f3efe6';
  ctx.fillRect(0, 0, W, H);
}

/** Okamžite uvoľní GPU/CPU pamäť dočasného plátna (kritické pre ISO B1 export) */
function releaseCanvas(cvs) {
  if (!cvs) return;
  cvs.width = 0;
  cvs.height = 0;
}

/** Vykreslí obrázok priamo do cieľového 2D kontextu bez alokácie dočasného plátna */
export function drawImageFitted(ctx, img, W, H, fit = 'cover') {
  if (!img) return;
  const iw = img.naturalWidth || img.width || 1;
  const ih = img.naturalHeight || img.height || 1;
  if (fit === 'stretch') {
    ctx.drawImage(img, 0, 0, W, H);
  } else {
    const sc = fit === 'contain' ? Math.min(W / iw, H / ih) : Math.max(W / iw, H / ih);
    ctx.drawImage(img, (W - iw * sc) * 0.5, (H - ih * sc) * 0.5, iw * sc, ih * sc);
  }
}

export function drawImageLayerToCanvas(img, W, H, fit = 'cover') {
  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  drawImageFitted(ctx, img, W, H, fit);
  return cvs;
}

export function rasterizeRouteForSlit(points, W, H, scaleF, params) {
  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!points || points.length < 2) {
    return { canvas: cvs, pixels: ctx.getImageData(0, 0, W, H).data };
  }

  const pal = resolveSlitPalette(params);
  const enabled = params.enabledStops || [true, true, true, true];
  const colorMetric = params.colorMetric || 'grade';
  const scaledStroke = (params.strokeWidth ?? 10) * scaleF;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 1; i < points.length; i++) {
    const pA = points[i - 1], pB = points[i];
    const mVal = colorMetric === 'mono' ? 0.5 : getPointMetricNorm(pB, colorMetric);
    const rgb = sampleColorStops(pal.stops, enabled, mVal, colorMetric === 'mono');
    ctx.strokeStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.lineWidth = Math.max(1.5, scaledStroke * (0.75 + mVal * 0.55));
    ctx.beginPath();
    ctx.moveTo(pA.cx, pA.cy);
    ctx.lineTo(pB.cx, pB.cy);
    ctx.stroke();
  }
  ctx.restore();
  return { canvas: cvs, pixels: ctx.getImageData(0, 0, W, H).data };
}

export function paintBuffersToCanvas(paintR, paintG, paintB, paintA, W, H, reuseCanvas = null, reuseImgData = null) {
  const cvs = reuseCanvas || document.createElement('canvas');
  if (cvs.width !== W || cvs.height !== H) {
    cvs.width = W; cvs.height = H;
  }
  const ctx = cvs.getContext('2d');
  const imgData = (reuseImgData && reuseImgData.width === W && reuseImgData.height === H)
    ? reuseImgData
    : ctx.createImageData(W, H);
  const data = imgData.data;
  const size = W * H;

  for (let i = 0; i < size; i++) {
    const a = paintA[i];
    const j = i * 4;
    if (a > 0.002) {
      data[j]     = clamp(paintR[i], 0, 255);
      data[j + 1] = clamp(paintG[i], 0, 255);
      data[j + 2] = clamp(paintB[i], 0, 255);
      data[j + 3] = clamp(Math.round(a * 255), 0, 255);
    } else {
      data[j + 3] = 0;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return { canvas: cvs, imgData };
}

export function drawVectorLayer(ctx, W, H, points, layer, darkBg) {
  renderVectorLayerToCtx(ctx, W, H, points, layer, darkBg);
}

export function drawFooterLayer(ctx, W, H, track, transform, primarySlit, layer, darkBg) {
  if (!track || !track.activeCropped) return;
  const active = track.activeCropped;
  const unit = Math.min(W, H) / 848;
  const inkMain = darkBg ? 'rgba(244,246,250,0.90)' : 'rgba(18,20,24,0.88)';
  const inkSub  = darkBg ? 'rgba(200,208,220,0.56)' : 'rgba(24,26,30,0.54)';
  const inkLine = darkBg ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';

  ctx.save();
  ctx.globalAlpha = clamp((layer.opacity ?? 100) / 100, 0, 1);
  ctx.globalCompositeOperation = layer.blendMode || 'source-over';
  const padX = W * 0.055, footerY = H - H * 0.082;
  ctx.strokeStyle = inkLine;
  ctx.lineWidth = Math.max(1, 1.1 * unit);
  ctx.beginPath(); ctx.moveTo(padX, footerY - 12 * unit); ctx.lineTo(W - padX, footerY - 12 * unit); ctx.stroke();

  const titleText = (layer.params?.customTitle || track.name || 'GPX TRASA').toUpperCase();
  ctx.fillStyle = inkMain;
  ctx.font = `600 ${Math.round(17 * unit)}px "Inter", sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillText(titleText, padX, footerY);

  const sp = primarySlit?.params || {};
  const isGaze = sp.slitMode === 'gaze';
  const brush = registry.getBrush(sp.brushId) || { name: 'ŠPACHTĽA' };
  const angleTxt = isGaze
    ? `${sp.gazeParams?.minAngle ?? 6}°–${sp.gazeParams?.maxAngle ?? 72}°`
    : (sp.scannerId === 'angled-linear' ? `${sp.scannerParams?.angleDeg ?? 90}°` : 'NORMÁLA');
  const modeTitle = isGaze ? 'ZORNÝ KUŽEĽ' : brush.name.toUpperCase();
  const metaFont = Math.round(10.5 * unit);

  ctx.fillStyle = inkSub;
  ctx.font = `500 ${metaFont}px "JetBrains Mono", monospace`;
  ctx.fillText(
    `VÝREZ ${(active.startM / 1000).toFixed(2)}–${(active.endM / 1000).toFixed(2)} KM (${(active.lengthM / 1000).toFixed(2)} KM)  ·  ROT ${transform.rotationDeg}°  ·  ZOOM ${transform.trackZoom}%`,
    padX, footerY + 23 * unit
  );

  ctx.textAlign = 'right';
  ctx.fillStyle = inkMain;
  ctx.font = `600 ${Math.round(11.5 * unit)}px "JetBrains Mono", monospace`;
  ctx.fillText(`ŠTRBINA // ${modeTitle} · ${angleTxt}`, W - padX, footerY + 2 * unit);

  if (layer.params?.showStats !== false) {
    ctx.fillStyle = inkSub;
    ctx.font = `500 ${metaFont}px "JetBrains Mono", monospace`;
    ctx.fillText(`ELE ${active.stats.minEle}–${active.stats.maxEle} M  ·  MAX ${active.stats.maxSpeed} KM/H`, W - padX, footerY + 23 * unit);
  }
  ctx.restore();
}

export function drawReticle(ctx, W, H, blade, isReversed, isFinished) {
  if (!blade || isFinished) return;
  const unit = Math.min(W, H) / 848;
  ctx.save();
  ctx.strokeStyle = isReversed ? 'rgba(249,115,22,0.92)' : 'rgba(249,115,22,0.65)';
  ctx.lineWidth = Math.max(1.2, 1.5 * unit);
  ctx.setLineDash([6 * unit, 5 * unit]);
  ctx.beginPath(); ctx.moveTo(blade.x0, blade.y0); ctx.lineTo(blade.x1, blade.y1); ctx.stroke();
  ctx.restore();
}

export function getExportDimensions(aspectKey, exportPreset) {
  const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
  if (exportPreset === 'preview-1x') {
    return { outW: asp.w, outH: asp.h, simW: asp.w, simH: asp.h, dpi: 0, simDpi: 0, desc: 'Náhľad 1×' };
  }
  const dpiMap = { 'b1-72': 72, 'b1-100': 100, 'b1-150': 150, 'b1-200': 200, 'b1-300': 300 };
  const dpi = dpiMap[exportPreset] || 150;
  const outW = Math.round((asp.b1wMM / 25.4) * dpi);
  const outH = Math.round((asp.b1hMM / 25.4) * dpi);
  const simDpi = Math.min(dpi, 150);
  const simW = Math.round((asp.b1wMM / 25.4) * simDpi);
  const simH = Math.round((asp.b1hMM / 25.4) * simDpi);
  return { outW, outH, simW, simH, dpi, simDpi, desc: `${asp.label} @ ${dpi} DPI` };
}

function runSlitInWorkerOrFallback(job, onProgress, isCancelled) {
  return new Promise((resolve, reject) => {
    let worker = null;
    try { worker = new Worker(new URL('./export-worker.js?v=2.13', import.meta.url), { type: 'module' }); }
    catch (_err) { worker = null; }

    if (worker) {
      let posted = false;
      const checkCancel = setInterval(() => {
        if (isCancelled && isCancelled()) { clearInterval(checkCancel); worker.terminate(); reject(new Error('CANCELLED')); }
      }, 100);

      const postJob = () => {
        if (posted) return;
        posted = true;
        // Zero-copy prenos po overení 'ready' — ušetrí 200 MB RAM na každú štrbinovú vrstvu
        const transfer = [];
        const routeBuf = job.routePixels ? job.routePixels.buffer : null;
        const bgBuf = job.bgPixels ? job.bgPixels.buffer : null;
        if (routeBuf) transfer.push(routeBuf);
        if (bgBuf) transfer.push(bgBuf);
        worker.postMessage({
          type: 'run-slit', jobId: Date.now(), W: job.W, H: job.H, scaleF: job.scaleF,
          points: job.points, hasHr: job.hasHr,
          routeBuffer: routeBuf,
          bgBuffer: bgBuf,
          cfg: job.cfg, targetFrac: job.targetFrac
        }, transfer);
      };

      // Poistka keby starší cache-nutý worker neposlal 'ready' do 400 ms
      const readyFallbackTimer = setTimeout(() => {
        if (!posted) postJob();
      }, 400);

      worker.onmessage = (ev) => {
        const d = ev.data;
        if (!d) return;
        if (d.type === 'ready') {
          clearTimeout(readyFallbackTimer);
          postJob();
        } else if (d.type === 'progress') {
          if (onProgress) onProgress(d.pct);
        } else if (d.type === 'done') {
          clearTimeout(readyFallbackTimer);
          clearInterval(checkCancel);
          worker.terminate();
          resolve({
            paintR: d.paintR ? new Float32Array(d.paintR) : null,
            paintG: d.paintG ? new Float32Array(d.paintG) : null,
            paintB: d.paintB ? new Float32Array(d.paintB) : null,
            paintA: d.paintA ? new Float32Array(d.paintA) : null,
            bgPixels: d.bgPixels ? new Uint8ClampedArray(d.bgPixels) : null
          });
        } else if (d.type === 'error') {
          clearTimeout(readyFallbackTimer);
          clearInterval(checkCancel);
          worker.terminate();
          reject(new Error(d.message || 'Worker error'));
        }
      };

      worker.onerror = () => {
        clearTimeout(readyFallbackTimer);
        clearInterval(checkCancel);
        worker.terminate();
        if (!posted) {
          runSlitOnMainThreadAsync(job, onProgress, isCancelled).then(resolve, reject);
        } else {
          reject(new Error('Web Worker zlyhal počas výpočtu (nedostatok pamäte — skúste nižšie DPI).'));
        }
      };
      return;
    }
    runSlitOnMainThreadAsync(job, onProgress, isCancelled).then(resolve, reject);
  });
}

function runSlitOnMainThreadAsync(job, onProgress, isCancelled) {
  return new Promise((resolve, reject) => {
    const brush = registry.getBrush(job.cfg.brushId) || registry.getBrush('impasto');
    const scanner = registry.getScanner(job.cfg.scannerId) || registry.getScanner('angled-linear');
    const sim = createSlitSimulation({
      W: job.W, H: job.H, scaleF: job.scaleF, points: job.points, hasHr: job.hasHr,
      routePixels: job.routePixels ? new Uint8ClampedArray(job.routePixels) : null,
      bgPixels: job.bgPixels ? new Uint8ClampedArray(job.bgPixels) : null,
      cfg: job.cfg, scanner, brush
    });
    const maxCursor = getScannerMaxCursor(sim, scanner);
    const targetCursor = clamp(job.targetFrac ?? 1.0, 0, 1) * maxCursor;
    const isUnidir = job.cfg.scannerId === 'angled-linear' && job.cfg.scannerParams?.directionMode === 'unidirectional';
    const stepSize = isUnidir ? 4 * job.scaleF : 2.5;

    function chunk() {
      if (isCancelled && isCancelled()) { reject(new Error('CANCELLED')); return; }
      const t0 = performance.now();
      while (sim.cursor < targetCursor - 0.01 && !sim.isFinished && performance.now() - t0 < 24) {
        stepSlitSimulation(sim, Math.min(stepSize, targetCursor - sim.cursor));
      }
      if (onProgress) onProgress(Math.min(99, Math.round((sim.cursor / Math.max(1, targetCursor)) * 100)));
      if (sim.cursor < targetCursor - 0.01 && !sim.isFinished) requestAnimationFrame(chunk);
      else resolve({ paintR: sim.paintR, paintG: sim.paintG, paintB: sim.paintB, paintA: sim.paintA, bgPixels: sim.bgPixels });
    }
    requestAnimationFrame(chunk);
  });
}

export function triggerCanvasDownload(canvas, filename, releaseAfter = true) {
  return new Promise((resolve, reject) => {
    if (canvas.toBlob) {
      canvas.toBlob(blob => {
        if (releaseAfter) releaseCanvas(canvas);
        if (!blob) {
          reject(new Error('Prehliadač nedokázal zakódovať PNG v tomto rozlíšení (skúste 150 alebo 200 DPI).'));
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a'); a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        resolve();
      }, 'image/png');
    } else {
      const a = document.createElement('a'); a.href = canvas.toDataURL('image/png'); a.download = filename; a.click();
      if (releaseAfter) releaseCanvas(canvas);
      resolve();
    }
  });
}

export class Compositor {
  constructor(gpxStore, layerStack) {
    this.gpxStore = gpxStore;
    this.layerStack = layerStack;
    this.W = 848;
    this.H = 1200;
    this.scaleF = 1;
    this.aspectKey = 'b1-portrait';

    /** Per-layer perzistentné úložisko pre vrstvy typu `slit` (Map<layerId, SlitEntry>) */
    this.slitStore = new Map();
    /** Cache pre statické vrstvy (`paper`, `image`, `terrain`) */
    this.paperCache = new Map();
    this.imageLayerCache = new Map();
    this.terrainCacheByLayer = new Map();
    this.bleedCache = new Map();
    this.powderCache = new Map();
    this.lastPowderMeta = null;
    this.shapesCache = new Map();
    this.lastShapesMeta = null;
    this.matrixCache = new Map();
    this.lastMatrixMeta = null;
    this.opticCache = new Map();
    this.opticOverscanCache = new Map();
    this.opticOverscanPending = new Map();
    this.onOpticOverscanReady = null;
    this.lastTerrainSolar = null;
    this.showReticle = true;
    this.isPickingGazeTarget = false;
    this.isPlacingOptic = false;
  }

  /** Stabilný spodný okraj podľa existencie pätky (vypnutie oka neposunie vektor voči maľbe) */
  hasFooterMargin() {
    return this.layerStack.getAll().some(l => l.type === 'footer');
  }

  isDarkPaper() {
    return isDarkColor(hexToRgb(this.layerStack.getPaperLayer()?.params?.color || '#f3efe6'));
  }

  /** Aktualizuje cieľové rozmery podľa zvoleného formátu */
  setAspect(aspectKey) {
    const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
    const changed = (aspectKey !== this.aspectKey || this.W !== asp.w || this.H !== asp.h);
    this.aspectKey = aspectKey;
    this.W = asp.w;
    this.H = asp.h;
    this.scaleF = 1;
    if (changed) {
      this.invalidateAll();
    }
    return changed;
  }

  /** Vymaže všetky cache (pri zmene formátu, globálneho GPX orezu alebo transformácie) */
  invalidateAll() {
    this.slitStore.clear();
    this.paperCache.clear();
    this.imageLayerCache.clear();
    this.terrainCacheByLayer.clear();
    this.bleedCache.clear();
    this.powderCache.clear();
    this.shapesCache.clear();
    this.matrixCache.clear();
    this.opticCache.clear();
    for (const ov of this.opticOverscanCache.values()) releaseCanvas(ov.canvas);
    this.opticOverscanCache.clear();
    this.opticOverscanPending.clear();
  }

  /** Vymaže cache jednej konkrétnej vrstvy (ostatné vrstvy zostanú nedotknuté) */
  invalidateLayer(layerId) {
    this.slitStore.delete(layerId);
    this.paperCache.delete(layerId);
    this.imageLayerCache.delete(layerId);
    this.terrainCacheByLayer.delete(layerId);
    this.bleedCache.delete(layerId);
    this.powderCache.delete(layerId);
    this.shapesCache.delete(layerId);
    this.matrixCache.delete(layerId);
    this.opticCache.delete(layerId);
    const ovDel = this.opticOverscanCache.get(layerId); if (ovDel) { releaseCanvas(ovDel.canvas); this.opticOverscanCache.delete(layerId); }
  }

  /** Odstráni záznamy vrstiev, ktoré už v zásobníku neexistujú */
  pruneCaches() {
    const valid = new Set(this.layerStack.getAll().map(l => l.id));
    for (const id of this.slitStore.keys()) if (!valid.has(id)) this.slitStore.delete(id);
    for (const id of this.paperCache.keys()) if (!valid.has(id)) this.paperCache.delete(id);
    for (const id of this.imageLayerCache.keys()) if (!valid.has(id)) this.imageLayerCache.delete(id);
    for (const id of this.terrainCacheByLayer.keys()) if (!valid.has(id)) this.terrainCacheByLayer.delete(id);
    for (const id of this.bleedCache.keys()) if (!valid.has(id)) this.bleedCache.delete(id);
    for (const id of this.powderCache.keys()) if (!valid.has(id)) this.powderCache.delete(id);
    for (const id of this.shapesCache.keys()) if (!valid.has(id)) this.shapesCache.delete(id);
    for (const id of this.matrixCache.keys()) if (!valid.has(id)) this.matrixCache.delete(id);
    for (const id of this.opticCache.keys()) if (!valid.has(id)) this.opticCache.delete(id);
    for (const [id, ov] of this.opticOverscanCache.entries()) if (!valid.has(id)) { releaseCanvas(ov.canvas); this.opticOverscanCache.delete(id); }
  }

  /** Vráti uložený stav renderu (progress) všetkých vrstiev Štrbina pre JSON zálohu v4 */
  getSlitRenderStates() {
    const out = {};
    for (const layer of this.layerStack.getAll()) {
      if (layer.type !== 'slit') continue;
      const e = this.slitStore.get(layer.id);
      if (e && e.hasRendered) {
        out[layer.id] = {
          progress: clamp(e.progress ?? 0, 0, 1),
          wasRendered: true,
          isLiveSlice: !!e.isLiveSlice
        };
      }
    }
    return out;
  }

  /** Vráti záznam štrbiny pre dané ID vrstvy */
  getSlitEntry(layerId) {
    return layerId ? (this.slitStore.get(layerId) || null) : null;
  }

  /** Vráti záznam aktuálne aktívnej (vybranej alebo prvej) vrstvy Štrbina */
  getActiveSlitEntry() {
    const primary = this.layerStack.getPrimarySlitLayer();
    return primary ? this.getSlitEntry(primary.id) : null;
  }

  /** Skopíruje vyrenderované bufry pri duplikovaní vrstvy Štrbina */
  cloneSlitEntry(srcId, dstId) {
    const src = this.slitStore.get(srcId);
    if (!src) return;

    const cloneCanvas = (c) => {
      if (!c) return null;
      const out = document.createElement('canvas');
      out.width = c.width; out.height = c.height;
      out.getContext('2d').drawImage(c, 0, 0);
      return out;
    };

    const dstLayer = this.layerStack.getById(dstId);
    if (src.isGaze) {
      this.slitStore.set(dstId, {
        layerId: dstId,
        isGaze: true,
        sim: null,
        points: src.points,
        underlayCanvas: cloneCanvas(src.underlayCanvas),
        routeCanvas: cloneCanvas(src.routeCanvas),
        paintCanvas: cloneCanvas(src.paintCanvas),
        paintImgData: null,
        bgCanvas: null,
        bgImgData: null,
        target: src.target ? { ...src.target } : null,
        lastPoint: src.lastPoint || null,
        hasUnderlayCapture: false,
        hasRendered: src.hasRendered,
        isLiveSlice: src.isLiveSlice,
        progress: src.progress,
        isFinished: src.isFinished
      });
      return;
    }

    const s = src.sim;
    const clonedSim = {
      ...s,
      cfg: dstLayer ? dstLayer.params : s.cfg,
      paintR: new Float32Array(s.paintR),
      paintG: new Float32Array(s.paintG),
      paintB: new Float32Array(s.paintB),
      paintA: new Float32Array(s.paintA),
      routePixels: s.routePixels ? new Uint8ClampedArray(s.routePixels) : null,
      bgPixels: s.bgPixels ? new Uint8ClampedArray(s.bgPixels) : null,
      bgSourcePixels: s.bgSourcePixels ? new Uint8ClampedArray(s.bgSourcePixels) : null,
      wetMap: s.wetMap ? new Float32Array(s.wetMap) : null,
      bladeR: new Float32Array(s.bladeR), bladeG: new Float32Array(s.bladeG),
      bladeB: new Float32Array(s.bladeB), bladeA: new Float32Array(s.bladeA),
      bladeTempR: new Float32Array(s.bladeTempR), bladeTempG: new Float32Array(s.bladeTempG),
      bladeTempB: new Float32Array(s.bladeTempB), bladeTempA: new Float32Array(s.bladeTempA),
      bgBladeR: new Float32Array(s.bgBladeR), bgBladeG: new Float32Array(s.bgBladeG),
      bgBladeB: new Float32Array(s.bgBladeB), bgBladeA: new Float32Array(s.bgBladeA),
      bladeBristle: new Float32Array(s.bladeBristle),
      bladeEdgeMask: new Float32Array(s.bladeEdgeMask)
    };

    this.slitStore.set(dstId, {
      layerId: dstId,
      sim: clonedSim,
      routeCanvas: cloneCanvas(src.routeCanvas),
      paintCanvas: cloneCanvas(src.paintCanvas),
      paintImgData: null,
      bgCanvas: cloneCanvas(src.bgCanvas),
      bgImgData: null,
      hasUnderlayCapture: src.hasUnderlayCapture,
      hasRendered: src.hasRendered,
      isLiveSlice: src.isLiveSlice,
      progress: src.progress
    });
  }

  /** Synchronizuje Float32 / RGBA bufry simulácie do jej uložených plátien */
  syncSlitCanvases(entry) {
    if (!entry || !entry.sim) return;
    const sim = entry.sim;
    const { canvas, imgData } = paintBuffersToCanvas(
      sim.paintR, sim.paintG, sim.paintB, sim.paintA,
      sim.W, sim.H, entry.paintCanvas, entry.paintImgData
    );
    entry.paintCanvas = canvas;
    entry.paintImgData = imgData;

    if (entry.hasUnderlayCapture && sim.bgPixels) {
      if (!entry.bgCanvas || entry.bgCanvas.width !== sim.W || entry.bgCanvas.height !== sim.H) {
        entry.bgCanvas = document.createElement('canvas');
        entry.bgCanvas.width = sim.W;
        entry.bgCanvas.height = sim.H;
      }
      const bctx = entry.bgCanvas.getContext('2d');
      if (!entry.bgImgData || entry.bgImgData.width !== sim.W || entry.bgImgData.height !== sim.H) {
        entry.bgImgData = bctx.createImageData(sim.W, sim.H);
      }
      entry.bgImgData.data.set(sim.bgPixels);
      bctx.putImageData(entry.bgImgData, 0, 0);
    }

    const maxC = getScannerMaxCursor(sim, sim.scanner);
    entry.progress = maxC > 0 ? clamp(sim.cursor / maxC, 0, 1) : 0;
    entry.hasRendered = (sim.cursor > 0.001 || sim.isFinished);
  }

  /** Zabezpečí, že všetky viditeľné statické vrstvy (`paper`, `image`, `terrain`) majú čerstvú cache */
  async ensureStaticCaches(onStatus = null) {
    this.pruneCaches();
    const layers = this.layerStack.getAll();
    const showFooter = this.hasFooterMargin();

    for (const layer of layers) {
      if (!layer.visible) continue;

      if (layer.type === 'paper') {
        const key = `${this.W}x${this.H}|${layer.params?.color}|${layer.params?.paperGrain}`;
        const cached = this.paperCache.get(layer.id);
        if (!cached || cached.key !== key) {
          const cvs = document.createElement('canvas');
          cvs.width = this.W; cvs.height = this.H;
          drawPaperLayer(cvs.getContext('2d'), this.W, this.H, layer);
          this.paperCache.set(layer.id, { key, canvas: cvs });
        }
      } else if (layer.type === 'image') {
        if (!layer.params?.dataUrl) {
          this.imageLayerCache.delete(layer.id);
          continue;
        }
        const key = `${this.W}x${this.H}|${layer.params.fit}|${layer.params.dataUrl.length}|${layer.params.name}`;
        const cached = this.imageLayerCache.get(layer.id);
        if (!cached || cached.key !== key) {
          try {
            const img = await loadImageElement(layer.params.dataUrl);
            const cvs = drawImageLayerToCanvas(img, this.W, this.H, layer.params.fit || 'cover');
            this.imageLayerCache.set(layer.id, { key, canvas: cvs });
          } catch (_err) {
            this.imageLayerCache.delete(layer.id);
          }
        }
      } else if (layer.type === 'terrain') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { geo } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        if (!geo) continue;
        const pKey = JSON.stringify(layer.params || {});
        const geoKey = `${this.W}x${this.H}|${geo.bounds.minLat.toFixed(5)}|${geo.bounds.minLon.toFixed(5)}|${geo.rotationDeg}|${pKey}`;
        const cached = this.terrainCacheByLayer.get(layer.id);
        if (!cached || cached.key !== geoKey) {
          try {
            if (onStatus) onStatus('Načítavam AWS Terrarium DEM...');
            const res = await renderTerrainLayerToCanvas(layer, track, geo, this.W, this.H, this.scaleF, false);
            this.lastTerrainSolar = res.solar;
            this.terrainCacheByLayer.set(layer.id, { key: geoKey, ...res });
            if (onStatus) onStatus(null);
          } catch (_err) {
            if (onStatus) onStatus('DEM nedostupné (offline)');
          }
        }
      } else if (layer.type === 'bleed') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        const key = `${this.W}x${this.H}|${track?.id}|${track?.cropStartM}|${track?.cropEndM}|${track?.curveSmooth}|${JSON.stringify(this.gpxStore.transform)}|${JSON.stringify(layer.params || {})}`;
        const cached = this.bleedCache.get(layer.id);
        if (!cached || cached.key !== key) {
          if (onStatus) onStatus('Počítam vodné rozpitie...');
          const cvs = renderBleedLayerToCanvas(layer, points, this.W, this.H, this.scaleF, false);
          this.bleedCache.set(layer.id, { key, canvas: cvs });
          if (onStatus) onStatus(null);
        }
      } else if (layer.type === 'powder') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { points, geo } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        if (!geo) continue;
        const key = `${this.W}x${this.H}|${track?.id}|${track?.cropStartM}|${track?.cropEndM}|${track?.curveSmooth}|${geo.bounds.minLat.toFixed(5)}|${geo.bounds.minLon.toFixed(5)}|${geo.rotationDeg}|${JSON.stringify(layer.params || {})}`;
        const cached = this.powderCache.get(layer.id);
        if (!cached || cached.key !== key) {
          if (onStatus) onStatus('Sypem prach na GPS reliéf...');
          const res = await renderPowderLayerToCanvas(layer, points, geo, this.W, this.H, this.scaleF, false);
          this.lastPowderMeta = res;
          this.powderCache.set(layer.id, { key, ...res });
          if (onStatus) onStatus(null);
        }
      } else if (layer.type === 'shapes') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        const key = `${this.W}x${this.H}|${track?.id}|${track?.cropStartM}|${track?.cropEndM}|${track?.curveSmooth}|${JSON.stringify(this.gpxStore.transform)}|${JSON.stringify(layer.params || {})}`;
        const cached = this.shapesCache.get(layer.id);
        if (!cached || cached.key !== key) {
          if (onStatus) onStatus('Generujem tvary po GPX trase...');
          const res = renderShapesLayerToCanvas(layer, points, this.W, this.H, this.scaleF);
          this.lastShapesMeta = res;
          this.shapesCache.set(layer.id, { key, ...res });
          if (onStatus) onStatus(null);
        }
      } else if (layer.type === 'matrix') {
        const track = this.gpxStore.getById(layer.params?.trackId) || this.gpxStore.getActive();
        const key = `${this.W}x${this.H}|${showFooter ? 1 : 0}|${track?.id}|${track?.cropStartM}|${track?.cropEndM}|${track?.curveSmooth}|${JSON.stringify(layer.params || {})}`;
        const cached = this.matrixCache.get(layer.id);
        if (!cached || cached.key !== key) {
          if (onStatus) onStatus('Generujem štvorčekovú maticu GPX...');
          const res = renderMatrixLayerToCanvas(layer, track, this.W, this.H, showFooter, cached?.canvas || null);
          this.lastMatrixMeta = res;
          this.matrixCache.set(layer.id, { key, ...res });
          if (onStatus) onStatus(null);
        }
      }
    }
  }

  /** Rýchly 60fps re-render matice bez alokácie nového plátna (pre animáciu posuvného okna) */
  updateMatrixLayerFast(layerId) {
    const layer = this.layerStack.getById(layerId);
    if (!layer || layer.type !== 'matrix') return null;
    const showFooter = this.hasFooterMargin();
    const track = this.gpxStore.getById(layer.params?.trackId) || this.gpxStore.getActive();
    const cached = this.matrixCache.get(layer.id);
    const key = `${this.W}x${this.H}|${showFooter ? 1 : 0}|${track?.id}|${track?.cropStartM}|${track?.cropEndM}|${track?.curveSmooth}|${JSON.stringify(layer.params || {})}`;
    const res = renderMatrixLayerToCanvas(layer, track, this.W, this.H, showFooter, cached?.canvas || null);
    this.lastMatrixMeta = res;
    this.matrixCache.set(layer.id, { key, ...res });
    return res;
  }

  /**
   * Zachytí reálny zložený podklad pod danou vrstvou Štrbina VRÁTANE papiera,
   * aby režimy prelínania (screen, lighten, multiply, overlay...) presne zachovali farbu pozadia.
   * Ak pod štrbinou leží iba samotný papier bez ďalších vrstiev, vráti `null` (rýchla cesta).
   */
  _captureUnderlayForSlit(slitLayerId, includePaperGrain = true) {
    const layers = this.layerStack.getAll();
    const idx = layers.findIndex(l => l.id === slitLayerId);
    if (idx <= 0) return null;

    let hasNonPaper = false;
    for (let i = 0; i < idx; i++) {
      const l = layers[i];
      if (!l.visible) continue;
      if (l.type === 'image' && this.imageLayerCache.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'terrain' && this.terrainCacheByLayer.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'bleed' && this.bleedCache.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'powder' && this.powderCache.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'shapes' && this.shapesCache.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'matrix' && this.matrixCache.has(l.id)) { hasNonPaper = true; break; }
      if (l.type === 'optic') { hasNonPaper = true; break; }
      if (l.type === 'slit' && this.slitStore.get(l.id)?.hasRendered) { hasNonPaper = true; break; }
      if (l.type === 'vector') { hasNonPaper = true; break; }
      if (includePaperGrain && l.type === 'paper' && (l.params?.paperGrain ?? 0) > 2) { hasNonPaper = true; break; }
    }
    if (!hasNonPaper) return null;

    // Ak už nižšia Štrbina pri 100 % krytí zapečie celý podklad pod sebou, začneme priamo od nej
    let subSmearIdx = -1;
    let subSmearOp = 0;
    for (let i = idx - 1; i >= 0; i--) {
      const l = layers[i];
      if (!l.visible || l.type !== 'slit') continue;
      const e = this.slitStore.get(l.id);
      if (l.params.affectUnderlay !== false && e && e.hasRendered && e.hasUnderlayCapture && e.bgCanvas) {
        subSmearIdx = i;
        subSmearOp = clamp((l.opacity ?? 100) / 100, 0, 1);
        break;
      }
    }
    const startIdx = (subSmearIdx >= 0 && subSmearOp >= 0.995) ? subSmearIdx : 0;

    const cvs = document.createElement('canvas');
    cvs.width = this.W; cvs.height = this.H;
    const ctx = cvs.getContext('2d', { willReadFrequently: true });
    const showFooter = this.hasFooterMargin();
    const darkBg = this.isDarkPaper();

    for (let i = startIdx; i < idx; i++) {
      const l = layers[i];
      if (!l.visible) continue;
      const op = clamp((l.opacity ?? 100) / 100, 0, 1);
      const blend = l.blendMode || 'source-over';

      if (l.type === 'paper') {
        if (includePaperGrain) {
          const pCvs = this.paperCache.get(l.id)?.canvas;
          if (pCvs) {
            ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(pCvs, 0, 0); ctx.restore();
          }
        } else {
          ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; drawPaperFlatColor(ctx, this.W, this.H, l); ctx.restore();
        }
      } else if (l.type === 'image') {
        const c = this.imageLayerCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0); ctx.restore(); }
      } else if (l.type === 'terrain') {
        const c = this.terrainCacheByLayer.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'bleed') {
        const c = this.bleedCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'powder') {
        const c = this.powderCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'shapes') {
        const c = this.shapesCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'matrix') {
        const c = this.matrixCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'optic') {
        const res = renderOpticLayerToCanvas(l, cvs, this.W, this.H, this.scaleF, null);
        ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(res.canvas, 0, 0, this.W, this.H); ctx.restore();
        releaseCanvas(res.canvas);
      } else if (l.type === 'slit') {
        const e = this.slitStore.get(l.id);
        if (e && e.hasRendered) {
          if (l.params.affectUnderlay !== false && e.hasUnderlayCapture && e.bgCanvas) {
            ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = 'source-over'; ctx.drawImage(e.bgCanvas, 0, 0); ctx.restore();
          }
          if ((e.isGaze || l.params.drawRoute !== false) && e.paintCanvas) {
            ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(e.paintCanvas, 0, 0); ctx.restore();
          }
        }
      } else if (l.type === 'vector') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        drawVectorLayer(ctx, this.W, this.H, points, l, darkBg);
      }
    }

    const pixels = new Uint8ClampedArray(ctx.getImageData(0, 0, this.W, this.H).data);
    releaseCanvas(cvs);
    return pixels;
  }

  /** Zachytí vizuálny podklad pod vrstvou ako plátno pre Slit-Wedge rezanie v Zornom kuželi */
  _captureUnderlayCanvasForGaze(layerId) {
    const layers = this.layerStack.getAll();
    const idx = layers.findIndex(l => l.id === layerId);
    if (idx <= 0) return null;

    let hasVisibleUnder = false;
    for (let i = 0; i < idx; i++) {
      const l = layers[i];
      if (!l.visible) continue;
      if ((l.type === 'image' && this.imageLayerCache.has(l.id)) ||
          (l.type === 'terrain' && this.terrainCacheByLayer.has(l.id)) ||
          (l.type === 'bleed' && this.bleedCache.has(l.id)) ||
          (l.type === 'powder' && this.powderCache.has(l.id)) ||
          (l.type === 'shapes' && this.shapesCache.has(l.id)) ||
          (l.type === 'matrix' && this.matrixCache.has(l.id)) ||
          (l.type === 'optic') ||
          (l.type === 'slit' && this.slitStore.get(l.id)?.hasRendered)) {
        hasVisibleUnder = true;
        break;
      }
    }
    if (!hasVisibleUnder) return null;

    const cvs = document.createElement('canvas');
    cvs.width = this.W; cvs.height = this.H;
    const ctx = cvs.getContext('2d');
    for (let i = 0; i < idx; i++) {
      const l = layers[i];
      if (!l.visible) continue;
      const op = clamp((l.opacity ?? 100) / 100, 0, 1);
      const blend = l.blendMode || 'source-over';
      if (l.type === 'paper') {
        const c = this.paperCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0); ctx.restore(); }
      } else if (l.type === 'image') {
        const c = this.imageLayerCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0); ctx.restore(); }
      } else if (l.type === 'terrain') {
        const c = this.terrainCacheByLayer.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'bleed') {
        const c = this.bleedCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'powder') {
        const c = this.powderCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'shapes') {
        const c = this.shapesCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'matrix') {
        const c = this.matrixCache.get(l.id)?.canvas;
        if (c) { ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(c, 0, 0, this.W, this.H); ctx.restore(); }
      } else if (l.type === 'optic') {
        const res = renderOpticLayerToCanvas(l, cvs, this.W, this.H, this.scaleF, null);
        ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(res.canvas, 0, 0, this.W, this.H); ctx.restore();
        releaseCanvas(res.canvas);
      } else if (l.type === 'slit') {
        const e = this.slitStore.get(l.id);
        if (e && e.hasRendered) {
          if (l.params.affectUnderlay !== false && e.bgCanvas) {
            ctx.save(); ctx.globalAlpha = op; ctx.drawImage(e.bgCanvas, 0, 0); ctx.restore();
          }
          if (e.paintCanvas) {
            ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(e.paintCanvas, 0, 0); ctx.restore();
          }
        }
      }
    }
    return cvs;
  }

  /** Prekreslí existujúci záznam Zorného kužeľa do zadaného priebehu `progressFrac` (0..1) */
  renderGazeEntry(entry, progressFrac = 1.0, isLiveSlice = false) {
    if (!entry || !entry.isGaze) return;
    const layer = this.layerStack.getById(entry.layerId);
    if (!layer) return;
    const frac = clamp(progressFrac, 0, 1);
    const res = renderGazeLayerToCanvas(layer, entry.points, this.W, this.H, this.scaleF, {
      progressFrac: frac,
      underlayCanvas: entry.underlayCanvas,
      reuseCanvas: entry.paintCanvas
    });
    entry.paintCanvas = res.canvas;
    entry.target = res.target;
    entry.lastPoint = res.lastPoint;
    entry.progress = frac;
    entry.hasRendered = frac > 0.001;
    entry.isFinished = frac >= 0.999;
    entry.isLiveSlice = !!isLiveSlice;
  }

  /**
   * Inicializuje alebo resetuje simuláciu pre JEDNU konkrétnu vrstvu Štrbina / Zorný kužeľ.
   * Ostatné vrstvy Štrbina zostávajú 100 % zachované vo svojej pamäti!
   */
  async initSlitLayer(layerId, { forceReset = false, onStatus = null } = {}) {
    await this.ensureStaticCaches(onStatus);
    const layer = this.layerStack.getById(layerId);
    if (!layer || layer.type !== 'slit') return null;

    const wantGaze = layer.params?.slitMode === 'gaze';
    const existing = this.slitStore.get(layerId);
    if (existing && !forceReset && !!existing.isGaze === wantGaze) {
      const ew = existing.isGaze ? (existing.paintCanvas?.width || this.W) : existing.sim.W;
      const eh = existing.isGaze ? (existing.paintCanvas?.height || this.H) : existing.sim.H;
      if (ew === this.W && eh === this.H) return existing;
    }

    if (wantGaze) {
      const showFooter = this.hasFooterMargin();
      const track = this.gpxStore.getById(layer.params?.trackId);
      const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
      const target = resolveGazeTarget(points, this.W, this.H, layer.params?.gazeParams);
      const underlayCanvas = (layer.params?.gazeParams?.textureMode === 'slit-wedge')
        ? this._captureUnderlayCanvasForGaze(layerId)
        : null;

      const entry = {
        layerId,
        isGaze: true,
        sim: null,
        points,
        underlayCanvas,
        routeCanvas: null,
        paintCanvas: null,
        paintImgData: null,
        bgCanvas: null,
        bgImgData: null,
        target,
        lastPoint: points?.[0] || null,
        hasUnderlayCapture: false,
        hasRendered: false,
        isLiveSlice: false,
        progress: 0,
        isFinished: false
      };
      this.slitStore.set(layerId, entry);
      return entry;
    }

    const showFooter = this.hasFooterMargin();
    const track = this.gpxStore.getById(layer.params?.trackId);
    const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
    const { canvas: routeCanvas, pixels: routePixels } = rasterizeRouteForSlit(points, this.W, this.H, this.scaleF, layer.params);

    const brush = registry.getBrush(layer.params.brushId) || registry.getBrush('impasto');
    const brushSmearsBg = brush?.supportsUnderlaySmear !== false;
    const includePaperGrain = !!brush?.needsBgSource;
    const bgPixels = (layer.params.affectUnderlay !== false && brushSmearsBg)
      ? this._captureUnderlayForSlit(layerId, includePaperGrain)
      : null;
    const scanner = registry.getScanner(layer.params.scannerId) || registry.getScanner('angled-linear');

    const sim = createSlitSimulation({
      W: this.W, H: this.H, scaleF: this.scaleF,
      points, hasHr: track ? track.hasHr : false,
      routePixels, bgPixels, cfg: layer.params, scanner, brush
    });

    const entry = {
      layerId,
      sim,
      routeCanvas,
      paintCanvas: null,
      paintImgData: null,
      bgCanvas: null,
      bgImgData: null,
      hasUnderlayCapture: !!bgPixels,
      hasRendered: false,
      isLiveSlice: false,
      progress: 0
    };

    this.slitStore.set(layerId, entry);
    return entry;
  }

  /** Zabezpečí inicializáciu všetkých vrstiev Štrbina bez prepisovania už vyrenderovaných */
  async ensureAllLayersReady(onStatus = null) {
    await this.ensureStaticCaches(onStatus);
    for (const layer of this.layerStack.getAll()) {
      if (layer.type === 'slit' && !this.slitStore.has(layer.id)) {
        await this.initSlitLayer(layer.id, { forceReset: false });
      }
    }
  }


  /**
   * Procedurálne doráta generované vrstvy (GPS Reliéf + dithering + vrstevnice, Prach DEM,
   * Papier & zrno, Rozpitie, Tvary, Vektor aj orezané okraje fotiek) MIMO rozmerov plátna,
   * aby magnetické pritiahnutie Optického kužeľa neťahalo prázdny okraj.
   */
  async _buildOpticOverscanUnderlay(opticLayerIndex, baseCanvas, baseW, baseH, scaleF, srcBounds, isExport = false) {
    const maxPad = Math.round(Math.max(baseW, baseH) * (isExport ? 0.52 : 0.60));
    const quant = isExport ? 16 : 160;
    const roundPad = (v) => v <= 2 ? 0 : Math.min(maxPad, Math.ceil(v / quant) * quant);

    const padL = roundPad(srcBounds.padLeft);
    const padT = roundPad(srcBounds.padTop);
    const padR = roundPad(srcBounds.padRight);
    const padB = roundPad(srcBounds.padBottom);

    if (padL === 0 && padT === 0 && padR === 0 && padB === 0) return null;

    const ox = -padL;
    const oy = -padT;
    const extW = baseW + padL + padR;
    const extH = baseH + padT + padB;

    const extCanvas = document.createElement('canvas');
    extCanvas.width = extW;
    extCanvas.height = extH;
    const extCtx = extCanvas.getContext('2d', { willReadFrequently: true });

    const layers = this.layerStack.getAll();
    const showFooter = this.hasFooterMargin();
    const darkBg = this.isDarkPaper();

    const makeExtendedGeo = (geo) => {
      if (!geo || !geo.canvasToLatLon) return null;
      const toLatLon = (ex, ey) => geo.canvasToLatLon(ex + ox, ey + oy);
      const corners = [toLatLon(0, 0), toLatLon(extW, 0), toLatLon(0, extH), toLatLon(extW, extH)];
      return {
        W: extW,
        H: extH,
        metersPerPx: geo.metersPerPx,
        rotationDeg: geo.rotationDeg,
        origin: geo.origin,
        bounds: {
          minLat: Math.min(...corners.map(c => c.lat)),
          maxLat: Math.max(...corners.map(c => c.lat)),
          minLon: Math.min(...corners.map(c => c.lon)),
          maxLon: Math.max(...corners.map(c => c.lon))
        },
        canvasToLatLon: toLatLon
      };
    };

    const shiftPoints = (pts) => pts ? pts.map(pt => ({ ...pt, cx: pt.cx - ox, cy: pt.cy - oy })) : pts;

    // 1. Vykreslíme všetky procedurálne (aj orezané fotografické) vrstvy pod Optickým kužeľom na rozšírené plátno
    for (let i = 0; i < opticLayerIndex; i++) {
      const l = layers[i];
      if (!l || !l.visible) continue;
      const op = clamp((l.opacity ?? 100) / 100, 0, 1);
      const blend = l.blendMode || 'source-over';

      if (l.type === 'paper') {
        const tmp = document.createElement('canvas');
        tmp.width = extW; tmp.height = extH;
        drawPaperLayer(tmp.getContext('2d'), extW, extH, l, ox, oy);
        extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(tmp, 0, 0); extCtx.restore();
        releaseCanvas(tmp);
      } else if (l.type === 'image') {
        if (!l.params?.dataUrl) continue;
        const img = await loadImageElement(l.params.dataUrl).catch(() => null);
        if (!img) continue;
        extCtx.save();
        extCtx.globalAlpha = op;
        extCtx.globalCompositeOperation = blend;
        extCtx.translate(-ox, -oy);
        drawImageFitted(extCtx, img, baseW, baseH, l.params.fit || 'cover');
        extCtx.restore();
      } else if (l.type === 'terrain') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { geo } = this.gpxStore.project(track?.id, baseW, baseH, showFooter);
        const extGeo = makeExtendedGeo(geo);
        if (!extGeo) continue;
        const baseGridScale = isExport
          ? Math.min(0.65, 1600 / Math.max(baseW, baseH))
          : Math.min(1.0, 720 / Math.max(baseW, baseH));
        // Zabezpečíme 1:1 veľkosť ditheringu aj fázové zarovnanie Bayer matice cez okraj plagátu
        const cappedGridScale = Math.min(baseGridScale, (isExport ? 2100 : 1050) / Math.max(extW, extH));
        try {
          const res = await renderTerrainLayerToCanvas(l, track, extGeo, extW, extH, scaleF, isExport, {
            gridScaleOverride: cappedGridScale,
            ditherPhaseX: Math.round(ox * cappedGridScale),
            ditherPhaseY: Math.round(oy * cappedGridScale)
          });
          extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(res.canvas, 0, 0, extW, extH); extCtx.restore();
          releaseCanvas(res.canvas);
        } catch (_err) {
          // Offline fallback: necháme aspoň zrkadlený okraj základného plátna
        }
      } else if (l.type === 'powder') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { points, geo } = this.gpxStore.project(track?.id, baseW, baseH, showFooter);
        const extGeo = makeExtendedGeo(geo);
        if (!extGeo) continue;
        const sPts = shiftPoints(points);
        if (isExport) {
          const pCvs = await renderPowderLayerAsync(l, sPts, extGeo, extW, extH, scaleF);
          extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(pCvs, 0, 0); extCtx.restore();
          releaseCanvas(pCvs);
        } else {
          const res = await renderPowderLayerToCanvas(l, sPts, extGeo, extW, extH, scaleF, false);
          extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(res.canvas, 0, 0); extCtx.restore();
          releaseCanvas(res.canvas);
        }
      } else if (l.type === 'bleed') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, baseW, baseH, showFooter);
        const bCvs = renderBleedLayerToCanvas(l, shiftPoints(points), extW, extH, scaleF, isExport);
        extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(bCvs, 0, 0); extCtx.restore();
        releaseCanvas(bCvs);
      } else if (l.type === 'shapes') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, baseW, baseH, showFooter);
        if (isExport) {
          const sCvs = await renderShapesLayerAsync(l, shiftPoints(points), extW, extH, scaleF);
          extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(sCvs, 0, 0); extCtx.restore();
          releaseCanvas(sCvs);
        } else {
          const res = renderShapesLayerToCanvas(l, shiftPoints(points), extW, extH, scaleF);
          extCtx.save(); extCtx.globalAlpha = op; extCtx.globalCompositeOperation = blend; extCtx.drawImage(res.canvas, 0, 0); extCtx.restore();
          releaseCanvas(res.canvas);
        }
      } else if (l.type === 'vector') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, baseW, baseH, showFooter);
        drawVectorLayer(extCtx, extW, extH, shiftPoints(points), l, darkBg);
      }
    }

    // 2. Presný stredný rám plátna prekryjeme 1:1 reálnym zloženým obrazom (zachová aj Štrbiny a Zorné kužele!)
    if (baseCanvas) {
      extCtx.clearRect(-ox, -oy, baseW, baseH);
      extCtx.drawImage(baseCanvas, -ox, -oy);
    }

    return { canvas: extCanvas, ox, oy, W: extW, H: extH };
  }

  /** Asynchrónne dorátanie overscanu na pozadí pre 60fps náhľad bez zasekávania ťahania myšou */
  _requestOpticOverscanPreview(layerId, opticLayerIndex, currentUnderlayCanvas, W, H, scaleF, srcBounds, underSig) {
    const maxPad = Math.round(Math.max(W, H) * 0.60);
    const quant = 160;
    const roundPad = (v) => v <= 2 ? 0 : Math.min(maxPad, Math.ceil(v / quant) * quant);
    const reqKey = `${W}x${H}|${roundPad(srcBounds.padLeft)}:${roundPad(srcBounds.padTop)}:${roundPad(srcBounds.padRight)}:${roundPad(srcBounds.padBottom)}|${underSig}`;

    if (this.opticOverscanPending.get(layerId) === reqKey) return;
    this.opticOverscanPending.set(layerId, reqKey);

    // Zosnímame aktuálny stav podkladu PRED vykreslením samotného Optického kužeľa
    const snap = document.createElement('canvas');
    snap.width = W; snap.height = H;
    snap.getContext('2d').drawImage(currentUnderlayCanvas, 0, 0);

    this._buildOpticOverscanUnderlay(opticLayerIndex, snap, W, H, scaleF, srcBounds, false)
      .then((ov) => {
        releaseCanvas(snap);
        if (this.opticOverscanPending.get(layerId) !== reqKey) {
          if (ov) releaseCanvas(ov.canvas);
          return;
        }
        this.opticOverscanPending.delete(layerId);
        if (!ov) return;
        const prev = this.opticOverscanCache.get(layerId);
        if (prev) releaseCanvas(prev.canvas);
        this.opticOverscanCache.set(layerId, { ...ov, underSig, reqKey });
        this.opticCache.delete(layerId);
        if (typeof this.onOpticOverscanReady === 'function') {
          this.onOpticOverscanReady(layerId);
        }
      })
      .catch(() => {
        releaseCanvas(snap);
        if (this.opticOverscanPending.get(layerId) === reqKey) {
          this.opticOverscanPending.delete(layerId);
        }
      });
  }

  /**
   * Čisté, nedeštruktívne zloženie celého zásobníka vrstiev zhora nadol (60fps).
   * Vypnutá vrstva sa len preskočí; jej uložené plátno v `slitStore` ostáva nedotknuté.
   */
  composeToDisplay(targetCtx, includeReticle = true) {
    const W = this.W, H = this.H;
    const layers = this.layerStack.getAll();
    const primarySlit = this.layerStack.getPrimarySlitLayer();
    const showFooter = this.hasFooterMargin();
    const darkBg = this.isDarkPaper();

    targetCtx.clearRect(0, 0, W, H);

    // Ak najvyššia rozmazávajúca Štrbina má 100 % krytie, jej bgCanvas už obsahuje celý
    // presne zmiešaný podklad (vrátane papiera a blend modes) — môžeme začať priamo od nej.
    let startIdx = 0;
    for (let i = layers.length - 1; i >= 0; i--) {
      const l = layers[i];
      if (!l.visible || l.type !== 'slit') continue;
      const e = this.slitStore.get(l.id);
      const lop = clamp((l.opacity ?? 100) / 100, 0, 1);
      if (lop >= 0.995 && l.params.affectUnderlay !== false && e && e.hasRendered && e.hasUnderlayCapture && e.bgCanvas) {
        startIdx = i;
        break;
      }
    }

    let underSig = `${startIdx}`;
    for (let i = startIdx; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer.visible) continue;

      const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
      const blend = layer.blendMode || 'source-over';
      const layerTag = `${layer.id}:${layer.type}:${layer.opacity}:${blend}`;

      if (layer.type === 'paper') {
        const pCvs = this.paperCache.get(layer.id)?.canvas;
        if (pCvs) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(pCvs, 0, 0);
          targetCtx.restore();
        }
      } else if (layer.type === 'image') {
        const c = this.imageLayerCache.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0);
          targetCtx.restore();
        }
      } else if (layer.type === 'terrain') {
        const c = this.terrainCacheByLayer.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'bleed') {
        const c = this.bleedCache.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'powder') {
        const c = this.powderCache.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'shapes') {
        const c = this.shapesCache.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'matrix') {
        const c = this.matrixCache.get(layer.id)?.canvas;
        if (c) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(c, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'optic') {
        const wantExtend = (layer.params?.edgeMode || 'extend') === 'extend' && layer.params?.effectMode !== 'color-only';
        let underlaySrc = targetCtx.canvas;
        let ovTag = 'base';

        if (wantExtend) {
          const srcBounds = computeOpticSourceBounds(W, H, layer.params, this.scaleF);
          if (srcBounds.needsOverscan) {
            const ov = this.opticOverscanCache.get(layer.id);
            const covers = !!(
              ov && ov.underSig === underSig &&
              ov.ox <= Math.max(-Math.round(Math.max(W, H) * 0.60), srcBounds.x0) &&
              ov.oy <= Math.max(-Math.round(Math.max(W, H) * 0.60), srcBounds.y0) &&
              (ov.ox + ov.W - 1) >= Math.min(W - 1 + Math.round(Math.max(W, H) * 0.60), srcBounds.x1) &&
              (ov.oy + ov.H - 1) >= Math.min(H - 1 + Math.round(Math.max(W, H) * 0.60), srcBounds.y1)
            );
            if (covers) {
              underlaySrc = ov;
              ovTag = ov.reqKey;
            } else {
              if (ov && ov.underSig === underSig) {
                underlaySrc = ov;
                ovTag = ov.reqKey;
              }
              this._requestOpticOverscanPreview(layer.id, i, targetCtx.canvas, W, H, this.scaleF, srcBounds, underSig);
            }
          }
        }

        const opticKey = `${W}x${H}|${underSig}|${ovTag}|${JSON.stringify(layer.params || {})}`;
        let cached = this.opticCache.get(layer.id);
        if (!cached || cached.key !== opticKey) {
          const res = renderOpticLayerToCanvas(layer, underlaySrc, W, H, this.scaleF, cached?.canvas || null);
          cached = { key: opticKey, canvas: res.canvas, geom: res.geom };
          this.opticCache.set(layer.id, cached);
        }
        if (cached?.canvas) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(cached.canvas, 0, 0, W, H);
          targetCtx.restore();
        }
      } else if (layer.type === 'slit') {
        const entry = this.slitStore.get(layer.id);
        if (!entry) continue;

        if (!entry.hasRendered) {
          if (includeReticle && primarySlit && layer.id === primarySlit.id &&
              entry.routeCanvas && layer.params.drawRoute !== false) {
            targetCtx.save();
            targetCtx.globalAlpha = 0.85 * op;
            targetCtx.drawImage(entry.routeCanvas, 0, 0);
            targetCtx.restore();
          }
          continue;
        }

        if (layer.params.affectUnderlay !== false && entry.hasUnderlayCapture && entry.bgCanvas) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = 'source-over';
          targetCtx.drawImage(entry.bgCanvas, 0, 0);
          targetCtx.restore();
        }

        if ((entry.isGaze || layer.params.drawRoute !== false) && entry.paintCanvas) {
          targetCtx.save();
          targetCtx.globalAlpha = op;
          targetCtx.globalCompositeOperation = blend;
          targetCtx.drawImage(entry.paintCanvas, 0, 0);
          targetCtx.restore();
        }
      } else if (layer.type === 'vector') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, W, H, showFooter);
        drawVectorLayer(targetCtx, W, H, points, layer, darkBg);
      } else if (layer.type === 'footer') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        drawFooterLayer(targetCtx, W, H, track, this.gpxStore.transform, primarySlit, layer, darkBg);
      }

      // Krátky podpis vrstvy pre automatickú invalidáciu Optického kužeľa nad ňou
      let extraSig = '';
      if (layer.type === 'paper') extraSig = this.paperCache.get(layer.id)?.key || '';
      else if (layer.type === 'image') extraSig = this.imageLayerCache.get(layer.id)?.key || '';
      else if (layer.type === 'terrain') extraSig = this.terrainCacheByLayer.get(layer.id)?.key || '';
      else if (layer.type === 'bleed') extraSig = this.bleedCache.get(layer.id)?.key || '';
      else if (layer.type === 'powder') extraSig = this.powderCache.get(layer.id)?.key || '';
      else if (layer.type === 'shapes') extraSig = this.shapesCache.get(layer.id)?.key || '';
      else if (layer.type === 'matrix') extraSig = this.matrixCache.get(layer.id)?.key || '';
      else if (layer.type === 'optic') extraSig = this.opticCache.get(layer.id)?.key?.slice(-24) || '';
      else if (layer.type === 'slit') {
        const se = this.slitStore.get(layer.id);
        extraSig = se ? `${se.hasRendered ? 1 : 0}:${(se.progress || 0).toFixed(3)}:${se.isLiveSlice ? 1 : 0}:${layer.params?.affectUnderlay !== false ? 1 : 0}:${layer.params?.drawRoute !== false ? 1 : 0}` : '0';
      } else if (layer.type === 'vector') extraSig = JSON.stringify(layer.params || {});
      underSig += `|${layerTag}:${extraSig}`;
    }

    // Živá línia štrbiny alebo zameriavač cieľa T pre Zorný kužeľ (len v náhľade)
    if (includeReticle && primarySlit && primarySlit.visible) {
      const entry = this.slitStore.get(primarySlit.id);
      if (entry?.isGaze && (this.showReticle || this.isPickingGazeTarget)) {
        if (isGazeTargetUsed(primarySlit.params?.gazeParams)) {
          const tgt = entry.target || resolveGazeTarget(entry.points, W, H, primarySlit.params?.gazeParams);
          const activePt = (!entry.isFinished && entry.hasRendered) ? entry.lastPoint : null;
          drawGazeTargetReticle(targetCtx, W, H, tgt, this.isPickingGazeTarget, activePt);
        }
      } else if (this.showReticle && entry?.sim) {
        drawReticle(targetCtx, W, H, entry.sim.prevBlade, entry.sim.isReversed, entry.sim.isFinished);
      }
    }

    // Interaktívny zameriavač (OKO + SMER) pre vybraný Optický kužeľ (len v náhľade, nikdy v exporte)
    const selectedLayer = this.layerStack.getSelected();
    if (includeReticle && selectedLayer && selectedLayer.type === 'optic' && selectedLayer.visible &&
        (this.showReticle || this.isPlacingOptic)) {
      drawOpticReticle(targetCtx, W, H, selectedLayer.params, this.isPlacingOptic);
    }
  }

  /**
   * Kompletný vysoko-rozlišovací export až do ISO B1 (300 DPI) cez Web Worker.
   * Rešpektuje poradie, viditeľnosť aj individuálny priebeh každej vrstvy Štrbina.
   */
  async exportHighRes(aspectKey, exportPreset, { onProgress, isCancelled }) {
    const dim = getExportDimensions(aspectKey, exportPreset);
    const fnameBase = slugify(this.gpxStore.getActive()?.name || 'trasa');

    if (exportPreset === 'preview-1x') {
      const out = document.createElement('canvas');
      out.width = this.W; out.height = this.H;
      this.composeToDisplay(out.getContext('2d'), false);
      await triggerCanvasDownload(out, `strbina-${fnameBase}-${dim.outW}x${dim.outH}.png`, true);
      return dim;
    }

    const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
    const simW = dim.simW, simH = dim.simH;
    const scaleF = Math.min(simW, simH) / Math.min(asp.w, asp.h);
    const showFooter = this.hasFooterMargin();
    const darkBg = this.isDarkPaper();

    const simCanvas = document.createElement('canvas');
    simCanvas.width = simW; simCanvas.height = simH;
    const simCtx = simCanvas.getContext('2d', { willReadFrequently: true });

    const layers = this.layerStack.getAll();
    const visibleLayers = layers.filter(l => l.visible);
    const slitLayers = visibleLayers.filter(l => l.type === 'slit');
    let slitDone = 0;
    let hasNonPaperUnderlay = false;

    // Ak niektorá viditeľná Štrbina rozmazáva podklad štetcom citlivým na mikrozrno (impasto/stretch/toner),
    // vykreslíme spodný papier bez zrna, aby na čistom papieri nevznikali falošné špachtľové pruhy,
    // pričom všetky blend modes (screen, lighten, multiply, overlay...) dostanú presnú farbu papiera.
    const hasDirectPixelSlit = visibleLayers.some(l => {
      if (l.type !== 'slit' || l.params?.slitMode === 'gaze' || l.params?.affectUnderlay === false) return false;
      const b = registry.getBrush(l.params.brushId) || registry.getBrush('impasto');
      return !!b?.needsBgSource;
    });
    const hasGrainSensitiveSmear = !hasDirectPixelSlit && visibleLayers.some(l => {
      if (l.type !== 'slit' || l.params?.slitMode === 'gaze' || l.params?.affectUnderlay === false) return false;
      const b = registry.getBrush(l.params.brushId) || registry.getBrush('impasto');
      return b?.supportsUnderlaySmear !== false && !b?.needsBgSource;
    });

    // Pri 200/300 DPI odložíme na finálny upscale iba vector/footer vrstvy nad všetkými rastrovými vrstvami
    const deferSharpTop = (dim.outW !== simW || dim.outH !== simH);
    let lastNonVectorIdx = -1;
    for (let i = 0; i < layers.length; i++) {
      if (layers[i].visible && layers[i].type !== 'vector' && layers[i].type !== 'footer' && layers[i].type !== 'matrix') {
        lastNonVectorIdx = i;
      }
    }
    const deferredTop = [];

    try {
      for (let idx = 0; idx < layers.length; idx++) {
        const layer = layers[idx];
        if (!layer.visible) continue;
        if (isCancelled && isCancelled()) throw new Error('CANCELLED');

        if (deferSharpTop && idx > lastNonVectorIdx && (layer.type === 'vector' || layer.type === 'footer' || layer.type === 'matrix')) {
          deferredTop.push(layer);
          continue;
        }

        const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
        const blend = layer.blendMode || 'source-over';

        if (layer.type === 'paper') {
          if (hasGrainSensitiveSmear) {
            simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend;
            drawPaperFlatColor(simCtx, simW, simH, layer);
            simCtx.restore();
          } else {
            const tmp = document.createElement('canvas');
            tmp.width = simW; tmp.height = simH;
            drawPaperLayer(tmp.getContext('2d'), simW, simH, layer);
            simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(tmp, 0, 0); simCtx.restore();
            releaseCanvas(tmp);
          }
        } else if (layer.type === 'image') {
          if (!layer.params?.dataUrl) continue;
          const img = await loadImageElement(layer.params.dataUrl).catch(() => null);
          if (!img) continue;
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend;
          drawImageFitted(simCtx, img, simW, simH, layer.params.fit || 'cover');
          simCtx.restore();
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'terrain') {
          if (onProgress) onProgress(Math.max(4, Math.round((slitDone / Math.max(1, slitLayers.length)) * 90)), `GPS Reliéf: ${layer.name}...`);
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { geo } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          if (!geo) continue;
          let tCvs = null;
          let shouldRelease = false;
          try {
            const res = await renderTerrainLayerToCanvas(layer, track, geo, simW, simH, scaleF, true);
            tCvs = res.canvas;
            shouldRelease = true;
          } catch (_err) {
            tCvs = this.terrainCacheByLayer.get(layer.id)?.canvas || null;
          }
          if (tCvs) {
            simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(tCvs, 0, 0, simW, simH); simCtx.restore();
            if (shouldRelease) releaseCanvas(tCvs);
            hasNonPaperUnderlay = true;
          }
        } else if (layer.type === 'bleed') {
          if (onProgress) onProgress(Math.max(6, Math.round((slitDone / Math.max(1, slitLayers.length)) * 90)), `Rozpitie: ${layer.name}...`);
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const bCvs = renderBleedLayerToCanvas(layer, points, simW, simH, scaleF, true);
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(bCvs, 0, 0); simCtx.restore();
          releaseCanvas(bCvs);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'powder') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points, geo } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          if (!geo) continue;
          const pCvs = await renderPowderLayerAsync(layer, points, geo, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.max(6, Math.min(92, pct)), `Prach & Reliéf B1 (${dim.outW}×${dim.outH}) · ${pct}%`);
            },
            isCancelled
          });
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(pCvs, 0, 0); simCtx.restore();
          releaseCanvas(pCvs);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'shapes') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const sCvs = await renderShapesLayerAsync(layer, points, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.max(6, Math.min(92, pct)), `Tvary po trase B1 (${dim.outW}×${dim.outH}) · ${pct}%`);
            },
            isCancelled
          });
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(sCvs, 0, 0); simCtx.restore();
          releaseCanvas(sCvs);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'matrix') {
          const track = this.gpxStore.getById(layer.params?.trackId) || this.gpxStore.getActive();
          drawMatrixLayerToCtx(simCtx, simW, simH, track, layer, showFooter);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'optic') {
          let opticUnderlay = simCanvas;
          let ovObj = null;
          if ((layer.params?.edgeMode || 'extend') === 'extend' && layer.params?.effectMode !== 'color-only') {
            const srcBounds = computeOpticSourceBounds(simW, simH, layer.params, scaleF);
            if (srcBounds.needsOverscan) {
              if (onProgress) onProgress(Math.max(8, Math.round((slitDone / Math.max(1, slitLayers.length)) * 90)), `Dorátavam podklad za okrajom plagátu (${layer.name})...`);
              ovObj = await this._buildOpticOverscanUnderlay(idx, simCanvas, simW, simH, scaleF, srcBounds, true);
              if (ovObj) opticUnderlay = ovObj;
            }
          }
          const oCvs = await renderOpticLayerAsync(layer, opticUnderlay, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.max(6, Math.min(92, pct)), `Optický kužeľ B1 (${dim.outW}×${dim.outH}) · ${pct}%`);
            },
            isCancelled
          });
          if (ovObj) releaseCanvas(ovObj.canvas);
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(oCvs, 0, 0); simCtx.restore();
          releaseCanvas(oCvs);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'slit' && layer.params?.slitMode === 'gaze') {
          const previewEntry = this.slitStore.get(layer.id);
          const targetFrac = (previewEntry && !previewEntry.isLiveSlice && previewEntry.progress > 0.01)
            ? previewEntry.progress
            : 1.0;
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const needUnderlay = layer.params?.gazeParams?.textureMode === 'slit-wedge' && hasNonPaperUnderlay;
          const gCvs = await renderGazeLayerAsync(layer, points, simW, simH, scaleF, {
            progressFrac: targetFrac,
            underlayCanvas: needUnderlay ? simCanvas : null,
            onProgress: (pct) => {
              if (onProgress) {
                const totalPct = Math.round(((slitDone + pct / 100) / Math.max(1, slitLayers.length)) * 94);
                onProgress(totalPct, `Zorný kužeľ B1 (${dim.outW}×${dim.outH}) · ${totalPct}%`);
              }
            },
            isCancelled
          });
          slitDone += 1;
          simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(gCvs, 0, 0); simCtx.restore();
          releaseCanvas(gCvs);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'slit') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const brush = registry.getBrush(layer.params.brushId) || registry.getBrush('impasto');
          const brushSmearsBg = brush?.supportsUnderlaySmear !== false;
          const needRoute = layer.params.drawRoute !== false && brush?.needsRoutePixels !== false;

          let routePixels = null;
          if (needRoute) {
            const { canvas: rCvs, pixels } = rasterizeRouteForSlit(points, simW, simH, scaleF, layer.params);
            routePixels = new Uint8ClampedArray(pixels);
            releaseCanvas(rCvs);
          }

          const previewEntry = this.slitStore.get(layer.id);
          const hasBakedPreviewUnderlay = !!(
            layer.params.affectUnderlay !== false &&
            previewEntry &&
            previewEntry.hasRendered &&
            previewEntry.hasUnderlayCapture &&
            previewEntry.bgCanvas
          );

          // Ak pod vrstvou s uloženým (zapečeným) podkladom nezostala žiadna viditeľná zdrojová vrstva
          // (napr. používateľ po vyrenderovaní Posunu blokov vypol zdrojový reliéf/PNG),
          // prenesieme uložený bgCanvas namiesto toho, aby vrstva v B1 exporte zmizla.
          const useBakedUnderlayFallback = (!hasNonPaperUnderlay && hasBakedPreviewUnderlay);
          if (useBakedUnderlayFallback) {
            simCtx.save();
            simCtx.imageSmoothingEnabled = true;
            simCtx.imageSmoothingQuality = 'high';
            simCtx.globalAlpha = op;
            simCtx.globalCompositeOperation = 'source-over';
            simCtx.drawImage(previewEntry.bgCanvas, 0, 0, simW, simH);
            simCtx.restore();
            hasNonPaperUnderlay = true;
          }

          // Čítame skutočný zložený obraz z simCtx (vrátane papiera a všetkých blend modes!).
          // Pri priamych pixelových štetcoch (Posun blokov / Magnet) povolíme prácu aj na zrnitej vrstve papiera.
          const allowDirectOnPaper = !!brush?.needsBgSource;
          const shouldSmearBg = !useBakedUnderlayFallback && !!(
            layer.params.affectUnderlay !== false &&
            brushSmearsBg &&
            (hasNonPaperUnderlay || allowDirectOnPaper)
          );

          const bgPixels = shouldSmearBg
            ? new Uint8ClampedArray(simCtx.getImageData(0, 0, simW, simH).data)
            : null;

          const targetFrac = (previewEntry && !previewEntry.isLiveSlice && previewEntry.progress > 0.01)
            ? previewEntry.progress
            : 1.0;

          if (shouldSmearBg || layer.params.drawRoute !== false) {
            const res = await runSlitInWorkerOrFallback(
              { W: simW, H: simH, scaleF, points, hasHr: track ? track.hasHr : false, routePixels, bgPixels, cfg: layer.params, targetFrac },
              (pct) => {
                if (onProgress) {
                  const totalPct = Math.round(((slitDone + pct / 100) / Math.max(1, slitLayers.length)) * 94);
                  onProgress(totalPct, `Worker B1 (${dim.outW}×${dim.outH}) · ${totalPct}%`);
                }
              },
              isCancelled
            );

            // 1. Aplikácia modifikovaného podkladu (pri op < 100 % čisto zmieša s originálom na simCtx)
            if (shouldSmearBg && res.bgPixels) {
              const bgCvs = document.createElement('canvas');
              bgCvs.width = simW; bgCvs.height = simH;
              bgCvs.getContext('2d').putImageData(new ImageData(res.bgPixels, simW, simH), 0, 0);
              simCtx.save();
              simCtx.globalAlpha = op;
              simCtx.globalCompositeOperation = 'source-over';
              simCtx.drawImage(bgCvs, 0, 0);
              simCtx.restore();
              releaseCanvas(bgCvs);
              hasNonPaperUnderlay = true;
            }

            // 2. Aplikácia GPX pigmentu tejto vrstvy Štrbina
            if (layer.params.drawRoute !== false && res.paintA && res.paintA.length > 0) {
              const { canvas: pCvs } = paintBuffersToCanvas(res.paintR, res.paintG, res.paintB, res.paintA, simW, simH);
              simCtx.save(); simCtx.globalAlpha = op; simCtx.globalCompositeOperation = blend; simCtx.drawImage(pCvs, 0, 0); simCtx.restore();
              releaseCanvas(pCvs);
              hasNonPaperUnderlay = true;
            }
          }
          slitDone += 1;
        } else if (layer.type === 'vector') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          drawVectorLayer(simCtx, simW, simH, points, layer, darkBg);
          hasNonPaperUnderlay = true;
        } else if (layer.type === 'footer') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          drawFooterLayer(simCtx, simW, simH, track, this.gpxStore.transform, this.layerStack.getPrimarySlitLayer(), layer, darkBg);
        }
      }

      if (onProgress) onProgress(97, `Komponujem finálne PNG (${dim.outW}×${dim.outH})...`);

      let finalCanvas = simCanvas;
      if (deferSharpTop) {
        finalCanvas = document.createElement('canvas');
        finalCanvas.width = dim.outW; finalCanvas.height = dim.outH;
        const fctx = finalCanvas.getContext('2d');
        fctx.imageSmoothingEnabled = true;
        fctx.imageSmoothingQuality = 'high';
        fctx.drawImage(simCanvas, 0, 0, dim.outW, dim.outH);
        releaseCanvas(simCanvas);

        const primarySlit = this.layerStack.getPrimarySlitLayer();
        for (const layer of deferredTop) {
          const track = this.gpxStore.getById(layer.params?.trackId);
          if (layer.type === 'vector') {
            drawVectorLayer(fctx, dim.outW, dim.outH, this.gpxStore.project(track?.id, dim.outW, dim.outH, showFooter).points, layer, darkBg);
          } else if (layer.type === 'matrix') {
            drawMatrixLayerToCtx(fctx, dim.outW, dim.outH, track || this.gpxStore.getActive(), layer, showFooter);
          } else if (layer.type === 'footer') {
            drawFooterLayer(fctx, dim.outW, dim.outH, track, this.gpxStore.transform, primarySlit, layer, darkBg);
          }
        }
      }

      await triggerCanvasDownload(finalCanvas, `strbina-${fnameBase}-B1-${dim.dpi}dpi-${dim.outW}x${dim.outH}.png`, true);
      return dim;
    } catch (err) {
      releaseCanvas(simCanvas);
      throw err;
    }
  }

  /** Pomocný prevod canvasu na PNG Uint8Array s okamžitým uvoľnením plátna */
  _canvasToPngBytes(canvas, releaseAfter = true) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(async (blob) => {
        if (releaseAfter) releaseCanvas(canvas);
        if (!blob) {
          reject(new Error('Prehliadač nedokázal zakódovať vrstvu do PNG (skúste nižšie DPI).'));
          return;
        }
        try {
          const ab = await blob.arrayBuffer();
          resolve(new Uint8Array(ab));
        } catch (err) {
          reject(err);
        }
      }, 'image/png');
    });
  }

  /**
   * Spoločný izolovaný render všetkých viditeľných vrstiev BEZ prelínania (každá na čisté
   * priehľadné plátno) s plnou podporou ZIP (očíslované zhora nadol) aj natívneho PSD.
   * `mode`: 'zip' | 'psd'
   */
  async exportLayered(aspectKey, exportPreset, mode = 'zip', { onProgress, isCancelled } = {}) {
    const dim = getExportDimensions(aspectKey, exportPreset);
    const fnameBase = slugify(this.gpxStore.getActive()?.name || 'trasa');
    const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
    const isPreview = exportPreset === 'preview-1x';

    // Pre ZIP vieme škálovať na plné outW×outH (až 300 DPI) lebo každú vrstvu ihneď uvoľníme;
    // pre PSD držíme simW×simH (až 150 DPI, 4175×5906 px) s presným simDpi v hlavičke -> 100 % stabilné bez OOM
    const simW = isPreview ? this.W : dim.simW;
    const simH = isPreview ? this.H : dim.simH;
    const outW = (mode === 'zip' && !isPreview) ? dim.outW : simW;
    const outH = (mode === 'zip' && !isPreview) ? dim.outH : simH;
    const exportDpi = isPreview ? 72 : (mode === 'psd' ? dim.simDpi : dim.dpi);
    const scaleF = Math.min(simW, simH) / Math.min(asp.w, asp.h);
    const showFooter = this.hasFooterMargin();
    const darkBg = this.isDarkPaper();

    const layers = this.layerStack.getAll();
    const visibleLayers = layers.filter(l => l.visible);
    if (visibleLayers.length === 0) {
      throw new Error('V zásobníku nie je žiadna viditeľná vrstva na export.');
    }

    // Zložené referenčné plátno (potrebné pre affectUnderlay štrbín aj pre PSD composite náhľad)
    const compCanvas = document.createElement('canvas');
    compCanvas.width = simW; compCanvas.height = simH;
    const compCtx = compCanvas.getContext('2d', { willReadFrequently: true });

    const hasDirectPixelSlit = visibleLayers.some(l => {
      if (l.type !== 'slit' || l.params?.slitMode === 'gaze' || l.params?.affectUnderlay === false) return false;
      const b = registry.getBrush(l.params.brushId) || registry.getBrush('impasto');
      return !!b?.needsBgSource;
    });
    const hasGrainSensitiveSmear = !hasDirectPixelSlit && visibleLayers.some(l => {
      if (l.type !== 'slit' || l.params?.slitMode === 'gaze' || l.params?.affectUnderlay === false) return false;
      const b = registry.getBrush(l.params.brushId) || registry.getBrush('impasto');
      return b?.supportsUnderlaySmear !== false && !b?.needsBgSource;
    });

    // Zbierame výstupy zdola nahor (index 0 = najspodnejšia vrstva, posledný = najvrchnejšia)
    const zipItemsBottomToTop = [];
    const psdLayersBottomToTop = [];
    let hasNonPaperUnderlay = false;

    const pushLayerOutput = async (layerCvs, meta) => {
      if (mode === 'zip') {
        let finalCvs = layerCvs;
        if (layerCvs.width !== outW || layerCvs.height !== outH) {
          finalCvs = document.createElement('canvas');
          finalCvs.width = outW; finalCvs.height = outH;
          const fctx = finalCvs.getContext('2d');
          fctx.imageSmoothingEnabled = true;
          fctx.imageSmoothingQuality = 'high';
          fctx.drawImage(layerCvs, 0, 0, outW, outH);
          releaseCanvas(layerCvs);
        }
        const pngBytes = await this._canvasToPngBytes(finalCvs, true);
        zipItemsBottomToTop.push({
          name: meta.name,
          suffix: meta.suffix || '',
          opacity: meta.opacity ?? 100,
          blendMode: meta.blendMode || 'source-over',
          bytes: pngBytes
        });
      } else {
        // PSD: zakódujeme priamo do RLE + bounding box a plátno okamžite uvoľníme
        const encoded = encodeCanvasToPsdLayer(layerCvs, meta);
        releaseCanvas(layerCvs);
        psdLayersBottomToTop.push(encoded);
      }
    };

    try {
      const total = visibleLayers.length;
      for (let vIdx = 0; vIdx < total; vIdx++) {
        const layer = visibleLayers[vIdx];
        if (isCancelled && isCancelled()) throw new Error('CANCELLED');

        const basePct = Math.round((vIdx / total) * 88);
        if (onProgress) {
          onProgress(Math.max(3, basePct), `${mode === 'psd' ? 'PSD' : 'ZIP'} vrstva ${vIdx + 1}/${total}: ${layer.name}...`);
        }

        const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
        const blend = layer.blendMode || 'source-over';
        const layerMeta = { name: layer.name, opacity: layer.opacity ?? 100, blendMode: blend, visible: true };

        if (layer.type === 'paper') {
          const pCvs = document.createElement('canvas');
          pCvs.width = simW; pCvs.height = simH;
          if (hasGrainSensitiveSmear) {
            drawPaperFlatColor(pCvs.getContext('2d'), simW, simH, layer);
          } else {
            drawPaperLayer(pCvs.getContext('2d'), simW, simH, layer);
          }
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(pCvs, 0, 0); compCtx.restore();
          await pushLayerOutput(pCvs, layerMeta);
        } else if (layer.type === 'image') {
          if (!layer.params?.dataUrl) continue;
          const img = await loadImageElement(layer.params.dataUrl).catch(() => null);
          if (!img) continue;
          const fit = layer.params.fit || 'cover';
          const iCvs = document.createElement('canvas');
          iCvs.width = simW; iCvs.height = simH;
          drawImageFitted(iCvs.getContext('2d'), img, simW, simH, fit);
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(iCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(iCvs, layerMeta);
        } else if (layer.type === 'terrain') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { geo } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          if (!geo) continue;
          let tCvs = null;
          try {
            const res = await renderTerrainLayerToCanvas(layer, track, geo, simW, simH, scaleF, !isPreview);
            tCvs = res.canvas;
          } catch (_err) {
            const cached = this.terrainCacheByLayer.get(layer.id)?.canvas;
            if (cached) {
              tCvs = document.createElement('canvas');
              tCvs.width = simW; tCvs.height = simH;
              tCvs.getContext('2d').drawImage(cached, 0, 0, simW, simH);
            }
          }
          if (tCvs) {
            compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(tCvs, 0, 0); compCtx.restore();
            hasNonPaperUnderlay = true;
            await pushLayerOutput(tCvs, layerMeta);
          }
        } else if (layer.type === 'bleed') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const bCvs = renderBleedLayerToCanvas(layer, points, simW, simH, scaleF, !isPreview);
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(bCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(bCvs, layerMeta);
        } else if (layer.type === 'powder') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points, geo } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          if (!geo) continue;
          const pCvs = await renderPowderLayerAsync(layer, points, geo, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.min(88, basePct + Math.round((pct / 100) * (88 / total))), `Prach & Reliéf · ${pct}%`);
            },
            isCancelled
          });
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(pCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(pCvs, layerMeta);
        } else if (layer.type === 'shapes') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const sCvs = await renderShapesLayerAsync(layer, points, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.min(88, basePct + Math.round((pct / 100) * (88 / total))), `Tvary po trase · ${pct}%`);
            },
            isCancelled
          });
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(sCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(sCvs, layerMeta);
        } else if (layer.type === 'matrix') {
          const track = this.gpxStore.getById(layer.params?.trackId) || this.gpxStore.getActive();
          drawMatrixLayerToCtx(compCtx, simW, simH, track, layer, showFooter);
          hasNonPaperUnderlay = true;

          const mRes = renderMatrixLayerToCanvas(layer, track, outW, outH, showFooter);
          await pushLayerOutput(mRes.canvas, layerMeta);
        } else if (layer.type === 'optic') {
          let opticUnderlay = compCanvas;
          let ovObj = null;
          if ((layer.params?.edgeMode || 'extend') === 'extend' && layer.params?.effectMode !== 'color-only') {
            const srcBounds = computeOpticSourceBounds(simW, simH, layer.params, scaleF);
            if (srcBounds.needsOverscan) {
              const stackIdx = layers.indexOf(layer);
              if (onProgress) onProgress(Math.max(4, basePct), `Dorátavam podklad za okrajom (${layer.name})...`);
              ovObj = await this._buildOpticOverscanUnderlay(stackIdx, compCanvas, simW, simH, scaleF, srcBounds, !isPreview);
              if (ovObj) opticUnderlay = ovObj;
            }
          }
          const oCvs = await renderOpticLayerAsync(layer, opticUnderlay, simW, simH, scaleF, {
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.min(88, basePct + Math.round((pct / 100) * (88 / total))), `Optický kužeľ · ${pct}%`);
            },
            isCancelled
          });
          if (ovObj) releaseCanvas(ovObj.canvas);
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(oCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(oCvs, layerMeta);
        } else if (layer.type === 'slit' && layer.params?.slitMode === 'gaze') {
          const previewEntry = this.slitStore.get(layer.id);
          const targetFrac = (previewEntry && !previewEntry.isLiveSlice && previewEntry.progress > 0.01) ? previewEntry.progress : 1.0;
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const needUnderlay = layer.params?.gazeParams?.textureMode === 'slit-wedge' && hasNonPaperUnderlay;
          const gCvs = await renderGazeLayerAsync(layer, points, simW, simH, scaleF, {
            progressFrac: targetFrac,
            underlayCanvas: needUnderlay ? compCanvas : null,
            onProgress: (pct) => {
              if (onProgress) onProgress(Math.min(88, basePct + Math.round((pct / 100) * (88 / total))), `Zorný kužeľ · ${pct}%`);
            },
            isCancelled
          });
          compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(gCvs, 0, 0); compCtx.restore();
          hasNonPaperUnderlay = true;
          await pushLayerOutput(gCvs, layerMeta);
        } else if (layer.type === 'slit') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
          const brush = registry.getBrush(layer.params.brushId) || registry.getBrush('impasto');
          const brushSmearsBg = brush?.supportsUnderlaySmear !== false;
          const needRoute = layer.params.drawRoute !== false && brush?.needsRoutePixels !== false;

          let routePixels = null;
          if (needRoute) {
            const { canvas: rCvs, pixels } = rasterizeRouteForSlit(points, simW, simH, scaleF, layer.params);
            routePixels = new Uint8ClampedArray(pixels);
            releaseCanvas(rCvs);
          }

          const previewEntry = this.slitStore.get(layer.id);
          const hasBakedPreviewUnderlay = !!(
            layer.params.affectUnderlay !== false &&
            previewEntry && previewEntry.hasRendered &&
            previewEntry.hasUnderlayCapture && previewEntry.bgCanvas
          );
          const useBakedUnderlayFallback = (!hasNonPaperUnderlay && hasBakedPreviewUnderlay);

          if (useBakedUnderlayFallback) {
            const bCvs = document.createElement('canvas');
            bCvs.width = simW; bCvs.height = simH;
            const bctx = bCvs.getContext('2d');
            bctx.imageSmoothingEnabled = true;
            bctx.imageSmoothingQuality = 'high';
            bctx.drawImage(previewEntry.bgCanvas, 0, 0, simW, simH);
            compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = 'source-over'; compCtx.drawImage(bCvs, 0, 0); compCtx.restore();
            hasNonPaperUnderlay = true;
            await pushLayerOutput(bCvs, { ...layerMeta, name: `${layer.name} (podklad)`, suffix: 'podklad', blendMode: 'source-over' });
          }

          const allowDirectOnPaper = !!brush?.needsBgSource;
          const shouldSmearBg = !useBakedUnderlayFallback && !!(
            layer.params.affectUnderlay !== false &&
            brushSmearsBg &&
            (hasNonPaperUnderlay || allowDirectOnPaper)
          );

          const bgPixels = shouldSmearBg
            ? new Uint8ClampedArray(compCtx.getImageData(0, 0, simW, simH).data)
            : null;
          const targetFrac = (previewEntry && !previewEntry.isLiveSlice && previewEntry.progress > 0.01) ? previewEntry.progress : 1.0;

          if (shouldSmearBg || layer.params.drawRoute !== false) {
            const res = await runSlitInWorkerOrFallback(
              { W: simW, H: simH, scaleF, points, hasHr: track ? track.hasHr : false, routePixels, bgPixels, cfg: layer.params, targetFrac },
              (pct) => {
                if (onProgress) onProgress(Math.min(88, basePct + Math.round((pct / 100) * (88 / total))), `Štrbina ${layer.name} · ${pct}%`);
              },
              isCancelled
            );

            const hasBothParts = !!(shouldSmearBg && res.bgPixels && layer.params.drawRoute !== false && res.paintA && res.paintA.length > 0);

            if (shouldSmearBg && res.bgPixels) {
              const bgCvs = document.createElement('canvas');
              bgCvs.width = simW; bgCvs.height = simH;
              bgCvs.getContext('2d').putImageData(new ImageData(res.bgPixels, simW, simH), 0, 0);
              compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = 'source-over'; compCtx.drawImage(bgCvs, 0, 0); compCtx.restore();
              hasNonPaperUnderlay = true;
              await pushLayerOutput(bgCvs, {
                ...layerMeta,
                name: hasBothParts ? `${layer.name} (podklad)` : layer.name,
                suffix: hasBothParts ? 'podklad' : '',
                blendMode: 'source-over'
              });
            }

            if (layer.params.drawRoute !== false && res.paintA && res.paintA.length > 0) {
              const { canvas: pCvs } = paintBuffersToCanvas(res.paintR, res.paintG, res.paintB, res.paintA, simW, simH);
              compCtx.save(); compCtx.globalAlpha = op; compCtx.globalCompositeOperation = blend; compCtx.drawImage(pCvs, 0, 0); compCtx.restore();
              hasNonPaperUnderlay = true;
              await pushLayerOutput(pCvs, {
                ...layerMeta,
                name: hasBothParts ? `${layer.name} (pigment)` : layer.name,
                suffix: hasBothParts ? 'pigment' : ''
              });
            }
          }
        } else if (layer.type === 'vector') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          // Do compCtx kreslíme na simW×simH; samotnú vrstvu vykreslíme priamo na cieľové outW×outH pri plnom krytí 100 %!
          const simPts = this.gpxStore.project(track?.id, simW, simH, showFooter).points;
          drawVectorLayer(compCtx, simW, simH, simPts, layer, darkBg);
          hasNonPaperUnderlay = true;

          const vCvs = document.createElement('canvas');
          vCvs.width = outW; vCvs.height = outH;
          const outPts = (outW === simW && outH === simH) ? simPts : this.gpxStore.project(track?.id, outW, outH, showFooter).points;
          const cleanLayer = { ...layer, opacity: 100, blendMode: 'source-over' };
          drawVectorLayer(vCvs.getContext('2d'), outW, outH, outPts, cleanLayer, darkBg);
          await pushLayerOutput(vCvs, layerMeta);
        } else if (layer.type === 'footer') {
          const track = this.gpxStore.getById(layer.params?.trackId);
          const primarySlit = this.layerStack.getPrimarySlitLayer();
          drawFooterLayer(compCtx, simW, simH, track, this.gpxStore.transform, primarySlit, layer, darkBg);

          const fCvs = document.createElement('canvas');
          fCvs.width = outW; fCvs.height = outH;
          const cleanLayer = { ...layer, opacity: 100, blendMode: 'source-over' };
          drawFooterLayer(fCvs.getContext('2d'), outW, outH, track, this.gpxStore.transform, primarySlit, cleanLayer, darkBg);
          await pushLayerOutput(fCvs, layerMeta);
        }
      }

      if (mode === 'zip') {
        if (onProgress) onProgress(94, 'Balím očíslované PNG vrstvy do ZIP archívu...');
        // ZORADENIE OD NAJVRCHNEJŠEJ (01_) PO NAJSPODNEJŠIU (NN_)!
        const topToBottom = zipItemsBottomToTop.slice().reverse();
        const padDigits = Math.max(2, String(topToBottom.length).length);
        const zipEntries = [];
        const manifestLines = [
          `ŠTRBINA // GPX — Export jednotlivých vrstiev bez prelínania`,
          `Rozlíšenie: ${outW} × ${outH} px (${exportDpi} DPI)`,
          `Poradie: od najvrchnejšej (01) po najspodnejšiu (${String(topToBottom.length).padStart(padDigits, '0')})`,
          `------------------------------------------------------------`
        ];

        topToBottom.forEach((item, i) => {
          const num = String(i + 1).padStart(padDigits, '0');
          const safeName = slugify(item.name || 'vrstva');
          const fileName = `${num}_${safeName}.png`;
          zipEntries.push({ name: fileName, bytes: item.bytes });
          manifestLines.push(`${fileName}  |  "${item.name}"  |  krytie: ${item.opacity}%  |  prelínanie: ${item.blendMode}`);
        });

        zipEntries.unshift({
          name: '00_vrstvy-info.txt',
          bytes: new TextEncoder().encode(manifestLines.join('\n') + '\n')
        });

        const zipBlob = buildZipBlob(zipEntries);
        releaseCanvas(compCanvas);
        if (onProgress) onProgress(100, 'Hotovo!');
        triggerBlobDownload(zipBlob, `strbina-${fnameBase}-vrstvy-${exportDpi}dpi-${outW}x${outH}.zip`);
        return { outW, outH, dpi: exportDpi, layerCount: topToBottom.length };
      } else {
        if (onProgress) onProgress(93, `Zostavujem natívne PSD (${psdLayersBottomToTop.length} vrstiev, ${simW}×${simH})...`);
        const psdBlob = buildPsdBlob(simW, simH, exportDpi, psdLayersBottomToTop, compCanvas);
        releaseCanvas(compCanvas);
        if (onProgress) onProgress(100, 'Hotovo!');
        triggerBlobDownload(psdBlob, `strbina-${fnameBase}-B1-${exportDpi}dpi-${simW}x${simH}.psd`);
        return { outW: simW, outH: simH, dpi: exportDpi, layerCount: psdLayersBottomToTop.length };
      }
    } catch (err) {
      releaseCanvas(compCanvas);
      throw err;
    }
  }
}
