/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Posun blokov (GPX)
 * Geometrické posúvanie súvislých blokov/pásov podkladu definovaných
 * priamo rýchlosťou, smerom a zvolenou dĺžkou segmentu GPX trasy
 * (bez mriežkových štvorcov — čisté architektonické rezy prechodovej štrbiny)
 * ========================================================================== */

import { clamp, lerp, hash2D, getPointMetricNorm } from '../../core/utils.js?v=2.10.1';
import { resolveBladeGeometry } from '../../core/slit-geometry.js';

function sampleCrispRgba(buf, W, H, x, y, edgeMode, out) {
  let sx = Math.round(x);
  let sy = Math.round(y);
  if (edgeMode === 'wrap') {
    sx = ((sx % W) + W) % W;
    sy = ((sy % H) + H) % H;
  } else if (edgeMode === 'cut-gap') {
    if (sx < 0 || sx >= W || sy < 0 || sy >= H) {
      out[0] = 0; out[1] = 0; out[2] = 0; out[3] = 0;
      return;
    }
  } else {
    sx = clamp(sx, 0, W - 1);
    sy = clamp(sy, 0, H - 1);
  }
  const j = (sy * W + sx) * 4;
  out[0] = buf[j];
  out[1] = buf[j + 1];
  out[2] = buf[j + 2];
  out[3] = buf[j + 3];
}

/**
 * Rozdelí GPX trasu na súvislé blokové segmenty.
 * Dĺžku segmentu určuje posuvník `segmentLength` (%) a rýchlosť GPX:
 * rýchle úseky vytvárajú širšie monolitické bloky, pomalé technické pasáže hustejšie rezy.
 */
function buildGpxSegments(sim) {
  const pts = sim.points;
  const n = pts ? pts.length : 0;
  const ptToSeg = new Map();
  const segByIndex = new Int32Array(Math.max(1, n));
  const segments = [];

  if (n < 2) {
    return { segments, segByIndex, ptToSeg };
  }

  const bp = sim.cfg.brushParams || {};
  const segLenPct = clamp(bp.segmentLength ?? 8, 1, 40) / 100;
  const speedToBlock = clamp((bp.speedToBlock ?? 70) / 100, 0, 1);
  const areaCoverage = clamp((bp.areaCoverage ?? 65) / 100, 0.05, 1.0);
  const modMetric = sim.cfg.modMetric || 'speed';
  const modDepth = (modMetric === 'manual' || (modMetric === 'hr' && !sim.hasHr))
    ? 0
    : clamp((sim.cfg.modDepth ?? 65) / 100, 0, 1);

  const targetPtsPerSeg = Math.max(4, n * segLenPct);
  const seedOffset = Math.round((sim.cfg.retention ?? 84) * 11 + (sim.cfg.pickup ?? 78) * 5);

  let segStart = 0;
  let accum = 0;
  let segId = 0;

  const finalizeSegment = (iStart, iEnd) => {
    const count = Math.max(1, iEnd - iStart + 1);
    let sumSpeed = 0;
    let sumMetric = 0;
    let sumCx = 0;
    let sumCy = 0;

    for (let i = iStart; i <= iEnd; i++) {
      const p = pts[i];
      sumSpeed += (p.nSpeed ?? 0.5);
      sumMetric += getPointMetricNorm(p, modMetric);
      sumCx += p.cx;
      sumCy += p.cy;
      segByIndex[i] = segId;
      ptToSeg.set(p, segId);
    }

    const avgSpeed = sumSpeed / count;
    const avgMetric = sumMetric / count;
    const midCx = sumCx / count;
    const midCy = sumCy / count;

    // Čistý smer pohybu GPX trasy v rámci tohto segmentu (štart -> koniec bloku)
    const pA = pts[iStart];
    const pB = pts[iEnd];
    const gpxDx = pB.cx - pA.cx;
    const gpxDy = pB.cy - pA.cy;
    const gpxLen = Math.hypot(gpxDx, gpxDy) || 1;
    const gpxUx = gpxDx / gpxLen;
    const gpxUy = gpxDy / gpxLen;

    // Rozhodnutie, či sa tento blok posunie (podľa posuvníka Podiel posunutej plochy)
    // Prioritu majú rýchlejšie / dynamickejšie segmenty, pričom 100 % posunie úplne všetky
    const h = hash2D(segId * 17 + seedOffset, Math.round(avgSpeed * 97) + 3);
    const speedBias = lerp(1.0, 0.55 + avgSpeed * 0.9, speedToBlock * 0.45);
    const active = areaCoverage >= 0.995 ? true : (h <= clamp(areaCoverage * speedBias, 0.04, 1.0));

    // Efektívna intenzita posunu (kombinácia GPX rýchlosti + zvolenej modulačnej metriky)
    const speedStrength = lerp(0.55, 0.2 + avgSpeed * 1.15, speedToBlock);
    const metricStrength = lerp(1.0, 0.3 + avgMetric * 1.15, modDepth * 0.65);
    const intensity = clamp(speedStrength * metricStrength, 0.08, 1.65);

    segments.push({
      id: segId,
      iStart,
      iEnd,
      avgSpeed,
      avgMetric,
      midCx,
      midCy,
      gpxUx,
      gpxUy,
      active,
      intensity
    });
    segId += 1;
  };

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    // Rýchle GPX úseky akumulujú pomalšie -> výsledný blok je väčší / dlhší;
    // pomalé technické pasáže akumulujú rýchlejšie -> hustejšie, užšie bloky
    const spdFactor = lerp(1.0, 1.75 - (p.nSpeed ?? 0.5) * 1.25, speedToBlock);
    accum += spdFactor;

    const isLast = (i === n - 1);
    if ((accum >= targetPtsPerSeg && i > segStart + 1) || isLast) {
      finalizeSegment(segStart, i);
      segStart = i + 1;
      accum = 0;
    }
  }

  return { segments, segByIndex, ptToSeg };
}

export const ivesFragmentBrush = {
  id: 'ives-fragment',
  name: 'Posun blokov (GPX)',
  description: 'Geometrické bloky riadené rýchlosťou a trasou GPX',
  order: 45,
  depositScale: 1.0,
  needsBgSource: true,
  params: [
    { key: 'segmentLength',   label: 'Dĺžka GPX segmentu (veľkosť bloku)',  type: 'range', min: 1,   max: 40,  step: 1, default: 8,   unit: '%' },
    { key: 'speedToBlock',    label: 'Vplyv rýchlosti GPX na bloky',        type: 'range', min: 0,   max: 100, step: 2, default: 70,  unit: '%' },
    { key: 'horizontalForce', label: 'Horizontálna sila prechodovej štrbiny',type: 'range', min: 0,  max: 80,  step: 1, default: 22,  unit: '%' },
    { key: 'areaCoverage',    label: 'Podiel posunutej plochy',             type: 'range', min: 10,  max: 100, step: 1, default: 65,  unit: '%' },
    { key: 'slabWidth',       label: 'Šírka záberu bloku (% šírky plátna)', type: 'range', min: 15,  max: 100, step: 1, default: 100, unit: '%' },
    {
      key: 'directionMode', label: 'Smer geometrického posunu', type: 'select', default: 'gpx-dir',
      options: [
        { value: 'gpx-dir',   label: 'Podľa smeru GPX trasy (vľavo / vpravo)' },
        { value: 'alternate', label: 'Striedavo (+ / − na každom reze)' },
        { value: 'positive',  label: 'Jednosmerne (+)' },
        { value: 'negative',  label: 'Jednosmerne (−)' }
      ]
    },
    { key: 'stepQuantize',    label: 'Geometrické kroky (0 = plynulé)',     type: 'range', min: 0,   max: 12,  step: 1, default: 4,   unit: '×' },
    { key: 'verticalOffset',  label: 'Pozdĺžny odskok v smere pohybu',      type: 'range', min: -30, max: 30,  step: 1, default: 0,   unit: '%' },
    {
      key: 'edgeMode', label: 'Okraje & špáry rezu', type: 'select', default: 'wrap',
      options: [
        { value: 'wrap',    label: 'Cyklický posun (bez dier)' },
        { value: 'cut-gap', label: 'Odkrytá špára papiera (kolážový rez)' },
        { value: 'clamp',   label: 'Natiahnutý okrajový pixel' }
      ]
    },
    { key: 'cutLine', label: 'Jemný rys na hrane rezu', type: 'range', min: 0, max: 100, step: 5, default: 0, unit: '%' }
  ],

  onInit(sim) {
    const built = buildGpxSegments(sim);
    sim.gpxSegments = built.segments;
    sim.gpxSegByIndex = built.segByIndex;
    sim.gpxPtToSeg = built.ptToSeg;

    // Pamäť naposledy zapísaného segmentu na pixeli (-1 = nedotknutý pixel)
    sim.blockLastSeg = new Int16Array(sim.W * sim.H);
    sim.blockLastSeg.fill(-1);
    sim.blockActiveSegId = -1;
  },

  /** Vypočíta presný geometrický posun (dx, dy) pre daný GPX segment a geometriu čepele */
  _computeSegmentShift(seg, sim, bladeUx, bladeUy) {
    const bp = sim.cfg.brushParams || {};
    const hForcePct = clamp((bp.horizontalForce ?? 22) / 100, 0, 1.0);
    const vOffPct = clamp((bp.verticalOffset ?? 0) / 100, -0.5, 0.5);
    const quant = Math.round(bp.stepQuantize ?? 4);
    const dirMode = bp.directionMode || 'gpx-dir';

    // Smer pozdĺž čepele (pri 90° štrbine čisto horizontálne)
    let sign = 1;
    if (dirMode === 'gpx-dir') {
      const projOnBlade = seg.gpxUx * bladeUx + seg.gpxUy * bladeUy;
      sign = Math.abs(projOnBlade) > 0.08 ? (projOnBlade >= 0 ? 1 : -1) : ((seg.id % 2 === 0) ? 1 : -1);
    } else if (dirMode === 'alternate') {
      sign = (seg.id % 2 === 0) ? 1 : -1;
    } else if (dirMode === 'negative') {
      sign = -1;
    }

    // Dĺžka posunu ako % rozmeru plátna riadená rýchlosťou GPX
    const baseSpan = Math.max(sim.W, sim.H);
    let rawLat = baseSpan * hForcePct * seg.intensity;

    if (quant >= 2) {
      const maxLat = Math.max(1, baseSpan * hForcePct * 1.45);
      const stepUnit = maxLat / quant;
      const snappedSteps = Math.max(1, Math.round(rawLat / stepUnit));
      rawLat = snappedSteps * stepUnit;
    }

    const latShift = rawLat * sign;
    const travelShift = Math.min(sim.W, sim.H) * vOffPct * seg.intensity;

    // Kolmica na čepeľ = smer pohybu štrbiny
    const travelUx = -bladeUy;
    const travelUy = bladeUx;

    return {
      dx: bladeUx * latShift + travelUx * travelShift,
      dy: bladeUy * latShift + travelUy * travelShift
    };
  },

  customSweep(sim, ctx) {
    const {
      prevB, currB, isCurvedArc, startCursor, endCursor,
      subSteps, drawRoute, hasBgSmear
    } = ctx;

    const segments = sim.gpxSegments;
    if (!segments || segments.length === 0) return;

    const { W, H, scaleF, scanner, cfg } = sim;
    const bp = cfg.brushParams || {};
    const bgPixels = sim.bgPixels;
    const bgSrc = sim.bgSourcePixels;
    const routePixels = sim.routePixels;
    const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
    const lastSeg = sim.blockLastSeg;
    const segByIndex = sim.gpxSegByIndex;
    const ptToSeg = sim.gpxPtToSeg;

    const slabWidthFrac = clamp((bp.slabWidth ?? 100) / 100, 0.1, 1.0);
    const edgeMode = bp.edgeMode || 'wrap';
    const cutLineAlpha = clamp((bp.cutLine ?? 0) / 100, 0, 1);
    const cutThick = Math.max(1, Math.round(scaleF));
    const isUnidir = cfg.scannerId === 'angled-linear' && cfg.scannerParams?.directionMode === 'unidirectional';

    const d0 = Math.hypot(currB.x0 - prevB.x0, currB.y0 - prevB.y0);
    const d1 = Math.hypot(currB.x1 - prevB.x1, currB.y1 - prevB.y1);
    const maxDisp = Math.max(d0, d1);
    // Husté krokovanie zaručí plný blok bez 1px dier pri ľubovoľnom uhle aj v B1 exporte
    const maxStepsCap = Math.max(96, Math.round(220 * scaleF));
    const sweepSteps = Math.max(subSteps, Math.min(maxStepsCap, Math.ceil(maxDisp * 1.65)));

    const rgbaTmp = new Float32Array(4);
    const shiftCache = new Map();

    for (let s = 1; s <= sweepSteps; s++) {
      const f = s / sweepSteps;
      let bx0, by0, bx1, by1, segId;

      if (isCurvedArc) {
        const curPos = lerp(startCursor, endCursor, f);
        const bCurr = (s === sweepSteps) ? currB : resolveBladeGeometry(sim, scanner, curPos, false);
        if (!bCurr) continue;
        bx0 = bCurr.x0; by0 = bCurr.y0; bx1 = bCurr.x1; by1 = bCurr.y1;
        const pIdxC = clamp(Math.floor(curPos), 0, segByIndex.length - 1);
        segId = segByIndex[pIdxC];
      } else {
        bx0 = lerp(prevB.x0, currB.x0, f); by0 = lerp(prevB.y0, currB.y0, f);
        bx1 = lerp(prevB.x1, currB.x1, f); by1 = lerp(prevB.y1, currB.y1, f);
        if (isUnidir) {
          const refPt = currB.pt;
          segId = (refPt && ptToSeg.has(refPt)) ? ptToSeg.get(refPt) : 0;
        } else {
          const curPos = (startCursor !== undefined && endCursor !== undefined)
            ? lerp(startCursor, endCursor, f)
            : sim.cursor;
          const pIdxC = clamp(Math.floor(curPos), 0, segByIndex.length - 1);
          segId = segByIndex[pIdxC];
        }
      }

      const seg = segments[clamp(segId, 0, segments.length - 1)];
      if (!seg) continue;

      const isNewSegEdge = (sim.blockActiveSegId !== -1 && sim.blockActiveSegId !== seg.id);
      sim.blockActiveSegId = seg.id;

      const bdx = bx1 - bx0;
      const bdy = by1 - by0;
      const bladeLen = Math.hypot(bdx, bdy) || 1;
      const bladeUx = bdx / bladeLen;
      const bladeUy = bdy / bladeLen;

      // Vypočítame konštantný posun (dx, dy) pre celý tento GPX segment
      let shift = null;
      if (seg.active) {
        shift = shiftCache.get(seg.id);
        if (!shift) {
          shift = this._computeSegmentShift(seg, sim, bladeUx, bladeUy);
          shiftCache.set(seg.id, shift);
        }
      }

      // Ak je šírka záberu bloku < 100 %, ukotvíme súvislý obdĺžnikový blok na ťažisku GPX segmentu
      let uMin = 0;
      let uMax = 1;
      if (slabWidthFrac < 0.995) {
        const anchorProj = ((seg.midCx - bx0) * bladeUx + (seg.midCy - by0) * bladeUy) / bladeLen;
        const halfW = slabWidthFrac * 0.5;
        uMin = clamp(anchorProj - halfW, 0, 1 - slabWidthFrac);
        uMax = clamp(uMin + slabWidthFrac, 0, 1);
      }

      // Hustota vzorkovania pozdĺž čepele (<= 0.72 px krok pre ostrý bezchybný rez)
      const kCount = Math.max(sim.bladeSamples, Math.min(12000, Math.ceil(bladeLen * 1.4)));
      const invK = kCount > 1 ? 1 / (kCount - 1) : 0;
      const kStart = Math.max(0, Math.floor(uMin * (kCount - 1)));
      const kEnd = Math.min(kCount - 1, Math.ceil(uMax * (kCount - 1)));

      for (let k = kStart; k <= kEnd; k++) {
        const u = k * invK;
        const px = bx0 + bdx * u;
        const py = by0 + bdy * u;
        const ix = px | 0;
        const iy = py | 0;
        if (ix < 0 || ix >= W || iy < 0 || iy >= H) continue;

        const pIdx = iy * W + ix;
        if (lastSeg[pIdx] === seg.id) continue;

        // Neaktívny (ukotvený) blok nechá podklad nedotknutý a zachová ostrú GPX stopu
        if (!shift) {
          if (drawRoute && routePixels && lastSeg[pIdx] === -1) {
            const rIdx = pIdx * 4;
            const rA = routePixels[rIdx + 3] / 255;
            if (rA > 0.01) {
              paintR[pIdx] = routePixels[rIdx];
              paintG[pIdx] = routePixels[rIdx + 1];
              paintB[pIdx] = routePixels[rIdx + 2];
              paintA[pIdx] = rA;
            }
          }
          continue;
        }

        lastSeg[pIdx] = seg.id;
        const srcX = ix - shift.dx;
        const srcY = iy - shift.dy;

        const isSideEdge = (slabWidthFrac < 0.995) && (k - kStart < cutThick || kEnd - k < cutThick);
        const isCutEdge = cutLineAlpha > 0.02 && (isNewSegEdge || isSideEdge);

        // 1. Ostrý geometrický posun podkladovej vrstvy (PNG / GPS Reliéf / Rozpitie / spodná Štrbina)
        if (hasBgSmear && bgPixels && bgSrc) {
          sampleCrispRgba(bgSrc, W, H, srcX, srcY, edgeMode, rgbaTmp);
          const j = pIdx * 4;
          if (isCutEdge) {
            const invC = 1 - cutLineAlpha * 0.55;
            bgPixels[j]     = rgbaTmp[0] * invC;
            bgPixels[j + 1] = rgbaTmp[1] * invC;
            bgPixels[j + 2] = rgbaTmp[2] * invC;
            bgPixels[j + 3] = Math.max(rgbaTmp[3], Math.round(cutLineAlpha * 165));
          } else {
            bgPixels[j]     = rgbaTmp[0];
            bgPixels[j + 1] = rgbaTmp[1];
            bgPixels[j + 2] = rgbaTmp[2];
            bgPixels[j + 3] = rgbaTmp[3];
          }
        }

        // 2. Rovnaký geometrický posun pre GPX pigment (ak je zapnutý drawRoute)
        if (drawRoute && routePixels) {
          sampleCrispRgba(routePixels, W, H, srcX, srcY, edgeMode, rgbaTmp);
          const rA = rgbaTmp[3] / 255;
          if (rA > 0.01) {
            paintR[pIdx] = rgbaTmp[0];
            paintG[pIdx] = rgbaTmp[1];
            paintB[pIdx] = rgbaTmp[2];
            paintA[pIdx] = rA;
          } else {
            paintA[pIdx] = 0;
          }
        }
      }
    }
  }
};

export function register(registry) {
  registry.registerBrush(ivesFragmentBrush);
}
