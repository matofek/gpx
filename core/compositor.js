/* ==========================================================================
 * ŠTRBINA // GPX v2 — Compositor (Skladanie vrstiev + ISO B1 Export Pipeline)
 * ========================================================================== */

import {
  ASPECTS, DEFAULT_PALETTES, clamp, hexToRgb, isDarkColor,
  sampleColorStops, getPointMetricNorm, fastNoise, slugify
} from './utils.js';
import { registry } from './registry.js';
import { createSlitSimulation, stepSlitSimulation } from './slit-engine.js';
import { getScannerMaxCursor } from './slit-geometry.js';
import { renderTerrainLayerToCanvas } from '../modules/layers/terrain-layer.js';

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
      stops: [hexToRgb(c.c0 || '#18181b'), hexToRgb(c.c1 || '#be123c'), hexToRgb(c.c2 || '#f97316'), hexToRgb(c.c3 || '#facc15')]
    };
  }
  return DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss;
}

export function drawPaperLayer(ctx, W, H, layer) {
  const colorRgb = hexToRgb(layer?.params?.color || '#f3efe6');
  const amp = (clamp(layer?.params?.paperGrain ?? 55, 0, 100) / 100) * 13;
  const imgData = ctx.createImageData(W, H);
  const data = imgData.data, size = W * H;
  const r0 = colorRgb[0], g0 = colorRgb[1], b0 = colorRgb[2];
  for (let i = 0; i < size; i++) {
    const n = amp > 0.05 ? fastNoise(i) * amp : 0, j = i * 4;
    data[j] = clamp(r0 + n, 0, 255); data[j + 1] = clamp(g0 + n, 0, 255); data[j + 2] = clamp(b0 + n, 0, 255); data[j + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
}

export function drawImageLayerToCanvas(img, W, H, fit = 'cover') {
  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!img) return cvs;
  const iw = img.naturalWidth || img.width || 1, ih = img.naturalHeight || img.height || 1;
  if (fit === 'stretch') ctx.drawImage(img, 0, 0, W, H);
  else {
    const sc = fit === 'contain' ? Math.min(W / iw, H / ih) : Math.max(W / iw, H / ih);
    ctx.drawImage(img, (W - iw * sc) * 0.5, (H - ih * sc) * 0.5, iw * sc, ih * sc);
  }
  return cvs;
}

export function rasterizeRouteForSlit(points, W, H, scaleF, params) {
  const cvs = document.createElement('canvas');
  cvs.width = W; cvs.height = H;
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  if (!points || points.length < 2) return { canvas: cvs, pixels: ctx.getImageData(0, 0, W, H).data };

  const pal = resolveSlitPalette(params);
  const enabled = params.enabledStops || [true, true, true, true];
  const colorMetric = params.colorMetric || 'grade';
  const scaledStroke = (params.strokeWidth ?? 10) * scaleF;

  ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (let i = 1; i < points.length; i++) {
    const pA = points[i - 1], pB = points[i];
    const mVal = colorMetric === 'mono' ? 0.5 : getPointMetricNorm(pB, colorMetric);
    const rgb = sampleColorStops(pal.stops, enabled, mVal, colorMetric === 'mono');
    ctx.strokeStyle = `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
    ctx.lineWidth = Math.max(1.5, scaledStroke * (0.75 + mVal * 0.55));
    ctx.beginPath(); ctx.moveTo(pA.cx, pA.cy); ctx.lineTo(pB.cx, pB.cy); ctx.stroke();
  }
  ctx.restore();
  return { canvas: cvs, pixels: ctx.getImageData(0, 0, W, H).data };
}

export function paintBuffersToCanvas(paintR, paintG, paintB, paintA, W, H, reuseCanvas = null) {
  const cvs = reuseCanvas || document.createElement('canvas');
  if (cvs.width !== W || cvs.height !== H) { cvs.width = W; cvs.height = H; }
  const ctx = cvs.getContext('2d');
  const imgData = ctx.createImageData(W, H), data = imgData.data, size = W * H;
  for (let i = 0; i < size; i++) {
    const a = paintA[i], j = i * 4;
    if (a > 0.002) {
      data[j] = clamp(paintR[i], 0, 255); data[j + 1] = clamp(paintG[i], 0, 255);
      data[j + 2] = clamp(paintB[i], 0, 255); data[j + 3] = clamp(Math.round(a * 255), 0, 255);
    } else data[j + 3] = 0;
  }
  ctx.putImageData(imgData, 0, 0);
  return cvs;
}

export function drawVectorLayer(ctx, W, H, points, layer, darkBg) {
  if (!points || points.length < 2) return;
  const p = layer.params || {}, unit = Math.min(W, H) / 848;
  const strokeCol = p.colorMode === 'custom' ? (p.color || '#18181b') : (darkBg ? 'rgba(244,246,250,0.92)' : 'rgba(18,20,24,0.90)');
  ctx.save();
  ctx.globalAlpha = clamp((layer.opacity ?? 22) / 100, 0, 1);
  ctx.globalCompositeOperation = layer.blendMode || 'source-over';
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1, (p.lineWidth ?? 1.5) * unit);
  ctx.strokeStyle = strokeCol;
  ctx.beginPath(); ctx.moveTo(points[0].cx, points[0].cy);
  for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].cx, points[i].cy);
  ctx.stroke();
  if (p.showMarkers !== false) {
    const p0 = points[0], p1 = points[points.length - 1];
    ctx.fillStyle = strokeCol;
    ctx.beginPath(); ctx.arc(p0.cx, p0.cy, 3.2 * unit, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(p1.cx, p1.cy, 4.2 * unit, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.restore();
}

export function drawFooterLayer(ctx, W, H, track, transform, primarySlit, layer, darkBg) {
  if (!track || !track.activeCropped) return;
  const active = track.activeCropped, unit = Math.min(W, H) / 848;
  const inkMain = darkBg ? 'rgba(244,246,250,0.90)' : 'rgba(18,20,24,0.88)';
  const inkSub  = darkBg ? 'rgba(200,208,220,0.56)' : 'rgba(24,26,30,0.54)';
  const inkLine = darkBg ? 'rgba(255,255,255,0.16)' : 'rgba(0,0,0,0.16)';

  ctx.save();
  ctx.globalAlpha = clamp((layer.opacity ?? 100) / 100, 0, 1);
  ctx.globalCompositeOperation = layer.blendMode || 'source-over';
  const padX = W * 0.055, footerY = H - H * 0.082;
  ctx.strokeStyle = inkLine; ctx.lineWidth = Math.max(1, 1.1 * unit);
  ctx.beginPath(); ctx.moveTo(padX, footerY - 12 * unit); ctx.lineTo(W - padX, footerY - 12 * unit); ctx.stroke();

  const titleText = (layer.params?.customTitle || track.name || 'GPX TRASA').toUpperCase();
  ctx.fillStyle = inkMain; ctx.font = `600 ${Math.round(17 * unit)}px "Inter", sans-serif`;
  ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  ctx.fillText(titleText, padX, footerY);

  const sp = primarySlit?.params || {};
  const brush = registry.getBrush(sp.brushId) || { name: 'ŠPACHTĽA' };
  const angleTxt = sp.scannerId === 'angled-linear' ? `${sp.scannerParams?.angleDeg ?? 90}°` : 'NORMÁLA';
  const metaFont = Math.round(10.5 * unit);

  ctx.fillStyle = inkSub; ctx.font = `500 ${metaFont}px "JetBrains Mono", monospace`;
  ctx.fillText(`VÝREZ ${(active.startM / 1000).toFixed(2)}–${(active.endM / 1000).toFixed(2)} KM (${(active.lengthM / 1000).toFixed(2)} KM)  ·  ROT ${transform.rotationDeg}°  ·  ZOOM ${transform.trackZoom}%`, padX, footerY + 23 * unit);

  ctx.textAlign = 'right'; ctx.fillStyle = inkMain;
  ctx.font = `600 ${Math.round(11.5 * unit)}px "JetBrains Mono", monospace`;
  ctx.fillText(`ŠTRBINA // ${brush.name.toUpperCase()} · ${angleTxt}`, W - padX, footerY + 2 * unit);

  if (layer.params?.showStats !== false) {
    ctx.fillStyle = inkSub; ctx.font = `500 ${metaFont}px "JetBrains Mono", monospace`;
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
  if (exportPreset === 'preview-1x') return { outW: asp.w, outH: asp.h, simW: asp.w, simH: asp.h, dpi: 0, simDpi: 0, desc: 'Náhľad 1×' };
  const dpiMap = { 'b1-72': 72, 'b1-100': 100, 'b1-150': 150, 'b1-200': 200, 'b1-300': 300 };
  const dpi = dpiMap[exportPreset] || 150;
  const outW = Math.round((asp.b1wMM / 25.4) * dpi), outH = Math.round((asp.b1hMM / 25.4) * dpi);
  const simDpi = Math.min(dpi, 150);
  const simW = Math.round((asp.b1wMM / 25.4) * simDpi), simH = Math.round((asp.b1hMM / 25.4) * simDpi);
  return { outW, outH, simW, simH, dpi, simDpi, desc: `${asp.label} @ ${dpi} DPI` };
}

function runSlitInWorkerOrFallback(job, onProgress, isCancelled) {
  return new Promise((resolve, reject) => {
    let worker = null;
    try { worker = new Worker(new URL('./export-worker.js', import.meta.url), { type: 'module' }); }
    catch (_err) { worker = null; }

    if (worker) {
      const checkCancel = setInterval(() => {
        if (isCancelled && isCancelled()) { clearInterval(checkCancel); worker.terminate(); reject(new Error('CANCELLED')); }
      }, 100);
      worker.onmessage = (ev) => {
        const d = ev.data;
        if (!d) return;
        if (d.type === 'progress') { if (onProgress) onProgress(d.pct); }
        else if (d.type === 'done') {
          clearInterval(checkCancel); worker.terminate();
          resolve({
            paintR: new Float32Array(d.paintR), paintG: new Float32Array(d.paintG),
            paintB: new Float32Array(d.paintB), paintA: new Float32Array(d.paintA),
            bgPixels: d.bgPixels ? new Uint8ClampedArray(d.bgPixels) : null
          });
        } else if (d.type === 'error') { clearInterval(checkCancel); worker.terminate(); reject(new Error(d.message || 'Worker error')); }
      };
      worker.onerror = () => {
        clearInterval(checkCancel); worker.terminate();
        runSlitOnMainThreadAsync(job, onProgress, isCancelled).then(resolve, reject);
      };
      const routeCopy = job.routePixels ? new Uint8ClampedArray(job.routePixels) : null;
      const bgCopy = job.bgPixels ? new Uint8ClampedArray(job.bgPixels) : null;
      const transfer = [];
      if (routeCopy) transfer.push(routeCopy.buffer);
      if (bgCopy) transfer.push(bgCopy.buffer);
      worker.postMessage({
        type: 'run-slit', jobId: Date.now(), W: job.W, H: job.H, scaleF: job.scaleF,
        points: job.points, hasHr: job.hasHr, routeBuffer: routeCopy ? routeCopy.buffer : null,
        bgBuffer: bgCopy ? bgCopy.buffer : null, cfg: job.cfg, targetFrac: job.targetFrac
      }, transfer);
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

export function triggerCanvasDownload(canvas, filename) {
  if (canvas.toBlob) {
    canvas.toBlob(blob => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
    }, 'image/png');
  } else {
    const a = document.createElement('a'); a.href = canvas.toDataURL('image/png'); a.download = filename; a.click();
  }
}

export class Compositor {
  constructor(gpxStore, layerStack) {
    this.gpxStore = gpxStore;
    this.layerStack = layerStack;
    this.W = 848; this.H = 1200; this.scaleF = 1; this.aspectKey = 'b1-portrait';
    this.underlayCanvas = document.createElement('canvas');
    this.paintCanvas = document.createElement('canvas');
    this.primarySlitLayerId = null;
    this.primarySim = null;
    this.primaryRouteCanvas = null;
    this.terrainCacheByLayer = new Map();
    this.lastTerrainSolar = null;
    this.showReticle = true;
  }

  hasVisibleFooter() { return this.layerStack.getAll().some(l => l.type === 'footer' && l.visible); }
  isDarkPaper() { return isDarkColor(hexToRgb(this.layerStack.getPaperLayer()?.params?.color || '#f3efe6')); }

  async rebuildPreview(aspectKey, onTerrainStatus = null) {
    this.aspectKey = aspectKey;
    const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
    this.W = asp.w; this.H = asp.h; this.scaleF = 1;
    this.underlayCanvas.width = this.W; this.underlayCanvas.height = this.H;
    this.paintCanvas.width = this.W; this.paintCanvas.height = this.H;

    const uCtx = this.underlayCanvas.getContext('2d', { willReadFrequently: true });
    uCtx.clearRect(0, 0, this.W, this.H);

    const layers = this.layerStack.getAll();
    const primarySlit = this.layerStack.getPrimarySlitLayer();
    this.primarySlitLayerId = primarySlit ? primarySlit.id : null;
    const primaryIdx = primarySlit ? layers.findIndex(l => l.id === primarySlit.id) : layers.length;
    const showFooter = this.hasVisibleFooter(), darkBg = this.isDarkPaper();

    for (let i = 0; i < primaryIdx; i++) {
      if (!layers[i].visible) continue;
      await this._renderStaticOrBakedLayer(uCtx, layers[i], this.W, this.H, this.scaleF, showFooter, darkBg, false, onTerrainStatus);
    }

    if (primarySlit && primarySlit.visible) {
      const track = this.gpxStore.getById(primarySlit.params.trackId);
      const { points } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
      const { canvas: rCvs, pixels: routePixels } = rasterizeRouteForSlit(points, this.W, this.H, this.scaleF, primarySlit.params);
      this.primaryRouteCanvas = rCvs;
      const bgPixels = primarySlit.params.affectUnderlay !== false ? new Uint8ClampedArray(uCtx.getImageData(0, 0, this.W, this.H).data) : null;
      const brush = registry.getBrush(primarySlit.params.brushId) || registry.getBrush('impasto');
      const scanner = registry.getScanner(primarySlit.params.scannerId) || registry.getScanner('angled-linear');
      this.primarySim = createSlitSimulation({
        W: this.W, H: this.H, scaleF: this.scaleF, points, hasHr: track ? track.hasHr : false,
        routePixels, bgPixels, cfg: primarySlit.params, scanner, brush
      });
    } else {
      this.primarySim = null; this.primaryRouteCanvas = null;
    }

    // Pred-cachujeme prípadné terrain/image vrstvy NAD primárnou štrbinou
    for (let i = primaryIdx + 1; i < layers.length; i++) {
      const l = layers[i];
      if (!l.visible) continue;
      if (l.type === 'image' && l.params?.dataUrl) await loadImageElement(l.params.dataUrl).catch(() => {});
      else if (l.type === 'terrain') {
        const track = this.gpxStore.getById(l.params?.trackId);
        const { geo } = this.gpxStore.project(track?.id, this.W, this.H, showFooter);
        if (geo) {
          try {
            const res = await renderTerrainLayerToCanvas(l, track, geo, this.W, this.H, this.scaleF, false);
            this.lastTerrainSolar = res.solar;
            this.terrainCacheByLayer.set(l.id, res);
          } catch (_err) {}
        }
      }
    }
  }

  async _renderStaticOrBakedLayer(ctx, layer, W, H, scaleF, showFooter, darkBg, isExport, onStatus) {
    const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
    const blend = layer.blendMode || 'source-over';

    if (layer.type === 'paper') {
      const tmp = document.createElement('canvas'); tmp.width = W; tmp.height = H;
      drawPaperLayer(tmp.getContext('2d'), W, H, layer);
      ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(tmp, 0, 0); ctx.restore();
      return;
    }
    if (layer.type === 'image') {
      if (!layer.params?.dataUrl) return;
      try {
        const img = await loadImageElement(layer.params.dataUrl);
        const cvs = drawImageLayerToCanvas(img, W, H, layer.params.fit || 'cover');
        ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(cvs, 0, 0); ctx.restore();
      } catch (_err) {}
      return;
    }
    if (layer.type === 'terrain') {
      const track = this.gpxStore.getById(layer.params?.trackId);
      const { geo } = this.gpxStore.project(track?.id, W, H, showFooter);
      if (!geo) return;
      try {
        if (onStatus) onStatus('Načítavam AWS Terrarium DEM...');
        const res = await renderTerrainLayerToCanvas(layer, track, geo, W, H, scaleF, isExport);
        this.lastTerrainSolar = res.solar;
        this.terrainCacheByLayer.set(layer.id, res);
        ctx.save(); ctx.globalAlpha = op; ctx.globalCompositeOperation = blend; ctx.drawImage(res.canvas, 0, 0); ctx.restore();
        if (onStatus) onStatus(null);
      } catch (_err) { if (onStatus) onStatus('DEM nedostupné (offline)'); }
      return;
    }
    if (layer.type === 'slit') {
      const track = this.gpxStore.getById(layer.params?.trackId);
      const { points } = this.gpxStore.project(track?.id, W, H, showFooter);
      const { pixels: routePixels } = rasterizeRouteForSlit(points, W, H, scaleF, layer.params);
      const bgPixels = layer.params.affectUnderlay !== false ? new Uint8ClampedArray(ctx.getImageData(0, 0, W, H).data) : null;
      const brush = registry.getBrush(layer.params.brushId) || registry.getBrush('impasto');
      const scanner = registry.getScanner(layer.params.scannerId) || registry.getScanner('angled-linear');
      const sim = createSlitSimulation({ W, H, scaleF, points, hasHr: track ? track.hasHr : false, routePixels, bgPixels, cfg: layer.params, scanner, brush });
      const maxC = getScannerMaxCursor(sim, scanner);
      const step = (layer.params.scannerId === 'angled-linear' && layer.params.scannerParams?.directionMode === 'unidirectional') ? 4 * scaleF : 3;
      while (!sim.isFinished && sim.cursor < maxC) stepSlitSimulation(sim, step);
      this._compositeSlitResultOnto(ctx, layer, sim.paintR, sim.paintG, sim.paintB, sim.paintA, sim.bgPixels, W, H);
      return;
    }
    if (layer.type === 'vector') {
      const track = this.gpxStore.getById(layer.params?.trackId);
      drawVectorLayer(ctx, W, H, this.gpxStore.project(track?.id, W, H, showFooter).points, layer, darkBg);
      return;
    }
    if (layer.type === 'footer') {
      const track = this.gpxStore.getById(layer.params?.trackId);
      drawFooterLayer(ctx, W, H, track, this.gpxStore.transform, this.layerStack.getPrimarySlitLayer(), layer, darkBg);
    }
  }

  _compositeSlitResultOnto(ctx, layer, paintR, paintG, paintB, paintA, bgPixels, W, H) {
    if (layer.params.affectUnderlay !== false && bgPixels) {
      ctx.putImageData(new ImageData(new Uint8ClampedArray(bgPixels), W, H), 0, 0);
    }
    if (layer.params.drawRoute !== false) {
      const pCanvas = paintBuffersToCanvas(paintR, paintG, paintB, paintA, W, H, this.paintCanvas);
      ctx.save();
      ctx.globalAlpha = clamp((layer.opacity ?? 100) / 100, 0, 1);
      ctx.globalCompositeOperation = layer.blendMode || 'source-over';
      ctx.drawImage(pCanvas, 0, 0);
      ctx.restore();
    }
  }

  composeToDisplay(targetCtx, includeReticle = true) {
    const W = this.W, H = this.H, layers = this.layerStack.getAll();
    const primaryIdx = this.primarySlitLayerId ? layers.findIndex(l => l.id === this.primarySlitLayerId) : -1;
    const primaryLayer = primaryIdx >= 0 ? layers[primaryIdx] : null;
    const showFooter = this.hasVisibleFooter(), darkBg = this.isDarkPaper();

    targetCtx.clearRect(0, 0, W, H);

    if (primaryLayer && primaryLayer.visible && this.primarySim) {
      if (primaryLayer.params.affectUnderlay !== false && this.primarySim.bgPixels) {
        targetCtx.putImageData(new ImageData(this.primarySim.bgPixels, W, H), 0, 0);
      } else {
        targetCtx.drawImage(this.underlayCanvas, 0, 0);
      }

      if (includeReticle && this.primarySim.cursor === 0 && !this.primarySim.isFinished && this.primaryRouteCanvas && primaryLayer.params.drawRoute !== false) {
        targetCtx.save();
        targetCtx.globalAlpha = 0.85 * ((primaryLayer.opacity ?? 100) / 100);
        targetCtx.drawImage(this.primaryRouteCanvas, 0, 0);
        targetCtx.restore();
      } else if (primaryLayer.params.drawRoute !== false) {
        const pCvs = paintBuffersToCanvas(this.primarySim.paintR, this.primarySim.paintG, this.primarySim.paintB, this.primarySim.paintA, W, H, this.paintCanvas);
        targetCtx.save();
        targetCtx.globalAlpha = clamp((primaryLayer.opacity ?? 100) / 100, 0, 1);
        targetCtx.globalCompositeOperation = primaryLayer.blendMode || 'source-over';
        targetCtx.drawImage(pCvs, 0, 0);
        targetCtx.restore();
      }
    } else {
      targetCtx.drawImage(this.underlayCanvas, 0, 0);
    }

    const startAfter = primaryIdx >= 0 ? primaryIdx + 1 : layers.length;
    for (let i = startAfter; i < layers.length; i++) {
      const layer = layers[i];
      if (!layer.visible) continue;
      if (layer.type === 'vector') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        drawVectorLayer(targetCtx, W, H, this.gpxStore.project(track?.id, W, H, showFooter).points, layer, darkBg);
      } else if (layer.type === 'footer') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        drawFooterLayer(targetCtx, W, H, track, this.gpxStore.transform, primaryLayer, layer, darkBg);
      } else if (layer.type === 'image' && layer.params?.dataUrl && imageCache.has(layer.params.dataUrl)) {
        const cvs = drawImageLayerToCanvas(imageCache.get(layer.params.dataUrl), W, H, layer.params.fit || 'cover');
        targetCtx.save(); targetCtx.globalAlpha = clamp((layer.opacity ?? 100) / 100, 0, 1);
        targetCtx.globalCompositeOperation = layer.blendMode || 'source-over';
        targetCtx.drawImage(cvs, 0, 0); targetCtx.restore();
      } else if (layer.type === 'terrain' && this.terrainCacheByLayer.has(layer.id)) {
        const cached = this.terrainCacheByLayer.get(layer.id);
        targetCtx.save(); targetCtx.globalAlpha = clamp((layer.opacity ?? 100) / 100, 0, 1);
        targetCtx.globalCompositeOperation = layer.blendMode || 'source-over';
        targetCtx.drawImage(cached.canvas, 0, 0, W, H); targetCtx.restore();
      }
    }

    if (includeReticle && this.showReticle && this.primarySim) {
      drawReticle(targetCtx, W, H, this.primarySim.prevBlade, this.primarySim.isReversed, this.primarySim.isFinished);
    }
  }

  async exportHighRes(aspectKey, exportPreset, targetFrac, { onProgress, isCancelled }) {
    const dim = getExportDimensions(aspectKey, exportPreset);
    const fnameBase = slugify(this.gpxStore.getActive()?.name || 'trasa');

    if (exportPreset === 'preview-1x') {
      const out = document.createElement('canvas'); out.width = this.W; out.height = this.H;
      this.composeToDisplay(out.getContext('2d'), false);
      triggerCanvasDownload(out, `strbina-${fnameBase}-${dim.outW}x${dim.outH}.png`);
      return dim;
    }

    const asp = ASPECTS[aspectKey] || ASPECTS['b1-portrait'];
    const simW = dim.simW, simH = dim.simH;
    const scaleF = Math.min(simW, simH) / Math.min(asp.w, asp.h);
    const showFooter = this.hasVisibleFooter(), darkBg = this.isDarkPaper();

    const simCanvas = document.createElement('canvas'); simCanvas.width = simW; simCanvas.height = simH;
    const simCtx = simCanvas.getContext('2d', { willReadFrequently: true });
    const layers = this.layerStack.getAll();
    const slitLayers = layers.filter(l => l.visible && l.type === 'slit');
    let slitDone = 0;

    const deferSharpTop = (dim.outW !== simW || dim.outH !== simH);
    const deferredTop = [];

    for (const layer of layers) {
      if (!layer.visible) continue;
      if (isCancelled && isCancelled()) throw new Error('CANCELLED');
      if (deferSharpTop && (layer.type === 'vector' || layer.type === 'footer')) { deferredTop.push(layer); continue; }

      if (layer.type === 'slit') {
        const track = this.gpxStore.getById(layer.params?.trackId);
        const { points } = this.gpxStore.project(track?.id, simW, simH, showFooter);
        const { pixels: routePixels } = rasterizeRouteForSlit(points, simW, simH, scaleF, layer.params);
        const bgPixels = layer.params.affectUnderlay !== false ? new Uint8ClampedArray(simCtx.getImageData(0, 0, simW, simH).data) : null;

        const res = await runSlitInWorkerOrFallback(
          { W: simW, H: simH, scaleF, points, hasHr: track ? track.hasHr : false, routePixels, bgPixels, cfg: layer.params, targetFrac: targetFrac > 0.01 ? targetFrac : 1.0 },
          (pct) => {
            if (onProgress) {
              const totalPct = Math.round(((slitDone + pct / 100) / Math.max(1, slitLayers.length)) * 94);
              onProgress(totalPct, `Worker B1 (${dim.outW}×${dim.outH}) · ${totalPct}%`);
            }
          },
          isCancelled
        );
        slitDone += 1;
        this._compositeSlitResultOnto(simCtx, layer, res.paintR, res.paintG, res.paintB, res.paintA, res.bgPixels, simW, simH);
      } else {
        if (onProgress) onProgress(Math.max(4, Math.round((slitDone / Math.max(1, slitLayers.length)) * 90)), `Vrstva: ${layer.name}...`);
        await this._renderStaticOrBakedLayer(simCtx, layer, simW, simH, scaleF, showFooter, darkBg, true, null);
      }
    }

    if (onProgress) onProgress(97, `Komponujem finálne PNG (${dim.outW}×${dim.outH})...`);

    let finalCanvas = simCanvas;
    if (deferSharpTop) {
      finalCanvas = document.createElement('canvas'); finalCanvas.width = dim.outW; finalCanvas.height = dim.outH;
      const fctx = finalCanvas.getContext('2d');
      fctx.imageSmoothingEnabled = true; fctx.imageSmoothingQuality = 'high';
      fctx.drawImage(simCanvas, 0, 0, dim.outW, dim.outH);

      const primarySlit = this.layerStack.getPrimarySlitLayer();
      for (const layer of deferredTop) {
        const track = this.gpxStore.getById(layer.params?.trackId);
        if (layer.type === 'vector') drawVectorLayer(fctx, dim.outW, dim.outH, this.gpxStore.project(track?.id, dim.outW, dim.outH, showFooter).points, layer, darkBg);
        else if (layer.type === 'footer') drawFooterLayer(fctx, dim.outW, dim.outH, track, this.gpxStore.transform, primarySlit, layer, darkBg);
      }
    }

    triggerCanvasDownload(finalCanvas, `strbina-${fnameBase}-B1-${dim.dpi}dpi-${dim.outW}x${dim.outH}.png`);
    return dim;
  }
}
