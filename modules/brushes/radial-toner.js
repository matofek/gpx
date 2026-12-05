/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Radiálny toner (od stredu trasy smerom von)
 * Mokrý toner/atrament bez pozdĺžneho rozmazávania za čepeľou — pigment sa
 * šíri a modifikuje kolmo od osi GPX trasy smerom von (zrno, paletový posun,
 * kapilárny lem alebo kolmé mikrovlákna)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, smoothstep, catmullRom,
  hexToRgb, sampleColorStops, getPointMetricNorm,
  posterCrispGrain, valNoise2D, fastNoise
} from '../../core/utils.js';
import { splatPixelToSim } from '../../core/slit-engine.js';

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
  name: 'Radiálny toner',
  description: 'Toner/atrament bez šmúh — modifikuje sa od stredu trasy von',
  order: 55,
  depositScale: 0.78,
  needsBgSource: true,
  params: [
    { key: 'radialReach', label: 'Dosah šírenia od osi trasy',      type: 'range', min: 10,   max: 320, step: 2, default: 85, unit: ' px' },
    {
      key: 'outwardMode', label: 'Modifikácia smerom od osi von', type: 'select', default: 'toner-dissolve',
      options: [
        { value: 'toner-dissolve',       label: 'Rozpad tonera (sýta os → jemný prach)' },
        { value: 'palette-drift',        label: 'Farebný posun cez paletu smerom von' },
        { value: 'capillary-ring',       label: 'Kapilárny lem (mokrý tmavý okraj)' },
        { value: 'perpendicular-fibers', label: 'Kolmé vlákna od osi trasy' }
      ]
    },
    { key: 'coreWidth',   label: 'Šírka sýteho jadra na osi',       type: 'range', min: 5,    max: 80,  step: 1, default: 22, unit: '%' },
    { key: 'tonerGrain',  label: 'Tonerové zrno & kapilárna textúra',type: 'range', min: 0,   max: 100, step: 2, default: 68, unit: '%' },
    { key: 'asymmetry',   label: 'Asymetria šírenia (−ľavá / +pravá)',type: 'range', min: -100, max: 100, step: 5, default: 0,  unit: '%' }
  ],

  onInit(sim) {
    sim.radialLastPtCursor = -1;
    // Aby pri pomalom posune alebo zastavení nenaskladal nepriehľadné hrudky na tom istom mieste
    sim.radialVisited = new Float32Array(sim.W * sim.H);
  },

  customSweep(sim, ctx) {
    const {
      prevB, currB, startCursor, endCursor,
      drawRoute, hasBgSmear, invScaleF
    } = ctx;

    const pts = sim.points;
    if (!pts || pts.length < 2) return;

    const { W, H, scaleF, cfg } = sim;
    const bp = cfg.brushParams || {};
    const baseReachPx = clamp(bp.radialReach ?? 85, 8, 400) * scaleF;
    const outwardMode = bp.outwardMode || 'toner-dissolve';
    const coreFrac = clamp((bp.coreWidth ?? 22) / 100, 0.04, 0.85);
    const grainAmp = clamp((bp.tonerGrain ?? 68) / 100, 0, 1);
    const asym = clamp((bp.asymmetry ?? 0) / 100, -1, 1);

    const retStrength = clamp((cfg.retention ?? 84) / 100, 0.15, 0.99);
    const pickupStrength = clamp((cfg.pickup ?? 78) / 100, 0.1, 1.0);
    const texStrength = clamp((cfg.texture ?? 52) / 100, 0, 1);
    const modDepth = (cfg.modMetric === 'manual' || (cfg.modMetric === 'hr' && !sim.hasHr))
      ? 0
      : clamp((cfg.modDepth ?? 65) / 100, 0, 1);

    const stops = getActivePaletteStops(cfg);
    const enabledStops = cfg.enabledStops || [true, true, true, true];
    const colorMetric = cfg.colorMetric || 'grade';
    const isMono = colorMetric === 'mono';

    const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
    const visited = sim.radialVisited;
    const bgPixels = sim.bgPixels;
    const bgSrc = sim.bgSourcePixels;

    // Určíme úsek indexov GPX trasy, ktorý práve prechádzame (funguje pre uhlový aj normálový skener)
    const isUnidir = cfg.scannerId === 'angled-linear' && cfg.scannerParams?.directionMode === 'unidirectional';
    let cStart, cEnd;

    if (!isUnidir && startCursor !== undefined && endCursor !== undefined && endCursor > startCursor) {
      cStart = clamp(startCursor, 0, pts.length - 1);
      cEnd = clamp(endCursor, 0, pts.length - 1);
    } else {
      // Pri jednosmernom priechode cez plátno zmapujeme priebeh kurzora na priebeh GPX trasy
      const maxC = Math.max(1, Math.hypot(W, H));
      const f0 = clamp((startCursor ?? 0) / maxC, 0, 1);
      const f1 = clamp((endCursor ?? (startCursor ?? 0) + 2) / maxC, 0, 1);
      cStart = f0 * (pts.length - 1);
      cEnd = Math.max(cStart + 0.1, f1 * (pts.length - 1));
    }

    // Spočítame dĺžku oblúka pre rovnomerné kolmé vzorkovanie bez medzier
    const nPts = pts.length;
    const iStart = clamp(Math.floor(cStart), 0, nPts - 2);
    const iEnd = clamp(Math.ceil(cEnd), iStart + 1, nPts - 1);
    let arcPx = 0;
    for (let i = iStart + 1; i <= iEnd; i++) {
      arcPx += Math.hypot(pts[i].cx - pts[i - 1].cx, pts[i].cy - pts[i - 1].cy);
    }
    const alongSteps = Math.max(2, Math.min(Math.round(220 * scaleF), Math.ceil(arcPx * 1.15)));

    // Ľavé a pravé rozpätie podľa asymetrie
    const leftScale = clamp(1 - asym, 0.08, 1.85);
    const rightScale = clamp(1 + asym, 0.08, 1.85);
    const radialStep = Math.max(0.75, 0.85 * scaleF);

    for (let s = 0; s <= alongSteps; s++) {
      const uStep = alongSteps > 0 ? s / alongSteps : 1;
      const cur = lerp(cStart, cEnd, uStep);
      const i0 = Math.min(nPts - 2, Math.floor(cur));
      const i1 = i0 + 1;
      const f = cur - i0;

      const a = pts[i0], b = pts[i1];
      const p0 = pts[Math.max(0, i0 - 1)], p3 = pts[Math.min(nPts - 1, i1 + 1)];

      // Hladká Catmull-Rom os trasy a jej normála (žiadne rozmazávanie, čisté kolmé šírenie)
      const cx = catmullRom(p0.cx, a.cx, b.cx, p3.cx, f);
      const cy = catmullRom(p0.cy, a.cy, b.cy, p3.cy, f);
      const smoothAng = catmullRom(p0.ang, a.ang, b.ang, p3.ang, f);
      const nx = -Math.sin(smoothAng);
      const ny = Math.cos(smoothAng);

      const mVal = lerp(getPointMetricNorm(a, cfg.modMetric), getPointMetricNorm(b, cfg.modMetric), f);
      const cVal = lerp(getPointMetricNorm(a, colorMetric), getPointMetricNorm(b, colorMetric), f);
      const baseRgb = sampleColorStops(stops, enabledStops, cVal, isMono);

      // Dosah modulovaný GPX metrikou + dĺžkou ťahu (retention)
      const reach = baseReachPx * (0.45 + retStrength * 0.85) * lerp(1.0, 0.32 + mVal * 1.35, modDepth);
      const maxLeft = reach * leftScale;
      const maxRight = reach * rightScale;

      // Vzorkujeme od osi smerom doľava aj doprava
      for (const side of [-1, 1]) {
        const sideReach = side < 0 ? maxLeft : maxRight;
        if (sideReach < 2) continue;
        const rSteps = Math.max(2, Math.ceil(sideReach / radialStep));

        // Organická modulácia dĺžky na tomto mieste trasy (pre vlákna a nepravidelný okraj)
        const alongCoord = cur * 0.9 + side * 31.7;
        const edgeNoise = valNoise2D(alongCoord * 0.35, side * 5.2) + 0.5;
        const fineFib = valNoise2D(alongCoord * 2.8, side * 11.4) + 0.5;
        const effReach = sideReach * (0.65 + edgeNoise * 0.55);

        for (let rs = 0; rs <= rSteps; rs++) {
          const dist = (rs / rSteps) * effReach;
          const u = dist / Math.max(1, effReach); // 0 = stred trasy, 1 = vonkajší okraj
          const px = cx + nx * (side * dist);
          const py = cy + ny * (side * dist);
          if (px < 1 || px >= W - 2 || py < 1 || py >= H - 2) break;

          const ix = px | 0;
          const iy = py | 0;
          const pIdx = iy * W + ix;

          // Mierkovo nezávislé tonerové mikrozrno
          const crisp = posterCrispGrain(px, py, invScaleF); // [-0.5..0.5]
          const capNoise = valNoise2D(px * invScaleF * 0.16, py * invScaleF * 0.16);
          const coreFactor = 1 - smoothstep(coreFrac * 0.45, coreFrac * 1.25, u);

          let outR = baseRgb[0];
          let outG = baseRgb[1];
          let outB = baseRgb[2];
          let density = 0;

          if (outwardMode === 'toner-dissolve') {
            // Husté jadro -> smerom von sa rozpadá do jemného zrna bez šmúh
            const envelope = Math.pow(Math.max(0, 1 - u), 1.35);
            const stipple = smoothstep(u - 0.18, u + 0.35, 0.52 + crisp * (0.6 + grainAmp * 0.75) + capNoise * 0.45);
            density = Math.max(coreFactor, envelope * lerp(1.0, stipple, grainAmp * 0.88 + 0.12));
          } else if (outwardMode === 'palette-drift') {
            // Smerom od osi prechádza farbami aktívnej palety!
            const shiftedT = clamp(cVal + (u - coreFrac) * (0.75 + texStrength * 0.65) * side, 0, 1);
            const driftRgb = sampleColorStops(stops, enabledStops, shiftedT, false);
            const blendT = smoothstep(coreFrac * 0.5, 0.85, u);
            outR = lerp(baseRgb[0], driftRgb[0], blendT);
            outG = lerp(baseRgb[1], driftRgb[1], blendT);
            outB = lerp(baseRgb[2], driftRgb[2], blendT);
            const env = Math.pow(Math.max(0, 1 - u), 1.15);
            density = Math.max(coreFactor, env * clamp(0.85 + crisp * grainAmp * 1.1, 0.1, 1));
          } else if (outwardMode === 'capillary-ring') {
            // Mokrý stred sa smerom von zosvetlí a na hrane u ≈ 0.85 vytvorí tmavý tonerový lem
            const body = Math.pow(Math.max(0, 1 - u), 1.8) * 0.65;
            const ring = Math.exp(-Math.pow((u - 0.84) / 0.11, 2)) * (0.55 + texStrength * 0.45);
            const gran = clamp(0.82 + (crisp * 0.8 + capNoise * 0.6) * grainAmp, 0.15, 1.25);
            density = Math.max(coreFactor, (body + ring) * gran);
            // Okrajový lem mierne stmavne (usadený pigment)
            if (ring > 0.15) {
              const dk = 1 - ring * 0.24;
              outR *= dk; outG *= dk; outB *= dk;
            }
          } else if (outwardMode === 'perpendicular-fibers') {
            // Ostré kolmé mikrovlákna vybiehajúce od osi
            const fibLimit = 0.25 + Math.pow(fineFib, 1.25) * 0.78;
            if (u > fibLimit && coreFactor < 0.05) continue;
            const alongFade = 1 - smoothstep(fibLimit * 0.2, fibLimit, u);
            const strand = smoothstep(0.25, 0.82, fineFib) * clamp(0.85 + crisp * grainAmp, 0.2, 1.2);
            density = Math.max(coreFactor, alongFade * strand);
          }

          // Ochrana pred nadmerným hromadením na rovnakom pixeli (zachová jemnú tonalitu)
          const targetAlpha = clamp(density * pickupStrength * 0.88, 0, 0.98);
          if (targetAlpha < 0.012) continue;

          if (drawRoute) {
            const prevVis = visited[pIdx];
            const deltaA = targetAlpha - prevVis * 0.85;
            if (deltaA > 0.01) {
              visited[pIdx] = Math.max(prevVis, targetAlpha);
              const fx = px - ix, fy = py - iy;
              const dA = clamp(deltaA * 0.65, 0, 0.92);
              splatPixelToSim(paintR, paintG, paintB, paintA, pIdx,         outR, outG, outB, dA * (1 - fx) * (1 - fy));
              splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + 1,     outR, outG, outB, dA * fx * (1 - fy));
              splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W,     outR, outG, outB, dA * (1 - fx) * fy);
              splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W + 1, outR, outG, outB, dA * fx * fy);
            }
          }

          // Ak je zapnutý affectUnderlay, jemne rozptýli podkladové pixely smerom od osi (bez ťahania šmúh!)
          if (hasBgSmear && bgPixels && bgSrc && u > coreFrac * 0.5) {
            const scatterPx = (0.3 + u * 2.4) * (0.4 + grainAmp * 1.4) * scaleF;
            const jitter = fastNoise(pIdx + (rs << 8)) * scatterPx;
            const sX = clamp(Math.round(px - nx * side * Math.abs(jitter) * 1.6), 0, W - 1);
            const sY = clamp(Math.round(py - ny * side * Math.abs(jitter) * 1.6), 0, H - 1);
            const sj = (sY * W + sX) * 4;
            const dj = pIdx * 4;
            const mix = clamp(density * 0.35 * (0.5 + grainAmp * 0.5), 0, 0.6);
            const invM = 1 - mix;
            bgPixels[dj]     = bgPixels[dj]     * invM + bgSrc[sj]     * mix;
            bgPixels[dj + 1] = bgPixels[dj + 1] * invM + bgSrc[sj + 1] * mix;
            bgPixels[dj + 2] = bgPixels[dj + 2] * invM + bgSrc[sj + 2] * mix;
            bgPixels[dj + 3] = Math.max(bgPixels[dj + 3], bgSrc[sj + 3]);
          }
        }
      }
    }
  }
};

export function register(registry) {
  registry.registerBrush(radialTonerBrush);
}
