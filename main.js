/* ==========================================================================
 * ŠTRBINA // GPX v2 — Hlavný modul aplikácie (Zero-Build ES Moduly)
 * ========================================================================== */

import { ASPECTS, DEFAULT_PALETTES, clamp, lerp, rgbToHex, debounce, slugify } from './core/utils.js?v=2.13';
import { bus, EVENTS } from './core/events.js';
import { registry } from './core/registry.js';
import { saveStoredTracks, loadStoredTracks, clearStoredTracks, savePrefs, loadPrefs } from './core/persistence.js';
import { gpxStore, parseGpxXml, buildFullTrack } from './core/gpx-store.js?v=2.13';
import { layerStack, BLEND_MODES, LAYER_TYPE_META } from './core/layer-stack.js?v=2.17';
import { stepSlitSimulation, updateBladeEdgeMask } from './core/slit-engine.js?v=2.13';
import { getScannerMaxCursor } from './core/slit-geometry.js';
import { Compositor, getExportDimensions } from './core/compositor.js?v=2.17';
import { buildSchemaControls } from './core/ui-builder.js';

import { register as regImpasto } from './modules/brushes/impasto.js';
import { register as regStretch } from './modules/brushes/stretch.js';
import { register as regToner } from './modules/brushes/toner.js?v=2.13';
import { register as regMagnet } from './modules/brushes/magnet.js';
import { register as regWetInk } from './modules/brushes/wet-ink.js';
import { register as regIves } from './modules/brushes/ives-fragment.js?v=2.13';
import { register as regRadialToner } from './modules/brushes/radial-toner.js?v=2.13';
import { register as regAngledLinear } from './modules/scanners/angled-linear.js?v=2.13';
import { register as regNormalArc } from './modules/scanners/normal-arc.js';
import { register as regTerrain, terrainLayerPlugin } from './modules/layers/terrain-layer.js?v=2.14.2';
import { register as regBleed, bleedLayerPlugin } from './modules/layers/bleed-layer.js?v=2.13';
import { register as regPowder, powderLayerPlugin } from './modules/layers/powder-layer.js?v=2.13';
import { register as regShapes, getDefaultShapesParams } from './modules/layers/shapes-layer.js?v=2.13';
import { register as regOptic, getDefaultOpticParams, resolveOpticGeometry } from './modules/layers/optic-layer.js?v=2.14.2';
import { register as regMatrix, getDefaultMatrixParams } from './modules/layers/matrix-layer.js?v=2.17';
import { getDefaultVectorParams } from './modules/layers/vector-renderer.js?v=2.13';
import { HistoryManager } from './core/history.js?v=2.17';
import { loadCustomFontFile, ensureLayerFontsLoaded } from './core/font-manager.js?v=2.17';
import {
  register as regGaze, getDefaultGazeParams, computeGazeAngleDeg,
  resolveGazeTarget, canvasPointToTargetOffset, isGazeTargetUsed, computeGazeProximityAtPoint
} from './modules/layers/gaze-layer.js?v=2.13.2';

regImpasto(registry); regStretch(registry); regToner(registry);
regMagnet(registry); regWetInk(registry);
regIves(registry); regRadialToner(registry);
regAngledLinear(registry); regNormalArc(registry);
regTerrain(registry); regBleed(registry); regPowder(registry); regShapes(registry); regOptic(registry); regMatrix(registry); regGaze(registry);

const app = {
  aspect: 'b1-portrait',
  exportPreset: 'b1-150',
  liveSlice: true,
  liveSliceFrac: 0.24,
  isPlaying: false,
  isInstantRendering: false,
  isExporting: false,
  isPickingGazeTarget: false,
  isPlacingOptic: false,
  matrixPlaying: false,
  matrixAnimLayerId: null,
  matrixRecording: false,
  matrixRecorder: null,
  cancelExportFlag: false,
  viewZoom: 1.0,
  viewPanX: 0,
  viewPanY: 0,
  live: { dirText: '↓ NADOL', isReversed: false, km: 0, totalKm: 0, speed: 0, grade: 0, ele: 0, hr: null, retPct: 84, progress: 0 }
};

const $ = id => document.getElementById(id);
const el = {
  sidebar: $('sidebar'), sidebarTabs: $('sidebarTabs'), fullTrackLen: $('fullTrackLen'), hrStatusBadge: $('hrStatusBadge'),
  gpxDropzone: $('gpxDropzone'), gpxFileInput: $('gpxFileInput'), trackList: $('trackList'),
  btnLoadDefaultGpx: $('btnLoadDefaultGpx'), btnClearCacheGpx: $('btnClearCacheGpx'),
  cropProfileWrap: $('cropProfileWrap'), cropCanvas: $('cropCanvas'), cropSpanLabel: $('cropSpanLabel'),
  cropStartMeters: $('cropStartMeters'), cropEndMeters: $('cropEndMeters'),
  cropStartInput: $('cropStartInput'), cropEndInput: $('cropEndInput'),
  cropStartSlider: $('cropStartSlider'), cropEndSlider: $('cropEndSlider'),
  btnStartMinus: $('btnStartMinus'), btnStartPlus: $('btnStartPlus'), btnEndMinus: $('btnEndMinus'), btnEndPlus: $('btnEndPlus'),
  autoZoomCrop: $('autoZoomCrop'), curveSmoothSlider: $('curveSmoothSlider'), curveSmoothVal: $('curveSmoothVal'),
  rotSlider: $('rotSlider'), rotInput: $('rotInput'), rotVal: $('rotVal'), rotPresets: $('rotPresets'),
  trackZoomSlider: $('trackZoomSlider'), trackZoomInput: $('trackZoomInput'), trackZoomVal: $('trackZoomVal'), trackZoomPresets: $('trackZoomPresets'),
  trackOffsetXSlider: $('trackOffsetXSlider'), trackOffsetXVal: $('trackOffsetXVal'),
  trackOffsetYSlider: $('trackOffsetYSlider'), trackOffsetYVal: $('trackOffsetYVal'),
  btnResetTrackTransform: $('btnResetTrackTransform'),
  layerCountBadge: $('layerCountBadge'), layerList: $('layerList'), addLayerTypeSelect: $('addLayerTypeSelect'),
  btnAddLayer: $('btnAddLayer'), layerInspector: $('layerInspector'),
  aspectSelect: $('aspectSelect'), exportPresetSelect: $('exportPresetSelect'), exportInfoText: $('exportInfoText'),
  btnExportSidebar: $('btnExportSidebar'), btnExportZipSidebar: $('btnExportZipSidebar'), btnExportPsdSidebar: $('btnExportPsdSidebar'), showReticle: $('showReticle'),
  btnSaveJsonSide: $('btnSaveJsonSide'), btnLoadJsonSide: $('btnLoadJsonSide'),
  btnToggleSidebar: $('btnToggleSidebar'), btnPlayPause: $('btnPlayPause'), btnInstant: $('btnInstant'), btnReset: $('btnReset'), btnUndo: $('btnUndo'), btnRedo: $('btnRedo'),
  liveSliceLabel: $('liveSliceLabel'), liveSliceToggle: $('liveSliceToggle'),
  scrubberSlider: $('scrubberSlider'), scrubberPct: $('scrubberPct'),
  btnSaveJson: $('btnSaveJson'), btnLoadJson: $('btnLoadJson'), jsonFileInput: $('jsonFileInput'), btnExportTop: $('btnExportTop'),
  canvasStage: $('canvasStage'), posterFrame: $('posterFrame'), displayCanvas: $('displayCanvas'),
  renderOverlay: $('renderOverlay'), renderStatusText: $('renderStatusText'), renderBarFill: $('renderBarFill'), btnCancelRender: $('btnCancelRender'),
  btnZoomOut: $('btnZoomOut'), btnZoomReset: $('btnZoomReset'), btnZoomIn: $('btnZoomIn'), btnZoomFit: $('btnZoomFit'),
  hudDir: $('hudDir'), hudKm: $('hudKm'), hudSpeed: $('hudSpeed'), hudGrade: $('hudGrade'),
  hudEle: $('hudEle'), hudHr: $('hudHr'), hudRet: $('hudRet'), hudStatus: $('hudStatus'), toast: $('toast')
};

const displayCtx = el.displayCanvas.getContext('2d', { willReadFrequently: false });
const cropCtx = el.cropCanvas.getContext('2d');
const compositor = new Compositor(gpxStore, layerStack);
compositor.onOpticOverscanReady = () => { if (!app.isExporting) compositor.composeToDisplay(displayCtx, true); };

const history = new HistoryManager(40);

function captureHistorySnapshot() {
  for (const lyr of layerStack.getAll()) {
    if (lyr.type === 'slit') hydrateSlitParams(lyr);
  }
  return {
    aspect: app.aspect,
    showReticle: compositor.showReticle,
    activeTrackId: gpxStore.activeTrackId,
    trackStates: gpxStore.tracks.map(t => ({
      id: t.id,
      cropStartM: t.cropStartM,
      cropEndM: t.cropEndM,
      curveSmooth: t.curveSmooth
    })),
    transform: { ...gpxStore.transform },
    layerStack: layerStack.serialize()
  };
}

function updateHistoryButtons() {
  const st = history.getStats();
  if (el.btnUndo) {
    el.btnUndo.disabled = !st.canUndo;
    el.btnUndo.title = st.canUndo ? `Krok späť (Cmd/Ctrl + Z) · ${st.index}/${st.total - 1}` : 'Krok späť (žiadne kroky)';
  }
  if (el.btnRedo) {
    el.btnRedo.disabled = !st.canRedo;
    el.btnRedo.title = st.canRedo ? 'Krok vpred (Cmd/Ctrl + Shift + Z)' : 'Krok vpred (žiadne kroky)';
  }
}

function commitHistory(label = '') {
  if (history.isRestoring || app.isExporting) return;
  history.push(captureHistorySnapshot(), label);
  updateHistoryButtons();
}

const commitHistoryDebounced = debounce(() => commitHistory('Úprava'), 360);

async function applyHistorySnapshot(snap, directionLabel) {
  if (!snap) return;
  history.isRestoring = true;
  app.isPlaying = false;
  updatePlayButton();
  if (app.isPickingGazeTarget) setGazePickMode(false);
  if (app.isPlacingOptic) setOpticPlaceMode(false);

  try {
    const prevAspect = app.aspect;
    const prevTfSig = JSON.stringify(gpxStore.transform);
    const prevTracksSig = JSON.stringify(gpxStore.tracks.map(t => [t.id, t.cropStartM, t.cropEndM, t.curveSmooth]));
    const prevLayersById = new Map(layerStack.getAll().map(l => [l.id, JSON.stringify(l.params)]));

    app.aspect = snap.aspect || app.aspect;
    compositor.showReticle = snap.showReticle !== false;
    el.aspectSelect.value = app.aspect;
    el.showReticle.checked = compositor.showReticle;

    if (Array.isArray(snap.trackStates)) {
      for (const ts of snap.trackStates) {
        const t = gpxStore.getById(ts.id);
        if (t) {
          t.cropStartM = ts.cropStartM ?? t.cropStartM;
          t.cropEndM = ts.cropEndM ?? t.cropEndM;
          t.curveSmooth = ts.curveSmooth ?? t.curveSmooth;
          gpxStore.updateCrop(t.id, t.cropStartM, t.cropEndM, false);
          gpxStore.updateCurveSmooth(t.id, t.curveSmooth, false);
        }
      }
    }
    if (snap.activeTrackId && gpxStore.getById(snap.activeTrackId)) {
      gpxStore.activeTrackId = snap.activeTrackId;
    }
    if (snap.transform) {
      gpxStore.updateTransform(snap.transform, false);
    }

    layerStack.deserialize(snap.layerStack, false);
    for (const lyr of layerStack.getAll()) {
      if (lyr.type === 'slit') hydrateSlitParams(lyr);
    }
    await ensureLayerFontsLoaded(layerStack.getAll());

    syncTrackUi();
    syncTransformUi();
    renderLayerListUI();
    renderLayerInspector();
    updateExportInfoUI();

    const newTfSig = JSON.stringify(gpxStore.transform);
    const newTracksSig = JSON.stringify(gpxStore.tracks.map(t => [t.id, t.cropStartM, t.cropEndM, t.curveSmooth]));
    const geoChanged = (prevAspect !== app.aspect) || (prevTfSig !== newTfSig) || (prevTracksSig !== newTracksSig);

    if (geoChanged) {
      await rebuildAllLayers({ runSliceIfEnabled: true });
    } else {
      for (const lyr of layerStack.getAll()) {
        const prevSig = prevLayersById.get(lyr.id);
        const curSig = JSON.stringify(lyr.params);
        if (prevSig !== curSig) {
          compositor.invalidateLayer(lyr.id);
          if (lyr.type === 'slit') {
            await rebuildSlitLayer(lyr.id, { runSliceIfEnabled: true });
          }
        }
      }
      await refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
    }
    showToast(directionLabel);
  } finally {
    history.isRestoring = false;
    updateHistoryButtons();
  }
}

async function performUndo() {
  if (app.isExporting || app.isInstantRendering || !history.canUndo()) return;
  const snap = history.undo();
  await applyHistorySnapshot(snap, '↶ Krok späť');
}

async function performRedo() {
  if (app.isExporting || app.isInstantRendering || !history.canRedo()) return;
  const snap = history.redo();
  await applyHistorySnapshot(snap, '↷ Krok vpred');
}


let toastTimer = null;
function showToast(msg) {
  el.toast.textContent = msg;
  el.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('show'), 3400);
}
bus.on(EVENTS.TOAST, showToast);

function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function getActiveSlitPair() {
  const layer = layerStack.getPrimarySlitLayer();
  const entry = layer ? compositor.getSlitEntry(layer.id) : null;
  return { layer, entry };
}

function setGazePickMode(active) {
  app.isPickingGazeTarget = !!active;
  if (app.isPickingGazeTarget && app.isPlacingOptic) setOpticPlaceMode(false);
  compositor.isPickingGazeTarget = app.isPickingGazeTarget;
  el.canvasStage.classList.toggle('picking-target', app.isPickingGazeTarget || app.isPlacingOptic);
  const pickBtn = document.getElementById('btnPickGazeTarget');
  if (pickBtn) {
    pickBtn.classList.toggle('active', app.isPickingGazeTarget);
    pickBtn.textContent = app.isPickingGazeTarget ? '⌖ Klikni / ťahaj cieľ na plátne (ESC)' : '⌖ Vybrať cieľ kliknutím na plátno';
  }
  compositor.composeToDisplay(displayCtx, true);
}

function setOpticPlaceMode(active) {
  app.isPlacingOptic = !!active;
  if (app.isPlacingOptic && app.isPickingGazeTarget) setGazePickMode(false);
  compositor.isPlacingOptic = app.isPlacingOptic;
  el.canvasStage.classList.toggle('picking-target', app.isPickingGazeTarget || app.isPlacingOptic);
  const placeBtn = document.getElementById('btnPlaceOptic');
  if (placeBtn) {
    placeBtn.classList.toggle('active', app.isPlacingOptic);
    placeBtn.textContent = app.isPlacingOptic ? '⌖ Klikni OKO a potiahni SMER na plátne (ESC)' : '⌖ Určiť oko a smer myšou na plátne';
  }
  compositor.composeToDisplay(displayCtx, true);
}

function updatePlayButton() {
  const selLyr = layerStack.getSelected();
  if (selLyr && selLyr.type === 'matrix') {
    el.btnPlayPause.textContent = (app.matrixPlaying && app.matrixAnimLayerId === selLyr.id) ? '⏸ Pauza' : '▶ Spustiť';
    return;
  }
  const { entry } = getActiveSlitPair();
  const finished = entry?.isGaze ? !!entry.isFinished : !!entry?.sim?.isFinished;
  el.btnPlayPause.textContent = app.isPlaying ? '⏸ Pauza' : (finished ? '↺ Znova' : '▶ Spustiť');
}


function stopMatrixAnimation(silent = false) {
  app.matrixPlaying = false;
  if (app.matrixRecording && app.matrixRecorder && app.matrixRecorder.state !== 'inactive') {
    try { app.matrixRecorder.stop(); } catch (_e) {}
  }
  const btn = document.getElementById('btnMatAnimPlay');
  if (btn) {
    btn.textContent = '▶ Prehrať trasu';
    btn.classList.remove('active');
  }
  const recBtn = document.getElementById('btnMatAnimRec');
  if (recBtn && !app.matrixRecording) {
    recBtn.textContent = '● Nahrať WebM';
    recBtn.classList.remove('danger');
  }
  if (!silent) updatePlayButton();
}

function toggleMatrixAnimation(layer) {
  if (!layer || layer.type !== 'matrix') return;
  const p = layer.params;
  if ((p.windowPct ?? 100) >= 99.5) {
    p.windowSource = 'full';
    p.windowPct = 22;
    p.windowOffset = 0;
    renderLayerInspector();
    compositor.updateMatrixLayerFast(layer.id);
    compositor.composeToDisplay(displayCtx, true);
    showToast('Aktivované posuvné okno (22 % celej trasy) pre animáciu.');
  }
  if (app.matrixPlaying && app.matrixAnimLayerId === layer.id) {
    stopMatrixAnimation();
    return;
  }
  app.isPlaying = false;
  app.matrixAnimLayerId = layer.id;
  if ((p.windowOffset ?? 0) >= 99.5) p.windowOffset = 0;
  app.matrixPlaying = true;
  const btn = document.getElementById('btnMatAnimPlay');
  if (btn) { btn.textContent = '⏸ Pauza'; btn.classList.add('active'); }
  updatePlayButton();
}

function toggleMatrixVideoRecord(layer) {
  if (!layer || layer.type !== 'matrix') return;
  if (app.matrixRecording) {
    stopMatrixAnimation();
    return;
  }
  if (typeof MediaRecorder === 'undefined' || typeof el.displayCanvas.captureStream !== 'function') {
    showToast('Prehliadač nepodporuje natívne nahrávanie Canvas videa (MediaRecorder).');
    return;
  }
  const p = layer.params;
  if ((p.windowPct ?? 100) >= 99.5) {
    p.windowSource = 'full';
    p.windowPct = 22;
  }
  p.windowOffset = 0;
  compositor.updateMatrixLayerFast(layer.id);
  compositor.composeToDisplay(displayCtx, false);

  const mimeCandidates = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const mimeType = mimeCandidates.find(m => MediaRecorder.isTypeSupported(m)) || '';
  const stream = el.displayCanvas.captureStream(30);
  const chunks = [];
  const recorder = mimeType
    ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 10000000 })
    : new MediaRecorder(stream);

  recorder.ondataavailable = (ev) => { if (ev.data && ev.data.size > 0) chunks.push(ev.data); };
  recorder.onstop = () => {
    app.matrixRecording = false;
    app.matrixRecorder = null;
    stream.getTracks().forEach(t => t.stop());
    const recBtn = document.getElementById('btnMatAnimRec');
    if (recBtn) { recBtn.textContent = '● Nahrať WebM'; recBtn.classList.remove('danger'); }
    if (chunks.length > 0) {
      const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `strbina-matica-${slugify(gpxStore.getActive()?.name || 'trasa')}.webm`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 6000);
      showToast('Video slučka uložená (.webm).');
    }
  };

  app.matrixRecorder = recorder;
  app.matrixRecording = true;
  app.isPlaying = false;
  app.matrixAnimLayerId = layer.id;
  app.matrixPlaying = true;
  recorder.start(100);

  const recBtn = document.getElementById('btnMatAnimRec');
  if (recBtn) { recBtn.textContent = '■ Zastaviť & uložiť'; recBtn.classList.add('danger'); }
  const playBtn = document.getElementById('btnMatAnimPlay');
  if (playBtn) { playBtn.textContent = '⏸ Pauza'; playBtn.classList.add('active'); }
  showToast('Nahrávam animáciu matice (WebM)... Po dojazde na 100 % sa video samo uloží.');
}

function syncHudFromActiveSlit() {
  const { layer, entry } = getActiveSlitPair();
  const track = gpxStore.getById(layer?.params?.trackId);
  app.live.totalKm = track?.activeCropped ? track.activeCropped.lengthM / 1000 : 0;

  if (entry && entry.isGaze) {
    app.live.progress = entry.progress;
    const gp = layer?.params?.gazeParams || getDefaultGazeParams();
    app.live.dirText = '⊿ ZORNÝ KUŽEĽ';
    app.live.isReversed = false;
    const pt = entry.lastPoint;
    if (pt && track?.activeCropped) {
      app.live.km = Math.max(0, (pt.distM - track.activeCropped.startM) / 1000);
      app.live.speed = pt.speed; app.live.grade = pt.grade;
      app.live.ele = pt.eleSmooth; app.live.hr = pt.hr;
      const prox = entry.target ? computeGazeProximityAtPoint(entry.points, pt, entry.target) : 0;
      app.live.retPct = Math.round(computeGazeAngleDeg(pt, gp, prox));
    } else {
      app.live.km = 0;
      app.live.retPct = gp.minAngle ?? 6;
    }
  } else if (entry && entry.sim) {
    app.live.progress = entry.progress;
    app.live.retPct = entry.sim.lastRetPct ?? (layer?.params?.retention ?? 84);
    app.live.dirText = entry.sim.dirText || '↓ NADOL';
    app.live.isReversed = !!entry.sim.isReversed;
    const pt = entry.sim.prevBlade?.pt;
    if (pt && track?.activeCropped) {
      app.live.km = Math.max(0, (pt.distM - track.activeCropped.startM) / 1000);
      app.live.speed = pt.speed; app.live.grade = pt.grade;
      app.live.ele = pt.eleSmooth; app.live.hr = pt.hr;
    } else if (!entry.hasRendered) {
      app.live.km = 0;
    }
  } else {
    app.live.progress = 0;
    app.live.km = 0;
  }
  updatePlayButton();
  updateHud();
}

function updateHud() {
  const { entry } = getActiveSlitPair();
  const finished = entry?.isGaze ? !!entry.isFinished : !!entry?.sim?.isFinished;
  el.hudDir.textContent = app.live.dirText;
  el.hudDir.classList.toggle('rev', app.live.isReversed);
  el.hudKm.textContent = `${app.live.km.toFixed(2)} / ${app.live.totalKm.toFixed(2)}`;
  el.hudSpeed.textContent = `${app.live.speed.toFixed(1)} km/h`;
  el.hudGrade.textContent = `${app.live.grade >= 0 ? '+' : ''}${app.live.grade.toFixed(1)}%`;
  el.hudEle.textContent = `${Math.round(app.live.ele)} m`;
  el.hudHr.textContent = app.live.hr !== null ? `${Math.round(app.live.hr)} bpm` : '—';
  el.hudRet.textContent = entry?.isGaze ? `${app.live.retPct}°` : `${app.live.retPct}%`;

  const pct = Math.round(app.live.progress * 100);
  el.scrubberSlider.value = Math.round(app.live.progress * 1000);
  el.scrubberPct.textContent = `${pct}%`;

  if (app.isExporting) el.hudStatus.textContent = 'EXPORTUJEM B1 (WORKER)';
  else if (app.isPlaying) el.hudStatus.textContent = `SKENUJEM (${pct}%)`;
  else if (finished) el.hudStatus.textContent = 'ULOŽENÉ VO VRSTVE (100%)';
  else if (entry?.isLiveSlice) el.hudStatus.textContent = `ŽIVÝ KÚSOK (${pct}%)`;
  else el.hudStatus.textContent = pct === 0 ? 'PRIPRAVENÉ' : `ULOŽENÉ (${pct}%)`;
}

function syncLiveFromStep(res, track) {
  if (!res) return;
  const b = res.blade;
  if (b && b.pt && track?.activeCropped) {
    app.live.dirText = b.dirText || app.live.dirText;
    app.live.isReversed = !!b.reversed;
    app.live.km = Math.max(0, (b.pt.distM - track.activeCropped.startM) / 1000);
    app.live.totalKm = track.activeCropped.lengthM / 1000;
    app.live.speed = b.pt.speed; app.live.grade = b.pt.grade;
    app.live.ele = b.pt.eleSmooth; app.live.hr = b.pt.hr;
  }
  app.live.retPct = res.retPct ?? app.live.retPct;
  app.live.progress = res.progress ?? app.live.progress;
}

function applyCanvasTransform() {
  el.posterFrame.style.transform = `translate(${app.viewPanX}px, ${app.viewPanY}px) scale(${app.viewZoom})`;
  el.btnZoomReset.textContent = `${Math.round(app.viewZoom * 100)}%`;
}

function setViewZoom(nextZoom, anchorX = null, anchorY = null) {
  const clamped = clamp(nextZoom, 0.3, 6.0);
  if (anchorX !== null && anchorY !== null) {
    const rect = el.canvasStage.getBoundingClientRect();
    const cx = anchorX - (rect.left + rect.width * 0.5), cy = anchorY - (rect.top + rect.height * 0.5);
    const ratio = clamped / app.viewZoom;
    app.viewPanX = cx - (cx - app.viewPanX) * ratio;
    app.viewPanY = cy - (cy - app.viewPanY) * ratio;
  }
  app.viewZoom = clamped;
  if (Math.abs(app.viewZoom - 1.0) < 0.02 && anchorX === null) { app.viewZoom = 1.0; app.viewPanX = 0; app.viewPanY = 0; }
  applyCanvasTransform();
}

function resetViewZoom() { app.viewZoom = 1.0; app.viewPanX = 0; app.viewPanY = 0; applyCanvasTransform(); }

/* ==========================================================================
 * 3. NEDEŠTRUKTÍVNA SPRÁVA SCÉNY, REBUILD JEDNEJ ŠTRBINY & RENDER
 * ========================================================================== */
function ensureDisplayCanvasSize() {
  compositor.setAspect(app.aspect);
  if (el.displayCanvas.width !== compositor.W || el.displayCanvas.height !== compositor.H) {
    el.displayCanvas.width = compositor.W;
    el.displayCanvas.height = compositor.H;
  }
}

/**
 * Nedeštruktívne prekreslenie (viditeľnosť, krytie, blendMode, poradie, nové statické vrstvy).
 * NIKDY nevymaže už vyrenderované vrstvy Štrbina!
 */
let refreshToken = 0;
async function refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted = false } = {}) {
  const token = ++refreshToken;
  ensureDisplayCanvasSize();
  await compositor.ensureAllLayersReady((msg) => { if (msg) el.hudStatus.textContent = msg; });
  if (token !== refreshToken) return;

  if (refreshLiveSliceIfUncommitted && app.liveSlice) {
    const { layer, entry } = getActiveSlitPair();
    if (layer && layer.visible && entry && (!entry.hasRendered || entry.isLiveSlice)) {
      await rebuildSlitLayer(layer.id, { runSliceIfEnabled: true });
      return;
    }
  }

  compositor.composeToDisplay(displayCtx, true);
  syncHudFromActiveSlit();
}

/**
 * Rebuilduje IBA JEDNU vrstvu Štrbina (pri zmene jej vlastných parametrov alebo pri Reštarte).
 * Ostatné vrstvy Štrbina v zásobníku zostávajú 100 % uložené!
 */
async function rebuildSlitLayer(layerId, { runSliceIfEnabled = false } = {}) {
  ensureDisplayCanvasSize();
  const entry = await compositor.initSlitLayer(layerId, {
    forceReset: true,
    onStatus: (msg) => { if (msg) el.hudStatus.textContent = msg; }
  });

  if (entry && entry.isGaze) {
    if (runSliceIfEnabled) {
      compositor.renderGazeEntry(entry, 1.0, false);
    }
    compositor.composeToDisplay(displayCtx, true);
    syncHudFromActiveSlit();
    return;
  }

  if (entry && runSliceIfEnabled && app.liveSlice) {
    runFastLiveSliceOnEntry(entry, app.liveSliceFrac);
  } else {
    compositor.composeToDisplay(displayCtx, true);
    syncHudFromActiveSlit();
  }
}

/**
 * Globálny rebuild pri zmene GPX geometrie (orez, rotácia, zoom trasy, formát plátna).
 */
async function rebuildAllLayers({ runSliceIfEnabled = false } = {}) {
  app.isPlaying = false;
  ensureDisplayCanvasSize();
  compositor.invalidateAll();
  await compositor.ensureAllLayersReady((msg) => { if (msg) el.hudStatus.textContent = msg; });

  for (const lyr of layerStack.getAll()) {
    if (lyr.type === 'slit' && lyr.params?.slitMode === 'gaze' && lyr.visible) {
      const ge = compositor.getSlitEntry(lyr.id);
      if (ge && ge.isGaze && runSliceIfEnabled) compositor.renderGazeEntry(ge, 1.0, false);
    }
  }
  const { entry } = getActiveSlitPair();
  if (entry && !entry.isGaze && runSliceIfEnabled && app.liveSlice) {
    runFastLiveSliceOnEntry(entry, app.liveSliceFrac);
  } else {
    compositor.composeToDisplay(displayCtx, true);
    syncHudFromActiveSlit();
  }
}

const debouncedRebuildActiveSlit = debounce(() => {
  if (app.isPlaying || app.isExporting) return;
  const { layer } = getActiveSlitPair();
  if (layer) rebuildSlitLayer(layer.id, { runSliceIfEnabled: true });
}, 90);

const debouncedRebuildAll = debounce(() => {
  if (!app.isPlaying && !app.isExporting) rebuildAllLayers({ runSliceIfEnabled: true });
}, 90);

const debouncedRefreshStatic = debounce(() => {
  if (!app.isPlaying && !app.isExporting) refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true });
}, 90);

function runFastLiveSliceOnEntry(entry, frac = 0.24) {
  if (!entry || !entry.sim) {
    compositor.composeToDisplay(displayCtx, true);
    return;
  }
  const sim = entry.sim;
  const layer = layerStack.getById(entry.layerId);
  const track = gpxStore.getById(layer?.params?.trackId);
  const targetC = clamp(frac, 0.04, 1.0) * getScannerMaxCursor(sim, sim.scanner);
  const isUnidir = sim.cfg.scannerId === 'angled-linear' && sim.cfg.scannerParams?.directionMode === 'unidirectional';
  const stepSize = isUnidir ? 5 : 3.2;

  const t0 = performance.now();
  let lastRes = null;
  while (sim.cursor < targetC - 0.01 && !sim.isFinished && performance.now() - t0 < 130) {
    lastRes = stepSlitSimulation(sim, Math.min(stepSize, targetC - sim.cursor));
  }
  entry.isLiveSlice = true;
  compositor.syncSlitCanvases(entry);
  if (lastRes) syncLiveFromStep(lastRes, track);
  compositor.composeToDisplay(displayCtx, true);
  updatePlayButton();
  updateHud();
}

async function runInstantRender(targetFrac = 1.0) {
  if (app.isExporting) return;
  const primary = layerStack.getPrimarySlitLayer();
  if (!primary) {
    showToast('V zásobníku nie je žiadna vrstva Štrbina.');
    return;
  }
  if (!primary.visible) {
    layerStack.update(primary.id, { visible: true }, true);
  }

  app.isPlaying = false;
  updatePlayButton();

  ensureDisplayCanvasSize();
  const entry = await compositor.initSlitLayer(primary.id, { forceReset: true });
  if (!entry) return;
  if (entry.isGaze) {
    compositor.renderGazeEntry(entry, clamp(targetFrac, 0, 1), false);
    compositor.composeToDisplay(displayCtx, true);
    renderLayerListUI();
    syncHudFromActiveSlit();
    return;
  }
  if (!entry.sim) return;

  const sim = entry.sim;
  const track = gpxStore.getById(primary.params?.trackId);
  const targetCursor = clamp(targetFrac, 0, 1) * getScannerMaxCursor(sim, sim.scanner);
  if (targetCursor <= 0.01) {
    compositor.composeToDisplay(displayCtx, true);
    syncHudFromActiveSlit();
    return;
  }

  entry.isLiveSlice = false;
  app.isInstantRendering = true;
  el.renderOverlay.classList.remove('hidden');
  el.btnCancelRender.classList.add('hidden');
  el.renderStatusText.textContent = `Renderujem ${primary.name} · 0%...`;
  el.renderBarFill.style.width = '0%';

  const isUnidir = sim.cfg.scannerId === 'angled-linear' && sim.cfg.scannerParams?.directionMode === 'unidirectional';
  const stepSize = isUnidir ? 4 : 2.5;

  function chunk() {
    if (!app.isInstantRendering) return;
    const t0 = performance.now();
    let lastRes = null;
    while (sim.cursor < targetCursor - 0.01 && !sim.isFinished && performance.now() - t0 < 24) {
      lastRes = stepSlitSimulation(sim, Math.min(stepSize, targetCursor - sim.cursor));
    }
    if (lastRes) syncLiveFromStep(lastRes, track);
    const pct = Math.round((sim.cursor / Math.max(1, targetCursor)) * 100);
    el.renderStatusText.textContent = `Renderujem ${primary.name} · ${pct}%...`;
    el.renderBarFill.style.width = `${pct}%`;

    if (sim.cursor < targetCursor - 0.01 && !sim.isFinished) {
      requestAnimationFrame(chunk);
    } else {
      app.isInstantRendering = false;
      entry.isLiveSlice = false;
      compositor.syncSlitCanvases(entry);
      el.renderOverlay.classList.add('hidden');
      compositor.composeToDisplay(displayCtx, true);
      syncHudFromActiveSlit();
    }
  }
  requestAnimationFrame(chunk);
}

/* ==========================================================================
 * 4. MULTI-GPX UI & OREZ 10M
 * ========================================================================== */
function renderTrackListUI() {
  const tracks = gpxStore.tracks, active = gpxStore.getActive();
  el.trackList.innerHTML = '';
  for (const t of tracks) {
    const item = document.createElement('div');
    item.className = `track-item ${t.id === active?.id ? 'active' : ''}`;
    item.innerHTML = `<div class="track-item-info"><div class="track-item-name">${escapeHtml(t.name)}</div><div class="track-item-meta">${(t.totalRoundedM / 1000).toFixed(2)} km · ${t.points.length} bodov ${t.hasHr ? '· HR' : ''}</div></div>`;
    item.addEventListener('click', () => { gpxStore.setActive(t.id); syncTrackUi(); });
    if (tracks.length > 1) {
      const del = document.createElement('button');
      del.className = 'icon-btn danger'; del.textContent = '✕';
      del.addEventListener('click', (e) => {
        e.stopPropagation(); gpxStore.removeTrack(t.id); persistTracksToIndexedDb();
        syncTrackUi(); renderLayerInspector(); rebuildAllLayers({ runSliceIfEnabled: true });
      });
      item.appendChild(del);
    }
    el.trackList.appendChild(item);
  }
}

function drawCropProfile() {
  const trk = gpxStore.getActive();
  if (!trk) return;
  const rect = el.cropProfileWrap.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const W = Math.max(200, Math.round(rect.width)), H = Math.max(54, Math.round(rect.height));
  el.cropCanvas.width = W * dpr; el.cropCanvas.height = H * dpr;
  cropCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  cropCtx.fillStyle = '#0e1014'; cropCtx.fillRect(0, 0, W, H);

  const pts = trk.points, total = Math.max(10, trk.totalDistM);
  let minE = Infinity, maxE = -Infinity;
  for (const p of pts) { if (p.eleSmooth < minE) minE = p.eleSmooth; if (p.eleSmooth > maxE) maxE = p.eleSmooth; }
  const eSpan = Math.max(10, maxE - minE);
  const xOf = d => (d / total) * W, yOf = e => H - 8 - ((e - minE) / eSpan) * (H - 18);

  cropCtx.beginPath(); cropCtx.moveTo(0, H);
  for (const p of pts) cropCtx.lineTo(xOf(p.distM), yOf(p.eleSmooth));
  cropCtx.lineTo(W, H); cropCtx.closePath();
  cropCtx.fillStyle = 'rgba(148,163,184,0.14)'; cropCtx.fill();

  const sx = xOf(trk.cropStartM), ex = xOf(trk.cropEndM);
  cropCtx.save(); cropCtx.beginPath(); cropCtx.rect(sx, 0, Math.max(2, ex - sx), H); cropCtx.clip();
  cropCtx.beginPath(); cropCtx.moveTo(0, H);
  for (const p of pts) cropCtx.lineTo(xOf(p.distM), yOf(p.eleSmooth));
  cropCtx.lineTo(W, H); cropCtx.closePath();
  cropCtx.fillStyle = 'rgba(249,115,22,0.28)'; cropCtx.fill();
  cropCtx.beginPath();
  pts.forEach((p, i) => { if (i === 0) cropCtx.moveTo(xOf(p.distM), yOf(p.eleSmooth)); else cropCtx.lineTo(xOf(p.distM), yOf(p.eleSmooth)); });
  cropCtx.strokeStyle = '#f97316'; cropCtx.lineWidth = 1.6; cropCtx.stroke();
  cropCtx.restore();
  cropCtx.fillStyle = '#f97316';
  cropCtx.fillRect(Math.max(0, sx - 1), 0, 2, H); cropCtx.fillRect(Math.min(W - 2, ex - 1), 0, 2, H);
}

function syncTrackUi() {
  const trk = gpxStore.getActive();
  renderTrackListUI();
  if (!trk) return;
  el.fullTrackLen.textContent = `${(trk.totalRoundedM / 1000).toFixed(2)} km`;
  el.hrStatusBadge.textContent = trk.hasHr ? 'HR: AKTÍVNY' : 'HR: CHÝBA';
  el.hrStatusBadge.className = `badge ${trk.hasHr ? 'ok' : 'warn'}`;
  const maxM = trk.totalRoundedM;
  el.cropStartSlider.max = maxM; el.cropEndSlider.max = maxM;
  el.cropStartSlider.value = trk.cropStartM; el.cropEndSlider.value = trk.cropEndM;
  el.cropStartInput.max = (maxM / 1000).toFixed(2); el.cropEndInput.max = (maxM / 1000).toFixed(2);
  el.cropStartInput.value = (trk.cropStartM / 1000).toFixed(2); el.cropEndInput.value = (trk.cropEndM / 1000).toFixed(2);
  el.cropStartMeters.textContent = `${trk.cropStartM} m`; el.cropEndMeters.textContent = `${trk.cropEndM} m`;
  el.cropSpanLabel.textContent = `${(trk.cropStartM / 1000).toFixed(2)} – ${(trk.cropEndM / 1000).toFixed(2)} km`;
  el.curveSmoothSlider.value = trk.curveSmooth; el.curveSmoothVal.textContent = `${trk.curveSmooth}%`;
  drawCropProfile();
}

function syncTransformUi() {
  const tf = gpxStore.transform;
  el.autoZoomCrop.checked = tf.autoZoomCrop;
  el.rotSlider.value = tf.rotationDeg; el.rotInput.value = tf.rotationDeg; el.rotVal.textContent = `${tf.rotationDeg}°`;
  el.rotPresets.querySelectorAll('.rot-preset').forEach(b => b.classList.toggle('active', Number(b.dataset.deg) === tf.rotationDeg));
  el.trackZoomSlider.value = tf.trackZoom; el.trackZoomInput.value = tf.trackZoom; el.trackZoomVal.textContent = `${tf.trackZoom}%`;
  el.trackZoomPresets.querySelectorAll('.tz-preset').forEach(b => b.classList.toggle('active', Number(b.dataset.zoom) === tf.trackZoom));
  el.trackOffsetXSlider.value = tf.trackOffsetX; el.trackOffsetXVal.textContent = `${tf.trackOffsetX > 0 ? '+' : ''}${tf.trackOffsetX}%`;
  el.trackOffsetYSlider.value = tf.trackOffsetY; el.trackOffsetYVal.textContent = `${tf.trackOffsetY > 0 ? '+' : ''}${tf.trackOffsetY}%`;
}

async function persistTracksToIndexedDb() {
  await saveStoredTracks(gpxStore.tracks.map(t => ({
    id: t.id, name: t.name, rawPts: t.rawPts, cropStartM: t.cropStartM, cropEndM: t.cropEndM, curveSmooth: t.curveSmooth
  })));
}

/* ==========================================================================
 * 5. ZÁSOBNÍK VRSTIEV & DYNAMICKÝ INSPEKTOR (NEDEŠTRUKTÍVNE PREPÍNANIE)
 * ========================================================================== */
function renderLayerListUI() {
  const layers = layerStack.getAll(), sel = layerStack.getSelected();
  el.layerCountBadge.textContent = String(layers.length);
  el.layerList.innerHTML = '';

  for (let i = layers.length - 1; i >= 0; i--) {
    const lyr = layers[i], meta = LAYER_TYPE_META[lyr.type] || { tag: 'LYR' };
    const row = document.createElement('div');
    row.className = `layer-row ${lyr.id === sel?.id ? 'selected' : ''} ${lyr.visible ? '' : 'muted'}`;

    const mkBtn = (txt, title, cls, disabled, fn) => {
      const b = document.createElement('button');
      b.className = cls; b.textContent = txt; b.title = title; b.disabled = disabled;
      b.addEventListener('click', (e) => { e.stopPropagation(); fn(); });
      return b;
    };

    // Viditeľnosť: NEDEŠTRUKTÍVNA — vyrenderovaný obraz zostáva uložený vo vrstve!
    const visBtn = mkBtn(lyr.visible ? '◉' : '○', 'Viditeľnosť vrstvy', 'icon-btn', false, () => {
      layerStack.update(lyr.id, { visible: !lyr.visible }, true);
      refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
    });

    const tag = document.createElement('span');
    tag.className = 'layer-type-tag';
    tag.textContent = (lyr.type === 'slit' && lyr.params?.slitMode === 'gaze') ? 'KUŽ' : meta.tag;

    const name = document.createElement('span');
    name.className = 'layer-name';
    // Pri vrstve Štrbina ukážeme malý indikátor, ak už má uložený obraz
    const slitEntry = lyr.type === 'slit' ? compositor.getSlitEntry(lyr.id) : null;
    const pctTag = (slitEntry && slitEntry.hasRendered && !slitEntry.isLiveSlice)
      ? ` (${Math.round(slitEntry.progress * 100)}%)`
      : '';
    name.textContent = `${lyr.name}${pctTag}`;

    const actions = document.createElement('div');
    actions.className = 'layer-actions';
    actions.append(
      mkBtn('↑', 'Vyššie', 'icon-btn', i === layers.length - 1, () => {
        layerStack.move(lyr.id, +1);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
      }),
      mkBtn('↓', 'Nižšie', 'icon-btn', i === 0, () => {
        layerStack.move(lyr.id, -1);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
      }),
      mkBtn('⧉', 'Duplikovať', 'icon-btn', false, () => {
        const copy = layerStack.duplicate(lyr.id);
        if (copy && lyr.type === 'slit') compositor.cloneSlitEntry(lyr.id, copy.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
      }),
      mkBtn('✕', 'Zmazať', 'icon-btn danger', layers.length <= 1, () => {
        compositor.invalidateLayer(lyr.id);
        layerStack.remove(lyr.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
      })
    );

    row.append(visBtn, tag, name, actions);
    row.addEventListener('click', () => {
      app.isPlaying = false;
      layerStack.select(lyr.id);
      compositor.composeToDisplay(displayCtx, true);
      syncHudFromActiveSlit();
    });
    el.layerList.appendChild(row);
  }
}

function buildTrackSelectorHtml(selectedTrackId) {
  return [`<option value="">Aktívna GPX trasa</option>`]
    .concat(gpxStore.tracks.map(t => `<option value="${t.id}" ${t.id === selectedTrackId ? 'selected' : ''}>${escapeHtml(t.name)}</option>`))
    .join('');
}

function renderLayerInspector() {
  const layer = layerStack.getSelected();
  el.layerInspector.innerHTML = '';
  if (!layer) return;
  const meta = LAYER_TYPE_META[layer.type] || { label: layer.type, defaultName: 'Vrstva' };

  const commonSec = document.createElement('div');
  commonSec.className = 'section';
  commonSec.innerHTML = `
    <div class="section-head"><span class="section-title"><span class="section-num">★</span>${escapeHtml(meta.label)}</span><span class="mono-small">${layer.id.slice(0, 10)}</span></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Názov vrstvy</label><input type="text" id="inspLayerName" value="${escapeHtml(layer.name)}" /></div>
    <div class="grid-2" style="margin-top: 8px;">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Krytie</label><span class="control-val" id="inspOpacityVal">${layer.opacity}%</span></div>
        <input type="range" id="inspOpacity" min="0" max="100" step="1" value="${layer.opacity}" />
      </div>
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:5px;">Prelínanie</label>
        <select id="inspBlend">${BLEND_MODES.map(m => `<option value="${m.value}" ${m.value === layer.blendMode ? 'selected' : ''}>${m.label}</option>`).join('')}</select>
      </div>
    </div>
  `;
  el.layerInspector.appendChild(commonSec);

  commonSec.querySelector('#inspLayerName').addEventListener('change', (e) => {
    layerStack.update(layer.id, { name: e.target.value.trim() || meta.defaultName }, true);
  });
  // Krytie aj Blend Mode sú 100 % nedeštruktívne — len okamžite prekomponujú uložené vrstvy!
  commonSec.querySelector('#inspOpacity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    commonSec.querySelector('#inspOpacityVal').textContent = `${v}%`;
    layerStack.update(layer.id, { opacity: v });
    compositor.composeToDisplay(displayCtx, true);
  });
  commonSec.querySelector('#inspBlend').addEventListener('change', (e) => {
    layerStack.update(layer.id, { blendMode: e.target.value });
    compositor.composeToDisplay(displayCtx, true);
  });

  if (layer.type === 'slit') renderSlitInspector(layer);
  else if (layer.type === 'terrain') renderTerrainInspector(layer);
  else if (layer.type === 'bleed') renderBleedInspector(layer);
  else if (layer.type === 'powder') renderPowderInspector(layer);
  else if (layer.type === 'shapes') renderShapesInspector(layer);
  else if (layer.type === 'optic') renderOpticInspector(layer);
  else if (layer.type === 'matrix') renderMatrixInspector(layer);
  else if (layer.type === 'image') renderImageInspector(layer);
  else if (layer.type === 'paper') renderPaperInspector(layer);
  else if (layer.type === 'vector') renderVectorInspector(layer);
  else if (layer.type === 'footer') renderFooterInspector(layer);
}

function mergeDefaultsInPlace(target, defaults) {
  if (!target || !defaults || typeof defaults !== 'object') return target;
  for (const [k, v] of Object.entries(defaults)) {
    if (target[k] === undefined) target[k] = v;
  }
  return target;
}

function hydrateSlitParams(layer) {
  if (!layer || layer.type !== 'slit') return;
  const p = layer.params;
  if (!p.slitMode) p.slitMode = 'slit';
  if (!p.brushParams || typeof p.brushParams !== 'object') p.brushParams = {};
  if (!p.scannerParams || typeof p.scannerParams !== 'object') p.scannerParams = {};
  if (!p.gazeParams || typeof p.gazeParams !== 'object') p.gazeParams = {};
  mergeDefaultsInPlace(p.brushParams, registry.getDefaults('brushes', p.brushId));
  mergeDefaultsInPlace(p.scannerParams, registry.getDefaults('scanners', p.scannerId));
  mergeDefaultsInPlace(p.gazeParams, getDefaultGazeParams());
}

function renderPaletteSectionForSlitLayer(layer, rebuildThis) {
  const p = layer.params;
  const isGaze = p.slitMode === 'gaze';
  const sec3 = document.createElement('div');
  sec3.className = 'section';
  const cc = p.customColors || { bg: '#f3efe6', c0: '#18181b', c1: '#be123c', c2: '#f97316', c3: '#facc15' };
  const en = p.enabledStops || [true, true, true, true];
  const curMetric = isGaze ? (p.gazeParams.gazeColorMetric || 'speed') : (p.colorMetric || 'grade');

  sec3.innerHTML = `
    <div class="section-head"><span class="section-title">${isGaze ? 'Paleta &amp; Farebné mapovanie lúčov' : 'Paleta GPX pigmentu &amp; Stopa'}</span></div>
    <div class="palette-grid" id="slitPaletteGrid">
      ${Object.keys(DEFAULT_PALETTES).map(k => {
        const pal = DEFAULT_PALETTES[k];
        return `<button class="palette-btn ${p.palette === k ? 'active' : ''}" data-pal="${k}"><div class="palette-swatches"><span style="background:${rgbToHex(pal.bg)}"></span><span style="background:${rgbToHex(pal.stops[0])}"></span><span style="background:${rgbToHex(pal.stops[1])}"></span><span style="background:${rgbToHex(pal.stops[2])}"></span></div><span class="palette-name">${pal.name}</span></button>`;
      }).join('')}
      <button class="palette-btn ${p.palette === 'custom' ? 'active' : ''}" data-pal="custom"><div class="palette-swatches" id="slitCustomSwatch"><span style="background:${cc.bg}"></span><span style="background:${cc.c0}"></span><span style="background:${cc.c1}"></span><span style="background:${cc.c2}"></span></div><span class="palette-name">Vlastná</span></button>
    </div>
    <div class="control-row" style="margin-top:6px; margin-bottom:2px;"><span class="control-label">Uzly palety</span><span class="mono-small">klik na názov = zap/vyp</span></div>
    <div class="custom-colors-grid" id="slitColorsGrid">
      <div class="color-slot"><input type="color" id="scBg" value="${cc.bg}" /><span>Papier</span></div>
      ${['Min', 'Str 1', 'Str 2', 'Max'].map((lbl, idx) => `<div class="color-slot ${en[idx] ? '' : 'off'}" data-stop-slot="${idx}"><input type="color" id="scC${idx}" value="${cc['c' + idx]}" /><button type="button" class="color-toggle ${en[idx] ? 'active' : ''}" data-stop="${idx}"><span class="stop-dot"></span>${lbl}</button></div>`).join('')}
    </div>
    <div class="control-group" style="margin-top:10px;"><label class="control-label" style="display:block; margin-bottom:4px;">Farebné mapovanie GPX</label>
      <select id="slitColorMetric">
        <option value="speed" ${curMetric === 'speed' ? 'selected' : ''}>Rýchlosť (km/h)</option>
        <option value="decel" ${curMetric === 'decel' ? 'selected' : ''}>Spomalenie Δv (brzdné zóny)</option>
        <option value="ele" ${curMetric === 'ele' ? 'selected' : ''}>Nadmorská výška (m)</option>
        <option value="grade" ${curMetric === 'grade' ? 'selected' : ''}>Sklon terénu (%)</option>
        <option value="hr" ${curMetric === 'hr' ? 'selected' : ''}>Srdcový tep (bpm)</option>
        ${isGaze ? '' : `<option value="curvature" ${curMetric === 'curvature' ? 'selected' : ''}>Krivosť zákrut</option>`}
        <option value="mono" ${curMetric === 'mono' ? 'selected' : ''}>Monochromatická</option>
      </select>
    </div>
    ${isGaze ? '' : `<div class="control-group"><div class="control-row"><label class="control-label">Hrúbka zdrojovej GPX stopy</label><span class="control-val" id="slitStrokeVal">${p.strokeWidth} px</span></div><input type="range" id="slitStroke" min="2" max="36" value="${p.strokeWidth}" /></div>`}
  `;
  el.layerInspector.appendChild(sec3);

  sec3.querySelector('#slitPaletteGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-btn'); if (!btn) return;
    p.palette = btn.dataset.pal;
    if (p.palette !== 'custom') {
      const pal = DEFAULT_PALETTES[p.palette];
      p.customColors = { bg: rgbToHex(pal.bg), c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]), c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3]) };
      const paper = layerStack.getPaperLayer();
      if (paper) { paper.params.color = p.customColors.bg; compositor.invalidateLayer(paper.id); }
    }
    renderLayerInspector(); rebuildThis();
  });

  ['scBg', 'scC0', 'scC1', 'scC2', 'scC3'].forEach(cid => {
    sec3.querySelector(`#${cid}`).addEventListener('input', () => {
      p.customColors = {
        bg: sec3.querySelector('#scBg').value, c0: sec3.querySelector('#scC0').value,
        c1: sec3.querySelector('#scC1').value, c2: sec3.querySelector('#scC2').value, c3: sec3.querySelector('#scC3').value
      };
      p.palette = 'custom';
      const paper = layerStack.getPaperLayer();
      if (paper && cid === 'scBg') {
        paper.params.color = p.customColors.bg;
        compositor.invalidateLayer(paper.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
        return;
      }
      sec3.querySelectorAll('.palette-btn').forEach(b => b.classList.toggle('active', b.dataset.pal === 'custom'));
      const spans = sec3.querySelectorAll('#slitCustomSwatch span');
      [p.customColors.bg, p.customColors.c0, p.customColors.c1, p.customColors.c2].forEach((col, i) => { if (spans[i]) spans[i].style.background = col; });
      debouncedRebuildActiveSlit();
    });
  });

  sec3.querySelector('#slitColorsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.color-toggle'); if (!btn) return;
    const idx = Number(btn.dataset.stop);
    if (p.enabledStops[idx] && p.enabledStops.filter(Boolean).length <= 1) { showToast('Aspoň jedna farba musí zostať zapnutá.'); return; }
    p.enabledStops[idx] = !p.enabledStops[idx]; renderLayerInspector(); rebuildThis();
  });

  sec3.querySelector('#slitColorMetric').addEventListener('change', (e) => {
    if (isGaze) p.gazeParams.gazeColorMetric = e.target.value;
    else p.colorMetric = e.target.value;
    rebuildThis();
  });

  const strokeInp = sec3.querySelector('#slitStroke');
  if (strokeInp) {
    strokeInp.addEventListener('input', (e) => {
      p.strokeWidth = +e.target.value;
      sec3.querySelector('#slitStrokeVal').textContent = `${p.strokeWidth} px`;
      debouncedRebuildActiveSlit();
    });
  }
}

function renderGazeInspector(layer, rebuildThis) {
  const p = layer.params;
  const gp = p.gazeParams;

  const liveRedrawGaze = (reinitUnderlay = false) => {
    const entry = compositor.getSlitEntry(layer.id);
    if (!reinitUnderlay && entry && entry.isGaze) {
      const frac = entry.hasRendered ? entry.progress : 1.0;
      compositor.renderGazeEntry(entry, frac, false);
      compositor.ensureStaticCaches().then(() => {
        compositor.composeToDisplay(displayCtx, true);
        syncHudFromActiveSlit();
      });
    } else {
      rebuildThis();
    }
  };

  const usesTarget = isGazeTargetUsed(gp);
  const isForwardOnly = !usesTarget;
  const usesLookAhead = gp.directionMode === 'track-forward' || gp.directionMode === 'hybrid';
  const usesPullCurve = gp.directionMode === 'hybrid' || gp.angleDriver === 'proximity-brake' || gp.angleDriver === 'proximity-pure';

  // Sekcia A: Smer pohľadu & Cieľový bod T
  const secT = document.createElement('div');
  secT.className = 'section';
  secT.innerHTML = `
    <div class="section-head">
      <span class="section-title">Smer pohľadu &amp; Cieľ T</span>
      <button id="btnResetGazeTarget" class="sm ${isForwardOnly ? 'hidden' : ''}" title="Vrátiť cieľ na kotviaci bod">↺ Reset T</button>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label>
      <select id="gazeTrackSel">${buildTrackSelectorHtml(p.trackId)}</select>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Kam smeruje zorné pole</label>
      <select id="gazeDirModeSel">
        <option value="target" ${gp.directionMode === 'target' ? 'selected' : ''}>K cieľu T (Harbor Gaze)</option>
        <option value="track-forward" ${gp.directionMode === 'track-forward' ? 'selected' : ''}>Priamo po trase (smer jazdy)</option>
        <option value="hybrid" ${gp.directionMode === 'hybrid' ? 'selected' : ''}>Kombinovaný (po trase → príťah k cieľu T)</option>
      </select>
    </div>

    <div class="control-group ${usesLookAhead ? '' : 'hidden'}" id="gazeLookAheadWrap">
      <div class="control-row"><label class="control-label">Výhľad dopredu po trase</label><span class="control-val" id="gazeLookAheadVal">${gp.lookAhead ?? 6} b.</span></div>
      <input type="range" id="gazeLookAhead" min="0" max="30" step="1" value="${gp.lookAhead ?? 6}" />
    </div>

    <div class="control-group ${usesPullCurve ? '' : 'hidden'}" id="gazePullCurveWrap">
      <div class="control-row"><label class="control-label">Krivka príťahu k cieľu T</label><span class="control-val" id="gazePullCurveVal">${Number(gp.targetPullCurve ?? 1.8).toFixed(1)}×</span></div>
      <input type="range" id="gazePullCurve" min="0.5" max="4.0" step="0.1" value="${gp.targetPullCurve ?? 1.8}" />
    </div>

    <div id="gazeTargetControls" class="${isForwardOnly ? 'hidden' : ''}">
      <div class="control-group control-divider">
        <label class="control-label" style="display:block; margin-bottom:4px;">Východiskové ukotvenie cieľa T</label>
        <select id="gazeAnchorSel">
          <option value="track-end" ${gp.targetAnchor === 'track-end' ? 'selected' : ''}>Koniec GPX trasy (prístav / cieľ)</option>
          <option value="lowest-point" ${gp.targetAnchor === 'lowest-point' ? 'selected' : ''}>Najnižší výškový bod zjazdu</option>
          <option value="canvas-center" ${gp.targetAnchor === 'canvas-center' ? 'selected' : ''}>Stred plátna</option>
        </select>
      </div>
      <div class="offset-grid">
        <div>
          <div class="control-row"><label class="control-label">Pozícia cieľa X</label><span class="control-val" id="gazeOffXVal">${gp.targetOffsetX > 0 ? '+' : ''}${gp.targetOffsetX}%</span></div>
          <input type="range" id="gazeOffX" min="-100" max="100" step="0.5" value="${gp.targetOffsetX}" />
        </div>
        <div>
          <div class="control-row"><label class="control-label">Pozícia cieľa Y</label><span class="control-val" id="gazeOffYVal">${gp.targetOffsetY > 0 ? '+' : ''}${gp.targetOffsetY}%</span></div>
          <input type="range" id="gazeOffY" min="-100" max="100" step="0.5" value="${gp.targetOffsetY}" />
        </div>
      </div>
      <button id="btnPickGazeTarget" class="${app.isPickingGazeTarget ? 'active' : ''}" style="width:100%; margin-top:8px;">
        ${app.isPickingGazeTarget ? '⌖ Klikni / ťahaj cieľ na plátne (ESC)' : '⌖ Vybrať cieľ kliknutím na plátno'}
      </button>
      <div class="control-group control-divider ${gp.directionMode === 'target' ? '' : 'hidden'}" id="gazeApexWrap">
        <label class="control-label" style="display:block; margin-bottom:4px;">Orientácia zorného klinu</label>
        <select id="gazeApexMode">
          <option value="rider-to-target" ${gp.apexMode !== 'target-to-rider' ? 'selected' : ''}>Špička v bode GPX → rozširuje sa k cieľu T</option>
          <option value="target-to-rider" ${gp.apexMode === 'target-to-rider' ? 'selected' : ''}>Špička v cieli T → základňa sleduje jazdca</option>
        </select>
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secT);

  secT.querySelector('#gazeTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; rebuildThis(); });
  secT.querySelector('#gazeDirModeSel').addEventListener('change', (e) => {
    gp.directionMode = e.target.value;
    if (!isGazeTargetUsed(gp) && app.isPickingGazeTarget) setGazePickMode(false);
    renderLayerInspector();
    liveRedrawGaze(false);
  });
  secT.querySelector('#gazeLookAhead').addEventListener('input', (e) => {
    gp.lookAhead = +e.target.value;
    secT.querySelector('#gazeLookAheadVal').textContent = `${gp.lookAhead} b.`;
    liveRedrawGaze(false);
  });
  secT.querySelector('#gazePullCurve').addEventListener('input', (e) => {
    gp.targetPullCurve = +e.target.value;
    secT.querySelector('#gazePullCurveVal').textContent = `${gp.targetPullCurve.toFixed(1)}×`;
    liveRedrawGaze(false);
  });
  secT.querySelector('#gazeAnchorSel').addEventListener('change', (e) => {
    gp.targetAnchor = e.target.value; gp.targetOffsetX = 0; gp.targetOffsetY = 0;
    renderLayerInspector(); liveRedrawGaze(false);
  });
  secT.querySelector('#gazeOffX').addEventListener('input', (e) => {
    gp.targetOffsetX = Number(e.target.value);
    secT.querySelector('#gazeOffXVal').textContent = `${gp.targetOffsetX > 0 ? '+' : ''}${gp.targetOffsetX}%`;
    liveRedrawGaze(false);
  });
  secT.querySelector('#gazeOffY').addEventListener('input', (e) => {
    gp.targetOffsetY = Number(e.target.value);
    secT.querySelector('#gazeOffYVal').textContent = `${gp.targetOffsetY > 0 ? '+' : ''}${gp.targetOffsetY}%`;
    liveRedrawGaze(false);
  });
  secT.querySelector('#btnPickGazeTarget').addEventListener('click', () => {
    setGazePickMode(!app.isPickingGazeTarget);
    if (app.isPickingGazeTarget) showToast('Klikni alebo potiahni priamo na plátne pre umiestnenie cieľa T.');
  });
  secT.querySelector('#btnResetGazeTarget').addEventListener('click', () => {
    gp.targetOffsetX = 0; gp.targetOffsetY = 0;
    renderLayerInspector(); liveRedrawGaze(false);
  });
  secT.querySelector('#gazeApexMode').addEventListener('change', (e) => { gp.apexMode = e.target.value; liveRedrawGaze(false); });

  // Sekcia B: Sústredenie pri brzdení / Tunelové videnie & Geometria
  const secG = document.createElement('div');
  secG.className = 'section';
  secG.innerHTML = `
    <div class="section-head"><span class="section-title">Šírka zorného poľa &amp; Geometria</span></div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Šírku kužeľa (uhol α) riadi</label>
      <select id="gazeAngleDriver">
        <option value="proximity-brake" ${gp.angleDriver === 'proximity-brake' ? 'selected' : ''}>Blízkosť k cieľu T + brzdenie (kombinácia)</option>
        <option value="proximity-pure" ${gp.angleDriver === 'proximity-pure' ? 'selected' : ''}>Čistá blízkosť k cieľu T</option>
        <option value="braking-narrow" ${(gp.angleDriver || 'braking-narrow') === 'braking-narrow' ? 'selected' : ''}>Brzdenie &amp; zákruta zužujú kužeľ (sústredenie)</option>
        <option value="braking-pure" ${gp.angleDriver === 'braking-pure' ? 'selected' : ''}>Iba brzdenie Δv zužuje kužeľ</option>
        <option value="speed-tunnel" ${gp.angleDriver === 'speed-tunnel' ? 'selected' : ''}>Vysoká rýchlosť zužuje kužeľ (tunelové videnie)</option>
        <option value="slow-narrow" ${gp.angleDriver === 'slow-narrow' ? 'selected' : ''}>Nízka rýchlosť zužuje kužeľ</option>
      </select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Min uhol (° — zúžené sústredenie)</label><span class="control-val" id="gazeMinAngVal">${gp.minAngle}°</span></div>
      <input type="range" id="gazeMinAng" min="1" max="45" step="1" value="${gp.minAngle}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Max uhol (° — otvorené zorné pole)</label><span class="control-val" id="gazeMaxAngVal">${gp.maxAngle}°</span></div>
      <input type="range" id="gazeMaxAng" min="10" max="140" step="1" value="${gp.maxAngle}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Dĺžka / dosah lúča</label><span class="control-val" id="gazeReachVal">${gp.rayReach}%</span></div>
      <input type="range" id="gazeReach" min="10" max="180" step="2" value="${gp.rayReach}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Krok vzorkovania GPX</label><span class="control-val" id="gazeStepVal">${gp.sampleStep}</span></div>
      <input type="range" id="gazeStep" min="1" max="30" step="1" value="${gp.sampleStep}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Odozva zúženia</label><span class="control-val" id="gazeCurveVal">${Number(gp.angleCurve).toFixed(2)}×</span></div>
      <input type="range" id="gazeCurve" min="0.4" max="3.0" step="0.05" value="${gp.angleCurve}" />
    </div>
  `;
  el.layerInspector.appendChild(secG);

  secG.querySelector('#gazeAngleDriver').addEventListener('change', (e) => {
    gp.angleDriver = e.target.value;
    if (!isGazeTargetUsed(gp) && app.isPickingGazeTarget) setGazePickMode(false);
    renderLayerInspector();
    liveRedrawGaze(false);
  });
  secG.querySelector('#gazeMinAng').addEventListener('input', (e) => {
    gp.minAngle = +e.target.value;
    if (gp.maxAngle < gp.minAngle) { gp.maxAngle = gp.minAngle; secG.querySelector('#gazeMaxAng').value = gp.maxAngle; secG.querySelector('#gazeMaxAngVal').textContent = `${gp.maxAngle}°`; }
    secG.querySelector('#gazeMinAngVal').textContent = `${gp.minAngle}°`;
    liveRedrawGaze(false);
  });
  secG.querySelector('#gazeMaxAng').addEventListener('input', (e) => {
    gp.maxAngle = +e.target.value;
    if (gp.minAngle > gp.maxAngle) { gp.minAngle = gp.maxAngle; secG.querySelector('#gazeMinAng').value = gp.minAngle; secG.querySelector('#gazeMinAngVal').textContent = `${gp.minAngle}°`; }
    secG.querySelector('#gazeMaxAngVal').textContent = `${gp.maxAngle}°`;
    liveRedrawGaze(false);
  });
  secG.querySelector('#gazeReach').addEventListener('input', (e) => { gp.rayReach = +e.target.value; secG.querySelector('#gazeReachVal').textContent = `${gp.rayReach}%`; liveRedrawGaze(false); });
  secG.querySelector('#gazeStep').addEventListener('input', (e) => { gp.sampleStep = +e.target.value; secG.querySelector('#gazeStepVal').textContent = `${gp.sampleStep}`; liveRedrawGaze(false); });
  secG.querySelector('#gazeCurve').addEventListener('input', (e) => { gp.angleCurve = +e.target.value; secG.querySelector('#gazeCurveVal').textContent = `${gp.angleCurve.toFixed(2)}×`; liveRedrawGaze(false); });

  // Sekcia C: Mäkké rozmazanie okrajov, akumulácia & podklad
  const secV = document.createElement('div');
  secV.className = 'section';
  secV.innerHTML = `
    <div class="section-head"><span class="section-title">Rozmazanie okrajov, Hairlines &amp; Podklad</span></div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Rozmazanie okrajov kužeľa</label><span class="control-val" id="gazeEdgeSoftVal">${gp.edgeSoftness ?? 75}%</span></div>
      <input type="range" id="gazeEdgeSoft" min="0" max="100" step="2" value="${gp.edgeSoftness ?? 75}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Krytie jedného lúča (akumulácia)</label><span class="control-val" id="gazeWedgeOpVal">${gp.wedgeOpacity}%</span></div>
      <input type="range" id="gazeWedgeOp" min="2" max="65" step="1" value="${gp.wedgeOpacity}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Úbytok krytia pozdĺž lúča (Falloff)</label><span class="control-val" id="gazeFalloffVal">${Number(gp.falloff).toFixed(2)}</span></div>
      <input type="range" id="gazeFalloff" min="0.4" max="4.0" step="0.05" value="${gp.falloff}" />
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Miešanie prekrývajúcich sa lúčov</label>
      <select id="gazeWedgeBlend">
        <option value="screen" ${gp.wedgeBlend === 'screen' ? 'selected' : ''}>Závoj (screen — tmavé pozadie)</option>
        <option value="lighter" ${gp.wedgeBlend === 'lighter' ? 'selected' : ''}>Aditívne svetlo (lighter — maják)</option>
        <option value="multiply" ${gp.wedgeBlend === 'multiply' ? 'selected' : ''}>Násobenie (multiply — svetlý papier)</option>
        <option value="source-over" ${gp.wedgeBlend === 'source-over' ? 'selected' : ''}>Normálny (source-over)</option>
      </select>
    </div>
    <div class="control-group control-divider">
      <label class="control-label" style="display:block; margin-bottom:4px;">Štruktúra &amp; interakcia s podkladom</label>
      <select id="gazeTexMode">
        <option value="clean" ${gp.textureMode === 'clean' ? 'selected' : ''}>Čistý mäkký kužeľ</option>
        <option value="slit-wedge" ${gp.textureMode === 'slit-wedge' ? 'selected' : ''}>Slit-Wedge (rez a prenos podkladu do klinu)</option>
        <option value="hatch" ${gp.textureMode === 'hatch' ? 'selected' : ''}>Architektonické šrafovanie vnútri klinu</option>
        <option value="toner-grain" ${gp.textureMode === 'toner-grain' ? 'selected' : ''}>Tonerové mikrozrno (riso)</option>
      </select>
    </div>
    <div class="control-group ${gp.textureMode === 'clean' ? 'hidden' : ''}" id="gazeTexStrWrap">
      <div class="control-row"><label class="control-label">Sila štruktúry / Slit-Wedge</label><span class="control-val" id="gazeTexStrVal">${gp.textureStrength}%</span></div>
      <input type="range" id="gazeTexStr" min="0" max="100" step="2" value="${gp.textureStrength}" />
    </div>
    <div class="control-group control-divider">
      <div class="control-row"><label class="control-label">Sila obrysovej linky (Hairline)</label><span class="control-val" id="gazeHairStrVal">${gp.hairlineStrength ?? 0}%</span></div>
      <input type="range" id="gazeHairStr" min="0" max="100" step="2" value="${gp.hairlineStrength ?? 0}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Hrúbka obrysovej linky</label><span class="control-val" id="gazeHairWVal">${gp.hairlineWidth} px</span></div>
      <input type="range" id="gazeHairW" min="0.25" max="3.0" step="0.05" value="${gp.hairlineWidth}" />
    </div>
    <label class="check-row"><input type="checkbox" id="gazeCenterAxis" ${gp.showCenterAxis ? 'checked' : ''} />Vodiaca os lúča</label>
  `;
  el.layerInspector.appendChild(secV);

  secV.querySelector('#gazeEdgeSoft').addEventListener('input', (e) => { gp.edgeSoftness = +e.target.value; secV.querySelector('#gazeEdgeSoftVal').textContent = `${gp.edgeSoftness}%`; liveRedrawGaze(false); });
  secV.querySelector('#gazeWedgeOp').addEventListener('input', (e) => { gp.wedgeOpacity = +e.target.value; secV.querySelector('#gazeWedgeOpVal').textContent = `${gp.wedgeOpacity}%`; liveRedrawGaze(false); });
  secV.querySelector('#gazeFalloff').addEventListener('input', (e) => { gp.falloff = +e.target.value; secV.querySelector('#gazeFalloffVal').textContent = gp.falloff.toFixed(2); liveRedrawGaze(false); });
  secV.querySelector('#gazeWedgeBlend').addEventListener('change', (e) => { gp.wedgeBlend = e.target.value; liveRedrawGaze(false); });
  secV.querySelector('#gazeTexMode').addEventListener('change', (e) => {
    gp.textureMode = e.target.value;
    secV.querySelector('#gazeTexStrWrap').classList.toggle('hidden', gp.textureMode === 'clean');
    liveRedrawGaze(gp.textureMode === 'slit-wedge');
  });
  secV.querySelector('#gazeTexStr').addEventListener('input', (e) => { gp.textureStrength = +e.target.value; secV.querySelector('#gazeTexStrVal').textContent = `${gp.textureStrength}%`; liveRedrawGaze(false); });
  secV.querySelector('#gazeHairStr').addEventListener('input', (e) => { gp.hairlineStrength = +e.target.value; secV.querySelector('#gazeHairStrVal').textContent = `${gp.hairlineStrength}%`; liveRedrawGaze(false); });
  secV.querySelector('#gazeHairW').addEventListener('input', (e) => { gp.hairlineWidth = +e.target.value; secV.querySelector('#gazeHairWVal').textContent = `${gp.hairlineWidth} px`; liveRedrawGaze(false); });
  secV.querySelector('#gazeCenterAxis').addEventListener('change', (e) => { gp.showCenterAxis = e.target.checked; liveRedrawGaze(false); });

  renderPaletteSectionForSlitLayer(layer, () => liveRedrawGaze(false));
}

function renderSlitInspector(layer) {
  hydrateSlitParams(layer);
  const p = layer.params;
  const rebuildThis = () => rebuildSlitLayer(layer.id, { runSliceIfEnabled: true });

  const modeSec = document.createElement('div');
  modeSec.className = 'section';
  modeSec.style.paddingBottom = '10px';
  modeSec.innerHTML = `
    <div class="section-head" style="margin-bottom:7px;">
      <span class="section-title">Režim vizualizácie GPX</span>
      <span class="mono-small">${p.slitMode === 'gaze' ? 'Harbor Gaze' : 'Fyzikálna čepeľ'}</span>
    </div>
    <div class="mode-switch" id="slitModeSwitch">
      <button type="button" class="${p.slitMode !== 'gaze' ? 'active' : ''}" data-mode="slit">Štrbina</button>
      <button type="button" class="${p.slitMode === 'gaze' ? 'active' : ''}" data-mode="gaze">⊿ Zorný kužeľ</button>
    </div>
  `;
  el.layerInspector.appendChild(modeSec);

  modeSec.querySelector('#slitModeSwitch').addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-mode]');
    if (!btn || btn.dataset.mode === p.slitMode) return;
    setGazePickMode(false);
    app.isPlaying = false;
    p.slitMode = btn.dataset.mode;
    if (p.slitMode === 'gaze' && !p._gazeBlendInitialized) {
      p.gazeParams.wedgeBlend = compositor.isDarkPaper() ? 'screen' : 'multiply';
      p._gazeBlendInitialized = true;
    }
    renderLayerListUI();
    renderLayerInspector();
    await rebuildThis();
  });

  if (p.slitMode === 'gaze') {
    renderGazeInspector(layer, rebuildThis);
    return;
  }

  const sec1 = document.createElement('div');
  sec1.className = 'section';
  const brushes = registry.listBrushes();
  sec1.innerHTML = `
    <div class="section-head"><span class="section-title">Štetec &amp; Kanály štrbiny</span></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label><select id="slitTrackSel">${buildTrackSelectorHtml(p.trackId)}</select></div>
    <label class="check-row"><input type="checkbox" id="slitDrawRoute" ${p.drawRoute !== false ? 'checked' : ''} />Kresliť pigment GPX trasy (drawRoute)</label>
    <label class="check-row"><input type="checkbox" id="slitAffectUnderlay" ${p.affectUnderlay !== false ? 'checked' : ''} />Rozmazávať vrstvy pod sebou (affectUnderlay)</label>
    <div class="control-divider">
      <div class="control-row"><span class="control-label">Fyzika štetca (Pluginy)</span></div>
      <div class="brush-grid" id="slitBrushGrid">
        ${brushes.map(b => `<button class="media-card ${b.id === p.brushId ? 'active' : ''}" data-brush="${b.id}"><span class="media-card-title">${escapeHtml(b.name)}</span><span class="media-card-desc">${escapeHtml(b.description || '')}</span></button>`).join('')}
      </div>
      <div id="slitBrushExtraParams"></div>
    </div>
    <div class="control-divider">
      <div class="control-group"><div class="control-row"><label class="control-label">Dĺžka ťahu / sila rozmazania</label><span class="control-val" id="slitRetVal">${p.retention}%</span></div><input type="range" id="slitRet" min="15" max="99" value="${p.retention}" /></div>
      <div class="control-group"><div class="control-row"><label class="control-label">Naberanie pigmentu čepeľou</label><span class="control-val" id="slitPickVal">${p.pickup}%</span></div><input type="range" id="slitPick" min="10" max="100" value="${p.pickup}" /></div>
      <div class="control-group"><div class="control-row"><label class="control-label">Drsnosť čepele / difúzia</label><span class="control-val" id="slitTexVal">${p.texture}%</span></div><input type="range" id="slitTex" min="0" max="100" value="${p.texture}" /></div>
      <label class="check-row"><input type="checkbox" id="slitWetOnWet" ${p.wetOnWet !== false ? 'checked' : ''} />Mokrý povrch (Wet-on-Wet)</label>
    </div>
  `;
  el.layerInspector.appendChild(sec1);

  const renderBrushExtra = () => {
    const brush = registry.getBrush(p.brushId);
    buildSchemaControls(sec1.querySelector('#slitBrushExtraParams'), brush?.params || [], p.brushParams, {
      onInput: () => debouncedRebuildActiveSlit(),
      onChange: () => rebuildThis()
    });
  };
  renderBrushExtra();

  sec1.querySelector('#slitTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; rebuildThis(); });
  sec1.querySelector('#slitDrawRoute').addEventListener('change', (e) => {
    p.drawRoute = e.target.checked;
    const entry = compositor.getSlitEntry(layer.id);
    if (entry && entry.hasRendered && !entry.isLiveSlice) {
      compositor.composeToDisplay(displayCtx, true);
    } else {
      rebuildThis();
    }
  });
  sec1.querySelector('#slitAffectUnderlay').addEventListener('change', (e) => {
    p.affectUnderlay = e.target.checked;
    const entry = compositor.getSlitEntry(layer.id);
    if (entry && entry.hasRendered && !entry.isLiveSlice && (!p.affectUnderlay || entry.hasUnderlayCapture)) {
      compositor.composeToDisplay(displayCtx, true);
    } else {
      rebuildThis();
    }
  });
  sec1.querySelector('#slitBrushGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.media-card'); if (!btn) return;
    p.brushId = btn.dataset.brush;
    sec1.querySelectorAll('.media-card').forEach(b => b.classList.toggle('active', b === btn));
    if (!p.brushParams) p.brushParams = {}; mergeDefaultsInPlace(p.brushParams, registry.getDefaults('brushes', p.brushId));
    renderBrushExtra(); rebuildThis();
  });
  sec1.querySelector('#slitRet').addEventListener('input', (e) => { p.retention = +e.target.value; sec1.querySelector('#slitRetVal').textContent = `${p.retention}%`; debouncedRebuildActiveSlit(); });
  sec1.querySelector('#slitPick').addEventListener('input', (e) => { p.pickup = +e.target.value; sec1.querySelector('#slitPickVal').textContent = `${p.pickup}%`; debouncedRebuildActiveSlit(); });
  sec1.querySelector('#slitTex').addEventListener('input', (e) => { p.texture = +e.target.value; sec1.querySelector('#slitTexVal').textContent = `${p.texture}%`; debouncedRebuildActiveSlit(); });
  sec1.querySelector('#slitWetOnWet').addEventListener('change', (e) => { p.wetOnWet = e.target.checked; debouncedRebuildActiveSlit(); });

  const sec2 = document.createElement('div');
  sec2.className = 'section';
  const scanners = registry.listScanners();
  const mOpts = (cur) => [
    ['speed', 'Rýchlosť (GPX km/h)'], ['grade', 'Sklon terénu (%)'], ['hr', 'Srdcový tep (HR bpm)'],
    ['ele', 'Nadmorská výška (m)'], ['curvature', 'Krivosť zákrut'], ['manual', 'Manuálne (bez modulácie)']
  ].map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('');

  sec2.innerHTML = `
    <div class="section-head"><span class="section-title">Univerzálna štrbina &amp; Modulácia</span></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Geometria skenera</label><select id="slitScannerSel">${scanners.map(sc => `<option value="${sc.id}" ${sc.id === p.scannerId ? 'selected' : ''}>${escapeHtml(sc.name)}</option>`).join('')}</select></div>
    <div id="slitAngleQuickWrap" class="grid-4" style="margin-bottom: 8px;">
      <button class="sm ang-q" data-ang="90">90° ↓</button><button class="sm ang-q" data-ang="0">0° →</button>
      <button class="sm ang-q" data-ang="45">45° ↘</button><button class="sm ang-q" data-ang="135">135° ↙</button>
    </div>
    <div id="slitScannerParams"></div>
    <div class="control-divider">
      <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Riadenie rýchlosti animácie</label>
        <select id="slitSpeedDriver">
          <option value="geometry" ${p.speedDriver === 'geometry' ? 'selected' : ''}>Geometria trasy</option>
          <option value="gpx-speed" ${p.speedDriver === 'gpx-speed' ? 'selected' : ''}>Rýchlosť z GPX</option>
          <option value="constant" ${p.speedDriver === 'constant' ? 'selected' : ''}>Konštantná</option>
        </select>
      </div>
      <div class="control-group"><div class="control-row"><label class="control-label">Základná rýchlosť</label><span class="control-val" id="slitSpeedVal">${p.scanSpeed}%</span></div><input type="range" id="slitSpeed" min="5" max="100" value="${p.scanSpeed}" /></div>
    </div>
    <div class="control-divider">
      <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Dĺžku rozmazania riadi</label><select id="slitModMetric">${mOpts(p.modMetric)}</select></div>
      <div class="control-group"><div class="control-row"><label class="control-label">Sila vplyvu</label><span class="control-val" id="slitModDepthVal">${p.modDepth}%</span></div><input type="range" id="slitModDepth" min="0" max="100" value="${p.modDepth}" /></div>
    </div>
    <div class="control-divider">
      <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Dynamickú šírku štrbiny riadi</label><select id="slitWidthMetric">${mOpts(p.widthMetric || 'manual')}</select></div>
      <div class="control-group"><div class="control-row"><label class="control-label">Hĺbka dynamickej šírky</label><span class="control-val" id="slitWidthDepthVal">${p.widthDepth || 0}%</span></div><input type="range" id="slitWidthDepth" min="0" max="100" value="${p.widthDepth || 0}" /></div>
    </div>
  `;
  el.layerInspector.appendChild(sec2);

  const renderScannerExtra = () => {
    const sc = registry.getScanner(p.scannerId);
    sec2.querySelector('#slitAngleQuickWrap').classList.toggle('hidden', p.scannerId !== 'angled-linear');
    buildSchemaControls(sec2.querySelector('#slitScannerParams'), sc?.params || [], p.scannerParams, {
      onInput: (key) => {
        const entry = compositor.getSlitEntry(layer.id);
        if (key === 'edgeSoftness' && entry?.sim) updateBladeEdgeMask(entry.sim);
        debouncedRebuildActiveSlit();
      },
      onChange: () => rebuildThis()
    });
  };
  renderScannerExtra();

  sec2.querySelector('#slitScannerSel').addEventListener('change', (e) => {
    p.scannerId = e.target.value;
    if (!p.scannerParams) p.scannerParams = {}; mergeDefaultsInPlace(p.scannerParams, registry.getDefaults('scanners', p.scannerId));
    renderScannerExtra(); rebuildThis();
  });
  sec2.querySelector('#slitAngleQuickWrap').addEventListener('click', (e) => {
    const btn = e.target.closest('.ang-q'); if (!btn) return;
    p.scannerParams.angleDeg = Number(btn.dataset.ang); renderScannerExtra(); rebuildThis();
  });
  sec2.querySelector('#slitSpeedDriver').addEventListener('change', (e) => { p.speedDriver = e.target.value; });
  sec2.querySelector('#slitSpeed').addEventListener('input', (e) => { p.scanSpeed = +e.target.value; sec2.querySelector('#slitSpeedVal').textContent = `${p.scanSpeed}%`; });
  sec2.querySelector('#slitModMetric').addEventListener('change', (e) => { p.modMetric = e.target.value; debouncedRebuildActiveSlit(); });
  sec2.querySelector('#slitModDepth').addEventListener('input', (e) => { p.modDepth = +e.target.value; sec2.querySelector('#slitModDepthVal').textContent = `${p.modDepth}%`; debouncedRebuildActiveSlit(); });
  sec2.querySelector('#slitWidthMetric').addEventListener('change', (e) => { p.widthMetric = e.target.value; debouncedRebuildActiveSlit(); });
  sec2.querySelector('#slitWidthDepth').addEventListener('input', (e) => { p.widthDepth = +e.target.value; sec2.querySelector('#slitWidthDepthVal').textContent = `${p.widthDepth}%`; debouncedRebuildActiveSlit(); });

  renderPaletteSectionForSlitLayer(layer, rebuildThis);
}






function renderMatrixInspector(layer) {
  if (!layer.params) layer.params = {};
  mergeDefaultsInPlace(layer.params, getDefaultMatrixParams());
  const p = layer.params;
  const defs = getDefaultMatrixParams();
  if (!p.customColors) p.customColors = { ...defs.customColors };
  if (!Array.isArray(p.enabledStops) || p.enabledStops.length !== 4) p.enabledStops = [true, true, true, true];
  if (!p.fgCustomColors) p.fgCustomColors = { ...defs.fgCustomColors };
  if (!Array.isArray(p.fgEnabledStops) || p.fgEnabledStops.length !== 4) p.fgEnabledStops = [true, true, true, true];

  const formatMetaText = (m) => {
    if (!m || !m.totalCells) return 'Bezškárová matica štvorčekov s telemetrickými tvarmi & typografiou';
    const stepStr = m.metersPerCell >= 1000
      ? `${(m.metersPerCell / 1000).toFixed(2)} km / bunka`
      : `${Math.round(m.metersPerCell)} m / bunka`;
    const gMin = Number(m.minGrade ?? 0).toFixed(1);
    const gMax = Number(m.maxGrade ?? 0).toFixed(1);
    let winStr = '';
    if ((p.windowPct ?? 100) < 99.5 && m.rangeEndM > m.rangeStartM) {
      winStr = ` · okno ${(m.winStartM / 1000).toFixed(1)}–${(m.winEndM / 1000).toFixed(1)} km`;
    }
    return `${m.cols} × ${m.rows} = ${m.totalCells} štvorčekov · ${stepStr} · sklon ${gMin}% až +${gMax}%${winStr}`;
  };

  const triggerUpdate = () => {
    const m = compositor.updateMatrixLayerFast(layer.id);
    compositor.composeToDisplay(displayCtx, true);
    const st = document.getElementById('matrixMetaStatus');
    if (st && m) st.textContent = formatMetaText(m);
  };
  const triggerDebounced = debounce(triggerUpdate, 24);

  const meta = compositor.matrixCache.get(layer.id) || compositor.lastMatrixMeta;
  const style = p.cellStyle || 'arrow';
  const isArrow = style === 'arrow';
  const isDart = style === 'dart';
  const isDots = style === 'dots';
  const isHorizon = style === 'horizon';
  const isWedge = style === 'corner-wedge';
  const isTypo = style === 'typo';

  const fgMode = p.arrowColorMode || 'auto-contrast';
  const isCustomFg = (fgMode === 'custom' || fgMode === 'custom-invert');
  const isTelemetryFg = (fgMode === 'telemetry');
  const isPlayingThis = app.matrixPlaying && app.matrixAnimLayerId === layer.id;

  const metricOptsHtml = (cur) => `
    <option value="grade" ${cur === 'grade' ? 'selected' : ''}>Sklon terénu (%)</option>
    <option value="speed" ${cur === 'speed' ? 'selected' : ''}>Rýchlosť (GPX km/h)</option>
    <option value="ele" ${cur === 'ele' ? 'selected' : ''}>Nadmorská výška (m)</option>
    <option value="hr" ${cur === 'hr' ? 'selected' : ''}>Srdcový tep (HR bpm)</option>
    <option value="curvature" ${cur === 'curvature' ? 'selected' : ''}>Krivosť zákrut</option>
    <option value="decel" ${cur === 'decel' ? 'selected' : ''}>Brzdné zóny (Δv)</option>
    <option value="progress" ${cur === 'progress' ? 'selected' : ''}>Priebeh trasy (štart → cieľ)</option>
  `;

  // Sekcia A: Štýl bunky, Matica štvorčekov & Sklon -> Uhol
  const secA = document.createElement('div');
  secA.className = 'section';
  secA.innerHTML = `
    <div class="section-head">
      <span class="section-title">Štýl bunky &amp; Matica štvorčekov</span>
      <button id="btnRefreshMatrix" class="sm">↺ Prepočítať</button>
    </div>
    <div class="mono-small" id="matrixMetaStatus" style="margin-bottom:8px; line-height:1.38;">${escapeHtml(formatMetaText(meta))}</div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Grafický štýl štvorčeka</label>
      <select id="matCellStyle">
        <option value="arrow" ${isArrow ? 'selected' : ''}>1. Šípka s driekom (od okraja po okraj)</option>
        <option value="dart" ${isDart ? 'selected' : ''}>2. Plávajúci trojuholník (špic bez drieku)</option>
        <option value="dots" ${isDots ? 'selected' : ''}>3. Dvojbodka (dva kruhy v osi sklonu)</option>
        <option value="horizon" ${isHorizon ? 'selected' : ''}>4. Stredový horizont (50:50 / posun plochy)</option>
        <option value="corner-wedge" ${isWedge ? 'selected' : ''}>5. Klin z rohu (rastúca hmota kopca)</option>
        <option value="typo" ${isTypo ? 'selected' : ''}>6. Typografia (Znaky &amp; Variabilný font)</option>
      </select>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label>
      <select id="matTrackSel">${buildTrackSelectorHtml(p.trackId)}</select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Počet štvorčekov v riadku (stĺpce)</label><span class="control-val" id="matColsVal">${p.cols}</span></div>
      <input type="range" id="matCols" min="3" max="40" step="1" value="${p.cols}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Vonkajšia pasparta (okraj formátu)</label><span class="control-val" id="matMarginVal">${p.marginPct}%</span></div>
      <input type="range" id="matMargin" min="0" max="18" step="0.5" value="${p.marginPct}" />
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Poradie čítania trasy v matici</label>
      <select id="matReadOrder">
        <option value="ltr-rows" ${p.readOrder === 'ltr-rows' ? 'selected' : ''}>Po riadkoch zľava doprava (klasické čítanie)</option>
        <option value="snake" ${p.readOrder === 'snake' ? 'selected' : ''}>Hadík (striedavé riadky bez skoku)</option>
        <option value="ttb-cols" ${p.readOrder === 'ttb-cols' ? 'selected' : ''}>Po stĺpcoch zhora nadol</option>
      </select>
    </div>
    <div class="control-group control-divider">
      <label class="control-label" style="display:block; margin-bottom:4px;">Prepočet sklonu GPX na uhol / náklon</label>
      <select id="matAngleMode">
        <option value="zero-horizontal" ${(p.angleMode || 'zero-horizontal') === 'zero-horizontal' ? 'selected' : ''}>0 % = vodorovne · max stúpanie ↑ · max zjazd ↓</option>
        <option value="relative-full" ${p.angleMode === 'relative-full' ? 'selected' : ''}>Roztiahnuť celý rozsah (min ↓ až max ↑)</option>
        <option value="fixed-15" ${p.angleMode === 'fixed-15' ? 'selected' : ''}>Pevná mierka (±15 % = kolmo ↑ / ↓)</option>
      </select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Vyhladenie sklonu medzi bunkami</label><span class="control-val" id="matSmoothVal">${p.gradeSmoothing}</span></div>
      <input type="range" id="matSmooth" min="0" max="4" step="1" value="${p.gradeSmoothing}" />
    </div>
  `;
  el.layerInspector.appendChild(secA);

  secA.querySelector('#btnRefreshMatrix').addEventListener('click', triggerUpdate);
  secA.querySelector('#matCellStyle').addEventListener('change', (e) => {
    p.cellStyle = e.target.value;
    if ((p.cellStyle === 'horizon' || p.cellStyle === 'corner-wedge') && p.arrowColorMode === 'white') {
      p.arrowColorMode = 'palette-pair';
    }
    renderLayerInspector(); triggerUpdate();
  });
  secA.querySelector('#matTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; triggerUpdate(); });
  secA.querySelector('#matCols').addEventListener('input', (e) => { p.cols = +e.target.value; secA.querySelector('#matColsVal').textContent = `${p.cols}`; triggerDebounced(); });
  secA.querySelector('#matMargin').addEventListener('input', (e) => { p.marginPct = +e.target.value; secA.querySelector('#matMarginVal').textContent = `${p.marginPct}%`; triggerDebounced(); });
  secA.querySelector('#matReadOrder').addEventListener('change', (e) => { p.readOrder = e.target.value; triggerUpdate(); });
  secA.querySelector('#matAngleMode').addEventListener('change', (e) => { p.angleMode = e.target.value; triggerUpdate(); });
  secA.querySelector('#matSmooth').addEventListener('input', (e) => { p.gradeSmoothing = +e.target.value; secA.querySelector('#matSmoothVal').textContent = `${p.gradeSmoothing}`; triggerDebounced(); });

  // Sekcia B: Tvar prvku / Typografia & Nezávislá farba popredia
  const secB = document.createElement('div');
  secB.className = 'section';
  const secBTitle = isArrow ? 'Tvar šípky &amp; Farba popredia'
    : isDart ? 'Plávajúci trojuholník &amp; Farba'
    : isDots ? 'Dvojbodka &amp; Farba'
    : isHorizon ? 'Horizont &amp; Geometria rýchlosti'
    : isWedge ? 'Klin z rohu &amp; Farba'
    : 'Typografia (Znaky &amp; Variabilný font)';

  const hideSpeedCurve = ((isArrow || isDart) && p.arrowShapeMode === 'fixed')
    || (isDots && (p.dotsSpeedMode || 'spacing') === 'none')
    || (isHorizon && p.horizonSpeedMode === 'none')
    || (isWedge && (p.wedgeSpeedMode || 'none') === 'none')
    || (isTypo && (p.typoWeightMode || 'speed') !== 'speed');

  const fgCc = p.fgCustomColors;
  const fgEn = p.fgEnabledStops;
  const fgLabel = isTypo ? 'znaky' : (isArrow ? 'šípka' : (isDart ? 'trojuholník' : (isDots ? 'dvojbodka' : 'druhá plocha')));

  secB.innerHTML = `
    <div class="section-head"><span class="section-title">${secBTitle}</span></div>

    <div id="matTypoOpts" class="${isTypo ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Obsah buniek</label>
        <select id="matTypoSource">
          <option value="text" ${(p.typoSource || 'text') === 'text' ? 'selected' : ''}>Vlastný text (písmeno, slovo, veta)</option>
          <option value="metric-grade" ${p.typoSource === 'metric-grade' ? 'selected' : ''}>Živé číslo: sklon terénu (%)</option>
          <option value="metric-speed" ${p.typoSource === 'metric-speed' ? 'selected' : ''}>Živé číslo: rýchlosť (km/h)</option>
          <option value="metric-ele" ${p.typoSource === 'metric-ele' ? 'selected' : ''}>Živé číslo: nadmorská výška (m)</option>
        </select>
      </div>
      <div id="matTypoTextWrap" class="${(p.typoSource || 'text') === 'text' ? '' : 'hidden'}">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Text / znaky pre maticu</label>
          <input type="text" id="matTypoText" value="${escapeHtml(p.typoText ?? 'ŠTRBINA // ')}" placeholder="Napr. A, 0, PORT DE VALLDEMOSSA " />
        </div>
        <label class="check-row" style="margin-bottom:8px;"><input type="checkbox" id="matTypoSpaces" ${p.typoPreserveSpaces !== false ? 'checked' : ''} />Medzera nechá prázdnu bunku</label>
      </div>

      <div class="control-group control-divider">
        <label class="control-label" style="display:block; margin-bottom:4px;">Variabilný font (os hrúbky wght)</label>
        <select id="matTypoFont">
          <option value="inter" ${(p.typoFontPreset || 'inter') === 'inter' ? 'selected' : ''}>Inter Variable (100–900 · neo-grotesk)</option>
          <option value="jetbrains" ${p.typoFontPreset === 'jetbrains' ? 'selected' : ''}>JetBrains Mono Variable (100–800 · mono)</option>
          <option value="space" ${p.typoFontPreset === 'space' ? 'selected' : ''}>Space Grotesk Variable (300–700 · display)</option>
          <option value="custom" ${p.typoFontPreset === 'custom' ? 'selected' : ''}>Vlastný nahraný font${p.typoFontName ? ` (${escapeHtml(p.typoFontName)})` : ''}</option>
        </select>
        <div style="display:flex; gap:6px; margin-top:6px;">
          <button type="button" id="btnUploadMatrixFont" class="sm" style="flex:1;">↑ Nahrať vlastný / variabilný font (.ttf / .otf / .woff2)</button>
          <button type="button" id="btnClearMatrixFont" class="sm danger ${p.typoFontDataUrl ? '' : 'hidden'}" title="Odstrániť vlastný font">✕</button>
          <input type="file" id="matTypoFontInput" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" class="hidden" />
        </div>
      </div>

      <div class="control-group control-divider">
        <label class="control-label" style="display:block; margin-bottom:4px;">Hrúbku písma (wght) riadi</label>
        <select id="matTypoWMode">
          <option value="speed" ${(p.typoWeightMode || 'speed') === 'speed' ? 'selected' : ''}>Rýchlosť (pomalé tenké ↔ rýchle tučné)</option>
          <option value="grade" ${p.typoWeightMode === 'grade' ? 'selected' : ''}>Strmosť sklonu (rovinka tenká ↔ kopec tučný)</option>
          <option value="fixed" ${p.typoWeightMode === 'fixed' ? 'selected' : ''}>Pevná hrúbka rezu</option>
        </select>
      </div>
      <div id="matTypoWVarWrap" class="${p.typoWeightMode === 'fixed' ? 'hidden' : ''}">
        <div class="grid-2" style="margin-bottom:8px;">
          <div class="control-group">
            <div class="control-row"><label class="control-label">Min wght</label><span class="control-val" id="matWMinVal">${p.typoWeightMin ?? 150}</span></div>
            <input type="range" id="matWMin" min="100" max="800" step="10" value="${p.typoWeightMin ?? 150}" />
          </div>
          <div class="control-group">
            <div class="control-row"><label class="control-label">Max wght</label><span class="control-val" id="matWMaxVal">${p.typoWeightMax ?? 900}</span></div>
            <input type="range" id="matWMax" min="200" max="900" step="10" value="${p.typoWeightMax ?? 900}" />
          </div>
        </div>
      </div>
      <div id="matTypoWFixWrap" class="${p.typoWeightMode === 'fixed' ? '' : 'hidden'}">
        <div class="control-group">
          <div class="control-row"><label class="control-label">Pevná hrúbka (wght)</label><span class="control-val" id="matWFixVal">${p.typoWeightFixed ?? 600}</span></div>
          <input type="range" id="matWFix" min="100" max="900" step="10" value="${p.typoWeightFixed ?? 600}" />
        </div>
      </div>

      <div class="grid-2 control-divider" style="margin-bottom:8px;">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Náklon podľa sklonu</label>
          <select id="matTypoTiltMode">
            <option value="rotate" ${(p.typoTiltMode || 'rotate') === 'rotate' ? 'selected' : ''}>Rotácia (ako šípka)</option>
            <option value="slant" ${p.typoTiltMode === 'slant' ? 'selected' : ''}>Skosenie (kurzíva / slant)</option>
            <option value="none" ${p.typoTiltMode === 'none' ? 'selected' : ''}>Bez náklonu (rovne)</option>
          </select>
        </div>
        <div class="control-group ${(p.typoTiltMode || 'rotate') === 'none' ? 'hidden' : ''}">
          <div class="control-row"><label class="control-label">Max náklon</label><span class="control-val" id="matTiltVal">${p.typoMaxTilt ?? 45}°</span></div>
          <input type="range" id="matTilt" min="0" max="${p.typoTiltMode === 'slant' ? 50 : 90}" step="1" value="${Math.min(p.typoTiltMode === 'slant' ? 50 : 90, p.typoMaxTilt ?? 45)}" />
        </div>
      </div>

      <div class="control-group">
        <div class="control-row"><label class="control-label">Veľkosť písma (% bunky)</label><span class="control-val" id="matTypoSizeVal">${p.typoSizePct ?? 88}%</span></div>
        <input type="range" id="matTypoSize" min="25" max="280" step="2" value="${p.typoSizePct ?? 88}" />
      </div>
      <div class="grid-2" style="margin-bottom:8px;">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Presah cez mriežku</label>
          <select id="matTypoOverflow">
            <option value="clip" ${(p.typoOverflow || 'clip') === 'clip' ? 'selected' : ''}>Skryť v bunke (tvrdý orez)</option>
            <option value="overflow" ${p.typoOverflow === 'overflow' ? 'selected' : ''}>Prelezie mriežku (presah)</option>
          </select>
        </div>
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Prelínanie znakov</label>
          <select id="matTypoCharBlend">
            <option value="source-over" ${(p.typoCharBlend || 'source-over') === 'source-over' ? 'selected' : ''}>Normálne</option>
            <option value="multiply" ${p.typoCharBlend === 'multiply' ? 'selected' : ''}>Násobenie (multiply)</option>
            <option value="screen" ${p.typoCharBlend === 'screen' ? 'selected' : ''}>Závoj (screen)</option>
            <option value="overlay" ${p.typoCharBlend === 'overlay' ? 'selected' : ''}>Prekrytie (overlay)</option>
            <option value="difference" ${p.typoCharBlend === 'difference' ? 'selected' : ''}>Rozdiel (difference)</option>
          </select>
        </div>
      </div>
    </div>

    <div id="matArrowDartOpts" class="${(isArrow || isDart) ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">${isDart ? 'Dĺžku trojuholníka riadi' : 'Tvar šípky riadi'}</label>
        <select id="matArrowShapeMode">
          <option value="speed" ${(p.arrowShapeMode || 'speed') === 'speed' ? 'selected' : ''}>Rýchlosť (krátky ↔ dlhý trojuholník)</option>
          <option value="fixed" ${p.arrowShapeMode === 'fixed' ? 'selected' : ''}>Pevný jednotný tvar (rýchlosť nechaj na farbu)</option>
        </select>
      </div>
      <div id="matArrowFixedWrap" class="${p.arrowShapeMode === 'fixed' ? '' : 'hidden'}">
        <div class="control-group">
          <div class="control-row"><label class="control-label">${isDart ? 'Dĺžka jednotného trojuholníka' : 'Dĺžka jednotného hrotu'}</label><span class="control-val" id="matFixHeadVal">${p.fixedHeadPct ?? 34}%</span></div>
          <input type="range" id="matFixHead" min="12" max="90" step="1" value="${p.fixedHeadPct ?? 34}" />
        </div>
      </div>
      <div id="matArrowSpeedWrap" class="${(isArrow && p.arrowShapeMode !== 'fixed') ? '' : 'hidden'}">
        <div class="control-group">
          <div class="control-row"><label class="control-label">Krátky hrot (najnižšia rýchlosť)</label><span class="control-val" id="matHMinVal">${p.headMinPct}%</span></div>
          <input type="range" id="matHMin" min="8" max="40" step="1" value="${p.headMinPct}" />
        </div>
        <div class="control-group">
          <div class="control-row"><label class="control-label">Dlhý hrot (najvyššia rýchlosť)</label><span class="control-val" id="matHMaxVal">${p.headMaxPct}%</span></div>
          <input type="range" id="matHMax" min="40" max="92" step="1" value="${p.headMaxPct}" />
        </div>
      </div>
      <div id="matDartSpeedWrap" class="${(isDart && p.arrowShapeMode !== 'fixed') ? '' : 'hidden'}">
        <div class="control-group">
          <div class="control-row"><label class="control-label">Krátky špic (najnižšia rýchlosť)</label><span class="control-val" id="matDMinVal">${p.dartMinLenPct ?? 26}%</span></div>
          <input type="range" id="matDMin" min="12" max="55" step="1" value="${p.dartMinLenPct ?? 26}" />
        </div>
        <div class="control-group">
          <div class="control-row"><label class="control-label">Dlhý špic (najvyššia rýchlosť)</label><span class="control-val" id="matDMaxVal">${p.dartMaxLenPct ?? 84}%</span></div>
          <input type="range" id="matDMax" min="45" max="112" step="1" value="${p.dartMaxLenPct ?? 84}" />
        </div>
      </div>
      <div class="control-group ${isArrow ? '' : 'hidden'}">
        <div class="control-row"><label class="control-label">Hrúbka drieku (% štvorčeka)</label><span class="control-val" id="matShaftVal">${Number(p.shaftPct).toFixed(1)}%</span></div>
        <input type="range" id="matShaft" min="1.5" max="14" step="0.5" value="${p.shaftPct}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Šírka základne trojuholníka</label><span class="control-val" id="matHeadWVal">${p.headWidthPct}%</span></div>
        <input type="range" id="matHeadW" min="14" max="68" step="1" value="${p.headWidthPct}" />
      </div>
    </div>

    <div id="matDotsOpts" class="${isDots ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Ako prejaviť rýchlosť v dvojbodke</label>
        <select id="matDotsSpdMode">
          <option value="spacing" ${(p.dotsSpeedMode || 'spacing') === 'spacing' ? 'selected' : ''}>Rozstup bodov (pomalé blízko ↔ rýchle ďaleko)</option>
          <option value="none" ${p.dotsSpeedMode === 'none' ? 'selected' : ''}>Iba farbou (pevná veľkosť aj rozstup)</option>
          <option value="size" ${p.dotsSpeedMode === 'size' ? 'selected' : ''}>Veľkosť oboch kruhov podľa rýchlosti</option>
          <option value="asymmetric" ${p.dotsSpeedMode === 'asymmetric' ? 'selected' : ''}>Predný bod rastie s rýchlosťou (ukazuje smer)</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Priemer kruhov (% štvorčeka)</label><span class="control-val" id="matDotSizeVal">${p.dotSizePct ?? 22}%</span></div>
        <input type="range" id="matDotSize" min="8" max="38" step="1" value="${p.dotSizePct ?? 22}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Základný rozstup stredov</label><span class="control-val" id="matDotSpVal">${p.dotSpacingPct ?? 36}%</span></div>
        <input type="range" id="matDotSp" min="16" max="66" step="1" value="${p.dotSpacingPct ?? 36}" />
      </div>
    </div>

    <div id="matHorizonOpts" class="${isHorizon ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Ako prejaviť rýchlosť v horizonte</label>
        <select id="matHorizonSpdMode">
          <option value="shift" ${(p.horizonSpeedMode || 'shift') === 'shift' ? 'selected' : ''}>Posun plochy podľa rýchlosti (pomer plôch)</option>
          <option value="none" ${p.horizonSpeedMode === 'none' ? 'selected' : ''}>Iba farbou (čistých 50 : 50 cez stred)</option>
          <option value="stripes" ${p.horizonSpeedMode === 'stripes' ? 'selected' : ''}>Rytmus paralelných pruhov (1–4 pásy)</option>
        </select>
      </div>
      <div class="control-group ${(p.horizonSpeedMode || 'shift') === 'shift' ? '' : 'hidden'}" id="matHorizonShiftWrap">
        <div class="control-row"><label class="control-label">Rozsah posunu deliacej čiary</label><span class="control-val" id="matHorShiftVal">${p.horizonShiftPct ?? 42}%</span></div>
        <input type="range" id="matHorShift" min="0" max="72" step="2" value="${p.horizonShiftPct ?? 42}" />
      </div>
    </div>

    <div id="matWedgeOpts" class="${isWedge ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Ako prejaviť rýchlosť v kline</label>
        <select id="matWedgeSpdMode">
          <option value="none" ${(p.wedgeSpeedMode || 'none') === 'none' ? 'selected' : ''}>Iba farbou (čistý plný klin z rohu)</option>
          <option value="stripes" ${p.wedgeSpeedMode === 'stripes' ? 'selected' : ''}>Rytmus paralelných pruhov v kline</option>
        </select>
      </div>
    </div>

    <div class="control-group ${hideSpeedCurve ? 'hidden' : ''}">
      <div class="control-row"><label class="control-label">Citlivosť rýchlosti (krivka)</label><span class="control-val" id="matSpdCurveVal">${Number(p.speedCurve).toFixed(2)}×</span></div>
      <input type="range" id="matSpdCurve" min="0.4" max="2.5" step="0.05" value="${p.speedCurve}" />
    </div>

    <div class="control-group control-divider">
      <label class="control-label" style="display:block; margin-bottom:4px;">Farba grafiky (${fgLabel})</label>
      <select id="matArrowColMode">
        <option value="auto-contrast" ${fgMode === 'auto-contrast' ? 'selected' : ''}>Auto kontrast (presný WCAG čierna / biela)</option>
        <option value="custom-invert" ${fgMode === 'custom-invert' ? 'selected' : ''}>Vlastná farba + auto-inverzia (čierna na čiernej → biela)</option>
        <option value="telemetry" ${fgMode === 'telemetry' ? 'selected' : ''}>Telemetria jazdy (nezávislá paleta)</option>
        <option value="palette-pair" ${fgMode === 'palette-pair' ? 'selected' : ''}>Kontrastná dvojica z palety pozadia</option>
        <option value="white" ${fgMode === 'white' ? 'selected' : ''}>Vždy čistá biela</option>
        <option value="custom" ${fgMode === 'custom' ? 'selected' : ''}>Pevná vlastná farba (bez inverzie)</option>
      </select>
      <div class="control-row ${isCustomFg ? '' : 'hidden'}" id="matArrowColRow" style="margin-top:6px;">
        <label class="control-label">Zvolená farba grafiky</label>
        <input type="color" id="matArrowColInp" value="${p.arrowColor || '#16171a'}" style="width:48px;height:24px;" />
      </div>

      <div id="matFgTelemetryWrap" class="${isTelemetryFg ? '' : 'hidden'}" style="margin-top:8px; padding-top:8px; border-top:1px dashed var(--border);">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Farbu grafiky (${fgLabel}) riadi</label>
          <select id="matFgMetric">${metricOptsHtml(p.fgColorMetric || 'speed')}</select>
        </div>
        <label class="check-row" style="margin-bottom:8px;"><input type="checkbox" id="matFgInvert" ${p.fgInvertColor ? 'checked' : ''} />Obrátiť poradie nezávislej palety</label>
        <div class="control-group">
          <div class="control-row"><label class="control-label">Plynulosť prechodu (${fgLabel})</label><span class="control-val" id="matFgSmoothVal">${p.fgColorSmoothness ?? 100}%</span></div>
          <input type="range" id="matFgSmooth" min="0" max="100" step="1" value="${p.fgColorSmoothness ?? 100}" />
        </div>
        <div class="grid-2" style="margin-bottom:8px;">
          <div class="control-group">
            <label class="control-label" style="display:block; margin-bottom:4px;">Skupiny farieb</label>
            <select id="matFgGroups">
              <option value="0" ${Number(p.fgColorGroups ?? 0) === 0 ? 'selected' : ''}>Podľa palety (${fgEn.filter(Boolean).length})</option>
              ${[2, 3, 4, 5, 6, 8, 10, 12].map(v => `<option value="${v}" ${Number(p.fgColorGroups ?? 0) === v ? 'selected' : ''}>${v} skupín</option>`).join('')}
            </select>
          </div>
          <div class="control-group">
            <label class="control-label" style="display:block; margin-bottom:4px;">Delenie</label>
            <select id="matFgBinMode">
              <option value="linear" ${(p.fgColorBinMode || 'linear') === 'linear' ? 'selected' : ''}>Lineárne (reálne)</option>
              <option value="quantile" ${p.fgColorBinMode === 'quantile' ? 'selected' : ''}>Vyvážené (kvantily)</option>
            </select>
          </div>
        </div>
        <div class="control-group">
          <div class="control-row"><label class="control-label">Zoskupovanie susedných (${fgLabel})</label><span class="control-val" id="matFgGrpVal">${p.fgColorGrouping ?? 0}</span></div>
          <input type="range" id="matFgGrp" min="0" max="8" step="1" value="${p.fgColorGrouping ?? 0}" />
        </div>
        <div class="palette-grid" id="matFgPaletteGrid" style="margin-top:6px;">
          ${Object.keys(DEFAULT_PALETTES).map(k => {
            const pal = DEFAULT_PALETTES[k];
            return `<button class="palette-btn ${p.fgPalette === k ? 'active' : ''}" data-fgpal="${k}"><div class="palette-swatches"><span style="background:${rgbToHex(pal.stops[0])}"></span><span style="background:${rgbToHex(pal.stops[1])}"></span><span style="background:${rgbToHex(pal.stops[2])}"></span><span style="background:${rgbToHex(pal.stops[3])}"></span></div><span class="palette-name">${pal.name}</span></button>`;
          }).join('')}
          <button class="palette-btn ${(p.fgPalette || 'custom') === 'custom' ? 'active' : ''}" data-fgpal="custom"><div class="palette-swatches" id="matFgCustomSwatch"><span style="background:${fgCc.c0}"></span><span style="background:${fgCc.c1}"></span><span style="background:${fgCc.c2}"></span><span style="background:${fgCc.c3}"></span></div><span class="palette-name">Vlastná</span></button>
        </div>
        <div class="control-row" style="margin-top:6px; margin-bottom:2px;"><span class="control-label">Nezávislá paleta znakov</span><span class="mono-small">klik = zap/vyp</span></div>
        <div class="custom-colors-grid" id="matFgColorsGrid" style="grid-template-columns: repeat(4, 1fr);">
          ${['Min', 'Str 1', 'Str 2', 'Max'].map((lbl, idx) => `<div class="color-slot ${fgEn[idx] ? '' : 'off'}" data-fg-slot="${idx}"><input type="color" id="matFgC${idx}" value="${fgCc['c' + idx]}" /><button type="button" class="color-toggle ${fgEn[idx] ? 'active' : ''}" data-fgstop="${idx}"><span class="stop-dot"></span>${lbl}</button></div>`).join('')}
        </div>
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secB);

  // Bindings for Typo controls
  secB.querySelector('#matTypoSource').addEventListener('change', (e) => { p.typoSource = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matTypoText').addEventListener('input', (e) => { p.typoText = e.target.value; triggerDebounced(); });
  secB.querySelector('#matTypoSpaces').addEventListener('change', (e) => { p.typoPreserveSpaces = e.target.checked; triggerUpdate(); });
  secB.querySelector('#matTypoFont').addEventListener('change', (e) => {
    p.typoFontPreset = e.target.value;
    if (p.typoFontPreset === 'custom' && !p.typoFontDataUrl) {
      const fInp = secB.querySelector('#matTypoFontInput');
      if (fInp) { fInp.value = ''; fInp.click(); }
    }
    triggerUpdate();
  });
  const matFontInput = secB.querySelector('#matTypoFontInput');
  secB.querySelector('#btnUploadMatrixFont').addEventListener('click', () => { matFontInput.value = ''; matFontInput.click(); });
  matFontInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const loaded = await loadCustomFontFile(file);
      p.typoFontFamily = loaded.family;
      p.typoFontName = loaded.name;
      p.typoFontDataUrl = loaded.dataUrl;
      p.typoFontPreset = 'custom';
      renderLayerInspector();
      triggerUpdate();
      commitHistory('Vlastný font matice');
      showToast(`Nahraný font pre maticu: ${loaded.name}`);
    } catch (err) {
      showToast(err?.message || 'Nepodarilo sa načítať font.');
    }
  });
  secB.querySelector('#btnClearMatrixFont').addEventListener('click', () => {
    p.typoFontFamily = '';
    p.typoFontName = '';
    p.typoFontDataUrl = '';
    if (p.typoFontPreset === 'custom') p.typoFontPreset = 'inter';
    renderLayerInspector();
    triggerUpdate();
    commitHistory('Reset fontu matice');
    showToast('Obnovený predvolený variabilný font Inter.');
  });

  secB.querySelector('#matTypoWMode').addEventListener('change', (e) => { p.typoWeightMode = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matWMin').addEventListener('input', (e) => {
    p.typoWeightMin = +e.target.value;
    if ((p.typoWeightMax ?? 900) < p.typoWeightMin) { p.typoWeightMax = p.typoWeightMin; secB.querySelector('#matWMax').value = p.typoWeightMax; secB.querySelector('#matWMaxVal').textContent = `${p.typoWeightMax}`; }
    secB.querySelector('#matWMinVal').textContent = `${p.typoWeightMin}`; triggerDebounced();
  });
  secB.querySelector('#matWMax').addEventListener('input', (e) => {
    p.typoWeightMax = +e.target.value;
    if ((p.typoWeightMin ?? 150) > p.typoWeightMax) { p.typoWeightMin = p.typoWeightMax; secB.querySelector('#matWMin').value = p.typoWeightMin; secB.querySelector('#matWMinVal').textContent = `${p.typoWeightMin}`; }
    secB.querySelector('#matWMaxVal').textContent = `${p.typoWeightMax}`; triggerDebounced();
  });
  secB.querySelector('#matWFix').addEventListener('input', (e) => { p.typoWeightFixed = +e.target.value; secB.querySelector('#matWFixVal').textContent = `${p.typoWeightFixed}`; triggerDebounced(); });
  secB.querySelector('#matTypoTiltMode').addEventListener('change', (e) => {
    p.typoTiltMode = e.target.value;
    if (p.typoTiltMode === 'slant' && (p.typoMaxTilt ?? 45) > 50) p.typoMaxTilt = 35;
    renderLayerInspector(); triggerUpdate();
  });
  secB.querySelector('#matTilt').addEventListener('input', (e) => { p.typoMaxTilt = +e.target.value; secB.querySelector('#matTiltVal').textContent = `${p.typoMaxTilt}°`; triggerDebounced(); });
  secB.querySelector('#matTypoSize').addEventListener('input', (e) => { p.typoSizePct = +e.target.value; secB.querySelector('#matTypoSizeVal').textContent = `${p.typoSizePct}%`; triggerDebounced(); });
  secB.querySelector('#matTypoOverflow').addEventListener('change', (e) => { p.typoOverflow = e.target.value; triggerUpdate(); });
  secB.querySelector('#matTypoCharBlend').addEventListener('change', (e) => { p.typoCharBlend = e.target.value; triggerUpdate(); });

  // Bindings for Arrow / Dart / Dots / Horizon / Wedge
  secB.querySelector('#matArrowShapeMode').addEventListener('change', (e) => { p.arrowShapeMode = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matFixHead').addEventListener('input', (e) => { p.fixedHeadPct = +e.target.value; secB.querySelector('#matFixHeadVal').textContent = `${p.fixedHeadPct}%`; triggerDebounced(); });
  secB.querySelector('#matHMin').addEventListener('input', (e) => {
    p.headMinPct = +e.target.value;
    if (p.headMaxPct < p.headMinPct + 8) { p.headMaxPct = p.headMinPct + 8; secB.querySelector('#matHMax').value = p.headMaxPct; secB.querySelector('#matHMaxVal').textContent = `${p.headMaxPct}%`; }
    secB.querySelector('#matHMinVal').textContent = `${p.headMinPct}%`; triggerDebounced();
  });
  secB.querySelector('#matHMax').addEventListener('input', (e) => {
    p.headMaxPct = +e.target.value;
    if (p.headMinPct > p.headMaxPct - 8) { p.headMinPct = p.headMaxPct - 8; secB.querySelector('#matHMin').value = p.headMinPct; secB.querySelector('#matHMinVal').textContent = `${p.headMinPct}%`; }
    secB.querySelector('#matHMaxVal').textContent = `${p.headMaxPct}%`; triggerDebounced();
  });
  secB.querySelector('#matDMin').addEventListener('input', (e) => {
    p.dartMinLenPct = +e.target.value;
    if ((p.dartMaxLenPct ?? 84) < p.dartMinLenPct + 10) { p.dartMaxLenPct = p.dartMinLenPct + 10; secB.querySelector('#matDMax').value = p.dartMaxLenPct; secB.querySelector('#matDMaxVal').textContent = `${p.dartMaxLenPct}%`; }
    secB.querySelector('#matDMinVal').textContent = `${p.dartMinLenPct}%`; triggerDebounced();
  });
  secB.querySelector('#matDMax').addEventListener('input', (e) => {
    p.dartMaxLenPct = +e.target.value;
    if ((p.dartMinLenPct ?? 26) > p.dartMaxLenPct - 10) { p.dartMinLenPct = p.dartMaxLenPct - 10; secB.querySelector('#matDMin').value = p.dartMinLenPct; secB.querySelector('#matDMinVal').textContent = `${p.dartMinLenPct}%`; }
    secB.querySelector('#matDMaxVal').textContent = `${p.dartMaxLenPct}%`; triggerDebounced();
  });
  secB.querySelector('#matShaft').addEventListener('input', (e) => { p.shaftPct = +e.target.value; secB.querySelector('#matShaftVal').textContent = `${p.shaftPct.toFixed(1)}%`; triggerDebounced(); });
  secB.querySelector('#matHeadW').addEventListener('input', (e) => { p.headWidthPct = +e.target.value; secB.querySelector('#matHeadWVal').textContent = `${p.headWidthPct}%`; triggerDebounced(); });
  secB.querySelector('#matDotsSpdMode').addEventListener('change', (e) => { p.dotsSpeedMode = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matDotSize').addEventListener('input', (e) => { p.dotSizePct = +e.target.value; secB.querySelector('#matDotSizeVal').textContent = `${p.dotSizePct}%`; triggerDebounced(); });
  secB.querySelector('#matDotSp').addEventListener('input', (e) => { p.dotSpacingPct = +e.target.value; secB.querySelector('#matDotSpVal').textContent = `${p.dotSpacingPct}%`; triggerDebounced(); });
  secB.querySelector('#matHorizonSpdMode').addEventListener('change', (e) => { p.horizonSpeedMode = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matHorShift').addEventListener('input', (e) => { p.horizonShiftPct = +e.target.value; secB.querySelector('#matHorShiftVal').textContent = `${p.horizonShiftPct}%`; triggerDebounced(); });
  secB.querySelector('#matWedgeSpdMode').addEventListener('change', (e) => { p.wedgeSpeedMode = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secB.querySelector('#matSpdCurve').addEventListener('input', (e) => { p.speedCurve = +e.target.value; secB.querySelector('#matSpdCurveVal').textContent = `${p.speedCurve.toFixed(2)}×`; triggerDebounced(); });

  // Bindings for Foreground Color & Independent Telemetry Palette
  secB.querySelector('#matArrowColMode').addEventListener('change', (e) => {
    p.arrowColorMode = e.target.value;
    renderLayerInspector();
    triggerUpdate();
  });
  secB.querySelector('#matArrowColInp').addEventListener('input', (e) => { p.arrowColor = e.target.value; triggerDebounced(); });
  secB.querySelector('#matFgMetric').addEventListener('change', (e) => { p.fgColorMetric = e.target.value; triggerUpdate(); });
  secB.querySelector('#matFgInvert').addEventListener('change', (e) => { p.fgInvertColor = e.target.checked; triggerUpdate(); });
  secB.querySelector('#matFgSmooth').addEventListener('input', (e) => { p.fgColorSmoothness = +e.target.value; secB.querySelector('#matFgSmoothVal').textContent = `${p.fgColorSmoothness}%`; triggerDebounced(); });
  secB.querySelector('#matFgGroups').addEventListener('change', (e) => { p.fgColorGroups = Number(e.target.value); triggerUpdate(); });
  secB.querySelector('#matFgBinMode').addEventListener('change', (e) => { p.fgColorBinMode = e.target.value; triggerUpdate(); });
  secB.querySelector('#matFgGrp').addEventListener('input', (e) => { p.fgColorGrouping = +e.target.value; secB.querySelector('#matFgGrpVal').textContent = `${p.fgColorGrouping}`; triggerDebounced(); });

  secB.querySelector('#matFgPaletteGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-btn'); if (!btn) return;
    p.fgPalette = btn.dataset.fgpal;
    if (p.fgPalette !== 'custom') {
      const pal = DEFAULT_PALETTES[p.fgPalette];
      p.fgCustomColors = { c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]), c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3]) };
    }
    renderLayerInspector(); triggerUpdate();
  });

  ['matFgC0', 'matFgC1', 'matFgC2', 'matFgC3'].forEach(cid => {
    secB.querySelector(`#${cid}`).addEventListener('input', () => {
      p.fgCustomColors = {
        c0: secB.querySelector('#matFgC0').value,
        c1: secB.querySelector('#matFgC1').value,
        c2: secB.querySelector('#matFgC2').value,
        c3: secB.querySelector('#matFgC3').value
      };
      p.fgPalette = 'custom';
      secB.querySelectorAll('#matFgPaletteGrid .palette-btn').forEach(b => b.classList.toggle('active', b.dataset.fgpal === 'custom'));
      const spans = secB.querySelectorAll('#matFgCustomSwatch span');
      [p.fgCustomColors.c0, p.fgCustomColors.c1, p.fgCustomColors.c2, p.fgCustomColors.c3].forEach((col, i) => { if (spans[i]) spans[i].style.background = col; });
      triggerDebounced();
    });
  });

  secB.querySelector('#matFgColorsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.color-toggle'); if (!btn) return;
    const idx = Number(btn.dataset.fgstop);
    if (p.fgEnabledStops[idx] && p.fgEnabledStops.filter(Boolean).length <= 1) { showToast('Aspoň jedna farba musí zostať zapnutá.'); return; }
    p.fgEnabledStops[idx] = !p.fgEnabledStops[idx];
    renderLayerInspector(); triggerUpdate();
  });

  // Sekcia C: Animácia posuvného okna celej trasy
  const secAnim = document.createElement('div');
  secAnim.className = 'section';
  secAnim.innerHTML = `
    <div class="section-head">
      <span class="section-title">Animácia posuvného okna</span>
      <span class="mono-small">${(p.windowPct ?? 100) < 99.5 ? 'AKTÍVNE OKNO' : 'STATICKÁ'}</span>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Rozsah trasy pre posuvné okno</label>
      <select id="matWinSrc">
        <option value="crop" ${(p.windowSource || 'crop') === 'crop' ? 'selected' : ''}>Vybraný orez (z karty 01 GPX)</option>
        <option value="full" ${p.windowSource === 'full' ? 'selected' : ''}>Celá GPX trasa (prehrať celú jazdu)</option>
      </select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Šírka okna na formáte (100% = celá naraz)</label><span class="control-val" id="matWinPctVal">${p.windowPct ?? 100}%</span></div>
      <input type="range" id="matWinPct" min="5" max="100" step="1" value="${p.windowPct ?? 100}" />
    </div>
    <div class="control-group ${(p.windowPct ?? 100) >= 99.5 ? 'hidden' : ''}" id="matWinOffWrap">
      <div class="control-row"><label class="control-label">Poloha okna na trase</label><span class="control-val" id="matWinOffVal">${Number(p.windowOffset ?? 0).toFixed(1)}%</span></div>
      <input type="range" id="matWinOff" min="0" max="100" step="0.1" value="${p.windowOffset ?? 0}" />
    </div>
    <div class="grid-2" style="margin-bottom:8px;">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Štýl pohybu</label>
        <select id="matAnimStep">
          <option value="smooth" ${(p.animStepMode || 'smooth') === 'smooth' ? 'selected' : ''}>Plynulá vlna (po metroch)</option>
          <option value="cell-step" ${p.animStepMode === 'cell-step' ? 'selected' : ''}>Krokový posun (po bunke)</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Rýchlosť</label><span class="control-val" id="matAnimSpdVal">${p.animSpeed ?? 18}%</span></div>
        <input type="range" id="matAnimSpd" min="1" max="100" step="1" value="${p.animSpeed ?? 18}" />
      </div>
    </div>
    <label class="check-row" style="margin-bottom:8px;"><input type="checkbox" id="matAnimLoop" ${p.animLoop !== false ? 'checked' : ''} />Opakovať v nekonečnej slučke</label>
    <div style="display:flex; gap:6px; flex-wrap:wrap;">
      <button type="button" id="btnMatAnimPlay" class="primary ${isPlayingThis ? 'active' : ''}" style="flex:1;">${isPlayingThis ? '⏸ Pauza' : '▶ Prehrať trasu'}</button>
      <button type="button" id="btnMatAnimReset" title="Vrátiť okno na začiatok (0 %)">↺</button>
      <button type="button" id="btnMatAnimRec" class="${app.matrixRecording ? 'danger' : ''}" title="Nahrať prejazd trasy priamo do videa .webm">${app.matrixRecording ? '■ Uložiť' : '● Nahrať WebM'}</button>
    </div>
  `;
  el.layerInspector.appendChild(secAnim);

  secAnim.querySelector('#matWinSrc').addEventListener('change', (e) => { p.windowSource = e.target.value; triggerUpdate(); });
  secAnim.querySelector('#matWinPct').addEventListener('input', (e) => {
    p.windowPct = +e.target.value;
    secAnim.querySelector('#matWinPctVal').textContent = `${p.windowPct}%`;
    secAnim.querySelector('#matWinOffWrap').classList.toggle('hidden', p.windowPct >= 99.5);
    triggerUpdate();
  });
  secAnim.querySelector('#matWinOff').addEventListener('input', (e) => {
    p.windowOffset = +e.target.value;
    secAnim.querySelector('#matWinOffVal').textContent = `${p.windowOffset.toFixed(1)}%`;
    triggerUpdate();
  });
  secAnim.querySelector('#matAnimStep').addEventListener('change', (e) => { p.animStepMode = e.target.value; triggerUpdate(); });
  secAnim.querySelector('#matAnimSpd').addEventListener('input', (e) => { p.animSpeed = +e.target.value; secAnim.querySelector('#matAnimSpdVal').textContent = `${p.animSpeed}%`; });
  secAnim.querySelector('#matAnimLoop').addEventListener('change', (e) => { p.animLoop = e.target.checked; });
  secAnim.querySelector('#btnMatAnimPlay').addEventListener('click', () => toggleMatrixAnimation(layer));
  secAnim.querySelector('#btnMatAnimReset').addEventListener('click', () => {
    p.windowOffset = 0;
    const offEl = document.getElementById('matWinOff');
    const valEl = document.getElementById('matWinOffVal');
    if (offEl) offEl.value = '0';
    if (valEl) valEl.textContent = '0.0%';
    triggerUpdate();
  });
  secAnim.querySelector('#btnMatAnimRec').addEventListener('click', () => toggleMatrixVideoRecord(layer));

  // Sekcia D: Farba & krytie pozadia štvorčekov riadené GPX metrikou + zgrupovanie + paleta
  const secC = document.createElement('div');
  secC.className = 'section';
  const cc = p.customColors;
  const en = p.enabledStops;
  secC.innerHTML = `
    <div class="section-head"><span class="section-title">Farba pozadia štvorčekov (GPX)</span></div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Krytie pozadia štvorčekov (0% = len znaky)</label><span class="control-val" id="matBgOpVal">${p.bgOpacity ?? 100}%</span></div>
      <input type="range" id="matBgOp" min="0" max="100" step="1" value="${p.bgOpacity ?? 100}" />
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Farbu pozadia štvorčeka riadi</label>
      <select id="matColorMetric">${metricOptsHtml(p.colorMetric || 'grade')}</select>
    </div>
    <label class="check-row" style="margin-bottom:8px;"><input type="checkbox" id="matInvertCol" ${p.invertColor ? 'checked' : ''} />Obrátiť poradie farieb palety</label>
    <div class="control-group control-divider">
      <div class="control-row"><label class="control-label">Plynulosť prechodu farieb (0% = čisté skupiny)</label><span class="control-val" id="matColSmoothVal">${p.colorSmoothness ?? 100}%</span></div>
      <input type="range" id="matColSmooth" min="0" max="100" step="1" value="${p.colorSmoothness ?? 100}" />
    </div>
    <div class="grid-2" style="margin-bottom:8px;">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Počet farebných skupín</label>
        <select id="matColGroups">
          <option value="0" ${Number(p.colorGroups ?? 0) === 0 ? 'selected' : ''}>Podľa palety (${en.filter(Boolean).length})</option>
          ${[2, 3, 4, 5, 6, 8, 10, 12].map(v => `<option value="${v}" ${Number(p.colorGroups ?? 0) === v ? 'selected' : ''}>${v} skupín</option>`).join('')}
        </select>
      </div>
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Delenie skupín</label>
        <select id="matColBinMode">
          <option value="linear" ${(p.colorBinMode || 'linear') === 'linear' ? 'selected' : ''}>Lineárne (reálne)</option>
          <option value="quantile" ${p.colorBinMode === 'quantile' ? 'selected' : ''}>Vyvážené (kvantily)</option>
        </select>
      </div>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Zoskupovanie susedných buniek (bloky)</label><span class="control-val" id="matColGrpVal">${p.colorGrouping ?? 0}</span></div>
      <input type="range" id="matColGrp" min="0" max="8" step="1" value="${p.colorGrouping ?? 0}" />
    </div>
    <div class="control-divider">
      <div class="palette-grid" id="matPaletteGrid">
        ${Object.keys(DEFAULT_PALETTES).map(k => {
          const pal = DEFAULT_PALETTES[k];
          return `<button class="palette-btn ${p.palette === k ? 'active' : ''}" data-pal="${k}"><div class="palette-swatches"><span style="background:${rgbToHex(pal.bg)}"></span><span style="background:${rgbToHex(pal.stops[0])}"></span><span style="background:${rgbToHex(pal.stops[1])}"></span><span style="background:${rgbToHex(pal.stops[2])}"></span></div><span class="palette-name">${pal.name}</span></button>`;
        }).join('')}
        <button class="palette-btn ${p.palette === 'custom' ? 'active' : ''}" data-pal="custom"><div class="palette-swatches" id="matCustomSwatch"><span style="background:${cc.bg}"></span><span style="background:${cc.c0}"></span><span style="background:${cc.c1}"></span><span style="background:${cc.c2}"></span></div><span class="palette-name">Vlastná</span></button>
      </div>
      <div class="control-row" style="margin-top:6px; margin-bottom:2px;"><span class="control-label">Uzly palety štvorčekov</span><span class="mono-small">klik na názov = zap/vyp</span></div>
      <div class="custom-colors-grid" id="matColorsGrid">
        <div class="color-slot"><input type="color" id="matBg" value="${cc.bg}" /><span>Papier</span></div>
        ${['Min', 'Str 1', 'Str 2', 'Max'].map((lbl, idx) => `<div class="color-slot ${en[idx] ? '' : 'off'}" data-stop-slot="${idx}"><input type="color" id="matC${idx}" value="${cc['c' + idx]}" /><button type="button" class="color-toggle ${en[idx] ? 'active' : ''}" data-stop="${idx}"><span class="stop-dot"></span>${lbl}</button></div>`).join('')}
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secC);

  secC.querySelector('#matBgOp').addEventListener('input', (e) => { p.bgOpacity = +e.target.value; secC.querySelector('#matBgOpVal').textContent = `${p.bgOpacity}%`; triggerDebounced(); });
  secC.querySelector('#matColorMetric').addEventListener('change', (e) => { p.colorMetric = e.target.value; triggerUpdate(); });
  secC.querySelector('#matInvertCol').addEventListener('change', (e) => { p.invertColor = e.target.checked; triggerUpdate(); });
  secC.querySelector('#matColSmooth').addEventListener('input', (e) => { p.colorSmoothness = +e.target.value; secC.querySelector('#matColSmoothVal').textContent = `${p.colorSmoothness}%`; triggerDebounced(); });
  secC.querySelector('#matColGroups').addEventListener('change', (e) => { p.colorGroups = Number(e.target.value); triggerUpdate(); });
  secC.querySelector('#matColBinMode').addEventListener('change', (e) => { p.colorBinMode = e.target.value; triggerUpdate(); });
  secC.querySelector('#matColGrp').addEventListener('input', (e) => { p.colorGrouping = +e.target.value; secC.querySelector('#matColGrpVal').textContent = `${p.colorGrouping}`; triggerDebounced(); });

  secC.querySelector('#matPaletteGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-btn'); if (!btn) return;
    p.palette = btn.dataset.pal;
    if (p.palette !== 'custom') {
      const pal = DEFAULT_PALETTES[p.palette];
      p.customColors = { bg: rgbToHex(pal.bg), c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]), c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3]) };
    }
    renderLayerInspector(); triggerUpdate();
  });

  ['matBg', 'matC0', 'matC1', 'matC2', 'matC3'].forEach(cid => {
    secC.querySelector(`#${cid}`).addEventListener('input', () => {
      p.customColors = {
        bg: secC.querySelector('#matBg').value, c0: secC.querySelector('#matC0').value,
        c1: secC.querySelector('#matC1').value, c2: secC.querySelector('#matC2').value, c3: secC.querySelector('#matC3').value
      };
      p.palette = 'custom';
      const paper = layerStack.getPaperLayer();
      if (paper && cid === 'matBg') {
        paper.params.color = p.customColors.bg;
        compositor.invalidateLayer(paper.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
        return;
      }
      secC.querySelectorAll('#matPaletteGrid .palette-btn').forEach(b => b.classList.toggle('active', b.dataset.pal === 'custom'));
      const spans = secC.querySelectorAll('#matCustomSwatch span');
      [p.customColors.bg, p.customColors.c0, p.customColors.c1, p.customColors.c2].forEach((col, i) => { if (spans[i]) spans[i].style.background = col; });
      triggerDebounced();
    });
  });

  secC.querySelector('#matColorsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.color-toggle'); if (!btn) return;
    const idx = Number(btn.dataset.stop);
    if (p.enabledStops[idx] && p.enabledStops.filter(Boolean).length <= 1) { showToast('Aspoň jedna farba musí zostať zapnutá.'); return; }
    p.enabledStops[idx] = !p.enabledStops[idx];
    renderLayerInspector(); triggerUpdate();
  });
}

function renderOpticInspector(layer) {
  if (!layer.params) layer.params = {};
  mergeDefaultsInPlace(layer.params, getDefaultOpticParams());
  const p = layer.params;
  if (!p.customColors) p.customColors = { ...getDefaultOpticParams().customColors };
  if (!Array.isArray(p.enabledStops) || p.enabledStops.length !== 4) p.enabledStops = [true, true, true, true];

  const redrawNow = () => {
    compositor.invalidateLayer(layer.id);
    compositor.composeToDisplay(displayCtx, true);
  };
  const redrawDebounced = debounce(redrawNow, 28);

  const isRays = (p.coneMode || 'rays') === 'rays';
  const showPull = p.effectMode === 'magnet' || p.effectMode === 'magnet-blur';
  const showBlur = p.effectMode === 'blur' || p.effectMode === 'magnet-blur';

  // Sekcia A: Poloha oka, smer & geometria kužeľa
  const secA = document.createElement('div');
  secA.className = 'section';
  secA.innerHTML = `
    <div class="section-head">
      <span class="section-title">Oko, Smer &amp; Uhol kužeľa</span>
      <button id="btnResetOpticGeom" class="sm" title="Vrátiť východiskovú polohu oka">↺ Reset</button>
    </div>
    <button id="btnPlaceOptic" class="${app.isPlacingOptic ? 'active' : ''}" style="width:100%; margin-bottom:8px;">
      ${app.isPlacingOptic ? '⌖ Klikni OKO a potiahni SMER na plátne (ESC)' : '⌖ Určiť oko a smer myšou na plátne'}
    </button>
    <div class="mono-small" style="margin-bottom:8px; line-height:1.35;">Tip: rukoväte <b>OKO</b> a <b>SMER</b> môžeš na plátne ťahať myšou kedykoľvek priamo.</div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Uhol otvorenia kužeľa</label><span class="control-val" id="optFovVal">${p.fovAngle}°</span></div>
      <input type="range" id="optFov" min="10" max="180" step="1" value="${p.fovAngle}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Veľkosť / dosah kužeľa</label><span class="control-val" id="optRadVal">${p.radiusPct}%</span></div>
      <input type="range" id="optRad" min="15" max="160" step="1" value="${p.radiusPct}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Smer pohľadu</label><span class="control-val" id="optAimVal">${Math.round(p.aimAngle)}°</span></div>
      <input type="range" id="optAim" min="0" max="359" step="1" value="${Math.round(p.aimAngle)}" />
    </div>
    <div class="offset-grid">
      <div>
        <div class="control-row"><label class="control-label">Pozícia oka X</label><span class="control-val" id="optEyeXVal">${Number(p.eyeX).toFixed(1)}%</span></div>
        <input type="range" id="optEyeX" min="-10" max="110" step="0.5" value="${p.eyeX}" />
      </div>
      <div>
        <div class="control-row"><label class="control-label">Pozícia oka Y</label><span class="control-val" id="optEyeYVal">${Number(p.eyeY).toFixed(1)}%</span></div>
        <input type="range" id="optEyeY" min="-10" max="110" step="0.5" value="${p.eyeY}" />
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secA);

  secA.querySelector('#btnPlaceOptic').addEventListener('click', () => {
    setOpticPlaceMode(!app.isPlacingOptic);
    if (app.isPlacingOptic) showToast('Klikni na plátno pre polohu oka a potiahni myšou v smere pohľadu.');
  });
  secA.querySelector('#btnResetOpticGeom').addEventListener('click', () => {
    const def = getDefaultOpticParams();
    p.eyeX = def.eyeX; p.eyeY = def.eyeY; p.aimAngle = def.aimAngle; p.fovAngle = def.fovAngle; p.radiusPct = def.radiusPct;
    renderLayerInspector(); redrawNow();
  });
  secA.querySelector('#optFov').addEventListener('input', (e) => { p.fovAngle = +e.target.value; secA.querySelector('#optFovVal').textContent = `${p.fovAngle}°`; redrawDebounced(); });
  secA.querySelector('#optRad').addEventListener('input', (e) => { p.radiusPct = +e.target.value; secA.querySelector('#optRadVal').textContent = `${p.radiusPct}%`; redrawDebounced(); });
  secA.querySelector('#optAim').addEventListener('input', (e) => { p.aimAngle = +e.target.value; secA.querySelector('#optAimVal').textContent = `${Math.round(p.aimAngle)}°`; redrawDebounced(); });
  secA.querySelector('#optEyeX').addEventListener('input', (e) => { p.eyeX = +e.target.value; secA.querySelector('#optEyeXVal').textContent = `${p.eyeX.toFixed(1)}%`; redrawDebounced(); });
  secA.querySelector('#optEyeY').addEventListener('input', (e) => { p.eyeY = +e.target.value; secA.querySelector('#optEyeYVal').textContent = `${p.eyeY.toFixed(1)}%`; redrawDebounced(); });

  // Sekcia B: Štruktúra kužeľa (1. Lúče od oka vs. 2. Kružnice zo stredu oka) & Medzery
  const secB = document.createElement('div');
  secB.className = 'section';
  secB.innerHTML = `
    <div class="section-head"><span class="section-title">Delenie kužeľa &amp; Medzery</span></div>
    <div class="mode-switch" id="optConeModeSwitch">
      <button type="button" class="${isRays ? 'active' : ''}" data-cmode="rays">1. Lúče od oka</button>
      <button type="button" class="${!isRays ? 'active' : ''}" data-cmode="rings">2. Kružnice z oka</button>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Šírka úsekov</label>
      <select id="optDistSel">
        <option value="uniform" ${p.distribution === 'uniform' ? 'selected' : ''}>a) Rovnomerné úseky</option>
        <option value="center-wide" ${p.distribution === 'center-wide' ? 'selected' : ''}>b) V strede širšie, ku krajom užšie</option>
        <option value="eye-narrow" ${p.distribution === 'eye-narrow' ? 'selected' : ''}>c) Od prvého úzke → k okraju širšie</option>
      </select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Počet úsekov (3 široké ↔ 64 úzke)</label><span class="control-val" id="optSegCntVal">${p.segmentCount}</span></div>
      <input type="range" id="optSegCnt" min="3" max="64" step="1" value="${p.segmentCount}" />
    </div>
    <label class="check-row" style="margin-top:8px;"><input type="checkbox" id="optGapOn" ${p.gapEnabled !== false ? 'checked' : ''} />Medzery medzi úsekmi</label>
    <div id="optGapWrap" class="${p.gapEnabled !== false ? '' : 'hidden'}" style="margin-top:6px;">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Typ medzier</label>
        <select id="optGapMode">
          <option value="uniform" ${p.gapMode === 'uniform' ? 'selected' : ''}>Rovnaké medzery</option>
          <option value="dynamic" ${p.gapMode === 'dynamic' ? 'selected' : ''}>Dynamické medzery</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Šírka medzier</label><span class="control-val" id="optGapSizeVal">${p.gapSize}%</span></div>
        <input type="range" id="optGapSize" min="2" max="65" step="1" value="${p.gapSize}" />
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secB);

  secB.querySelector('#optConeModeSwitch').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-cmode]');
    if (!btn || btn.dataset.cmode === p.coneMode) return;
    p.coneMode = btn.dataset.cmode;
    // Prispôsobíme tok farieb tak, aby pri prstencoch išli od oka von a pri lúčoch symetricky
    if (p.coneMode === 'rings' && p.colorFlow === 'symmetric') p.colorFlow = 'progressive';
    else if (p.coneMode === 'rays' && p.colorFlow === 'progressive') p.colorFlow = 'symmetric';
    renderLayerInspector(); redrawNow();
  });
  secB.querySelector('#optDistSel').addEventListener('change', (e) => { p.distribution = e.target.value; redrawNow(); });
  secB.querySelector('#optSegCnt').addEventListener('input', (e) => { p.segmentCount = +e.target.value; secB.querySelector('#optSegCntVal').textContent = `${p.segmentCount}`; redrawDebounced(); });
  secB.querySelector('#optGapOn').addEventListener('change', (e) => {
    p.gapEnabled = e.target.checked;
    secB.querySelector('#optGapWrap').classList.toggle('hidden', !p.gapEnabled);
    redrawNow();
  });
  secB.querySelector('#optGapMode').addEventListener('change', (e) => { p.gapMode = e.target.value; redrawNow(); });
  secB.querySelector('#optGapSize').addEventListener('input', (e) => { p.gapSize = +e.target.value; secB.querySelector('#optGapSizeVal').textContent = `${p.gapSize}%`; redrawDebounced(); });

  // Sekcia C: Deformácia podkladu (Magnetické pritiahnutie & Progresívne rozmazanie)
  const secC = document.createElement('div');
  secC.className = 'section';
  secC.innerHTML = `
    <div class="section-head"><span class="section-title">Deformácia podkladu (Magnet &amp; Blur)</span></div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Efekt kužeľa na podklad</label>
      <select id="optEffectSel">
        <option value="magnet" ${p.effectMode === 'magnet' ? 'selected' : ''}>Magnetické pritiahnutie k oku</option>
        <option value="blur" ${p.effectMode === 'blur' ? 'selected' : ''}>Rozmazanie do diaľky od oka</option>
        <option value="magnet-blur" ${p.effectMode === 'magnet-blur' ? 'selected' : ''}>Magnet + Rozmazanie naraz</option>
        <option value="color-only" ${p.effectMode === 'color-only' ? 'selected' : ''}>Iba farebné lúče (bez deformácie)</option>
      </select>
    </div>
    <div id="optPullWrap" class="${showPull ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Profil ťahu magnetu</label>
        <select id="optPullProfile">
          <option value="center-strong" ${(p.pullProfile || 'center-strong') === 'center-strong' ? 'selected' : ''}>${isRays ? 'Stred najviac → boky najmenej' : 'Najďalej od oka najviac → k oku menej'}</option>
          <option value="edge-strong" ${p.pullProfile === 'edge-strong' ? 'selected' : ''}>${isRays ? 'Boky najviac → stred najmenej' : 'Najbližšie k oku najviac → von menej'}</option>
          <option value="uniform" ${p.pullProfile === 'uniform' ? 'selected' : ''}>Rovnomerne cez celý kužeľ</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Sila pritiahnutia k oku (magnet)</label><span class="control-val" id="optPullVal">${p.pullStrength}%</span></div>
        <input type="range" id="optPull" min="0" max="100" step="1" value="${p.pullStrength}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">${isRays ? 'Sústredenie ťahu na stredový lúč' : 'Akcent ťahu na najvzdialenejší prstenec'}</label><span class="control-val" id="optPullCurveVal">${Number(p.pullCurve).toFixed(2)}×</span></div>
        <input type="range" id="optPullCurve" min="0.5" max="3.0" step="0.05" value="${p.pullCurve}" />
      </div>
      <div class="control-group control-divider">
        <label class="control-label" style="display:block; margin-bottom:4px;">Okraj plagátu pri pritiahnutí</label>
        <select id="optEdgeMode">
          <option value="extend" ${(p.edgeMode || 'extend') === 'extend' ? 'selected' : ''}>Dorátať generovaný podklad (DEM reliéf / papier)</option>
          <option value="mirror" ${p.edgeMode === 'mirror' ? 'selected' : ''}>Zrkadliť okraj plátna (bez pruhov)</option>
          <option value="clamp" ${p.edgeMode === 'clamp' ? 'selected' : ''}>Natiahnuť krajný pixel</option>
          <option value="transparent" ${p.edgeMode === 'transparent' ? 'selected' : ''}>Prázdny okraj (priehľadný)</option>
        </select>
      </div>
    </div>
    <div id="optBlurWrap" class="${showBlur ? '' : 'hidden'}">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Sila rozmazania do diaľky</label><span class="control-val" id="optBlurVal">${p.blurStrength}%</span></div>
        <input type="range" id="optBlur" min="0" max="100" step="1" value="${p.blurStrength}" />
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secC);

  secC.querySelector('#optEffectSel').addEventListener('change', (e) => {
    p.effectMode = e.target.value;
    if (p.effectMode === 'color-only' && (p.colorOpacity ?? 0) < 40) p.colorOpacity = 90;
    renderLayerInspector(); redrawNow();
  });
  secC.querySelector('#optPullProfile').addEventListener('change', (e) => { p.pullProfile = e.target.value; redrawNow(); });
  secC.querySelector('#optEdgeMode').addEventListener('change', (e) => { p.edgeMode = e.target.value; redrawNow(); });
  secC.querySelector('#optPull').addEventListener('input', (e) => { p.pullStrength = +e.target.value; secC.querySelector('#optPullVal').textContent = `${p.pullStrength}%`; redrawDebounced(); });
  secC.querySelector('#optPullCurve').addEventListener('input', (e) => { p.pullCurve = +e.target.value; secC.querySelector('#optPullCurveVal').textContent = `${p.pullCurve.toFixed(2)}×`; redrawDebounced(); });
  secC.querySelector('#optBlur').addEventListener('input', (e) => { p.blurStrength = +e.target.value; secC.querySelector('#optBlurVal').textContent = `${p.blurStrength}%`; redrawDebounced(); });

  // Sekcia D: Farebnosť lúčov & Paleta (preddefinované + vlastná paleta)
  const secD = document.createElement('div');
  secD.className = 'section';
  const cc = p.customColors;
  const en = p.enabledStops;
  secD.innerHTML = `
    <div class="section-head"><span class="section-title">Farby lúčov &amp; Paleta</span></div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Intenzita farby lúčov (0% = čistá optika)</label><span class="control-val" id="optColOpVal">${p.colorOpacity}%</span></div>
      <input type="range" id="optColOp" min="0" max="100" step="1" value="${p.colorOpacity}" />
    </div>
    <div class="grid-2" style="margin-bottom:8px;">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Miešanie farby</label>
        <select id="optColBlend">
          <option value="overlay" ${p.colorBlend === 'overlay' ? 'selected' : ''}>Prekrytie (overlay)</option>
          <option value="multiply" ${p.colorBlend === 'multiply' ? 'selected' : ''}>Násobenie (multiply)</option>
          <option value="screen" ${p.colorBlend === 'screen' ? 'selected' : ''}>Závoj (screen)</option>
          <option value="source-over" ${p.colorBlend === 'source-over' ? 'selected' : ''}>Normálne (krycie)</option>
        </select>
      </div>
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Rozloženie farieb</label>
        <select id="optColFlow">
          <option value="symmetric" ${p.colorFlow === 'symmetric' ? 'selected' : ''}>Symetricky zo stredu</option>
          <option value="progressive" ${p.colorFlow === 'progressive' ? 'selected' : ''}>Postupne od oka von</option>
          <option value="alternating" ${p.colorFlow === 'alternating' ? 'selected' : ''}>Striedavo po úsekoch</option>
          <option value="mono" ${p.colorFlow === 'mono' ? 'selected' : ''}>Monochromatická</option>
        </select>
      </div>
    </div>
    <div class="control-divider">
      <div class="palette-grid" id="optPaletteGrid">
        ${Object.keys(DEFAULT_PALETTES).map(k => {
          const pal = DEFAULT_PALETTES[k];
          return `<button class="palette-btn ${p.palette === k ? 'active' : ''}" data-pal="${k}"><div class="palette-swatches"><span style="background:${rgbToHex(pal.bg)}"></span><span style="background:${rgbToHex(pal.stops[0])}"></span><span style="background:${rgbToHex(pal.stops[1])}"></span><span style="background:${rgbToHex(pal.stops[2])}"></span></div><span class="palette-name">${pal.name}</span></button>`;
        }).join('')}
        <button class="palette-btn ${p.palette === 'custom' ? 'active' : ''}" data-pal="custom"><div class="palette-swatches" id="optCustomSwatch"><span style="background:${cc.bg}"></span><span style="background:${cc.c0}"></span><span style="background:${cc.c1}"></span><span style="background:${cc.c2}"></span></div><span class="palette-name">Vlastná</span></button>
      </div>
      <div class="control-row" style="margin-top:6px; margin-bottom:2px;"><span class="control-label">Uzly palety kužeľa</span><span class="mono-small">klik na názov = zap/vyp</span></div>
      <div class="custom-colors-grid" id="optColorsGrid">
        <div class="color-slot"><input type="color" id="optBg" value="${cc.bg}" /><span>Papier</span></div>
        ${['Farba 1', 'Farba 2', 'Farba 3', 'Farba 4'].map((lbl, idx) => `<div class="color-slot ${en[idx] ? '' : 'off'}" data-stop-slot="${idx}"><input type="color" id="optC${idx}" value="${cc['c' + idx]}" /><button type="button" class="color-toggle ${en[idx] ? 'active' : ''}" data-stop="${idx}"><span class="stop-dot"></span>${lbl}</button></div>`).join('')}
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secD);

  secD.querySelector('#optColOp').addEventListener('input', (e) => { p.colorOpacity = +e.target.value; secD.querySelector('#optColOpVal').textContent = `${p.colorOpacity}%`; redrawDebounced(); });
  secD.querySelector('#optColBlend').addEventListener('change', (e) => { p.colorBlend = e.target.value; redrawNow(); });
  secD.querySelector('#optColFlow').addEventListener('change', (e) => { p.colorFlow = e.target.value; redrawNow(); });

  secD.querySelector('#optPaletteGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-btn'); if (!btn) return;
    p.palette = btn.dataset.pal;
    if (p.palette !== 'custom') {
      const pal = DEFAULT_PALETTES[p.palette];
      p.customColors = { bg: rgbToHex(pal.bg), c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]), c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3]) };
    }
    renderLayerInspector(); redrawNow();
  });

  ['optBg', 'optC0', 'optC1', 'optC2', 'optC3'].forEach(cid => {
    secD.querySelector(`#${cid}`).addEventListener('input', () => {
      p.customColors = {
        bg: secD.querySelector('#optBg').value, c0: secD.querySelector('#optC0').value,
        c1: secD.querySelector('#optC1').value, c2: secD.querySelector('#optC2').value, c3: secD.querySelector('#optC3').value
      };
      p.palette = 'custom';
      const paper = layerStack.getPaperLayer();
      if (paper && cid === 'optBg') {
        paper.params.color = p.customColors.bg;
        compositor.invalidateLayer(paper.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
        return;
      }
      secD.querySelectorAll('.palette-btn').forEach(b => b.classList.toggle('active', b.dataset.pal === 'custom'));
      const spans = secD.querySelectorAll('#optCustomSwatch span');
      [p.customColors.bg, p.customColors.c0, p.customColors.c1, p.customColors.c2].forEach((col, i) => { if (spans[i]) spans[i].style.background = col; });
      redrawDebounced();
    });
  });

  secD.querySelector('#optColorsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.color-toggle'); if (!btn) return;
    const idx = Number(btn.dataset.stop);
    if (p.enabledStops[idx] && p.enabledStops.filter(Boolean).length <= 1) { showToast('Aspoň jedna farba musí zostať zapnutá.'); return; }
    p.enabledStops[idx] = !p.enabledStops[idx];
    renderLayerInspector(); redrawNow();
  });
}

function renderShapesInspector(layer) {
  if (!layer.params) layer.params = {}; mergeDefaultsInPlace(layer.params, getDefaultShapesParams());
  const p = layer.params;
  if (!p.customColors) p.customColors = getDefaultShapesParams().customColors;
  if (!Array.isArray(p.enabledStops) || p.enabledStops.length !== 4) p.enabledStops = [true, true, true, true];

  const triggerUpdate = () => {
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false }).then(() => {
      const st = document.getElementById('shapesMetaStatus');
      const m = compositor.shapesCache.get(layer.id) || compositor.lastShapesMeta;
      if (st && m) {
        st.textContent = p.layoutMode === 'non-overlap'
          ? `Umiestnených ${m.placedCount} / ${m.requestedCount} tvarov bez prieniku`
          : `Vykreslených ${m.placedCount} tvarov po GPX trase`;
      }
    });
  };

  const triggerDebounced = debounce(triggerUpdate, 75);

  const meta = compositor.shapesCache.get(layer.id) || compositor.lastShapesMeta;
  const metaTxt = meta
    ? (p.layoutMode === 'non-overlap'
      ? `Umiestnených ${meta.placedCount} / ${meta.requestedCount} tvarov bez prieniku`
      : `Vykreslených ${meta.placedCount} tvarov po GPX trase`)
    : 'Pilulky a geometrické tvary s objemovým gradientom';

  const gpxMetricOpts = (cur, includeProgress = false) => {
    const items = [
      ['manual',    'Manuálne (pevná hodnota)'],
      ['speed',     'Rýchlosť (GPX km/h)'],
      ['grade',     'Sklon terénu (%)'],
      ['ele',       'Nadmorská výška (m)'],
      ['hr',        'Srdcový tep (HR bpm)'],
      ['curvature', 'Krivosť zákrut (geometria)'],
      ['decel',     'Spomalenie Δv (brzdenie)']
    ];
    if (includeProgress) items.splice(1, 0, ['progress', 'Priebeh trasy (štart → cieľ)']);
    return items.map(([v, l]) => `<option value="${v}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('');
  };

  // Sekcia A: Tvar, Počet & Režim prienikov (a / b / c)
  const secA = document.createElement('div');
  secA.className = 'section';
  secA.innerHTML = `
    <div class="section-head">
      <span class="section-title">Tvary, Počet &amp; Prieniky</span>
      <button id="btnRefreshShapes" class="sm">↺ Prepočítať</button>
    </div>
    <div class="mono-small" id="shapesMetaStatus" style="margin-bottom:8px; line-height:1.35;">${escapeHtml(metaTxt)}</div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label>
      <select id="shTrackSel">${buildTrackSelectorHtml(p.trackId)}</select>
    </div>
    <div class="grid-2" style="margin-bottom:8px;">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Typ tvaru</label>
        <select id="shTypeSel">
          <option value="pill" ${p.shapeType === 'pill' ? 'selected' : ''}>Pilulka (kapsula)</option>
          <option value="circle" ${p.shapeType === 'circle' ? 'selected' : ''}>Kruh / Disk</option>
          <option value="squircle" ${p.shapeType === 'squircle' ? 'selected' : ''}>Zaoblený blok</option>
          <option value="diamond" ${p.shapeType === 'diamond' ? 'selected' : ''}>Kosoštvorec</option>
        </select>
      </div>
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Orientácia</label>
        <select id="shOrientSel">
          <option value="perp" ${p.orientMode === 'perp' ? 'selected' : ''}>Kolmo na trasu</option>
          <option value="tangent" ${p.orientMode === 'tangent' ? 'selected' : ''}>Pozdĺž trasy</option>
          <option value="fixed" ${p.orientMode === 'fixed' ? 'selected' : ''}>Pevný uhol (0° = vodorovne)</option>
          <option value="gpx-spin" ${p.orientMode === 'gpx-spin' ? 'selected' : ''}>Rotácia podľa GPX</option>
        </select>
      </div>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Uhol / ofset rotácie</label><span class="control-val" id="shAngleVal">${p.fixedAngle}°</span></div>
      <input type="range" id="shAngle" min="0" max="359" step="1" value="${p.fixedAngle}" />
    </div>
    <div class="control-group control-divider">
      <div class="control-row"><label class="control-label">Počet tvarov</label><span class="control-val" id="shCountVal">${p.count}</span></div>
      <input type="range" id="shCount" min="2" max="120" step="1" value="${p.count}" />
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Režim nadväznosti tvarov</label>
      <select id="shLayoutSel">
        <option value="overlap" ${p.layoutMode === 'overlap' ? 'selected' : ''}>a) Cez seba (prekrytie)</option>
        <option value="soft-merge" ${p.layoutMode === 'soft-merge' ? 'selected' : ''}>b) Cez seba so zlúčeným mäkkým prienikom (SDF)</option>
        <option value="non-overlap" ${p.layoutMode === 'non-overlap' ? 'selected' : ''}>c) Posun po trase bez prieniku</option>
      </select>
    </div>

    <div id="shOverlapOpts" class="${p.layoutMode === 'overlap' ? '' : 'hidden'}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Poradie prekrytia</label>
        <select id="shOrderSel">
          <option value="start-to-end" ${p.drawOrder !== 'end-to-start' ? 'selected' : ''}>Štart naspodku → Cieľ navrchu</option>
          <option value="end-to-start" ${p.drawOrder === 'end-to-start' ? 'selected' : ''}>Cieľ naspodku → Štart navrchu</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Jemný kontaktný tieň pri prekrytí</label><span class="control-val" id="shShadowVal">${p.contactShadow}%</span></div>
        <input type="range" id="shShadow" min="0" max="100" step="2" value="${p.contactShadow}" />
      </div>
    </div>

    <div id="shMergeOpts" class="${p.layoutMode === 'soft-merge' ? '' : 'hidden'}">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Sila mäkkého zlúčenia prieniku</label><span class="control-val" id="shMergeVal">${p.mergeSmoothness} px</span></div>
        <input type="range" id="shMerge" min="4" max="120" step="2" value="${p.mergeSmoothness}" />
      </div>
    </div>

    <div id="shNonOverlapOpts" class="${p.layoutMode === 'non-overlap' ? '' : 'hidden'}">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Odstup medzi tvarmi (0 px = dotyk)</label><span class="control-val" id="shGapVal">${p.shapeGap} px</span></div>
        <input type="range" id="shGap" min="0" max="48" step="1" value="${p.shapeGap}" />
      </div>
      <label class="check-row"><input type="checkbox" id="shPackTight" ${p.packTight ? 'checked' : ''} />Ukladať natesno za sebou od štartu</label>
    </div>
  `;
  el.layerInspector.appendChild(secA);

  secA.querySelector('#btnRefreshShapes').addEventListener('click', triggerUpdate);
  secA.querySelector('#shTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; triggerUpdate(); });
  secA.querySelector('#shTypeSel').addEventListener('change', (e) => { p.shapeType = e.target.value; renderLayerInspector(); triggerUpdate(); });
  secA.querySelector('#shOrientSel').addEventListener('change', (e) => { p.orientMode = e.target.value; triggerUpdate(); });
  secA.querySelector('#shAngle').addEventListener('input', (e) => { p.fixedAngle = +e.target.value; secA.querySelector('#shAngleVal').textContent = `${p.fixedAngle}°`; triggerDebounced(); });
  secA.querySelector('#shCount').addEventListener('input', (e) => { p.count = +e.target.value; secA.querySelector('#shCountVal').textContent = `${p.count}`; triggerDebounced(); });
  secA.querySelector('#shLayoutSel').addEventListener('change', (e) => {
    p.layoutMode = e.target.value;
    secA.querySelector('#shOverlapOpts').classList.toggle('hidden', p.layoutMode !== 'overlap');
    secA.querySelector('#shMergeOpts').classList.toggle('hidden', p.layoutMode !== 'soft-merge');
    secA.querySelector('#shNonOverlapOpts').classList.toggle('hidden', p.layoutMode !== 'non-overlap');
    triggerUpdate();
  });
  secA.querySelector('#shOrderSel').addEventListener('change', (e) => { p.drawOrder = e.target.value; triggerUpdate(); });
  secA.querySelector('#shShadow').addEventListener('input', (e) => { p.contactShadow = +e.target.value; secA.querySelector('#shShadowVal').textContent = `${p.contactShadow}%`; triggerDebounced(); });
  secA.querySelector('#shMerge').addEventListener('input', (e) => { p.mergeSmoothness = +e.target.value; secA.querySelector('#shMergeVal').textContent = `${p.mergeSmoothness} px`; triggerDebounced(); });
  secA.querySelector('#shGap').addEventListener('input', (e) => { p.shapeGap = +e.target.value; secA.querySelector('#shGapVal').textContent = `${p.shapeGap} px`; triggerDebounced(); });
  secA.querySelector('#shPackTight').addEventListener('change', (e) => { p.packTight = e.target.checked; triggerUpdate(); });

  // Sekcia B: Veľkosť tvarov (manuálne + GPX modulácia)
  const secB = document.createElement('div');
  secB.className = 'section';
  secB.innerHTML = `
    <div class="section-head"><span class="section-title">Veľkosť &amp; GPX Modulácia</span></div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Základná hrúbka / veľkosť</label><span class="control-val" id="shBaseSizeVal">${p.baseSize} px</span></div>
      <input type="range" id="shBaseSize" min="14" max="320" step="2" value="${p.baseSize}" />
    </div>
    <div class="control-group ${p.shapeType === 'circle' ? 'hidden' : ''}">
      <div class="control-row"><label class="control-label">Pomer dĺžky k hrúbke (pilulka)</label><span class="control-val" id="shAspectVal">${p.aspectRatio}%</span></div>
      <input type="range" id="shAspect" min="100" max="520" step="5" value="${p.aspectRatio}" />
    </div>
    <div class="control-group control-divider">
      <label class="control-label" style="display:block; margin-bottom:4px;">Veľkosť tvarov riadi GPX metrika</label>
      <select id="shSizeMetric">${gpxMetricOpts(p.sizeMetric, false)}</select>
    </div>
    <div id="shSizeGpxWrap" class="${p.sizeMetric === 'manual' ? 'hidden' : ''}">
      <div class="control-group">
        <label class="control-label" style="display:block; margin-bottom:4px;">Čo má GPX metrika meniť</label>
        <select id="shSizeTarget">
          <option value="length" ${p.sizeTarget === 'length' ? 'selected' : ''}>Iba dĺžku pilulky (rovnaká hrúbka)</option>
          <option value="both" ${p.sizeTarget === 'both' ? 'selected' : ''}>Celkovú veľkosť (dĺžku aj hrúbku)</option>
          <option value="thickness" ${p.sizeTarget === 'thickness' ? 'selected' : ''}>Iba hrúbku tvaru</option>
        </select>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Sila vplyvu GPX na veľkosť</label><span class="control-val" id="shSizeDepthVal">${p.sizeDepth}%</span></div>
        <input type="range" id="shSizeDepth" min="0" max="100" step="2" value="${p.sizeDepth}" />
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secB);

  secB.querySelector('#shBaseSize').addEventListener('input', (e) => { p.baseSize = +e.target.value; secB.querySelector('#shBaseSizeVal').textContent = `${p.baseSize} px`; triggerDebounced(); });
  secB.querySelector('#shAspect').addEventListener('input', (e) => { p.aspectRatio = +e.target.value; secB.querySelector('#shAspectVal').textContent = `${p.aspectRatio}%`; triggerDebounced(); });
  secB.querySelector('#shSizeMetric').addEventListener('change', (e) => {
    p.sizeMetric = e.target.value;
    secB.querySelector('#shSizeGpxWrap').classList.toggle('hidden', p.sizeMetric === 'manual');
    triggerUpdate();
  });
  secB.querySelector('#shSizeTarget').addEventListener('change', (e) => { p.sizeTarget = e.target.value; triggerUpdate(); });
  secB.querySelector('#shSizeDepth').addEventListener('input', (e) => { p.sizeDepth = +e.target.value; secB.querySelector('#shSizeDepthVal').textContent = `${p.sizeDepth}%`; triggerDebounced(); });

  // Sekcia C: Vnútorný gradient, 3D objem & paleta farieb
  const secC = document.createElement('div');
  secC.className = 'section';
  const cc = p.customColors;
  const en = p.enabledStops;
  secC.innerHTML = `
    <div class="section-head"><span class="section-title">Vnútorný gradient &amp; Paleta</span></div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Štýl vnútorného gradientu</label>
      <select id="shGradStyle">
        <option value="mesh-glow" ${p.gradientStyle === 'mesh-glow' ? 'selected' : ''}>Objemový mesh &amp; žiara (airbrush)</option>
        <option value="linear-along" ${p.gradientStyle === 'linear-along' ? 'selected' : ''}>Lineárny pozdĺž tvaru</option>
        <option value="linear-across" ${p.gradientStyle === 'linear-across' ? 'selected' : ''}>Lineárny naprieč tvarom</option>
        <option value="radial-core" ${p.gradientStyle === 'radial-core' ? 'selected' : ''}>Radiálny od stredu k okraju</option>
      </select>
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Vnútorný gradient riadi GPX</label>
      <select id="shGradMetric">${gpxMetricOpts(p.gradMetric, true)}</select>
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Rozsah palety vnútri tvaru</label><span class="control-val" id="shGradSpreadVal">${p.gradSpread}%</span></div>
      <input type="range" id="shGradSpread" min="15" max="100" step="2" value="${p.gradSpread}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Posun fázového gradientu</label><span class="control-val" id="shGradShiftVal">${p.gradShift}%</span></div>
      <input type="range" id="shGradShift" min="0" max="100" step="1" value="${p.gradShift}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Vnútorná žiara (ohnisko)</label><span class="control-val" id="shGlowVal">${p.innerGlow}%</span></div>
      <input type="range" id="shGlow" min="0" max="100" step="2" value="${p.innerGlow}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">3D plastickosť &amp; okrajový lesk</label><span class="control-val" id="shVolVal">${p.volume3D}%</span></div>
      <input type="range" id="shVol" min="0" max="100" step="2" value="${p.volume3D}" />
    </div>
    <div class="control-group">
      <div class="control-row"><label class="control-label">Jemné airbrush / riso zrno</label><span class="control-val" id="shGrainVal">${p.grain}%</span></div>
      <input type="range" id="shGrain" min="0" max="100" step="2" value="${p.grain}" />
    </div>

    <div class="control-divider">
      <div class="palette-grid" id="shPaletteGrid">
        ${Object.keys(DEFAULT_PALETTES).map(k => {
          const pal = DEFAULT_PALETTES[k];
          return `<button class="palette-btn ${p.palette === k ? 'active' : ''}" data-pal="${k}"><div class="palette-swatches"><span style="background:${rgbToHex(pal.bg)}"></span><span style="background:${rgbToHex(pal.stops[0])}"></span><span style="background:${rgbToHex(pal.stops[1])}"></span><span style="background:${rgbToHex(pal.stops[2])}"></span></div><span class="palette-name">${pal.name}</span></button>`;
        }).join('')}
        <button class="palette-btn ${p.palette === 'custom' ? 'active' : ''}" data-pal="custom"><div class="palette-swatches" id="shCustomSwatch"><span style="background:${cc.bg}"></span><span style="background:${cc.c0}"></span><span style="background:${cc.c1}"></span><span style="background:${cc.c2}"></span></div><span class="palette-name">Vlastná</span></button>
      </div>
      <div class="control-row" style="margin-top:6px; margin-bottom:2px;"><span class="control-label">Uzly palety tvarov</span><span class="mono-small">klik na názov = zap/vyp</span></div>
      <div class="custom-colors-grid" id="shColorsGrid">
        <div class="color-slot"><input type="color" id="shBg" value="${cc.bg}" /><span>Papier</span></div>
        ${['Farba 1', 'Farba 2', 'Farba 3', 'Farba 4'].map((lbl, idx) => `<div class="color-slot ${en[idx] ? '' : 'off'}" data-stop-slot="${idx}"><input type="color" id="shC${idx}" value="${cc['c' + idx]}" /><button type="button" class="color-toggle ${en[idx] ? 'active' : ''}" data-stop="${idx}"><span class="stop-dot"></span>${lbl}</button></div>`).join('')}
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secC);

  secC.querySelector('#shGradStyle').addEventListener('change', (e) => { p.gradientStyle = e.target.value; triggerUpdate(); });
  secC.querySelector('#shGradMetric').addEventListener('change', (e) => { p.gradMetric = e.target.value; triggerUpdate(); });
  secC.querySelector('#shGradSpread').addEventListener('input', (e) => { p.gradSpread = +e.target.value; secC.querySelector('#shGradSpreadVal').textContent = `${p.gradSpread}%`; triggerDebounced(); });
  secC.querySelector('#shGradShift').addEventListener('input', (e) => { p.gradShift = +e.target.value; secC.querySelector('#shGradShiftVal').textContent = `${p.gradShift}%`; triggerDebounced(); });
  secC.querySelector('#shGlow').addEventListener('input', (e) => { p.innerGlow = +e.target.value; secC.querySelector('#shGlowVal').textContent = `${p.innerGlow}%`; triggerDebounced(); });
  secC.querySelector('#shVol').addEventListener('input', (e) => { p.volume3D = +e.target.value; secC.querySelector('#shVolVal').textContent = `${p.volume3D}%`; triggerDebounced(); });
  secC.querySelector('#shGrain').addEventListener('input', (e) => { p.grain = +e.target.value; secC.querySelector('#shGrainVal').textContent = `${p.grain}%`; triggerDebounced(); });

  secC.querySelector('#shPaletteGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.palette-btn'); if (!btn) return;
    p.palette = btn.dataset.pal;
    if (p.palette !== 'custom') {
      const pal = DEFAULT_PALETTES[p.palette];
      p.customColors = { bg: rgbToHex(pal.bg), c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]), c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3]) };
    }
    renderLayerInspector(); triggerUpdate();
  });

  ['shBg', 'shC0', 'shC1', 'shC2', 'shC3'].forEach(cid => {
    secC.querySelector(`#${cid}`).addEventListener('input', () => {
      p.customColors = {
        bg: secC.querySelector('#shBg').value, c0: secC.querySelector('#shC0').value,
        c1: secC.querySelector('#shC1').value, c2: secC.querySelector('#shC2').value, c3: secC.querySelector('#shC3').value
      };
      p.palette = 'custom';
      const paper = layerStack.getPaperLayer();
      if (paper && cid === 'shBg') {
        paper.params.color = p.customColors.bg;
        compositor.invalidateLayer(paper.id);
        refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
        return;
      }
      secC.querySelectorAll('.palette-btn').forEach(b => b.classList.toggle('active', b.dataset.pal === 'custom'));
      const spans = secC.querySelectorAll('#shCustomSwatch span');
      [p.customColors.bg, p.customColors.c0, p.customColors.c1, p.customColors.c2].forEach((col, i) => { if (spans[i]) spans[i].style.background = col; });
      triggerDebounced();
    });
  });

  secC.querySelector('#shColorsGrid').addEventListener('click', (e) => {
    const btn = e.target.closest('.color-toggle'); if (!btn) return;
    const idx = Number(btn.dataset.stop);
    if (p.enabledStops[idx] && p.enabledStops.filter(Boolean).length <= 1) { showToast('Aspoň jedna farba musí zostať zapnutá.'); return; }
    p.enabledStops[idx] = !p.enabledStops[idx];
    renderLayerInspector(); triggerUpdate();
  });
}

function renderPowderInspector(layer) {
  const sec = document.createElement('div');
  sec.className = 'section';
  const meta = compositor.lastPowderMeta;
  const statusTxt = meta
    ? (meta.isFallback
      ? `Offline syntetický terén · ${meta.particleCount || 0} častíc`
      : `AWS DEM (${meta.tileCount} dlaždíc) · ${Math.round((meta.particleCount || 0) / 1000)} tis. častíc`)
    : 'Sypký prach/cukor na GPS teréne + brázda a balistika GPX';

  sec.innerHTML = `
    <div class="section-head">
      <span class="section-title">Prach &amp; Reliéf (Posyp DEM)</span>
      <button id="btnRefreshPowder" class="sm">↺ Prepočítať</button>
    </div>
    <div class="mono-small" style="margin-bottom:8px; line-height:1.35;">${escapeHtml(statusTxt)}</div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa &amp; GPS súradnice</label>
      <select id="powderTrackSel">${buildTrackSelectorHtml(layer.params.trackId)}</select>
    </div>
    <div id="powderSchemaWrap" class="control-divider"></div>
  `;
  el.layerInspector.appendChild(sec);

  const triggerUpdate = () => {
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
  };

  sec.querySelector('#powderTrackSel').addEventListener('change', (e) => {
    layer.params.trackId = e.target.value || null;
    triggerUpdate();
  });
  sec.querySelector('#btnRefreshPowder').addEventListener('click', () => {
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false }).then(renderLayerInspector);
  });

  buildSchemaControls(sec.querySelector('#powderSchemaWrap'), powderLayerPlugin.params, layer.params, {
    onInput: () => { compositor.invalidateLayer(layer.id); debouncedRefreshStatic(); },
    onChange: () => triggerUpdate()
  });
}

function renderBleedInspector(layer) {
  const sec = document.createElement('div');
  sec.className = 'section';
  sec.innerHTML = `
    <div class="section-head">
      <span class="section-title">Rozpitie · Voda &amp; Akryl (bez štrbiny)</span>
      <button id="btnRefreshBleed" class="sm">↺ Prepočítať</button>
    </div>
    <div class="mono-small" style="margin-bottom:8px; line-height:1.35;">
      Organické kapilárne vlákna, vodné vlny &amp; coffee-ring okraje priamo z GPX trasy.
    </div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label>
      <select id="bleedTrackSel">${buildTrackSelectorHtml(layer.params.trackId)}</select>
    </div>
    <div id="bleedSchemaWrap" class="control-divider"></div>
  `;
  el.layerInspector.appendChild(sec);

  const triggerUpdate = () => {
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
  };

  sec.querySelector('#bleedTrackSel').addEventListener('change', (e) => {
    layer.params.trackId = e.target.value || null;
    triggerUpdate();
  });
  sec.querySelector('#btnRefreshBleed').addEventListener('click', triggerUpdate);

  buildSchemaControls(sec.querySelector('#bleedSchemaWrap'), bleedLayerPlugin.params, layer.params, {
    onInput: () => { compositor.invalidateLayer(layer.id); debouncedRefreshStatic(); },
    onChange: () => triggerUpdate()
  });
}

function renderTerrainInspector(layer) {
  const sec = document.createElement('div'); sec.className = 'section';
  const solarTxt = compositor.lastTerrainSolar
    ? `Slnko: ${compositor.lastTerrainSolar.azimuthDeg}° / ${compositor.lastTerrainSolar.elevationDeg}° (${compositor.lastTerrainSolar.source})`
    : 'AWS Mapzen Terrarium DEM (1:1 s GPX)';
  sec.innerHTML = `
    <div class="section-head"><span class="section-title">GPS Reliéf (Terrarium DEM)</span><button id="btnRefreshDem" class="sm">↺ Načítať</button></div>
    <div class="mono-small" style="margin-bottom:8px;">${escapeHtml(solarTxt)}</div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Referenčná GPX trasa</label><select id="demTrackSel">${buildTrackSelectorHtml(layer.params.trackId)}</select></div>
    <div id="demSchemaWrap" class="control-divider"></div>
  `;
  el.layerInspector.appendChild(sec);
  sec.querySelector('#demTrackSel').addEventListener('change', (e) => {
    layer.params.trackId = e.target.value || null;
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true });
  });
  sec.querySelector('#btnRefreshDem').addEventListener('click', () => {
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true }).then(renderLayerInspector);
  });
  buildSchemaControls(sec.querySelector('#demSchemaWrap'), terrainLayerPlugin.params, layer.params, {
    onInput: () => { compositor.invalidateLayer(layer.id); debouncedRefreshStatic(); },
    onChange: () => { compositor.invalidateLayer(layer.id); refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true }); }
  });
}

function renderImageInspector(layer) {
  const sec = document.createElement('div'); sec.className = 'section'; const p = layer.params;
  sec.innerHTML = `
    <div class="section-head"><span class="section-title">Podkladové PNG / JPG</span></div>
    <div class="dropzone" id="imgDropzone"><div class="dropzone-title">Nahrať podkladové PNG / JPG / WebP</div><div class="dropzone-sub">Štrbina nad touto vrstvou vie fyzikálne naberať pixely</div><input type="file" id="imgFileInput" accept="image/png,image/jpeg,image/webp" class="hidden" /></div>
    <div class="bg-thumb-row ${p.dataUrl ? '' : 'hidden'}"><img class="bg-thumb" src="${p.dataUrl || ''}" alt="Podklad" /><div class="bg-meta"><div class="bg-meta-name">${escapeHtml(p.name || 'podklad.png')}</div><div class="mono-small">Aktívny podklad</div></div><button id="btnClearImg" class="danger sm">✕</button></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Prispôsobenie formátu</label>
      <select id="imgFitSel"><option value="cover" ${p.fit === 'cover' ? 'selected' : ''}>Cover</option><option value="contain" ${p.fit === 'contain' ? 'selected' : ''}>Contain</option><option value="stretch" ${p.fit === 'stretch' ? 'selected' : ''}>Stretch</option></select>
    </div>
  `;
  el.layerInspector.appendChild(sec);
  const fileInput = sec.querySelector('#imgFileInput'), drop = sec.querySelector('#imgDropzone');
  const handleFile = (file) => {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = () => {
      p.dataUrl = reader.result; p.name = file.name;
      compositor.invalidateLayer(layer.id);
      layerStack.update(layer.id, { name: file.name }, true);
      renderLayerInspector();
      refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true });
      showToast(`Nahraný podklad: ${file.name}`);
    };
    reader.readAsDataURL(file);
  };
  drop.addEventListener('click', () => { fileInput.value = ''; fileInput.click(); });
  fileInput.addEventListener('change', (e) => handleFile(e.target.files[0]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('dragover'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('dragover'); handleFile(e.dataTransfer.files[0]); });
  sec.querySelector('#btnClearImg').addEventListener('click', () => {
    p.dataUrl = null; p.name = '';
    compositor.invalidateLayer(layer.id);
    renderLayerInspector();
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true });
  });
  sec.querySelector('#imgFitSel').addEventListener('change', (e) => {
    p.fit = e.target.value;
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: true });
  });
}

function renderPaperInspector(layer) {
  const sec = document.createElement('div'); sec.className = 'section'; const p = layer.params;
  sec.innerHTML = `
    <div class="section-head"><span class="section-title">Papier &amp; Textúra</span></div>
    <div class="control-group"><div class="control-row"><label class="control-label">Farba papiera</label><input type="color" id="paperColorInp" value="${p.color || '#f3efe6'}" style="width:48px;height:24px;border:1px solid var(--border-strong);border-radius:4px;background:transparent;" /></div></div>
    <div class="control-group"><div class="control-row"><label class="control-label">Zrno papiera (1:1 v B1)</label><span class="control-val" id="paperGrainVal">${p.paperGrain ?? 55}%</span></div><input type="range" id="paperGrainInp" min="0" max="100" value="${p.paperGrain ?? 55}" /></div>
  `;
  el.layerInspector.appendChild(sec);
  sec.querySelector('#paperColorInp').addEventListener('input', (e) => {
    p.color = e.target.value;
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
  });
  sec.querySelector('#paperGrainInp').addEventListener('input', (e) => {
    p.paperGrain = +e.target.value;
    sec.querySelector('#paperGrainVal').textContent = `${p.paperGrain}%`;
    compositor.invalidateLayer(layer.id);
    refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
  });
}

function renderVectorInspector(layer) {
  if (!layer.params) layer.params = {}; mergeDefaultsInPlace(layer.params, getDefaultVectorParams());
  const p = layer.params;
  const redraw = () => compositor.composeToDisplay(displayCtx, true);

  // Sekcia A: Základné nastavenie vektorovej stopy
  const sec = document.createElement('div');
  sec.className = 'section';
  sec.innerHTML = `
    <div class="section-head"><span class="section-title">Vektorová stopa</span></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">GPX trasa</label><select id="vecTrackSel">${buildTrackSelectorHtml(p.trackId)}</select></div>
    <div class="control-group"><div class="control-row"><label class="control-label">Hrúbka čiary</label><span class="control-val" id="vecWidthVal">${p.lineWidth ?? 1.5} px</span></div><input type="range" id="vecWidthInp" min="0.4" max="8" step="0.1" value="${p.lineWidth ?? 1.5}" /></div>
    <div class="control-group"><div class="control-row"><label class="control-label">Režim farby</label><select id="vecColorMode" style="width:140px;"><option value="auto" ${p.colorMode !== 'custom' ? 'selected' : ''}>Auto kontrast</option><option value="custom" ${p.colorMode === 'custom' ? 'selected' : ''}>Vlastná farba</option></select></div>
    <div class="control-row ${p.colorMode === 'custom' ? '' : 'hidden'}" id="vecColorRow"><label class="control-label">Farba čiary</label><input type="color" id="vecColorInp" value="${p.color || '#18181b'}" style="width:48px;height:24px;" /></div></div>
    <label class="check-row"><input type="checkbox" id="vecMarkers" ${p.showMarkers !== false ? 'checked' : ''} />Zobraziť značky štartu a cieľa</label>
  `;
  el.layerInspector.appendChild(sec);

  sec.querySelector('#vecTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; redraw(); });
  sec.querySelector('#vecWidthInp').addEventListener('input', (e) => { p.lineWidth = Number(e.target.value); sec.querySelector('#vecWidthVal').textContent = `${p.lineWidth} px`; redraw(); });
  sec.querySelector('#vecColorMode').addEventListener('change', (e) => { p.colorMode = e.target.value; sec.querySelector('#vecColorRow').classList.toggle('hidden', p.colorMode !== 'custom'); redraw(); });
  sec.querySelector('#vecColorInp').addEventListener('input', (e) => { p.color = e.target.value; redraw(); });
  sec.querySelector('#vecMarkers').addEventListener('change', (e) => { p.showMarkers = e.target.checked; redraw(); });

  // Sekcia B: Trhanie linky rýchlosťou (Morseovka brzdenia a akcelerácie)
  const isDynamicLine = (p.lineStyle === 'speed-morse' || p.lineStyle === 'speed-grain');
  const secM = document.createElement('div');
  secM.className = 'section';
  secM.innerHTML = `
    <div class="section-head"><span class="section-title">Kontinuita linky (Morseovka)</span></div>
    <div class="control-group">
      <label class="control-label" style="display:block; margin-bottom:4px;">Štýl vykreslenia linky</label>
      <select id="vecLineStyle">
        <option value="solid" ${p.lineStyle === 'solid' ? 'selected' : ''}>Klasická spojitá čiara</option>
        <option value="speed-morse" ${p.lineStyle === 'speed-morse' ? 'selected' : ''}>Trhaná rýchlosťou (morseovka brzdenia)</option>
        <option value="speed-grain" ${p.lineStyle === 'speed-grain' ? 'selected' : ''}>Zrnitá linka (husté brzdenie ↔ riedka rýchlosť)</option>
        <option value="none" ${p.lineStyle === 'none' ? 'selected' : ''}>Bez linky (iba nonius / značky)</option>
      </select>
    </div>
    <div id="vecMorseControls" class="${isDynamicLine ? '' : 'hidden'}">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Miera trhania pri vysokej rýchlosti</label><span class="control-val" id="vecTearVal">${p.tearStrength}%</span></div>
        <input type="range" id="vecTearInp" min="0" max="100" step="2" value="${p.tearStrength}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Dĺžka segmentov &amp; medzier</label><span class="control-val" id="vecSegScaleVal">${p.segmentScale}%</span></div>
        <input type="range" id="vecSegScaleInp" min="35" max="250" step="5" value="${p.segmentScale}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Zhustenie v brzdných zónach Δv</label><span class="control-val" id="vecBrakeVal">${p.brakeSolidify}%</span></div>
        <input type="range" id="vecBrakeInp" min="0" max="100" step="2" value="${p.brakeSolidify}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Miznutie linky pri max. rýchlosti</label><span class="control-val" id="vecVanishVal">${p.vanishAtMax}%</span></div>
        <input type="range" id="vecVanishInp" min="0" max="100" step="2" value="${p.vanishAtMax}" />
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secM);

  secM.querySelector('#vecLineStyle').addEventListener('change', (e) => {
    p.lineStyle = e.target.value;
    secM.querySelector('#vecMorseControls').classList.toggle('hidden', p.lineStyle !== 'speed-morse' && p.lineStyle !== 'speed-grain');
    redraw();
  });
  secM.querySelector('#vecTearInp').addEventListener('input', (e) => { p.tearStrength = +e.target.value; secM.querySelector('#vecTearVal').textContent = `${p.tearStrength}%`; redraw(); });
  secM.querySelector('#vecSegScaleInp').addEventListener('input', (e) => { p.segmentScale = +e.target.value; secM.querySelector('#vecSegScaleVal').textContent = `${p.segmentScale}%`; redraw(); });
  secM.querySelector('#vecBrakeInp').addEventListener('input', (e) => { p.brakeSolidify = +e.target.value; secM.querySelector('#vecBrakeVal').textContent = `${p.brakeSolidify}%`; redraw(); });
  secM.querySelector('#vecVanishInp').addEventListener('input', (e) => { p.vanishAtMax = +e.target.value; secM.querySelector('#vecVanishVal').textContent = `${p.vanishAtMax}%`; redraw(); });

  // Sekcia C: Nonius (mikroskopická časová stupnica na trase)
  const secV = document.createElement('div');
  secV.className = 'section';
  secV.innerHTML = `
    <div class="section-head"><span class="section-title">Nonius (stupnica času)</span></div>
    <label class="check-row" style="margin-top:0; margin-bottom:8px;">
      <input type="checkbox" id="vecVernierOn" ${p.vernierEnabled ? 'checked' : ''} />
      Zobraziť kolmé časové rysky (nonius)
    </label>
    <div id="vecVernierControls" class="${p.vernierEnabled ? '' : 'hidden'}">
      <div class="control-group">
        <div class="control-row"><label class="control-label">Interval rysiek (čas)</label><span class="control-val" id="vecVerIntVal">${Number(p.vernierInterval).toFixed(1)} s</span></div>
        <input type="range" id="vecVerIntInp" min="0.5" max="10" step="0.5" value="${p.vernierInterval}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Dĺžka rysky</label><span class="control-val" id="vecVerLenVal">${p.vernierLength} px</span></div>
        <input type="range" id="vecVerLenInp" min="1.5" max="24" step="0.5" value="${p.vernierLength}" />
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Hrúbka rysky (hairline)</label><span class="control-val" id="vecVerWVal">${p.vernierWidth} px</span></div>
        <input type="range" id="vecVerWInp" min="0.25" max="2.5" step="0.05" value="${p.vernierWidth}" />
      </div>
      <div class="grid-2" style="margin-bottom:8px;">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Strana rysiek</label>
          <select id="vecVerSide">
            <option value="both" ${p.vernierSide === 'both' ? 'selected' : ''}>Obojstranne (kríž)</option>
            <option value="left" ${p.vernierSide === 'left' ? 'selected' : ''}>Iba zľava</option>
            <option value="right" ${p.vernierSide === 'right' ? 'selected' : ''}>Iba sprava</option>
            <option value="outside" ${p.vernierSide === 'outside' ? 'selected' : ''}>Vonkajšia strana zákrut</option>
          </select>
        </div>
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Hlavná ryska</label>
          <select id="vecVerMajor">
            <option value="0" ${Number(p.vernierMajorEvery) === 0 ? 'selected' : ''}>Rovnaké rysky</option>
            <option value="5" ${Number(p.vernierMajorEvery) === 5 ? 'selected' : ''}>Každá 5. (predĺžená)</option>
            <option value="10" ${Number(p.vernierMajorEvery) === 10 ? 'selected' : ''}>Každá 10. (predĺžená)</option>
          </select>
        </div>
      </div>
      <div class="control-group">
        <div class="control-row"><label class="control-label">Relatívne krytie noniusu</label><span class="control-val" id="vecVerOpVal">${p.vernierOpacity}%</span></div>
        <input type="range" id="vecVerOpInp" min="10" max="100" step="2" value="${p.vernierOpacity}" />
      </div>

      <div class="control-divider">
        <div class="control-group">
          <label class="control-label" style="display:block; margin-bottom:4px;">Mikroskopické kóty (JetBrains Mono)</label>
          <select id="vecVerLabelMode">
            <option value="none" ${p.vernierLabelMode === 'none' ? 'selected' : ''}>Bez kót (iba rysky)</option>
            <option value="time" ${p.vernierLabelMode === 'time' ? 'selected' : ''}>Čas (MM:SS od štartu)</option>
            <option value="distance" ${p.vernierLabelMode === 'distance' ? 'selected' : ''}>Kilometre (0.00 km)</option>
            <option value="speed" ${p.vernierLabelMode === 'speed' ? 'selected' : ''}>Rýchlosť (km/h)</option>
            <option value="ele" ${p.vernierLabelMode === 'ele' ? 'selected' : ''}>Nadmorská výška (m)</option>
          </select>
        </div>

        <div id="vecVerLabelControls" class="${p.vernierLabelMode && p.vernierLabelMode !== 'none' ? '' : 'hidden'}">
          <div class="grid-2" style="margin-bottom:8px;">
            <div class="control-group">
              <label class="control-label" style="display:block; margin-bottom:4px;">Frekvencia kót</label>
              <select id="vecVerLabelEvery">
                <option value="1" ${Number(p.vernierLabelEvery) === 1 ? 'selected' : ''}>Každá hlavná ryska</option>
                <option value="2" ${Number(p.vernierLabelEvery) === 2 ? 'selected' : ''}>Každá 2. hlavná</option>
                <option value="3" ${Number(p.vernierLabelEvery) === 3 ? 'selected' : ''}>Každá 3. hlavná</option>
                <option value="6" ${Number(p.vernierLabelEvery) === 6 ? 'selected' : ''}>Každá 6. (napr. 30 s)</option>
                <option value="12" ${Number(p.vernierLabelEvery) === 12 ? 'selected' : ''}>Každá 12. (napr. 1 min)</option>
              </select>
            </div>
            <div class="control-group">
              <label class="control-label" style="display:block; margin-bottom:4px;">Orientácia textu</label>
              <select id="vecVerLabelOrient">
                <option value="upright" ${p.vernierLabelOrient === 'upright' ? 'selected' : ''}>Vodorovne (mriežka)</option>
                <option value="along-tick" ${p.vernierLabelOrient === 'along-tick' ? 'selected' : ''}>Pozdĺž kolmej rysky</option>
                <option value="tangent" ${p.vernierLabelOrient === 'tangent' ? 'selected' : ''}>Pozdĺž osi trasy</option>
              </select>
            </div>
          </div>
          <div class="control-group">
            <div class="control-row"><label class="control-label">Veľkosť písma kóty</label><span class="control-val" id="vecVerLabelSizeVal">${p.vernierLabelSize} px</span></div>
            <input type="range" id="vecVerLabelSize" min="4.5" max="14" step="0.5" value="${p.vernierLabelSize}" />
          </div>
          <div class="control-group">
            <div class="control-row"><label class="control-label">Odstup kóty od rysky</label><span class="control-val" id="vecVerLabelOffVal">${p.vernierLabelOffset} px</span></div>
            <input type="range" id="vecVerLabelOff" min="1.5" max="22" step="0.5" value="${p.vernierLabelOffset}" />
          </div>
          <div class="control-group">
            <div class="control-row"><label class="control-label">Min. rozstup proti prekryvu</label><span class="control-val" id="vecVerLabelGapVal">${p.vernierLabelMinGap} px</span></div>
            <input type="range" id="vecVerLabelGap" min="0" max="80" step="2" value="${p.vernierLabelMinGap}" />
          </div>
          <label class="check-row"><input type="checkbox" id="vecVerLabelUnits" ${p.vernierLabelUnits !== false ? 'checked' : ''} />Zobraziť jednotky (km, km/h, m)</label>
          <div class="control-group control-divider">
            <div class="control-row" style="margin-bottom:5px;">
              <label class="control-label">Font kót noniusu</label>
              <span class="mono-small" id="vecVerFontName" style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(p.vernierFontName || 'JetBrains Mono')}</span>
            </div>
            <div style="display:flex; gap:6px;">
              <button type="button" id="btnUploadVernierFont" class="sm" style="flex:1;">↑ Nahrať vlastný font (.ttf / .otf / .woff2)</button>
              <button type="button" id="btnClearVernierFont" class="sm danger ${p.vernierFontDataUrl ? '' : 'hidden'}" title="Vrátiť JetBrains Mono">✕</button>
              <input type="file" id="vecVerFontInput" accept=".ttf,.otf,.woff,.woff2,font/ttf,font/otf,font/woff,font/woff2" class="hidden" />
            </div>
          </div>
        </div>
      </div>
    </div>
  `;
  el.layerInspector.appendChild(secV);

  secV.querySelector('#vecVernierOn').addEventListener('change', (e) => {
    p.vernierEnabled = e.target.checked;
    secV.querySelector('#vecVernierControls').classList.toggle('hidden', !p.vernierEnabled);
    redraw();
  });
  secV.querySelector('#vecVerIntInp').addEventListener('input', (e) => { p.vernierInterval = +e.target.value; secV.querySelector('#vecVerIntVal').textContent = `${p.vernierInterval.toFixed(1)} s`; redraw(); });
  secV.querySelector('#vecVerLenInp').addEventListener('input', (e) => { p.vernierLength = +e.target.value; secV.querySelector('#vecVerLenVal').textContent = `${p.vernierLength} px`; redraw(); });
  secV.querySelector('#vecVerWInp').addEventListener('input', (e) => { p.vernierWidth = +e.target.value; secV.querySelector('#vecVerWVal').textContent = `${p.vernierWidth} px`; redraw(); });
  secV.querySelector('#vecVerSide').addEventListener('change', (e) => { p.vernierSide = e.target.value; redraw(); });
  secV.querySelector('#vecVerMajor').addEventListener('change', (e) => { p.vernierMajorEvery = Number(e.target.value); redraw(); });
  secV.querySelector('#vecVerOpInp').addEventListener('input', (e) => { p.vernierOpacity = +e.target.value; secV.querySelector('#vecVerOpVal').textContent = `${p.vernierOpacity}%`; redraw(); });

  secV.querySelector('#vecVerLabelMode').addEventListener('change', (e) => {
    p.vernierLabelMode = e.target.value;
    secV.querySelector('#vecVerLabelControls').classList.toggle('hidden', p.vernierLabelMode === 'none');
    redraw();
  });
  secV.querySelector('#vecVerLabelEvery').addEventListener('change', (e) => { p.vernierLabelEvery = Number(e.target.value); redraw(); });
  secV.querySelector('#vecVerLabelOrient').addEventListener('change', (e) => { p.vernierLabelOrient = e.target.value; redraw(); });
  secV.querySelector('#vecVerLabelSize').addEventListener('input', (e) => { p.vernierLabelSize = +e.target.value; secV.querySelector('#vecVerLabelSizeVal').textContent = `${p.vernierLabelSize} px`; redraw(); });
  secV.querySelector('#vecVerLabelOff').addEventListener('input', (e) => { p.vernierLabelOffset = +e.target.value; secV.querySelector('#vecVerLabelOffVal').textContent = `${p.vernierLabelOffset} px`; redraw(); });
  secV.querySelector('#vecVerLabelGap').addEventListener('input', (e) => { p.vernierLabelMinGap = +e.target.value; secV.querySelector('#vecVerLabelGapVal').textContent = `${p.vernierLabelMinGap} px`; redraw(); });
  secV.querySelector('#vecVerLabelUnits').addEventListener('change', (e) => { p.vernierLabelUnits = e.target.checked; redraw(); });

  const fontInput = secV.querySelector('#vecVerFontInput');
  const btnUploadFont = secV.querySelector('#btnUploadVernierFont');
  const btnClearFont = secV.querySelector('#btnClearVernierFont');
  const fontNameEl = secV.querySelector('#vecVerFontName');

  btnUploadFont.addEventListener('click', () => { fontInput.value = ''; fontInput.click(); });
  fontInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const loaded = await loadCustomFontFile(file);
      p.vernierFontFamily = loaded.family;
      p.vernierFontName = loaded.name;
      p.vernierFontDataUrl = loaded.dataUrl;
      fontNameEl.textContent = loaded.name;
      btnClearFont.classList.remove('hidden');
      redraw();
      commitHistory('Vlastný font noniusu');
      showToast(`Nahraný font pre nonius: ${loaded.name}`);
    } catch (err) {
      showToast(err?.message || 'Nepodarilo sa načítať font.');
    }
  });
  btnClearFont.addEventListener('click', () => {
    p.vernierFontFamily = '';
    p.vernierFontName = '';
    p.vernierFontDataUrl = '';
    fontNameEl.textContent = 'JetBrains Mono';
    btnClearFont.classList.add('hidden');
    redraw();
    commitHistory('Reset fontu noniusu');
    showToast('Obnovený predvolený font JetBrains Mono.');
  });
}

function renderFooterInspector(layer) {
  const sec = document.createElement('div'); sec.className = 'section'; const p = layer.params;
  sec.innerHTML = `
    <div class="section-head"><span class="section-title">Švajčiarska typografická pätka</span></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Referenčná GPX trasa</label><select id="footTrackSel">${buildTrackSelectorHtml(p.trackId)}</select></div>
    <div class="control-group"><label class="control-label" style="display:block; margin-bottom:4px;">Vlastný nadpis</label><input type="text" id="footTitleInp" value="${escapeHtml(p.customTitle || '')}" placeholder="Prázdne = názov GPX" /></div>
    <label class="check-row"><input type="checkbox" id="footStats" ${p.showStats !== false ? 'checked' : ''} />Zobraziť výškový rozsah &amp; max. rýchlosť</label>
  `;
  el.layerInspector.appendChild(sec);
  sec.querySelector('#footTrackSel').addEventListener('change', (e) => { p.trackId = e.target.value || null; compositor.composeToDisplay(displayCtx, true); });
  sec.querySelector('#footTitleInp').addEventListener('input', (e) => { p.customTitle = e.target.value; compositor.composeToDisplay(displayCtx, true); });
  sec.querySelector('#footStats').addEventListener('change', (e) => { p.showStats = e.target.checked; compositor.composeToDisplay(displayCtx, true); });
}

/* ==========================================================================
 * 6. EXPORT B1 & JSON v4/v3
 * ========================================================================== */
function updateExportInfoUI() {
  const d = getExportDimensions(app.aspect, app.exportPreset);
  const extra = d.dpi > 150 ? ` · fyzika @ ${d.simDpi} DPI + natívne ostré vektory & písmo` : '';
  el.exportInfoText.textContent = `Výstup: ${d.outW} × ${d.outH} px (${d.desc}${extra})`;
}

async function runExportPng() {
  if (app.isExporting) return;
  stopMatrixAnimation(true); app.isPlaying = false; updatePlayButton(); app.isExporting = true; app.cancelExportFlag = false;
  el.renderOverlay.classList.remove('hidden'); el.btnCancelRender.classList.remove('hidden');
  el.renderStatusText.textContent = 'Pripravujem B1 export (Web Worker)...'; el.renderBarFill.style.width = '3%';
  updateHud();
  try {
    const dim = await compositor.exportHighRes(app.aspect, app.exportPreset, {
      onProgress: (pct, text) => { el.renderBarFill.style.width = `${clamp(pct, 0, 100)}%`; el.renderStatusText.textContent = text || `Renderujem B1 · ${pct}%`; },
      isCancelled: () => app.cancelExportFlag
    });
    showToast(`Exportované PNG (${dim.outW}×${dim.outH} px).`);
  } catch (err) {
    showToast(err?.message === 'CANCELLED' ? 'Export B1 bol zrušený.' : `Chyba exportu: ${err?.message || 'skúste nižšie DPI'}`);
  } finally {
    app.isExporting = false; el.renderOverlay.classList.add('hidden'); el.btnCancelRender.classList.add('hidden'); updateHud();
  }
}

async function runExportLayered(mode = 'zip') {
  if (app.isExporting) return;
  stopMatrixAnimation(true); app.isPlaying = false; updatePlayButton(); app.isExporting = true; app.cancelExportFlag = false;
  el.renderOverlay.classList.remove('hidden'); el.btnCancelRender.classList.remove('hidden');
  el.renderStatusText.textContent = mode === 'psd' ? 'Pripravujem natívne PSD s vrstvami...' : 'Pripravujem ZIP s PNG vrstvami...';
  el.renderBarFill.style.width = '3%';
  updateHud();
  try {
    const res = await compositor.exportLayered(app.aspect, app.exportPreset, mode, {
      onProgress: (pct, text) => {
        el.renderBarFill.style.width = `${clamp(pct, 0, 100)}%`;
        el.renderStatusText.textContent = text || `Exportujem ${mode.toUpperCase()} · ${pct}%`;
      },
      isCancelled: () => app.cancelExportFlag
    });
    const label = mode === 'psd' ? 'PSD' : 'ZIP';
    showToast(`Exportované ${label}: ${res.layerCount} vrstiev (${res.outW}×${res.outH} px · ${res.dpi} DPI).`);
  } catch (err) {
    showToast(err?.message === 'CANCELLED' ? `Export ${mode.toUpperCase()} bol zrušený.` : `Chyba ${mode.toUpperCase()} exportu: ${err?.message || 'skúste nižšie DPI'}`);
  } finally {
    app.isExporting = false; el.renderOverlay.classList.add('hidden'); el.btnCancelRender.classList.add('hidden'); updateHud();
  }
}

function saveProjectJsonV4() {
  // Pred uložením doplníme všetky implicitné brushParams / scannerParams, aby záloha bola 100 % sebestačná
  for (const lyr of layerStack.getAll()) {
    if (lyr.type === 'slit') hydrateSlitParams(lyr);
  }
  const payload = {
    app: 'strbina-gpx',
    version: 4,
    savedAt: new Date().toISOString(),
    project: {
      aspect: app.aspect,
      exportPreset: app.exportPreset,
      showReticle: compositor.showReticle,
      liveSlice: app.liveSlice
    },
    gpx: gpxStore.serialize(),
    layerStack: layerStack.serialize(),
    renderState: compositor.getSlitRenderStates()
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(payload)], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `strbina-v4-${slugify(gpxStore.getActive()?.name || 'projekt')}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
  showToast('Projektová záloha JSON v4 bola uložená (vrátane nastavení všetkých vrstiev).');
}

/** Asynchrónne vyrenderuje jednu konkrétnu vrstvu Štrbina do zvoleného priebehu (0..1) */
function renderSlitLayerToFraction(layer, targetFrac, isLiveSlice = false, onPct = null) {
  return new Promise(async (resolve) => {
    const entry = await compositor.initSlitLayer(layer.id, { forceReset: true });
    if (!entry) { resolve(); return; }
    if (entry.isGaze) {
      compositor.renderGazeEntry(entry, clamp(targetFrac, 0, 1), !!isLiveSlice);
      if (onPct) onPct(100);
      resolve();
      return;
    }
    if (!entry.sim) { resolve(); return; }

    const sim = entry.sim;
    const maxCursor = getScannerMaxCursor(sim, sim.scanner);
    const targetCursor = clamp(targetFrac, 0, 1) * maxCursor;
    if (targetCursor <= 0.01) {
      compositor.syncSlitCanvases(entry);
      resolve();
      return;
    }

    const isUnidir = sim.cfg.scannerId === 'angled-linear' && sim.cfg.scannerParams?.directionMode === 'unidirectional';
    const stepSize = isUnidir ? 4 : 2.5;
    entry.isLiveSlice = !!isLiveSlice;

    function chunk() {
      const t0 = performance.now();
      while (sim.cursor < targetCursor - 0.01 && !sim.isFinished && performance.now() - t0 < 24) {
        stepSlitSimulation(sim, Math.min(stepSize, targetCursor - sim.cursor));
      }
      if (onPct) onPct(Math.round((sim.cursor / Math.max(1, targetCursor)) * 100));
      if (sim.cursor < targetCursor - 0.01 && !sim.isFinished) {
        requestAnimationFrame(chunk);
      } else {
        compositor.syncSlitCanvases(entry);
        resolve();
      }
    }
    requestAnimationFrame(chunk);
  });
}

function handleJsonLoad(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      app.isPlaying = false;
      updatePlayButton();
      const data = JSON.parse(String(reader.result || '{}'));
      let savedRenderState = null;

      if (data.version >= 4 && data.gpx && data.layerStack) {
        const tracks = (data.gpx.tracks || []).map(t => {
          const ft = buildFullTrack(t.rawPts, t.name, t.id);
          ft.cropStartM = t.cropStartM ?? 0;
          ft.cropEndM = t.cropEndM ?? ft.totalRoundedM;
          ft.curveSmooth = t.curveSmooth ?? 25;
          return ft;
        });
        if (tracks.length === 0) throw new Error('Záloha neobsahuje GPX trasy.');
        gpxStore.replaceAll(tracks, data.gpx.activeTrackId);
        if (data.gpx.transform) gpxStore.updateTransform(data.gpx.transform, false);
        if (data.project) {
          app.aspect = data.project.aspect || 'b1-portrait';
          app.exportPreset = data.project.exportPreset || 'b1-150';
          compositor.showReticle = data.project.showReticle !== false;
          app.liveSlice = data.project.liveSlice !== false;
        }
        layerStack.deserialize(data.layerStack, false);
        for (const lyr of layerStack.getAll()) {
          if (lyr.type === 'slit') hydrateSlitParams(lyr);
        }
        savedRenderState = (data.renderState && typeof data.renderState === 'object') ? data.renderState : null;
      } else if (data.track && Array.isArray(data.track.rawPts)) {
        const s = data.settings || {};
        const ft = buildFullTrack(data.track.rawPts, data.track.name || 'Obnovená trasa');
        ft.cropStartM = clamp(Number(s.cropStartM || 0), 0, Math.max(0, ft.totalRoundedM - 10));
        ft.cropEndM = clamp(Number(s.cropEndM || ft.totalRoundedM), ft.cropStartM + 10, ft.totalRoundedM);
        ft.curveSmooth = clamp(Math.round(Number(s.curveSmooth ?? 25)), 0, 100);
        gpxStore.replaceAll([ft], ft.id);
        gpxStore.updateTransform({
          autoZoomCrop: s.autoZoomCrop !== false,
          rotationDeg: ((Math.round(Number(s.rotationDeg || 0)) % 360) + 360) % 360,
          trackZoom: clamp(Math.round(Number(s.trackZoom ?? 100)), 25, 400),
          trackOffsetX: clamp(Math.round(Number(s.trackOffsetX || 0)), -80, 80),
          trackOffsetY: clamp(Math.round(Number(s.trackOffsetY || 0)), -80, 80)
        }, false);
        app.aspect = s.aspect || 'b1-portrait';
        app.exportPreset = s.exportPreset || 'b1-150';
        compositor.showReticle = s.showReticle !== false;
        layerStack.migrateFromV3(s, data.bgImage, ft.id);
        for (const lyr of layerStack.getAll()) {
          if (lyr.type === 'slit') hydrateSlitParams(lyr);
        }
      } else {
        throw new Error('Neznámy formát JSON zálohy.');
      }

      el.aspectSelect.value = app.aspect;
      el.exportPresetSelect.value = app.exportPreset;
      el.showReticle.checked = compositor.showReticle;
      el.liveSliceToggle.checked = app.liveSlice;
      el.liveSliceLabel.classList.toggle('on', app.liveSlice);

      await ensureLayerFontsLoaded(layerStack.getAll());
      await persistTracksToIndexedDb();
      syncTrackUi();
      syncTransformUi();
      renderLayerListUI();
      renderLayerInspector();
      updateExportInfoUI();

      // Pripravíme všetky vrstvy a zrekonštruujeme vyrenderované štrbiny v poradí zdola nahor
      ensureDisplayCanvasSize();
      compositor.invalidateAll();
      await compositor.ensureStaticCaches((msg) => { if (msg) el.hudStatus.textContent = msg; });

      const slitLayers = layerStack.getAll().filter(l => l.type === 'slit');
      const toRender = [];
      for (const lyr of slitLayers) {
        const rs = savedRenderState ? savedRenderState[lyr.id] : null;
        if (rs && rs.wasRendered && rs.progress > 0.01) {
          toRender.push({ layer: lyr, frac: rs.progress, isLive: !!rs.isLiveSlice });
        } else if (!savedRenderState && lyr.visible) {
          // Staršie v4/v3 zálohy bez renderState: ak je zapnutý Živý kúsok, vyrenderujeme náhľad
          if (app.liveSlice) toRender.push({ layer: lyr, frac: app.liveSliceFrac, isLive: true });
        }
      }

      if (toRender.length > 0) {
        app.isInstantRendering = true;
        el.renderOverlay.classList.remove('hidden');
        el.btnCancelRender.classList.add('hidden');
        for (let idx = 0; idx < toRender.length; idx++) {
          const item = toRender[idx];
          el.renderStatusText.textContent = `Obnovujem vrstvu ${item.layer.name} (${idx + 1}/${toRender.length})...`;
          el.renderBarFill.style.width = `${Math.round((idx / toRender.length) * 100)}%`;
          await renderSlitLayerToFraction(item.layer, item.frac, item.isLive, (p) => {
            const totalPct = Math.round(((idx + p / 100) / toRender.length) * 100);
            el.renderBarFill.style.width = `${totalPct}%`;
          });
        }
        app.isInstantRendering = false;
        el.renderOverlay.classList.add('hidden');
      }

      await compositor.ensureAllLayersReady();
      compositor.composeToDisplay(displayCtx, true);
      renderLayerListUI();
      syncHudFromActiveSlit();
      history.clear(); commitHistory('Načítaný JSON');
      showToast(`Projekt obnovený (v${data.version || 3}) · ${layerStack.getAll().length} vrstiev.`);
    } catch (err) {
      app.isInstantRendering = false;
      el.renderOverlay.classList.add('hidden');
      showToast(`Chyba JSON: ${err.message}`);
    }
  };
  reader.onerror = () => {
    showToast(`Súbor ${file.name} sa nepodarilo prečítať (skontroluj, či je stiahnutý z iCloudu na disk).`);
  };
  reader.readAsText(file);
}

/* ==========================================================================
 * 7. NAHRÁVANIE GPX & ANIMAČNÁ SLUČKA
 * ========================================================================== */
async function handleGpxFiles(fileList) {
  const files = Array.from(fileList || []);
  let added = 0;
  for (const file of files) {
    try { gpxStore.addTrack(parseGpxXml(await file.text(), file.name), true); added += 1; }
    catch (err) { showToast(`Chyba ${file.name}: ${err.message}`); }
  }
  if (added > 0) {
    await persistTracksToIndexedDb();
    syncTrackUi(); renderLayerInspector(); await rebuildAllLayers({ runSliceIfEnabled: true });
    showToast(added === 1 ? `Nahraná GPX trasa: ${gpxStore.getActive().name}` : `Nahraných ${added} GPX trás.`);
  }
}

async function fetchDefaultPresetGpx() {
  const resp = await fetch('./presets/default.gpx');
  if (!resp.ok) throw new Error('Nepodarilo sa načítať presets/default.gpx');
  return parseGpxXml(await resp.text(), 'default.gpx');
}

async function bootstrapTracks() {
  const cached = await loadStoredTracks();
  if (cached && cached.length > 0) {
    try {
      const restored = cached.map(t => {
        const ft = buildFullTrack(t.rawPts, t.name, t.id);
        ft.cropStartM = t.cropStartM ?? 0; ft.cropEndM = t.cropEndM ?? ft.totalRoundedM; ft.curveSmooth = t.curveSmooth ?? 25;
        return ft;
      });
      gpxStore.replaceAll(restored, restored[0].id);
      return;
    } catch (_err) {}
  }
  const defTrack = await fetchDefaultPresetGpx();
  gpxStore.replaceAll([defTrack], defTrack.id);
}

let lastFrameTime = performance.now();
function animate(now) {
  const dt = Math.min(0.06, Math.max(0.004, (now - lastFrameTime) / 1000));
  lastFrameTime = now;

  if (app.matrixPlaying && !app.isExporting) {
    const mLayer = layerStack.getById(app.matrixAnimLayerId);
    if (!mLayer || mLayer.type !== 'matrix' || !mLayer.visible) {
      stopMatrixAnimation();
    } else {
      const p = mLayer.params;
      const normAnimSpd = clamp((p.animSpeed ?? 18) / 100, 0, 1);
      const pctPerSec = lerp(0.12, 10.5, Math.pow(normAnimSpd, 2.2));
      let nextOff = (p.windowOffset ?? 0) + pctPerSec * dt;
      if (nextOff >= 100) {
        if (p.animLoop !== false && !app.matrixRecording) {
          nextOff = nextOff % 100;
        } else {
          nextOff = 100;
          p.windowOffset = nextOff;
          compositor.updateMatrixLayerFast(mLayer.id);
          compositor.composeToDisplay(displayCtx, !app.matrixRecording);
          stopMatrixAnimation();
        }
      }
      if (app.matrixPlaying) {
        p.windowOffset = nextOff;
        const m = compositor.updateMatrixLayerFast(mLayer.id);
        compositor.composeToDisplay(displayCtx, !app.matrixRecording);
        const offEl = document.getElementById('matWinOff');
        const valEl = document.getElementById('matWinOffVal');
        if (offEl) offEl.value = String(nextOff);
        if (valEl) valEl.textContent = `${nextOff.toFixed(1)}%`;
        const st = document.getElementById('matrixMetaStatus');
        if (st && m && m.rangeEndM > m.rangeStartM) {
          const stepStr = m.metersPerCell >= 1000 ? `${(m.metersPerCell / 1000).toFixed(2)} km / bunka` : `${Math.round(m.metersPerCell)} m / bunka`;
          st.textContent = `${m.cols} × ${m.rows} = ${m.totalCells} štvorčekov · ${stepStr} · okno ${(m.winStartM / 1000).toFixed(1)}–${(m.winEndM / 1000).toFixed(1)} km`;
        }
      }
    }
  }

  if (app.isPlaying && !app.isInstantRendering && !app.isExporting) {
    const { layer, entry } = getActiveSlitPair();
    if (layer && entry && entry.isGaze && !entry.isFinished) {
      const baseSpeed = 0.08 + ((layer.params?.scanSpeed ?? 45) / 100) * 0.48;
      const nextFrac = clamp((entry.progress || 0) + baseSpeed * dt, 0, 1);
      compositor.renderGazeEntry(entry, nextFrac, false);
      compositor.composeToDisplay(displayCtx, true);
      if (entry.isFinished) {
        app.isPlaying = false;
        renderLayerListUI();
      }
      syncHudFromActiveSlit();
    } else if (layer && entry && entry.sim && !entry.sim.isFinished) {
      const sim = entry.sim;
      const track = gpxStore.getById(layer.params?.trackId);
      const cfg = sim.cfg;
      const baseSpeed = 0.25 + ((cfg.scanSpeed ?? 45) / 100) * 3.8;
      const isUnidir = cfg.scannerId === 'angled-linear' && cfg.scannerParams?.directionMode === 'unidirectional';
      let driverFactor = 1.0, deltaCursor = 0;

      if (isUnidir) {
        const y = clamp(Math.floor(sim.cursor), 0, sim.H - 1);
        if (cfg.speedDriver === 'geometry') driverFactor = lerp(1.85, 0.35, sim.rowDensity[y] || 0);
        else if (cfg.speedDriver === 'gpx-speed') driverFactor = lerp(0.45, 1.85, sim.rowSpeed[y] || 0.5);
        deltaCursor = baseSpeed * driverFactor * 85 * dt;
      } else {
        const pt = sim.points[clamp(Math.floor(sim.cursor), 0, Math.max(0, sim.points.length - 1))];
        if (pt) {
          if (cfg.speedDriver === 'geometry') driverFactor = lerp(1.55, 0.42, pt.nCurv || 0);
          else if (cfg.speedDriver === 'gpx-speed') driverFactor = lerp(0.45, 1.85, pt.nSpeed ?? 0.5);
        }
        deltaCursor = baseSpeed * driverFactor * 42 * dt;
      }

      entry.isLiveSlice = false;
      const res = stepSlitSimulation(sim, deltaCursor);
      compositor.syncSlitCanvases(entry);
      if (res) {
        syncLiveFromStep(res, track);
        if (res.isFinished) {
          app.isPlaying = false;
          updatePlayButton();
          renderLayerListUI();
        }
      }
      compositor.composeToDisplay(displayCtx, true);
      updateHud();
    } else {
      app.isPlaying = false;
      updatePlayButton();
    }
  }
  requestAnimationFrame(animate);
}

/* ==========================================================================
 * 8. UDALOSTI UI & ŠTART
 * ========================================================================== */
function bindEvents() {
  el.sidebarTabs.addEventListener('click', (e) => {
    const btn = e.target.closest('.sidebar-tab'); if (!btn) return;
    el.sidebarTabs.querySelectorAll('.sidebar-tab').forEach(b => b.classList.toggle('active', b === btn));
    document.querySelectorAll('.tab-pane').forEach(p => p.classList.toggle('active', p.id === `tab-${btn.dataset.tab}`));
    if (btn.dataset.tab === 'gpx') drawCropProfile();
  });

  bus.on(EVENTS.LAYERS_CHANGED, () => { renderLayerListUI(); renderLayerInspector(); commitHistoryDebounced(); });
  el.layerInspector.addEventListener('change', () => commitHistoryDebounced());
  el.layerInspector.addEventListener('click', (e) => { if (e.target.closest('button')) commitHistoryDebounced(); });
  bus.on(EVENTS.LAYER_SELECTED, () => { if (app.isPickingGazeTarget) setGazePickMode(false); if (app.isPlacingOptic) setOpticPlaceMode(false); renderLayerListUI(); renderLayerInspector(); compositor.composeToDisplay(displayCtx, true); });

  el.btnAddLayer.addEventListener('click', async () => {
    const type = el.addLayerTypeSelect.value;
    if (type === 'gaze') {
      const darkPaper = compositor.isDarkPaper();
      const added = layerStack.add('slit', {
        name: 'Zorný kužeľ',
        params: {
          trackId: gpxStore.getActive()?.id || null,
          slitMode: 'gaze',
          _gazeBlendInitialized: true,
          gazeParams: { ...getDefaultGazeParams(), wedgeBlend: darkPaper ? 'screen' : 'multiply' }
        }
      });
      await rebuildSlitLayer(added.id, { runSliceIfEnabled: true });
      return;
    }
    const extraParams = { trackId: gpxStore.getActive()?.id || null };
    if (type === 'powder') {
      extraParams.powderColor = compositor.isDarkPaper() ? '#eaf4f8' : '#18181b';
    }
    const added = layerStack.add(type, { params: extraParams });
    if (type === 'slit') {
      await rebuildSlitLayer(added.id, { runSliceIfEnabled: true });
    } else {
      await refreshDisplayPreservingSlits({ refreshLiveSliceIfUncommitted: false });
    }
  });

  el.gpxDropzone.addEventListener('click', () => { el.gpxFileInput.value = ''; el.gpxFileInput.click(); });
  el.gpxFileInput.addEventListener('change', (e) => handleGpxFiles(e.target.files));
  el.gpxDropzone.addEventListener('dragover', (e) => { e.preventDefault(); el.gpxDropzone.classList.add('dragover'); });
  el.gpxDropzone.addEventListener('dragleave', () => el.gpxDropzone.classList.remove('dragover'));
  el.gpxDropzone.addEventListener('drop', (e) => { e.preventDefault(); el.gpxDropzone.classList.remove('dragover'); handleGpxFiles(e.dataTransfer.files); });

  el.btnLoadDefaultGpx.addEventListener('click', async () => {
    try {
      const ft = await fetchDefaultPresetGpx();
      gpxStore.addTrack(ft, true); await persistTracksToIndexedDb();
      syncTrackUi(); renderLayerInspector(); rebuildAllLayers({ runSliceIfEnabled: true });
      showToast(`Načítaná trasa: ${ft.name}`);
    } catch (err) { showToast(err.message); }
  });
  el.btnClearCacheGpx.addEventListener('click', async () => { await clearStoredTracks(); showToast('IndexedDB cache GPX trás bola vymazaná.'); });

  const applyCrop = (startM, endM, commit) => {
    const trk = gpxStore.getActive(); if (!trk) return;
    gpxStore.updateCrop(trk.id, startM, endM, commit); syncTrackUi();
    if (commit) { persistTracksToIndexedDb(); rebuildAllLayers({ runSliceIfEnabled: true }); commitHistory('Orez GPX'); }
  };
  el.cropStartSlider.addEventListener('input', (e) => { const t = gpxStore.getActive(); if (t) applyCrop(+e.target.value, Math.max(+e.target.value + 10, t.cropEndM), false); });
  el.cropStartSlider.addEventListener('change', () => { persistTracksToIndexedDb(); rebuildAllLayers({ runSliceIfEnabled: true }); });
  el.cropEndSlider.addEventListener('input', (e) => { const t = gpxStore.getActive(); if (t) applyCrop(Math.min(t.cropStartM, +e.target.value - 10), +e.target.value, false); });
  el.cropEndSlider.addEventListener('change', () => { persistTracksToIndexedDb(); rebuildAllLayers({ runSliceIfEnabled: true }); });
  el.cropStartInput.addEventListener('change', (e) => { const t = gpxStore.getActive(); if (t) applyCrop(Math.round(parseFloat(e.target.value || '0') * 1000), t.cropEndM, true); });
  el.cropEndInput.addEventListener('change', (e) => { const t = gpxStore.getActive(); if (t) applyCrop(t.cropStartM, Math.round(parseFloat(e.target.value || '0') * 1000), true); });
  el.btnStartMinus.addEventListener('click', () => { const t = gpxStore.getActive(); if (t) applyCrop(t.cropStartM - 10, t.cropEndM, true); });
  el.btnStartPlus.addEventListener('click', () => { const t = gpxStore.getActive(); if (t) applyCrop(t.cropStartM + 10, t.cropEndM, true); });
  el.btnEndMinus.addEventListener('click', () => { const t = gpxStore.getActive(); if (t) applyCrop(t.cropStartM, t.cropEndM - 10, true); });
  el.btnEndPlus.addEventListener('click', () => { const t = gpxStore.getActive(); if (t) applyCrop(t.cropStartM, t.cropEndM + 10, true); });

  let dragCrop = null;
  el.cropProfileWrap.addEventListener('pointerdown', (e) => {
    const t = gpxStore.getActive(); if (!t) return;
    const rect = el.cropProfileWrap.getBoundingClientRect();
    const clickM = clamp((e.clientX - rect.left) / rect.width, 0, 1) * t.totalRoundedM;
    dragCrop = Math.abs(clickM - t.cropStartM) <= Math.abs(clickM - t.cropEndM) ? 'start' : 'end';
    el.cropProfileWrap.setPointerCapture(e.pointerId);
    if (dragCrop === 'start') applyCrop(clickM, Math.max(clickM + 10, t.cropEndM), false);
    else applyCrop(Math.min(t.cropStartM, clickM - 10), clickM, false);
  });
  el.cropProfileWrap.addEventListener('pointermove', (e) => {
    if (!dragCrop) return;
    const t = gpxStore.getActive(); if (!t) return;
    const rect = el.cropProfileWrap.getBoundingClientRect();
    const m = clamp((e.clientX - rect.left) / rect.width, 0, 1) * t.totalRoundedM;
    if (dragCrop === 'start') applyCrop(m, Math.max(m + 10, t.cropEndM), false);
    else applyCrop(Math.min(t.cropStartM, m - 10), m, false);
  });
  const endCropDrag = () => { if (!dragCrop) return; dragCrop = null; persistTracksToIndexedDb(); rebuildAllLayers({ runSliceIfEnabled: true }); };
  el.cropProfileWrap.addEventListener('pointerup', endCropDrag);
  el.cropProfileWrap.addEventListener('pointercancel', endCropDrag);

  el.autoZoomCrop.addEventListener('change', (e) => { gpxStore.updateTransform({ autoZoomCrop: e.target.checked }); rebuildAllLayers({ runSliceIfEnabled: true }); });
  el.curveSmoothSlider.addEventListener('input', (e) => { const t = gpxStore.getActive(); if (!t) return; gpxStore.updateCurveSmooth(t.id, +e.target.value, false); el.curveSmoothVal.textContent = `${t.curveSmooth}%`; debouncedRebuildAll(); });
  el.curveSmoothSlider.addEventListener('change', () => { persistTracksToIndexedDb(); rebuildAllLayers({ runSliceIfEnabled: true }); });

  const applyRot = (deg, commit) => {
    gpxStore.updateTransform({ rotationDeg: ((Math.round(deg) % 360) + 360) % 360 }, commit); syncTransformUi();
    if (commit) { rebuildAllLayers({ runSliceIfEnabled: true }); commitHistory('Transformácia'); } else debouncedRebuildAll();
  };
  el.rotSlider.addEventListener('input', (e) => applyRot(+e.target.value, false));
  el.rotSlider.addEventListener('change', (e) => applyRot(+e.target.value, true));
  el.rotInput.addEventListener('change', (e) => applyRot(parseInt(e.target.value || '0', 10), true));
  el.rotPresets.addEventListener('click', (e) => { const b = e.target.closest('.rot-preset'); if (b) applyRot(Number(b.dataset.deg), true); });

  const applyTf = (patch, commit) => {
    gpxStore.updateTransform(patch, commit); syncTransformUi();
    if (commit) { rebuildAllLayers({ runSliceIfEnabled: true }); commitHistory('Transformácia'); } else debouncedRebuildAll();
  };
  el.trackZoomSlider.addEventListener('input', (e) => applyTf({ trackZoom: clamp(Math.round(+e.target.value), 25, 400) }, false));
  el.trackZoomSlider.addEventListener('change', (e) => applyTf({ trackZoom: clamp(Math.round(+e.target.value), 25, 400) }, true));
  el.trackZoomInput.addEventListener('change', (e) => applyTf({ trackZoom: clamp(Math.round(parseFloat(e.target.value || '100')), 25, 400) }, true));
  el.trackZoomPresets.addEventListener('click', (e) => { const b = e.target.closest('.tz-preset'); if (b) applyTf({ trackZoom: Number(b.dataset.zoom) }, true); });
  el.trackOffsetXSlider.addEventListener('input', (e) => applyTf({ trackOffsetX: clamp(Math.round(+e.target.value), -80, 80) }, false));
  el.trackOffsetXSlider.addEventListener('change', () => rebuildAllLayers({ runSliceIfEnabled: true }));
  el.trackOffsetYSlider.addEventListener('input', (e) => applyTf({ trackOffsetY: clamp(Math.round(+e.target.value), -80, 80) }, false));
  el.trackOffsetYSlider.addEventListener('change', () => rebuildAllLayers({ runSliceIfEnabled: true }));
  el.btnResetTrackTransform.addEventListener('click', () => applyTf({ trackZoom: 100, trackOffsetX: 0, trackOffsetY: 0 }, true));

  el.aspectSelect.addEventListener('change', (e) => { app.aspect = e.target.value; updateExportInfoUI(); rebuildAllLayers({ runSliceIfEnabled: true }); commitHistory('Formát'); });
  el.exportPresetSelect.addEventListener('change', (e) => { app.exportPreset = e.target.value; updateExportInfoUI(); });
  el.showReticle.addEventListener('change', (e) => { compositor.showReticle = e.target.checked; compositor.composeToDisplay(displayCtx, true); });

  el.btnToggleSidebar.addEventListener('click', () => el.sidebar.classList.toggle('collapsed'));

  // Play / Pauza — pokračuje presne v aktívnej vrstve Štrbina; ak bola dokončená alebo je liveSlice, začne od 0
  el.btnPlayPause.addEventListener('click', async () => {
    if (app.isExporting || app.isInstantRendering) return;
    const selLyr = layerStack.getSelected();
    if (selLyr && selLyr.type === 'matrix' && selLyr.visible) {
      toggleMatrixAnimation(selLyr);
      return;
    }
    const { layer, entry } = getActiveSlitPair();
    if (!layer) { showToast('Pridaj najprv vrstvu Štrbina.'); return; }
    if (!layer.visible) layerStack.update(layer.id, { visible: true }, true);

    if (!entry || (entry.isGaze ? entry.isFinished : entry.sim.isFinished) || entry.isLiveSlice) {
      await rebuildSlitLayer(layer.id, { runSliceIfEnabled: false });
      app.isPlaying = true;
    } else {
      app.isPlaying = !app.isPlaying;
    }
    if (!app.isPlaying) renderLayerListUI();
    updatePlayButton();
    updateHud();
  });

  el.btnInstant.addEventListener('click', () => runInstantRender(1.0));

  // Reštart — vymaže a pripraví IBA aktívnu vrstvu Štrbina (ostatné vrstvy zostávajú zachované!)
  el.btnReset.addEventListener('click', async () => {
    app.isPlaying = false;
    const { layer } = getActiveSlitPair();
    if (layer) await rebuildSlitLayer(layer.id, { runSliceIfEnabled: false });
    renderLayerListUI();
  });

  el.liveSliceToggle.addEventListener('change', (e) => {
    app.liveSlice = e.target.checked;
    el.liveSliceLabel.classList.toggle('on', app.liveSlice);
    savePrefs({ liveSlice: app.liveSlice });
    if (app.liveSlice && !app.isPlaying) {
      const { layer, entry } = getActiveSlitPair();
      if (layer && (!entry || !entry.hasRendered)) rebuildSlitLayer(layer.id, { runSliceIfEnabled: true });
    }
  });

  el.scrubberSlider.addEventListener('change', (e) => runInstantRender(clamp(+e.target.value / 1000, 0, 1)));

  el.btnSaveJson.addEventListener('click', saveProjectJsonV4);
  el.btnSaveJsonSide.addEventListener('click', saveProjectJsonV4);
  const openJson = () => { el.jsonFileInput.value = ''; el.jsonFileInput.click(); };
  el.btnLoadJson.addEventListener('click', openJson); el.btnLoadJsonSide.addEventListener('click', openJson);
  el.jsonFileInput.addEventListener('change', (e) => handleJsonLoad(e.target.files[0]));
  el.btnExportTop.addEventListener('click', runExportPng); el.btnExportSidebar.addEventListener('click', runExportPng);
  if (el.btnExportZipSidebar) el.btnExportZipSidebar.addEventListener('click', () => runExportLayered('zip'));
  if (el.btnExportPsdSidebar) el.btnExportPsdSidebar.addEventListener('click', () => runExportLayered('psd'));
  if (el.btnUndo) el.btnUndo.addEventListener('click', performUndo);
  if (el.btnRedo) el.btnRedo.addEventListener('click', performRedo);
  el.btnCancelRender.addEventListener('click', () => { app.cancelExportFlag = true; });

  el.canvasStage.addEventListener('wheel', (e) => { e.preventDefault(); setViewZoom(app.viewZoom * (e.deltaY < 0 ? 1.14 : (1 / 1.14)), e.clientX, e.clientY); }, { passive: false });
  let isPanning = false, isDraggingGazeTarget = false;
  let opticDragMode = null; // null | 'eye' | 'aim' | 'place'
  let pSX = 0, pSY = 0, pIX = 0, pIY = 0;

  const clientToCanvasCoords = (clientX, clientY) => {
    const rect = el.displayCanvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    return {
      cx: ((clientX - rect.left) / rect.width) * compositor.W,
      cy: ((clientY - rect.top) / rect.height) * compositor.H,
      scaleScreen: rect.width / Math.max(1, compositor.W)
    };
  };

  const applyGazeTargetFromClient = (clientX, clientY) => {
    const { layer, entry } = getActiveSlitPair();
    if (!layer || !entry || !entry.isGaze) return;
    const pt = clientToCanvasCoords(clientX, clientY);
    if (!pt) return;
    const gp = layer.params.gazeParams;
    const off = canvasPointToTargetOffset(entry.points, compositor.W, compositor.H, gp, pt.cx, pt.cy);
    gp.targetOffsetX = off.targetOffsetX;
    gp.targetOffsetY = off.targetOffsetY;

    const inpX = document.getElementById('gazeOffX');
    const inpY = document.getElementById('gazeOffY');
    const valX = document.getElementById('gazeOffXVal');
    const valY = document.getElementById('gazeOffYVal');
    if (inpX) inpX.value = String(gp.targetOffsetX);
    if (inpY) inpY.value = String(gp.targetOffsetY);
    if (valX) valX.textContent = `${gp.targetOffsetX > 0 ? '+' : ''}${gp.targetOffsetX}%`;
    if (valY) valY.textContent = `${gp.targetOffsetY > 0 ? '+' : ''}${gp.targetOffsetY}%`;

    const frac = entry.hasRendered ? entry.progress : 1.0;
    compositor.renderGazeEntry(entry, frac, false);
    compositor.composeToDisplay(displayCtx, true);
    syncHudFromActiveSlit();
  };

  const syncOpticSlidersDom = (p) => {
    const setPair = (inpId, valId, num, txt) => {
      const iEl = document.getElementById(inpId);
      const vEl = document.getElementById(valId);
      if (iEl) iEl.value = String(num);
      if (vEl) vEl.textContent = txt;
    };
    setPair('optEyeX', 'optEyeXVal', p.eyeX, `${Number(p.eyeX).toFixed(1)}%`);
    setPair('optEyeY', 'optEyeYVal', p.eyeY, `${Number(p.eyeY).toFixed(1)}%`);
    setPair('optAim', 'optAimVal', Math.round(p.aimAngle), `${Math.round(p.aimAngle)}°`);
  };

  const applyOpticDragFromClient = (clientX, clientY, mode) => {
    const sel = layerStack.getSelected();
    if (!sel || sel.type !== 'optic') return;
    const pt = clientToCanvasCoords(clientX, clientY);
    if (!pt) return;
    const p = sel.params;
    if (mode === 'eye' || mode === 'place-start') {
      p.eyeX = Math.round(clamp((pt.cx / Math.max(1, compositor.W)) * 100, -10, 110) * 10) / 10;
      p.eyeY = Math.round(clamp((pt.cy / Math.max(1, compositor.H)) * 100, -10, 110) * 10) / 10;
    } else if (mode === 'aim' || mode === 'place') {
      const ex = (p.eyeX / 100) * compositor.W;
      const ey = (p.eyeY / 100) * compositor.H;
      const dx = pt.cx - ex;
      const dy = pt.cy - ey;
      if (Math.hypot(dx, dy) > 4) {
        const deg = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        p.aimAngle = Math.round(deg);
      }
    }
    syncOpticSlidersDom(p);
    compositor.invalidateLayer(sel.id);
    compositor.composeToDisplay(displayCtx, true);
  };

  el.canvasStage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.zoom-controls') || e.target.closest('.render-overlay')) return;

    // 0. Interaktívne ovládanie vybraného Optického kužeľa (OKO + SMER priamo na plátne)
    const selLyr = layerStack.getSelected();
    if (selLyr && selLyr.type === 'optic' && selLyr.visible) {
      const cPt = clientToCanvasCoords(e.clientX, e.clientY);
      if (cPt) {
        if (app.isPlacingOptic) {
          opticDragMode = 'place';
          el.canvasStage.setPointerCapture(e.pointerId);
          applyOpticDragFromClient(e.clientX, e.clientY, 'place-start');
          return;
        }
        if (compositor.showReticle) {
          const g = resolveOpticGeometry(compositor.W, compositor.H, selLyr.params);
          const distEye = Math.hypot(cPt.cx - g.ex, cPt.cy - g.ey) * cPt.scaleScreen;
          const distAim = Math.hypot(cPt.cx - g.aimX, cPt.cy - g.aimY) * cPt.scaleScreen;
          if (distEye <= 24) {
            opticDragMode = 'eye';
            el.canvasStage.setPointerCapture(e.pointerId);
            applyOpticDragFromClient(e.clientX, e.clientY, 'eye');
            return;
          }
          if (distAim <= 24) {
            opticDragMode = 'aim';
            el.canvasStage.setPointerCapture(e.pointerId);
            applyOpticDragFromClient(e.clientX, e.clientY, 'aim');
            return;
          }
        }
      }
    }

    const { layer, entry } = getActiveSlitPair();
    if (layer && layer.visible && entry && entry.isGaze && isGazeTargetUsed(layer.params?.gazeParams)) {
      let grabTarget = app.isPickingGazeTarget;
      if (!grabTarget && compositor.showReticle) {
        const cPt = clientToCanvasCoords(e.clientX, e.clientY);
        const tgt = entry.target || resolveGazeTarget(entry.points, compositor.W, compositor.H, layer.params.gazeParams);
        if (cPt && tgt) {
          const screenDist = Math.hypot(cPt.cx - tgt.x, cPt.cy - tgt.y) * cPt.scaleScreen;
          if (screenDist <= 24) grabTarget = true;
        }
      }
      if (grabTarget) {
        isDraggingGazeTarget = true;
        el.canvasStage.setPointerCapture(e.pointerId);
        applyGazeTargetFromClient(e.clientX, e.clientY);
        return;
      }
    }

    isPanning = true; pSX = e.clientX; pSY = e.clientY; pIX = app.viewPanX; pIY = app.viewPanY;
    el.canvasStage.classList.add('panning'); el.canvasStage.setPointerCapture(e.pointerId);
  });

  el.canvasStage.addEventListener('pointermove', (e) => {
    if (opticDragMode) {
      applyOpticDragFromClient(e.clientX, e.clientY, opticDragMode);
      return;
    }
    if (isDraggingGazeTarget) {
      applyGazeTargetFromClient(e.clientX, e.clientY);
      return;
    }
    if (!isPanning) return;
    app.viewPanX = pIX + (e.clientX - pSX); app.viewPanY = pIY + (e.clientY - pSY); applyCanvasTransform();
  });

  const endPan = () => {
    if (opticDragMode) {
      opticDragMode = null;
      if (app.isPlacingOptic) setOpticPlaceMode(false);
      commitHistory('Poloha optického kužeľa');
    }
    if (isDraggingGazeTarget) {
      isDraggingGazeTarget = false;
      if (app.isPickingGazeTarget) setGazePickMode(false);
      commitHistory('Poloha cieľa kužeľa');
    }
    isPanning = false;
    el.canvasStage.classList.remove('panning');
  };
  el.canvasStage.addEventListener('pointerup', endPan); el.canvasStage.addEventListener('pointercancel', endPan);
  el.canvasStage.addEventListener('dblclick', (e) => { if (!e.target.closest('.zoom-controls')) resetViewZoom(); });
  el.btnZoomOut.addEventListener('click', () => setViewZoom(app.viewZoom / 1.25));
  el.btnZoomIn.addEventListener('click', () => setViewZoom(app.viewZoom * 1.25));
  el.btnZoomReset.addEventListener('click', resetViewZoom); el.btnZoomFit.addEventListener('click', resetViewZoom);

  window.addEventListener('keydown', (e) => {
    const isTextEdit = e.target && (e.target.tagName === 'TEXTAREA' || (e.target.tagName === 'INPUT' && ['text', 'number', 'search'].includes(e.target.type)));
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !isTextEdit) {
      const k = e.key.toLowerCase();
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); performUndo(); return; }
      if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); performRedo(); return; }
    }
    if (['INPUT', 'SELECT', 'TEXTAREA'].includes(e.target.tagName)) return;
    if (e.key === 'Escape' && app.isPlacingOptic) { setOpticPlaceMode(false); return; }
    if (e.key === 'Escape' && app.isPickingGazeTarget) { setGazePickMode(false); return; }
    if (e.code === 'Space') { e.preventDefault(); el.btnPlayPause.click(); }
    else if (e.key === 'r' || e.key === 'R') el.btnReset.click();
    else if (e.key === '+' || e.key === '=') setViewZoom(app.viewZoom * 1.2);
    else if (e.key === '-') setViewZoom(app.viewZoom / 1.2);
    else if (e.key === '0') resetViewZoom();
  });
  window.addEventListener('resize', drawCropProfile);
}

async function init() {
  bindEvents();
  const prefs = await loadPrefs();
  if (prefs && typeof prefs.liveSlice === 'boolean') {
    app.liveSlice = prefs.liveSlice;
    el.liveSliceToggle.checked = app.liveSlice;
    el.liveSliceLabel.classList.toggle('on', app.liveSlice);
  }
  await bootstrapTracks();
  layerStack.initDefaultStack(gpxStore.getActive()?.id || null);
  syncTrackUi(); syncTransformUi(); renderLayerListUI(); renderLayerInspector(); updateExportInfoUI(); applyCanvasTransform();
  await rebuildAllLayers({ runSliceIfEnabled: true });
  history.clear(); commitHistory('Počiatočný stav');
  requestAnimationFrame(animate);
}

init();
