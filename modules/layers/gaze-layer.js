/* ==========================================================================
 * ŠTRBINA // GPX v2.13.2 — Modul: Zorný kužeľ (Target Fixation / Forward Gaze)
 *
 * V každom vzorkovanom bode GPX trasy P_i vykresľuje zorný kužeľ smerujúci:
 *  - k pevnému cieľovému bodu T (Harbor Gaze),
 *  - priamo po trase v smere jazdy (Forward Gaze s voliteľným výhľadom dopredu),
 *  - alebo plynulo medzi trasou a cieľom T (Hybrid).
 *
 * Riadenie uhla otvorenia α:
 *  - Brzdenie & nájazd do zákruty zužujú kužeľ (sústredenie na apex zákruty),
 *  - čisté brzdenie Δv, tunelové videnie podľa rýchlosti alebo pomalé úseky.
 *
 * Okraje kužeľa:
 *  - Mierkovo nezávislé 18-vrstvové cos² bočné rozmazanie (edgeSoftness 0–100 %)
 *    pre dokonale mäkké, atmosférické zorné pole až do ISO B1 (150–300 DPI).
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, hexToRgb, wrapAngleDiff,
  sampleColorStops, getPointMetricNorm, posterCrispGrain
} from '../../core/utils.js?v=2.13';

/** Predvolené parametre modulu Zorný kužeľ */
export function getDefaultGazeParams() {
  return {
    directionMode: 'target',         // 'target' | 'track-forward' | 'hybrid'
    lookAhead: 6,                    // 0..30 (počet bodov výhľadu dopredu po trase)
    targetPullCurve: 1.8,            // 0.5..4.0 (krivka príťahu smeru a sústredenia k cieľu T)
    targetAnchor: 'track-end',       // 'track-end' | 'lowest-point' | 'canvas-center'
    targetOffsetX: 0,                // -100..100 (% šírky plátna)
    targetOffsetY: 0,                // -100..100 (% výšky plátna)
    apexMode: 'rider-to-target',     // 'rider-to-target' | 'target-to-rider'
    angleDriver: 'braking-narrow',   // 'braking-narrow' | 'braking-pure' | 'speed-tunnel' | 'slow-narrow'
    minAngle: 6,                     // 2..45 (° zúžené sústredenie)
    maxAngle: 72,                    // 15..140 (° široké periférne videnie)
    angleCurve: 1.2,                 // 0.4..3.0 (strmosť zúženia)
    rayReach: 100,                   // 10..180 (% dĺžky/dosahu lúča)
    sampleStep: 4,                   // 1..30 (krok vzorkovania bodov GPX)
    edgeSoftness: 75,                // 0..100 (% bočného rozmazania okrajov kužeľa)
    wedgeOpacity: 16,                // 2..65 (% krytia jedného lúča)
    falloff: 1.8,                    // 0.4..4.0 (mocnina úbytku krytia pozdĺž osi)
    wedgeBlend: 'screen',            // 'source-over' | 'screen' | 'lighter' | 'multiply'
    textureMode: 'clean',            // 'clean' | 'hatch' | 'slit-wedge' | 'toner-grain'
    textureStrength: 55,             // 0..100 (% intenzity šrafovania / slit-wedge / zrna)
    hairlineStrength: 0,             // 0..100 (% krytia obrysových lúčov; 0 = čisto mäkký okraj)
    hairlineWidth: 0.75,             // 0.25..3.0 (hrúbka obrysovej linky v ref. px)
    showCenterAxis: false,           // Vodiaca os kužeľa
    gazeColorMetric: 'decel'         // 'decel' | 'speed' | 'ele' | 'grade' | 'hr' | 'mono'
  };
}

/** Vráti referenčný kotviaci bod (pred pripočítaním X/Y offsetu) */
export function getGazeAnchorPoint(points, W, H, anchorMode = 'track-end') {
  if (!points || points.length === 0 || anchorMode === 'canvas-center') {
    return { x: W * 0.5, y: H * 0.5 };
  }
  if (anchorMode === 'lowest-point') {
    let best = points[0];
    for (let i = 1; i < points.length; i++) {
      if (points[i].eleSmooth < best.eleSmooth) best = points[i];
    }
    return { x: best.cx, y: best.cy };
  }
  const last = points[points.length - 1];
  return { x: last.cx, y: last.cy };
}

/** Vypočíta finálnu pozíciu cieľového bodu T v pixeloch plátna (W, H) */
export function resolveGazeTarget(points, W, H, gazeParams) {
  const gp = gazeParams || {};
  const anchor = getGazeAnchorPoint(points, W, H, gp.targetAnchor || 'track-end');
  const ox = ((gp.targetOffsetX ?? 0) / 100) * W;
  const oy = ((gp.targetOffsetY ?? 0) / 100) * H;
  return {
    x: anchor.x + ox,
    y: anchor.y + oy,
    anchorX: anchor.x,
    anchorY: anchor.y
  };
}

/** Prepočíta kliknutie/ťahanie na plátne (cx, cy) späť na targetOffsetX/Y (%) */
export function canvasPointToTargetOffset(points, W, H, gazeParams, cx, cy) {
  const anchor = getGazeAnchorPoint(points, W, H, gazeParams?.targetAnchor || 'track-end');
  return {
    targetOffsetX: Math.round(clamp(((cx - anchor.x) / Math.max(1, W)) * 100, -100, 100) * 10) / 10,
    targetOffsetY: Math.round(clamp(((cy - anchor.y) / Math.max(1, H)) * 100, -100, 100) * 10) / 10
  };
}

/** Vráti true, ak aktuálna kombinácia režimu smeru alebo uhla používa cieľový bod T */
export function isGazeTargetUsed(gp) {
  const dirMode = gp?.directionMode || 'target';
  const driver = gp?.angleDriver || 'braking-narrow';
  return dirMode !== 'track-forward' || driver === 'proximity-brake' || driver === 'proximity-pure';
}

/** Vypočíta maximálnu euklidovskú vzdialenosť bodov trasy od cieľa T (v px plátna) */
export function computeGazeMaxTargetDist(points, target) {
  if (!points || points.length === 0 || !target) return 1;
  let maxD = 1;
  for (let i = 0; i < points.length; i++) {
    const d = Math.hypot(target.x - points[i].cx, target.y - points[i].cy);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

/** Normalizovaná blízkosť bodu `pt` k cieľu T: p ∈ [0..1] (0 = najďalej, 1 = priamo v cieli T) */
export function computeGazeProximityAtPoint(points, pt, target, cachedMaxDist = 0) {
  if (!pt || !target) return 0;
  const maxD = cachedMaxDist > 0 ? cachedMaxDist : computeGazeMaxTargetDist(points, target);
  const d = Math.hypot(target.x - pt.cx, target.y - pt.cy);
  return clamp(1 - d / Math.max(1, maxD), 0, 1);
}

/** Vypočíta uhol otvorenia kužeľa α (°) pre bod `pt` podľa zvoleného `angleDriver` a blízkosti `proximity` */
export function computeGazeAngleDeg(pt, gp, proximity = 0) {
  const minA = clamp(gp.minAngle ?? 6, 1, 140);
  const maxA = Math.max(minA, clamp(gp.maxAngle ?? 72, 2, 150));
  const curve = clamp(gp.angleCurve ?? 1.2, 0.35, 3.0);
  const pullCurve = clamp(gp.targetPullCurve ?? 1.8, 0.4, 4.5);
  const driver = gp.angleDriver || 'braking-narrow';

  // focus ∈ [0..1]: 1 = maximálne sústredenie (úzky kužeľ = minA), 0 = uvoľnené periférne videnie (maxA)
  let focus = 0;
  if (driver === 'proximity-brake') {
    // Blízkosť k cieľu T postupne sťahuje strop uhla, zatiaľ čo brzdenie & zákruty ho zužujú lokálne
    const proxFocus = Math.pow(clamp(proximity, 0, 1), pullCurve);
    const brake = clamp(pt?.nDecel ?? 0, 0, 1);
    const corner = clamp(pt?.nCurv ?? 0, 0, 1);
    const brakeFocus = clamp(Math.max(brake, corner * 0.5), 0, 1);
    focus = clamp(1 - (1 - proxFocus) * (1 - brakeFocus), 0, 1);
  } else if (driver === 'proximity-pure') {
    // Čisté sústredenie výhradne podľa reálnej vzdialenosti k cieľu T
    focus = Math.pow(clamp(proximity, 0, 1), pullCurve);
  } else if (driver === 'braking-narrow') {
    // Brzdenie Δv + nájazd do ostrých zákrut sťahujú pohľad na apex zákruty
    const brake = clamp(pt?.nDecel ?? 0, 0, 1);
    const corner = clamp(pt?.nCurv ?? 0, 0, 1);
    focus = clamp(Math.max(brake, corner * 0.5), 0, 1);
  } else if (driver === 'braking-pure') {
    focus = clamp(pt?.nDecel ?? 0, 0, 1);
  } else if (driver === 'slow-narrow') {
    focus = clamp(1 - (pt?.nSpeed ?? 0.5), 0, 1);
  } else {
    // 'speed-tunnel': klasické tunelové videnie pri vysokej rýchlosti
    focus = clamp(pt?.nSpeed ?? 0.5, 0, 1);
  }

  const tWide = Math.pow(clamp(1 - focus, 0, 1), curve);
  return lerp(minA, maxA, tWide);
}

/** Vypočíta smerový vektor, dĺžku lúča a blízkosť k cieľu T pre bod `points[ptIdx]` */
function computeGazeRayGeometry(points, ptIdx, target, maxTargetDist, W, H, scaleF, gp) {
  const pt = points[ptIdx];
  const mode = gp.directionMode || 'target';
  const reachFrac = clamp((gp.rayReach ?? 100) / 100, 0.05, 2.2);
  const pullCurve = clamp(gp.targetPullCurve ?? 1.8, 0.4, 4.5);

  // Reálna euklidovská blízkosť k cieľu T: 0 (najďalej) -> 1 (v cieli T)
  const dxT = target.x - pt.cx;
  const dyT = target.y - pt.cy;
  const distT = Math.hypot(dxT, dyT);
  const proximity = clamp(1 - distT / Math.max(1, maxTargetDist), 0, 1);
  const wT = Math.pow(proximity, pullCurve);

  // A) Smer priamo po trase (dotyčnica alebo výhľad dopredu po krivke o `lookAhead` bodov)
  let fwdUx = pt.rtx ?? Math.cos(pt.ang || 0);
  let fwdUy = pt.rty ?? Math.sin(pt.ang || 0);
  const lookAhead = Math.max(0, Math.round(gp.lookAhead ?? 6));
  if (lookAhead > 0 && ptIdx < points.length - 1) {
    const aheadPt = points[Math.min(points.length - 1, ptIdx + lookAhead)];
    const adx = aheadPt.cx - pt.cx;
    const ady = aheadPt.cy - pt.cy;
    const alen = Math.hypot(adx, ady);
    if (alen > 1.5 * scaleF) {
      fwdUx = adx / alen;
      fwdUy = ady / alen;
    }
  }
  const fLen = Math.hypot(fwdUx, fwdUy) || 1;
  fwdUx /= fLen;
  fwdUy /= fLen;

  // Referenčná dĺžka pre jazdný smer (rýchlejšie úseky vrhajú dlhší pohľad dopredu)
  const fwdDist = Math.min(W, H) * 0.42 * (0.52 + (pt.nSpeed ?? 0.5) * 0.72);

  if (mode === 'track-forward') {
    return {
      ax: pt.cx,
      ay: pt.cy,
      ux: fwdUx,
      uy: fwdUy,
      L: fwdDist * reachFrac,
      isTargetApex: false,
      proximity,
      targetPullWeight: wT
    };
  }

  // B) Smer k cieľu T
  if (distT < 2.5 * scaleF) return null;
  const tgtUx = dxT / distT;
  const tgtUy = dyT / distT;

  if (mode === 'hybrid') {
    // Nelineárny príťah po najkratšom uhlovom oblúku (žiadne sekanie ani kolaps pri 180° vracačkách!)
    const fwdAng = Math.atan2(fwdUy, fwdUx);
    const tgtAng = Math.atan2(tgtUy, tgtUx);
    const finalAng = fwdAng + wrapAngleDiff(tgtAng - fwdAng) * wT;
    const L = lerp(fwdDist, distT, wT) * reachFrac;
    return {
      ax: pt.cx,
      ay: pt.cy,
      ux: Math.cos(finalAng),
      uy: Math.sin(finalAng),
      L,
      isTargetApex: false,
      proximity,
      targetPullWeight: wT
    };
  }

  // C) Čistý režim 'target' (Harbor Gaze) vrátane voľby špičky u jazdca alebo v cieli T
  const L = distT * reachFrac;
  if (gp.apexMode === 'target-to-rider') {
    return {
      ax: target.x,
      ay: target.y,
      ux: -tgtUx,
      uy: -tgtUy,
      L,
      isTargetApex: true,
      proximity,
      targetPullWeight: wT
    };
  }
  return {
    ax: pt.cx,
    ay: pt.cy,
    ux: tgtUx,
    uy: tgtUy,
    L,
    isTargetApex: false,
    proximity,
    targetPullWeight: wT
  };
}

function resolvePaletteStops(layerParams) {
  const palKey = layerParams?.palette || 'swiss';
  if (palKey === 'custom' && layerParams?.customColors) {
    const c = layerParams.customColors;
    return [
      hexToRgb(c.c0 || '#18181b'),
      hexToRgb(c.c1 || '#be123c'),
      hexToRgb(c.c2 || '#f97316'),
      hexToRgb(c.c3 || '#facc15')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

/** Vytvorí zoznam indexov bodov trasy pre zadaný krok vzorkovania a priebeh (0..1) */
export function buildGazeSampleIndices(points, sampleStep, progressFrac = 1.0) {
  const n = points ? points.length : 0;
  if (n < 2) return [];
  const step = Math.max(1, Math.round(sampleStep || 4));
  const maxIdx = Math.min(n - 1, Math.floor(clamp(progressFrac, 0, 1) * (n - 1)));
  if (maxIdx < 1) return [];

  const indices = [];
  for (let i = 0; i <= maxIdx; i += step) {
    indices.push(i);
  }
  if (indices[indices.length - 1] !== maxIdx && maxIdx > 0) {
    indices.push(maxIdx);
  }
  return indices;
}

/** Predpočíta 18-vrstvový cos² profil pre dokonale mäkké bočné rozmazanie okrajov */
function buildFeatherProfile(edgeSoftnessPct, baseAlpha, blendMode) {
  const soft = clamp((edgeSoftnessPct ?? 75) / 100, 0, 1);
  if (soft <= 0.02) {
    return {
      layers: [1.0],
      perLayerAlpha: baseAlpha,
      outerExpand: 1.0
    };
  }

  const M = Math.round(lerp(8, 18, soft));
  const uCore = 1 - soft;
  const outerExpand = 1 + 0.45 * soft;
  const layers = new Array(M);
  for (let m = 0; m < M; m++) {
    const h = (m + 0.5) / M;
    const t = (2 / Math.PI) * Math.acos(Math.sqrt(h));
    layers[m] = uCore + (1 - uCore) * t;
  }

  const perLayerAlpha = (blendMode === 'lighter')
    ? (baseAlpha / M)
    : (1 - Math.pow(Math.max(0.0001, 1 - baseAlpha), 1 / M));

  return { layers, perLayerAlpha, outerExpand };
}

/** Predpočíta 17-úrovňovú tabuľku bočného rozmazania pre plynulé optické zaostrenie pri cieli T */
function buildFeatherCache(edgeSoftnessPct, baseAlpha, blendMode, enableProximityFocus) {
  const baseSoft = clamp(edgeSoftnessPct ?? 75, 0, 100);
  if (!enableProximityFocus || baseSoft <= 2) {
    const single = buildFeatherProfile(baseSoft, baseAlpha, blendMode);
    return { getForPull: () => single };
  }
  const steps = 16;
  const lut = new Array(steps + 1);
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // Blízko pri cieli T jemne zaostrí okraje (až na 35 % východiskového rozmazania)
    const soft = baseSoft * lerp(1.0, 0.35, t * t);
    lut[i] = buildFeatherProfile(soft, baseAlpha, blendMode);
  }
  return {
    getForPull: (wT) => lut[Math.round(clamp(wT, 0, 1) * steps)]
  };
}

/**
 * Vykreslí jeden zorný kužeľ pre bod `points[ptIdx]`.
 * Podporuje smer na cieľ T, priamo po trase aj nelineárny príťah k cieľu T,
 * 18-vrstvové bočné rozmazanie okrajov s optickým zaostrením pri cieli,
 * Slit-Wedge rez podkladu, šrafovanie aj voliteľné hairline obrysy.
 */
function drawSingleWedge(ctx, points, ptIdx, target, maxTargetDist, W, H, gp, stops, enabledStops, scaleF, featherCache, underlayCanvas, sliceCvs, sliceCtx) {
  const geom = computeGazeRayGeometry(points, ptIdx, target, maxTargetDist, W, H, scaleF, gp);
  if (!geom || geom.L < 2.5 * scaleF) return;

  const pt = points[ptIdx];
  const { ax, ay, ux, uy, L, isTargetApex, proximity, targetPullWeight } = geom;
  const nx = -uy;
  const ny = ux;
  const feather = featherCache.getForPull(targetPullWeight);

  const alphaDeg = computeGazeAngleDeg(pt, gp, proximity);
  const halfRadNominal = (clamp(alphaDeg, 1, 152) * Math.PI) / 360;
  // Mierne rozšírenie vonkajšej obálky pri mäkkom okraji zachová vizuálnu polovičnú šírku (FWHM)
  const halfRadOuter = Math.min(Math.PI * 0.46, halfRadNominal * feather.outerExpand);
  const halfBaseNominal = L * Math.tan(halfRadNominal);
  const halfBaseOuter = L * Math.tan(halfRadOuter);

  const bx = ax + ux * L;
  const by = ay + uy * L;

  // Farba z GPX metriky (brzdné zóny Δv, rýchlosť, výška, sklon, tep alebo mono)
  const cMetric = gp.gazeColorMetric || 'decel';
  const isMono = cMetric === 'mono';
  const mNorm = isMono ? 0 : getPointMetricNorm(pt, cMetric);
  const rgb = sampleColorStops(stops, enabledStops, mNorm, isMono);
  const r = rgb[0], g = rgb[1], b = rgb[2];

  const baseAlpha = clamp((gp.wedgeOpacity ?? 16) / 100, 0.01, 0.95);
  const falloff = clamp(gp.falloff ?? 1.8, 0.35, 4.5);
  const texMode = gp.textureMode || 'clean';
  const texStr = clamp((gp.textureStrength ?? 55) / 100, 0, 1);

  // Normalizovaný axiálny gradient (alfa 1 -> 0); finálne krytie vrstiev riadi ctx.globalAlpha
  let gx0, gy0, gx1, gy1;
  if (isTargetApex) {
    gx0 = bx; gy0 = by;
    gx1 = ax; gy1 = ay;
  } else {
    gx0 = ax; gy0 = ay;
    gx1 = bx; gy1 = by;
  }

  const normGrad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
  const stopsT = [0, 0.22, 0.5, 0.78, 1.0];
  for (const st of stopsT) {
    let aVal = Math.pow(1 - st, falloff);
    if (isTargetApex && st > 0.85) {
      aVal *= lerp(1, 0.15, (st - 0.85) / 0.15);
    }
    normGrad.addColorStop(st, `rgba(${r},${g},${b},${aVal.toFixed(4)})`);
  }

  ctx.save();

  // 1. Slit-Wedge: prenesenie a axiálne natiahnutie pixelov podkladu s mäkkým okrajom
  if (texMode === 'slit-wedge' && underlayCanvas && sliceCvs && sliceCtx && texStr > 0.02) {
    const sampleWidth = Math.max(12 * scaleF, Math.min(halfBaseOuter * 1.35, Math.max(underlayCanvas.width, underlayCanvas.height) * 0.45));
    const sampleDepth = Math.max(3 * scaleF, 8 * scaleF);
    const sw = sliceCvs.width;
    const sh = sliceCvs.height;
    const angRay = Math.atan2(uy, ux);

    sliceCtx.clearRect(0, 0, sw, sh);
    sliceCtx.save();
    sliceCtx.translate(sw * 0.5, sh * 0.5);
    sliceCtx.scale(sw / sampleDepth, sh / Math.max(4, sampleWidth * 2));
    sliceCtx.rotate(-angRay);
    sliceCtx.translate(-pt.cx, -pt.cy);
    sliceCtx.drawImage(underlayCanvas, 0, 0);
    sliceCtx.restore();

    const slitPasses = feather.layers.length > 1 ? 5 : 1;
    const slitTotalA = clamp(baseAlpha * (0.85 + texStr * 2.1), 0.04, 0.92);
    const slitPerA = slitPasses > 1 ? (1 - Math.pow(1 - slitTotalA, 1 / slitPasses)) : slitTotalA;

    for (let sp = 0; sp < slitPasses; sp++) {
      const uFrac = slitPasses > 1
        ? feather.layers[Math.min(feather.layers.length - 1, Math.floor((sp / slitPasses) * feather.layers.length))]
        : 1.0;
      const hb = halfBaseOuter * uFrac;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(bx + nx * hb, by + ny * hb);
      ctx.lineTo(bx - nx * hb, by - ny * hb);
      ctx.closePath();
      ctx.clip();

      ctx.globalAlpha = slitPerA;
      ctx.translate(ax, ay);
      ctx.rotate(angRay);
      ctx.drawImage(sliceCvs, 0, -hb, L, hb * 2);
      ctx.restore();
    }
  }

  // 2. Hlavná axiálna výplň kužeľa s 18-vrstvovým bočným rozmazaním okrajov (bez ostrej hrany!)
  ctx.fillStyle = normGrad;
  ctx.globalAlpha = feather.perLayerAlpha;
  const fLayers = feather.layers;
  for (let m = 0; m < fLayers.length; m++) {
    const hb = halfBaseOuter * fLayers[m];
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx + nx * hb, by + ny * hb);
    ctx.lineTo(bx - nx * hb, by - ny * hb);
    ctx.closePath();
    ctx.fill();
  }
  ctx.globalAlpha = 1.0;

  // 3. Vnútorné architektonické šrafovanie vnútri klinu
  if (texMode === 'hatch' && texStr > 0.02) {
    ctx.save();
    const hbClip = halfBaseNominal;
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx + nx * hbClip, by + ny * hbClip);
    ctx.lineTo(bx - nx * hbClip, by - ny * hbClip);
    ctx.closePath();
    ctx.clip();

    const spacing = Math.max(2.5 * scaleF, lerp(18, 4.2, texStr) * scaleF);
    const count = Math.min(180, Math.floor(L / spacing));
    ctx.lineWidth = Math.max(0.5, 0.65 * scaleF);
    ctx.strokeStyle = normGrad;
    ctx.globalAlpha = clamp(baseAlpha * (0.9 + texStr * 1.4), 0.03, 0.85);

    ctx.beginPath();
    for (let h = 1; h <= count; h++) {
      const dH = h * spacing;
      const frac = dH / Math.max(1, L);
      const wH = hbClip * frac;
      const hx = ax + ux * dH;
      const hy = ay + uy * dH;
      ctx.moveTo(hx + nx * wH, hy + ny * wH);
      ctx.lineTo(hx - nx * wH, hy - ny * wH);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Voliteľné obrysové hairline lúče (pri 0 % vypnuté, aby zostal čisto mäkký okraj)
  const hairStr = clamp((gp.hairlineStrength ?? 0) / 100, 0, 1);
  if (hairStr > 0.01) {
    const bLx = bx + nx * halfBaseNominal;
    const bLy = by + ny * halfBaseNominal;
    const bRx = bx - nx * halfBaseNominal;
    const bRy = by - ny * halfBaseNominal;

    ctx.strokeStyle = normGrad;
    ctx.globalAlpha = clamp(hairStr * 0.88, 0.02, 0.95);
    ctx.lineWidth = Math.max(0.4, (gp.hairlineWidth ?? 0.75) * scaleF);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bLx, bLy);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bRx, bRy);
    ctx.stroke();
  }

  // 5. Voliteľná vodiaca os lúča
  if (gp.showCenterAxis) {
    ctx.strokeStyle = normGrad;
    ctx.globalAlpha = clamp(Math.max(0.18, hairStr * 0.5), 0.1, 0.65);
    ctx.lineWidth = Math.max(0.35, 0.45 * scaleF);
    ctx.setLineDash([3 * scaleF, 4 * scaleF]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.restore();
}

/** Aplikuje mierkovo nezávislé tonerové mikrozrno iba tam, kde je pigment zorných kužeľov */
function applyTonerGrainToCanvas(ctx, W, H, scaleF, strength) {
  if (strength <= 0.02) return;
  const imgData = ctx.getImageData(0, 0, W, H);
  const data = imgData.data;
  const invScaleF = 1 / Math.max(0.25, scaleF);
  const amp = strength * 0.68;

  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 4;
    for (let x = 0; x < W; x++) {
      const j = rowOff + x * 4;
      const a = data[j + 3];
      if (a < 3) continue;
      const g = posterCrispGrain(x, y, invScaleF);
      const modA = clamp(1 + g * amp * 1.45, 0.15, 1.35);
      data[j + 3] = clamp(Math.round(a * modA), 0, 255);
      const lum = g * strength * 22;
      data[j]     = clamp(Math.round(data[j] + lum), 0, 255);
      data[j + 1] = clamp(Math.round(data[j + 1] + lum), 0, 255);
      data[j + 2] = clamp(Math.round(data[j + 2] + lum), 0, 255);
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Synchrónny render vrstvy Zorný kužeľ na plátno (W × H).
 */
export function renderGazeLayerToCanvas(layer, points, W, H, scaleF, {
  progressFrac = 1.0,
  underlayCanvas = null,
  reuseCanvas = null
} = {}) {
  const cvs = reuseCanvas || document.createElement('canvas');
  if (cvs.width !== W || cvs.height !== H) {
    cvs.width = W;
    cvs.height = H;
  }
  const ctx = cvs.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, W, H);

  if (!points || points.length < 2) {
    return { canvas: cvs, target: { x: W * 0.5, y: H * 0.5 }, drawnCount: 0, lastPoint: null };
  }

  const p = layer.params || {};
  const gp = { ...getDefaultGazeParams(), ...(p.gazeParams || {}) };
  const target = resolveGazeTarget(points, W, H, gp);
  const maxTargetDist = computeGazeMaxTargetDist(points, target);
  const stops = resolvePaletteStops(p);
  const enabledStops = p.enabledStops || [true, true, true, true];
  const indices = buildGazeSampleIndices(points, gp.sampleStep, progressFrac);
  const baseAlpha = clamp((gp.wedgeOpacity ?? 16) / 100, 0.01, 0.95);
  const blend = gp.wedgeBlend || 'screen';
  const proxFocus = (gp.directionMode === 'hybrid' || gp.angleDriver === 'proximity-brake' || gp.angleDriver === 'proximity-pure');
  const featherCache = buildFeatherCache(gp.edgeSoftness, baseAlpha, blend, proxFocus);

  let sliceCvs = null;
  let sliceCtx = null;
  if (gp.textureMode === 'slit-wedge' && underlayCanvas) {
    sliceCvs = document.createElement('canvas');
    sliceCvs.width = 12;
    sliceCvs.height = 192;
    sliceCtx = sliceCvs.getContext('2d');
  }

  ctx.save();
  ctx.globalCompositeOperation = blend;
  for (let k = 0; k < indices.length; k++) {
    drawSingleWedge(ctx, points, indices[k], target, maxTargetDist, W, H, gp, stops, enabledStops, scaleF, featherCache, underlayCanvas, sliceCvs, sliceCtx);
  }
  ctx.restore();

  if (gp.textureMode === 'toner-grain' && (gp.textureStrength ?? 55) > 2) {
    applyTonerGrainToCanvas(ctx, W, H, scaleF, clamp((gp.textureStrength ?? 55) / 100, 0, 1));
  }

  const lastPt = indices.length > 0 ? points[indices[indices.length - 1]] : points[0];
  return { canvas: cvs, target, drawnCount: indices.length, lastPoint: lastPt };
}

/**
 * Chunkovaný asynchrónny render pre plný ISO B1 export (150–300 DPI) bez zasekávania UI.
 */
export function renderGazeLayerAsync(layer, points, W, H, scaleF, {
  progressFrac = 1.0,
  underlayCanvas = null,
  onProgress = null,
  isCancelled = null
} = {}) {
  return new Promise((resolve, reject) => {
    const cvs = document.createElement('canvas');
    cvs.width = W;
    cvs.height = H;
    const ctx = cvs.getContext('2d', { willReadFrequently: true });

    if (!points || points.length < 2) {
      resolve(cvs);
      return;
    }

    const p = layer.params || {};
    const gp = { ...getDefaultGazeParams(), ...(p.gazeParams || {}) };
    const target = resolveGazeTarget(points, W, H, gp);
    const maxTargetDist = computeGazeMaxTargetDist(points, target);
    const stops = resolvePaletteStops(p);
    const enabledStops = p.enabledStops || [true, true, true, true];
    const indices = buildGazeSampleIndices(points, gp.sampleStep, progressFrac);
    const baseAlpha = clamp((gp.wedgeOpacity ?? 16) / 100, 0.01, 0.95);
    const blend = gp.wedgeBlend || 'screen';
    const proxFocus = (gp.directionMode === 'hybrid' || gp.angleDriver === 'proximity-brake' || gp.angleDriver === 'proximity-pure');
    const featherCache = buildFeatherCache(gp.edgeSoftness, baseAlpha, blend, proxFocus);

    let sliceCvs = null;
    let sliceCtx = null;
    if (gp.textureMode === 'slit-wedge' && underlayCanvas) {
      sliceCvs = document.createElement('canvas');
      sliceCvs.width = 16;
      sliceCvs.height = 384;
      sliceCtx = sliceCvs.getContext('2d');
    }

    let cursor = 0;
    const total = Math.max(1, indices.length);

    function step() {
      if (isCancelled && isCancelled()) {
        reject(new Error('CANCELLED'));
        return;
      }
      const t0 = performance.now();
      ctx.save();
      ctx.globalCompositeOperation = blend;
      while (cursor < indices.length && performance.now() - t0 < 22) {
        drawSingleWedge(ctx, points, indices[cursor], target, maxTargetDist, W, H, gp, stops, enabledStops, scaleF, featherCache, underlayCanvas, sliceCvs, sliceCtx);
        cursor += 1;
      }
      ctx.restore();

      if (onProgress) onProgress(Math.min(98, Math.round((cursor / total) * 98)));

      if (cursor < indices.length) {
        requestAnimationFrame(step);
      } else {
        if (gp.textureMode === 'toner-grain' && (gp.textureStrength ?? 55) > 2) {
          applyTonerGrainToCanvas(ctx, W, H, scaleF, clamp((gp.textureStrength ?? 55) / 100, 0, 1));
        }
        if (onProgress) onProgress(100);
        resolve(cvs);
      }
    }
    requestAnimationFrame(step);
  });
}

/** Vykreslí jemný švajčiarsky zameriavač cieľového bodu T (len v náhľade, nikdy v exporte) */
export function drawGazeTargetReticle(ctx, W, H, target, isPickMode = false, activePt = null) {
  if (!target) return;
  const unit = Math.min(W, H) / 848;
  const r = (isPickMode ? 14 : 10) * unit;
  const arm = (isPickMode ? 24 : 17) * unit;

  ctx.save();

  if (activePt) {
    ctx.strokeStyle = 'rgba(249, 115, 22, 0.35)';
    ctx.lineWidth = Math.max(1, 1.1 * unit);
    ctx.setLineDash([4 * unit, 4 * unit]);
    ctx.beginPath();
    ctx.moveTo(activePt.cx, activePt.cy);
    ctx.lineTo(target.x, target.y);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  ctx.strokeStyle = isPickMode ? 'rgba(251, 146, 60, 0.98)' : 'rgba(249, 115, 22, 0.85)';
  ctx.lineWidth = Math.max(1.2, (isPickMode ? 1.8 : 1.35) * unit);

  ctx.beginPath();
  ctx.arc(target.x, target.y, r, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(target.x - arm, target.y);
  ctx.lineTo(target.x - r * 0.45, target.y);
  ctx.moveTo(target.x + r * 0.45, target.y);
  ctx.lineTo(target.x + arm, target.y);
  ctx.moveTo(target.x, target.y - arm);
  ctx.lineTo(target.x, target.y - r * 0.45);
  ctx.moveTo(target.x, target.y + r * 0.45);
  ctx.lineTo(target.x, target.y + arm);
  ctx.stroke();

  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.arc(target.x, target.y, 2.4 * unit, 0, Math.PI * 2);
  ctx.fill();

  ctx.font = `600 ${Math.round(10 * unit)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = 'rgba(249, 115, 22, 0.95)';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillText(isPickMode ? 'T · KLIKNI / ŤAHAJ' : 'T', target.x + r + 4 * unit, target.y - 3 * unit);

  ctx.restore();
}

export const gazeLayerPlugin = {
  id: 'gaze',
  name: 'Zorný kužeľ (Harbor / Forward Gaze)',
  description: 'Mäkké zorné pole na cieľ T alebo po trase — zúženie pri brzdení',
  order: 38,
  params: [],
  renderToCanvas: renderGazeLayerToCanvas
};

export function register(registry) {
  registry.registerLayerType(gazeLayerPlugin);
}
