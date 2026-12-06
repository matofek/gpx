/* ==========================================================================
 * ŠTRBINA // GPX v2 — Matematika, farby, šum a formátové konštanty
 * ========================================================================== */

export const ASPECTS = {
  'b1-portrait':  { w: 848,  h: 1200, label: 'ISO B1 · 707×1000 mm', b1wMM: 707,  b1hMM: 1000 },
  'b1-landscape': { w: 1200, h: 848,  label: 'ISO B1 · 1000×707 mm', b1wMM: 1000, b1hMM: 707 },
  'poster-4-5':   { w: 960,  h: 1200, label: 'PLAGÁT 4:5',           b1wMM: 707,  b1hMM: 884 },
  'square':       { w: 1080, h: 1080, label: 'ŠTVOREC 1:1',          b1wMM: 707,  b1hMM: 707 },
  'cinema-16-9':  { w: 1280, h: 720,  label: 'KINO 16:9',            b1wMM: 1000, b1hMM: 562.5 }
};

export const DEFAULT_PALETTES = {
  swiss:   { name: 'Švajčiarska',   bg: [243, 239, 230], stops: [[24, 24, 27], [190, 18, 60], [249, 115, 22], [250, 204, 21]] },
  atelier: { name: 'Tmavý ateliér', bg: [16, 18, 22],    stops: [[56, 189, 248], [168, 85, 247], [245, 158, 11], [244, 63, 94]] },
  cobalt:  { name: 'Kobalt / Oker', bg: [236, 234, 228], stops: [[29, 78, 216], [15, 118, 110], [217, 119, 6], [153, 27, 27]] },
  mineral: { name: 'Minerál',       bg: [235, 229, 218], stops: [[41, 37, 36], [120, 113, 108], [180, 83, 9], [217, 119, 6]] },
  acid:    { name: 'Kyslý neón',    bg: [10, 13, 11],    stops: [[16, 185, 129], [163, 230, 53], [250, 204, 21], [244, 244, 245]] }
};

export const clamp = (v, min, max) => (v < min ? min : (v > max ? max : v));
export const lerp = (a, b, t) => a + (b - a) * t;

export function smoothstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(1e-9, edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return 0.5 * (
    (2 * p1) +
    (-p0 + p2) * t +
    (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
    (-p0 + 3 * p1 - 3 * p2 + p3) * t3
  );
}

export function wrapAngleDiff(d) {
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function smoothArr(arr, radius) {
  const n = arr.length;
  if (n < 3 || radius <= 0) return arr.slice();
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    let sum = 0, wSum = 0;
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    for (let j = a; j <= b; j++) {
      const w = radius + 1 - Math.abs(j - i);
      sum += arr[j] * w;
      wSum += w;
    }
    out[i] = sum / wSum;
  }
  return out;
}

export function haversineM(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat * 0.5) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLon * 0.5) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function fastNoise(idx) {
  let x = (idx ^ 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return (((x ^ (x >>> 16)) >>> 24) / 255) - 0.5;
}

export function hash2D(ix, iy) {
  let h = (ix * 374761393 + iy * 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

export function valNoise2D(x, y) {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const n00 = hash2D(ix, iy), n10 = hash2D(ix + 1, iy);
  const n01 = hash2D(ix, iy + 1), n11 = hash2D(ix + 1, iy + 1);
  return lerp(lerp(n00, n10, ux), lerp(n01, n11, ux), uy) - 0.5;
}

export function posterCrispGrain(px, py, invScaleF) {
  const g1 = hash2D(Math.floor(px * invScaleF), Math.floor(py * invScaleF)) - 0.5;
  const g2 = hash2D(Math.floor(px * invScaleF * 2.0 + 13.0), Math.floor(py * invScaleF * 2.0 - 7.0)) - 0.5;
  return g1 * 0.72 + g2 * 0.28;
}

export function posterGrain(ix, iy, invScaleF) {
  const px = ix * invScaleF, py = iy * invScaleF;
  const crisp = posterCrispGrain(ix, iy, invScaleF);
  const med = valNoise2D(px * 0.32 + 31.7, py * 0.32 - 17.3);
  const fiber = valNoise2D(px * 0.14 - 9.2, py * 0.65 + 4.1);
  return crisp * 0.66 + med * 0.20 + fiber * 0.14;
}

export function posterBristle(u) {
  const v1 = valNoise2D(u * 145 + 3.1, 7.4) + 0.5;
  const v2 = valNoise2D(u * 48 + 19.7, 2.2) + 0.5;
  const groove = 0.5 + 0.5 * Math.sin(u * 190 + v2 * 4.5);
  return clamp(v1 * 0.52 + v2 * 0.26 + groove * 0.22, 0.08, 1.0);
}

export function hexToRgb(hex) {
  const clean = String(hex || '#000000').replace('#', '').trim();
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean.padEnd(6, '0').slice(0, 6);
  const num = parseInt(full, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

export function rgbToHex(rgb) {
  return '#' + rgb.map(v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
}

export function isDarkColor(rgb) {
  return (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) < 132;
}

export function sampleColorStops(stops, enabledStops, t, isMono = false) {
  const active = [];
  for (let i = 0; i < stops.length; i++) {
    if (!enabledStops || enabledStops[i]) active.push(stops[i]);
  }
  if (active.length === 0) active.push(stops[0] || [24, 24, 27]);
  if (isMono || active.length === 1) return active[0];
  const u = clamp(t, 0, 1) * (active.length - 1);
  const idx = Math.min(active.length - 2, Math.floor(u));
  const frac = u - idx;
  const cA = active[idx], cB = active[idx + 1];
  return [
    Math.round(lerp(cA[0], cB[0], frac)),
    Math.round(lerp(cA[1], cB[1], frac)),
    Math.round(lerp(cA[2], cB[2], frac))
  ];
}

export function getPointMetricNorm(pt, metric) {
  if (!pt) return 0.5;
  switch (metric) {
    case 'speed': return pt.nSpeed ?? 0.5;
    case 'decel': return pt.nDecel ?? 0;
    case 'grade': return pt.nGrade ?? 0.5;
    case 'hr': return pt.nHr ?? 0.5;
    case 'ele': return pt.nEle ?? 0.5;
    case 'curvature': return pt.nCurv ?? 0.5;
    default: return 0.5;
  }
}

export function slugify(str) {
  return String(str || 'trasa')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'trasa';
}

let uidCounter = 1;
export function createId(prefix = 'id') {
  uidCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${uidCounter.toString(36)}`;
}

export function deepClone(obj) {
  if (typeof structuredClone === 'function') return structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

export function debounce(fn, waitMs = 120) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), waitMs);
  };
}
