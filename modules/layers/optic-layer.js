/* ==========================================================================
 * ŠTRBINA // GPX v2.14.2 — Vrstva: Optický kužeľ (Magnetický lúč & Deformácia)
 *
 * Interaktívne zorné pole umiestňované priamo myšou na plátne (oko + smer):
 *  1. Radiálne lúče od oka k pohľadu (rovnomerné / v strede širšie)
 *  2. Sústredné kružnicové prstence so stredom v oku (rovnomerné / pomerové)
 *  - Počet úsekov 3..64 (od 3 širokých blokov po úzke úsečkovité lúče)
 *  - Medzery vypnuté/zapnuté, rovnaké alebo dynamické
 *  - Efekty podkladu:
 *      • Magnetické pritiahnutie (vysekne plochu pod kužeľom a priblíži k oku;
 *        segment najďalej od stredu oka priťahuje najviac)
 *      • Progresívne rozmazanie do diaľky (O(1) multi-úrovňový Gaussian stack)
 *      • Kombinácia Magnet + Rozmazanie, alebo čisto farebné lúče
 *  - Plná podpora 5-farebných preddefinovaných aj vlastných paliet a ISO B1
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, smoothstep, hexToRgb,
  sampleColorStops, wrapAngleDiff
} from '../../core/utils.js?v=2.13';

export function getDefaultOpticParams() {
  return {
    eyeX: 22,                      // 0..100 (% šírky plátna)
    eyeY: 52,                      // 0..100 (% výšky plátna)
    aimAngle: 350,                 // 0..359 (° smer pohľadu z oka)
    fovAngle: 72,                  // 10..180 (° uhol otvorenia kužeľa)
    radiusPct: 64,                 // 15..160 (% kratšej strany plátna)

    coneMode: 'rays',              // 'rays' (1. lúče od oka) | 'rings' (2. kružnice zo stredu oka)
    distribution: 'center-wide',   // 'uniform' | 'center-wide' | 'eye-narrow'
    segmentCount: 7,               // 3..64 (3 = široké časti .. 64 = úzke úsečkovité)
    gapEnabled: true,
    gapMode: 'dynamic',            // 'uniform' | 'dynamic'
    gapSize: 18,                   // 2..65 (% podielu medzier)

    effectMode: 'magnet',          // 'magnet' | 'blur' | 'magnet-blur' | 'color-only'
    pullProfile: 'center-strong',  // 'center-strong' | 'edge-strong' | 'uniform'
    pullStrength: 58,              // 0..100 (% magnetického pritiahnutia k oku)
    pullCurve: 1.4,                // 0.5..3.0 (akcent ťahu)
    blurStrength: 52,              // 0..100 (% progresívneho rozmazania do diaľky)
    edgeMode: 'extend',            // 'extend' (dorátať DEM/papier) | 'mirror' | 'clamp' | 'transparent'

    colorOpacity: 32,              // 0..100 (% farebného tónovania / krytia lúčov)
    colorBlend: 'overlay',         // 'source-over' | 'multiply' | 'screen' | 'overlay'
    colorFlow: 'symmetric',        // 'symmetric' | 'progressive' | 'alternating' | 'mono'

    palette: 'custom',
    customColors: {
      bg: '#f3efe6',
      c0: '#4c1d95',
      c1: '#9d174d',
      c2: '#e11d48',
      c3: '#f472b6'
    },
    enabledStops: [true, true, true, true]
  };
}

function resolvePaletteStops(params) {
  const palKey = params?.palette || 'custom';
  if (palKey === 'custom' && params?.customColors) {
    const c = params.customColors;
    return [
      hexToRgb(c.c0 || '#4c1d95'),
      hexToRgb(c.c1 || '#9d174d'),
      hexToRgb(c.c2 || '#e11d48'),
      hexToRgb(c.c3 || '#f472b6')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

/** Vráti pozíciu oka a ovládacieho bodu smeru v pixeloch plátna (W, H) */
export function resolveOpticGeometry(W, H, params) {
  const p = params || getDefaultOpticParams();
  const ex = clamp(Number(p.eyeX ?? 22), -20, 120) / 100 * W;
  const ey = clamp(Number(p.eyeY ?? 52), -20, 120) / 100 * H;
  const aimRad = ((Number(p.aimAngle ?? 350) % 360) * Math.PI) / 180;
  const fovRad = (clamp(Number(p.fovAngle ?? 72), 6, 180) * Math.PI) / 180;
  const radiusPx = Math.max(24, (clamp(Number(p.radiusPct ?? 64), 10, 180) / 100) * Math.min(W, H));

  // Ovládací bod smeru leží na osi kužeľa (na vonkajšom oblúku, prípadne zarámovaný do dosahu)
  const handleDist = Math.min(radiusPx, Math.min(W, H) * 0.55);
  const aimX = ex + Math.cos(aimRad) * handleDist;
  const aimY = ey + Math.sin(aimRad) * handleDist;

  return { ex, ey, aimRad, fovRad, halfFov: fovRad * 0.5, radiusPx, aimX, aimY };
}

/**
 * Rozdelí rozsah [0..1] na N segmentov (uhlových lúčov alebo kruhových prstencov)
 * s podporou rovnomerného / pomerového delenia a rovnakých / dynamických medzier.
 */
export function buildOpticSegments(params) {
  const n = clamp(Math.round(params.segmentCount ?? 7), 3, 64);
  const distMode = params.distribution || 'center-wide';
  const isRings = (params.coneMode || 'rays') === 'rings';
  const gapEnabled = params.gapEnabled !== false;
  const gapMode = params.gapMode || 'dynamic';
  const gapPct = clamp(params.gapSize ?? 18, 0, 75);

  const stops = resolvePaletteStops(params);
  const enabledStops = params.enabledStops || [true, true, true, true];
  const colorFlow = params.colorFlow || (isRings ? 'progressive' : 'symmetric');

  const weights = new Array(n);
  for (let i = 0; i < n; i++) {
    const u = (i + 0.5) / n;
    if (distMode === 'center-wide') {
      const d = Math.abs(u - 0.5) * 2;
      weights[i] = 0.26 + 0.74 * Math.pow(Math.cos(d * Math.PI * 0.5), 1.35);
    } else if (distMode === 'eye-narrow') {
      weights[i] = 0.32 + 0.98 * Math.pow(u, 1.15);
    } else {
      weights[i] = 1.0;
    }
  }

  const nGaps = Math.max(0, n - 1);
  let gapFracTotal = 0;
  const gapWeights = new Array(nGaps);

  if (gapEnabled && nGaps > 0 && gapPct > 0.2) {
    gapFracTotal = Math.min(0.66, (gapPct / 100) * 0.62);
    for (let g = 0; g < nGaps; g++) {
      if (gapMode === 'dynamic') {
        if (distMode === 'uniform') {
          if (isRings) {
            gapWeights[g] = 0.35 + 1.15 * ((g + 1) / n);
          } else {
            const d = Math.abs(((g + 1) / n) - 0.5) * 2;
            gapWeights[g] = 0.35 + 0.95 * Math.cos(d * Math.PI * 0.5);
          }
        } else {
          gapWeights[g] = (weights[g] + weights[g + 1]) * 0.5;
        }
      } else {
        gapWeights[g] = 1.0;
      }
    }
  }

  const segTotal = 1 - gapFracTotal;
  const sumW = weights.reduce((a, b) => a + b, 0) || 1;
  const sumGW = gapWeights.reduce((a, b) => a + b, 0) || 1;

  const segments = [];
  let cur = 0;
  for (let i = 0; i < n; i++) {
    const sw = (weights[i] / sumW) * segTotal;
    const t0 = cur;
    const t1 = Math.min(1, cur + sw);
    const midT = (t0 + t1) * 0.5;

    // Farba segmentu z aktívnej 5-farebnej palety
    let cNorm = 0;
    const isMono = colorFlow === 'mono';
    if (!isMono) {
      if (colorFlow === 'symmetric') {
        // Stred (midT = 0.5) -> Max (1), okraje (0 / 1) -> Min (0), presne ako príloha vľavo
        cNorm = clamp(1 - Math.abs(midT - 0.5) * 2, 0, 1);
      } else if (colorFlow === 'alternating') {
        cNorm = (i % 4) / 3;
      } else {
        // 'progressive': od oka/prvého (0) po najvzdialenejší/posledný (1), ako príloha vpravo
        cNorm = n > 1 ? (i / (n - 1)) : 0.5;
      }
    }
    const rgb = sampleColorStops(stops, enabledStops, cNorm, isMono);

    // Normalizovaná vzdialenosť segmentu od stredu / oka (pre magnetické pritiahnutie)
    const distFromCenter = isRings
      ? midT                                     // 0 pri oku -> 1 na vonkajšom oblúku
      : clamp(Math.abs(midT - 0.5) * 2, 0, 1);   // 0 v osi -> 1 na vonkajších ramenách

    segments.push({
      idx: i,
      t0,
      t1,
      midT,
      distFromCenter,
      r: rgb[0],
      g: rgb[1],
      b: rgb[2]
    });

    cur = t1;
    if (i < nGaps && gapFracTotal > 0) {
      cur += (gapWeights[i] / sumGW) * gapFracTotal;
    }
  }
  return segments;
}

/* ==========================================================================
 * RÝCHLY O(1) SEPARABILNÝ BOX BLUR (2 PRIECHODY = HLADKÝ GAUSSIAN)
 * ========================================================================== */
function boxBlurH(src, dst, w, h, rad) {
  const win = rad * 2 + 1;
  const inv = 1 / win;
  for (let y = 0; y < h; y++) {
    const row = y * w * 4;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let x = -rad; x <= rad; x++) {
      const cx = x < 0 ? 0 : (x >= w ? w - 1 : x);
      const j = row + cx * 4;
      sr += src[j]; sg += src[j + 1]; sb += src[j + 2]; sa += src[j + 3];
    }
    for (let x = 0; x < w; x++) {
      const o = row + x * 4;
      dst[o]     = sr * inv;
      dst[o + 1] = sg * inv;
      dst[o + 2] = sb * inv;
      dst[o + 3] = sa * inv;

      const xOut = x - rad;
      const xIn = x + rad + 1;
      const jOut = row + (xOut < 0 ? 0 : xOut) * 4;
      const jIn  = row + (xIn >= w ? w - 1 : xIn) * 4;
      sr += src[jIn]     - src[jOut];
      sg += src[jIn + 1] - src[jOut + 1];
      sb += src[jIn + 2] - src[jOut + 2];
      sa += src[jIn + 3] - src[jOut + 3];
    }
  }
}

function boxBlurV(src, dst, w, h, rad) {
  const win = rad * 2 + 1;
  const inv = 1 / win;
  const stride = w * 4;
  for (let x = 0; x < w; x++) {
    const col = x * 4;
    let sr = 0, sg = 0, sb = 0, sa = 0;
    for (let y = -rad; y <= rad; y++) {
      const cy = y < 0 ? 0 : (y >= h ? h - 1 : y);
      const j = cy * stride + col;
      sr += src[j]; sg += src[j + 1]; sb += src[j + 2]; sa += src[j + 3];
    }
    for (let y = 0; y < h; y++) {
      const o = y * stride + col;
      dst[o]     = sr * inv;
      dst[o + 1] = sg * inv;
      dst[o + 2] = sb * inv;
      dst[o + 3] = sa * inv;

      const yOut = y - rad;
      const yIn = y + rad + 1;
      const jOut = (yOut < 0 ? 0 : yOut) * stride + col;
      const jIn  = (yIn >= h ? h - 1 : yIn) * stride + col;
      sr += src[jIn]     - src[jOut];
      sg += src[jIn + 1] - src[jOut + 1];
      sb += src[jIn + 2] - src[jOut + 2];
      sa += src[jIn + 3] - src[jOut + 3];
    }
  }
}

function makeGaussianApprox(srcRgba, w, h, radiusPx) {
  const rad = Math.max(1, Math.round(radiusPx));
  const a = new Uint8ClampedArray(srcRgba);
  const b = new Uint8ClampedArray(srcRgba.length);
  // 2 iterácie H+V dávajú plynulý, kruhový optický bokeh bez hranatých pásov
  boxBlurH(a, b, w, h, rad);
  boxBlurV(b, a, w, h, rad);
  boxBlurH(a, b, w, h, rad);
  boxBlurV(b, a, w, h, rad);
  return a;
}

/** Zrkadlenie súradnice do rozsahu [0 .. maxV] bez opakovania hraničných pásov */
function reflectCoord(v, maxV) {
  if (maxV <= 0) return 0;
  let x = v;
  if (x < 0) x = -x;
  const period = maxV * 2;
  x = x % period;
  return x > maxV ? (period - x) : x;
}

/** Bilineárne vzorkovanie RGBA z orezaného podkladového buffera (podporuje overscan, zrkadlenie, clamp aj priehľadnosť) */
function sampleCropBilinear(buf, cw, ch, cropX, cropY, wx, wy, fallbackEdgeMode, out) {
  let lx = wx - cropX;
  let ly = wy - cropY;

  if (fallbackEdgeMode === 'transparent') {
    if (lx < 0 || lx > cw - 1 || ly < 0 || ly > ch - 1) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0;
      return;
    }
  } else if (fallbackEdgeMode === 'mirror') {
    if (lx < 0 || lx > cw - 1) lx = reflectCoord(lx, cw - 1);
    if (ly < 0 || ly > ch - 1) ly = reflectCoord(ly, ch - 1);
  }

  lx = clamp(lx, 0, Math.max(0, cw - 1.001));
  ly = clamp(ly, 0, Math.max(0, ch - 1.001));
  const ix = lx | 0;
  const iy = ly | 0;
  const ix1 = Math.min(cw - 1, ix + 1);
  const iy1 = Math.min(ch - 1, iy + 1);
  const fx = lx - ix;
  const fy = ly - iy;
  const i00 = (iy * cw + ix) * 4;
  const i10 = (iy * cw + ix1) * 4;
  const i01 = (iy1 * cw + ix) * 4;
  const i11 = (iy1 * cw + ix1) * 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;

  out[0] = buf[i00]     * w00 + buf[i10]     * w10 + buf[i01]     * w01 + buf[i11]     * w11;
  out[1] = buf[i00 + 1] * w00 + buf[i10 + 1] * w10 + buf[i01 + 1] * w01 + buf[i11 + 1] * w11;
  out[2] = buf[i00 + 2] * w00 + buf[i10 + 2] * w10 + buf[i01 + 2] * w01 + buf[i11 + 2] * w11;
  out[3] = buf[i00 + 3] * w00 + buf[i10 + 3] * w10 + buf[i01 + 3] * w01 + buf[i11 + 3] * w11;
}

/** Zmieša farbu lúča na podkladový pixel podľa zvoleného `colorBlend` */
function applyRayColorTint(bgR, bgG, bgB, rayR, rayG, rayB, colA, blendMode) {
  if (colA <= 0.002) return [bgR, bgG, bgB];
  let tr = rayR, tg = rayG, tb = rayB;
  if (blendMode === 'multiply') {
    tr = (bgR * rayR) / 255;
    tg = (bgG * rayG) / 255;
    tb = (bgB * rayB) / 255;
  } else if (blendMode === 'screen') {
    tr = 255 - ((255 - bgR) * (255 - rayR)) / 255;
    tg = 255 - ((255 - bgG) * (255 - rayG)) / 255;
    tb = 255 - ((255 - bgB) * (255 - rayB)) / 255;
  } else if (blendMode === 'overlay') {
    tr = bgR < 128 ? (2 * bgR * rayR) / 255 : 255 - (2 * (255 - bgR) * (255 - rayR)) / 255;
    tg = bgG < 128 ? (2 * bgG * rayG) / 255 : 255 - (2 * (255 - bgG) * (255 - rayG)) / 255;
    tb = bgB < 128 ? (2 * bgB * rayB) / 255 : 255 - (2 * (255 - bgB) * (255 - rayB)) / 255;
  }
  return [
    lerp(bgR, tr, colA),
    lerp(bgG, tg, colA),
    lerp(bgB, tb, colA)
  ];
}

/** Vypočíta tesný bounding box kužeľa v svetových súradniciach (voliteľne orezaný na W × H) */
function computeConeBounds(geom, W, H, padPx, clampToCanvas = true) {
  const { ex, ey, aimRad, halfFov, radiusPx } = geom;
  let minX = ex, maxX = ex, minY = ey, maxY = ey;
  const check = (x, y) => {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  };
  const steps = 28;
  for (let i = 0; i <= steps; i++) {
    const a = aimRad - halfFov + (i / steps) * (halfFov * 2);
    check(ex + Math.cos(a) * radiusPx, ey + Math.sin(a) * radiusPx);
  }
  const x0 = Math.floor(minX - padPx);
  const y0 = Math.floor(minY - padPx);
  const x1 = Math.ceil(maxX + padPx);
  const y1 = Math.ceil(maxY + padPx);
  if (!clampToCanvas) return { x0, y0, x1, y1 };
  return {
    x0: Math.max(0, x0),
    y0: Math.max(0, y0),
    x1: Math.min(W - 1, x1),
    y1: Math.min(H - 1, y1)
  };
}

/**
 * Vypočíta presný rozsah zdrojových svetových súradníc potrebných pre magnetické pritiahnutie
 * a rozmazanie (vrátane presahu mimo rám plagátu `[0..W, 0..H]` pre procedurálny overscan).
 */
export function computeOpticSourceBounds(W, H, params, scaleF = 1) {
  const p = { ...getDefaultOpticParams(), ...(params || {}) };
  const geom = resolveOpticGeometry(W, H, p);
  const effectMode = p.effectMode || 'magnet';
  const hasPull = (effectMode === 'magnet' || effectMode === 'magnet-blur') && (p.pullStrength ?? 58) > 0.5;
  const hasBlur = (effectMode === 'blur' || effectMode === 'magnet-blur') && (p.blurStrength ?? 52) > 0.5;
  const maxPullPx = hasPull ? (clamp(p.pullStrength ?? 58, 0, 100) / 100) * geom.radiusPx * 0.44 : 0;
  const maxBlurPx = hasBlur ? (clamp(p.blurStrength ?? 52, 0, 100) / 100) * 26 * scaleF : 0;
  const aa = Math.max(0.9, 1.0 * scaleF);

  const coneBox = computeConeBounds(geom, W, H, Math.ceil(aa + 2), true);
  if (coneBox.x1 < coneBox.x0 || coneBox.y1 < coneBox.y0 || effectMode === 'color-only') {
    return { x0: 0, y0: 0, x1: W - 1, y1: H - 1, padLeft: 0, padTop: 0, padRight: 0, padBottom: 0, needsOverscan: false };
  }

  // Testujeme okrajové body kužeľa vnútri plátna + ich posun radiálne von o maxPullPx
  const { ex, ey, aimRad, halfFov, radiusPx } = geom;
  let minX = coneBox.x0, maxX = coneBox.x1, minY = coneBox.y0, maxY = coneBox.y1;
  const expandFrom = (px, py) => {
    const dx = px - ex, dy = py - ey;
    const r = Math.hypot(dx, dy);
    const ux = r > 0.5 ? dx / r : Math.cos(aimRad);
    const uy = r > 0.5 ? dy / r : Math.sin(aimRad);
    const sx = px + ux * maxPullPx;
    const sy = py + uy * maxPullPx;
    if (sx < minX) minX = sx; if (sx > maxX) maxX = sx;
    if (sy < minY) minY = sy; if (sy > maxY) maxY = sy;
  };

  // Vzorkujeme obvod coneBoxu + oblúk kužeľa orezaný na plátno
  const steps = 24;
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    expandFrom(lerp(coneBox.x0, coneBox.x1, t), coneBox.y0);
    expandFrom(lerp(coneBox.x0, coneBox.x1, t), coneBox.y1);
    expandFrom(coneBox.x0, lerp(coneBox.y0, coneBox.y1, t));
    expandFrom(coneBox.x1, lerp(coneBox.y0, coneBox.y1, t));
    const a = aimRad - halfFov + t * (halfFov * 2);
    const ax = clamp(ex + Math.cos(a) * radiusPx, 0, W - 1);
    const ay = clamp(ey + Math.sin(a) * radiusPx, 0, H - 1);
    expandFrom(ax, ay);
  }

  const blurPad = Math.ceil(maxBlurPx + 6);
  const x0 = Math.floor(minX - blurPad);
  const y0 = Math.floor(minY - blurPad);
  const x1 = Math.ceil(maxX + blurPad);
  const y1 = Math.ceil(maxY + blurPad);

  const padLeft = Math.max(0, -x0);
  const padTop = Math.max(0, -y0);
  const padRight = Math.max(0, x1 - (W - 1));
  const padBottom = Math.max(0, y1 - (H - 1));
  const needsOverscan = (padLeft > 2 || padTop > 2 || padRight > 2 || padBottom > 2);

  return { x0, y0, x1, y1, padLeft, padTop, padRight, padBottom, needsOverscan };
}

/** Pripraví pracovný kontext (orezaný podklad vrátane prípadného overscanu + 5-úrovňový blur stack) */
function prepareOpticRenderContext(layer, underlayInput, W, H, scaleF) {
  const params = { ...getDefaultOpticParams(), ...(layer.params || {}) };
  const geom = resolveOpticGeometry(W, H, params);
  const segments = buildOpticSegments(params);
  const effectMode = params.effectMode || 'magnet';
  const edgeMode = params.edgeMode || 'extend';

  const uCanvas = underlayInput && underlayInput.canvas ? underlayInput.canvas : underlayInput;
  const uOx = underlayInput && typeof underlayInput.ox === 'number' ? underlayInput.ox : 0;
  const uOy = underlayInput && typeof underlayInput.oy === 'number' ? underlayInput.oy : 0;

  const hasPull = (effectMode === 'magnet' || effectMode === 'magnet-blur') && (params.pullStrength ?? 58) > 0.5;
  const hasBlur = (effectMode === 'blur' || effectMode === 'magnet-blur') && (params.blurStrength ?? 52) > 0.5;
  const isColorOnly = effectMode === 'color-only' || !uCanvas;

  const maxPullPx = hasPull ? (clamp(params.pullStrength ?? 58, 0, 100) / 100) * geom.radiusPx * 0.44 : 0;
  const pullCurve = clamp(params.pullCurve ?? 1.4, 0.4, 3.2);
  const maxBlurPx = hasBlur ? (clamp(params.blurStrength ?? 52, 0, 100) / 100) * 26 * scaleF : 0;
  const aa = Math.max(0.9, 1.0 * scaleF);

  const coneBox = computeConeBounds(geom, W, H, Math.ceil(aa + 2), true);
  const srcBox = computeOpticSourceBounds(W, H, params, scaleF);

  let cropX = 0, cropY = 0, cw = 0, ch = 0;
  let blurLevels = null;

  if (!isColorOnly && uCanvas && coneBox.x1 >= coneBox.x0 && coneBox.y1 >= coneBox.y0) {
    const uW = uCanvas.width;
    const uH = uCanvas.height;
    // Zdrojové okno v svetových súradniciach prienikom s dostupným podkladom (vrátane overscanu!)
    cropX = Math.max(uOx, srcBox.x0);
    cropY = Math.max(uOy, srcBox.y0);
    const cropX1 = Math.min(uOx + uW - 1, srcBox.x1);
    const cropY1 = Math.min(uOy + uH - 1, srcBox.y1);
    cw = Math.max(1, cropX1 - cropX + 1);
    ch = Math.max(1, cropY1 - cropY + 1);

    const uCtx = uCanvas.getContext('2d', { willReadFrequently: true });
    const baseData = new Uint8ClampedArray(uCtx.getImageData(cropX - uOx, cropY - uOy, cw, ch).data);

    if (hasBlur && maxBlurPx >= 1.0) {
      blurLevels = [
        baseData,
        makeGaussianApprox(baseData, cw, ch, Math.max(1, maxBlurPx * 0.16)),
        makeGaussianApprox(baseData, cw, ch, Math.max(2, maxBlurPx * 0.38)),
        makeGaussianApprox(baseData, cw, ch, Math.max(3, maxBlurPx * 0.68)),
        makeGaussianApprox(baseData, cw, ch, Math.max(4, maxBlurPx * 1.00))
      ];
    } else {
      blurLevels = [baseData];
    }
  }

  // Fallback za hranou dostupného buffera: pri 'extend' zrkadlíme (žiadne natiahnuté pruhy ak overscan dobieha)
  const fallbackEdgeMode = edgeMode === 'extend' ? 'mirror' : edgeMode;

  return {
    params, geom, segments, effectMode, fallbackEdgeMode,
    hasPull, hasBlur, isColorOnly,
    maxPullPx, pullCurve, aa,
    coneBox, cropX, cropY, cw, ch, blurLevels
  };
}

/** Vyhodnotí farbu a krytie jedného segmentu v bode (px, py) do poľa `outRgba` (R,G,B ∈ 0..255, A ∈ 0..1) */
function evalOpticSegmentSample(seg, ctxObj, px, py, dx, dy, r, uRad, isRings, colA, colorBlend, rgba0, rgba1, outRgba) {
  const { params, fallbackEdgeMode, hasPull, hasBlur, isColorOnly, maxPullPx, pullCurve, cropX, cropY, cw, ch, blurLevels } = ctxObj;

  if (isColorOnly || !blurLevels) {
    outRgba[0] = seg.r;
    outRgba[1] = seg.g;
    outRgba[2] = seg.b;
    outRgba[3] = colA;
    return;
  }

  // Výpočet zdrojových súradníc (magnetické pritiahnutie k oku: r_src = r + pullPx)
  let srcX = px;
  let srcY = py;
  if (hasPull && r > 0.5) {
    const profile = params.pullProfile || 'center-strong';
    let pullPx;
    if (isRings) {
      // Kružnice: predvolene najvzdialenejší prstenec od oka priťahuje najviac!
      if (profile === 'edge-strong') {
        pullPx = maxPullPx * Math.pow(clamp(1 - seg.midT, 0, 1), pullCurve);
      } else if (profile === 'uniform') {
        pullPx = maxPullPx * 0.72;
      } else {
        pullPx = maxPullPx * Math.pow(seg.midT, pullCurve);
      }
    } else {
      // Lúče: predvolene stredový lúč priťahuje k oku NAJVIAC, bočné lúče NAJMENEJ!
      let rayStep;
      if (profile === 'edge-strong') {
        rayStep = 0.06 + 0.94 * Math.pow(seg.distFromCenter, pullCurve);
      } else if (profile === 'uniform') {
        rayStep = 1.0;
      } else {
        const centerFocus = clamp(1 - seg.distFromCenter, 0, 1);
        rayStep = 0.06 + 0.94 * Math.pow(centerFocus, pullCurve);
      }
      const radialGrow = 0.28 + 0.72 * Math.pow(uRad, 0.9);
      pullPx = maxPullPx * rayStep * radialGrow;
    }
    const invR = 1 / r;
    srcX = px + dx * invR * pullPx;
    srcY = py + dy * invR * pullPx;
  }

  let bgR, bgG, bgB, bgA;
  if (hasBlur && blurLevels.length > 1) {
    const uBlur = isRings ? seg.midT : uRad;
    const bPos = clamp(Math.pow(uBlur, 1.3) * (blurLevels.length - 1), 0, blurLevels.length - 1);
    const lvl0 = Math.floor(bPos);
    const lvl1 = Math.min(blurLevels.length - 1, lvl0 + 1);
    const bf = bPos - lvl0;

    sampleCropBilinear(blurLevels[lvl0], cw, ch, cropX, cropY, srcX, srcY, fallbackEdgeMode, rgba0);
    if (lvl1 === lvl0 || bf < 0.005) {
      bgR = rgba0[0]; bgG = rgba0[1]; bgB = rgba0[2]; bgA = rgba0[3];
    } else {
      sampleCropBilinear(blurLevels[lvl1], cw, ch, cropX, cropY, srcX, srcY, fallbackEdgeMode, rgba1);
      bgR = lerp(rgba0[0], rgba1[0], bf);
      bgG = lerp(rgba0[1], rgba1[1], bf);
      bgB = lerp(rgba0[2], rgba1[2], bf);
      bgA = lerp(rgba0[3], rgba1[3], bf);
    }
  } else {
    sampleCropBilinear(blurLevels[0], cw, ch, cropX, cropY, srcX, srcY, fallbackEdgeMode, rgba0);
    bgR = rgba0[0]; bgG = rgba0[1]; bgB = rgba0[2]; bgA = rgba0[3];
  }

  let outR = bgR, outG = bgG, outB = bgB, outA = bgA / 255;
  if (colA > 0.004) {
    if (bgA < 4) {
      outR = seg.r; outG = seg.g; outB = seg.b;
      outA = colA;
    } else {
      const [tr, tg, tb] = applyRayColorTint(bgR, bgG, bgB, seg.r, seg.g, seg.b, colA, colorBlend);
      outR = tr; outG = tg; outB = tb;
      outA = Math.max(outA, colA);
    }
  }

  outRgba[0] = outR;
  outRgba[1] = outG;
  outRgba[2] = outB;
  outRgba[3] = outA;
}

/** Spracuje pruh riadkov [rowStart..rowEnd) vnútri bounding boxu kužeľa */
function renderOpticRowBand(ctxObj, outData, W, rowStart, rowEnd) {
  const {
    params, geom, segments, isColorOnly, aa, coneBox
  } = ctxObj;

  const { ex, ey, aimRad, fovRad, halfFov, radiusPx } = geom;
  const isRings = (params.coneMode || 'rays') === 'rings';
  const hasGaps = params.gapEnabled !== false && (params.gapSize ?? 18) > 0.2;
  const invFov = 1 / Math.max(1e-5, fovRad);
  const invRad = 1 / Math.max(1, radiusPx);
  const segCount = segments.length;

  const colA = isColorOnly
    ? clamp((params.colorOpacity ?? 85) / 100, 0.05, 1)
    : clamp((params.colorOpacity ?? 32) / 100, 0, 1);
  const colorBlend = params.colorBlend || 'overlay';

  const rgba0 = new Float32Array(4);
  const rgba1 = new Float32Array(4);
  const sampleA = new Float32Array(4);
  const sampleB = new Float32Array(4);

  const x0 = coneBox.x0;
  const x1 = coneBox.x1;

  for (let iy = rowStart; iy <= rowEnd; iy++) {
    const py = iy + 0.5;
    const dy = py - ey;
    const rowOff = iy * W;

    for (let ix = x0; ix <= x1; ix++) {
      const px = ix + 0.5;
      const dx = px - ex;
      const r = Math.hypot(dx, dy);
      if (r > radiusPx + aa) continue;

      const ang = Math.atan2(dy, dx);
      const relAng = wrapAngleDiff(ang - aimRad);
      const absRel = Math.abs(relAng);
      const angEdgePx = r * (halfFov - absRel);
      if (angEdgePx < -aa) continue;

      const aOuter = smoothstep(-aa, aa, radiusPx - r);
      const aConeSide = r < 1.2 ? 1 : smoothstep(-aa, aa, angEdgePx);
      const aPerimeter = aOuter * aConeSide;
      if (aPerimeter < 0.004) continue;

      const uRad = clamp(r * invRad, 0, 1);
      const tAng = clamp((relAng + halfFov) * invFov, 0, 1);

      let seg = null;
      let blendSeg = null;
      let blendW = 0;
      let mask = aPerimeter;

      if (!hasGaps) {
        // BEZ MEDZIER: nulový pokles alfy na vnútorných hraniciach (žiadne švy ani čiary)!
        // Na 1 px hranici medzi susednými segmentmi plynulo zmiešame ich farby pri 100 % krytí.
        if (isRings) {
          let sIdx = segCount - 1;
          for (let s = 0; s < segCount; s++) {
            if (uRad <= segments[s].t1) { sIdx = s; break; }
          }
          seg = segments[sIdx];
          const halfAA = aa * 0.55;
          if (sIdx > 0) {
            const dPrev = (uRad - seg.t0) * radiusPx;
            if (dPrev < halfAA) {
              blendSeg = segments[sIdx - 1];
              blendW = 0.5 * (1 - dPrev / halfAA);
            }
          }
          if (!blendSeg && sIdx < segCount - 1) {
            const dNext = (seg.t1 - uRad) * radiusPx;
            if (dNext < halfAA) {
              blendSeg = segments[sIdx + 1];
              blendW = 0.5 * (1 - dNext / halfAA);
            }
          }
        } else {
          if (r < 1.5) {
            seg = segments[segCount >> 1];
          } else {
            let sIdx = segCount - 1;
            for (let s = 0; s < segCount; s++) {
              if (tAng <= segments[s].t1) { sIdx = s; break; }
            }
            seg = segments[sIdx];
            const halfAA = aa * 0.55;
            const scalePx = r * fovRad;
            if (sIdx > 0) {
              const dPrev = (tAng - seg.t0) * scalePx;
              if (dPrev < halfAA) {
                blendSeg = segments[sIdx - 1];
                blendW = 0.5 * (1 - dPrev / halfAA);
              }
            }
            if (!blendSeg && sIdx < segCount - 1) {
              const dNext = (seg.t1 - tAng) * scalePx;
              if (dNext < halfAA) {
                blendSeg = segments[sIdx + 1];
                blendW = 0.5 * (1 - dNext / halfAA);
              }
            }
          }
        }
      } else if (isRings) {
        // S MEDZERAMI (Kružnice): ohraničená tolerancia, aby segment nikdy neukradol pixel susedovi
        const tol = aa * invRad;
        for (let s = 0; s < segCount; s++) {
          const cand = segments[s];
          const gL = s > 0 ? Math.min(tol, (cand.t0 - segments[s - 1].t1) * 0.5) : tol;
          const gR = s < segCount - 1 ? Math.min(tol, (segments[s + 1].t0 - cand.t1) * 0.5) : tol;
          if (uRad >= cand.t0 - gL && uRad <= cand.t1 + gR) {
            seg = cand;
            const dIn = s === 0 ? 999 : (uRad - cand.t0) * radiusPx;
            const dOut = s === segCount - 1 ? 999 : (cand.t1 - uRad) * radiusPx;
            mask = aPerimeter * smoothstep(-aa, aa, Math.min(dIn, dOut));
            break;
          }
        }
        if (!seg) continue;
      } else {
        // S MEDZERAMI (Lúče): presný AA s ochranou proti kradnutiu pixelov susedovi
        if (r < 1.5) {
          seg = segments[segCount >> 1];
        } else {
          const scalePx = r * fovRad;
          const tolAng = aa / Math.max(1e-5, scalePx);
          for (let s = 0; s < segCount; s++) {
            const cand = segments[s];
            const gL = s > 0 ? Math.min(tolAng, (cand.t0 - segments[s - 1].t1) * 0.5) : tolAng;
            const gR = s < segCount - 1 ? Math.min(tolAng, (segments[s + 1].t0 - cand.t1) * 0.5) : tolAng;
            if (tAng >= cand.t0 - gL && tAng <= cand.t1 + gR) {
              seg = cand;
              const dIn = s === 0 ? 999 : (tAng - cand.t0) * scalePx;
              const dOut = s === segCount - 1 ? 999 : (cand.t1 - tAng) * scalePx;
              mask = aPerimeter * smoothstep(-aa, aa, Math.min(dIn, dOut));
              break;
            }
          }
          if (!seg) continue;
        }
      }

      if (mask < 0.004) continue;

      evalOpticSegmentSample(seg, ctxObj, px, py, dx, dy, r, uRad, isRings, colA, colorBlend, rgba0, rgba1, sampleA);
      let outR = sampleA[0];
      let outG = sampleA[1];
      let outB = sampleA[2];
      let outA = sampleA[3];

      if (blendSeg && blendW > 0.005) {
        evalOpticSegmentSample(blendSeg, ctxObj, px, py, dx, dy, r, uRad, isRings, colA, colorBlend, rgba0, rgba1, sampleB);
        outR = lerp(outR, sampleB[0], blendW);
        outG = lerp(outG, sampleB[1], blendW);
        outB = lerp(outB, sampleB[2], blendW);
        outA = lerp(outA, sampleB[3], blendW);
      }

      const j = (rowOff + ix) * 4;
      outData[j]     = clamp(Math.round(outR), 0, 255);
      outData[j + 1] = clamp(Math.round(outG), 0, 255);
      outData[j + 2] = clamp(Math.round(outB), 0, 255);
      outData[j + 3] = clamp(Math.round(outA * mask * 255), 0, 255);
    }
  }
}

/** Rýchly synchrónny render pre náhľad 60fps */
export function renderOpticLayerToCanvas(layer, underlayCanvas, W, H, scaleF, reuseCanvas = null) {
  const outCanvas = reuseCanvas || document.createElement('canvas');
  if (outCanvas.width !== W || outCanvas.height !== H) {
    outCanvas.width = W;
    outCanvas.height = H;
  }
  const ctx = outCanvas.getContext('2d');
  const ctxObj = prepareOpticRenderContext(layer, underlayCanvas, W, H, scaleF);
  const imgData = ctx.createImageData(W, H);

  if (ctxObj.coneBox.y1 >= ctxObj.coneBox.y0 && ctxObj.coneBox.x1 >= ctxObj.coneBox.x0) {
    renderOpticRowBand(ctxObj, imgData.data, W, ctxObj.coneBox.y0, ctxObj.coneBox.y1);
  }
  ctx.putImageData(imgData, 0, 0);
  return { canvas: outCanvas, geom: ctxObj.geom };
}

/** Chunkovaný asynchrónny render pre plný ISO B1 export (150–300 DPI) */
export function renderOpticLayerAsync(layer, underlayCanvas, W, H, scaleF, { onProgress = null, isCancelled = null } = {}) {
  return new Promise((resolve, reject) => {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = W;
    outCanvas.height = H;
    const ctx = outCanvas.getContext('2d');

    if (onProgress) onProgress(8);
    const ctxObj = prepareOpticRenderContext(layer, underlayCanvas, W, H, scaleF);
    const imgData = ctx.createImageData(W, H);

    const yStart = ctxObj.coneBox.y0;
    const yEnd = ctxObj.coneBox.y1;
    if (yEnd < yStart || ctxObj.coneBox.x1 < ctxObj.coneBox.x0) {
      ctx.putImageData(imgData, 0, 0);
      if (onProgress) onProgress(100);
      resolve(outCanvas);
      return;
    }

    let yCur = yStart;
    const totalRows = Math.max(1, yEnd - yStart + 1);
    const bandRows = Math.max(32, Math.round(140000 / Math.max(1, ctxObj.coneBox.x1 - ctxObj.coneBox.x0 + 1)));

    function step() {
      if (isCancelled && isCancelled()) {
        outCanvas.width = 0; outCanvas.height = 0;
        reject(new Error('CANCELLED'));
        return;
      }
      const t0 = performance.now();
      while (yCur <= yEnd && performance.now() - t0 < 22) {
        const yNext = Math.min(yEnd, yCur + bandRows - 1);
        renderOpticRowBand(ctxObj, imgData.data, W, yCur, yNext);
        yCur = yNext + 1;
      }
      if (onProgress) {
        const done = Math.min(totalRows, yCur - yStart);
        onProgress(12 + Math.round((done / totalRows) * 86));
      }
      if (yCur <= yEnd) {
        requestAnimationFrame(step);
      } else {
        ctx.putImageData(imgData, 0, 0);
        if (onProgress) onProgress(100);
        resolve(outCanvas);
      }
    }
    requestAnimationFrame(step);
  });
}

/**
 * Interaktívny zameriavač Optického kužeľa (len v náhľade, nikdy v exporte):
 * zobrazí obrys kužeľa, uchopiteľný bod OKO a bod SMER pre ovládanie myšou.
 */
export function drawOpticReticle(ctx, W, H, params, isPlaceMode = false) {
  const geom = resolveOpticGeometry(W, H, params);
  const { ex, ey, aimRad, halfFov, radiusPx, aimX, aimY } = geom;
  const unit = Math.min(W, H) / 848;

  ctx.save();

  // Jemný technický obrys kužeľa + stredová os pohľadu
  ctx.strokeStyle = isPlaceMode ? 'rgba(251, 146, 60, 0.92)' : 'rgba(249, 115, 22, 0.55)';
  ctx.lineWidth = Math.max(1, 1.15 * unit);
  ctx.setLineDash([5 * unit, 4 * unit]);

  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.arc(ex, ey, radiusPx, aimRad - halfFov, aimRad + halfFov);
  ctx.closePath();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(ex, ey);
  ctx.lineTo(aimX, aimY);
  ctx.stroke();
  ctx.setLineDash([]);

  // 1. Rukoväť OKO (vrchol kužeľa)
  const rEye = 9.5 * unit;
  ctx.fillStyle = 'rgba(15, 16, 20, 0.72)';
  ctx.beginPath();
  ctx.arc(ex, ey, rEye, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#f97316';
  ctx.lineWidth = Math.max(1.4, 1.8 * unit);
  ctx.stroke();

  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.arc(ex, ey, 3.0 * unit, 0, Math.PI * 2);
  ctx.fill();

  // 2. Rukoväť SMER (otočenie pohľadu)
  const rAim = 7.5 * unit;
  ctx.fillStyle = 'rgba(15, 16, 20, 0.75)';
  ctx.beginPath();
  ctx.arc(aimX, aimY, rAim, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = Math.max(1.3, 1.6 * unit);
  ctx.stroke();

  // Popisky OKO / SMER
  ctx.font = `600 ${Math.round(9.5 * unit)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = 'rgba(249, 115, 22, 0.96)';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillText(isPlaceMode ? 'OKO · KLIKNI & ŤAHAJ SMER' : 'OKO', ex + rEye + 4 * unit, ey - 3 * unit);
  ctx.fillText('SMER', aimX + rAim + 4 * unit, aimY - 2 * unit);

  ctx.restore();
}

export const opticLayerPlugin = {
  id: 'optic',
  name: 'Optický kužeľ (Deformácia & Lúče)',
  description: 'Magnetické pritiahnutie podkladu k oku, progresívne rozmazanie & farebné lúče',
  order: 37,
  params: [],
  renderToCanvas: renderOpticLayerToCanvas,
  renderAsync: renderOpticLayerAsync
};

export function register(registry) {
  registry.registerLayerType(opticLayerPlugin);
}
