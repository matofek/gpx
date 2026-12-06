/* ==========================================================================
 * ŠTRBINA // GPX v2.8 — Vrstva: Prach & Reliéf (3D Časticový DEM + Rozptýlenie)
 *
 * Skutočný časticový povrch (point-cloud) reálneho GPS terénu (AWS DEM):
 *  - Státisíce ostrých kryštalických častíc usadených na 3D reliéfe so
 *    skrytými plochami (front-to-back horizon buffer) — hrebene a vrcholy
 *    vystupujú z hlbokého tieňa, pričom prázdny priestor ostáva priehľadný.
 *  - Prechod GPX trasy fyzicky ODTRHÁVA samotné častice povrchu terénu a
 *    vyvrhuje ich do priestoru v podobe vírivého, rozprášeného oblaku prachu
 *    (exaktná 2D EDT vzdialenosť + GPX rýchlosť, krivosť, brzdenie Δv +
 *    turbulentný curl-like šum + vietor a sklon svahu).
 *  - Jednotný posuvník `clumping` (Zhlukovanie & hrudky) mení materiál od
 *    ultra-jemného cukrového/kriedového oparu až po zhluky a vyvrhnuté hrudky.
 *  - 100 % deterministické a mierkovo nezávislé medzi náhľadom a ISO B1.
 * ========================================================================== */

import {
  clamp, lerp, smoothstep, catmullRom, hexToRgb,
  hash2D, valNoise2D, wrapAngleDiff
} from '../../core/utils.js?v=2.8';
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

/** Rýchly deterministický 1D hash [0..1] pre konzistentné častice v náhľade aj B1 */
function hashInt(n) {
  let x = (n ^ 0x9e3779b9) | 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b);
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
}

/* --- Exaktná 2D EDT vzdialenosť od GPX trasy (O(fw * fh)) --- */
function edt1D(f, idxIn, n, dOut, idxOut, v, z) {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    const fq = f[q];
    if (fq >= INF * 0.5) continue;
    let s;
    while (true) {
      const r = v[k];
      const fr = f[r];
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
    const r = v[k];
    const dq = q - r;
    dOut[q] = dq * dq + f[r];
    idxOut[q] = idxIn[r];
  }
}

function computeExactEDT2D(seedMask, seedIdGrid, gw, gh) {
  const size = gw * gh;
  const tmpDist = new Float32Array(size);
  const tmpSeed = new Int32Array(size);
  const distSq = new Float32Array(size);
  const nearestSeed = new Int32Array(size);

  const maxDim = Math.max(gw, gh);
  const f = new Float32Array(maxDim);
  const idxIn = new Int32Array(maxDim);
  const dOut = new Float32Array(maxDim);
  const idxOut = new Int32Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float32Array(maxDim + 1);

  for (let x = 0; x < gw; x++) {
    for (let y = 0; y < gh; y++) {
      const i = y * gw + x;
      f[y] = seedMask[i] ? 0 : INF;
      idxIn[y] = seedIdGrid[i];
    }
    edt1D(f, idxIn, gh, dOut, idxOut, v, z);
    for (let y = 0; y < gh; y++) {
      const i = y * gw + x;
      tmpDist[i] = dOut[y];
      tmpSeed[i] = idxOut[y];
    }
  }

  for (let y = 0; y < gh; y++) {
    const rowOff = y * gw;
    for (let x = 0; x < gw; x++) {
      f[x] = tmpDist[rowOff + x];
      idxIn[x] = tmpSeed[rowOff + x];
    }
    edt1D(f, idxIn, gw, dOut, idxOut, v, z);
    for (let x = 0; x < gw; x++) {
      distSq[rowOff + x] = dOut[x];
      nearestSeed[rowOff + x] = idxOut[x];
    }
  }
  return { distSq, nearestSeed };
}

/** Syntetický záložný reliéf s výraznými vrcholmi (len ak je AWS DEM offline) */
function buildFallbackDem(geo, gridScale) {
  const gw = Math.max(64, Math.round(geo.W * gridScale));
  const gh = Math.max(64, Math.round(geo.H * gridScale));
  const heights = new Float32Array(gw * gh);
  const invW = 1 / gw;
  const invH = 1 / gh;
  let minH = Infinity, maxH = -Infinity;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const nx = x * invW * 5.2;
      const ny = y * invH * 5.2;
      const ridge = 1 - Math.abs(fbm2D(nx, ny, 3) * 1.8);
      const h = 320 + ridge * ridge * 580 + fbm2D(nx * 2.1, ny * 2.1, 2) * 140;
      heights[y * gw + x] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  return {
    gw, gh, z: 0, tileCount: 0,
    cellMeters: Math.max(8, geo.metersPerPx * (geo.W / gw)),
    minH, maxH, heights, isFallback: true
  };
}

/** Predpočíta normalizovanú výšku, normály (Horn 3×3) a spádové vektory z DEM */
function buildTerrainPhysics(dem) {
  const { gw, gh, heights, cellMeters, minH, maxH } = dem;
  const size = gw * gh;
  const hNorm = new Float32Array(size);
  const nxArr = new Float32Array(size);
  const nyArr = new Float32Array(size);
  const nzArr = new Float32Array(size);
  const slope = new Float32Array(size);

  const hSpan = Math.max(10, maxH - minH);
  const inv8Cell = 1 / Math.max(0.5, 8 * cellMeters);
  let slopeSum = 0;

  for (let y = 0; y < gh; y++) {
    const ym = Math.max(0, y - 1) * gw;
    const y0 = y * gw;
    const yp = Math.min(gh - 1, y + 1) * gw;
    for (let x = 0; x < gw; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(gw - 1, x + 1);
      const idx = y0 + x;
      hNorm[idx] = clamp((heights[idx] - minH) / hSpan, 0, 1);

      const a = heights[ym + xm], b = heights[ym + x], c = heights[ym + xp];
      const d = heights[y0 + xm],                      f = heights[y0 + xp];
      const g = heights[yp + xm], h = heights[yp + x], i = heights[yp + xp];

      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) * inv8Cell * 2.4;
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) * inv8Cell * 2.4;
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
  const normScale = 1 / (avgSlope * 2.4);
  for (let i = 0; i < size; i++) {
    slope[i] = clamp(slope[i] * normScale, 0, 1);
  }

  return { gw, gh, hNorm, nxArr, nyArr, nzArr, slope, isFallback: !!dem.isFallback, tileCount: dem.tileCount };
}

function sampleGridBilinear(arr, gw, gh, u, v) {
  const gx = clamp(u * (gw - 1), 0, gw - 1.001);
  const gy = clamp(v * (gh - 1), 0, gh - 1.001);
  const ix = gx | 0;
  const iy = gy | 0;
  const fx = gx - ix;
  const fy = gy - iy;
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
  try {
    dem = await loadDemGridForGeo(geo, gridScale);
  } catch (_err) {
    dem = buildFallbackDem(geo, gridScale);
  }

  const phys = buildTerrainPhysics(dem);
  if (demPowderCache.size > 6) {
    demPowderCache.delete(demPowderCache.keys().next().value);
  }
  demPowderCache.set(key, phys);
  return phys;
}

/**
 * Postaví exaktné 2D pole vzdialeností a GPX dynamiky okolo trasy (v referenčných pixeloch).
 * Každá častica na teréne tak v O(1) čase zistí vzdialenosť k trase, smer jazdy,
 * odstredivú stranu zákruty, rýchlosť aj intenzitu brzdenia Δv.
 */
function buildGpxDisturbanceField(points, W, H, scaleF) {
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

  if (!points || points.length < 2) {
    return { fw, fh, refW, refH, cellRef: 1, distRef: new Float32Array(size).fill(1e6), nearestSeed: seedIdGrid, seeds };
  }

  const nPts = points.length;
  const signedCurv = new Float32Array(nPts);
  for (let i = 1; i < nPts - 1; i++) {
    signedCurv[i] = wrapAngleDiff(points[i + 1].ang - points[i - 1].ang);
  }

  const wToFx = fw / W;
  const hToFy = fh / H;

  for (let i = 1; i < nPts; i++) {
    const a = points[i - 1];
    const b = points[i];
    const p0 = points[Math.max(0, i - 2)];
    const p3 = points[Math.min(nPts - 1, i + 1)];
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
      const tx = Math.cos(ang);
      const ty = Math.sin(ang);
      const sCurv = lerp(signedCurv[i - 1], signedCurv[i], t);
      const outSign = sCurv >= 0 ? -1 : 1;
      // Jednotkový vektor von zo zákruty (kolmo na dotyčnicu)
      const outX = -ty * outSign;
      const outY = tx * outSign;

      const idx = seeds.length;
      seeds.push({
        rx: cx / scaleF,
        ry: cy / scaleF,
        tx, ty,
        outX, outY,
        spd: lerp(a.nSpeed ?? 0.5, b.nSpeed ?? 0.5, t),
        curv: lerp(a.nCurv ?? 0, b.nCurv ?? 0, t),
        decel: lerp(a.nDecel ?? 0, b.nDecel ?? 0, t),
        grade: lerp(a.nGrade ?? 0.5, b.nGrade ?? 0.5, t)
      });

      const fIdx = gy * fw + gx;
      seedMask[fIdx] = 1;
      seedIdGrid[fIdx] = idx;
    }
  }

  const { distSq, nearestSeed } = computeExactEDT2D(seedMask, seedIdGrid, fw, fh);
  const cellRef = ((refW / fw) + (refH / fh)) * 0.5;
  const distRef = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    distRef[i] = Math.sqrt(distSq[i]) * cellRef;
  }

  return { fw, fh, refW, refH, cellRef, distRef, nearestSeed, seeds };
}

/** Zapíše ostrý časticový splat (zrnko alebo hrudku) do RGBA buffera so screen-like sčítaním jasu */
function splatParticle(data, W, H, fx, fy, radiusPx, r, g, b, alpha) {
  if (alpha < 0.015) return;
  if (fx < 0 || fx >= W - 1 || fy < 0 || fy >= H - 1) return;

  if (radiusPx <= 0.85) {
    // Subpixelové bilineárne ostré 1 px kryštáliky (presne ako referenčná bodkovaná akvatinta)
    const ix = fx | 0;
    const iy = fy | 0;
    const dx = fx - ix;
    const dy = fy - iy;
    const w00 = (1 - dx) * (1 - dy);
    const w10 = dx * (1 - dy);
    const w01 = (1 - dx) * dy;
    const w11 = dx * dy;

    const blendPx = (pxIdx, w) => {
      const a = alpha * w;
      if (a < 0.012) return;
      const j = pxIdx * 4;
      const oldA = data[j + 3] / 255;
      const outA = a + oldA * (1 - a);
      if (outA > 0.001) {
        // Screen-like akumulácia pri hustých hrebeňoch pre iskrivý biely/práškový lesk
        const inv = 1 - a;
        data[j]     = clamp(Math.round((r * a + data[j] * oldA * inv) / outA), 0, 255);
        data[j + 1] = clamp(Math.round((g * a + data[j + 1] * oldA * inv) / outA), 0, 255);
        data[j + 2] = clamp(Math.round((b * a + data[j + 2] * oldA * inv) / outA), 0, 255);
        data[j + 3] = clamp(Math.round(outA * 255), 0, 255);
      }
    };

    const p = iy * W + ix;
    blendPx(p, w00);
    blendPx(p + 1, w10);
    blendPx(p + W, w01);
    blendPx(p + W + 1, w11);
    return;
  }

  // Väčšie zrnko alebo hrudka (ostré kruhové zrnko pre B1 aj vyššie clumping)
  const rInt = Math.ceil(radiusPx);
  const cx = Math.round(fx);
  const cy = Math.round(fy);
  const r2 = radiusPx * radiusPx;
  const x0 = Math.max(0, cx - rInt);
  const x1 = Math.min(W - 1, cx + rInt);
  const y0 = Math.max(0, cy - rInt);
  const y1 = Math.min(H - 1, cy + rInt);

  for (let y = y0; y <= y1; y++) {
    const dy = y - fy;
    const dy2 = dy * dy;
    const rowOff = y * W;
    for (let x = x0; x <= x1; x++) {
      const dx = x - fx;
      const d2 = dx * dx + dy2;
      if (d2 > r2) continue;
      const edge = 1 - smoothstep(r2 * 0.45, r2, d2);
      const a = alpha * edge;
      if (a < 0.012) continue;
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

/**
 * Jadro časticovej simulácie: prechádza riadky terénu SPREDU DOZADU (front-to-back)
 * s horizon-line oklúziou, čím vytvára ostré 3D hrebene a v zóne GPX trasy
 * fyzicky odtrháva a rozptyľuje častice do turbulentného mraku prachu.
 */
function preparePowderContext(points, geo, W, H, scaleF, terrain, params) {
  const refW = W / scaleF;
  const refH = H / scaleF;

  const density = clamp((params.density ?? 68) / 100, 0.1, 1.0);
  const grainSize = clamp(params.grainSize ?? 1.0, 0.4, 3.0);
  const clumping = clamp((params.clumping ?? 32) / 100, 0, 1);
  const reliefLift = clamp((params.reliefLift ?? 52) / 100, 0, 1);
  const lightRad = ((params.lightAngle ?? 315) * Math.PI) / 180;
  const lightX = Math.sin(lightRad);
  const lightY = -Math.cos(lightRad);

  const disturbRadius = clamp(params.disturbRadius ?? 135, 15, 360);
  const swirlStr = clamp((params.swirlStrength ?? 72) / 100, 0, 1);
  const ejectaForce = clamp((params.ejectaForce ?? 76) / 100, 0, 1);
  const furrowDepth = clamp((params.furrowDepth ?? 45) / 100, 0, 1);
  const modDepth = clamp((params.modDepth ?? 70) / 100, 0, 1);
  const ejectaMode = params.ejectaMode || 'gpx-dynamic';
  const windRad = ((params.windAngle ?? 55) * Math.PI) / 180;
  const windX = Math.cos(windRad);
  const windY = Math.sin(windRad);
  const ejTint = clamp((params.ejectaTint ?? 28) / 100, 0, 1);

  const baseRgb = hexToRgb(params.powderColor || '#eaf4f8');
  const ejRgb = hexToRgb(params.ejectaColor || '#7dd3fc');

  // Referenčný krok časticovej mriežky (1.15 .. 2.25 ref px -> ~200k až ~500k bodov terénu)
  const stepRef = lerp(2.25, 1.18, density);
  const cols = Math.max(48, Math.ceil(refW / stepRef));
  const rows = Math.max(48, Math.ceil(refH / stepRef));

  // Maximálny 2.5D vertikálny zdvih reliéfu v referenčných pixeloch
  const maxLiftRef = reliefLift * 145;
  // Front-to-back horizon buffer (v referenčných súradniciach Y): chráni hrebene pred pozadím
  const horizonY = new Float32Array(cols + 1);
  horizonY.fill(refH + 999);

  const gpxField = buildGpxDisturbanceField(points, W, H, scaleF);

  return {
    W, H, scaleF, refW, refH, cols, rows, stepRef,
    density, grainSize, clumping, reliefLift, maxLiftRef,
    lightX, lightY, disturbRadius, swirlStr, ejectaForce,
    furrowDepth, modDepth, ejectaMode, windX, windY, ejTint,
    baseRgb, ejRgb, terrain, gpxField, horizonY,
    emittedCount: 0
  };
}

/** Spracuje dávku riadkov terénu od `rowFrom` (bližšie k divákovi) smerom dozadu po `rowTo` */
function processPowderRows(ctxObj, data, rowFrom, rowTo) {
  const {
    W, H, scaleF, refW, refH, cols, rows, stepRef,
    density, grainSize, clumping, reliefLift, maxLiftRef,
    lightX, lightY, disturbRadius, swirlStr, ejectaForce,
    furrowDepth, modDepth, ejectaMode, windX, windY, ejTint,
    baseRgb, ejRgb, terrain, gpxField, horizonY
  } = ctxObj;

  const { gw, gh, hNorm, nxArr, nyArr, nzArr, slope } = terrain;
  const { fw, fh, distRef, nearestSeed, seeds } = gpxField;
  const hasGpx = seeds.length > 0;

  const invCols = 1 / Math.max(1, cols - 1);
  const invRows = 1 / Math.max(1, rows - 1);

  const bR = baseRgb[0], bG = baseRgb[1], bB = baseRgb[2];
  const eR = ejRgb[0], eG = ejRgb[1], eB = ejRgb[2];

  // Referenčná veľkosť 1 kryštálika na cieľovom rozlíšení
  const baseRadiusPx = Math.max(0.55, grainSize * 0.68 * Math.pow(scaleF, 0.72));
  const maxFlyRef = (45 + ejectaForce * 290);

  for (let rIdx = rowFrom; rIdx >= rowTo; rIdx--) {
    const v = rIdx * invRows;
    const baseRy = v * refH;
    const gyField = clamp(Math.floor(v * (fh - 1)), 0, fh - 1);
    const fRowOff = gyField * fw;

    for (let cIdx = 0; cIdx < cols; cIdx++) {
      const u = cIdx * invCols;
      const baseRx = u * refW;

      // 1. Terénne dáta z reálneho AWS DEM
      const h = sampleGridBilinear(hNorm, gw, gh, u, v);
      const tNx = sampleGridBilinear(nxArr, gw, gh, u, v);
      const tNy = sampleGridBilinear(nyArr, gw, gh, u, v);
      const tNz = sampleGridBilinear(nzArr, gw, gh, u, v);
      const tSlope = sampleGridBilinear(slope, gw, gh, u, v);

      // 2.5D zdvih bodu terénu (pri reliefLift = 0 je presne 1:1 2D pôdorys)
      // Posunieme mierne nadol podľa priemernej výšky, aby horné kopce neutiekli mimo plátno
      const projRy = baseRy - (h - 0.35) * maxLiftRef;

      // 2. Front-to-back horizon oklúzia (skryté zadné svahy za poprednými hrebeňmi)
      const prevHoriz = horizonY[cIdx];
      const isOccluded = (reliefLift > 0.02) && (projRy > prevHoriz + 1.2);

      // 3. Lokálna GPX energia narušenia (rozptýlenie povrchu!)
      let dis = 0;
      let coreBlast = 0;
      let seed = null;
      let localDist = 1e6;

      if (hasGpx) {
        const gxField = clamp(Math.floor(u * (fw - 1)), 0, fw - 1);
        const fIdx = fRowOff + gxField;
        localDist = distRef[fIdx];
        const sId = nearestSeed[fIdx];
        if (sId >= 0) seed = seeds[sId];

        if (seed && localDist < disturbRadius * 1.95) {
          // Kombinovaná dynamická energia jazdy (rýchlosť + odstredivka + brzdenie Δv)
          const gpxEnergy = clamp(seed.spd * 0.45 + seed.curv * 0.65 + seed.decel * 0.85, 0.08, 1.35);
          const localReach = disturbRadius * lerp(1.0, 0.42 + gpxEnergy * 1.15, modDepth);

          // Organický roztrhaný okraj zóny rozptýlenia (ako na pravej strane referenčných obrázkov!)
          const frontWarp = fbm2D(baseRx * 0.016 + 4.3, baseRy * 0.016 - 2.9, 3) * localReach * (0.45 + swirlStr * 0.45);
          const effDist = localDist + frontWarp;

          if (effDist < localReach) {
            const normD = clamp(effDist / Math.max(8, localReach), 0, 1);
            // Silné plynulé rozptýlenie zvnútra von
            dis = Math.pow(1 - normD, 1.15) * clamp(0.65 + gpxEnergy * 0.55, 0.4, 1.25);
            dis = clamp(dis, 0, 1);

            // Okamžité jadro stopy (voliteľné vyfúknutie brázdy podľa furrowDepth)
            if (furrowDepth > 0.01 && localDist < 18) {
              coreBlast = (1 - smoothstep(2, 18, localDist)) * furrowDepth;
            }
          }
        }
      }

      // Aktualizácia horizontu: iba pevný, nerozprášený hrebeň zakrýva terén za sebou
      if (reliefLift > 0.02 && projRy < prevHoriz && dis < 0.42) {
        horizonY[cIdx] = projRy;
      }

      // Skryté zadné svahy neemitujú (s výnimkou silne vyvrhnutých oblakov nad horizontom)
      if (isOccluded && dis < 0.28) continue;

      // 4. Plastické osvetlenie reliéfu — jasné mrazivé hrebene vs. temné údolia (ako na ukážke)
      const lightDot = clamp(tNx * lightX + tNy * lightY + tNz * 0.45, 0, 1);
      // Vrcholy a nasvietené hrebene sú najhustejšie a najjasnejšie
      const crestBoost = Math.pow(h, 1.15) * 0.68 + lightDot * 0.62 + tSlope * 0.18;
      const surfaceVisibility = clamp(crestBoost * (0.55 + density * 0.72) - 0.16, 0, 1.2);

      // V rozptýlenej zóne dovoľujeme prejaviť aj čiastočne zatienené častice, aby oblak pôsobil plne
      const spawnProb = clamp(Math.max(surfaceVisibility, dis * 0.72), 0, 1);
      if (spawnProb < 0.03) continue;

      const cellHash = (rIdx * 73856093) ^ (cIdx * 19349663);
      const r0 = hashInt(cellHash);
      if (r0 > spawnProb) continue;

      // Deterministický sub-bunkový jitter proti pravidelnej mriežke
      const jx = (hashInt(cellHash + 11) - 0.5) * stepRef * 1.15;
      const jy = (hashInt(cellHash + 23) - 0.5) * stepRef * 1.15;
      let finalRx = baseRx + jx;
      let finalRy = projRy + jy;

      // Jas a krytie neporušenej častice na hrebeni
      let pAlpha = clamp(0.28 + surfaceVisibility * 0.72, 0.18, 0.96);
      let pSize = baseRadiusPx * (0.72 + hashInt(cellHash + 37) * 0.58);
      let tintMix = 0;

      // Zhlukovanie (`clumping`) priamo na teréne (zhluky cukru na svahoch)
      if (clumping > 0.04 && dis < 0.2) {
        const cl = fbm2D(baseRx * 0.065, baseRy * 0.065, 2);
        if (cl < -0.18 * clumping && hashInt(cellHash + 41) < clumping * 0.65) continue;
        if (cl > 0.15) {
          pSize *= 1 + cl * clumping * 1.35;
          pAlpha = Math.min(1, pAlpha + cl * clumping * 0.35);
        }
      }

      // 5. FYZICKÉ ODTRHNUTIE & ROZPTÝLENIE ČASTÍC DO PRIESTORU (TO HLAVNÉ Z PRÍLOH!)
      if (dis > 0.015 && seed) {
        // Koľko mikro-častíc sa uvoľní z tohto narušeného bodu (1 pôvodná + 1–2 extra oblakové pri vysokej energii)
        const burstCopies = (dis > 0.24 && ejectaForce > 0.15)
          ? (hashInt(cellHash + 53) < dis * 0.85 ? 2 : 1)
          : 1;

        // Vektor od osi GPX trasy k častici
        const radX = baseRx - seed.rx;
        const radY = baseRy - seed.ry;
        const radLen = Math.hypot(radX, radY) || 1;
        const rUx = radX / radLen;
        const rUy = radY / radLen;

        // Smerový vektor rozptýlenia podľa zvoleného režimu
        let dirX, dirY;
        if (ejectaMode === 'wind-blow') {
          // Prach odviaty vetrom z vrcholov do prázdna (presne pravá strana 2. prílohy!)
          dirX = windX * 0.78 + rUx * 0.22;
          dirY = windY * 0.78 + rUy * 0.22;
        } else if (ejectaMode === 'explode') {
          // Explozívne všesmerové rozprášenie + stúpanie oparu nahor
          dirX = rUx * 0.75 + seed.outX * 0.25;
          dirY = rUy * 0.75 + seed.outY * 0.25 - 0.35;
        } else {
          // 'gpx-dynamic': odstredivka zo zákrut + brzdné šmyky Δv + mierny vplyv vetra/svahu
          const brakeW = clamp(seed.decel * 1.2, 0, 1);
          const gpxVx = lerp(seed.outX * 0.72 + rUx * 0.28, seed.tx * 0.82 + rUx * 0.18, brakeW);
          const gpxVy = lerp(seed.outY * 0.72 + rUy * 0.28, seed.ty * 0.82 + rUy * 0.18, brakeW);
          dirX = gpxVx * 0.68 + windX * 0.32;
          dirY = gpxVy * 0.68 + windY * 0.32;
        }
        const dLen = Math.hypot(dirX, dirY) || 1;
        dirX /= dLen;
        dirY /= dLen;

        // Koherentná 2D turbulencia (víry a jazyky prachového oblaku)
        const turbScale = 0.018 + clumping * 0.015;
        const curlX = fbm2D(baseRx * turbScale + 13.7, baseRy * turbScale - 8.2, 3) * 2.1;
        const curlY = fbm2D(baseRx * turbScale - 29.1, baseRy * turbScale + 17.4, 3) * 2.1;

        for (let bCopy = 0; bCopy < burstCopies; bCopy++) {
          const bHash = cellHash + bCopy * 9187;
          const randDist = hashInt(bHash + 61);
          const randAng = (hashInt(bHash + 73) - 0.5) * Math.PI * (0.45 + swirlStr * 1.25);

          // Otočenie smeru rozptýlenia o náhodný uhol turbulencie
          const ca = Math.cos(randAng);
          const sa = Math.sin(randAng);
          const vx = dirX * ca - dirY * sa;
          const vy = dirX * sa + dirY * ca;

          // Skutočná vzdialenosť doletu častice do priestoru (výrazný, dramatický mrak!)
          const energyPow = Math.pow(dis, 1.05);
          const flight = maxFlyRef * energyPow * (0.18 + Math.pow(randDist, 1.35) * 1.18) + coreBlast * 48;

          // Zhlukovanie (`clumping`) zoskupuje častice do pruhov a vytvára občasné hrudky
          const swirlAmp = flight * (0.35 + swirlStr * 0.85);
          const liftUp = flight * (0.14 + reliefLift * 0.26); // častice stúpajú nad hrebene do čierneho prázdna

          const dRx = finalRx + vx * flight + curlX * swirlAmp + rUx * (coreBlast * 26);
          const dRy = finalRy + vy * flight + curlY * swirlAmp - liftUp + rUy * (coreBlast * 26);

          const px = dRx * scaleF;
          const py = dRy * scaleF;
          if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) continue;

          // Častice ďalej v oblaku sú jemnejšie a éterickejšie; pri vysokom `clumping` vznikajú hrudky
          const distFade = clamp(1 - (flight / Math.max(1, maxFlyRef * 1.35)) * 0.62, 0.16, 1.0);
          const isLump = (bCopy === 0 && clumping > 0.16 && hashInt(bHash + 89) < clumping * clumping * 0.085);

          let outSize = pSize * (0.65 + distFade * 0.45);
          let outAlpha = clamp(pAlpha * distFade * (bCopy === 0 ? 0.95 : 0.62), 0.1, 0.95);
          tintMix = clamp(dis * (0.65 + (1 - distFade) * 0.6) * ejTint, 0, 1);

          // Jemná farebná iskra (chladná/teplá tonalita ako na referenčných obrázkoch)
          const spark = (hashInt(bHash + 97) - 0.5) * 26;
          const pR = clamp(Math.round(lerp(bR, eR, tintMix) + spark), 0, 255);
          const pG = clamp(Math.round(lerp(bG, eG, tintMix) + spark), 0, 255);
          const pB = clamp(Math.round(lerp(bB, eB, tintMix) + spark), 0, 255);

          if (isLump) {
            // Hrudka prachu + 3 drobné omrvinky okolo
            const lumpR = outSize * (1.8 + clumping * 2.4);
            splatParticle(data, W, H, px, py, lumpR, pR, pG, pB, Math.min(0.98, outAlpha * 1.15));
            for (let m = 0; m < 3; m++) {
              const ma = hashInt(bHash + 110 + m * 7) * Math.PI * 2;
              const md = lumpR * (1.1 + hashInt(bHash + 130 + m * 7) * 1.9);
              splatParticle(data, W, H, px + Math.cos(ma) * md, py + Math.sin(ma) * md, outSize * 0.75, pR, pG, pB, outAlpha * 0.7);
            }
          } else {
            splatParticle(data, W, H, px, py, outSize, pR, pG, pB, outAlpha);
          }
          ctxObj.emittedCount += 1;
        }
        continue;
      }

      // 6. Neporušená častica usadená priamo na 3D reliéfe hrebeňa
      const px = finalRx * scaleF;
      const py = finalRy * scaleF;
      if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) continue;

      // Výrazné presvetlenie vrcholov hrebeňov (svetlý cukor na vrcholoch, chladný/tlmený v polotieni)
      const shadeFactor = clamp(0.42 + lightDot * 0.45 + h * 0.35, 0.25, 1.15);
      const spark = (hashInt(cellHash + 101) - 0.5) * 22;
      const pR = clamp(Math.round(bR * shadeFactor + spark), 0, 255);
      const pG = clamp(Math.round(bG * shadeFactor + spark), 0, 255);
      const pB = clamp(Math.round(bB * shadeFactor + spark), 0, 255);

      splatParticle(data, W, H, px, py, pSize, pR, pG, pB, pAlpha);
      ctxObj.emittedCount += 1;
    }
  }
}

/** Rýchly náhľadový render vrstvy Prach & Reliéf */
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
  ctx.putImageData(imgData, 0, 0);

  return {
    canvas: outCanvas,
    isFallback: terrain.isFallback,
    tileCount: terrain.tileCount,
    particleCount: ctxObj.emittedCount
  };
}

/** Chunkovaný asynchrónny render pre plný ISO B1 export (150–300 DPI) bez zasekávania UI */
export async function renderPowderLayerAsync(layer, points, geo, W, H, scaleF, { onProgress = null, isCancelled = null } = {}) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!geo) return outCanvas;

  const params = layer.params || {};
  if (onProgress) onProgress(5);
  const terrain = await resolveTerrainPhysics(geo, true);
  if (isCancelled && isCancelled()) throw new Error('CANCELLED');

  if (onProgress) onProgress(14);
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
      if (onProgress) onProgress(14 + Math.round((done / totalRows) * 84));
      if (rowCur >= 0) requestAnimationFrame(step);
      else resolve();
    }
    requestAnimationFrame(step);
  });

  ctx.putImageData(imgData, 0, 0);
  if (onProgress) onProgress(100);
  return outCanvas;
}

export const powderLayerPlugin = {
  id: 'powder',
  name: 'Prach & Reliéf (3D Posyp DEM)',
  description: 'Časticový 3D reliéf z GPS terénu rozprášený prejazdom GPX do oblaku prachu',
  order: 33,
  params: [
    { key: 'powderColor',   label: 'Farba prachu / cukru',               type: 'color',  default: '#eaf4f8' },
    { key: 'ejectaColor',   label: 'Akcent rozptýleného oblaku',         type: 'color',  default: '#7dd3fc' },
    { key: 'ejectaTint',    label: 'Podiel akcentu v oblaku',            type: 'range',  min: 0,   max: 100, step: 2,   default: 28,  unit: '%' },
    { key: 'reliefLift',    label: '3D zdvih reliéfu (0% = 2D 1:1)',     type: 'range',  min: 0,   max: 100, step: 2,   default: 52,  unit: '%' },
    { key: 'lightAngle',    label: 'Smer nasvietenia hrebeňov',          type: 'range',  min: 0,   max: 359, step: 1,   default: 315, unit: '°' },
    { key: 'density',       label: 'Hustota častíc prachu',              type: 'range',  min: 15,  max: 100, step: 1,   default: 68,  unit: '%' },
    { key: 'grainSize',     label: 'Veľkosť zrna častíc',                type: 'range',  min: 0.5, max: 3.0, step: 0.1, default: 1.0, unit: '×' },
    { key: 'clumping',      label: 'Zhlukovanie & hrudky',               type: 'range',  min: 0,   max: 100, step: 2,   default: 32,  unit: '%' },
    { key: 'disturbRadius', label: 'Dosah rozptýlenia okolo GPX trasy',  type: 'range',  min: 20,  max: 340, step: 5,   default: 135, unit: ' px' },
    { key: 'ejectaForce',   label: 'Sila vyvrhnutia (dolet oblaku)',     type: 'range',  min: 0,   max: 100, step: 2,   default: 76,  unit: '%' },
    { key: 'swirlStrength', label: 'Sila rozvírenia (turbulencia)',      type: 'range',  min: 0,   max: 100, step: 2,   default: 72,  unit: '%' },
    {
      key: 'ejectaMode', label: 'Dynamika smeru rozptýlenia', type: 'select', default: 'gpx-dynamic',
      options: [
        { value: 'gpx-dynamic', label: 'GPX dynamika (zákruty + brzdenie Δv)' },
        { value: 'wind-blow',   label: 'Odfuk vetrom do prázdna (oblak)' },
        { value: 'explode',     label: 'Všesmerová explózia & stúpanie prachu' }
      ]
    },
    { key: 'windAngle',     label: 'Smer vetra / odfuku oblaku',         type: 'range',  min: 0,   max: 359, step: 1,   default: 55,  unit: '°' },
    { key: 'modDepth',      label: 'Vplyv rýchlosti & brzdenia GPX',     type: 'range',  min: 0,   max: 100, step: 2,   default: 70,  unit: '%' },
    { key: 'furrowDepth',   label: 'Vyfúknutie brázdy v osi trasy',      type: 'range',  min: 0,   max: 100, step: 2,   default: 45,  unit: '%' }
  ],
  renderToCanvas: renderPowderLayerToCanvas,
  renderAsync: renderPowderLayerAsync
};

export function register(registry) {
  registry.registerLayerType(powderLayerPlugin);
}
