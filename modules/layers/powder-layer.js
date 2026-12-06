/* ==========================================================================
 * ŠTRBINA // GPX v2.7 — Vrstva: Prach & Reliéf (Posyp DEM + GPX Vyvrhnutie)
 *
 * Fyzikálny posyp reálneho GPS terénu (AWS Terrarium DEM) jemným prachom/cukrom:
 *  - Usádzanie podľa sklonu, zakrivenia reliéfu a smerového naprášenia (vietor)
 *  - Prejazd GPX trasou vyrezáva čistú brázdu a nahrnie asymetrický okrajový val
 *  - Dynamika vytrysknutého materiálu (odstredivá sila v zákrutách + brzdenie Δv
 *    + stekanie/padanie po reálnom spáde terénu z DEM)
 *  - Jednotný posuvník `clumping` (Zhlukovanie & hrudky) od akvatintového prachu
 *    až po hrubé hrudky a vyvrhnuté črepiny materiálu
 *  - 100 % deterministické a mierkovo nezávislé medzi náhľadom a ISO B1 exportom
 * ========================================================================== */

import {
  clamp, lerp, smoothstep, catmullRom, hexToRgb,
  hash2D, valNoise2D, wrapAngleDiff
} from '../../core/utils.js?v=2.7';
import { loadDemGridForGeo } from '../../core/dem-loader.js';

/** Pamäťová cache DEM výškových mriežok a terénnych gradientov */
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

/** Rýchly deterministický PRNG (Mulberry32) pre zhodu náhľadu a B1 exportu */
function mulberry32(seed) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Viacoktávový deterministický 2D šum pre zhlukovanie prachu */
function fbm2D(x, y, octaves = 3) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1.0;
  for (let o = 0; o < octaves; o++) {
    sum += valNoise2D(x * freq + o * 19.7, y * freq - o * 13.3) * amp;
    freq *= 2.05;
    amp *= 0.5;
  }
  return sum;
}

/** Syntetický záložný reliéf, ak sú AWS DEM dlaždice offline */
function buildFallbackDem(geo, gridScale) {
  const gw = Math.max(48, Math.round(geo.W * gridScale));
  const gh = Math.max(48, Math.round(geo.H * gridScale));
  const heights = new Float32Array(gw * gh);
  const invW = 1 / gw;
  const invH = 1 / gh;
  for (let y = 0; y < gh; y++) {
    for (let x = 0; x < gw; x++) {
      const nx = x * invW * 4.5;
      const ny = y * invH * 4.5;
      heights[y * gw + x] = 450 + fbm2D(nx, ny, 4) * 340;
    }
  }
  return {
    gw, gh, z: 0, tileCount: 0,
    cellMeters: Math.max(8, geo.metersPerPx * (geo.W / gw)),
    minH: 200, maxH: 700, heights,
    isFallback: true
  };
}

/**
 * Predpočíta fyzikálne polia terénu (Hornove 3×3 gradienty):
 * - slope: normalizovaná strmosť svahu [0..1]
 * - downX, downY: spádový vektor nadol po svahu (pre gravitáciu a vietor)
 * - hollow: zakrivenie (kladné = údolie/sedlo kde prach sadá, záporné = hrebeň)
 */
function buildTerrainPhysics(dem) {
  const { gw, gh, heights, cellMeters } = dem;
  const size = gw * gh;
  const slope = new Float32Array(size);
  const downX = new Float32Array(size);
  const downY = new Float32Array(size);
  const hollow = new Float32Array(size);

  const inv8Cell = 1 / Math.max(0.5, 8 * cellMeters);
  const invCell = 1 / Math.max(1, cellMeters);

  // Zistíme typický rozsah sklonu, aby reliéf pekne fungoval v rovine aj v Alpách
  let slopeSum = 0;
  for (let y = 0; y < gh; y++) {
    const ym = Math.max(0, y - 1) * gw;
    const y0 = y * gw;
    const yp = Math.min(gh - 1, y + 1) * gw;
    for (let x = 0; x < gw; x++) {
      const xm = Math.max(0, x - 1);
      const xp = Math.min(gw - 1, x + 1);

      const a = heights[ym + xm], b = heights[ym + x], c = heights[ym + xp];
      const d = heights[y0 + xm], e = heights[y0 + x], f = heights[y0 + xp];
      const g = heights[yp + xm], h = heights[yp + x], i = heights[yp + xp];

      const dzdx = ((c + 2 * f + i) - (a + 2 * d + g)) * inv8Cell;
      const dzdy = ((g + 2 * h + i) - (a + 2 * b + c)) * inv8Cell;
      const mag = Math.hypot(dzdx, dzdy);
      const idx = y0 + x;

      slope[idx] = mag;
      // Spád nadol je opačný ku gradientu stúpania
      downX[idx] = -dzdx;
      downY[idx] = -dzdy;
      slopeSum += mag;

      // Laplacián: kladný v priehlbinách/údoliach, záporný na ostrých chrbtoch
      const lap = ((b + d + f + h) * 0.25 - e) * invCell;
      hollow[idx] = clamp(lap * 14, -1, 1);
    }
  }

  const avgSlope = Math.max(0.06, slopeSum / Math.max(1, size));
  const normScale = 1 / (avgSlope * 2.6);
  for (let i = 0; i < size; i++) {
    slope[i] = clamp(slope[i] * normScale, 0, 1);
    downX[i] = clamp(downX[i] * normScale, -1.5, 1.5);
    downY[i] = clamp(downY[i] * normScale, -1.5, 1.5);
  }

  return { gw, gh, slope, downX, downY, hollow, isFallback: !!dem.isFallback, tileCount: dem.tileCount };
}

/** Bilineárne vzorkovanie jedného Float32 poľa mriežky (gw × gh) */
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

/** Načíta (alebo vráti z cache) terénnu fyziku pre danú GPX projekciu */
async function resolveTerrainPhysics(geo, isExport) {
  const gridScale = isExport ? Math.min(0.55, 1200 / Math.max(geo.W, geo.H)) : Math.min(0.9, 520 / Math.max(geo.W, geo.H));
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
 * Vypočíta na pracovnej mriežke (fw × fh):
 *  1) vyrezanú brázdu GPX (`furrowClear` ∈ [0..1])
 *  2) nahrnutý okrajový val (`bermAdd` ≥ 0, asymetrický na vonkajšej strane zákrut)
 *  3) hustotu rozvíreného prachového oparu (`sprayDensity` ≥ 0)
 *  4) zoznam vyvrhnutých kryštálikov a hrudiek (`particles`) v referenčných súradniciach
 */
function simulateTrackDisturbance(points, W, H, scaleF, terrain, params) {
  const maxField = 900;
  const fScale = Math.min(1.0, maxField / Math.max(W, H));
  const fw = Math.max(64, Math.round(W * fScale));
  const fh = Math.max(64, Math.round(H * fScale));
  const fSize = fw * fh;

  const furrowClear = new Float32Array(fSize);
  const bermAdd = new Float32Array(fSize);
  const sprayDensity = new Float32Array(fSize);

  const particles = [];
  if (!points || points.length < 2) {
    return { fw, fh, furrowClear, bermAdd, sprayDensity, particles };
  }

  const refW = W / scaleF;
  const refH = H / scaleF;
  const pxToFx = fw / W;
  const pxToFy = fh / H;

  const furrowWRef = clamp(params.furrowWidth ?? 14, 2, 60);
  const furrowDepth = clamp((params.furrowDepth ?? 92) / 100, 0, 1);
  const bermStr = clamp((params.bermStrength ?? 65) / 100, 0, 1.5);
  const swirlStr = clamp((params.swirlStrength ?? 58) / 100, 0, 1);
  const ejectaForce = clamp((params.ejectaForce ?? 68) / 100, 0, 1);
  const ejectaAmount = clamp((params.ejectaAmount ?? 72) / 100, 0, 1);
  const balance = clamp((params.ejectaBalance ?? 45) / 100, 0, 1); // 0 = zákruty, 1 = brzdenie
  const gravPull = clamp((params.terrainGravity ?? 62) / 100, 0, 1);
  const clumping = clamp((params.clumping ?? 38) / 100, 0, 1);

  const nPts = points.length;
  // Predpočet znamienkovej krivosti (zistenie vonkajšej strany zákruty)
  const signedCurv = new Float32Array(nPts);
  for (let i = 1; i < nPts - 1; i++) {
    const dAng = wrapAngleDiff(points[i + 1].ang - points[i - 1].ang);
    signedCurv[i] = dAng;
  }

  // Celková dĺžka oblúka v referenčných pixeloch
  let totalRefLen = 0;
  for (let i = 1; i < nPts; i++) {
    totalRefLen += Math.hypot(points[i].cx - points[i - 1].cx, points[i].cy - points[i - 1].cy) / scaleF;
  }
  const stepRef = 2.6;
  const totalSteps = clamp(Math.ceil(totalRefLen / stepRef), 120, 1800);

  // Deterministický seed z geometrie trasy
  const seedBase = Math.round(points[0].cx * 17 + points[nPts - 1].cy * 31 + nPts * 13);
  const rand = mulberry32(seedBase ^ 0x5f3759df);

  // Polomer brázdy a valu v bunkách pracovnej mriežky
  const halfFurrowF = Math.max(1.2, (furrowWRef * 0.5) * scaleF * pxToFx);
  const outerBermF = halfFurrowF * 2.55;

  // Maximálny počet časticových stôp pre plynulý výkon
  const maxParticles = Math.round(lerp(4000, 26000, ejectaAmount));
  let particleBudgetPerStep = ejectaAmount > 0.01 ? (maxParticles / totalSteps) : 0;

  for (let s = 0; s <= totalSteps; s++) {
    const cur = (s / totalSteps) * (nPts - 1);
    const i0 = Math.min(nPts - 2, Math.floor(cur));
    const i1 = i0 + 1;
    const f = cur - i0;
    const a = points[i0], b = points[i1];
    const p0 = points[Math.max(0, i0 - 1)], p3 = points[Math.min(nPts - 1, i1 + 1)];

    const cx = catmullRom(p0.cx, a.cx, b.cx, p3.cx, f);
    const cy = catmullRom(p0.cy, a.cy, b.cy, p3.cy, f);
    const ang = catmullRom(p0.ang, a.ang, b.ang, p3.ang, f);
    const tx = Math.cos(ang);
    const ty = Math.sin(ang);
    // Ľavá normála (-ty, tx)
    const nx = -ty;
    const ny = tx;

    const spd = lerp(a.nSpeed ?? 0.5, b.nSpeed ?? 0.5, f);
    const curv = lerp(a.nCurv ?? 0, b.nCurv ?? 0, f);
    const decel = lerp(a.nDecel ?? 0, b.nDecel ?? 0, f);
    const sCurv = lerp(signedCurv[i0], signedCurv[i1], f);
    // Znamienko vonkajšej strany zákruty v súradniciach ľavej normály
    const outSign = sCurv >= 0 ? -1 : 1;

    // 1. Vyrezanie brázdy + nahrnutý okrajový val (zachovanie hmoty)
    const fxC = cx * pxToFx;
    const fyC = cy * pxToFy;
    const localHalfF = halfFurrowF * (0.72 + spd * 0.45 + curv * 0.35);
    const localOuterF = localHalfF * 2.5;
    const rInt = Math.ceil(localOuterF + 1);
    const x0 = Math.max(0, Math.floor(fxC - rInt));
    const x1 = Math.min(fw - 1, Math.ceil(fxC + rInt));
    const y0 = Math.max(0, Math.floor(fyC - rInt));
    const y1 = Math.min(fh - 1, Math.ceil(fyC + rInt));

    for (let y = y0; y <= y1; y++) {
      const dy = y - fyC;
      const rowOff = y * fw;
      for (let x = x0; x <= x1; x++) {
        const dx = x - fxC;
        const dist = Math.hypot(dx, dy);
        if (dist > localOuterF) continue;
        const idx = rowOff + x;

        if (dist < localHalfF * 1.15) {
          // Čistá vyrezaná brázda s jemne organickým okrajom
          const edgeNoise = 0.85 + 0.3 * hash2D(x * 3, y * 3);
          const clr = (1 - smoothstep(localHalfF * 0.48, localHalfF * 1.15 * edgeNoise, dist)) * furrowDepth;
          if (clr > furrowClear[idx]) furrowClear[idx] = clr;
        }

        if (bermStr > 0.01 && dist >= localHalfF * 0.72 && dist <= localOuterF) {
          // Asymetrický bočný val: silnejší na vonkajšej strane oblúka
          const sideDot = (dx * nx + dy * ny) / Math.max(0.5, dist);
          const isOutside = (sideDot * outSign) > 0;
          const asymBoost = isOutside ? (1.0 + curv * 1.45) : Math.max(0.35, 1.0 - curv * 0.45);
          const ridgeT = (dist - localHalfF * 0.72) / Math.max(0.5, localOuterF - localHalfF * 0.72);
          const ridgeProfile = Math.sin(Math.pow(clamp(ridgeT, 0, 1), 0.75) * Math.PI);
          const add = ridgeProfile * bermStr * asymBoost * 0.55;
          if (add > bermAdd[idx]) bermAdd[idx] = add;
        }
      }
    }

    // 2. Vyvrhnutie rozvíreného materiálu do priestoru podľa GPX dynamiky + gravitácie DEM
    if (ejectaAmount <= 0.01 || ejectaForce <= 0.01) continue;

    const uMap = clamp(cx / W, 0, 1);
    const vMap = clamp(cy / H, 0, 1);
    const gDownX = sampleGridBilinear(terrain.downX, terrain.gw, terrain.gh, uMap, vMap);
    const gDownY = sampleGridBilinear(terrain.downY, terrain.gw, terrain.gh, uMap, vMap);

    // Energia vytrysknutia: odstredivka v zákrutách vs. brzdné šmyky Δv
    const centrifugalE = curv * (0.35 + spd * 0.85);
    const brakingE = decel * (0.45 + spd * 0.65);
    const dynamicE = lerp(centrifugalE, brakingE, balance) * 1.65 + spd * 0.28;
    const emitCount = Math.floor(particleBudgetPerStep * (0.22 + dynamicE * 1.65) + rand());

    const maxReachRef = (28 + ejectaForce * 230) * (0.35 + dynamicE * 0.95);
    const startRefX = cx / scaleF;
    const startRefY = cy / scaleF;

    for (let k = 0; k < emitCount; k++) {
      // Štart tesne z okraja brázdy
      const sideBias = rand() < (0.62 + curv * 0.32) ? outSign : -outSign;
      const lateralStart = sideBias * (furrowWRef * 0.35 + rand() * furrowWRef * 0.45);
      const sxRef = startRefX + nx * lateralStart;
      const syRef = startRefY + ny * lateralStart;

      // Vektor vyvrhnutia:
      // - Odstredivka tlačí von zo zákruty + mierne tangenciálne dopredu
      // - Brzdenie tlačí dopredu v smere zotrvačnosti (šmyk) + mierne do strán
      const outX = nx * outSign;
      const outY = ny * outSign;
      const baseDirX = lerp(outX * 0.82 + tx * 0.57, tx * 0.86 + outX * 0.51, balance);
      const baseDirY = lerp(outY * 0.82 + ty * 0.57, ty * 0.86 + outY * 0.51, balance);

      // Turbulencia / rozvírenie (náhodný rozptyl uhla + oblúkový vír)
      const spreadAng = (rand() - 0.5) * Math.PI * (0.28 + swirlStr * 1.15);
      const cA = Math.cos(spreadAng);
      const sA = Math.sin(spreadAng);
      let vx = baseDirX * cA - baseDirY * sA;
      let vy = baseDirX * sA + baseDirY * cA;
      const vLen = Math.hypot(vx, vy) || 1;
      vx /= vLen;
      vy /= vLen;

      // Distribučný profil doletu (hustejšie pri stope, dlhé jazyky prachu ďalej)
      const distFrac = Math.pow(rand(), 1.45 - ejectaForce * 0.45);
      const flightDist = maxReachRef * distFrac;

      // Gravitácia reálneho terénu stiahne vyvrhnutý prach dole svahom!
      const gravShift = flightDist * gravPull * 0.95;
      const endRefX = sxRef + vx * flightDist + gDownX * gravShift;
      const endRefY = syRef + vy * flightDist + gDownY * gravShift;

      if (endRefX < -20 || endRefX > refW + 20 || endRefY < -20 || endRefY > refH + 20) continue;

      // Rozhodnutie, či je častica jemný prach alebo hrudka/črepina (riadi JEDINÝ posuvník `clumping`)
      const isLump = clumping > 0.12 && rand() < (clumping * clumping * 0.14);

      // Jemný prachový závoj do hustotného poľa (vykreslí sa cez mierkovo nezávislý cukrový raster)
      const efX = Math.round((endRefX / refW) * (fw - 1));
      const efY = Math.round((endRefY / refH) * (fh - 1));
      if (efX >= 1 && efX < fw - 1 && efY >= 1 && efY < fh - 1) {
        const wCloud = (1 - distFrac * 0.65) * (0.26 + ejectaAmount * 0.45);
        const fIdx = efY * fw + efX;
        sprayDensity[fIdx] = Math.min(1.8, sprayDensity[fIdx] + wCloud);
        // Jemná stopa letu v polceste (vzdušný chvost víru)
        const midX = Math.round((((sxRef + endRefX) * 0.5) / refW) * (fw - 1));
        const midY = Math.round((((syRef + endRefY) * 0.5) / refH) * (fh - 1));
        if (midX >= 0 && midX < fw && midY >= 0 && midY < fh) {
          sprayDensity[midY * fw + midX] = Math.min(1.5, sprayDensity[midY * fw + midX] + wCloud * 0.35);
        }
      }

      // Zapíšeme časticu pre ostré zrnká & hrudky na finálnom B1 plátne
      particles.push({
        rx: endRefX,
        ry: endRefY,
        vx, vy,
        isLump,
        size: isLump
          ? (1.4 + rand() * (2.6 + clumping * 4.8)) * (1.15 - distFrac * 0.55)
          : (0.45 + rand() * (0.75 + clumping * 0.9)),
        alpha: clamp((0.45 + rand() * 0.55) * (1.0 - distFrac * 0.55), 0.14, 1.0),
        seed: (rand() * 65535) | 0
      });
    }
  }

  // Jedno jemné vyhladenie hustotného poľa sprayDensity pre súvislý prachový oblak (nie bodkované mriežky)
  if (ejectaAmount > 0.01) {
    const tmp = new Float32Array(fSize);
    for (let y = 1; y < fh - 1; y++) {
      const r0 = (y - 1) * fw, r1 = y * fw, r2 = (y + 1) * fw;
      for (let x = 1; x < fw - 1; x++) {
        tmp[r1 + x] = (
          sprayDensity[r1 + x] * 4 +
          sprayDensity[r1 + x - 1] + sprayDensity[r1 + x + 1] +
          sprayDensity[r0 + x] + sprayDensity[r2 + x]
        ) * 0.125;
      }
    }
    sprayDensity.set(tmp);
  }

  return { fw, fh, furrowClear, bermAdd, sprayDensity, particles };
}

/**
 * Vykreslí pruh riadkov [yStart..yEnd) práškového cukru / terénneho prachu do ImageData.
 * Mierkovo nezávislý šum + zhlukovanie (`clumping`) zaručuje ostré akvatintové zrno aj v B1!
 */
function renderPowderRowBand(data, W, H, yStart, yEnd, scaleF, terrain, field, params, baseRgb, ejRgb) {
  const densityBase = clamp((params.density ?? 58) / 100, 0.02, 1.0);
  const grainScale = clamp(params.grainSize ?? 1.0, 0.4, 3.5);
  const clumping = clamp((params.clumping ?? 38) / 100, 0, 1);
  const slopeShed = clamp((params.slopeShedding ?? 68) / 100, 0, 1);
  const windStr = clamp((params.windStrength ?? 52) / 100, 0, 1);
  const windRad = ((params.windAngle ?? 315) * Math.PI) / 180;
  const windX = Math.sin(windRad);
  const windY = -Math.cos(windRad);
  const ejTint = clamp((params.ejectaTint ?? 18) / 100, 0, 1);

  const invScaleF = 1 / Math.max(0.25, scaleF);
  const invGrain = invScaleF / grainScale;
  const invW = 1 / Math.max(1, W - 1);
  const invH = 1 / Math.max(1, H - 1);

  const { gw, gh, slope, downX, downY, hollow } = terrain;
  const { fw, fh, furrowClear, bermAdd, sprayDensity } = field;

  const bR = baseRgb[0], bG = baseRgb[1], bB = baseRgb[2];
  const eR = ejRgb[0], eG = ejRgb[1], eB = ejRgb[2];

  // Kontrast prahu zŕn: jemný cukor má ostré stochastické bodky na tmavom/svetlom papieri
  const clumpAmp = clumping * 0.72;
  const lumpBoost = Math.max(0, clumping - 0.35) * 1.54; // 0..1 pre výrazné hrudky

  for (let y = yStart; y < yEnd; y++) {
    const v = y * invH;
    const pyRef = y * invScaleF;
    const gyCoord = Math.floor(y * invGrain);
    const rowOff = y * W * 4;

    for (let x = 0; x < W; x++) {
      const u = x * invW;

      // 1. Terénna fyzika usádzania prachu (sklon, priehlbiny, smerové naprášenie vetrom)
      const locSlope = sampleGridBilinear(slope, gw, gh, u, v);
      const locDownX = sampleGridBilinear(downX, gw, gh, u, v);
      const locDownY = sampleGridBilinear(downY, gw, gh, u, v);
      const locHollow = sampleGridBilinear(hollow, gw, gh, u, v);

      // Strmé svahy zosúvajú prach; sedlá a údolia ho zadržiavajú
      const slopeKeep = lerp(1.0, Math.pow(clamp(1.08 - locSlope * 0.98, 0.04, 1.0), 1.45), slopeShed);
      const hollowFactor = 1.0 + locHollow * 0.28 * slopeShed;

      // Smerové naprášenie vetrom (náveterná strana zachytí viac prachu, záveterná menej)
      const windDot = clamp(locDownX * windX + locDownY * windY, -1, 1);
      const windFactor = 1.0 + windDot * windStr * 0.72;

      let settledMass = clamp(densityBase * slopeKeep * hollowFactor * windFactor, 0, 1.15);

      // 2. Narušenie GPX trasou: brázda zotiera, bočný val pridáva, vyvrhnutý opar sa ukladá nad okolie
      const clr = sampleGridBilinear(furrowClear, fw, fh, u, v);
      const berm = sampleGridBilinear(bermAdd, fw, fh, u, v);
      const spray = sampleGridBilinear(sprayDensity, fw, fh, u, v);

      // Zotretie povrchu v brázde
      settledMass *= (1 - clr);
      // Pridanie odhrnutého materiálu do valu a rozvíreného oblaku
      const disturbedMass = berm * (0.45 + densityBase * 0.75) + spray * 0.85;
      const totalMass = clamp(settledMass + disturbedMass, 0, 1.35);

      if (totalMass < 0.015) continue;

      const pxRef = x * invScaleF;

      // 3. Zhlukovanie & hrudky (`clumping` 0..100%)
      let effMass = totalMass;
      let lumpPeak = 0;
      if (clumping > 0.02) {
        // Stredné zhluky sypkého prachu (veľkosť ~14–28 ref px)
        const cluster = fbm2D(pxRef * 0.075, pyRef * 0.075, 2); // [-0.5..0.5]
        effMass = clamp(effMass + cluster * clumpAmp * (0.55 + effMass * 0.75), 0, 1.35);

        // Pri vyššom zhlukovaní vznikajú drobné izolované hrudky práškového cukru (~3–7 ref px)
        if (lumpBoost > 0.01) {
          const lumpNoise = valNoise2D(pxRef * 0.31 + 11.4, pyRef * 0.31 - 7.8) + 0.5;
          if (lumpNoise > (0.86 - lumpBoost * 0.14) && effMass > 0.16) {
            lumpPeak = smoothstep(0.72, 0.96, lumpNoise) * lumpBoost;
            effMass = Math.min(1.4, effMass + lumpPeak * 0.65);
          }
        }
      }

      // 4. Práškový cukor — vysokokontrastný stochastický mikro-raster (žiadny plochý šedý opar!)
      const gxCoord = Math.floor(x * invGrain);
      const gFine = hash2D(gxCoord, gyCoord); // [0..1] ostrý kryštálik cukru
      const gMicro = hash2D(Math.floor(x * invGrain * 2.0 + 7), Math.floor(y * invGrain * 2.0 - 5));
      const grainRand = gFine * 0.72 + gMicro * 0.28;

      // Kde je `effMass` vysoké, kryštáliky sa spájajú; kde je nízke, tvoria jemný posyp bodiek
      const threshold = 1.0 - clamp(effMass, 0, 0.98);
      const softBand = lerp(0.14, 0.28, clumping);
      let alpha = smoothstep(threshold - softBand * 0.5, threshold + softBand * 0.5, grainRand);

      // Jemný prachový závoj v husto zasypaných alebo silne rozvírených oblastiach
      if (effMass > 0.45) {
        alpha = Math.max(alpha, (effMass - 0.45) * 0.55 * (0.65 + gFine * 0.35));
      }
      if (lumpPeak > 0.1) {
        alpha = Math.max(alpha, clamp(lumpPeak * 0.95, 0, 1));
      }

      if (alpha < 0.015) continue;

      // Farba: základná farba cukru + voliteľné tónovanie rozvíreného/vyvrhnutého materiálu
      const distRatio = clamp(disturbedMass / Math.max(0.08, totalMass), 0, 1) * ejTint;
      // Jemná kryštalická iskra (mikrokontrast zŕn)
      const sparkle = (gFine - 0.5) * 18;
      const r = clamp(Math.round(lerp(bR, eR, distRatio) + sparkle), 0, 255);
      const g = clamp(Math.round(lerp(bG, eG, distRatio) + sparkle), 0, 255);
      const b = clamp(Math.round(lerp(bB, eB, distRatio) + sparkle), 0, 255);

      const j = rowOff + x * 4;
      data[j]     = r;
      data[j + 1] = g;
      data[j + 2] = b;
      data[j + 3] = clamp(Math.round(alpha * 255), 0, 255);
    }
  }
}

/**
 * Vykreslí ostré vyvrhnuté zrniečka, zhluky a nepravidelné hrudky (črepiny) prachu
 * priamo do 2D kontextu na plnom rozlíšení plátna (W × H).
 */
function drawEjectaParticles(ctx, particles, scaleF, params, baseRgb, ejRgb) {
  if (!particles || particles.length === 0) return;

  const grainScale = clamp(params.grainSize ?? 1.0, 0.4, 3.5);
  const clumping = clamp((params.clumping ?? 38) / 100, 0, 1);
  const ejTint = clamp((params.ejectaTint ?? 18) / 100, 0, 1);

  const mR = Math.round(lerp(baseRgb[0], ejRgb[0], clamp(ejTint * 1.15, 0, 1)));
  const mG = Math.round(lerp(baseRgb[1], ejRgb[1], clamp(ejTint * 1.15, 0, 1)));
  const mB = Math.round(lerp(baseRgb[2], ejRgb[2], clamp(ejTint * 1.15, 0, 1)));

  ctx.save();
  for (let i = 0; i < particles.length; i++) {
    const pt = particles[i];
    const px = pt.rx * scaleF;
    const py = pt.ry * scaleF;
    const sz = Math.max(0.7, pt.size * grainScale * scaleF);

    if (!pt.isLump) {
      // Ostré jednotlivé zrnko prachu/cukru (hranatý kryštálik)
      ctx.fillStyle = `rgba(${mR},${mG},${mB},${pt.alpha.toFixed(3)})`;
      ctx.fillRect(px, py, sz, sz);
    } else {
      // Nepravidelná organická hrudka prachu + 3–5 drobných satelitných omrviniek okolo
      const rand = mulberry32(pt.seed ^ (i * 2654435761));
      const lobes = 3 + Math.floor(rand() * 4);
      ctx.fillStyle = `rgba(${mR},${mG},${mB},${clamp(pt.alpha * 1.15, 0.25, 0.98).toFixed(3)})`;
      for (let l = 0; l < lobes; l++) {
        const ang = rand() * Math.PI * 2;
        const off = sz * (0.15 + rand() * 0.42);
        const rad = sz * (0.28 + rand() * 0.36);
        ctx.beginPath();
        ctx.arc(px + Math.cos(ang) * off, py + Math.sin(ang) * off, rad, 0, Math.PI * 2);
        ctx.fill();
      }
      // Drobné rozprášené omrvinky pri dopade hrudky
      const crumbs = 2 + Math.floor(clumping * 5);
      for (let c = 0; c < crumbs; c++) {
        const ang = rand() * Math.PI * 2;
        const dist = sz * (0.7 + rand() * 1.8);
        const cSz = Math.max(0.6, sz * (0.14 + rand() * 0.16));
        ctx.fillStyle = `rgba(${mR},${mG},${mB},${(pt.alpha * (0.4 + rand() * 0.45)).toFixed(3)})`;
        ctx.fillRect(px + Math.cos(ang) * dist, py + Math.sin(ang) * dist, cSz, cSz);
      }
    }
  }
  ctx.restore();
}

/**
 * Rýchly náhľadový render vrstvy Prach & Reliéf.
 */
export async function renderPowderLayerToCanvas(layer, points, geo, W, H, scaleF, isExport = false) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!geo) return { canvas: outCanvas, isFallback: true };

  const params = layer.params || {};
  const terrain = await resolveTerrainPhysics(geo, isExport);
  const field = simulateTrackDisturbance(points, W, H, scaleF, terrain, params);

  const baseRgb = hexToRgb(params.powderColor || '#f3efe6');
  const ejRgb = hexToRgb(params.ejectaColor || '#f97316');

  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(W, H);
  renderPowderRowBand(imgData.data, W, H, 0, H, scaleF, terrain, field, params, baseRgb, ejRgb);
  ctx.putImageData(imgData, 0, 0);

  drawEjectaParticles(ctx, field.particles, scaleF, params, baseRgb, ejRgb);

  return {
    canvas: outCanvas,
    isFallback: terrain.isFallback,
    tileCount: terrain.tileCount,
    particleCount: field.particles.length
  };
}

/**
 * Chunkovaný asynchrónny render pre plný ISO B1 export (150–300 DPI) bez zasekávania UI.
 */
export async function renderPowderLayerAsync(layer, points, geo, W, H, scaleF, { onProgress = null, isCancelled = null } = {}) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!geo) return outCanvas;

  const params = layer.params || {};
  if (onProgress) onProgress(5);
  const terrain = await resolveTerrainPhysics(geo, true);
  if (isCancelled && isCancelled()) throw new Error('CANCELLED');

  if (onProgress) onProgress(15);
  const field = simulateTrackDisturbance(points, W, H, scaleF, terrain, params);
  if (isCancelled && isCancelled()) throw new Error('CANCELLED');

  const baseRgb = hexToRgb(params.powderColor || '#f3efe6');
  const ejRgb = hexToRgb(params.ejectaColor || '#f97316');

  const ctx = outCanvas.getContext('2d');
  const imgData = ctx.createImageData(W, H);

  await new Promise((resolve, reject) => {
    let yCur = 0;
    const bandRows = Math.max(48, Math.round(160000 / Math.max(1, W)));

    function step() {
      if (isCancelled && isCancelled()) { reject(new Error('CANCELLED')); return; }
      const t0 = performance.now();
      while (yCur < H && performance.now() - t0 < 22) {
        const yNext = Math.min(H, yCur + bandRows);
        renderPowderRowBand(imgData.data, W, H, yCur, yNext, scaleF, terrain, field, params, baseRgb, ejRgb);
        yCur = yNext;
      }
      if (onProgress) onProgress(15 + Math.round((yCur / H) * 78));
      if (yCur < H) requestAnimationFrame(step);
      else resolve();
    }
    requestAnimationFrame(step);
  });

  ctx.putImageData(imgData, 0, 0);
  if (onProgress) onProgress(95);
  drawEjectaParticles(ctx, field.particles, scaleF, params, baseRgb, ejRgb);
  if (onProgress) onProgress(100);
  return outCanvas;
}

export const powderLayerPlugin = {
  id: 'powder',
  name: 'Prach & Reliéf (Posyp DEM)',
  description: 'Sypký prach/cukor na GPS teréne narušený prejazdom a vyvrhnutím materiálu z GPX',
  order: 33,
  params: [
    { key: 'powderColor',    label: 'Farba prachu / cukru',              type: 'color', default: '#f3efe6' },
    { key: 'ejectaColor',    label: 'Akcent vyvrhnutého materiálu',      type: 'color', default: '#f97316' },
    { key: 'ejectaTint',     label: 'Podiel akcentu pri rozvírení',      type: 'range', min: 0,   max: 100, step: 2,   default: 18,  unit: '%' },
    { key: 'density',        label: 'Hustota posypu terénu',             type: 'range', min: 10,  max: 100, step: 1,   default: 58,  unit: '%' },
    { key: 'grainSize',      label: 'Veľkosť zrna prachu',               type: 'range', min: 0.5, max: 3.0, step: 0.1, default: 1.0, unit: '×' },
    { key: 'clumping',       label: 'Zhlukovanie & hrudky',              type: 'range', min: 0,   max: 100, step: 2,   default: 38,  unit: '%' },
    { key: 'slopeShedding',  label: 'Zosuv zo strmých svahov (DEM)',     type: 'range', min: 0,   max: 100, step: 2,   default: 68,  unit: '%' },
    { key: 'windAngle',      label: 'Smer naprášenia (vietor)',          type: 'range', min: 0,   max: 359, step: 1,   default: 315, unit: '°' },
    { key: 'windStrength',   label: 'Sila naprášenia (vietor)',          type: 'range', min: 0,   max: 100, step: 2,   default: 52,  unit: '%' },
    { key: 'furrowWidth',    label: 'Šírka vyrezanej brázdy GPX',        type: 'range', min: 4,   max: 48,  step: 1,   default: 14,  unit: ' px' },
    { key: 'furrowDepth',    label: 'Čistota zotretia povrchu v stope',  type: 'range', min: 0,   max: 100, step: 2,   default: 92,  unit: '%' },
    { key: 'bermStrength',   label: 'Nahrnutý okrajový val',             type: 'range', min: 0,   max: 100, step: 2,   default: 65,  unit: '%' },
    { key: 'swirlStrength',  label: 'Sila rozvírenia (turbulencia)',     type: 'range', min: 0,   max: 100, step: 2,   default: 58,  unit: '%' },
    { key: 'ejectaForce',    label: 'Sila vyvrhnutia (dolet do priestoru)', type: 'range', min: 0, max: 100, step: 2, default: 68,  unit: '%' },
    { key: 'ejectaAmount',   label: 'Množstvo vytrysknutého prachu',     type: 'range', min: 0,   max: 100, step: 2,   default: 72,  unit: '%' },
    { key: 'ejectaBalance',  label: 'Odstredivka (zákruty) ↔ Brzdenie Δv', type: 'range', min: 0, max: 100, step: 2, default: 45,  unit: '%' },
    { key: 'terrainGravity', label: 'Gravitácia terénu (stekanie dole svahom)', type: 'range', min: 0, max: 100, step: 2, default: 62, unit: '%' }
  ],
  renderToCanvas: renderPowderLayerToCanvas,
  renderAsync: renderPowderLayerAsync
};

export function register(registry) {
  registry.registerLayerType(powderLayerPlugin);
}
