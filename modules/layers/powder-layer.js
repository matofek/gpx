/* ==========================================================================
 * ŠTRBINA // GPX v2.9 — Vrstva: Prach & Reliéf (3D DEM + Dynamický Drift)
 *
 * - Dramatické 3D zosilnenie reliéfu z AWS Terrarium DEM (`reliefLift` +
 *   `reliefSharpness` Z-faktor s ostrými vrcholmi a horizon-line oklúziou).
 * - Percentilová normalizácia rýchlosti, krivosti a brzdenia Δv (p5–p95)
 *   bez plochého „mantinelového“ koridoru:
 *     • Pomalé úseky: úplne tenká, takmer neviditeľná stopa (1–3 px) bez rozptylu.
 *     • Rýchle zákruty (drift): silne jednostranný tangenciálno-odstredivý prúd
 *       vyvrhnutého prachu a hrudiek vystrelený ďaleko jedným smerom do priestoru!
 *     • Brzdné zóny (Δv): prudký dopredný šmykový závoj v smere zotrvačnosti.
 * - Jednotný posuvník `clumping` (Zhlukovanie & hrudky) + plný ISO B1 export.
 * ========================================================================== */

import {
  clamp, lerp, smoothstep, smoothArr, catmullRom, hexToRgb,
  valNoise2D, wrapAngleDiff
} from '../../core/utils.js?v=2.10.1';
import { loadDemGridForGeo } from '../../core/dem-loader.js';

const INF = 1e20;
const demPowderCache = new Map();

function buildGeoKey(geo, gridScale) {
  const b = geo.bounds;
  return [
    geo.W, geo.H, gridScale.toFixed(2),
    b.minLat.toFixed(5), b.maxLat.toFixed(5),
    b.minLon.toFixed(5), b.maxLon.toFixed(5),
    Math.round(geo.rotationDeg || 0)
  ].join('|');
}

function fbm2D(x, y, octaves = 3) {
  let sum = 0, amp = 0.55, freq = 1.0;
  for (let o = 0; o < octaves; o++) {
    sum += valNoise2D(x * freq + o * 19.7, y * freq - o * 13.3) * amp;
    freq *= 2.05;
    amp *= 0.5;
  }
  return sum;
}

function hashInt(n) {
  let x = (n ^ 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
}

/** Robustný výpočet percentilov [pLo, pHi] na odstránenie extrémnych GPS výkyvov */
function percentileRange(values, pLo = 0.05, pHi = 0.95) {
  if (!values || values.length === 0) return [0, 1];
  const sorted = Array.from(values).sort((a, b) => a - b);
  const lo = sorted[Math.floor((sorted.length - 1) * pLo)];
  const hi = sorted[Math.floor((sorted.length - 1) * pHi)];
  return [lo, Math.max(lo + 1e-4, hi)];
}

/* --- Exaktná 2D EDT vzdialenosť od GPX trasy --- */
function edt1D(f, idxIn, n, dOut, idxOut, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -INF; z[1] = INF;
  for (let q = 1; q < n; q++) {
    const fq = f[q];
    if (fq >= INF * 0.5) continue;
    let s;
    while (true) {
      const r = v[k], fr = f[r];
      s = (fr >= INF * 0.5) ? -INF : (((fq + q * q) - (fr + r * r)) / (2 * (q - r)));
      if (s <= z[k]) {
        k -= 1;
        if (k < 0) { k = 0; v[0] = q; z[0] = -INF; z[1] = INF; break; }
      } else {
        k += 1; v[k] = q; z[k] = s; z[k + 1] = INF; break;
      }
    }
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k += 1;
    const r = v[k], dq = q - r;
    dOut[q] = dq * dq + f[r];
    idxOut[q] = idxIn[r];
  }
}

function computeExactEDT2D(seedMask, seedIdGrid, gw, gh) {
  const size = gw * gh;
  const tmpDist = new Float32Array(size), tmpSeed = new Int32Array(size);
  const distSq = new Float32Array(size), nearestSeed = new Int32Array(size);
  const maxDim = Math.max(gw, gh);
  const f = new Float32Array(maxDim), idxIn = new Int32Array(maxDim);
  const dOut = new Float32Array(maxDim), idxOut = new Int32Array(maxDim);
  const v = new Int32Array(maxDim), z = new Float32Array(maxDim + 1);

  for (let x = 0; x < gw; x++) {
    for (let y = 0; y < gh; y++) {
      const i = y * gw + x;
      f[y] = seedMask[i] ? 0 : INF;
      idxIn[y] = seedIdGrid[i];
    }
    edt1D(f, idxIn, gh, dOut, idxOut, v, z);
    for (let y = 0; y < gh; y++) {
      const i = y * gw + x;
      tmpDist[i] = dOut[y]; tmpSeed[i] = idxOut[y];
    }
  }
  for (let y = 0; y < gh; y++) {
    const rowOff = y * gw;
    for (let x = 0; x < gw; x++) {
      f[x] = tmpDist[rowOff + x]; idxIn[x] = tmpSeed[rowOff + x];
    }
    edt1D(f, idxIn, gw, dOut, idxOut, v, z);
    for (let x = 0; x < gw; x++) {
      distSq[rowOff + x] = dOut[x]; nearestSeed[rowOff + x] = idxOut[x];
    }
  }
  return { distSq, nearestSeed };
}

function buildFallbackDem(geo, gridScale) {
  const gw = Math.max(64, Math.round(geo.W * gridScale));
  const gh = Math.max(64, Math.round(geo.H * gridScale));
  const heights = new Float32Array(gw * gh);
  const invW = 1 / gw, invH = 1 / gh;
  let minH = Infinity, maxH = -Infinity;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const nx = x * invW * 5.2, ny = y * invH * 5.2;
      const ridge = 1 - Math.abs(fbm2D(nx, ny, 3) * 1.8);
      const h = 320 + ridge * ridge * 580 + fbm2D(nx * 2.1, ny * 2.1, 2) * 140;
      heights[y * gw + x] = h;
      if (h < minH) minH = h; if (h > maxH) maxH = h;
    }
  }
  return { gw, gh, z: 0, tileCount: 0, cellMeters: Math.max(8, geo.metersPerPx * (geo.W / gw)), minH, maxH, heights, isFallback: true };
}

/** Predpočíta normalizovanú výšku, ostrú topografickú prominenciu vrcholov a Hornove 3×3 normály */
function buildTerrainPhysics(dem) {
  const { gw, gh, heights, cellMeters, minH, maxH } = dem;
  const size = gw * gh;
  const hNorm = new Float32Array(size);
  const ridgeProm = new Float32Array(size); // lokálna vypuklosť štítov a hrebeňov
  const nxArr = new Float32Array(size);
  const nyArr = new Float32Array(size);
  const nzArr = new Float32Array(size);
  const slope = new Float32Array(size);

  const hSpan = Math.max(10, maxH - minH);
  const inv8Cell = 1 / Math.max(0.5, 8 * cellMeters);
  let slopeSum = 0;

  // Široký lokálny priemer (radius ~4 bunky) pre zvýraznenie ostrých hrebeňov a štítov
  const rad = Math.max(2, Math.round(Math.min(gw, gh) * 0.015));

  for (let y = 0; y < gh; y++) {
    const ym = Math.max(0, y - 1) * gw, y0 = y * gw, yp = Math.min(gh - 1, y + 1) * gw;
    const yUp = Math.max(0, y - rad) * gw, yDn = Math.min(gh - 1, y + rad) * gw;
    for (let x = 0; x < gw; x++) {
      const xm = Math.max(0, x - 1), xp = Math.min(gw - 1, x + 1);
      const xLt = Math.max(0, x - rad), xRt = Math.min(gw - 1, x + rad);
      const idx = y0 + x;
      const e = heights[idx];
      hNorm[idx] = clamp((e - minH) / hSpan, 0, 1);

      const localMean = (heights[yUp + x] + heights[yDn + x] + heights[y0 + xLt] + heights[y0 + xRt]) * 0.25;
      ridgeProm[idx] = clamp(((e - localMean) / hSpan) * 5.5, -0.5, 1.0);

      const a = heights[ym + xm], b = heights[ym + x], c = heights[ym + xp];
      const d = heights[y0 + xm],                      f = heights[y0 + xp];
      const g = heights[yp + xm], h = heights[yp + x], i = heights[yp + xp];

      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) * inv8Cell * 2.8;
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) * inv8Cell * 2.8;
      const mag = Math.hypot(dzdx, dzdy);
      const invLen = 1 / Math.hypot(dzdx, dzdy, 1);

      nxArr[idx] = -dzdx * invLen;
      nyArr[idx] = -dzdy * invLen;
      nzArr[idx] = invLen;
      slope[idx] = mag;
      slopeSum += mag;
    }
  }

  const avgSlope = Math.max(0.1, slopeSum / Math.max(1, size));
  const normScale = 1 / (avgSlope * 2.2);
  for (let i = 0; i < size; i++) slope[i] = clamp(slope[i] * normScale, 0, 1);

  return { gw, gh, hNorm, ridgeProm, nxArr, nyArr, nzArr, slope, isFallback: !!dem.isFallback, tileCount: dem.tileCount };
}

function sampleGridBilinear(arr, gw, gh, u, v) {
  const gx = clamp(u * (gw - 1), 0, gw - 1.001);
  const gy = clamp(v * (gh - 1), 0, gh - 1.001);
  const ix = gx | 0, iy = gy | 0;
  const fx = gx - ix, fy = gy - iy;
  const p = iy * gw + ix;
  return (
    arr[p] * (1 - fx) * (1 - fy) +
    arr[p + 1] * fx * (1 - fy) +
    arr[p + gw] * (1 - fx) * fy +
    arr[p + gw + 1] * fx * fy
  );
}

async function resolveTerrainPhysics(geo, isExport) {
  const gridScale = isExport ? Math.min(0.55, 1100 / Math.max(geo.W, geo.H)) : Math.min(0.85, 520 / Math.max(geo.W, geo.H));
  const key = buildGeoKey(geo, gridScale);
  if (demPowderCache.has(key)) return demPowderCache.get(key);

  let dem;
  try { dem = await loadDemGridForGeo(geo, gridScale); }
  catch (_err) { dem = buildFallbackDem(geo, gridScale); }

  const phys = buildTerrainPhysics(dem);
  if (demPowderCache.size > 6) demPowderCache.delete(demPowderCache.keys().next().value);
  demPowderCache.set(key, phys);
  return phys;
}

/**
 * Postaví vysoko-dynamické pole GPX trasy s percentilovou normalizáciou (p5–p95)
 * a čistým mnohobodomým výpočtom vonkajšej strany zákruty pre realistický drift!
 */
function buildGpxDisturbanceField(points, W, H, scaleF, params) {
  const refW = W / scaleF;
  const refH = H / scaleF;
  const maxDim = 480;
  const fScale = Math.min(1.0, maxDim / Math.max(refW, refH));
  const fw = Math.max(64, Math.round(refW * fScale));
  const fh = Math.max(64, Math.round(refH * fScale));
  const size = fw * fh;

  const seedMask = new Uint8Array(size);
  const seedIdGrid = new Int32Array(size);
  seedIdGrid.fill(-1);
  const seeds = [];
  const spineSamples = [];

  if (!points || points.length < 2) {
    return { fw, fh, refW, refH, cellRef: 1, distRef: new Float32Array(size).fill(1e6), nearestSeed: seedIdGrid, seeds, spineSamples };
  }

  const nPts = points.length;
  const speedContrast = clamp((params.speedContrast ?? 72) / 100, 0, 1);
  const speedGamma = lerp(0.85, 2.75, speedContrast);

  // 1. Robustná percentilová normalizácia rýchlosti (odstráni vplyv státia 0 km/h a jedného špurtu)
  const [sLo, sHi] = percentileRange(points.map(p => p.speed ?? 0), 0.06, 0.94);
  const pSpdArr = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const raw = clamp(((points[i].speed ?? 0) - sLo) / Math.max(0.5, sHi - sLo), 0, 1);
    pSpdArr[i] = Math.pow(raw, speedGamma);
  }

  // 2. Stabilný mnohobodomý výpočet znamienkovej krivosti (okno ±4 body = pravé zákruty bez GPS šumu)
  const win = Math.max(2, Math.min(7, Math.round(nPts * 0.01)));
  const rawSignedCurv = new Array(nPts).fill(0);
  const absCurvRaw = new Array(nPts).fill(0);
  for (let i = 0; i < nPts; i++) {
    const aPrev = points[Math.max(0, i - win)].ang;
    const aNext = points[Math.min(nPts - 1, i + win)].ang;
    const dAng = wrapAngleDiff(aNext - aPrev);
    rawSignedCurv[i] = dAng;
    absCurvRaw[i] = Math.abs(dAng);
  }
  const smSignedCurv = smoothArr(rawSignedCurv, 4);
  const smAbsCurv = smoothArr(absCurvRaw, 4);
  const [cLo, cHi] = percentileRange(smAbsCurv, 0.25, 0.96);

  // 3. Percentilové brzdenie Δv
  const decelVals = points.map(p => p.decel || 0);
  const [dLo, dHi] = percentileRange(decelVals, 0.45, 0.96);

  const pCurvArr = new Float32Array(nPts);
  const pDecelArr = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) {
    const cn = clamp((smAbsCurv[i] - cLo) / Math.max(0.04, cHi - cLo), 0, 1);
    pCurvArr[i] = Math.pow(cn, 1.25);
    const dn = clamp(((points[i].decel || 0) - dLo) / Math.max(0.02, dHi - dLo), 0, 1);
    pDecelArr[i] = Math.pow(dn, 1.35);
  }

  const wToFx = fw / W;
  const hToFy = fh / H;

  for (let i = 1; i < nPts; i++) {
    const a = points[i - 1], b = points[i];
    const p0 = points[Math.max(0, i - 2)], p3 = points[Math.min(nPts - 1, i + 1)];
    const segPx = Math.hypot(b.cx - a.cx, b.cy - a.cy);
    const steps = Math.max(1, Math.ceil(segPx * Math.max(wToFx, hToFy) * 1.4));

    for (let s = 0; s <= steps; s++) {
      if (i > 1 && s === 0) continue;
      const t = s / steps;
      const cx = catmullRom(p0.cx, a.cx, b.cx, p3.cx, t);
      const cy = catmullRom(p0.cy, a.cy, b.cy, p3.cy, t);
      const gx = Math.round(cx * wToFx);
      const gy = Math.round(cy * hToFy);
      if (gx < 0 || gx >= fw || gy < 0 || gy >= fh) continue;

      const ang = lerp(a.ang, b.ang, t);
      const tx = Math.cos(ang), ty = Math.sin(ang);
      const sCurv = lerp(smSignedCurv[i - 1], smSignedCurv[i], t);
      // Vonkajšia strana zákruty v súradniciach plátna (Y nadol):
      // pri pravotočivej (CW, dAng > 0) je vonkajšok (+ty, -tx); pri ľavotočivej (-ty, +tx)
      const outSign = sCurv >= 0 ? -1 : 1;
      const outX = -ty * outSign;
      const outY = tx * outSign;

      const spd = lerp(pSpdArr[i - 1], pSpdArr[i], t);
      const curv = lerp(pCurvArr[i - 1], pCurvArr[i], t);
      const decel = lerp(pDecelArr[i - 1], pDecelArr[i], t);

      // Driftový vektor: kombinuje tangenciálnu zotrvačnosť jazdy a odstredivý tlak von zo zákruty
      let driftX = outX * 0.72 + tx * 0.69;
      let driftY = outY * 0.72 + ty * 0.69;
      const dLen = Math.hypot(driftX, driftY) || 1;
      driftX /= dLen; driftY /= dLen;

      const sampleObj = {
        rx: cx / scaleF, ry: cy / scaleF,
        u: clamp(cx / W, 0, 1), v: clamp(cy / H, 0, 1),
        tx, ty, outX, outY, driftX, driftY,
        spd, curv, decel,
        // Skutočná energia driftu: silná iba keď ideš RÝCHLO v ZÁKRUTE!
        driftEnergy: clamp(curv * (0.18 + spd * 1.15), 0, 1.35),
        // Brzdný šmyk: keď prudko spomaľuješ
        brakeEnergy: clamp(decel * (0.22 + spd * 0.95), 0, 1.25)
      };

      const idx = seeds.length;
      seeds.push(sampleObj);
      if (s === 0 || s === steps) spineSamples.push(sampleObj);

      const fIdx = gy * fw + gx;
      seedMask[fIdx] = 1;
      seedIdGrid[fIdx] = idx;
    }
  }

  const { distSq, nearestSeed } = computeExactEDT2D(seedMask, seedIdGrid, fw, fh);
  const cellRef = ((refW / fw) + (refH / fh)) * 0.5;
  const distRef = new Float32Array(size);
  for (let i = 0; i < size; i++) distRef[i] = Math.sqrt(distSq[i]) * cellRef;

  return { fw, fh, refW, refH, cellRef, distRef, nearestSeed, seeds, spineSamples };
}

function splatParticle(data, W, H, fx, fy, radiusPx, r, g, b, alpha) {
  if (alpha < 0.014) return;
  if (fx < 0 || fx >= W - 1 || fy < 0 || fy >= H - 1) return;

  if (radiusPx <= 0.85) {
    const ix = fx | 0, iy = fy | 0;
    const dx = fx - ix, dy = fy - iy;
    const w00 = (1 - dx) * (1 - dy), w10 = dx * (1 - dy), w01 = (1 - dx) * dy, w11 = dx * dy;
    const blendPx = (pxIdx, w) => {
      const a = alpha * w;
      if (a < 0.01) return;
      const j = pxIdx * 4;
      const oldA = data[j + 3] / 255;
      const outA = a + oldA * (1 - a);
      if (outA > 0.001) {
        const inv = 1 - a;
        data[j]     = clamp(Math.round((r * a + data[j] * oldA * inv) / outA), 0, 255);
        data[j + 1] = clamp(Math.round((g * a + data[j + 1] * oldA * inv) / outA), 0, 255);
        data[j + 2] = clamp(Math.round((b * a + data[j + 2] * oldA * inv) / outA), 0, 255);
        data[j + 3] = clamp(Math.round(outA * 255), 0, 255);
      }
    };
    const p = iy * W + ix;
    blendPx(p, w00); blendPx(p + 1, w10); blendPx(p + W, w01); blendPx(p + W + 1, w11);
    return;
  }

  const rInt = Math.ceil(radiusPx), cx = Math.round(fx), cy = Math.round(fy), r2 = radiusPx * radiusPx;
  const x0 = Math.max(0, cx - rInt), x1 = Math.min(W - 1, cx + rInt);
  const y0 = Math.max(0, cy - rInt), y1 = Math.min(H - 1, cy + rInt);
  for (let y = y0; y <= y1; y++) {
    const dy = y - fy, dy2 = dy * dy, rowOff = y * W;
    for (let x = x0; x <= x1; x++) {
      const dx = x - fx, d2 = dx * dx + dy2;
      if (d2 > r2) continue;
      const a = alpha * (1 - smoothstep(r2 * 0.42, r2, d2));
      if (a < 0.01) continue;
      const j = (rowOff + x) * 4;
      const oldA = data[j + 3] / 255;
      const outA = a + oldA * (1 - a);
      if (outA > 0.001) {
        const inv = 1 - a;
        data[j]     = clamp(Math.round((r * a + data[j] * oldA * inv) / outA), 0, 255);
        data[j + 1] = clamp(Math.round((g * a + data[j + 1] * oldA * inv) / outA), 0, 255);
        data[j + 2] = clamp(Math.round((b * a + data[j + 2] * oldA * inv) / outA), 0, 255);
        data[j + 3] = clamp(Math.round(outA * 255), 0, 255);
      }
    }
  }
}

/** Vypočíta dramaticky zosilnenú 3D výšku hEff pre bod terénu */
function computeShapedHeight(hRaw, prom, reliefSharpness) {
  // Zvýrazní hrebene a vrcholy (ostré štíty ako v prílohách) a prehĺbi tiene v údoliach
  const boost = clamp(reliefSharpness, 0.5, 4.0);
  const peakGamma = lerp(1.0, 1.55, clamp((boost - 0.5) / 3.5, 0, 1));
  const shaped = Math.pow(clamp(hRaw, 0, 1), peakGamma) + Math.max(0, prom) * (boost - 0.5) * 0.24;
  return clamp(shaped, 0, 1.55);
}

function preparePowderContext(points, geo, W, H, scaleF, terrain, params) {
  const refW = W / scaleF;
  const refH = H / scaleF;

  const density = clamp((params.density ?? 68) / 100, 0.1, 1.0);
  const grainSize = clamp(params.grainSize ?? 1.0, 0.4, 3.0);
  const clumping = clamp((params.clumping ?? 32) / 100, 0, 1);
  const reliefLift = clamp((params.reliefLift ?? 62) / 100, 0, 1);
  const reliefSharpness = clamp(params.reliefSharpness ?? 2.2, 0.5, 4.0);
  const lightRad = ((params.lightAngle ?? 315) * Math.PI) / 180;
  const lightX = Math.sin(lightRad), lightY = -Math.cos(lightRad);

  const disturbRadius = clamp(params.disturbRadius ?? 110, 10, 320);
  const driftStrength = clamp((params.driftStrength ?? 82) / 100, 0, 1);
  const ejectaForce = clamp((params.ejectaForce ?? 80) / 100, 0, 1);
  const swirlStr = clamp((params.swirlStrength ?? 48) / 100, 0, 1);
  const speedContrast = clamp((params.speedContrast ?? 72) / 100, 0, 1);
  const furrowDepth = clamp((params.furrowDepth ?? 68) / 100, 0, 1);
  const ejectaMode = params.ejectaMode || 'drift-jets';
  const windRad = ((params.windAngle ?? 55) * Math.PI) / 180;
  const windX = Math.cos(windRad), windY = Math.sin(windRad);
  const ejTint = clamp((params.ejectaTint ?? 30) / 100, 0, 1);

  const baseRgb = hexToRgb(params.powderColor || '#eaf4f8');
  const ejRgb = hexToRgb(params.ejectaColor || '#7dd3fc');

  const stepRef = lerp(2.2, 1.16, density);
  const cols = Math.max(48, Math.ceil(refW / stepRef));
  const rows = Math.max(48, Math.ceil(refH / stepRef));

  // Dramatický 2.5D zdvih: až 290 ref px pri vysokom reliefLift & reliefSharpness!
  const maxLiftRef = reliefLift * lerp(95, 290, clamp((reliefSharpness - 0.5) / 3.5, 0, 1));
  const horizonY = new Float32Array(cols + 1);
  horizonY.fill(refH + 999);

  const gpxField = buildGpxDisturbanceField(points, W, H, scaleF, params);

  return {
    W, H, scaleF, refW, refH, cols, rows, stepRef,
    density, grainSize, clumping, reliefLift, reliefSharpness, maxLiftRef,
    lightX, lightY, disturbRadius, driftStrength, ejectaForce, swirlStr,
    speedContrast, furrowDepth, ejectaMode, windX, windY, ejTint,
    baseRgb, ejRgb, terrain, gpxField, horizonY,
    emittedCount: 0
  };
}

/**
 * 1. PRIECHOD: 3D Časticový terén z DEM + asymetrické narušenie & odtrhávanie častíc
 * Pomalé úseky nechajú len tenkú 1–3 px brázdu bez mantinelov; rýchle zákruty
 * odtrhnú prach jednostranne na vonkajšej strane oblúka!
 */
function processPowderRows(ctxObj, data, rowFrom, rowTo) {
  const {
    W, H, scaleF, refW, refH, cols, rows, stepRef,
    density, grainSize, clumping, reliefLift, reliefSharpness, maxLiftRef,
    lightX, lightY, disturbRadius, driftStrength, ejectaForce, swirlStr,
    furrowDepth, ejectaMode, windX, windY, ejTint,
    baseRgb, ejRgb, terrain, gpxField, horizonY
  } = ctxObj;

  const { gw, gh, hNorm, ridgeProm, nxArr, nyArr, nzArr, slope } = terrain;
  const { fw, fh, distRef, nearestSeed, seeds } = gpxField;
  const hasGpx = seeds.length > 0;

  const invCols = 1 / Math.max(1, cols - 1);
  const invRows = 1 / Math.max(1, rows - 1);
  const bR = baseRgb[0], bG = baseRgb[1], bB = baseRgb[2];
  const eR = ejRgb[0], eG = ejRgb[1], eB = ejRgb[2];
  const baseRadiusPx = Math.max(0.55, grainSize * 0.66 * Math.pow(scaleF, 0.72));
  const maxFlyRef = 45 + ejectaForce * 330;

  for (let rIdx = rowFrom; rIdx >= rowTo; rIdx--) {
    const v = rIdx * invRows;
    const baseRy = v * refH;
    const gyField = clamp(Math.floor(v * (fh - 1)), 0, fh - 1);
    const fRowOff = gyField * fw;

    for (let cIdx = 0; cIdx < cols; cIdx++) {
      const u = cIdx * invCols;
      const baseRx = u * refW;

      const hRaw = sampleGridBilinear(hNorm, gw, gh, u, v);
      const prom = sampleGridBilinear(ridgeProm, gw, gh, u, v);
      const h = computeShapedHeight(hRaw, prom, reliefSharpness);
      const tNx = sampleGridBilinear(nxArr, gw, gh, u, v);
      const tNy = sampleGridBilinear(nyArr, gw, gh, u, v);
      const tNz = sampleGridBilinear(nzArr, gw, gh, u, v);
      const tSlope = sampleGridBilinear(slope, gw, gh, u, v);

      const projRy = baseRy - (h - 0.32) * maxLiftRef;
      const prevHoriz = horizonY[cIdx];
      const isOccluded = (reliefLift > 0.02) && (projRy > prevHoriz + 1.1);

      // Lokálne narušenie GPX — BEZ KONŠTANTNÝCH MANTINELOV!
      let dis = 0;
      let carvedAway = false;
      let seed = null;

      if (hasGpx) {
        const gxField = clamp(Math.floor(u * (fw - 1)), 0, fw - 1);
        const fIdx = fRowOff + gxField;
        const localDist = distRef[fIdx];
        const sId = nearestSeed[fIdx];
        if (sId >= 0) seed = seeds[sId];

        if (seed && localDist < disturbRadius * 2.1) {
          // Vektor od trasy k bodu terénu -> zistíme, či sme na VONKAJŠEJ strane zákruty
          const radX = baseRx - seed.rx;
          const radY = baseRy - seed.ry;
          const radLen = Math.hypot(radX, radY) || 1;
          const outDot = (radX / radLen) * seed.outX + (radY / radLen) * seed.outY; // +1 vonkajšok, -1 vnútro

          // 1) Dynamická šírka samotnej brázdy (pri pomalej jazde 1.2 px = takmer neviditeľná!)
          const furrowR = 1.1 + seed.spd * 12.5 + seed.driftEnergy * 11.0;
          if (furrowDepth > 0.02 && localDist < furrowR) {
            const clrProb = (1 - smoothstep(furrowR * 0.2, furrowR, localDist)) * furrowDepth;
            if (hashInt((rIdx * 374761393) ^ (cIdx * 668265263)) < clrProb) {
              // V pomalých úsekoch len ticho zotrie tenkú čiaru; v rýchlych tú časticu vyhodí do priestoru
              if (seed.spd < 0.14 && seed.driftEnergy < 0.15) {
                carvedAway = true;
              } else {
                dis = Math.max(dis, clrProb * (0.4 + seed.spd * 0.6));
              }
            }
          }

          // 2) Asymetrická zóna rozptýlenia: vnútorná strana zákruty ostáva ostrá,
          // vonkajšia strana a rýchle / brzdné zóny sa rozpŕchnu do priestoru!
          if (!carvedAway) {
            const sideFactor = (seed.curv > 0.12)
              ? lerp(0.16, 1.55, smoothstep(-0.35, 0.75, outDot))
              : 0.75;

            const actionEnergy = clamp(
              seed.spd * 0.42 +
              seed.driftEnergy * (0.95 + driftStrength * 0.9) +
              seed.brakeEnergy * 0.85,
              0, 1.8
            );

            // Pri pomalej rovinke (actionEnergy ≈ 0.02) je localReach len ~2 px!
            const localReach = disturbRadius * actionEnergy * sideFactor;
            if (localReach > 2.5 && localDist < localReach * 1.45) {
              const warp = fbm2D(baseRx * 0.017 + 3.1, baseRy * 0.017 - 4.7, 2) * localReach * (0.35 + swirlStr * 0.4);
              const effDist = localDist + warp;
              if (effDist < localReach) {
                const normD = clamp(effDist / Math.max(3, localReach), 0, 1);
                dis = Math.max(dis, clamp(Math.pow(1 - normD, 1.25) * actionEnergy, 0, 1));
              }
            }
          }
        }
      }

      if (carvedAway) continue;

      if (reliefLift > 0.02 && projRy < prevHoriz && dis < 0.35) {
        horizonY[cIdx] = projRy;
      }
      if (isOccluded && dis < 0.22) continue;

      // Dramatické osvetlenie štítov (vysoký kontrast vrcholov vs. čiernych údolí)
      const lightDot = clamp(tNx * lightX + tNy * lightY + tNz * 0.4, 0, 1);
      const ridgeBoost = Math.pow(clamp(h, 0, 1.3), 1.2) * 0.72 + lightDot * 0.62 + Math.max(0, prom) * 0.35 + tSlope * 0.15;
      const surfaceVis = clamp(ridgeBoost * (0.52 + density * 0.78) - 0.22, 0, 1.25);

      const spawnProb = clamp(Math.max(surfaceVis, dis * 0.58), 0, 1);
      if (spawnProb < 0.03) continue;

      const cellHash = (rIdx * 73856093) ^ (cIdx * 19349663);
      if (hashInt(cellHash) > spawnProb) continue;

      const jx = (hashInt(cellHash + 11) - 0.5) * stepRef * 1.15;
      const jy = (hashInt(cellHash + 23) - 0.5) * stepRef * 1.15;
      const finalRx = baseRx + jx;
      const finalRy = projRy + jy;

      let pAlpha = clamp(0.24 + surfaceVis * 0.76, 0.16, 0.97);
      let pSize = baseRadiusPx * (0.72 + hashInt(cellHash + 37) * 0.55);

      if (clumping > 0.04 && dis < 0.15) {
        const cl = fbm2D(baseRx * 0.065, baseRy * 0.065, 2);
        if (cl < -0.18 * clumping && hashInt(cellHash + 41) < clumping * 0.65) continue;
        if (cl > 0.15) {
          pSize *= 1 + cl * clumping * 1.35;
          pAlpha = Math.min(1, pAlpha + cl * clumping * 0.32);
        }
      }

      // Odtrhnutá častica terénu letiaca v jednosmernom prúde driftu / vetra
      if (dis > 0.025 && seed) {
        let dirX, dirY;
        if (ejectaMode === 'wind-blow') {
          dirX = windX * 0.85 + seed.driftX * 0.15;
          dirY = windY * 0.85 + seed.driftY * 0.15;
        } else {
          // 'drift-jets': úzky smerový prúd von zo zákruty (drift) alebo vpred pri brzdení!
          const brk = clamp(seed.brakeEnergy, 0, 1);
          dirX = lerp(seed.driftX, seed.tx * 0.88 + seed.outX * 0.35, brk * 0.7) * 0.85 + windX * 0.15;
          dirY = lerp(seed.driftY, seed.ty * 0.88 + seed.outY * 0.35, brk * 0.7) * 0.85 + windY * 0.15;
        }
        const dLen = Math.hypot(dirX, dirY) || 1;
        dirX /= dLen; dirY /= dLen;

        // Úzky smerový kužeľ (žiadny guľatý oblak na obe strany!)
        const coneAng = (hashInt(cellHash + 73) - 0.5) * Math.PI * (0.14 + swirlStr * 0.62);
        const ca = Math.cos(coneAng), sa = Math.sin(coneAng);
        const vx = dirX * ca - dirY * sa;
        const vy = dirX * sa + dirY * ca;

        const curlX = fbm2D(baseRx * 0.018 + 13.7, baseRy * 0.018 - 8.2, 2) * 1.6;
        const curlY = fbm2D(baseRx * 0.018 - 29.1, baseRy * 0.018 + 17.4, 2) * 1.6;

        const flight = maxFlyRef * Math.pow(dis, 1.05) * (0.15 + Math.pow(hashInt(cellHash + 61), 1.35) * 1.15);
        const dRx = finalRx + vx * flight + curlX * flight * (0.15 + swirlStr * 0.55);
        const dRy = finalRy + vy * flight + curlY * flight * (0.15 + swirlStr * 0.55) - flight * (0.08 + reliefLift * 0.18);

        const px = dRx * scaleF, py = dRy * scaleF;
        if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) continue;

        const distFade = clamp(1 - (flight / Math.max(1, maxFlyRef * 1.35)) * 0.65, 0.16, 1.0);
        const tintMix = clamp(dis * ejTint * 1.15, 0, 1);
        const spark = (hashInt(cellHash + 97) - 0.5) * 24;
        const pR = clamp(Math.round(lerp(bR, eR, tintMix) + spark), 0, 255);
        const pG = clamp(Math.round(lerp(bG, eG, tintMix) + spark), 0, 255);
        const pB = clamp(Math.round(lerp(bB, eB, tintMix) + spark), 0, 255);

        splatParticle(data, W, H, px, py, pSize * (0.65 + distFade * 0.4), pR, pG, pB, pAlpha * distFade);
        ctxObj.emittedCount += 1;
        continue;
      }

      // Neporušená častica na 3D reliéfe hrebeňa
      const px = finalRx * scaleF, py = finalRy * scaleF;
      if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) continue;

      const shadeFactor = clamp(0.34 + lightDot * 0.48 + clamp(h, 0, 1.3) * 0.36, 0.2, 1.18);
      const spark = (hashInt(cellHash + 101) - 0.5) * 22;
      const pR = clamp(Math.round(bR * shadeFactor + spark), 0, 255);
      const pG = clamp(Math.round(bG * shadeFactor + spark), 0, 255);
      const pB = clamp(Math.round(bB * shadeFactor + spark), 0, 255);

      splatParticle(data, W, H, px, py, pSize, pR, pG, pB, pAlpha);
      ctxObj.emittedCount += 1;
    }
  }
}

/**
 * 2. PRIECHOD: Smerové balistické driftové prúdy priamo zo zákrut a brzdných zón GPX!
 * Kde ideš pomaly po rovinke -> 0 častíc (čistá, tenká stopa).
 * Kde driftuješ zákrutou alebo brzdíš -> dlhý, hustý jednosmerný vejár kryštálikov
 * a hrudiek vystrelený ďaleko do priestoru!
 */
function renderDirectionalDriftPlumes(ctxObj, data) {
  const {
    W, H, scaleF, grainSize, clumping, reliefLift, reliefSharpness, maxLiftRef,
    driftStrength, ejectaForce, swirlStr, ejectaMode, windX, windY, ejTint,
    baseRgb, ejRgb, terrain, gpxField
  } = ctxObj;

  if (ejectaForce <= 0.02 || driftStrength <= 0.02) return;
  const spine = gpxField.spineSamples;
  if (!spine || spine.length < 2) return;

  const { gw, gh, hNorm, ridgeProm } = terrain;
  const bR = baseRgb[0], bG = baseRgb[1], bB = baseRgb[2];
  const eR = ejRgb[0], eG = ejRgb[1], eB = ejRgb[2];
  const baseRadiusPx = Math.max(0.55, grainSize * 0.68 * Math.pow(scaleF, 0.72));

  // Dlhý dramatický dolet driftového prúdu (až 460 ref px v najostrejších zákrutách!)
  const maxJetRef = 75 + ejectaForce * 385;
  const budgetPerSample = Math.round(lerp(18, 95, driftStrength));

  for (let i = 0; i < spine.length; i++) {
    const s = spine[i];
    // Energia vystrelenia: v pomalých pasážach pod prahom -> NULA vyvrhnutia!
    const jetEnergy = Math.max(
      s.driftEnergy * 1.15,
      s.brakeEnergy * 0.95,
      Math.pow(s.spd, 2.4) * 0.42
    );
    if (jetEnergy < 0.14) continue;

    // Presná 3D výška štartu na povrchu hrebeňa
    const hRaw = sampleGridBilinear(hNorm, gw, gh, s.u, s.v);
    const prom = sampleGridBilinear(ridgeProm, gw, gh, s.u, s.v);
    const h = computeShapedHeight(hRaw, prom, reliefSharpness);
    const startRx = s.rx;
    const startRy = s.ry - (h - 0.32) * maxLiftRef;

    // Jednosmerný vektor výstrelu prachu (drift von zo zákruty vs. brzdný šmyk vpred vs. vietor)
    let dirX, dirY;
    if (ejectaMode === 'wind-blow') {
      dirX = windX * 0.8 + s.driftX * 0.2;
      dirY = windY * 0.8 + s.driftY * 0.2;
    } else if (s.brakeEnergy > s.driftEnergy) {
      // Brzdový šmyk: letí dopredu po dotyčnici + mierne von
      dirX = s.tx * 0.84 + s.outX * 0.42;
      dirY = s.ty * 0.84 + s.outY * 0.42;
    } else {
      // Drift v zákrute: ostro von tangenciálne + odstredivo v JEDNOM smere!
      dirX = s.driftX;
      dirY = s.driftY;
    }
    const dLen = Math.hypot(dirX, dirY) || 1;
    dirX /= dLen; dirY /= dLen;

    const count = Math.floor(budgetPerSample * Math.pow(jetEnergy, 1.35));
    const localJetLen = maxJetRef * Math.pow(jetEnergy, 1.15);

    for (let k = 0; k < count; k++) {
      const hSeed = (i * 19349663) ^ (k * 83492791);
      // Úzky usmernený prúd (±7°..±26°), žiadna guľa okolo trasy!
      const spread = (hashInt(hSeed + 7) - 0.5) * Math.PI * (0.09 + swirlStr * 0.28);
      const ca = Math.cos(spread), sa = Math.sin(spread);
      const vx = dirX * ca - dirY * sa;
      const vy = dirX * sa + dirY * ca;

      // Rozloženie po dĺžke prúdu (husté jadro pri odtrhnutí, jemný dlhý chvost do prázdna)
      const uDist = Math.pow(hashInt(hSeed + 19), 1.55 - ejectaForce * 0.35);
      const dist = 3 + localJetLen * uDist;

      // Koherentná vírivá turbulencia narastajúca so vzdialenosťou letu
      const tPosX = startRx + vx * dist;
      const tPosY = startRy + vy * dist;
      const turb = dist * (0.08 + swirlStr * 0.32) * uDist;
      const curlX = fbm2D(tPosX * 0.015 + 5.1, tPosY * 0.015 - 3.7, 2) * turb;
      const curlY = fbm2D(tPosX * 0.015 - 11.4, tPosY * 0.015 + 9.2, 2) * turb;

      // Mierny vzlet oblaku nad hrebeň v 3D
      const lift = dist * (0.06 + reliefLift * 0.14);
      const px = (tPosX + curlX) * scaleF;
      const py = (tPosY + curlY - lift) * scaleF;
      if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) continue;

      const fade = clamp(1 - uDist * 0.78, 0.12, 1.0);
      const isLump = clumping > 0.14 && hashInt(hSeed + 31) < (clumping * clumping * 0.09);

      const tintMix = clamp((0.35 + uDist * 0.75) * ejTint, 0, 1);
      const spark = (hashInt(hSeed + 43) - 0.5) * 28;
      const pR = clamp(Math.round(lerp(bR, eR, tintMix) + spark), 0, 255);
      const pG = clamp(Math.round(lerp(bG, eG, tintMix) + spark), 0, 255);
      const pB = clamp(Math.round(lerp(bB, eB, tintMix) + spark), 0, 255);
      const pAlpha = clamp((0.32 + hashInt(hSeed + 53) * 0.62) * fade, 0.08, 0.94);

      if (isLump) {
        const lumpR = baseRadiusPx * (1.7 + clumping * 2.6) * (0.65 + fade * 0.55);
        splatParticle(data, W, H, px, py, lumpR, pR, pG, pB, Math.min(0.96, pAlpha * 1.2));
        // 3 drobné omrvinky v smere letu za hrudkou
        for (let m = 0; m < 3; m++) {
          const ma = hashInt(hSeed + 67 + m * 11) * Math.PI * 2;
          const md = lumpR * (1.2 + hashInt(hSeed + 83 + m * 11) * 2.2);
          splatParticle(data, W, H, px + Math.cos(ma) * md, py + Math.sin(ma) * md, baseRadiusPx * 0.8, pR, pG, pB, pAlpha * 0.7);
        }
      } else {
        const pSize = baseRadiusPx * (0.62 + hashInt(hSeed + 61) * 0.55) * (0.6 + fade * 0.45);
        splatParticle(data, W, H, px, py, pSize, pR, pG, pB, pAlpha);
      }
      ctxObj.emittedCount += 1;
    }
  }
}

export async function renderPowderLayerToCanvas(layer, points, geo, W, H, scaleF, isExport = false) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!geo) return { canvas: outCanvas, isFallback: true, particleCount: 0 };

  const params = layer.params || {};
  const terrain = await resolveTerrainPhysics(geo, isExport);
  const ctxObj = preparePowderContext(points, geo, W, H, scaleF, terrain, params);

  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(W, H);
  processPowderRows(ctxObj, imgData.data, ctxObj.rows - 1, 0);
  renderDirectionalDriftPlumes(ctxObj, imgData.data);
  ctx.putImageData(imgData, 0, 0);

  return {
    canvas: outCanvas,
    isFallback: terrain.isFallback,
    tileCount: terrain.tileCount,
    particleCount: ctxObj.emittedCount
  };
}

export async function renderPowderLayerAsync(layer, points, geo, W, H, scaleF, { onProgress = null, isCancelled = null } = {}) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!geo) return outCanvas;

  const params = layer.params || {};
  if (onProgress) onProgress(5);
  const terrain = await resolveTerrainPhysics(geo, true);
  if (isCancelled && isCancelled()) throw new Error('CANCELLED');

  if (onProgress) onProgress(12);
  const ctxObj = preparePowderContext(points, geo, W, H, scaleF, terrain, params);
  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(W, H);

  await new Promise((resolve, reject) => {
    let rowCur = ctxObj.rows - 1;
    const totalRows = Math.max(1, ctxObj.rows);
    const chunkRows = 28;
    function step() {
      if (isCancelled && isCancelled()) { reject(new Error('CANCELLED')); return; }
      const t0 = performance.now();
      while (rowCur >= 0 && performance.now() - t0 < 22) {
        const nextRow = Math.max(0, rowCur - chunkRows + 1);
        processPowderRows(ctxObj, imgData.data, rowCur, nextRow);
        rowCur = nextRow - 1;
      }
      const done = totalRows - Math.max(0, rowCur + 1);
      if (onProgress) onProgress(12 + Math.round((done / totalRows) * 74));
      if (rowCur >= 0) requestAnimationFrame(step);
      else resolve();
    }
    requestAnimationFrame(step);
  });

  if (isCancelled && isCancelled()) throw new Error('CANCELLED');
  if (onProgress) onProgress(90);
  renderDirectionalDriftPlumes(ctxObj, imgData.data);
  ctx.putImageData(imgData, 0, 0);
  if (onProgress) onProgress(100);
  return outCanvas;
}

export const powderLayerPlugin = {
  id: 'powder',
  name: 'Prach & Reliéf (3D DEM + Drift)',
  description: 'Dramatický 3D časticový reliéf s jednostranným driftovým vyvrhnutím v zákrutách',
  order: 33,
  params: [
    { key: 'powderColor',     label: 'Farba prachu / cukru',                type: 'color',  default: '#eaf4f8' },
    { key: 'ejectaColor',     label: 'Akcent driftového oblaku',            type: 'color',  default: '#7dd3fc' },
    { key: 'ejectaTint',      label: 'Podiel akcentu pri vyvrhnutí',        type: 'range',  min: 0,   max: 100, step: 2,   default: 30,  unit: '%' },
    { key: 'reliefLift',      label: '3D zdvih reliéfu (0% = 2D 1:1)',      type: 'range',  min: 0,   max: 100, step: 2,   default: 62,  unit: '%' },
    { key: 'reliefSharpness', label: 'Zosilnenie a ostrosť štítov (Z)',     type: 'range',  min: 0.5, max: 4.0, step: 0.1, default: 2.2, unit: '×' },
    { key: 'lightAngle',      label: 'Smer nasvietenia hrebeňov',           type: 'range',  min: 0,   max: 359, step: 1,   default: 315, unit: '°' },
    { key: 'density',         label: 'Hustota častíc prachu',               type: 'range',  min: 15,  max: 100, step: 1,   default: 68,  unit: '%' },
    { key: 'grainSize',       label: 'Veľkosť zrna častíc',                 type: 'range',  min: 0.5, max: 3.0, step: 0.1, default: 1.0, unit: '×' },
    { key: 'clumping',        label: 'Zhlukovanie & hrudky',                type: 'range',  min: 0,   max: 100, step: 2,   default: 32,  unit: '%' },
    { key: 'speedContrast',   label: 'Dynamika rýchlosti (pomalé = tenké)', type: 'range',  min: 0,   max: 100, step: 2,   default: 72,  unit: '%' },
    { key: 'driftStrength',   label: 'Sila driftu v zákrutách (prúd von)',  type: 'range',  min: 0,   max: 100, step: 2,   default: 82,  unit: '%' },
    { key: 'ejectaForce',     label: 'Dolet vyvrhnutého materiálu',         type: 'range',  min: 0,   max: 100, step: 2,   default: 80,  unit: '%' },
    { key: 'disturbRadius',   label: 'Šírka odtrhnutia povrchu v akcii',    type: 'range',  min: 15,  max: 300, step: 5,   default: 110, unit: ' px' },
    { key: 'swirlStrength',   label: 'Rozptyl & turbulencia prúdu',         type: 'range',  min: 0,   max: 100, step: 2,   default: 48,  unit: '%' },
    {
      key: 'ejectaMode', label: 'Smer vyvrhnutia materiálu', type: 'select', default: 'drift-jets',
      options: [
        { value: 'drift-jets', label: 'Jednosmerný drift zo zákrut + brzdenie Δv' },
        { value: 'wind-blow',  label: 'Odfuk vetrom do prázdna' }
      ]
    },
    { key: 'windAngle',       label: 'Smer vetra (pre režim Odfuk)',        type: 'range',  min: 0,   max: 359, step: 1,   default: 55,  unit: '°' },
    { key: 'furrowDepth',     label: 'Čistota vyrezanej stopy',             type: 'range',  min: 0,   max: 100, step: 2,   default: 68,  unit: '%' }
  ],
  renderToCanvas: renderPowderLayerToCanvas,
  renderAsync: renderPowderLayerAsync
};

export function register(registry) {
  registry.registerLayerType(powderLayerPlugin);
}
