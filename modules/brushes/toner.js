/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Mokrý toner (1D kapilárna difúzia, fyzika v1)
 * ========================================================================== */

import { clamp, fastNoise } from '../../core/utils.js?v=2.10.1';

function diffuse1DBlade(rArr, gArr, bArr, aArr, tmpR, tmpG, tmpB, tmpA, samples, dStep, diff) {
  for (let k = dStep; k < samples - dStep; k++) {
    const aL = aArr[k - dStep], aC = aArr[k], aR = aArr[k + dStep];
    if (aL + aC + aR <= 0.002) { tmpA[k] = 0; continue; }
    const aNew = aC + diff * ((aL + aR) * 0.5 - aC);
    tmpA[k] = aNew;
    if (aNew > 0.001) {
      const wL = aL * diff * 0.5, wR = aR * diff * 0.5, wC = aC * (1 - diff);
      const wSum = wL + wR + wC + 1e-6;
      tmpR[k] = (rArr[k - dStep] * wL + rArr[k] * wC + rArr[k + dStep] * wR) / wSum;
      tmpG[k] = (gArr[k - dStep] * wL + gArr[k] * wC + gArr[k + dStep] * wR) / wSum;
      tmpB[k] = (bArr[k - dStep] * wL + bArr[k] * wC + bArr[k + dStep] * wR) / wSum;
    }
  }
  for (let k = dStep; k < samples - dStep; k++) {
    aArr[k] = tmpA[k]; rArr[k] = tmpR[k]; gArr[k] = tmpG[k]; bArr[k] = tmpB[k];
  }
}

export const tonerBrush = {
  id: 'toner',
  name: 'Mokrý toner',
  description: 'Bočná kapilárna difúzia a tonerové zrno',
  order: 30,
  depositScale: 0.68,
  params: [],

  preSubStep(sim, { tex, dStep, hasBgSmear, drawRoute, stepNorm = 1 }) {
    const samples = sim.bladeSamples;
    if (tex <= 0.02 || samples <= dStep * 2 + 1) return;
    // Normalizácia difúzie podľa kroku v referenčných pixeloch (zhodná geometria v 1× náhľade aj ISO B1)
    const diff = clamp(tex * 0.34 * clamp(stepNorm * 1.12, 0.02, 1.25), 0, 0.48);
    if (drawRoute) {
      diffuse1DBlade(sim.bladeR, sim.bladeG, sim.bladeB, sim.bladeA, sim.bladeTempR, sim.bladeTempG, sim.bladeTempB, sim.bladeTempA, samples, dStep, diff);
    }
    if (hasBgSmear) {
      diffuse1DBlade(sim.bgBladeR, sim.bgBladeG, sim.bgBladeB, sim.bgBladeA, sim.bladeTempR, sim.bladeTempG, sim.bladeTempB, sim.bladeTempA, samples, dStep, diff);
    }
  },

  modifyRetention(perPx, _sim, _k, pIdx, tex) {
    return clamp(perPx - 0.015 + fastNoise(pIdx) * tex * 0.04, 0.75, 0.995);
  },

  modifyDeposit(r, g, b, a, _sim, _k, pIdx, tex) {
    if (tex > 0.05) return { r, g, b, a: a * clamp(1 + fastNoise(pIdx) * tex * 0.9, 0.3, 1.25) };
    return { r, g, b, a };
  }
};

export function register(registry) { registry.registerBrush(tonerBrush); }
