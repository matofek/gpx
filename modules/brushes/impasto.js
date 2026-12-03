/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Špachtľa (Impasto, zamknutá fyzika v1)
 * ========================================================================== */

import { clamp } from '../../core/utils.js';

export const impastoBrush = {
  id: 'impasto',
  name: 'Špachtľa',
  description: 'Pastózna farba, drážky & reliéf',
  order: 10,
  depositScale: 0.86,
  params: [],

  modifyRetention(perPx, sim, k, _pIdx, tex) {
    const br = sim.bladeBristle[k];
    return clamp(perPx - (1 - br) * tex * 0.075, 0.72, 0.997);
  },

  modifyDeposit(r, g, b, a, sim, k, _pIdx, tex) {
    if (tex > 0.05) {
      const ridge = (sim.bladeBristle[k] - 0.5) * tex * 34;
      return { r: clamp(r + ridge, 0, 255), g: clamp(g + ridge, 0, 255), b: clamp(b + ridge, 0, 255), a };
    }
    return { r, g, b, a };
  }
};

export function register(registry) { registry.registerBrush(impastoBrush); }
