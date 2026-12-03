/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Mokrý atrament (2D anizotropná difúzia + coffee-ring)
 * ========================================================================== */

import { clamp, fastNoise, valNoise2D } from '../../core/utils.js';

export const wetInkBrush = {
  id: 'wet-ink',
  name: 'Mokrý atrament',
  description: '2D rozpíjanie po vláknach papiera & okrajové schnutie',
  order: 50,
  depositScale: 0.74,
  needsWetMap: true,
  params: [
    { key: 'inkSpread',  label: 'Intenzita 2D rozpíjania',         type: 'range', min: 10, max: 100, step: 2, default: 58, unit: '%' },
    { key: 'fiberAngle', label: 'Smer vlákien papiera',            type: 'range', min: 0,  max: 179, step: 1, default: 15, unit: '°' },
    { key: 'anisotropy', label: 'Anizotropia vlákien',             type: 'range', min: 0,  max: 100, step: 5, default: 60, unit: '%' },
    { key: 'coffeeRing', label: 'Okrajové schnutie (coffee-ring)', type: 'range', min: 0,  max: 100, step: 5, default: 55, unit: '%' }
  ],

  onInit(sim) {
    sim.wetBounds = { minX: sim.W, maxX: 0, minY: sim.H, maxY: 0, active: false };
    sim.inkStepCounter = 0;
  },

  modifyRetention(perPx, _sim, _k, pIdx, tex) {
    return clamp(perPx - 0.01 + fastNoise(pIdx) * tex * 0.03, 0.76, 0.996);
  },

  modifyDeposit(r, g, b, a, _sim, _k, pIdx, tex) {
    return { r, g, b, a: a * clamp(1 + fastNoise(pIdx) * tex * 0.65, 0.45, 1.2) };
  },

  postPixelDeposit(sim, ix, iy, pIdx, _r, _g, _b, depAlpha) {
    if (!sim.wetMap || depAlpha < 0.03) return;
    sim.wetMap[pIdx] = Math.min(1.0, sim.wetMap[pIdx] + depAlpha * 0.85);
    const b = sim.wetBounds;
    if (ix < b.minX) b.minX = ix; if (ix > b.maxX) b.maxX = ix;
    if (iy < b.minY) b.minY = iy; if (iy > b.maxY) b.maxY = iy;
    b.active = true;
  },

  _diffuseStep(sim, iterations = 1) {
    const { W, H, paintR, paintG, paintB, paintA, wetMap, wetBounds, cfg, scaleF } = sim;
    if (!wetMap || !wetBounds || !wetBounds.active) return;

    const bp = cfg.brushParams || {};
    const spread = ((bp.inkSpread ?? 58) / 100) * 0.36;
    const ang = ((bp.fiberAngle ?? 15) * Math.PI) / 180;
    const aniso = (bp.anisotropy ?? 60) / 100;
    const ring = ((bp.coffeeRing ?? 55) / 100) * 0.42;

    const cosA = Math.cos(ang), sinA = Math.sin(ang);
    const wAlong = 1.0 + aniso * 1.4, wAcross = Math.max(0.15, 1.0 - aniso * 0.72);
    const invScaleF = 1 / scaleF;
    const stepPx = Math.max(1, Math.round(scaleF));

    const x0 = Math.max(stepPx, wetBounds.minX - stepPx * 2);
    const x1 = Math.min(W - 1 - stepPx, wetBounds.maxX + stepPx * 2);
    const y0 = Math.max(stepPx, wetBounds.minY - stepPx * 2);
    const y1 = Math.min(H - 1 - stepPx, wetBounds.maxY + stepPx * 2);
    if (x1 <= x0 || y1 <= y0) return;

    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    const tmpR = new Float32Array(bw * bh), tmpG = new Float32Array(bw * bh);
    const tmpB = new Float32Array(bw * bh), tmpA = new Float32Array(bw * bh), tmpW = new Float32Array(bw * bh);

    const wX = Math.abs(cosA) * wAlong + Math.abs(sinA) * wAcross;
    const wY = Math.abs(sinA) * wAlong + Math.abs(cosA) * wAcross;
    const wNorm = 1 / (2 * (wX + wY));
    const nWX = wX * wNorm, nWY = wY * wNorm;

    for (let it = 0; it < iterations; it++) {
      let anyWet = false, nMinX = W, nMaxX = 0, nMinY = H, nMaxY = 0;
      for (let y = y0; y <= y1; y++) {
        const rowOff = y * W, lRow = (y - y0) * bw;
        for (let x = x0; x <= x1; x++) {
          const pIdx = rowOff + x, lIdx = lRow + (x - x0);
          const wC = wetMap[pIdx];
          const neighborWet = (wetMap[pIdx - stepPx] + wetMap[pIdx + stepPx]) * nWX + (wetMap[pIdx - W * stepPx] + wetMap[pIdx + W * stepPx]) * nWY;
          if (wC < 0.015 && neighborWet < 0.015) {
            tmpA[lIdx] = paintA[pIdx]; tmpR[lIdx] = paintR[pIdx]; tmpG[lIdx] = paintG[pIdx]; tmpB[lIdx] = paintB[pIdx]; tmpW[lIdx] = 0;
            continue;
          }
          const paperPerm = clamp(1.0 + valNoise2D(x * invScaleF * 0.24, y * invScaleF * 0.24) * 0.9, 0.35, 1.55);
          const kDiff = clamp(spread * paperPerm * Math.max(wC, neighborWet), 0, 0.48);

          const aC = paintA[pIdx], aL = paintA[pIdx - stepPx], aR = paintA[pIdx + stepPx];
          const aU = paintA[pIdx - W * stepPx], aD = paintA[pIdx + W * stepPx];
          const aAvg = (aL + aR) * nWX + (aU + aD) * nWY;
          let aOut = aC + kDiff * (aAvg - aC);
          const edgeGrad = Math.max(0, neighborWet - wC);
          if (ring > 0.005 && edgeGrad > 0.02 && aAvg > 0.02) aOut = Math.min(1.0, aOut + edgeGrad * ring * aAvg);

          const keep = Math.max(0, 1 - kDiff);
          const wSum = aC * keep + (aL + aR) * nWX * kDiff + (aU + aD) * nWY * kDiff + 1e-6;
          let rOut = (paintR[pIdx] * aC * keep + (paintR[pIdx - stepPx] * aL + paintR[pIdx + stepPx] * aR) * nWX * kDiff + (paintR[pIdx - W * stepPx] * aU + paintR[pIdx + W * stepPx] * aD) * nWY * kDiff) / wSum;
          let gOut = (paintG[pIdx] * aC * keep + (paintG[pIdx - stepPx] * aL + paintG[pIdx + stepPx] * aR) * nWX * kDiff + (paintG[pIdx - W * stepPx] * aU + paintG[pIdx + W * stepPx] * aD) * nWY * kDiff) / wSum;
          let bOut = (paintB[pIdx] * aC * keep + (paintB[pIdx - stepPx] * aL + paintB[pIdx + stepPx] * aR) * nWX * kDiff + (paintB[pIdx - W * stepPx] * aU + paintB[pIdx + W * stepPx] * aD) * nWY * kDiff) / wSum;

          if (ring > 0.005 && edgeGrad > 0.03) {
            const darken = 1 - clamp(edgeGrad * ring * 0.55, 0, 0.25);
            rOut *= darken; gOut *= darken; bOut *= darken;
          }

          const newW = Math.max(0, (wC * 0.72 + neighborWet * 0.28) * 0.84 - 0.012);
          tmpR[lIdx] = clamp(rOut, 0, 255); tmpG[lIdx] = clamp(gOut, 0, 255); tmpB[lIdx] = clamp(bOut, 0, 255);
          tmpA[lIdx] = clamp(aOut, 0, 1); tmpW[lIdx] = newW;
          if (newW > 0.02) {
            anyWet = true;
            if (x < nMinX) nMinX = x; if (x > nMaxX) nMaxX = x;
            if (y < nMinY) nMinY = y; if (y > nMaxY) nMaxY = y;
          }
        }
      }
      for (let y = y0; y <= y1; y++) {
        const rowOff = y * W, lRow = (y - y0) * bw;
        for (let x = x0; x <= x1; x++) {
          const pIdx = rowOff + x, lIdx = lRow + (x - x0);
          paintR[pIdx] = tmpR[lIdx]; paintG[pIdx] = tmpG[lIdx]; paintB[pIdx] = tmpB[lIdx];
          paintA[pIdx] = tmpA[lIdx]; wetMap[pIdx] = tmpW[lIdx];
        }
      }
      wetBounds.active = anyWet;
      if (anyWet) { wetBounds.minX = nMinX; wetBounds.maxX = nMaxX; wetBounds.minY = nMinY; wetBounds.maxY = nMaxY; }
      else break;
    }
  },

  postSweep(sim) {
    sim.inkStepCounter = (sim.inkStepCounter || 0) + 1;
    if (sim.inkStepCounter % 3 === 0) this._diffuseStep(sim, 1);
  },

  onFinish(sim) { this._diffuseStep(sim, 3); }
};

export function register(registry) { registry.registerBrush(wetInkBrush); }
