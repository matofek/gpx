/* ==========================================================================
 * ŠTRBINA // GPX v2 — Vrstva: Rozpitie (Voda & Akryl) — bez štrbiny
 * Fyzikálne inšpirované mokrým akrylom/tušom na akvarelovom papieri:
 *  - Exaktná 2D euklidovská vzdialenosť (Felzenszwalb EDT O(W*H)) od GPX trasy
 *  - Jemné kolmé kapilárne vlákna vyrastajúce priamo z tmavého jadra trasy
 *  - Viacstupňové vodné vlny (blooms) s ostrým coffee-ring lemom usadeného pigmentu
 *  - Organická maska mokrého papiera (pás / štetec vody / celý list) & granulácia
 *  - 100 % mierkovo nezávislé medzi náhľadom a ISO B1 (150–300 DPI)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, smoothstep, hexToRgb,
  sampleColorStops, getPointMetricNorm, valNoise2D, posterGrain
} from '../../core/utils.js?v=2.10.1';

const INF = 1e20;

/** 1D dolná obálka parabol (Felzenszwalb & Huttenlocher) so sledovaním indexu semienka */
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
      if (fr >= INF * 0.5) {
        s = -INF;
      } else {
        s = ((fq + q * q) - (fr + r * r)) / (2 * (q - r));
      }
      if (s <= z[k]) {
        k -= 1;
        if (k < 0) {
          k = 0;
          v[0] = q;
          z[0] = -INF;
          z[1] = INF;
          break;
        }
      } else {
        k += 1;
        v[k] = q;
        z[k] = s;
        z[k + 1] = INF;
        break;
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

/** Exaktný 2D Voronoi / EDT pre mriežku (gw × gh): vráti distSq a najbližšie seedId */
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

  // Priechod 1: stĺpce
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

  // Priechod 2: riadky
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

/** Viacoktávový fBM šum pre organické karfiolové vlny a vodnú kaluž */
function fbm2D(x, y, octaves = 3) {
  let sum = 0;
  let amp = 0.55;
  let freq = 1.0;
  for (let o = 0; o < octaves; o++) {
    sum += valNoise2D(x * freq + o * 17.3, y * freq - o * 11.7) * amp;
    freq *= 2.07;
    amp *= 0.5;
  }
  return sum;
}

/** Zostaví zoznam hustých semienok pozdĺž GPX krivky a zapíše ich do EDT mriežky */
function rasterizeTrackSeeds(points, gw, gh, sx, sy, params) {
  const size = gw * gh;
  const seedMask = new Uint8Array(size);
  const seedIdGrid = new Int32Array(size);
  seedIdGrid.fill(-1);

  const pal = DEFAULT_PALETTES[params.palette || 'swiss'] || DEFAULT_PALETTES.swiss;
  const inkRgb = hexToRgb(params.inkColor || '#111214');
  const usePalette = params.colorMode === 'palette';
  const colorMetric = params.colorMetric || 'grade';
  const modMetric = params.modMetric || 'grade';

  // Pole vlastností každého semienka (v referenčných súradniciach náhľadu)
  const seeds = [];
  let cumRefLen = 0;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segPx = Math.hypot(b.cx - a.cx, b.cy - a.cy);
    const steps = Math.max(1, Math.ceil(segPx * Math.max(sx, sy) * 1.4));

    for (let s = 0; s <= steps; s++) {
      if (i > 1 && s === 0) continue;
      const t = s / steps;
      const cx = lerp(a.cx, b.cx, t);
      const cy = lerp(a.cy, b.cy, t);
      const gx = Math.round(cx * sx);
      const gy = Math.round(cy * sy);
      if (gx < 0 || gx >= gw || gy < 0 || gy >= gh) continue;

      const ang = lerp(a.ang, b.ang, t);
      const tx = Math.cos(ang);
      const ty = Math.sin(ang);
      const mVal = lerp(getPointMetricNorm(a, modMetric), getPointMetricNorm(b, modMetric), t);
      const cVal = lerp(getPointMetricNorm(a, colorMetric), getPointMetricNorm(b, colorMetric), t);
      const rgb = usePalette
        ? sampleColorStops(pal.stops, [true, true, true, true], cVal, colorMetric === 'mono')
        : inkRgb;

      const seedIdx = seeds.length;
      seeds.push({
        cx, cy,
        tx, ty,
        u: cumRefLen + segPx * t,
        mVal,
        r: rgb[0], g: rgb[1], b: rgb[2]
      });

      const gIdx = gy * gw + gx;
      seedMask[gIdx] = 1;
      seedIdGrid[gIdx] = seedIdx;
    }
    cumRefLen += segPx;
  }

  return { seeds, seedMask, seedIdGrid };
}

/**
 * Vyrenderuje vrstvu reálneho vodného rozpitia na plátno (W × H).
 */
export function renderBleedLayerToCanvas(layer, points, W, H, scaleF, isExport = false) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  if (!points || points.length < 2) return outCanvas;

  const p = layer.params || {};
  // Fyzikálna mriežka: v náhľade rýchla (~640px), pri B1 exporte jemná (~1650px)
  const maxGrid = isExport ? 1650 : 660;
  const gridScale = Math.min(1.0, maxGrid / Math.max(W, H));
  const gw = Math.max(64, Math.round(W * gridScale));
  const gh = Math.max(64, Math.round(H * gridScale));

  // Prepočet medzi pixelmi plátna (W, H), mriežkou (gw, gh) a referenčnými poster px
  const refW = W / scaleF;
  const refH = H / scaleF;
  const gToRefX = refW / gw;
  const gToRefY = refH / gh;
  const wToGx = gw / W;
  const hToGy = gh / H;

  const { seeds, seedMask, seedIdGrid } = rasterizeTrackSeeds(points, gw, gh, wToGx, hToGy, p);
  if (seeds.length === 0) return outCanvas;

  const { distSq, nearestSeed } = computeExactEDT2D(seedMask, seedIdGrid, gw, gh);

  // Parametre rozpitia (všetky v mierkovo nezávislých referenčných pixeloch)
  const coreWidth = clamp(p.coreWidth ?? 7, 1.5, 28);
  const bleedRadius = clamp(p.bleedRadius ?? 145, 16, 420);
  const filamentLen = clamp(p.filamentLength ?? 34, 0, 140);
  const filamentDens = clamp((p.filamentDensity ?? 78) / 100, 0, 1);
  const bloomWaves = clamp(Math.round(p.bloomWaves ?? 3), 1, 4);
  const coffeeRing = clamp((p.coffeeRing ?? 72) / 100, 0, 1);
  const dilution = clamp((p.waterDilution ?? 58) / 100, 0.05, 0.96);
  const warpAmp = clamp((p.organicWarp ?? 64) / 100, 0, 1);
  const granulation = clamp((p.granulation ?? 48) / 100, 0, 1);
  const wetZoneMode = p.wetZone || 'track-wash';
  const flowRad = ((p.flowAngle ?? 125) * Math.PI) / 180;
  const flowX = Math.cos(flowRad);
  const flowY = Math.sin(flowRad);
  const flowPull = clamp((p.flowPull ?? 35) / 100, 0, 1);
  const modDepth = (p.modMetric === 'manual') ? 0 : clamp((p.modDepth ?? 55) / 100, 0, 1);

  // Hranice pre režim 'brush-patch' (náter vody cez časť papiera, ako na fotke)
  let minRX = Infinity, maxRX = -Infinity, minRY = Infinity, maxRY = -Infinity;
  for (let i = 0; i < points.length; i += 4) {
    const rx = points[i].cx / scaleF;
    const ry = points[i].cy / scaleF;
    if (rx < minRX) minRX = rx; if (rx > maxRX) maxRX = rx;
    if (ry < minRY) minRY = ry; if (ry > maxRY) maxRY = ry;
  }
  const patchCX = (minRX + maxRX) * 0.5;
  const patchCY = (minRY + maxRY) * 0.5;
  const patchHalfW = Math.max(80, (maxRX - minRX) * 0.52 + bleedRadius * 0.55);
  const patchHalfH = Math.max(80, (maxRY - minRY) * 0.52 + bleedRadius * 0.55);
  const patchAng = flowRad - Math.PI * 0.5;
  const pCos = Math.cos(patchAng);
  const pSin = Math.sin(patchAng);

  // Vykreslenie do pracovného plátna mriežky
  const gridCvs = document.createElement('canvas');
  gridCvs.width = gw;
  gridCvs.height = gh;
  const gCtx = gridCvs.getContext('2d');
  const imgData = gCtx.createImageData(gw, gh);
  const data = imgData.data;

  // Polomer buniek v referenčných pixeloch (izotropný krok)
  const cellRef = (gToRefX + gToRefY) * 0.5;

  for (let y = 0; y < gh; y++) {
    const ry = (y + 0.5) * gToRefY;
    const rowOff = y * gw;

    for (let x = 0; x < gw; x++) {
      const idx = rowOff + x;
      const sId = nearestSeed[idx];
      if (sId < 0) continue;

      const dRef = Math.sqrt(distSq[idx]) * cellRef;
      const maxCheck = bleedRadius * 1.65 + coreWidth + 24;
      if (dRef > maxCheck) continue;

      const seed = seeds[sId];
      const rx = (x + 0.5) * gToRefX;
      const sxRef = seed.cx / scaleF;
      const syRef = seed.cy / scaleF;

      // Vektor od osi GPX trasy k pixelu v referenčných pixeloch
      const vx = rx - sxRef;
      const vy = ry - syRef;
      const vLen = Math.hypot(vx, vy) || 1;
      const dirX = vx / vLen;
      const dirY = vy / vLen;

      // Lokálne modulovaný polomer rozpitia (GPX metrika + smer sklonu/zatekania vody)
      const flowBias = 1.0 + (dirX * flowX + dirY * flowY) * flowPull * 0.62;
      const metricBoost = lerp(1.0, 0.42 + seed.mVal * 1.15, modDepth);
      const localReach = Math.max(12, bleedRadius * metricBoost * flowBias);

      // Maska mokrého papiera (kde končí voda, tam sa pigment zastaví ostrým okrajom)
      let wetMask = 1.0;
      let wetEdgeBoost = 0;
      if (wetZoneMode === 'brush-patch') {
        const dxp = rx - patchCX;
        const dyp = ry - patchCY;
        const lx = dxp * pCos - dyp * pSin;
        const ly = dxp * pSin + dyp * pCos;
        const edgeWarp = fbm2D(rx * 0.014, ry * 0.014, 2) * 34;
        const distBox = Math.max(Math.abs(lx) - patchHalfW, Math.abs(ly) - patchHalfH) + edgeWarp;
        wetMask = 1 - smoothstep(-3, 5, distBox);
        if (wetMask <= 0.004) continue;
        // Jemný tmavý okraj ak pigment dorazí až po okraj mokrého štetca
        if (distBox > -10 && distBox < 4) {
          wetEdgeBoost = (1 - Math.abs(distBox + 3) / 7) * coffeeRing * 0.25;
        }
      } else if (wetZoneMode === 'track-wash') {
        const washNoise = fbm2D(rx * 0.016, ry * 0.016, 3) * (localReach * 0.48 * warpAmp);
        const washLimit = localReach * 1.08 + washNoise;
        wetMask = 1 - smoothstep(washLimit - 4, washLimit + 3, dRef);
        if (wetMask <= 0.004) continue;
      }

      // 1. Organická deformácia vzdialenosti (karfioly & zatekanie po papieri)
      const lowWarp = fbm2D(rx * 0.015 + 3.1, ry * 0.015 - 2.4, 3);
      const midWarp = fbm2D(rx * 0.048 - 7.3, ry * 0.048 + 5.9, 2);
      const fineWarp = valNoise2D(rx * 0.14 + 11.2, ry * 0.14 - 4.7);
      const warpedDist = dRef + (lowWarp * 0.42 + midWarp * 0.14 + fineWarp * 0.035) * localReach * warpAmp;

      // 2. Kolmé kapilárne vlákna (feathered bristles) vyrastajúce priamo z čierneho jadra!
      // Súradnica pozdĺž osi GPX pre smerové pruhy kolmé na čiaru
      const uAlong = seed.u / scaleF;
      const sideSign = (vx * (-seed.ty) + vy * seed.tx) >= 0 ? 1 : -1;
      const uCoord = uAlong * 0.85 + sideSign * 19.7;
      // Husté jemné vlákna (vysoká frekvencia pozdĺž trasy, nízka kolmo od trasy)
      const fib1 = valNoise2D(uCoord * 1.65, dRef * 0.032 + 4.1) + 0.5;
      const fib2 = valNoise2D(uCoord * 4.2 + 9.3, dRef * 0.055 - 2.8) + 0.5;
      const fibMask = clamp(fib1 * 0.62 + fib2 * 0.38, 0, 1);

      const halfCore = coreWidth * 0.5;
      let coreAlpha = 0;
      if (dRef < halfCore + filamentLen * 1.45) {
        // Ostré sýte jadro
        const coreEdge = halfCore * (0.85 + fibMask * 0.35);
        const solidCore = 1 - smoothstep(coreEdge - 1.4, coreEdge + 1.4, dRef);

        // Chĺpkatá vláknitá koróna (ako na fotke 1000028699.jpg)
        let feather = 0;
        if (filamentLen > 1 && filamentDens > 0.01) {
          const effFibLen = filamentLen * (0.28 + Math.pow(fibMask, 1.35) * 1.15) * (0.55 + seed.mVal * 0.65);
          const fDist = Math.max(0, dRef - halfCore * 0.65);
          const alongFib = 1 - smoothstep(effFibLen * 0.12, Math.max(1.5, effFibLen), fDist);
          // Zvýraznenie jemných jednotlivých vláken
          const strandSharp = smoothstep(0.22, 0.88, fibMask);
          feather = alongFib * strandSharp * filamentDens * 0.92;
        }
        coreAlpha = clamp(Math.max(solidCore, feather), 0, 1);
      }

      // 3. Vodný závoj & viacstupňové fronty schnutia (multi-ring blooms + coffee-rings)
      let washAlpha = 0;
      let ringDarken = 0;
      const uNorm = warpedDist / Math.max(10, localReach);

      if (uNorm < 1.06) {
        // Jemné radiálne vodné prúdenie od jadra do mokrého závoja
        const radialStreaks = 0.78 + 0.32 * (valNoise2D(uAlong * 0.32 + sideSign * 7.1, dRef * 0.022) + 0.5);
        const baseWashIntensity = (1 - dilution * 0.72) * radialStreaks;

        // Rozdelíme rozpitie na `bloomWaves` koncentrických organických vĺn (ako tmavšia + svetlejšia vrstva na fotke)
        for (let w = 0; w < bloomWaves; w++) {
          const frac = (w + 1) / bloomWaves;
          // Každá vlna má vlastnú mierne odlišnú organickú deformáciu
          const waveJitter = fbm2D(rx * 0.022 + w * 23.4, ry * 0.022 - w * 19.1, 2) * 0.24 * warpAmp;
          const frontPos = frac * (0.88 + waveJitter);
          const distToFront = frontPos - uNorm;

          if (distToFront > -0.025) {
            // Ostrá vonkajšia hranica vodnej vlny
            const insideWave = smoothstep(-0.022, 0.018, distToFront);
            // Každá ďalšia vlna je svetlejšia (viac zriedená vodou)
            const layerWeight = Math.pow(0.56, w) * baseWashIntensity * (0.48 + 0.52 * (1 - clamp(uNorm / Math.max(0.15, frontPos), 0, 1)));
            washAlpha = Math.max(washAlpha, insideWave * layerWeight);

            // Coffee-ring efekt: pigment sa nahromadí tesne pred vonkajším okrajom vlny!
            if (coffeeRing > 0.01 && distToFront > -0.018 && distToFront < 0.14) {
              // Asymetrický hrebeň: prudký pokles von, pozvoľný spád dovnútra
              const ridgePos = clamp(distToFront / 0.14, 0, 1);
              const ridgeShape = Math.sin(Math.pow(ridgePos, 0.55) * Math.PI);
              const ridgeMod = 0.65 + 0.55 * (valNoise2D(rx * 0.08 + w * 9.1, ry * 0.08) + 0.5);
              const waveRing = ridgeShape * coffeeRing * ridgeMod * Math.pow(0.76, w) * 0.58;
              washAlpha = clamp(washAlpha + waveRing, 0, 0.96);
              ringDarken = Math.max(ringDarken, waveRing * 0.65);
            }
          }
        }
      }

      // Spojenie jadra, vlákien a vodného rozpitia + mokrý okraj
      let alpha = Math.max(coreAlpha, washAlpha) + wetEdgeBoost;
      alpha *= wetMask;
      if (alpha < 0.008) continue;

      // 4. Akrylová granulácia & studená štruktúra akvarelového papiera (mierkovo nezávislá)
      if (granulation > 0.01 && coreAlpha < 0.92) {
        const paperTooth = posterGrain(rx, ry, 1.0); // [-0.5 .. 0.5] v referenčnej mierke
        const microGran = valNoise2D(rx * 0.28 + 5.2, ry * 0.28 - 3.7);
        const granFactor = 1.0 + (paperTooth * 0.72 + microGran * 0.55) * granulation * 0.85;
        alpha = clamp(alpha * granFactor, 0, 1);
      }

      // Jemné stmavnutie v coffee-ring okrajoch a pri jadre
      const darken = 1 - clamp(ringDarken * 0.35, 0, 0.25);
      const j = idx * 4;
      data[j]     = clamp(Math.round(seed.r * darken), 0, 255);
      data[j + 1] = clamp(Math.round(seed.g * darken), 0, 255);
      data[j + 2] = clamp(Math.round(seed.b * darken), 0, 255);
      data[j + 3] = clamp(Math.round(alpha * 255), 0, 255);
    }
  }

  gCtx.putImageData(imgData, 0, 0);

  const outCtx = outCanvas.getContext('2d');
  outCtx.imageSmoothingEnabled = true;
  outCtx.imageSmoothingQuality = 'high';
  outCtx.drawImage(gridCvs, 0, 0, W, H);
  gridCvs.width = 0; gridCvs.height = 0;
  return outCanvas;
}

export const bleedLayerPlugin = {
  id: 'bleed',
  name: 'Rozpitie (Voda & Akryl)',
  description: 'Organické mokré rozpitie tušu/akrylu bez štrbiny — vlákna, blooms & coffee-rings',
  order: 35,
  params: [
    {
      key: 'colorMode', label: 'Farebný režim', type: 'select', default: 'ink',
      options: [
        { value: 'ink',     label: 'Čistý tuš / akryl (1 farba)' },
        { value: 'palette', label: 'GPX paleta podľa metriky' }
      ]
    },
    { key: 'inkColor', label: 'Farba tušu / akrylu', type: 'color', default: '#111214' },
    {
      key: 'palette', label: 'GPX paleta (ak je režim Paleta)', type: 'select', default: 'swiss',
      options: [
        { value: 'swiss',   label: 'Švajčiarska' },
        { value: 'atelier', label: 'Tmavý ateliér' },
        { value: 'cobalt',  label: 'Kobalt / Oker' },
        { value: 'mineral', label: 'Minerál' },
        { value: 'acid',    label: 'Kyslý neón' }
      ]
    },
    {
      key: 'colorMetric', label: 'Metrika farby (režim Paleta)', type: 'select', default: 'grade',
      options: [
        { value: 'grade', label: 'Sklon terénu (%)' },
        { value: 'speed', label: 'Rýchlosť (km/h)' },
        { value: 'ele',   label: 'Nadmorská výška (m)' },
        { value: 'hr',    label: 'Srdcový tep (bpm)' },
        { value: 'curvature', label: 'Krivosť zákrut' }
      ]
    },
    { key: 'coreWidth',       label: 'Hrúbka jadra GPX čiary',          type: 'range', min: 2,  max: 24,  step: 0.5, default: 7,   unit: ' px' },
    { key: 'bleedRadius',     label: 'Dosah vodného rozpitia',          type: 'range', min: 20, max: 380, step: 5,   default: 145, unit: ' px' },
    { key: 'filamentLength',  label: 'Dĺžka kapilárnych vlákien jadra', type: 'range', min: 0,  max: 120, step: 2,   default: 34,  unit: ' px' },
    { key: 'filamentDensity', label: 'Ostrosť vlákien pri jadre',       type: 'range', min: 0,  max: 100, step: 2,   default: 78,  unit: '%' },
    { key: 'bloomWaves',      label: 'Počet vodných vĺn (blooms)',      type: 'range', min: 1,  max: 4,   step: 1,   default: 3,   unit: '' },
    { key: 'coffeeRing',      label: 'Tmavé okraje schnutia (coffee-ring)', type: 'range', min: 0, max: 100, step: 2, default: 72, unit: '%' },
    { key: 'waterDilution',   label: 'Zriedenie vodného závoja',        type: 'range', min: 10, max: 95,  step: 1,   default: 58,  unit: '%' },
    { key: 'organicWarp',     label: 'Organické karfioly & vlny',       type: 'range', min: 0,  max: 100, step: 2,   default: 64,  unit: '%' },
    { key: 'granulation',     label: 'Akrylová granulácia papiera',     type: 'range', min: 0,  max: 100, step: 2,   default: 48,  unit: '%' },
    {
      key: 'wetZone', label: 'Mokrý povrch papiera', type: 'select', default: 'track-wash',
      options: [
        { value: 'track-wash',  label: 'Organický mokrý pás okolo trasy' },
        { value: 'brush-patch', label: 'Mokrý náter štetcom (hrana vody)' },
        { value: 'full',        label: 'Celý mokrý list papiera' }
      ]
    },
    { key: 'flowAngle', label: 'Smer zatekania / sklonu vody', type: 'range', min: 0, max: 359, step: 1, default: 125, unit: '°' },
    { key: 'flowPull',  label: 'Sila asymetrického zatekania', type: 'range', min: 0, max: 100, step: 2, default: 35,  unit: '%' },
    {
      key: 'modMetric', label: 'Šírku rozpitia moduluje GPX', type: 'select', default: 'grade',
      options: [
        { value: 'grade',     label: 'Sklon terénu (%)' },
        { value: 'speed',     label: 'Rýchlosť (km/h)' },
        { value: 'ele',       label: 'Nadmorská výška (m)' },
        { value: 'hr',        label: 'Srdcový tep (bpm)' },
        { value: 'curvature', label: 'Krivosť zákrut' },
        { value: 'manual',    label: 'Manuálne (rovnomerné)' }
      ]
    },
    { key: 'modDepth', label: 'Sila GPX modulácie', type: 'range', min: 0, max: 100, step: 2, default: 55, unit: '%' }
  ],
  renderToCanvas: renderBleedLayerToCanvas
};

export function register(registry) {
  registry.registerLayerType(bleedLayerPlugin);
}
