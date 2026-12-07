/* ==========================================================================
 * ŠTRBINA // GPX v2 — Skener: Univerzálna uhlová štrbina (0°–359°)
 * Presná 1:1 hustota vzoriek pre všetky 4 kardinálne uhly (0°/90°/180°/270°)
 * aj šikmé uhly v jednosmernom a obojsmernom režime
 * ========================================================================== */

import { clamp, lerp, getPointMetricNorm } from '../../core/utils.js?v=2.10.1';

function getCanvasProjectionBounds(W, H, mx, my) {
  const corners = [0, (W - 1) * mx, (H - 1) * my, (W - 1) * mx + (H - 1) * my];
  return { minS: Math.min(...corners), maxS: Math.max(...corners) };
}

function buildBladeLineAtProj(W, H, mx, my, s, aNorm) {
  // Presné zarovnanie koncov čepele na formát plátna pre všetky 4 kardinálne uhly
  if (aNorm === 90) {
    const y = clamp(s, 0, H - 1);
    return { x0: 0, y0: y, x1: W - 1, y1: y };
  }
  if (aNorm === 270) {
    const y = clamp(-s, 0, H - 1);
    return { x0: 0, y0: y, x1: W - 1, y1: y };
  }
  if (aNorm === 0) {
    const x = clamp(s, 0, W - 1);
    return { x0: x, y0: 0, x1: x, y1: H - 1 };
  }
  if (aNorm === 180) {
    const x = clamp(-s, 0, W - 1);
    return { x0: x, y0: 0, x1: x, y1: H - 1 };
  }

  const bx = -my, by = mx;
  const px = s * mx, py = s * my;
  const halfLen = Math.hypot(W, H) * 0.52;
  const tCenter = ((W - 1) * 0.5 - px) * bx + ((H - 1) * 0.5 - py) * by;
  const midX = px + tCenter * bx, midY = py + tCenter * by;
  return {
    x0: midX - bx * halfLen,
    y0: midY - by * halfLen,
    x1: midX + bx * halfLen,
    y1: midY + by * halfLen
  };
}

function directionLabel(angleDeg, reversed, isUnidir) {
  const a = ((Math.round(angleDeg) % 360) + 360) % 360;
  if (isUnidir) return `→ PRIECHOD ${a}°`;
  if (a === 90) return reversed ? '↑ SPÄŤ NAHOR' : '↓ NADOL';
  if (a === 270) return reversed ? '↓ SPÄŤ NADOL' : '↑ NAHOR';
  if (a === 0) return reversed ? '← SPÄŤ VĽAVO' : '→ VPRAVO';
  if (a === 180) return reversed ? '→ SPÄŤ VPRAVO' : '← VĽAVO';
  return reversed ? `↺ SPÄŤ (${a}°)` : `↻ VPRED (${a}°)`;
}

export const angledLinearScanner = {
  id: 'angled-linear',
  name: 'Lineárna uhlová (0°–359°)',
  description: 'Ľubovoľný uhol skenovania, jednosmerne aj obojsmerne podľa GPX',
  order: 10,
  curvedArc: false,
  params: [
    { key: 'angleDeg', label: 'Uhol pohybu štrbiny', type: 'range', min: 0, max: 359, step: 1, default: 90, unit: '°' },
    {
      key: 'directionMode', label: 'Režim smeru', type: 'select', default: 'track-follow',
      options: [
        { value: 'track-follow', label: 'Sleduje GPX trasu (obojsmerne)' },
        { value: 'unidirectional', label: 'Jednosmerný prechod cez plátno' }
      ]
    },
    { key: 'smoothAxis', label: 'Tlmenie obratov štrbiny', type: 'range', min: 0, max: 80, step: 1, default: 18, unit: '%' }
  ],

  getMaxCursor(sim) {
    const sp = sim.cfg.scannerParams || {};
    if (sp.directionMode === 'unidirectional') {
      const rad = ((sp.angleDeg ?? 90) * Math.PI) / 180;
      const { minS, maxS } = getCanvasProjectionBounds(sim.W, sim.H, Math.cos(rad), Math.sin(rad));
      return Math.max(1, maxS - minS);
    }
    return Math.max(0, (sim.points?.length || 1) - 1);
  },

  getBladeLengthPx(sim) {
    const a = ((Math.round(sim.cfg.scannerParams?.angleDeg ?? 90) % 360) + 360) % 360;
    if (a === 90 || a === 270) return sim.W;
    if (a === 0 || a === 180) return sim.H;
    return Math.round(Math.hypot(sim.W, sim.H) * 1.04);
  },

  getBladeAt(sim, cursor, detectDir) {
    const pts = sim.points;
    if (!pts || pts.length < 2) return null;
    const sp = sim.cfg.scannerParams || {};
    const angleDeg = sp.angleDeg ?? 90;
    const rad = (angleDeg * Math.PI) / 180;
    const mx = Math.cos(rad), my = Math.sin(rad);
    const isUnidir = sp.directionMode === 'unidirectional';
    const { minS, maxS } = getCanvasProjectionBounds(sim.W, sim.H, mx, my);
    const aNorm = ((Math.round(angleDeg) % 360) + 360) % 360;

    if (isUnidir) {
      const s = clamp(minS + cursor, minS, maxS);
      let bestPt = pts[0], bestD = Infinity;
      const step = Math.max(1, Math.floor(pts.length / 180));
      for (let i = 0; i < pts.length; i += step) {
        const d = Math.abs(pts[i].cx * mx + pts[i].cy * my - s);
        if (d < bestD) { bestD = d; bestPt = pts[i]; }
      }
      const line = buildBladeLineAtProj(sim.W, sim.H, mx, my, s, aNorm);
      return {
        ...line,
        projS: s,
        metric: getPointMetricNorm(bestPt, sim.cfg.modMetric),
        pt: bestPt,
        dirText: directionLabel(angleDeg, false, true),
        reversed: false
      };
    }

    const nPts = pts.length, cClamped = clamp(cursor, 0, nPts - 1);
    const i0 = Math.min(nPts - 2, Math.floor(cClamped)), i1 = i0 + 1, f = cClamped - i0;
    const a = pts[i0], b = pts[i1];
    const metric = lerp(getPointMetricNorm(a, sim.cfg.modMetric), getPointMetricNorm(b, sim.cfg.modMetric), f);

    const smoothRad = Math.round(((sp.smoothAxis ?? 18) / 80) * 18);
    let s = lerp(a.cx * mx + a.cy * my, b.cx * mx + b.cy * my, f);
    if (smoothRad > 0) {
      let sumS = 0, wSum = 0;
      const lo = Math.max(0, i0 - smoothRad), hi = Math.min(nPts - 1, i1 + smoothRad);
      for (let j = lo; j <= hi; j++) {
        const w = smoothRad + 1 - Math.abs(j - cClamped);
        if (w > 0) { sumS += (pts[j].cx * mx + pts[j].cy * my) * w; wSum += w; }
      }
      if (wSum > 0) s = sumS / wSum;
    }
    s = clamp(s, minS, maxS);

    let reversed = false;
    if (detectDir && sim.prevBlade && sim.prevBlade.projS !== undefined) {
      const ds = s - sim.prevBlade.projS;
      reversed = Math.abs(ds) > 0.05 ? (ds < 0) : sim.isReversed;
    }
    const line = buildBladeLineAtProj(sim.W, sim.H, mx, my, s, aNorm);
    return { ...line, projS: s, metric, pt: a, dirText: directionLabel(angleDeg, reversed, false), reversed };
  }
};

export function register(registry) { registry.registerScanner(angledLinearScanner); }
