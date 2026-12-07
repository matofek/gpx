/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Kolmý profil (dynamická krivka, prechod od osi)
 * Žiadne laserové šmúhy — exaktná rasterizácia plynulej krivky s dynamickou
 * hrúbkou (podľa GPX metrík), kde sa farba plynulo alebo v krokoch mení
 * kolmo od stredovej osi (u = 0) až po vonkajší okraj krivky (u = 1).
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, smoothstep, catmullRom,
  hexToRgb, sampleColorStops, getPointMetricNorm, posterCrispGrain
} from '../../core/utils.js?v=2.10.1';
import { getScannerMaxCursor } from '../../core/slit-geometry.js';

function getActivePaletteStops(cfg) {
  const palKey = cfg.palette || 'swiss';
  if (palKey === 'custom' && cfg.customColors) {
    const c = cfg.customColors;
    return [
      hexToRgb(c.c0 || '#18181b'),
      hexToRgb(c.c1 || '#be123c'),
      hexToRgb(c.c2 || '#f97316'),
      hexToRgb(c.c3 || '#facc15')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

export const radialTonerBrush = {
  id: 'radial-toner',
  name: 'Kolmý profil',
  description: 'Dynamická krivka — prechod farby kolmo od osi po okraj',
  order: 55,
  depositScale: 1.0,
  ignoreMinDisp: true,
  supportsUnderlaySmear: false,
  needsRoutePixels: false,
  params: [
    { key: 'ribbonWidth', label: 'Základná hrúbka krivky', type: 'range', min: 8, max: 280, step: 2, default: 72, unit: ' px' },
    {
      key: 'thicknessMetric', label: 'Dynamickú hrúbku krivky riadi', type: 'select', default: 'speed',
      options: [
        { value: 'speed',     label: 'Rýchlosť (GPX km/h)' },
        { value: 'grade',     label: 'Sklon terénu (%)' },
        { value: 'ele',       label: 'Nadmorská výška (m)' },
        { value: 'hr',        label: 'Srdcový tep (HR bpm)' },
        { value: 'curvature', label: 'Krivosť zákrut (geometria)' },
        { value: 'manual',    label: 'Konštantná hrúbka' }
      ]
    },
    { key: 'thicknessDepth', label: 'Rozsah dynamickej hrúbky', type: 'range', min: 0, max: 100, step: 2, default: 75, unit: '%' },
    {
      key: 'gradientMode', label: 'Kolmý prechod farby v profile', type: 'select', default: 'axis-to-edge',
      options: [
        { value: 'axis-to-edge',        label: 'Od osi po okraj (Min → Max)' },
        { value: 'edge-to-axis',        label: 'Od okraja k osi (Max → Min)' },
        { value: 'across-profile',      label: 'Naprieč profilom (zľava doprava)' },
        { value: 'metric-core-to-edge', label: 'GPX metrika na osi → okraj (Min)' },
        { value: 'metric-core-to-max',  label: 'GPX metrika na osi → okraj (Max)' }
      ]
    },
    { key: 'gradientBias', label: 'Krivka prechodu (stred ↔ okraj)', type: 'range', min: 20, max: 300, step: 5, default: 100, unit: '%' },
    { key: 'colorSteps',   label: 'Kroky pásov (0 = plynulý prechod)', type: 'range', min: 0, max: 12, step: 1, default: 0, unit: '' },
    { key: 'tonerGrain',   label: 'Tonerové zrno v prechode (riso)',  type: 'range', min: 0, max: 100, step: 2, default: 28, unit: '%' },
    { key: 'edgeSoftness', label: 'Mäkkosť vonkajšieho okraja',       type: 'range', min: 0, max: 100, step: 2, default: 6,  unit: '%' },
    { key: 'asymmetry',    label: 'Asymetria profilu (−ľavá / +pravá)',type: 'range', min: -100, max: 100, step: 5, default: 0, unit: '%' },
    {
      key: 'crossingMode', label: 'Kríženie trasy cez samu seba', type: 'select', default: 'overpaint',
      options: [
        { value: 'overpaint', label: 'Prekrytie (novší úsek ponad starší)' },
        { value: 'merge',     label: 'Plynulé zliatie podľa vzdialenosti od osi' }
      ]
    }
  ],

  onInit(sim) {
    const size = sim.W * sim.H;
    // Per-pixel pamäť najmenšej normalizovanej vzdialenosti u (0 = os, 1 = okraj) a ID segmentu
    sim.ribbonMinU = new Float32Array(size);
    sim.ribbonMinU.fill(1e9);
    sim.ribbonSegId = new Int32Array(size);
    sim.ribbonSegId.fill(-1);
    sim.ribbonSegCounter = 0;
    sim.ribbonLastSpine = null;
    sim.ribbonLastIdx = -1;
  },

  customSweep(sim, ctx) {
    const { startCursor, endCursor, drawRoute, invScaleF } = ctx;
    if (!drawRoute) return;

    const pts = sim.points;
    if (!pts || pts.length < 2) return;

    const { W, H, scaleF, cfg } = sim;
    const bp = cfg.brushParams || {};

    const baseHalfPx = clamp(bp.ribbonWidth ?? 72, 4, 400) * 0.5 * scaleF;
    const thickMetric = bp.thicknessMetric || 'speed';
    const thickDepth = (thickMetric === 'manual' || (thickMetric === 'hr' && !sim.hasHr))
      ? 0
      : clamp((bp.thicknessDepth ?? 75) / 100, 0, 1);

    const gradientMode = bp.gradientMode || 'axis-to-edge';
    const gamma = clamp((bp.gradientBias ?? 100) / 100, 0.2, 3.0);
    const colorSteps = Math.round(clamp(bp.colorSteps ?? 0, 0, 12));
    const tonerGrain = clamp((bp.tonerGrain ?? 28) / 100, 0, 1);
    const edgeSoftFrac = clamp((bp.edgeSoftness ?? 6) / 100, 0, 0.95);
    const asym = clamp((bp.asymmetry ?? 0) / 100, -1, 1);
    const crossingMode = bp.crossingMode || 'overpaint';

    // Globálne modulačné posuvníky vrstvy (šírka / hrúbka / krytie) zostávajú rešpektované
    const globalWidthMetric = cfg.widthMetric || 'manual';
    const globalWidthDepth = (globalWidthMetric === 'manual' || (globalWidthMetric === 'hr' && !sim.hasHr))
      ? 0
      : clamp((cfg.widthDepth ?? 0) / 100, 0, 1);
    const masterOpacity = clamp((cfg.pickup ?? 78) / 100 * 1.15, 0.15, 1.0);
    const colorMetric = cfg.colorMetric || 'grade';
    const stops = getActivePaletteStops(cfg);
    const enabledStops = cfg.enabledStops || [true, true, true, true];

    const leftScale = clamp(1 - asym, 0.12, 1.88);
    const rightScale = clamp(1 + asym, 0.12, 1.88);
    const aaPx = Math.max(0.75, 0.85 * scaleF);

    // Namapovanie kurzora skenera na súvislý rozsah indexov GPX krivky
    const nPts = pts.length;
    const isUnidir = cfg.scannerId === 'angled-linear' && cfg.scannerParams?.directionMode === 'unidirectional';
    let cStart, cEnd;

    if (!isUnidir && startCursor !== undefined && endCursor !== undefined) {
      cStart = clamp(startCursor, 0, nPts - 1);
      cEnd = clamp(endCursor, 0, nPts - 1);
    } else {
      const maxC = Math.max(1, getScannerMaxCursor(sim, sim.scanner));
      const f0 = clamp((startCursor ?? 0) / maxC, 0, 1);
      const f1 = clamp((endCursor ?? maxC) / maxC, 0, 1);
      cStart = f0 * (nPts - 1);
      cEnd = f1 * (nPts - 1);
    }

    // Nadviažeme presne tam, kde sme skončili v predošlom kroku (žiadne medzery ani preskakovanie)
    if (sim.ribbonLastIdx >= 0) {
      cStart = Math.min(cStart, sim.ribbonLastIdx);
    }
    if (cEnd <= cStart + 1e-5) return;

    // Vypočítame dĺžku oblúka pre jemné Catmull-Rom vzorkovanie (~2.4 px krok)
    const iStart = clamp(Math.floor(cStart), 0, nPts - 2);
    const iEnd = clamp(Math.ceil(cEnd), iStart + 1, nPts - 1);
    let arcPx = 0;
    for (let i = iStart + 1; i <= iEnd; i++) {
      arcPx += Math.hypot(pts[i].cx - pts[i - 1].cx, pts[i].cy - pts[i - 1].cy);
    }
    const targetSegPx = Math.max(1.8, 2.4 * scaleF);
    const steps = Math.max(1, Math.min(Math.round(400 * scaleF), Math.ceil(arcPx / targetSegPx)));

    const sampleSpine = (cur) => {
      const i0 = Math.min(nPts - 2, Math.floor(cur));
      const i1 = i0 + 1;
      const f = cur - i0;
      const a = pts[i0], b = pts[i1];
      const p0 = pts[Math.max(0, i0 - 1)], p3 = pts[Math.min(nPts - 1, i1 + 1)];

      const x = catmullRom(p0.cx, a.cx, b.cx, p3.cx, f);
      const y = catmullRom(p0.cy, a.cy, b.cy, p3.cy, f);

      const tNorm = lerp(getPointMetricNorm(a, thickMetric), getPointMetricNorm(b, thickMetric), f);
      let r = baseHalfPx * lerp(1.0, 0.14 + tNorm * 1.72, thickDepth);

      if (globalWidthDepth > 0.001) {
        const gwNorm = lerp(getPointMetricNorm(a, globalWidthMetric), getPointMetricNorm(b, globalWidthMetric), f);
        r *= lerp(1.0, 0.2 + gwNorm * 1.4, globalWidthDepth);
      }
      r = Math.max(1.5 * scaleF, r);

      const cNorm = lerp(getPointMetricNorm(a, colorMetric), getPointMetricNorm(b, colorMetric), f);
      return {
        x, y,
        rL: r * leftScale,
        rR: r * rightScale,
        cNorm
      };
    };

    const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
    const minUArr = sim.ribbonMinU;
    const segIdArr = sim.ribbonSegId;

    // Prah počtu sub-segmentov, po ktorom považujeme prechod za reálne kríženie trasy (nie spoj)
    const selfOverlapGap = Math.max(14, Math.ceil((baseHalfPx * 2.2) / targetSegPx));

    let prevS = sim.ribbonLastSpine || sampleSpine(cStart);

    for (let s = 1; s <= steps; s++) {
      const cur = lerp(cStart, cEnd, s / steps);
      const currS = sampleSpine(cur);

      const sdx = currS.x - prevS.x;
      const sdy = currS.y - prevS.y;
      const segLen = Math.hypot(sdx, sdy);
      if (segLen < 0.05) {
        prevS = currS;
        continue;
      }

      const ux = sdx / segLen;
      const uy = sdy / segLen;
      const segNo = sim.ribbonSegCounter++;

      const maxR = Math.max(prevS.rL, prevS.rR, currS.rL, currS.rR) + aaPx + 1.5;
      const x0 = Math.max(0, Math.floor(Math.min(prevS.x, currS.x) - maxR));
      const x1 = Math.min(W - 1, Math.ceil(Math.max(prevS.x, currS.x) + maxR));
      const y0 = Math.max(0, Math.floor(Math.min(prevS.y, currS.y) - maxR));
      const y1 = Math.min(H - 1, Math.ceil(Math.max(prevS.y, currS.y) + maxR));

      for (let iy = y0; iy <= y1; iy++) {
        const py = iy + 0.5;
        const vy = py - prevS.y;
        const rowOff = iy * W;

        for (let ix = x0; ix <= x1; ix++) {
          const px = ix + 0.5;
          const vx = px - prevS.x;

          // Presná kolmá projekcia pixelu na úsečku osi krivky
          const proj = vx * ux + vy * uy;
          const t = clamp(proj / segLen, 0, 1);
          const qx = prevS.x + ux * (t * segLen);
          const qy = prevS.y + uy * (t * segLen);

          const dx = px - qx;
          const dy = py - qy;
          const dist = Math.hypot(dx, dy);

          // Určenie strany krivky (ľavá = -1, pravá = +1)
          const cross = ux * dy - uy * dx;
          const side = cross >= 0 ? 1 : -1;
          const localR = side < 0 ? lerp(prevS.rL, currS.rL, t) : lerp(prevS.rR, currS.rR, t);

          if (dist > localR + aaPx) continue;

          // Normalizovaná kolmá súradnica: u = 0 na osi krivky, u = 1 na vonkajšom okraji
          const u = clamp(dist / Math.max(0.5, localR), 0, 1);
          const pIdx = rowOff + ix;
          const prevSeg = segIdArr[pIdx];
          const isDistantCrossing = (prevSeg >= 0 && (segNo - prevSeg) >= selfOverlapGap);

          // Zabraňuje akémukoľvek hromadeniu / laserovému prepaľovaniu na spojoch a zákrutách
          if (prevSeg >= 0) {
            if (!isDistantCrossing || crossingMode === 'merge') {
              if (u >= minUArr[pIdx]) continue;
            }
          }

          // Výpočet alfy hrany (ostrá antialiasovaná hrana alebo voliteľne zjemnený okraj)
          let edgeAlpha;
          if (edgeSoftFrac <= 0.01) {
            edgeAlpha = 1 - smoothstep(localR - aaPx, localR + aaPx, dist);
          } else {
            const innerEdge = localR * (1 - edgeSoftFrac);
            edgeAlpha = 1 - smoothstep(innerEdge, localR + aaPx, dist);
          }
          const finalA = edgeAlpha * masterOpacity;
          if (finalA < 0.005) continue;

          // Výpočet kolmého farebného parametra gradT v [0, 1]
          let gradT;
          if (gradientMode === 'axis-to-edge') {
            gradT = Math.pow(u, gamma);
          } else if (gradientMode === 'edge-to-axis') {
            gradT = 1 - Math.pow(u, gamma);
          } else if (gradientMode === 'across-profile') {
            const sNorm = clamp((side * u + 1) * 0.5, 0, 1);
            gradT = Math.pow(sNorm, gamma);
          } else if (gradientMode === 'metric-core-to-max') {
            // Spojitý posun od GPX metriky na osi vždy smerom k poslednej farbe palety (Max = 1)
            const cCore = lerp(prevS.cNorm, currS.cNorm, t);
            gradT = lerp(cCore, 1.0, Math.pow(u, gamma));
          } else {
            // 'metric-core-to-edge': spojitý posun od GPX metriky na osi vždy smerom k prvej farbe palety (Min = 0)
            const cCore = lerp(prevS.cNorm, currS.cNorm, t);
            gradT = lerp(cCore, 0.0, Math.pow(u, gamma));
          }

          // Mierkovo nezávislé tonerové mikrozrno (risograph dither v prechode, žiadne diery v alfe)
          let grainVal = 0;
          if (tonerGrain > 0.01) {
            grainVal = posterCrispGrain(ix, iy, invScaleF);
            gradT = clamp(gradT + grainVal * tonerGrain * 0.42, 0, 1);
          }

          // Voliteľná posterizácia do ostrých paralelných farebných pásov
          if (colorSteps >= 2) {
            gradT = Math.floor(clamp(gradT, 0, 0.9999) * colorSteps) / (colorSteps - 1);
          }

          const rgb = sampleColorStops(stops, enabledStops, gradT, false);
          let outR = rgb[0], outG = rgb[1], outB = rgb[2];
          if (tonerGrain > 0.01) {
            const lumShift = grainVal * tonerGrain * 18;
            outR = clamp(outR + lumShift, 0, 255);
            outG = clamp(outG + lumShift, 0, 255);
            outB = clamp(outB + lumShift, 0, 255);
          }

          // Čistý zápis bez laserového sčítavania
          if (isDistantCrossing && crossingMode === 'overpaint') {
            // Fyzické prekrytie (Porter-Duff source-over) keď sa trasa kríži sama cez seba
            const oldA = paintA[pIdx];
            const inv = 1 - finalA;
            const outA = finalA + oldA * inv;
            if (outA > 0.001) {
              paintR[pIdx] = (outR * finalA + paintR[pIdx] * oldA * inv) / outA;
              paintG[pIdx] = (outG * finalA + paintG[pIdx] * oldA * inv) / outA;
              paintB[pIdx] = (outB * finalA + paintB[pIdx] * oldA * inv) / outA;
              paintA[pIdx] = outA > 1 ? 1 : outA;
            }
            segIdArr[pIdx] = segNo;
            minUArr[pIdx] = u;
          } else {
            // Bezšvové priame priradenie (exaktná najkratšia kolmá vzdialenosť od osi krivky)
            paintR[pIdx] = outR;
            paintG[pIdx] = outG;
            paintB[pIdx] = outB;
            paintA[pIdx] = finalA;
            segIdArr[pIdx] = segNo;
            minUArr[pIdx] = u;
          }
        }
      }

      prevS = currS;
    }

    sim.ribbonLastSpine = prevS;
    sim.ribbonLastIdx = cEnd;
  }
};

export function register(registry) {
  registry.registerBrush(radialTonerBrush);
}
