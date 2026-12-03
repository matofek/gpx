/* ==========================================================================
 * ŠTRBINA // GPX v2 — Univerzálna geometria štrbiny (uhol + dynamická šírka)
 * ========================================================================== */

import { clamp, lerp, getPointMetricNorm } from './utils.js';

export function computeDynamicHalfSpan(baseSpanPx, scaleF, pt, cfg) {
  const baseHalf = (baseSpanPx * 0.5) * scaleF;
  const widthMetric = cfg.widthMetric || 'manual';
  const widthDepth = clamp(cfg.widthDepth ?? 0, 0, 100) / 100;
  if (widthMetric === 'manual' || widthDepth <= 0.001 || !pt) return baseHalf;
  const norm = getPointMetricNorm(pt, widthMetric);
  return Math.max(8 * scaleF, baseHalf * lerp(1.0, 0.2 + norm * 1.4, widthDepth));
}

export function resolveBladeGeometry(sim, scanner, cursor, detectDir) {
  if (!scanner || typeof scanner.getBladeAt !== 'function') return null;
  const blade = scanner.getBladeAt(sim, cursor, detectDir);
  if (!blade) return null;

  if (sim.cfg.widthMetric && sim.cfg.widthMetric !== 'manual' && (sim.cfg.widthDepth || 0) > 0 && !blade.widthApplied) {
    const cx = (blade.x0 + blade.x1) * 0.5, cy = (blade.y0 + blade.y1) * 0.5;
    const dx = blade.x1 - blade.x0, dy = blade.y1 - blade.y0;
    const curLen = Math.hypot(dx, dy) || 1;
    const ux = dx / curLen, uy = dy / curLen;
    const norm = getPointMetricNorm(blade.pt, sim.cfg.widthMetric);
    const half = (curLen * 0.5) * lerp(1.0, 0.18 + norm * 0.82, clamp(sim.cfg.widthDepth, 0, 100) / 100);
    blade.x0 = cx - ux * half; blade.y0 = cy - uy * half;
    blade.x1 = cx + ux * half; blade.y1 = cy + uy * half;
    blade.widthApplied = true;
  }
  return blade;
}

export function getScannerMaxCursor(sim, scanner) {
  return (scanner && typeof scanner.getMaxCursor === 'function')
    ? scanner.getMaxCursor(sim)
    : Math.max(0, (sim.points?.length || 1) - 1);
}

export function getScannerBladeSamples(sim, scanner) {
  const len = (scanner && typeof scanner.getBladeLengthPx === 'function')
    ? scanner.getBladeLengthPx(sim)
    : Math.hypot(sim.W, sim.H);
  return Math.max(16, Math.min(10000, Math.round(len)));
}
