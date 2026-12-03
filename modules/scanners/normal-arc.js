/* ==========================================================================
 * ŠTRBINA // GPX v2 — Skener: Kolmá oblúková štrbina (Normála + odklon čepele)
 * ========================================================================== */

import { clamp, lerp, catmullRom, getPointMetricNorm } from '../../core/utils.js';
import { computeDynamicHalfSpan } from '../../core/slit-geometry.js';

export const normalArcScanner = {
  id: 'normal-arc',
  name: 'Kolmo na trasu (Normála)',
  description: 'Plynulé Catmull-Rom oblúky, rozpätie až 1600 px + uhlový odklon čepele',
  order: 20,
  curvedArc: true,
  params: [
    { key: 'normalSpan',   label: 'Rozpätie / šírka štrbiny',        type: 'range', min: 40,  max: 1600, step: 10, default: 220, unit: 'px' },
    { key: 'edgeSoftness', label: 'Mäkkosť vonkajších okrajov',      type: 'range', min: 0,   max: 100,  step: 1,  default: 0,   unit: '%' },
    { key: 'bladeTiltDeg', label: 'Uhlový odklon čepele od normály', type: 'range', min: -75, max: 75,   step: 1,  default: 0,   unit: '°' }
  ],

  getMaxCursor(sim) { return Math.max(0, (sim.points?.length || 1) - 1); },

  getBladeLengthPx(sim) {
    const baseSpan = sim.cfg.scannerParams?.normalSpan ?? 220;
    const dynBoost = (sim.cfg.widthMetric && sim.cfg.widthMetric !== 'manual' && (sim.cfg.widthDepth || 0) > 0) ? 1.55 : 1.15;
    return Math.max(24, Math.round(baseSpan * sim.scaleF * dynBoost));
  },

  getBladeAt(sim, cursor) {
    const pts = sim.points;
    if (!pts || pts.length < 2) return null;
    const nPts = pts.length, cClamped = clamp(cursor, 0, nPts - 1);
    const i0 = Math.min(nPts - 2, Math.floor(cClamped)), i1 = i0 + 1, f = cClamped - i0;
    const a = pts[i0], b = pts[i1];
    const p0 = pts[Math.max(0, i0 - 1)], p3 = pts[Math.min(nPts - 1, i1 + 1)];

    const scx = catmullRom(p0.cx, a.cx, b.cx, p3.cx, f);
    const scy = catmullRom(p0.cy, a.cy, b.cy, p3.cy, f);
    const smoothAng = catmullRom(p0.ang, a.ang, b.ang, p3.ang, f);

    const sp = sim.cfg.scannerParams || {};
    const bladeAng = smoothAng + Math.PI * 0.5 + ((sp.bladeTiltDeg ?? 0) * Math.PI) / 180;
    const nx = Math.cos(bladeAng), ny = Math.sin(bladeAng);
    const metric = lerp(getPointMetricNorm(a, sim.cfg.modMetric), getPointMetricNorm(b, sim.cfg.modMetric), f);
    const halfSpan = computeDynamicHalfSpan(sp.normalSpan ?? 220, sim.scaleF, a, sim.cfg);
    const tiltLabel = sp.bladeTiltDeg ? ` (${sp.bladeTiltDeg > 0 ? '+' : ''}${sp.bladeTiltDeg}°)` : '';

    return {
      x0: scx - nx * halfSpan, y0: scy - ny * halfSpan,
      x1: scx + nx * halfSpan, y1: scy + ny * halfSpan,
      metric, pt: a, widthApplied: true, dirText: `⊥ NORMÁLA${tiltLabel}`, reversed: false
    };
  }
};

export function register(registry) { registry.registerScanner(normalArcScanner); }
