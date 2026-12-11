/* ==========================================================================
 * ŠTRBINA // GPX v2.15.1 — Vrstva: Štvorčeková matica (Telemetrické šípky GPX)
 *
 * Rozdelí vybraný úsek GPX trasy na pravidelnú bezškárovú maticu presných
 * štvorčekov (0 px medzery). Každý štvorček nesie:
 *  - Farebné pozadie riadené zvolenou GPX metrikou cez 5-farebnú paletu
 *  - Vektorovú šípku cez stred bunky (od zadnej po prednú hranu štvorca):
 *      • Uhol šípky = sklon terénu (najstrmšie stúpanie nahor +90°,
 *        rovinka vodorovne 0°, najprudší zjazd nadol −90°)
 *      • Dĺžka trojuholníka hrotu = rýchlosť (najpomalšie krátky trojuholník,
 *        najrýchlejšie dlhý špicatý klin)
 *  - 100 % vektorová ostrosť v náhľade aj v ISO B1 (PNG, ZIP vrstvy aj PSD)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, hexToRgb, sampleColorStops
} from '../../core/utils.js?v=2.13';

export function getDefaultMatrixParams() {
  return {
    trackId: null,
    cols: 10,                        // 3..40 (počet štvorčekov v riadku; riadky sa dopočítajú)
    marginPct: 0,                    // 0..18 (% vonkajšieho okraja / pasparty)
    readOrder: 'ltr-rows',           // 'ltr-rows' | 'snake' | 'ttb-cols'

    // Telemetria -> Uhol šípky (sklon)
    angleMode: 'zero-horizontal',    // 'zero-horizontal' | 'relative-full' | 'fixed-15'
    gradeSmoothing: 1,               // 0..4 (jemné vyhladenie sklonu medzi susednými bunkami)

    // Telemetria -> Tvar šípky (rýchlosť -> dĺžka trojuholníka)
    headMinPct: 14,                  // 8..40 (% dĺžky šípky pri najnižšej rýchlosti)
    headMaxPct: 80,                  // 40..92 (% dĺžky šípky pri najvyššej rýchlosti)
    speedCurve: 1.0,                 // 0.4..2.5 (citlivosť prechodu z krátkeho na dlhý hrot)
    shaftPct: 4.5,                   // 1.5..14 (% hrúbky drieku vzhľadom na stranu štvorca)
    headWidthPct: 36,                // 16..68 (% šírky základne trojuholníka vzhľadom na stranu štvorca)

    // Farba šípky & Metrika pozadia štvorčekov
    arrowColorMode: 'white',         // 'white' | 'auto-contrast' | 'custom'
    arrowColor: '#ffffff',
    colorMetric: 'grade',            // 'grade' | 'ele' | 'speed' | 'hr' | 'curvature' | 'decel' | 'progress'
    invertColor: false,
    colorSmoothness: 100,            // 0..100 (% plynulosti prechodu; 0 % = tvrdé ploché zóny)
    colorGroups: 0,                  // 0 = podľa aktívnych farieb palety | 2..12 skupín
    colorGrouping: 0,                // 0..8 (zoskupovanie susedných buniek do súvislých blokov)
    colorBinMode: 'linear',          // 'linear' (reálne hodnoty) | 'quantile' (vyvážené zastúpenie)

    // Paleta pozadia (predvolená inšpirovaná prílohou: tmavohnedá -> terakota -> okrová -> olivovo-béžová)
    palette: 'custom',
    customColors: {
      bg: '#f3efe6',
      c0: '#331d0e',
      c1: '#d95b26',
      c2: '#eab978',
      c3: '#d4d98c'
    },
    enabledStops: [true, true, true, true]
  };
}

function resolvePaletteStops(params) {
  const palKey = params?.palette || 'custom';
  if (palKey === 'custom' && params?.customColors) {
    const c = params.customColors;
    return [
      hexToRgb(c.c0 || '#331d0e'),
      hexToRgb(c.c1 || '#d95b26'),
      hexToRgb(c.c2 || '#eab978'),
      hexToRgb(c.c3 || '#d4d98c')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

/** Vzorkuje bod GPX presne na zadanej vzdialenosti `targetM` (lineárna interpolácia) */
function samplePointAtDistance(points, targetM) {
  const n = points.length;
  if (n === 0) return null;
  if (targetM <= points[0].distM) return points[0];
  if (targetM >= points[n - 1].distM) return points[n - 1];

  let lo = 0, hi = n - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].distM <= targetM) lo = mid;
    else hi = mid;
  }
  const a = points[lo];
  const b = points[lo + 1];
  const span = Math.max(1e-6, (b.distM ?? 0) - (a.distM ?? 0));
  const f = clamp((targetM - (a.distM ?? 0)) / span, 0, 1);

  return {
    distM: targetM,
    speed: lerp(a.speed ?? 0, b.speed ?? 0, f),
    grade: lerp(a.grade ?? 0, b.grade ?? 0, f),
    eleSmooth: lerp(a.eleSmooth ?? a.ele ?? 0, b.eleSmooth ?? b.ele ?? 0, f),
    hr: (a.hr !== null && b.hr !== null) ? lerp(a.hr, b.hr, f) : (a.hr ?? b.hr ?? null),
    curv: lerp(a.curv ?? 0, b.curv ?? 0, f),
    decel: lerp(a.decel ?? 0, b.decel ?? 0, f),
    nSpeed: lerp(a.nSpeed ?? 0.5, b.nSpeed ?? 0.5, f),
    nGrade: lerp(a.nGrade ?? 0.5, b.nGrade ?? 0.5, f),
    nEle: lerp(a.nEle ?? 0.5, b.nEle ?? 0.5, f),
    nHr: lerp(a.nHr ?? 0.5, b.nHr ?? 0.5, f),
    nCurv: lerp(a.nCurv ?? 0, b.nCurv ?? 0, f),
    nDecel: lerp(a.nDecel ?? 0, b.nDecel ?? 0, f)
  };
}

/** Rozdelí vybraný úsek GPX na `cellCount` rovnakých vzdialenostných segmentov a agreguje telemetriu */
function buildMatrixTelemetryCells(points, cellCount, params) {
  const n = points ? points.length : 0;
  if (n < 2 || cellCount < 1) return { cells: [], metersPerCell: 0, minGrade: 0, maxGrade: 0, minSpeed: 0, maxSpeed: 0 };

  const startM = points[0].distM ?? 0;
  const endM = points[n - 1].distM ?? startM;
  const totalLenM = Math.max(1, endM - startM);
  const segLenM = totalLenM / cellCount;

  const rawCells = new Array(cellCount);
  const subSamples = 5;

  for (let k = 0; k < cellCount; k++) {
    const d0 = startM + k * segLenM;
    const d1 = startM + (k + 1) * segLenM;
    const pStart = samplePointAtDistance(points, d0);
    const pEnd = samplePointAtDistance(points, d1);

    let sumSpd = 0, sumGrd = 0, sumEle = 0, sumHr = 0, hrCnt = 0;
    let sumNS = 0, sumNG = 0, sumNE = 0, sumNH = 0, sumNC = 0, sumND = 0;

    for (let s = 0; s < subSamples; s++) {
      const dm = lerp(d0, d1, (s + 0.5) / subSamples);
      const sp = samplePointAtDistance(points, dm);
      sumSpd += sp.speed ?? 0;
      sumGrd += sp.grade ?? 0;
      sumEle += sp.eleSmooth ?? 0;
      if (sp.hr !== null && sp.hr !== undefined) { sumHr += sp.hr; hrCnt += 1; }
      sumNS += sp.nSpeed ?? 0.5;
      sumNG += sp.nGrade ?? 0.5;
      sumNE += sp.nEle ?? 0.5;
      sumNH += sp.nHr ?? 0.5;
      sumNC += sp.nCurv ?? 0;
      sumND += sp.nDecel ?? 0;
    }

    const avgGradePoint = sumGrd / subSamples;
    // Čistý fyzikálny sklon cez Δele / Δdist kombinovaný s priemerným bodovým sklonom
    const chordGrade = clamp((((pEnd.eleSmooth ?? 0) - (pStart.eleSmooth ?? 0)) / Math.max(2, segLenM)) * 100, -45, 45);
    const grade = lerp(avgGradePoint, chordGrade, 0.55);

    rawCells[k] = {
      idx: k,
      grade,
      speed: sumSpd / subSamples,
      ele: sumEle / subSamples,
      hr: hrCnt > 0 ? (sumHr / hrCnt) : null,
      nSpeed: sumNS / subSamples,
      nGrade: sumNG / subSamples,
      nEle: sumNE / subSamples,
      nHr: sumNH / subSamples,
      nCurv: sumNC / subSamples,
      nDecel: sumND / subSamples,
      progress: cellCount > 1 ? k / (cellCount - 1) : 0
    };
  }

  // Voliteľné jemné vyhladenie sklonu medzi susednými štvorčekmi
  const smRad = clamp(Math.round(params.gradeSmoothing ?? 1), 0, 4);
  if (smRad > 0 && cellCount > 2) {
    const smG = new Float64Array(cellCount);
    for (let k = 0; k < cellCount; k++) {
      let sum = 0, wSum = 0;
      const lo = Math.max(0, k - smRad);
      const hi = Math.min(cellCount - 1, k + smRad);
      for (let j = lo; j <= hi; j++) {
        const w = smRad + 1 - Math.abs(j - k);
        sum += rawCells[j].grade * w;
        wSum += w;
      }
      smG[k] = sum / Math.max(1e-6, wSum);
    }
    for (let k = 0; k < cellCount; k++) rawCells[k].grade = smG[k];
  }

  // Extrémy naprieč bunkami pre presné namapovanie uhla (-90°..+90°) aj dĺžky trojuholníka (0..1)
  let minSpeed = Infinity, maxSpeed = -Infinity;
  let minGrade = Infinity, maxGrade = -Infinity;
  let maxPosGrade = 0, maxNegGrade = 0;
  let minEle = Infinity, maxEle = -Infinity;

  for (let k = 0; k < cellCount; k++) {
    const c = rawCells[k];
    if (c.speed < minSpeed) minSpeed = c.speed;
    if (c.speed > maxSpeed) maxSpeed = c.speed;
    if (c.grade < minGrade) minGrade = c.grade;
    if (c.grade > maxGrade) maxGrade = c.grade;
    if (c.grade > maxPosGrade) maxPosGrade = c.grade;
    if (c.grade < maxNegGrade) maxNegGrade = c.grade;
    if (c.ele < minEle) minEle = c.ele;
    if (c.ele > maxEle) maxEle = c.ele;
  }

  const speedSpan = Math.max(0.5, maxSpeed - minSpeed);
  const gradeSpan = Math.max(0.5, maxGrade - minGrade);
  const eleSpan = Math.max(1.0, maxEle - minEle);
  const posScale = Math.max(1.0, maxPosGrade);
  const negScale = Math.max(1.0, Math.abs(maxNegGrade));

  const angleMode = params.angleMode || 'zero-horizontal';

  for (let k = 0; k < cellCount; k++) {
    const c = rawCells[k];
    c.speedNorm = clamp((c.speed - minSpeed) / speedSpan, 0, 1);
    c.gradeNorm = clamp((c.grade - minGrade) / gradeSpan, 0, 1);
    c.eleNorm = clamp((c.ele - minEle) / eleSpan, 0, 1);

    // Výpočet uhla šípky v stupňoch: +90° = priamo nahor (najstrmšie stúpanie),
    // 0° = vodorovne doprava (rovinka), -90° = priamo nadol (najprudší zjazd)
    let angleDeg = 0;
    if (angleMode === 'relative-full') {
      angleDeg = lerp(-90, 90, c.gradeNorm);
    } else if (angleMode === 'fixed-15') {
      angleDeg = clamp(c.grade / 15, -1, 1) * 90;
    } else {
      // 'zero-horizontal': 0 % = vodorovne, najstrmšie stúpanie = +90°, najprudší zjazd = -90°
      if (c.grade >= 0) {
        angleDeg = maxPosGrade > 0.2 ? clamp(c.grade / posScale, 0, 1) * 90 : 0;
      } else {
        angleDeg = maxNegGrade < -0.2 ? -clamp(Math.abs(c.grade) / negScale, 0, 1) * 90 : 0;
      }
    }
    c.angleDeg = clamp(angleDeg, -90, 90);
  }

  return {
    cells: rawCells,
    metersPerCell: segLenM,
    minGrade,
    maxGrade,
    minSpeed,
    maxSpeed
  };
}

/** Vyberie normalizovanú hodnotu [0..1] pre farbu pozadia bunky podľa zvolenej GPX metriky */
function resolveCellColorMetric(cell, metric, invert) {
  let v = 0.5;
  switch (metric) {
    case 'grade':     v = cell.gradeNorm; break;
    case 'speed':     v = cell.speedNorm; break;
    case 'ele':       v = cell.eleNorm; break;
    case 'hr':        v = cell.nHr; break;
    case 'curvature': v = cell.nCurv; break;
    case 'decel':     v = cell.nDecel; break;
    case 'progress':  v = cell.progress; break;
    default:          v = cell.gradeNorm; break;
  }
  v = clamp(v, 0, 1);
  return invert ? (1 - v) : v;
}

/** Plynulá schodová kvantizácia: smoothness = 0 -> tvrdé ploché zóny, 1 -> plynulý gradient */
function quantizeColorSmooth(t, groups, smoothness) {
  const tc = clamp(t, 0, 1);
  const M = Math.max(1, Math.round(groups));
  if (M <= 1) return 0;
  const s = clamp(smoothness, 0, 1);
  if (s >= 0.999) return tc;

  const u = tc * M;
  if (s <= 0.001) {
    const b = Math.min(M - 1, Math.floor(u));
    return b / (M - 1);
  }

  const halfW = 0.5 * s;
  const k = clamp(Math.round(u), 1, M - 1);
  const dist = u - k;
  let level;
  if (Math.abs(dist) < halfW) {
    const frac = (dist + halfW) / (2 * halfW);
    level = (k - 1 + frac) / (M - 1);
  } else {
    const b = Math.min(M - 1, Math.floor(u));
    level = b / (M - 1);
  }

  if (s > 0.75) {
    const endBlend = (s - 0.75) / 0.25;
    level = lerp(level, tc, endBlend);
  }
  return clamp(level, 0, 1);
}

/** Kvantilové (percentilové) zoradenie buniek s korektným spriemerovaním zhodných hodnôt */
function computeQuantileRanks(vals) {
  const n = vals.length;
  const ranks = new Float64Array(n);
  if (n <= 1) {
    if (n === 1) ranks[0] = 0.5;
    return ranks;
  }
  const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => vals[a] - vals[b]);
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && Math.abs(vals[order[j + 1]] - vals[order[i]]) < 1e-9) {
      j += 1;
    }
    const avgRank = 0.5 * (i + j) / (n - 1);
    for (let k = i; k <= j; k++) ranks[order[k]] = avgRank;
    i = j + 1;
  }
  return ranks;
}

/** Pripraví finálne hodnoty tCol [0..1] pre všetky bunky vrátane zoskupovania, kvantilov a plynulosti */
function buildCellColorValues(cells, params, activeStopCount) {
  const n = cells.length;
  const metric = params.colorMetric || 'grade';
  const invert = !!params.invertColor;

  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = resolveCellColorMetric(cells[i], metric, invert);
  }

  // 1. Voliteľné zoskupenie susedných buniek po trase (spája roztrúsené štvorčeky do farebných pásov)
  const grpRad = clamp(Math.round(params.colorGrouping ?? 0), 0, 8);
  let grouped = raw;
  if (grpRad > 0 && n > 2) {
    grouped = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      let sum = 0, wSum = 0;
      const lo = Math.max(0, i - grpRad);
      const hi = Math.min(n - 1, i + grpRad);
      for (let j = lo; j <= hi; j++) {
        const w = grpRad + 1 - Math.abs(j - i);
        sum += raw[j] * w;
        wSum += w;
      }
      grouped[i] = sum / Math.max(1e-6, wSum);
    }
    // Pri čisto lineárnom delení zachováme plný kontrast [0..1] po vyhladení
    let gMin = Infinity, gMax = -Infinity;
    for (let i = 0; i < n; i++) {
      if (grouped[i] < gMin) gMin = grouped[i];
      if (grouped[i] > gMax) gMax = grouped[i];
    }
    if (gMax - gMin > 0.02) {
      const invSpan = 1 / (gMax - gMin);
      for (let i = 0; i < n; i++) grouped[i] = clamp((grouped[i] - gMin) * invSpan, 0, 1);
    }
  }

  // 2. Voliteľné kvantilové (vyvážené) rozdelenie farieb
  const mapped = (params.colorBinMode === 'quantile') ? computeQuantileRanks(grouped) : grouped;

  // 3. Plynulosť prechodu (100 % = plynulý gradient, 0 % = ostré ploché skupiny)
  const requestedGroups = Math.round(Number(params.colorGroups ?? 0));
  const groups = requestedGroups >= 2 ? clamp(requestedGroups, 2, 12) : Math.max(1, activeStopCount);
  const smoothness = clamp(Number(params.colorSmoothness ?? 100) / 100, 0, 1);

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = quantizeColorSmooth(mapped[i], groups, smoothness);
  }
  return out;
}

/**
 * Vykreslí celú štvorčekovú maticu s telemetrickými šípkami priamo na 2D kontext (náhľad aj ostrý B1).
 */
export function drawMatrixLayerToCtx(ctx, W, H, points, layer, showFooter = false) {
  const params = { ...getDefaultMatrixParams(), ...(layer.params || {}) };
  const cols = clamp(Math.round(params.cols ?? 10), 3, 40);
  const marginPct = clamp(Number(params.marginPct ?? 0), 0, 22) / 100;
  const footerReserve = showFooter ? Math.round(H * 0.088) : 0;

  const padPx = Math.round(Math.min(W, H) * marginPct);
  const availW = Math.max(16, W - padPx * 2);
  const availH = Math.max(16, H - padPx * 2 - footerReserve);

  const cellSize = availW / cols;
  const rows = Math.max(1, Math.floor(availH / cellSize));
  const totalCells = cols * rows;

  const gridW = cols * cellSize;
  const gridH = rows * cellSize;
  const originX = (W - gridW) * 0.5;
  const originY = padPx + (availH - gridH) * 0.5;

  const meta = buildMatrixTelemetryCells(points, totalCells, params);
  if (meta.cells.length === 0) {
    return { cols, rows, totalCells, metersPerCell: 0, minGrade: 0, maxGrade: 0 };
  }

  const stops = resolvePaletteStops(params);
  const enabledStops = params.enabledStops || [true, true, true, true];
  const activeStopCount = Math.max(1, enabledStops.filter(Boolean).length);
  const cellColorsT = buildCellColorValues(meta.cells, params, activeStopCount);
  const readOrder = params.readOrder || 'ltr-rows';

  const headMin = clamp(Number(params.headMinPct ?? 14), 6, 48) / 100;
  const headMax = Math.max(headMin + 0.05, clamp(Number(params.headMaxPct ?? 80), 20, 94) / 100);
  const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
  const shaftFrac = clamp(Number(params.shaftPct ?? 4.5), 1.0, 18) / 100;
  const headWidthFrac = clamp(Number(params.headWidthPct ?? 36), 12, 76) / 100;
  const arrowMode = params.arrowColorMode || 'white';
  const customArrowCol = params.arrowColor || '#ffffff';

  const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
  const blend = layer.blendMode || 'source-over';

  ctx.save();
  ctx.globalAlpha = op;
  ctx.globalCompositeOperation = blend;

  for (let k = 0; k < totalCells; k++) {
    const cell = meta.cells[k];

    // Mapovanie poradového čísla segmentu k na bunku (col, row)
    let col, row;
    if (readOrder === 'snake') {
      row = Math.floor(k / cols);
      const localC = k % cols;
      col = (row % 2 === 1) ? (cols - 1 - localC) : localC;
    } else if (readOrder === 'ttb-cols') {
      col = Math.floor(k / rows);
      row = k % rows;
    } else {
      row = Math.floor(k / cols);
      col = k % cols;
    }

    // Presné zaokrúhlenie spoločných hrán susedných štvorčekov -> NULOVÉ medzery a švy v akomkoľvek DPI!
    const x0 = Math.round(originX + col * cellSize);
    const x1 = Math.round(originX + (col + 1) * cellSize);
    const y0 = Math.round(originY + row * cellSize);
    const y1 = Math.round(originY + (row + 1) * cellSize);
    const cw = Math.max(1, x1 - x0);
    const ch = Math.max(1, y1 - y0);
    const cx = x0 + cw * 0.5;
    const cy = y0 + ch * 0.5;
    const S = Math.min(cw, ch);

    // 1. Pozadie štvorčeka riadené GPX metrikou (vrátane zgrupovania a plynulosti prechodu)
    const tCol = cellColorsT[k];
    const rgb = sampleColorStops(stops, enabledStops, tCol, false);
    const bgR = Math.round(rgb[0]);
    const bgG = Math.round(rgb[1]);
    const bgB = Math.round(rgb[2]);

    ctx.fillStyle = `rgb(${bgR},${bgG},${bgB})`;
    ctx.fillRect(x0, y0, cw, ch);

    // 2. Farba šípky
    let arrowFill = '#ffffff';
    if (arrowMode === 'custom') {
      arrowFill = customArrowCol;
    } else if (arrowMode === 'auto-contrast') {
      const lum = (0.299 * bgR + 0.587 * bgG + 0.114 * bgB) / 255;
      arrowFill = lum > 0.62 ? '#16171a' : '#ffffff';
    }

    // 3. Variabilná vektorová šípka presne od zadnej po prednú hranu štvorčeka (orezaná na bunku)
    const canvasRad = (-cell.angleDeg * Math.PI) / 180;
    const cosA = Math.cos(canvasRad);
    const sinA = Math.sin(canvasRad);
    const maxAxis = Math.max(Math.abs(cosA), Math.abs(sinA), 1e-6);

    // Exaktná vzdialenosť zo stredu štvorca k okraju v smere šípky
    const halfLen = (S * 0.5) / maxAxis;
    const totalLen = halfLen * 2;

    // Rýchlosť -> dĺžka trojuholníka (krátky pri nízkej rýchlosti, dlhý pri vysokej)
    const vFactor = Math.pow(cell.speedNorm, speedCurve);
    const headLen = clamp(totalLen * lerp(headMin, headMax, vFactor), S * 0.08, totalLen * 0.96);
    const shaftHalf = Math.max(0.6, (S * shaftFrac) * 0.5);
    const headHalfW = Math.max(shaftHalf * 1.45, (S * headWidthFrac) * 0.5);

    const xBack = -halfLen - S * 0.35; // Presah do clipu zaručí ostrý rez presne na hrane štvorca pri každom uhle
    const xTip = halfLen;
    const xBase = xTip - headLen;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, cw, ch);
    ctx.clip();

    ctx.translate(cx, cy);
    ctx.rotate(canvasRad);
    ctx.fillStyle = arrowFill;

    ctx.beginPath();
    if (xBase <= -halfLen + 0.5) {
      // Extrémne dlhý trojuholník zaberá celú dĺžku bunky
      ctx.moveTo(xTip, 0);
      ctx.lineTo(xBase, -headHalfW);
      ctx.lineTo(xBase, headHalfW);
    } else {
      // Jeden spojitý 7-bodový polygón (driek + trojuholníkový hrot bez akéhokoľvek švu)
      ctx.moveTo(xBack, -shaftHalf);
      ctx.lineTo(xBase, -shaftHalf);
      ctx.lineTo(xBase, -headHalfW);
      ctx.lineTo(xTip, 0);
      ctx.lineTo(xBase, headHalfW);
      ctx.lineTo(xBase, shaftHalf);
      ctx.lineTo(xBack, shaftHalf);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();

  return {
    cols,
    rows,
    totalCells,
    metersPerCell: meta.metersPerCell,
    minGrade: meta.minGrade,
    maxGrade: meta.maxGrade,
    minSpeed: meta.minSpeed,
    maxSpeed: meta.maxSpeed
  };
}

/** Synchrónny render na samostatné plátno (pre náhľadovú cache, B1 aj ZIP/PSD export) */
export function renderMatrixLayerToCanvas(layer, points, W, H, showFooter = false) {
  const outCanvas = document.createElement('canvas');
  outCanvas.width = W;
  outCanvas.height = H;
  const cleanLayer = { ...layer, opacity: 100, blendMode: 'source-over' };
  const meta = drawMatrixLayerToCtx(outCanvas.getContext('2d'), W, H, points, cleanLayer, showFooter);
  return { canvas: outCanvas, ...meta };
}

export const matrixLayerPlugin = {
  id: 'matrix',
  name: 'Štvorčeková matica (Šípky GPX)',
  description: 'Bezškárová mriežka štvorčekov s variabilnými telemetrickými šípkami (sklon → uhol, rýchlosť → dĺžka hrotu)',
  order: 35,
  params: [],
  renderToCanvas: renderMatrixLayerToCanvas
};

export function register(registry) {
  registry.registerLayerType(matrixLayerPlugin);
}
