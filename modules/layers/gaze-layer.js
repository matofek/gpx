/* ==========================================================================
 * ŠTRBINA // GPX v2 — Modul: Zorný kužeľ (Target Fixation / Harbor Gaze)
 *
 * V každom vzorkovanom bode GPX trasy P_i vykresľuje zorný klin (trojuholník)
 * mieriaci na kotviaci cieľový bod T (prístav / koniec zjazdu).
 * - Uhol otvorenia α je nepriamo úmerný rýchlosti v_i (tunelové videnie)
 * - Nelineárny axiálny gradient (multi-stop falloff) proti prepalu pri prekryve
 * - Hairline obrysové lúče, vnútorné šrafovanie, tonerové zrno a Slit-Wedge
 *   (fyzické rezanie/prenos textúry podkladovej mapy/terénu do plochy klinu)
 * - Natívne ostrý export do plného ISO B1 (150–300 DPI)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, hexToRgb,
  sampleColorStops, getPointMetricNorm, posterCrispGrain
} from '../../core/utils.js?v=2.5.1';

/** Predvolené parametre modulu Zorný kužeľ */
export function getDefaultGazeParams() {
  return {
    targetAnchor: 'track-end',       // 'track-end' | 'lowest-point' | 'canvas-center'
    targetOffsetX: 0,                // -100..100 (% šírky plátna)
    targetOffsetY: 0,                // -100..100 (% výšky plátna)
    apexMode: 'rider-to-target',     // 'rider-to-target' | 'target-to-rider'
    minAngle: 6,                     // 2..45 (° na rýchlych rovinkách)
    maxAngle: 72,                    // 15..140 (° v pomalých vracačkách)
    angleCurve: 1.2,                 // 0.4..3.0 (strmosť zúženia pri vyššej rýchlosti)
    rayReach: 100,                   // 10..180 (% vzdialenosti medzi P_i a T)
    sampleStep: 4,                   // 1..30 (krok vzorkovania bodov GPX)
    wedgeOpacity: 16,                // 2..65 (% krytia jedného lúča)
    falloff: 1.8,                    // 0.4..4.0 (mocnina úbytku krytia pozdĺž osi)
    wedgeBlend: 'screen',            // 'source-over' | 'screen' | 'lighter' | 'multiply'
    textureMode: 'clean',            // 'clean' | 'hatch' | 'slit-wedge' | 'toner-grain'
    textureStrength: 55,             // 0..100 (% intenzity šrafovania / slit-wedge / zrna)
    hairlineStrength: 35,            // 0..100 (% krytia obrysových lúčov)
    hairlineWidth: 0.75,             // 0.25..3.0 (hrúbka obrysovej linky v ref. px)
    showCenterAxis: false,           // Vodiaca os kužeľa P_i -> T
    gazeColorMetric: 'speed'         // 'speed' | 'decel' | 'ele' | 'grade' | 'hr' | 'mono'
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

/**
 * Vykreslí jeden zorný klin pre bod GPX trasy `pt`.
 * Podporuje čistý axiálny gradient, šrafovanie, Slit-Wedge rez podkladu aj hairline obrysy.
 */
function drawSingleWedge(ctx, pt, target, gp, layerParams, stops, enabledStops, scaleF, underlayCanvas, sliceCvs, sliceCtx) {
  const dxT = target.x - pt.cx;
  const dyT = target.y - pt.cy;
  const dist = Math.hypot(dxT, dyT);
  if (dist < 2.5 * scaleF) return;

  const minA = clamp(gp.minAngle ?? 6, 1, 140);
  const maxA = Math.max(minA, clamp(gp.maxAngle ?? 72, 2, 150));
  const curve = clamp(gp.angleCurve ?? 1.2, 0.35, 3.0);

  // Tunelové videnie: vysoká rýchlosť -> úzky ostrý klin; brzdenie/vracačka -> široký záber
  const tSlow = Math.pow(clamp(1 - (pt.nSpeed ?? 0.5), 0, 1), curve);
  const alphaDeg = lerp(minA, maxA, tSlow);
  const halfRad = (clamp(alphaDeg, 1, 150) * Math.PI) / 360;

  const reachFrac = clamp((gp.rayReach ?? 100) / 100, 0.05, 2.2);
  const L = dist * reachFrac;
  const halfBase = L * Math.tan(halfRad);
  const apexMode = gp.apexMode || 'rider-to-target';

  // Jednotkový vektor osi od špičky (A) k základni (B)
  let ax, ay, ux, uy;
  if (apexMode === 'target-to-rider') {
    ax = target.x;
    ay = target.y;
    ux = -dxT / dist;
    uy = -dyT / dist;
  } else {
    ax = pt.cx;
    ay = pt.cy;
    ux = dxT / dist;
    uy = dyT / dist;
  }

  const nx = -uy;
  const ny = ux;
  const bx = ax + ux * L;
  const by = ay + uy * L;
  const bLx = bx + nx * halfBase;
  const bLy = by + ny * halfBase;
  const bRx = bx - nx * halfBase;
  const bRy = by - ny * halfBase;

  // Farba z GPX metriky (rýchlosť, spomalenie Δv, výška, sklon, tep alebo mono)
  const cMetric = gp.gazeColorMetric || 'speed';
  const isMono = cMetric === 'mono';
  const mNorm = isMono ? 0 : getPointMetricNorm(pt, cMetric);
  const rgb = sampleColorStops(stops, enabledStops, mNorm, isMono);
  const r = rgb[0], g = rgb[1], b = rgb[2];

  const baseAlpha = clamp((gp.wedgeOpacity ?? 16) / 100, 0.01, 0.95);
  const falloff = clamp(gp.falloff ?? 1.8, 0.35, 4.5);
  const texMode = gp.textureMode || 'clean';
  const texStr = clamp((gp.textureStrength ?? 55) / 100, 0, 1);

  // Vytvoríme 5-zastávkový nelineárny gradient pozdĺž osi lúča
  // Pri 'rider-to-target': hustý u jazdca (A), plynulo mizne smerom k cieľu (B)
  // Pri 'target-to-rider': hustý pri základni na jazdcovi (B), tlmí sa k špičke v cieli (A) proti prepalu
  let gx0, gy0, gx1, gy1, tipAtten = false;
  if (apexMode === 'target-to-rider') {
    gx0 = bx; gy0 = by;
    gx1 = ax; gy1 = ay;
    tipAtten = true;
  } else {
    gx0 = ax; gy0 = ay;
    gx1 = bx; gy1 = by;
  }

  const grad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
  const stopsT = [0, 0.22, 0.5, 0.78, 1.0];
  for (const st of stopsT) {
    let aVal = baseAlpha * Math.pow(1 - st, falloff);
    if (tipAtten && st > 0.85) {
      aVal *= lerp(1, 0.15, (st - 0.85) / 0.15);
    }
    grad.addColorStop(st, `rgba(${r},${g},${b},${aVal.toFixed(4)})`);
  }

  // Definujeme cestu zorného trojuholníka
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(ax, ay);
  ctx.lineTo(bLx, bLy);
  ctx.lineTo(bRx, bRy);
  ctx.closePath();

  // 1. Slit-Wedge: prenesenie a axiálne natiahnutie pixelov podkladovej mapy/terénu do plochy klinu
  if (texMode === 'slit-wedge' && underlayCanvas && sliceCvs && sliceCtx && texStr > 0.02) {
    ctx.save();
    ctx.clip();

    // Vyrežeme tenký pás podkladu kolmý na os pohľadu priamo v mieste jazdca P_i
    const sampleWidth = Math.max(12 * scaleF, Math.min(halfBase * 1.4, Math.max(underlayCanvas.width, underlayCanvas.height) * 0.45));
    const sampleDepth = Math.max(3 * scaleF, 8 * scaleF);
    const sw = sliceCvs.width;
    const sh = sliceCvs.height;

    sliceCtx.clearRect(0, 0, sw, sh);
    sliceCtx.save();
    // Mapujeme pás okolo P_i (orientovaný pozdĺž ux, uy) do sliceCvs (sw × sh)
    const angRay = Math.atan2(uy, ux);
    sliceCtx.translate(sw * 0.5, sh * 0.5);
    sliceCtx.scale(sw / sampleDepth, sh / Math.max(4, sampleWidth * 2));
    sliceCtx.rotate(-angRay);
    sliceCtx.translate(-pt.cx, -pt.cy);
    sliceCtx.drawImage(underlayCanvas, 0, 0);
    sliceCtx.restore();

    // Premietneme pás do trojuholníka pozdĺž osi lúča
    ctx.save();
    ctx.globalAlpha = clamp(baseAlpha * (0.85 + texStr * 2.2), 0.04, 0.92);
    ctx.translate(ax, ay);
    ctx.rotate(angRay);
    ctx.drawImage(sliceCvs, 0, -halfBase, L, halfBase * 2);
    ctx.restore();

    // Jemný farebný závoj + úbytok krytia
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();
  } else {
    // 2. Štandardná axiálna výplň
    ctx.fillStyle = grad;
    ctx.fill();
  }

  // 3. Vnútorné architektonické šrafovanie vnútri klinu
  if (texMode === 'hatch' && texStr > 0.02) {
    ctx.save();
    ctx.clip();
    const spacing = Math.max(2.5 * scaleF, lerp(18, 4.2, texStr) * scaleF);
    const count = Math.min(180, Math.floor(L / spacing));
    ctx.lineWidth = Math.max(0.5, 0.65 * scaleF);

    const hatchGrad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
    const hAlpha = clamp(baseAlpha * (0.9 + texStr * 1.4), 0.03, 0.85);
    hatchGrad.addColorStop(0, `rgba(${r},${g},${b},${hAlpha.toFixed(4)})`);
    hatchGrad.addColorStop(0.6, `rgba(${r},${g},${b},${(hAlpha * 0.35).toFixed(4)})`);
    hatchGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.strokeStyle = hatchGrad;

    ctx.beginPath();
    for (let h = 1; h <= count; h++) {
      const dH = h * spacing;
      const frac = dH / Math.max(1, L);
      const wH = halfBase * frac;
      const hx = ax + ux * dH;
      const hy = ay + uy * dH;
      ctx.moveTo(hx + nx * wH, hy + ny * wH);
      ctx.lineTo(hx - nx * wH, hy - ny * wH);
    }
    ctx.stroke();
    ctx.restore();
  }

  // 4. Obrysové hairline lúče (ostré architektonické ramená kužeľa)
  const hairStr = clamp((gp.hairlineStrength ?? 35) / 100, 0, 1);
  if (hairStr > 0.01) {
    const hGrad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
    const ha0 = clamp(hairStr * 0.88, 0.02, 0.95);
    hGrad.addColorStop(0, `rgba(${r},${g},${b},${ha0.toFixed(4)})`);
    hGrad.addColorStop(0.55, `rgba(${r},${g},${b},${(ha0 * Math.pow(0.45, falloff * 0.7)).toFixed(4)})`);
    hGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);

    ctx.strokeStyle = hGrad;
    ctx.lineWidth = Math.max(0.4, (gp.hairlineWidth ?? 0.75) * scaleF);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bLx, bLy);
    ctx.moveTo(ax, ay);
    ctx.lineTo(bRx, bRy);
    ctx.stroke();
  }

  // 5. Voliteľná vodiaca os P_i -> T
  if (gp.showCenterAxis) {
    const aGrad = ctx.createLinearGradient(gx0, gy0, gx1, gy1);
    const aa = clamp(Math.max(0.18, hairStr * 0.5), 0.1, 0.65);
    aGrad.addColorStop(0, `rgba(${r},${g},${b},${aa.toFixed(4)})`);
    aGrad.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.strokeStyle = aGrad;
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
      const g = posterCrispGrain(x, y, invScaleF); // [-0.5..0.5]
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
 * Synchrónny render celej (alebo čiastočnej) vrstvy Zorný kužeľ na plátno (W × H).
 * Vhodné pre náhľad 60fps aj živé ťahanie cieľa T na plátne.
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
  const stops = resolvePaletteStops(p);
  const enabledStops = p.enabledStops || [true, true, true, true];
  const indices = buildGazeSampleIndices(points, gp.sampleStep, progressFrac);

  let sliceCvs = null;
  let sliceCtx = null;
  if (gp.textureMode === 'slit-wedge' && underlayCanvas) {
    sliceCvs = document.createElement('canvas');
    sliceCvs.width = 12;
    sliceCvs.height = 192;
    sliceCtx = sliceCvs.getContext('2d');
  }

  ctx.save();
  ctx.globalCompositeOperation = gp.wedgeBlend || 'screen';
  for (let k = 0; k < indices.length; k++) {
    drawSingleWedge(ctx, points[indices[k]], target, gp, p, stops, enabledStops, scaleF, underlayCanvas, sliceCvs, sliceCtx);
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
    const stops = resolvePaletteStops(p);
    const enabledStops = p.enabledStops || [true, true, true, true];
    const indices = buildGazeSampleIndices(points, gp.sampleStep, progressFrac);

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
      ctx.globalCompositeOperation = gp.wedgeBlend || 'screen';
      while (cursor < indices.length && performance.now() - t0 < 22) {
        drawSingleWedge(ctx, points[indices[cursor]], target, gp, p, stops, enabledStops, scaleF, underlayCanvas, sliceCvs, sliceCtx);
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

  // Jemná pomocná spojnica od aktuálneho bodu trasy k cieľu T počas prehrávania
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

  // Vonkajší krúžok a kríž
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

  // Stredová bodka
  ctx.fillStyle = '#f97316';
  ctx.beginPath();
  ctx.arc(target.x, target.y, 2.4 * unit, 0, Math.PI * 2);
  ctx.fill();

  // Popisok T (cieľ)
  ctx.font = `600 ${Math.round(10 * unit)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = 'rgba(249, 115, 22, 0.95)';
  ctx.textBaseline = 'bottom';
  ctx.textAlign = 'left';
  ctx.fillText(isPickMode ? 'T · KLIKNI / ŤAHAJ' : 'T', target.x + r + 4 * unit, target.y - 3 * unit);

  ctx.restore();
}

export const gazeLayerPlugin = {
  id: 'gaze',
  name: 'Zorný kužeľ (Harbor Gaze)',
  description: 'Tunelové videnie smerom k pevnému cieľu — šírka klinu podľa rýchlosti',
  order: 38,
  params: [],
  renderToCanvas: renderGazeLayerToCanvas
};

export function register(registry) {
  registry.registerLayerType(gazeLayerPlugin);
}
