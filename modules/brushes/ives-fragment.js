/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Fragmentácia (Norman Ives)
 * Modernistické geometrické posúvanie väčších úsekov podkladovej vrstvy
 * bez rozmazania — ostré bloky, pásy a kvantizované kroky riadené GPX dátami
 * ========================================================================== */

import { clamp, lerp, hash2D } from '../../core/utils.js';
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

export const ivesFragmentBrush = {
  id: 'ives-fragment',
  name: 'Fragmentácia (Ives)',
  description: 'Geometrický posun blokov podkladu a la Norman Ives',
  order: 45,
  depositScale: 1.0,
  needsBgSource: true,
  params: [
    { key: 'areaCoverage', label: 'Podiel posunutej plochy',          type: 'range', min: 5,   max: 100, step: 1, default: 48,  unit: '%' },
    { key: 'shiftAmount',  label: 'Vzdialenosť posunu (% plochy)',    type: 'range', min: 1,   max: 60,  step: 1, default: 18,  unit: '%' },
    { key: 'blockSize',    label: 'Veľkosť geometrických blokov',     type: 'range', min: 24,  max: 420, step: 4, default: 130, unit: ' px' },
    { key: 'aspectRatio',  label: 'Pomer strán pásov (šírka / výška)',type: 'range', min: 25,  max: 400, step: 5, default: 185, unit: '%' },
    { key: 'stepQuantize', label: 'Kvantizácia krokov mriežky',       type: 'range', min: 1,   max: 16,  step: 1, default: 4,   unit: '×' },
    {
      key: 'shiftAxis', label: 'Geometrický smer pohybu', type: 'select', default: 'ortho-grid',
      options: [
        { value: 'ortho-grid',   label: 'Ortogonálna mriežka (90° X/Y — Ives)' },
        { value: 'along-slit',   label: 'Pozdĺž čepele (strihové pásy)' },
        { value: 'along-travel', label: 'V smere pohybu štrbiny' },
        { value: 'diagonal-45',  label: 'Diagonálne 45° kroky' }
      ]
    },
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
    // Sledujeme, ktoré pixely už boli geometricky zaregistrované do bloku (zabráni šmúham)
    sim.ivesProcessed = new Uint8Array(sim.W * sim.H);
    sim.ivesSeedOffset = Math.round((sim.cfg.retention ?? 84) * 13 + (sim.cfg.pickup ?? 78) * 7);
  },

  /**
   * Vypočíta deterministický geometrický vektor posunu (dx, dy) pre blok (gx, gy).
   * Vracia null, ak tento blok patrí do neposunutej plochy (100% - areaCoverage).
   */
  _getBlockShift(gx, gy, metricNorm, sim, bladeUx, bladeUy) {
    const bp = sim.cfg.brushParams || {};
    const coverage = clamp((bp.areaCoverage ?? 48) / 100, 0.02, 1.0);
    const modDepth = (sim.cfg.modMetric === 'manual') ? 0 : clamp((sim.cfg.modDepth ?? 65) / 100, 0, 1);

    const hSelect = hash2D(gx + sim.ivesSeedOffset, gy - sim.ivesSeedOffset);
    // GPX metrika posúva pravdepodobnosť výberu fragmentu v danom páse
    const effCoverage = clamp(lerp(coverage, coverage * (0.45 + metricNorm * 1.1), modDepth * 0.55), 0.02, 1.0);
    if (hSelect > effCoverage) return null;

    const shiftPct = clamp((bp.shiftAmount ?? 18) / 100, 0.005, 0.8);
    const maxShiftPx = Math.min(sim.W, sim.H) * shiftPct * lerp(1.0, 0.45 + metricNorm * 1.1, modDepth * 0.6);
    const quant = Math.max(1, Math.round(bp.stepQuantize ?? 4));

    const hMag = hash2D(gx * 3 + 17, gy * 5 - 31);
    const hSign = hash2D(gx * 7 - 11, gy * 2 + 43) >= 0.5 ? 1 : -1;
    const hAxis = hash2D(gx * 11 + 5, gy * 13 + 29);

    // Kvantizovaný skok v presných geometrických násobkoch (1/quant .. quant/quant)
    const stepLevel = Math.max(1, Math.ceil(hMag * quant));
    const mag = (stepLevel / quant) * maxShiftPx * hSign;

    const axisMode = bp.shiftAxis || 'ortho-grid';
    let dx = 0, dy = 0;

    if (axisMode === 'ortho-grid') {
      // Čistý 90° ortogonálny posun (buď čisto horizontálny alebo čisto vertikálny)
      if (hAxis < 0.5) dx = mag;
      else dy = mag;
    } else if (axisMode === 'along-slit') {
      dx = bladeUx * mag;
      dy = bladeUy * mag;
    } else if (axisMode === 'along-travel') {
      // Kolmo na čepeľ = v smere pohybu štrbiny
      dx = -bladeUy * mag;
      dy = bladeUx * mag;
    } else if (axisMode === 'diagonal-45') {
      const s2 = Math.SQRT1_2;
      if (hAxis < 0.5) { dx = mag * s2; dy = mag * s2; }
      else { dx = mag * s2; dy = -mag * s2; }
    }

    return { dx, dy };
  },

  customSweep(sim, ctx) {
    const {
      prevB, currB, isCurvedArc, startCursor, endCursor,
      subSteps, drawRoute, hasBgSmear
    } = ctx;

    const { W, H, scaleF, scanner, cfg } = sim;
    const bp = cfg.brushParams || {};
    const bgPixels = sim.bgPixels;
    const bgSrc = sim.bgSourcePixels;
    const routePixels = sim.routePixels;
    const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
    const processed = sim.ivesProcessed;

    const blockBasePx = Math.max(12, (bp.blockSize ?? 130) * scaleF);
    const ratio = clamp((bp.aspectRatio ?? 185) / 100, 0.25, 4.0);
    const cellW = Math.max(10, Math.round(blockBasePx * Math.sqrt(ratio)));
    const cellH = Math.max(10, Math.round(blockBasePx / Math.sqrt(ratio)));
    const edgeMode = bp.edgeMode || 'wrap';
    const cutLineAlpha = clamp((bp.cutLine ?? 0) / 100, 0, 1);
    const cutThick = Math.max(1, Math.round(scaleF));
    const metricNorm = currB.metric ?? 0.5;

    // Jednotkový smer čepele
    const bdx = currB.x1 - currB.x0;
    const bdy = currB.y1 - currB.y0;
    const bLen = Math.hypot(bdx, bdy) || 1;
    const bladeUx = bdx / bLen;
    const bladeUy = bdy / bLen;

    const samples = sim.bladeSamples;
    const invSamplesM1 = samples > 1 ? 1 / (samples - 1) : 0;
    const rgbaTmp = new Float32Array(4);

    // Pre každú navštívenú bunku v tomto kroku kešujeme jej posun (rýchle + bez trhania)
    const blockCache = new Map();

    // Zhustíme počet subSteps primerane šírke presunu, aby nevznikali prázdne riadky
    const sweepSteps = Math.max(1, subSteps);

    for (let s = 1; s <= sweepSteps; s++) {
      const f = s / sweepSteps;
      let bx0, by0, bx1, by1;
      if (isCurvedArc) {
        const bCurr = (s === sweepSteps)
          ? currB
          : resolveBladeGeometry(sim, scanner, lerp(startCursor, endCursor, f), false);
        if (!bCurr) continue;
        bx0 = bCurr.x0; by0 = bCurr.y0; bx1 = bCurr.x1; by1 = bCurr.y1;
      } else {
        bx0 = lerp(prevB.x0, currB.x0, f); by0 = lerp(prevB.y0, currB.y0, f);
        bx1 = lerp(prevB.x1, currB.x1, f); by1 = lerp(prevB.y1, currB.y1, f);
      }

      const dpx = (bx1 - bx0) * invSamplesM1;
      const dpy = (by1 - by0) * invSamplesM1;
      let px = bx0, py = by0;

      for (let k = 0; k < samples; k++, px += dpx, py += dpy) {
        const ix = px | 0;
        const iy = py | 0;
        if (ix < 0 || ix >= W || iy < 0 || iy >= H) continue;

        const pIdx = iy * W + ix;
        if (processed[pIdx]) continue;
        processed[pIdx] = 1;

        const gx = Math.floor(ix / cellW);
        const gy = Math.floor(iy / cellH);
        const bKey = (gy << 16) ^ gx;

        let shift = blockCache.get(bKey);
        if (shift === undefined) {
          shift = this._getBlockShift(gx, gy, metricNorm, sim, bladeUx, bladeUy);
          blockCache.set(bKey, shift);
        }

        // Neposunutý blok — ak kreslíme GPX trasu, necháme jej ostrý originál
        if (!shift) {
          if (drawRoute && routePixels) {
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

        const srcX = ix - shift.dx;
        const srcY = iy - shift.dy;
        const isCutEdge = cutLineAlpha > 0.02 && (
          (ix - gx * cellW) < cutThick || (iy - gy * cellH) < cutThick
        );

        // 1. Geometrický posun podkladovej vrstvy (PNG / GPS Reliéf / Rozpitie / spodná Štrbina)
        if (hasBgSmear && bgPixels && bgSrc) {
          sampleCrispRgba(bgSrc, W, H, srcX, srcY, edgeMode, rgbaTmp);
          const j = pIdx * 4;
          if (isCutEdge) {
            const invC = 1 - cutLineAlpha * 0.55;
            bgPixels[j]     = rgbaTmp[0] * invC;
            bgPixels[j + 1] = rgbaTmp[1] * invC;
            bgPixels[j + 2] = rgbaTmp[2] * invC;
            bgPixels[j + 3] = Math.max(rgbaTmp[3], Math.round(cutLineAlpha * 160));
          } else {
            bgPixels[j]     = rgbaTmp[0];
            bgPixels[j + 1] = rgbaTmp[1];
            bgPixels[j + 2] = rgbaTmp[2];
            bgPixels[j + 3] = rgbaTmp[3];
          }
        }

        // 2. Geometrický posun GPX pigmentu (ak je zapnutý drawRoute)
        if (drawRoute && routePixels) {
          sampleCrispRgba(routePixels, W, H, srcX, srcY, edgeMode, rgbaTmp);
          const rA = rgbaTmp[3] / 255;
          if (rA > 0.01) {
            paintR[pIdx] = rgbaTmp[0];
            paintG[pIdx] = rgbaTmp[1];
            paintB[pIdx] = rgbaTmp[2];
            paintA[pIdx] = rA;
          }
        }
      }
    }
  }
};

export function register(registry) {
  registry.registerBrush(ivesFragmentBrush);
}
