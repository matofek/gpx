/* ==========================================================================
 * ŠTRBINA // GPX v2 — Zásobník vrstiev (poradie, opacity, blend modes)
 * ========================================================================== */

import { bus, EVENTS } from './events.js';
import { createId, deepClone, DEFAULT_PALETTES, rgbToHex } from './utils.js?v=2.13';
import { getDefaultGazeParams } from '../modules/layers/gaze-layer.js?v=2.13.2';
import { getDefaultShapesParams } from '../modules/layers/shapes-layer.js?v=2.13';
import { getDefaultVectorParams } from '../modules/layers/vector-renderer.js?v=2.13';
import { getDefaultOpticParams } from '../modules/layers/optic-layer.js?v=2.14.2';
import { getDefaultMatrixParams } from '../modules/layers/matrix-layer.js?v=2.17';

export const BLEND_MODES = [
  { value: 'source-over', label: 'Normálny (source-over)' },
  { value: 'multiply',    label: 'Násobenie (multiply)' },
  { value: 'screen',      label: 'Závoj (screen)' },
  { value: 'lighter',     label: 'Aditívne svetlo (lighter)' },
  { value: 'overlay',     label: 'Prekrytie (overlay)' },
  { value: 'lighten',     label: 'Zosvetliť (lighten)' },
  { value: 'difference',  label: 'Rozdiel (difference)' }
];

export const LAYER_TYPE_META = {
  paper:   { label: 'Papier / Pozadie',  tag: 'PAP', defaultName: 'Papier & zrno' },
  image:   { label: 'Podkladové PNG',    tag: 'IMG', defaultName: 'Podkladové PNG' },
  terrain: { label: 'GPS Reliéf (DEM)',  tag: 'DEM', defaultName: 'GPS Reliéf' },
  powder:  { label: 'Prach & Reliéf (DEM)', tag: 'PRH', defaultName: 'Prach & Reliéf' },
  bleed:   { label: 'Rozpitie (Voda & Akryl)', tag: 'VOD', defaultName: 'Rozpitie GPX' },
  shapes:  { label: 'Tvary po trase (Pilulky)', tag: 'TVR', defaultName: 'Pilulky GPX' },
  optic:   { label: 'Optický kužeľ (Deformácia)', tag: 'OPT', defaultName: 'Optický kužeľ' },
  matrix:  { label: 'Štvorčeková matica (Šípky)', tag: 'MAT', defaultName: 'Matica šípok GPX' },
  slit:    { label: 'Štrbina (GPX)',     tag: 'ŠTR', defaultName: 'Štrbina GPX' },
  vector:  { label: 'Vektorová stopa',   tag: 'VEK', defaultName: 'Vektorová stopa' },
  footer:  { label: 'Švajčiarska pätka', tag: 'TYP', defaultName: 'Typografická pätka' }
};

function makeCustomFromPalette(palKey = 'swiss') {
  const pal = DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss;
  return {
    bg: rgbToHex(pal.bg), c0: rgbToHex(pal.stops[0]), c1: rgbToHex(pal.stops[1]),
    c2: rgbToHex(pal.stops[2]), c3: rgbToHex(pal.stops[3])
  };
}

export function createLayer(type, overrides = {}) {
  const meta = LAYER_TYPE_META[type] || { defaultName: 'Vrstva' };
  const base = {
    id: createId('lyr'), type, name: meta.defaultName,
    visible: true, opacity: 100, blendMode: 'source-over', params: {}
  };

  if (type === 'paper') {
    base.params = { color: '#f3efe6', paperGrain: 55 };
  } else if (type === 'image') {
    base.params = { name: '', dataUrl: null, fit: 'cover' };
  } else if (type === 'terrain') {
    base.params = {
      trackId: null, renderMode: 'hillshade-contours', exaggeration: 1.8,
      solarMode: 'auto', sunAzimuth: 315, sunElevation: 38, ambientLight: 22, contrast: 120,
      tintDark: '#1b1e24', tintLight: '#f3efe6',
      contourInterval: 25, contourMajorEvery: 5, contourColor: '#18181b', contourOpacity: 65,
      ditherMode: 'none', ditherScale: 1.0, ditherLevels: 3
    };
  } else if (type === 'powder') {
    base.params = {
      trackId: null,
      powderColor: '#eaf4f8',
      ejectaColor: '#7dd3fc',
      ejectaTint: 30,
      reliefLift: 62,
      reliefSharpness: 2.2,
      lightAngle: 315,
      density: 68,
      grainSize: 1.0,
      clumping: 32,
      speedContrast: 72,
      driftStrength: 82,
      ejectaForce: 80,
      disturbRadius: 110,
      swirlStrength: 48,
      ejectaMode: 'drift-jets',
      windAngle: 55,
      furrowDepth: 68
    };
  } else if (type === 'bleed') {
    base.params = {
      trackId: null,
      colorMode: 'ink',
      inkColor: '#111214',
      palette: 'swiss',
      colorMetric: 'grade',
      coreWidth: 7,
      bleedRadius: 145,
      filamentLength: 34,
      filamentDensity: 78,
      bloomWaves: 3,
      coffeeRing: 72,
      waterDilution: 58,
      organicWarp: 64,
      granulation: 48,
      wetZone: 'track-wash',
      flowAngle: 125,
      flowPull: 35,
      modMetric: 'grade',
      modDepth: 55
    };
  } else if (type === 'shapes') {
    base.params = getDefaultShapesParams();
  } else if (type === 'optic') {
    base.params = getDefaultOpticParams();
  } else if (type === 'matrix') {
    base.params = getDefaultMatrixParams();
  } else if (type === 'slit') {
    base.params = {
      slitMode: 'slit', gazeParams: getDefaultGazeParams(),
      trackId: null, drawRoute: true, affectUnderlay: true,
      brushId: 'impasto', brushParams: {},
      scannerId: 'angled-linear',
      scannerParams: { angleDeg: 90, directionMode: 'track-follow', smoothAxis: 18, normalSpan: 220, edgeSoftness: 0, bladeTiltDeg: 0 },
      retention: 84, pickup: 78, texture: 52, wetOnWet: true,
      speedDriver: 'geometry', scanSpeed: 45,
      modMetric: 'speed', modDepth: 65,
      widthMetric: 'manual', widthDepth: 0,
      palette: 'swiss', customColors: makeCustomFromPalette('swiss'),
      enabledStops: [true, true, true, true], colorMetric: 'grade', strokeWidth: 10
    };
  } else if (type === 'vector') {
    base.opacity = 22;
    base.params = getDefaultVectorParams();
  } else if (type === 'footer') {
    base.params = { trackId: null, customTitle: '', showStats: true };
  }

  const ov = overrides ? deepClone(overrides) : {};
  const ovP = (ov.params && typeof ov.params === 'object') ? ov.params : {};
  const mergedParams = { ...base.params, ...ovP };

  if (type === 'slit') {
    mergedParams.scannerParams = {
      ...(base.params.scannerParams || {}),
      ...(ovP.scannerParams && typeof ovP.scannerParams === 'object' ? ovP.scannerParams : {})
    };
    mergedParams.brushParams = {
      ...(base.params.brushParams || {}),
      ...(ovP.brushParams && typeof ovP.brushParams === 'object' ? ovP.brushParams : {})
    };
    mergedParams.gazeParams = {
      ...(base.params.gazeParams || {}),
      ...(ovP.gazeParams && typeof ovP.gazeParams === 'object' ? ovP.gazeParams : {})
    };
    mergedParams.customColors = {
      ...(base.params.customColors || {}),
      ...(ovP.customColors && typeof ovP.customColors === 'object' ? ovP.customColors : {})
    };
    mergedParams.enabledStops = (Array.isArray(ovP.enabledStops) && ovP.enabledStops.length === 4 && ovP.enabledStops.some(Boolean))
      ? ovP.enabledStops.map(Boolean)
      : (base.params.enabledStops ? base.params.enabledStops.slice() : [true, true, true, true]);
  } else if (type === 'shapes' || type === 'optic' || type === 'matrix') {
    mergedParams.customColors = {
      ...(base.params.customColors || {}),
      ...(ovP.customColors && typeof ovP.customColors === 'object' ? ovP.customColors : {})
    };
    mergedParams.enabledStops = (Array.isArray(ovP.enabledStops) && ovP.enabledStops.length === 4 && ovP.enabledStops.some(Boolean))
      ? ovP.enabledStops.map(Boolean)
      : (base.params.enabledStops ? base.params.enabledStops.slice() : [true, true, true, true]);
    if (type === 'matrix') {
      mergedParams.fgCustomColors = {
        ...(base.params.fgCustomColors || {}),
        ...(ovP.fgCustomColors && typeof ovP.fgCustomColors === 'object' ? ovP.fgCustomColors : {})
      };
      mergedParams.fgEnabledStops = (Array.isArray(ovP.fgEnabledStops) && ovP.fgEnabledStops.length === 4 && ovP.fgEnabledStops.some(Boolean))
        ? ovP.fgEnabledStops.map(Boolean)
        : (base.params.fgEnabledStops ? base.params.fgEnabledStops.slice() : [true, true, true, true]);
    }
  }

  return { ...base, ...ov, params: mergedParams };
}

export class LayerStack {
  constructor() { this.layers = []; this.selectedId = null; }

  initDefaultStack(trackId = null) {
    this.layers = [
      createLayer('paper',  { name: 'Papier & zrno' }),
      createLayer('slit',   { name: 'Štrbina GPX', params: { trackId } }),
      createLayer('vector', { name: 'Vektorová stopa', opacity: 22, params: { trackId } }),
      createLayer('footer', { name: 'Švajčiarska pätka', params: { trackId } })
    ];
    this.selectedId = this.layers[1].id;
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
  }

  getAll() { return this.layers; }
  getById(id) { return this.layers.find(l => l.id === id) || null; }
  getSelected() { return this.getById(this.selectedId) || this.layers[0] || null; }

  select(id) {
    if (!this.getById(id)) return;
    this.selectedId = id;
    bus.emit(EVENTS.LAYER_SELECTED, { layer: this.getSelected() });
  }

  add(type, overrides = {}, insertIndex = null) {
    const layer = createLayer(type, overrides);
    if (insertIndex !== null && insertIndex >= 0 && insertIndex <= this.layers.length) {
      this.layers.splice(insertIndex, 0, layer);
    } else if (type === 'paper') {
      this.layers.unshift(layer);
    } else if (type === 'terrain' || type === 'image') {
      const idx = this.layers.findIndex(l => l.type === 'slit');
      this.layers.splice(idx >= 0 ? idx : this.layers.length, 0, layer);
    } else {
      const idx = this.layers.findIndex(l => l.type === 'footer');
      this.layers.splice((idx >= 0 && type !== 'footer') ? idx : this.layers.length, 0, layer);
    }
    this.selectedId = layer.id;
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    return layer;
  }

  duplicate(id) {
    const idx = this.layers.findIndex(l => l.id === id);
    if (idx < 0) return null;
    const copy = deepClone(this.layers[idx]);
    copy.id = createId('lyr');
    copy.name = `${copy.name} (kópia)`;
    this.layers.splice(idx + 1, 0, copy);
    this.selectedId = copy.id;
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    return copy;
  }

  remove(id) {
    if (this.layers.length <= 1) return false;
    const idx = this.layers.findIndex(l => l.id === id);
    if (idx < 0) return false;
    this.layers.splice(idx, 1);
    if (this.selectedId === id) this.selectedId = this.layers[Math.max(0, idx - 1)]?.id || this.layers[0]?.id || null;
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    return true;
  }

  move(id, delta) {
    const idx = this.layers.findIndex(l => l.id === id);
    const next = idx + delta;
    if (idx < 0 || next < 0 || next >= this.layers.length) return false;
    const [item] = this.layers.splice(idx, 1);
    this.layers.splice(next, 0, item);
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    return true;
  }

  update(id, patch, emitChanged = false) {
    const layer = this.getById(id);
    if (!layer) return null;
    if (patch.params) {
      layer.params = { ...layer.params, ...patch.params };
      const { params: _p, ...rest } = patch;
      Object.assign(layer, rest);
    } else {
      Object.assign(layer, patch);
    }
    if (emitChanged) bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    else bus.emit(EVENTS.LAYER_UPDATED, { layer });
    return layer;
  }

  getPrimarySlitLayer() {
    const sel = this.getSelected();
    if (sel && sel.type === 'slit') return sel;
    return this.layers.find(l => l.type === 'slit' && l.visible) || this.layers.find(l => l.type === 'slit') || null;
  }

  getPaperLayer() {
    return this.layers.find(l => l.type === 'paper' && l.visible) || this.layers.find(l => l.type === 'paper') || null;
  }

  serialize() { return { selectedId: this.selectedId, layers: deepClone(this.layers) }; }

  deserialize(data, emit = true) {
    if (!data || !Array.isArray(data.layers) || data.layers.length === 0) return false;
    this.layers = data.layers.map(l => createLayer(l.type, l));
    this.selectedId = (data.selectedId && this.getById(data.selectedId)) ? data.selectedId : (this.layers[0]?.id || null);
    if (emit) bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
    return true;
  }

  migrateFromV3(s, bgImage, trackId) {
    const layers = [];
    const customCols = s.customColors || makeCustomFromPalette(s.palette || 'swiss');
    layers.push(createLayer('paper', { name: 'Papier & zrno', params: { color: customCols.bg || '#f3efe6', paperGrain: s.paperGrain ?? 55 } }));
    if (bgImage && bgImage.dataUrl) {
      layers.push(createLayer('image', {
        name: bgImage.name || 'Podkladové PNG', opacity: s.bgOpacity ?? 100,
        params: { name: bgImage.name || 'podklad.png', dataUrl: bgImage.dataUrl, fit: s.bgFit || 'cover' }
      }));
    }
    let scannerId = 'angled-linear';
    const scannerParams = {
      angleDeg: 90, directionMode: 'track-follow', smoothAxis: s.smoothAxis ?? 18,
      normalSpan: s.normalSpan ?? 220, edgeSoftness: s.edgeSoftness ?? 0, bladeTiltDeg: 0
    };
    if (s.scanMode === 'vert-track') scannerParams.angleDeg = 0;
    else if (s.scanMode === 'classic-down') { scannerParams.angleDeg = 90; scannerParams.directionMode = 'unidirectional'; }
    else if (s.scanMode === 'normal') scannerId = 'normal-arc';

    const slit = createLayer('slit', {
      name: 'Štrbina GPX',
      params: {
        trackId, drawRoute: true, affectUnderlay: s.smearBgImage !== false,
        brushId: s.media || 'impasto', scannerId, scannerParams,
        retention: s.retention ?? 84, pickup: s.pickup ?? 78, texture: s.texture ?? 52, wetOnWet: s.wetOnWet !== false,
        speedDriver: s.speedDriver || 'geometry', scanSpeed: s.scanSpeed ?? 45,
        modMetric: s.modMetric || 'speed', modDepth: s.modDepth ?? 65,
        palette: s.palette || 'swiss', customColors: customCols,
        enabledStops: Array.isArray(s.enabledStops) ? s.enabledStops.slice(0, 4) : [true, true, true, true],
        colorMetric: s.colorMetric || 'grade', strokeWidth: s.strokeWidth ?? 10
      }
    });
    layers.push(slit);
    layers.push(createLayer('vector', { name: 'Vektorová stopa', visible: (s.vectorOverlay ?? 22) > 0, opacity: s.vectorOverlay ?? 22, params: { trackId } }));
    layers.push(createLayer('footer', { name: 'Švajčiarska pätka', visible: s.showFooter !== false, params: { trackId } }));
    this.layers = layers;
    this.selectedId = slit.id;
    bus.emit(EVENTS.LAYERS_CHANGED, { layers: this.layers, selectedId: this.selectedId });
  }
}

export const layerStack = new LayerStack();
