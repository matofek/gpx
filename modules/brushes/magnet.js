/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Magnet prostredia (+/-)
 * Semi-Lagrangian spätné vzorkovanie bez dier — priťahuje/odpudzuje podklad
 * ========================================================================== */

import { clamp, lerp } from '../../core/utils.js';
import { resolveBladeGeometry } from '../../core/slit-geometry.js';
import { splatPixelToSim } from '../../core/slit-engine.js';

function sampleBilinearRgba(buf, W, H, x, y, out) {
  const cx = clamp(x, 0, W - 1.001), cy = clamp(y, 0, H - 1.001);
  const ix = cx | 0, iy = cy | 0, fx = cx - ix, fy = cy - iy;
  const i00 = (iy * W + ix) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  out[0] = buf[i00] * w00 + buf[i10] * w10 + buf[i01] * w01 + buf[i11] * w11;
  out[1] = buf[i00 + 1] * w00 + buf[i10 + 1] * w10 + buf[i01 + 1] * w01 + buf[i11 + 1] * w11;
  out[2] = buf[i00 + 2] * w00 + buf[i10 + 2] * w10 + buf[i01 + 2] * w01 + buf[i11 + 2] * w11;
  out[3] = buf[i00 + 3] * w00 + buf[i10 + 3] * w10 + buf[i01 + 3] * w01 + buf[i11 + 3] * w11;
}

export const magnetBrush = {
  id: 'magnet',
  name: 'Magnet +/−',
  description: 'Priťahuje (+) alebo odpudzuje (−) podklad bez dier',
  order: 40,
  depositScale: 0.88,
  needsBgSource: true,
  params: [
    { key: 'magnetStrength', label: 'Sila magnetu (+ priťahuje / − odpudzuje)', type: 'range', min: -100, max: 100, step: 1, default: 65, unit: '%' },
    { key: 'magnetRadius',   label: 'Dosah poľa magnetu',                      type: 'range', min: 15,   max: 240, step: 5, default: 85, unit: 'px' },
    { key: 'magnetFalloff',  label: 'Strmosť útlmu poľa',                      type: 'range', min: 10,   max: 100, step: 5, default: 45, unit: '%' },
    { key: 'magnetSwirl',    label: 'Tangenciálny vír (skrut)',                type: 'range', min: -100, max: 100, step: 5, default: 0,  unit: '%' }
  ],

  onInit(sim) {
    const size = sim.W * sim.H;
    sim.dispX = new Float32Array(size);
    sim.dispY = new Float32Array(size);
  },

  customSweep(sim, ctx) {
    const {
      prevB, currB, isCurvedArc, startCursor, endCursor,
      subSteps, perPx, pickupBase, drawRoute, hasBgSmear, useEdgeMask, depScale, invScaleF
    } = ctx;
    const { W, H, scaleF, scanner, cfg } = sim;
    const bp = cfg.brushParams || {};
    const strength = (bp.magnetStrength ?? 65) / 100;
    const radiusPx = Math.max(8, (bp.magnetRadius ?? 85) * scaleF);
    const falloffPow = lerp(0.8, 3.0, (bp.magnetFalloff ?? 45) / 100);
    const swirl = (bp.magnetSwirl ?? 0) / 100;
    const retBoost = 0.4 + ((cfg.retention ?? 84) / 100) * 1.1;

    const samples = sim.bladeSamples, invSamplesM1 = samples > 1 ? 1 / (samples - 1) : 0;
    const bgPixels = sim.bgPixels, bgSrc = sim.bgSourcePixels;
    const dispX = sim.dispX, dispY = sim.dispY;
    const routePixels = sim.routePixels;
    const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
    const bladeR = sim.bladeR, bladeG = sim.bladeG, bladeB = sim.bladeB, bladeA = sim.bladeA;
    const bladeEdgeMask = sim.bladeEdgeMask;
    const rgbaTmp = new Float32Array(4);

    if (hasBgSmear && bgPixels && bgSrc && Math.abs(strength) > 0.005) {
      const advSteps = Math.max(1, Math.min(24, Math.ceil(subSteps * 0.4)));
      const maxPull = radiusPx * 0.42 * retBoost;
      const invR = 1 / radiusPx;
      const stepAmp = (maxPull / advSteps) * 0.38;

      for (let s = 1; s <= advSteps; s++) {
        const f = s / advSteps;
        const bCurr = isCurvedArc
          ? resolveBladeGeometry(sim, scanner, lerp(startCursor, endCursor, f), false)
          : { x0: lerp(prevB.x0, currB.x0, f), y0: lerp(prevB.y0, currB.y0, f), x1: lerp(prevB.x1, currB.x1, f), y1: lerp(prevB.y1, currB.y1, f), pt: currB.pt };
        if (!bCurr) continue;
        const cx = bCurr.pt ? bCurr.pt.cx : (bCurr.x0 + bCurr.x1) * 0.5;
        const cy = bCurr.pt ? bCurr.pt.cy : (bCurr.y0 + bCurr.y1) * 0.5;
        const rInt = Math.ceil(radiusPx);
        const xMin = Math.max(0, Math.floor(cx - rInt)), xMax = Math.min(W - 1, Math.ceil(cx + rInt));
        const yMin = Math.max(0, Math.floor(cy - rInt)), yMax = Math.min(H - 1, Math.ceil(cy + rInt));

        for (let y = yMin; y <= yMax; y++) {
          const dy = y - cy, rowOff = y * W;
          for (let x = xMin; x <= xMax; x++) {
            const dx = x - cx, dist = Math.hypot(dx, dy);
            if (dist >= radiusPx || dist < 0.5) continue;
            const weight = Math.pow(1 - dist * invR, falloffPow);
            const ux = dx / dist, uy = dy / dist;
            const radial = strength * weight * stepAmp;
            const tang = swirl * weight * stepAmp * 0.7;
            const pIdx = rowOff + x;
            dispX[pIdx] = clamp(dispX[pIdx] + ux * radial - uy * tang, -radiusPx * 1.4, radiusPx * 1.4);
            dispY[pIdx] = clamp(dispY[pIdx] + uy * radial + ux * tang, -radiusPx * 1.4, radiusPx * 1.4);
            sampleBilinearRgba(bgSrc, W, H, x + dispX[pIdx], y + dispY[pIdx], rgbaTmp);
            const j = pIdx * 4;
            bgPixels[j] = rgbaTmp[0]; bgPixels[j + 1] = rgbaTmp[1]; bgPixels[j + 2] = rgbaTmp[2]; bgPixels[j + 3] = rgbaTmp[3];
          }
        }
      }
    }

    if (!drawRoute || !routePixels) return;
    let stepPrevX0 = prevB.x0, stepPrevY0 = prevB.y0, stepPrevX1 = prevB.x1, stepPrevY1 = prevB.y1;

    for (let s = 1; s <= subSteps; s++) {
      const fCurr = s / subSteps;
      let bx0, by0, bx1, by1;
      if (isCurvedArc) {
        const bCurr = (s === subSteps) ? currB : resolveBladeGeometry(sim, scanner, lerp(startCursor, endCursor, fCurr), false);
        bx0 = bCurr.x0; by0 = bCurr.y0; bx1 = bCurr.x1; by1 = bCurr.y1;
      } else {
        bx0 = lerp(prevB.x0, currB.x0, fCurr); by0 = lerp(prevB.y0, currB.y0, fCurr);
        bx1 = lerp(prevB.x1, currB.x1, fCurr); by1 = lerp(prevB.y1, currB.y1, fCurr);
      }
      const ax0 = stepPrevX0, ay0 = stepPrevY0, ax1 = stepPrevX1, ay1 = stepPrevY1;
      stepPrevX0 = bx0; stepPrevY0 = by0; stepPrevX1 = bx1; stepPrevY1 = by1;

      const dpx = (bx1 - bx0) * invSamplesM1, dpy = (by1 - by0) * invSamplesM1;
      const dox = (ax1 - ax0) * invSamplesM1, doy = (ay1 - ay0) * invSamplesM1;
      let px = bx0, py = by0, ox = ax0, oy = ay0;

      for (let k = 0; k < samples; k++, px += dpx, py += dpy, ox += dox, oy += doy) {
        if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) { bladeA[k] *= 0.85; continue; }
        const ix = px | 0, iy = py | 0, pIdx = iy * W + ix, rIdx = pIdx * 4;
        const srcA = routePixels[rIdx + 3] / 255;
        if (bladeA[k] <= 0.008 && srcA <= 0.01) continue;
        const ds = Math.hypot(px - ox, py - oy);
        if (ds < 0.001) continue;
        const dsNorm = ds * invScaleF;

        let bA = bladeA[k] * Math.pow(perPx, dsNorm), bR = bladeR[k], bG = bladeG[k], bB = bladeB[k];
        if (srcA > 0.02) {
          const pick = clamp(pickupBase * srcA * Math.min(1.5, dsNorm + 0.35), 0, 1);
          const outA = Math.min(1, bA * (1 - pick * 0.5) + pick);
          if (outA > 0.001) {
            const wOld = bA * (1 - pick * 0.5), wTot = wOld + pick + 1e-6;
            bR = (bR * wOld + routePixels[rIdx] * pick) / wTot;
            bG = (bG * wOld + routePixels[rIdx + 1] * pick) / wTot;
            bB = (bB * wOld + routePixels[rIdx + 2] * pick) / wTot;
          }
          bA = outA;
        }
        bladeR[k] = bR; bladeG[k] = bG; bladeB[k] = bB; bladeA[k] = bA;

        if (bA > 0.012) {
          let depAlpha = bA * depScale * 0.72;
          if (useEdgeMask) depAlpha *= bladeEdgeMask[k];
          const fx = px - ix, fy = py - iy;
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx,         bR, bG, bB, depAlpha * (1 - fx) * (1 - fy));
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + 1,     bR, bG, bB, depAlpha * fx * (1 - fy));
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W,     bR, bG, bB, depAlpha * (1 - fx) * fy);
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W + 1, bR, bG, bB, depAlpha * fx * fy);
        }
      }
    }
  }
};

export function register(registry) { registry.registerBrush(magnetBrush); }
