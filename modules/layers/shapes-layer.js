/* ==========================================================================
 * ŠTRBINA // GPX v2.10 — Vrstva: Tvary po trase (Pilulky, Disky & SDF)
 *
 * Kladie za seba geometrické tvary (pilulky s presnými polkruhovými koncami,
 * kruhy, zaoblené bloky, kosoštvorce) pozdĺž reálnej GPX trasy:
 *  - Počet tvarov riadený posuvníkom (2–120)
 *  - Veľkosť manuálne aj voliteľne modulovaná GPX metrikou (dĺžka / hrúbka / oboje)
 *  - Bohatý vnútorný objemový gradient (mesh & žiara, lineárny, radiálny) riadený
 *    manuálne alebo GPX metrikou cez aktívnu 5-farebnú paletu
 *  - 3 presné režimy nadväznosti tvarov:
 *      a) Cez seba (prekrytie s voliteľným jemným kontaktným tieňom)
 *      b) Cez seba so zlúčeným mäkkým prienikom (exaktné 2D SDF smooth-min +
 *         plynulé zliatie vnútorných gradientov v krčku prieniku)
 *      c) Posun po trase bez prieniku (exaktná 2D kolízna detekcia + binárne
 *         doladenie medzery na 0.1 px)
 *  - 100 % deterministické, chunkovaný asynchrónny ISO B1 export (150–300 DPI)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, smoothstep, catmullRom,
  hexToRgb, sampleColorStops, getPointMetricNorm, posterCrispGrain
} from '../../core/utils.js?v=2.10.1';

export function getDefaultShapesParams() {
  return {
    trackId: null,
    shapeType: 'pill',              // 'pill' | 'circle' | 'squircle' | 'diamond'
    orientMode: 'perp',             // 'perp' | 'tangent' | 'fixed' | 'gpx-spin'
    fixedAngle: 0,                  // 0..359 (° pre fixed alebo ofset rotácie)
    count: 14,                      // 2..120
    layoutMode: 'non-overlap',      // 'overlap' | 'soft-merge' | 'non-overlap'
    mergeSmoothness: 34,            // 4..120 (px polomer mäkkého SDF zlúčenia)
    shapeGap: 0,                    // 0..48 (px odstup v režime bez prieniku; 0 = dotyk)
    packTight: false,               // true = natesno za sebou od štartu; false = po celej trase
    drawOrder: 'start-to-end',      // 'start-to-end' | 'end-to-start'
    contactShadow: 22,              // 0..100 (% kontaktného tieňa pri prekrytí)
    baseSize: 78,                   // 14..320 (ref px hrúbka pilulky / priemer kruhu)
    aspectRatio: 260,               // 100..520 (% pomer dĺžky k hrúbke)
    sizeMetric: 'speed',            // 'manual' | 'speed' | 'grade' | 'ele' | 'hr' | 'curvature' | 'decel'
    sizeDepth: 65,                  // 0..100 (% vplyvu GPX na veľkosť)
    sizeTarget: 'length',           // 'length' | 'both' | 'thickness'
    gradientStyle: 'mesh-glow',     // 'mesh-glow' | 'linear-along' | 'linear-across' | 'radial-core'
    gradMetric: 'grade',            // 'grade' | 'speed' | 'ele' | 'hr' | 'curvature' | 'decel' | 'progress' | 'manual'
    gradSpread: 68,                 // 15..100 (% rozsahu palety vnútri jedného tvaru)
    gradShift: 0,                   // 0..100 (% manuálny posun farieb po palete)
    innerGlow: 54,                  // 0..100 (% vnútornej žiary / ohniska)
    volume3D: 60,                   // 0..100 (% 3D valcového tieňovania a lesku okraja)
    grain: 16,                      // 0..100 (% jemného airbrush/riso zrna)
    palette: 'custom',
    customColors: {
      bg: '#f2f0ec',
      c0: '#2563eb',
      c1: '#f97316',
      c2: '#f472b6',
      c3: '#15803d'
    },
    enabledStops: [true, true, true, true]
  };
}

function resolvePaletteStops(params) {
  const palKey = params?.palette || 'custom';
  if (palKey === 'custom' && params?.customColors) {
    const c = params.customColors;
    return [
      hexToRgb(c.c0 || '#2563eb'),
      hexToRgb(c.c1 || '#f97316'),
      hexToRgb(c.c2 || '#f472b6'),
      hexToRgb(c.c3 || '#15803d')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

/** Cyklické/zrkadlené vzorkovanie palety bez tvrdých skokov pri posune cez 0/1 */
function samplePaletteCyclic(stops, enabledStops, t) {
  let u = t % 2;
  if (u < 0) u += 2;
  const mirrored = u > 1 ? (2 - u) : u;
  return sampleColorStops(stops, enabledStops, mirrored, false);
}

/* ==========================================================================
 * 1. ARC-LENGTH SPLINE GPX TRASY
 * ========================================================================== */
function buildArcSpline(points) {
  const n = points ? points.length : 0;
  const arc = new Float64Array(Math.max(1, n));
  arc[0] = 0;
  for (let i = 1; i < n; i++) {
    arc[i] = arc[i - 1] + Math.hypot(points[i].cx - points[i - 1].cx, points[i].cy - points[i - 1].cy);
  }
  const totalArc = n > 0 ? arc[n - 1] : 0;

  function sampleAtArc(s) {
    const sc = clamp(s, 0, totalArc);
    if (n < 2 || totalArc < 1e-6) {
      const p0 = points[0] || { cx: 0, cy: 0, ang: 0 };
      return { ...p0, s: 0, progress: 0 };
    }
    let lo = 0, hi = n - 1;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (arc[mid] <= sc) lo = mid;
      else hi = mid;
    }
    const segLen = Math.max(1e-6, arc[lo + 1] - arc[lo]);
    const f = clamp((sc - arc[lo]) / segLen, 0, 1);

    const a = points[lo];
    const b = points[lo + 1];
    const p0 = points[Math.max(0, lo - 1)];
    const p3 = points[Math.min(n - 1, lo + 2)];

    return {
      cx: catmullRom(p0.cx, a.cx, b.cx, p3.cx, f),
      cy: catmullRom(p0.cy, a.cy, b.cy, p3.cy, f),
      ang: catmullRom(p0.ang, a.ang, b.ang, p3.ang, f),
      nSpeed: lerp(a.nSpeed ?? 0.5, b.nSpeed ?? 0.5, f),
      nGrade: lerp(a.nGrade ?? 0.5, b.nGrade ?? 0.5, f),
      nEle: lerp(a.nEle ?? 0.5, b.nEle ?? 0.5, f),
      nHr: lerp(a.nHr ?? 0.5, b.nHr ?? 0.5, f),
      nCurv: lerp(a.nCurv ?? 0, b.nCurv ?? 0, f),
      nDecel: lerp(a.nDecel ?? 0, b.nDecel ?? 0, f),
      s: sc,
      progress: sc / totalArc
    };
  }

  return { totalArc, sampleAtArc };
}

/* ==========================================================================
 * 2. EXAKTNÉ 2D SDF FUNKCIE TVAROV & 2D KOLÍZIA BEZ PRIENIKU
 * ========================================================================== */

/** Exaktná 2D vzdialenosť bodu v lokálnych súradniciach tvaru (lx, ly) od obrysu */
function evalShapeLocalSDF(shape, lx, ly) {
  const { shapeType, hl, ht, spineHalf, cornerR } = shape;
  if (shapeType === 'circle') {
    return Math.hypot(lx, ly) - ht;
  }
  if (shapeType === 'pill') {
    // Exaktná kapsula s presnými polkruhovými koncami (polomer = ht)
    const dx = Math.max(Math.abs(lx) - spineHalf, 0);
    return Math.hypot(dx, ly) - ht;
  }
  if (shapeType === 'squircle') {
    const bx = Math.max(0.5, hl - cornerR);
    const by = Math.max(0.5, ht - cornerR);
    const qx = Math.abs(lx) - bx;
    const qy = Math.abs(ly) - by;
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - cornerR;
  }
  // 'diamond': zaoblený kosoštvorec (L1 norma škálovaná na eliptické poloosi hl, ht)
  const ax = Math.abs(lx) / Math.max(1, hl);
  const ay = Math.abs(ly) / Math.max(1, ht);
  const scaleAvg = (hl * ht) / Math.max(1, Math.hypot(hl, ht));
  const rawD = (ax + ay - 1.0) * scaleAvg;
  // Jemné zaoblenie rohov
  const roundness = Math.min(hl, ht) * 0.14;
  return rawD - roundness * 0.25 + (Math.hypot(Math.max(ax - 0.88, 0) * hl, Math.max(ay - 0.88, 0) * ht) * 0.22);
}

function evalShapeWorldSDF(shape, px, py) {
  const dx = px - shape.cx;
  const dy = py - shape.cy;
  const lx = dx * shape.cosA + dy * shape.sinA;
  const ly = -dx * shape.sinA + dy * shape.cosA;
  return evalShapeLocalSDF(shape, lx, ly);
}

/** Exaktná vzdialenosť dvoch 2D úsečiek (pre exaktnú kolíziu dvoch piluliek) */
function segSegDist(ax0, ay0, ax1, ay1, bx0, by0, bx1, by1) {
  const orient = (px, py, qx, qy, rx, ry) => (qx - px) * (ry - py) - (qy - py) * (rx - px);
  const o1 = orient(ax0, ay0, ax1, ay1, bx0, by0);
  const o2 = orient(ax0, ay0, ax1, ay1, bx1, by1);
  const o3 = orient(bx0, by0, bx1, by1, ax0, ay0);
  const o4 = orient(bx0, by0, bx1, by1, ax1, ay1);
  if ((o1 * o2 < 0) && (o3 * o4 < 0)) return 0;

  const ptSegSq = (px, py, x0, y0, x1, y1) => {
    const dx = x1 - x0, dy = y1 - y0;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-9) return (px - x0) ** 2 + (py - y0) ** 2;
    const t = clamp(((px - x0) * dx + (py - y0) * dy) / l2, 0, 1);
    const qx = x0 + dx * t, qy = y0 + dy * t;
    return (px - qx) ** 2 + (py - qy) ** 2;
  };

  return Math.sqrt(Math.min(
    ptSegSq(ax0, ay0, bx0, by0, bx1, by1),
    ptSegSq(ax1, ay1, bx0, by0, bx1, by1),
    ptSegSq(bx0, by0, ax0, ay0, ax1, ay1),
    ptSegSq(bx1, by1, ax0, ay0, ax1, ay1)
  ));
}

/** Presná 2D minimálna vzdialenosť medzi dvoma tvarmi (záporná = prienik, 0 = dotyk) */
function pairSignedGap(A, B) {
  // Rýchly bounding-circle test
  const cDist = Math.hypot(A.cx - B.cx, A.cy - B.cy);
  const boundDiff = cDist - (A.boundR + B.boundR);
  if (boundDiff > 0) return boundDiff;

  // Exaktný prípad: kruhy
  if (A.shapeType === 'circle' && B.shapeType === 'circle') {
    return cDist - (A.ht + B.ht);
  }

  // Exaktný prípad: pilulky (kapsuly) alebo kruh + pilulka
  if ((A.shapeType === 'pill' || A.shapeType === 'circle') &&
      (B.shapeType === 'pill' || B.shapeType === 'circle')) {
    const dSeg = segSegDist(A.p0x, A.p0y, A.p1x, A.p1y, B.p0x, B.p0y, B.p1x, B.p1y);
    return dSeg - (A.ht + B.ht);
  }

  // Univerzálny presný test pre squircle / diamond: vzorkovanie obvodových bodov oboch tvarov do SDF
  let minGap = Infinity;
  const checkPts = (src, dst) => {
    const pts = src.boundaryPts;
    for (let i = 0; i < pts.length; i += 2) {
      const d = evalShapeWorldSDF(dst, pts[i], pts[i + 1]);
      if (d < minGap) minGap = d;
      if (minGap < -0.5) return;
    }
  };
  checkPts(A, B);
  if (minGap >= -0.5) checkPts(B, A);
  return minGap;
}

/** Vytvorí geometrický a farebný deskriptor jedného tvaru na oblúkovej polohe `pt` */
function createShapeDescriptor(pt, idx, params, scaleF, stops, enabledStops) {
  const shapeType = params.shapeType || 'pill';
  const baseThick = clamp(params.baseSize ?? 78, 12, 360) * scaleF;
  const ratio = shapeType === 'circle' ? 1.0 : clamp((params.aspectRatio ?? 260) / 100, 1.0, 5.5);

  const sizeMetric = params.sizeMetric || 'speed';
  const sizeDepth = sizeMetric === 'manual' ? 0 : clamp((params.sizeDepth ?? 65) / 100, 0, 1);
  const sizeTarget = params.sizeTarget || 'length';
  const sNorm = getPointMetricNorm(pt, sizeMetric);
  const modFactor = lerp(1.0, 0.28 + sNorm * 1.48, sizeDepth);

  let thick = baseThick;
  let len = baseThick * ratio;

  if (sizeDepth > 0.001) {
    if (sizeTarget === 'length') {
      len = Math.max(thick, len * modFactor);
    } else if (sizeTarget === 'thickness') {
      thick = Math.max(8 * scaleF, thick * modFactor);
      len = Math.max(thick, len);
    } else {
      thick = Math.max(8 * scaleF, thick * modFactor);
      len = Math.max(thick, len * modFactor);
    }
  }
  if (shapeType === 'circle') len = thick;

  const ht = thick * 0.5;
  const hl = Math.max(ht, len * 0.5);
  const spineHalf = shapeType === 'pill' ? Math.max(0, hl - ht) : 0;
  const cornerR = shapeType === 'squircle' ? Math.min(hl, ht) * 0.44 : ht;

  // Orientácia tvaru
  const orientMode = params.orientMode || 'perp';
  const offsetRad = ((params.fixedAngle ?? 0) * Math.PI) / 180;
  let theta = 0;
  if (orientMode === 'perp') {
    theta = pt.ang + Math.PI * 0.5 + offsetRad;
  } else if (orientMode === 'tangent') {
    theta = pt.ang + offsetRad;
  } else if (orientMode === 'fixed') {
    theta = offsetRad;
  } else {
    // 'gpx-spin': plynulé natáčanie podľa GPX metriky
    const spinVal = getPointMetricNorm(pt, params.gradMetric === 'manual' ? 'grade' : (params.gradMetric || 'grade'));
    theta = offsetRad + (spinVal - 0.5) * Math.PI;
  }

  const cosA = Math.cos(theta);
  const sinA = Math.sin(theta);

  // Koncové body osi kapsuly (pre exaktnú kolíziu)
  const p0x = pt.cx - cosA * spineHalf;
  const p0y = pt.cy - sinA * spineHalf;
  const p1x = pt.cx + cosA * spineHalf;
  const p1y = pt.cy + sinA * spineHalf;

  // Bounding radius + presný AABB
  const boundR = shapeType === 'circle' ? ht : (shapeType === 'pill' ? (spineHalf + ht) : Math.hypot(hl, ht));
  const extX = Math.abs(cosA) * hl + Math.abs(sinA) * ht;
  const extY = Math.abs(sinA) * hl + Math.abs(cosA) * ht;

  // Vzorkové obvodové body pre squircle/diamond kolíziu
  let boundaryPts = null;
  if (shapeType === 'squircle' || shapeType === 'diamond') {
    boundaryPts = [];
    const samples = 16;
    for (let k = 0; k < samples; k++) {
      const a = (k / samples) * Math.PI * 2;
      const ca = Math.cos(a), sa = Math.sin(a);
      let lx, ly;
      if (shapeType === 'diamond') {
        const denom = Math.abs(ca) + Math.abs(sa);
        lx = (ca / denom) * hl;
        ly = (sa / denom) * ht;
      } else {
        const sx = Math.sign(ca) * Math.pow(Math.abs(ca), 0.45);
        const sy = Math.sign(sa) * Math.pow(Math.abs(sa), 0.45);
        lx = sx * hl;
        ly = sy * ht;
      }
      boundaryPts.push(pt.cx + lx * cosA - ly * sinA, pt.cy + lx * sinA + ly * cosA);
    }
  }

  // Farby vnútorného gradientu pre tento tvar (riadené GPX metrikou alebo manuálne)
  const gradMetric = params.gradMetric || 'grade';
  const shift = clamp((params.gradShift ?? 0) / 100, 0, 1);
  const spread = clamp((params.gradSpread ?? 68) / 100, 0.1, 1.5);
  let baseT;
  if (gradMetric === 'manual') {
    baseT = shift;
  } else if (gradMetric === 'progress') {
    baseT = pt.progress + shift;
  } else {
    baseT = getPointMetricNorm(pt, gradMetric) + shift;
  }

  const cLeft  = samplePaletteCyclic(stops, enabledStops, baseT - spread * 0.52);
  const cMid   = samplePaletteCyclic(stops, enabledStops, baseT);
  const cRight = samplePaletteCyclic(stops, enabledStops, baseT + spread * 0.52);
  const cGlow  = samplePaletteCyclic(stops, enabledStops, baseT + spread * 0.85 + 0.18);

  // Jemný deterministický ofset ohniska žiary (dodáva organický editorial charakter z prílohy!)
  const glowOffX = Math.sin(idx * 2.17 + baseT * 4.2) * (hl * 0.42);
  const glowOffY = Math.cos(idx * 1.63 + baseT * 3.1) * (ht * 0.24);

  return {
    idx,
    s: pt.s,
    cx: pt.cx, cy: pt.cy,
    shapeType, hl, ht, spineHalf, cornerR,
    theta, cosA, sinA,
    p0x, p0y, p1x, p1y,
    boundR, extX, extY,
    boundaryPts,
    cLeft, cMid, cRight, cGlow,
    glowOffX, glowOffY,
    metricT: baseT
  };
}

/** Rozmiestni tvary pozdĺž GPX trasy podľa zvoleného režimu a / b / c */
function layoutShapesAlongRoute(points, params, scaleF, stops, enabledStops) {
  const { totalArc, sampleAtArc } = buildArcSpline(points);
  const targetCount = Math.max(1, Math.min(120, Math.round(params.count ?? 14)));
  const layoutMode = params.layoutMode || 'non-overlap';

  if (!points || points.length < 2 || totalArc < 2) {
    return { shapes: [], requestedCount: targetCount, placedCount: 0 };
  }

  // Režimy a) overlap a b) soft-merge: rovnomerné rozmiestnenie po dĺžke GPX oblúka
  if (layoutMode !== 'non-overlap') {
    const shapes = [];
    for (let i = 0; i < targetCount; i++) {
      const frac = targetCount > 1 ? i / (targetCount - 1) : 0.5;
      const pt = sampleAtArc(frac * totalArc);
      shapes.push(createShapeDescriptor(pt, i, params, scaleF, stops, enabledStops));
    }
    return { shapes, requestedCount: targetCount, placedCount: shapes.length };
  }

  // Režim c) non-overlap: exaktný 2D posun po trase bez prieniku (s voliteľnou medzerou `shapeGap`)
  const gapPx = clamp(params.shapeGap ?? 0, 0, 80) * scaleF;
  const packTight = !!params.packTight;
  const idealStep = (!packTight && targetCount > 1) ? (totalArc / (targetCount - 1)) : 0;
  const marchStep = Math.max(1.8 * scaleF, totalArc / 900);

  const placed = [];
  const firstPt = sampleAtArc(0);
  placed.push(createShapeDescriptor(firstPt, 0, params, scaleF, stops, enabledStops));

  const collidesWithAny = (cand) => {
    for (let j = placed.length - 1; j >= 0; j--) {
      if (pairSignedGap(cand, placed[j]) < gapPx - 0.15) return true;
    }
    return false;
  };

  for (let i = 1; i < targetCount; i++) {
    const prev = placed[placed.length - 1];
    let sTry = prev.s + Math.max(idealStep, marchStep);
    if (sTry > totalArc) break;

    let cand = createShapeDescriptor(sampleAtArc(sTry), i, params, scaleF, stops, enabledStops);

    if (collidesWithAny(cand)) {
      // Pochodujeme po trase dopredu, kým nezmizne prienik so všetkými predošlými tvarmi
      let sPrevBad = sTry;
      let foundFree = false;
      while (sTry <= totalArc) {
        sTry += marchStep;
        if (sTry > totalArc) {
          // Skúsime ešte presný koniec trasy
          const endCand = createShapeDescriptor(sampleAtArc(totalArc), i, params, scaleF, stops, enabledStops);
          if (!collidesWithAny(endCand)) {
            sTry = totalArc;
            cand = endCand;
            foundFree = true;
          }
          break;
        }
        cand = createShapeDescriptor(sampleAtArc(sTry), i, params, scaleF, stops, enabledStops);
        if (!collidesWithAny(cand)) {
          foundFree = true;
          break;
        }
        sPrevBad = sTry;
      }

      if (!foundFree) break;

      // 7 krokov binárneho vyhľadávania pre presný dotyk / medzeru na 0.1 px!
      let lo = sPrevBad;
      let hi = sTry;
      for (let b = 0; b < 7; b++) {
        const mid = (lo + hi) * 0.5;
        const midCand = createShapeDescriptor(sampleAtArc(mid), i, params, scaleF, stops, enabledStops);
        if (collidesWithAny(midCand)) {
          lo = mid;
        } else {
          hi = mid;
          cand = midCand;
        }
      }
    }

    placed.push(cand);
  }

  return { shapes: placed, requestedCount: targetCount, placedCount: placed.length };
}

/* ==========================================================================
 * 3. VNÚTORNÝ OBJEMOVÝ GRADIENT (INŠPIROVANÝ PRÍLOHOU 1000028745.JPG)
 * ========================================================================== */

/**
 * Vyhodnotí RGB farbu v lokálnom bode tvaru (lx, ly) s lokálnou vzdialenosťou `localD`.
 * Pri `applyRimShading = false` (pre `soft-merge`) sa tieňovanie okraja aplikuje až
 * globálne na zlúčenú kontúru `minD`, aby v krčku prieniku nevznikal tmavý šev!
 */
function evalShapeColorRGB(shape, lx, ly, localD, params, applyRimShading) {
  const { hl, ht, cLeft, cMid, cRight, cGlow, glowOffX, glowOffY } = shape;
  const style = params.gradientStyle || 'mesh-glow';
  const glowAmp = clamp((params.innerGlow ?? 54) / 100, 0, 1);
  const volAmp = clamp((params.volume3D ?? 60) / 100, 0, 1);

  const u = clamp((lx / Math.max(1, hl)) * 0.5 + 0.5, 0, 1); // 0 vľavo .. 1 vpravo
  const v = clamp((ly / Math.max(1, ht)) * 0.5 + 0.5, 0, 1); // 0 hore .. 1 dole

  let r, g, b;

  if (style === 'linear-along') {
    if (u < 0.5) {
      const t = u * 2;
      r = lerp(cLeft[0], cMid[0], t);
      g = lerp(cLeft[1], cMid[1], t);
      b = lerp(cLeft[2], cMid[2], t);
    } else {
      const t = (u - 0.5) * 2;
      r = lerp(cMid[0], cRight[0], t);
      g = lerp(cMid[1], cRight[1], t);
      b = lerp(cMid[2], cRight[2], t);
    }
  } else if (style === 'linear-across') {
    if (v < 0.5) {
      const t = v * 2;
      r = lerp(cLeft[0], cMid[0], t);
      g = lerp(cLeft[1], cMid[1], t);
      b = lerp(cLeft[2], cMid[2], t);
    } else {
      const t = (v - 0.5) * 2;
      r = lerp(cMid[0], cRight[0], t);
      g = lerp(cMid[1], cRight[1], t);
      b = lerp(cMid[2], cRight[2], t);
    }
  } else if (style === 'radial-core') {
    const rNorm = clamp(Math.hypot(lx / Math.max(1, hl), ly / Math.max(1, ht)), 0, 1);
    const tCore = Math.pow(rNorm, 0.9);
    if (tCore < 0.55) {
      const t = tCore / 0.55;
      r = lerp(cGlow[0], cMid[0], t);
      g = lerp(cGlow[1], cMid[1], t);
      b = lerp(cGlow[2], cMid[2], t);
    } else {
      const t = (tCore - 0.55) / 0.45;
      r = lerp(cMid[0], cLeft[0], t);
      g = lerp(cMid[1], cLeft[1], t);
      b = lerp(cMid[2], cLeft[2], t);
    }
  } else {
    // 'mesh-glow': viacbodový objemový airbrush prechod + žiarivé konce a jadro (ako v prílohe!)
    // Hladký S-prechod z ľavého ohniska cez stred k pravému ohnisku
    const su = u * u * (3 - 2 * u);
    const wLeft = Math.pow(Math.max(0, 1 - su * 1.45), 1.6);
    const wRight = Math.pow(Math.max(0, (su - 0.31) * 1.45), 1.6);
    const wMid = Math.max(0.18, 1 - Math.abs(su - 0.5) * 1.75);
    const wSum = wLeft + wMid + wRight;
    r = (cLeft[0] * wLeft + cMid[0] * wMid + cRight[0] * wRight) / wSum;
    g = (cLeft[1] * wLeft + cMid[1] * wMid + cRight[1] * wRight) / wSum;
    b = (cLeft[2] * wLeft + cMid[2] * wMid + cRight[2] * wRight) / wSum;

    // Žiarivé vnútorné ohnisko (airbrush orb glow)
    if (glowAmp > 0.01) {
      const gd = Math.hypot((lx - glowOffX) / Math.max(1, hl * 0.72), (ly - glowOffY) / Math.max(1, ht * 0.85));
      const gWeight = Math.exp(-gd * gd * 2.15) * glowAmp * 0.72;
      // Jemné presvetlenie stredu ohniska do pastelovej žiary
      const gR = lerp(cGlow[0], 255, 0.24 * glowAmp);
      const gG = lerp(cGlow[1], 255, 0.24 * glowAmp);
      const gB = lerp(cGlow[2], 255, 0.24 * glowAmp);
      r = lerp(r, gR, gWeight);
      g = lerp(g, gG, gWeight);
      b = lerp(b, gB, gWeight);
    }
  }

  // Jemný valcový 3D lesk & tieňovanie okraja (pri soft-merge sa rim tieň rieši až na zlúčenom SDF)
  if (volAmp > 0.01) {
    // Mäkký horný lesk (svetlo zhora-zľava)
    const sheen = Math.pow(clamp(1 - v, 0, 1), 2.0) * volAmp * 0.22;
    r = lerp(r, 255, sheen);
    g = lerp(g, 255, sheen);
    b = lerp(b, 255, sheen);

    if (applyRimShading) {
      const depth = clamp(-localD / Math.max(2, ht * 0.72), 0, 1);
      // Jemný tmavší valcový obrys pri hrane + hlbší spodný tieň
      const rimDark = Math.pow(1 - depth, 2.1) * volAmp * 0.34;
      const botShade = Math.pow(v, 2.2) * volAmp * 0.16;
      const mul = clamp(1 - rimDark - botShade, 0.52, 1.0);
      r *= mul;
      g *= mul;
      b *= mul;
    }
  }

  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}

/* ==========================================================================
 * 4. RASTERIZÁCIA VŠETKÝCH 3 REŽIMOV (OVERLAP / SOFT-MERGE / NON-OVERLAP)
 * ========================================================================== */

/** Vykreslí jeden tvar priamo do `data` (režimy `overlap` a `non-overlap`) */
function rasterizeSingleShapeDirect(data, W, H, shape, params, scaleF, withShadow) {
  const aa = Math.max(0.85, 1.0 * scaleF);
  const invScaleF = 1 / Math.max(0.25, scaleF);
  const grainAmp = clamp((params.grain ?? 16) / 100, 0, 1);
  const shadowAmp = withShadow ? clamp((params.contactShadow ?? 22) / 100, 0, 1) : 0;
  const shadowPad = shadowAmp > 0.01 ? Math.ceil(16 * scaleF) : 0;
  const shadowOffY = 4.5 * scaleF;
  const shadowBlur = Math.max(2, 11 * scaleF);

  const pad = Math.ceil(aa + shadowPad + 2);
  const x0 = Math.max(0, Math.floor(shape.cx - shape.extX - pad));
  const x1 = Math.min(W - 1, Math.ceil(shape.cx + shape.extX + pad));
  const y0 = Math.max(0, Math.floor(shape.cy - shape.extY - pad));
  const y1 = Math.min(H - 1, Math.ceil(shape.cy + shape.extY + pad));

  for (let iy = y0; iy <= y1; iy++) {
    const py = iy + 0.5;
    const dy = py - shape.cy;
    const rowOff = iy * W;
    for (let ix = x0; ix <= x1; ix++) {
      const px = ix + 0.5;
      const dx = px - shape.cx;
      const lx = dx * shape.cosA + dy * shape.sinA;
      const ly = -dx * shape.sinA + dy * shape.cosA;
      const d = evalShapeLocalSDF(shape, lx, ly);

      // 1. Voliteľný jemný kontaktný tieň pod prekrývajúcim sa tvarom
      if (shadowAmp > 0.01 && d > -aa && d < shadowBlur + shadowOffY) {
        const dyS = py - (shape.cy + shadowOffY);
        const lxS = dx * shape.cosA + dyS * shape.sinA;
        const lyS = -dx * shape.sinA + dyS * shape.cosA;
        const dS = evalShapeLocalSDF(shape, lxS, lyS);
        if (dS < shadowBlur) {
          const j = (rowOff + ix) * 4;
          const dstA = data[j + 3] / 255;
          if (dstA > 0.02) {
            const sFac = (1 - smoothstep(-shadowBlur * 0.2, shadowBlur, dS)) * shadowAmp * 0.42;
            const mul = 1 - sFac;
            data[j]     = Math.round(data[j] * mul);
            data[j + 1] = Math.round(data[j + 1] * mul);
            data[j + 2] = Math.round(data[j + 2] * mul);
          }
        }
      }

      if (d > aa) continue;
      const a = 1 - smoothstep(-aa, aa, d);
      if (a < 0.004) continue;

      let [r, g, b] = evalShapeColorRGB(shape, lx, ly, d, params, true);
      if (grainAmp > 0.01) {
        const gn = posterCrispGrain(ix, iy, invScaleF) * grainAmp * 26;
        r = clamp(r + gn, 0, 255);
        g = clamp(g + gn, 0, 255);
        b = clamp(b + gn, 0, 255);
      }

      const j = (rowOff + ix) * 4;
      const oldA = data[j + 3] / 255;
      if (a >= 0.996 || oldA < 0.004) {
        data[j] = Math.round(r);
        data[j + 1] = Math.round(g);
        data[j + 2] = Math.round(b);
        data[j + 3] = Math.round(a * 255);
      } else {
        const inv = 1 - a;
        const outA = a + oldA * inv;
        data[j]     = Math.round((r * a + data[j] * oldA * inv) / outA);
        data[j + 1] = Math.round((g * a + data[j + 1] * oldA * inv) / outA);
        data[j + 2] = Math.round((b * a + data[j + 2] * oldA * inv) / outA);
        data[j + 3] = Math.round(outA * 255);
      }
    }
  }
}

/** Zapíše jeden tvar do `minD` a `data` (RGB) cez polynomial smooth-min (`soft-merge`) */
function accumulateShapeSoftMerge(data, minD, W, H, shape, params, kPx, aa) {
  const pad = Math.ceil(kPx + aa + 3);
  const x0 = Math.max(0, Math.floor(shape.cx - shape.extX - pad));
  const x1 = Math.min(W - 1, Math.ceil(shape.cx + shape.extX + pad));
  const y0 = Math.max(0, Math.floor(shape.cy - shape.extY - pad));
  const y1 = Math.min(H - 1, Math.ceil(shape.cy + shape.extY + pad));

  const invK = kPx > 0.5 ? (1 / kPx) : 0;

  for (let iy = y0; iy <= y1; iy++) {
    const py = iy + 0.5;
    const dy = py - shape.cy;
    const rowOff = iy * W;
    for (let ix = x0; ix <= x1; ix++) {
      const px = ix + 0.5;
      const dx = px - shape.cx;
      const lx = dx * shape.cosA + dy * shape.sinA;
      const ly = -dx * shape.sinA + dy * shape.cosA;
      const d = evalShapeLocalSDF(shape, lx, ly);
      if (d > kPx + aa + 1) continue;

      const pIdx = rowOff + ix;
      const dOld = minD[pIdx];
      const j = pIdx * 4;

      if (dOld > 1e5) {
        minD[pIdx] = d;
        const [r, g, b] = evalShapeColorRGB(shape, lx, ly, d, params, false);
        data[j] = Math.round(r);
        data[j + 1] = Math.round(g);
        data[j + 2] = Math.round(b);
      } else if (invK === 0) {
        if (d < dOld) {
          minD[pIdx] = d;
          const [r, g, b] = evalShapeColorRGB(shape, lx, ly, d, params, false);
          data[j] = Math.round(r);
          data[j + 1] = Math.round(g);
          data[j + 2] = Math.round(b);
        }
      } else {
        const h = clamp(0.5 + 0.5 * (dOld - d) * invK, 0, 1);
        if (h <= 0.0005) continue;
        minD[pIdx] = lerp(dOld, d, h) - kPx * h * (1 - h);

        const [r, g, b] = evalShapeColorRGB(shape, lx, ly, d, params, false);
        const w = h * h * (3 - 2 * h);
        data[j]     = Math.round(data[j]     + (r - data[j])     * w);
        data[j + 1] = Math.round(data[j + 1] + (g - data[j + 1]) * w);
        data[j + 2] = Math.round(data[j + 2] + (b - data[j + 2]) * w);
      }
    }
  }
}

/** Finálny priechod pre `soft-merge`: ostrá antialiasovaná kontúra + jednotný 3D rim + zrno */
function finalizeSoftMergeAlpha(data, minD, W, H, params, scaleF, aa) {
  const volAmp = clamp((params.volume3D ?? 60) / 100, 0, 1);
  const grainAmp = clamp((params.grain ?? 16) / 100, 0, 1);
  const invScaleF = 1 / Math.max(0.25, scaleF);
  const rimBand = Math.max(4, (params.baseSize ?? 78) * 0.36 * scaleF);
  const invRim = 1 / rimBand;
  const size = W * H;

  for (let i = 0; i < size; i++) {
    const d = minD[i];
    const j = i * 4;
    if (d > aa) {
      data[j + 3] = 0;
      continue;
    }

    const alpha = 1 - smoothstep(-aa, aa, d);
    let r = data[j], g = data[j + 1], b = data[j + 2];

    if (volAmp > 0.01) {
      const depth = clamp(-d * invRim, 0, 1);
      const rimDark = Math.pow(1 - depth, 2.2) * volAmp * 0.34;
      const mul = 1 - rimDark;
      r *= mul; g *= mul; b *= mul;
    }

    if (grainAmp > 0.01) {
      const ix = i % W;
      const iy = (i / W) | 0;
      const gn = posterCrispGrain(ix, iy, invScaleF) * grainAmp * 26;
      r += gn; g += gn; b += gn;
    }

    data[j]     = clamp(Math.round(r), 0, 255);
    data[j + 1] = clamp(Math.round(g), 0, 255);
    data[j + 2] = clamp(Math.round(b), 0, 255);
    data[j + 3] = clamp(Math.round(alpha * 255), 0, 255);
  }
}

/**
 * Rýchly synchrónny render vrstvy Tvary po trase pre náhľad (W × H).
 */
export function renderShapesLayerToCanvas(layer, points, W, H, scaleF) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!points || points.length < 2) {
    return { canvas: outCanvas, placedCount: 0, requestedCount: layer.params?.count ?? 14 };
  }

  const params = { ...getDefaultShapesParams(), ...(layer.params || {}) };
  const stops = resolvePaletteStops(params);
  const enabledStops = params.enabledStops || [true, true, true, true];
  const { shapes, requestedCount, placedCount } = layoutShapesAlongRoute(points, params, scaleF, stops, enabledStops);

  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(W, H);
  const data = imgData.data;

  const layoutMode = params.layoutMode || 'non-overlap';
  const ordered = (layoutMode === 'overlap' && params.drawOrder === 'end-to-start')
    ? shapes.slice().reverse()
    : shapes;

  if (layoutMode === 'soft-merge') {
    const minD = new Float32Array(W * H);
    minD.fill(1e6);
    const kPx = clamp(params.mergeSmoothness ?? 34, 2, 160) * scaleF;
    const aa = Math.max(0.85, 1.0 * scaleF);

    for (let i = 0; i < ordered.length; i++) {
      accumulateShapeSoftMerge(data, minD, W, H, ordered[i], params, kPx, aa);
    }
    finalizeSoftMergeAlpha(data, minD, W, H, params, scaleF, aa);
  } else {
    const withShadow = layoutMode === 'overlap';
    for (let i = 0; i < ordered.length; i++) {
      rasterizeSingleShapeDirect(data, W, H, ordered[i], params, scaleF, withShadow && i > 0);
    }
  }

  ctx.putImageData(imgData, 0, 0);
  return { canvas: outCanvas, placedCount, requestedCount };
}

/**
 * Chunkovaný asynchrónny render pre plný ISO B1 export (150–300 DPI) bez zasekávania UI.
 */
export function renderShapesLayerAsync(layer, points, W, H, scaleF, { onProgress = null, isCancelled = null } = {}) {
  return new Promise((resolve, reject) => {
    const outCanvas = document.createElement('canvas');
    outCanvas.width = W;
    outCanvas.height = H;
    if (!points || points.length < 2) {
      resolve(outCanvas);
      return;
    }

    const params = { ...getDefaultShapesParams(), ...(layer.params || {}) };
    const stops = resolvePaletteStops(params);
    const enabledStops = params.enabledStops || [true, true, true, true];
    const { shapes } = layoutShapesAlongRoute(points, params, scaleF, stops, enabledStops);

    const ctx = outCanvas.getContext('2d');
    const imgData = ctx.createImageData(W, H);
    const data = imgData.data;

    const layoutMode = params.layoutMode || 'non-overlap';
    const ordered = (layoutMode === 'overlap' && params.drawOrder === 'end-to-start')
      ? shapes.slice().reverse()
      : shapes;

    const isSoftMerge = layoutMode === 'soft-merge';
    const minD = isSoftMerge ? new Float32Array(W * H).fill(1e6) : null;
    const kPx = clamp(params.mergeSmoothness ?? 34, 2, 160) * scaleF;
    const aa = Math.max(0.85, 1.0 * scaleF);
    const withShadow = layoutMode === 'overlap';

    let cursor = 0;
    const total = Math.max(1, ordered.length);

    function step() {
      if (isCancelled && isCancelled()) {
        outCanvas.width = 0; outCanvas.height = 0;
        reject(new Error('CANCELLED'));
        return;
      }
      const t0 = performance.now();
      while (cursor < ordered.length && performance.now() - t0 < 24) {
        if (isSoftMerge) {
          accumulateShapeSoftMerge(data, minD, W, H, ordered[cursor], params, kPx, aa);
        } else {
          rasterizeSingleShapeDirect(data, W, H, ordered[cursor], params, scaleF, withShadow && cursor > 0);
        }
        cursor += 1;
      }

      if (onProgress) onProgress(Math.min(92, Math.round((cursor / total) * 92)));

      if (cursor < ordered.length) {
        requestAnimationFrame(step);
      } else {
        if (isSoftMerge) {
          finalizeSoftMergeAlpha(data, minD, W, H, params, scaleF, aa);
        }
        ctx.putImageData(imgData, 0, 0);
        if (onProgress) onProgress(100);
        resolve(outCanvas);
      }
    }
    requestAnimationFrame(step);
  });
}

export const shapesLayerPlugin = {
  id: 'shapes',
  name: 'Tvary po trase (Pilulky)',
  description: 'Pilulky a geometrické tvary s objemovým gradientom a mäkkým SDF prienikom',
  order: 36,
  params: [],
  renderToCanvas: renderShapesLayerToCanvas,
  renderAsync: renderShapesLayerAsync
};

export function register(registry) {
  registry.registerLayerType(shapesLayerPlugin);
}
