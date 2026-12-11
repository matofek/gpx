/* ==========================================================================
 * ŠTRBINA // GPX v2.17 — Vrstva: Štvorčeková matica (Šípky, Horizont, Klin & Animácia)
 *
 * Bezškárová mriežka presných štvorčekov (0 px medzery) s 3 geometrickými štýlmi:
 *  1. Šípka (`arrow`): dĺžka trojuholníka podľa rýchlosti ALEBO pevný jednotný tvar
 *  2. Stredový horizont (`horizon`): delenie štvorčeka cez stred pod uhlom sklonu
 *     s voliteľným posunom pomeru plôch (alebo pruhmi) podľa rýchlosti
 *  3. Klin z rohu (`corner-wedge`): rastúca hmota kopca z ľavého (stúpanie)
 *     alebo pravého (klesanie) spodného rohu pod uhlom sklonu
 *
 * Ďalšie funkcie v2.16:
 *  - Presný WCAG sRGB auto-kontrast (čierna/biela) + automatická inverzia vlastnej farby
 *    tam, kde by splynula s podkladom (čierna na čiernej -> biela; na bielom ostane čierna)
 *  - Zgrupovanie farieb, plynulosť prechodu (0–100 %) a kvantilové/lineárne delenie
 *  - Posuvné okno a 60fps animácia cez celú GPX trasu alebo jej výrez (plynulá vlna / po bunke)
 * ========================================================================== */

import {
  DEFAULT_PALETTES, clamp, lerp, hexToRgb, sampleColorStops, wrapAngleDiff
} from '../../core/utils.js?v=2.13';

export function getDefaultMatrixParams() {
  return {
    trackId: null,
    cols: 10,                        // 3..40 (počet štvorčekov v riadku; riadky sa dopočítajú)
    marginPct: 0,                    // 0..18 (% vonkajšieho okraja / pasparty)
    readOrder: 'ltr-rows',           // 'ltr-rows' | 'snake' | 'ttb-cols'

    // Štýl grafiky v štvorčeku
    cellStyle: 'arrow',              // 'arrow' | 'dart' | 'dots' | 'horizon' | 'corner-wedge' | 'typo'

    // Telemetria -> Uhol (sklon)
    angleMode: 'zero-horizontal',    // 'zero-horizontal' | 'relative-full' | 'fixed-15'
    gradeSmoothing: 1,               // 0..4 (jemné vyhladenie sklonu medzi susednými bunkami)

    // 1. Šípka: variabilná podľa rýchlosti alebo pevný rovnaký tvar
    arrowShapeMode: 'speed',         // 'speed' | 'fixed'
    fixedHeadPct: 34,                // 12..82 (% dĺžky hrotu pri pevnom tvare šípky)
    headMinPct: 14,                  // 8..40 (% dĺžky šípky pri najnižšej rýchlosti)
    headMaxPct: 80,                  // 40..92 (% dĺžky šípky pri najvyššej rýchlosti)
    speedCurve: 1.0,                 // 0.4..2.5 (citlivosť prechodu podľa rýchlosti)
    shaftPct: 4.5,                   // 1.5..14 (% hrúbky drieku vzhľadom na stranu štvorca)
    headWidthPct: 36,                // 16..68 (% šírky základne trojuholníka vzhľadom na stranu štvorca)

    // 2. Stredový horizont & Klin z rohu: geometrické vyjadrenie rýchlosti
    horizonSpeedMode: 'shift',       // 'none' (50:50, rýchlosť iba farbou) | 'shift' (posun plochy) | 'stripes' (pruhy)
    horizonShiftPct: 42,             // 0..72 (% posunu deliacej priamky od stredu podľa rýchlosti)
    wedgeSpeedMode: 'none',          // 'none' | 'stripes'

    // 4. Plávajúci trojuholník (špic bez drieku) & 5. Dvojbodka (dva kruhy)
    dartMinLenPct: 26,               // 12..50 (% strany štvorca pri najnižšej rýchlosti)
    dartMaxLenPct: 84,               // 45..112 (% strany štvorca pri najvyššej rýchlosti)
    dotSizePct: 22,                  // 8..38 (% priemeru kruhu vzhľadom na stranu štvorca)
    dotSpacingPct: 36,               // 16..66 (% rozstupu stredov oboch kruhov)
    dotsSpeedMode: 'spacing',        // 'none' | 'spacing' | 'size' | 'asymmetric'

    // 6. Typografia (Znaky & Variabilný font)
    typoSource: 'text',              // 'text' | 'metric-grade' | 'metric-speed' | 'metric-ele'
    typoText: 'ŠTRBINA // ',
    typoPreserveSpaces: true,        // true = medzera nechá prázdnu bunku
    typoFontPreset: 'inter',         // 'inter' | 'jetbrains' | 'space' | 'custom'
    typoFontFamily: '',              // registrovaná rodina nahraného fontu
    typoFontName: '',                // názov súboru vlastného fontu
    typoFontDataUrl: '',             // DataURL vlastného fontu pre JSON v4
    typoWeightMode: 'speed',         // 'speed' | 'grade' | 'fixed'
    typoWeightMin: 150,              // 100..800 (tenký rez pri nízkej rýchlosti)
    typoWeightMax: 900,              // 200..900 (tučný rez pri vysokej rýchlosti)
    typoWeightFixed: 600,            // 100..900 (pevná hrúbka rezu)
    typoTiltMode: 'rotate',          // 'rotate' | 'slant' | 'none'
    typoMaxTilt: 45,                 // 0..90 (° rozsah náklonu / skosenia podľa sklonu)
    typoSizePct: 88,                 // 25..280 (% veľkosti znaku voči strane štvorčeka)
    typoOverflow: 'clip',            // 'clip' (skryť v mriežke) | 'overflow' (prelezie mriežku)
    typoCharBlend: 'source-over',    // 'source-over' | 'multiply' | 'screen' | 'overlay' | 'difference'

    // Farba grafiky / znakov (WCAG auto-kontrast alebo nezávislá telemetrická paleta)
    arrowColorMode: 'auto-contrast', // 'auto-contrast' | 'custom-invert' | 'telemetry' | 'palette-pair' | 'white' | 'custom'
    arrowColor: '#16171a',

    // Nezávislá paleta & telemetria pre znaky / grafiku (`arrowColorMode === 'telemetry'`)
    fgColorMetric: 'speed',          // 'speed' | 'grade' | 'ele' | 'hr' | 'curvature' | 'decel' | 'progress'
    fgInvertColor: false,
    fgColorSmoothness: 100,          // 0..100 (% plynulosti prechodu nezávislej palety)
    fgColorGroups: 0,                // 0 = podľa aktívnych uzlov | 2..12
    fgColorGrouping: 0,              // 0..8 (zoskupovanie susedných buniek)
    fgColorBinMode: 'linear',        // 'linear' | 'quantile'
    fgPalette: 'custom',
    fgCustomColors: {
      c0: '#18181b',
      c1: '#be123c',
      c2: '#f97316',
      c3: '#facc15'
    },
    fgEnabledStops: [true, true, true, true],

    // Farba & krytie pozadia štvorčekov (riadená GPX metrikou + zgrupovanie)
    bgOpacity: 100,                  // 0..100 (% krytia farebného pozadia buniek)
    colorMetric: 'grade',            // 'grade' | 'ele' | 'speed' | 'hr' | 'curvature' | 'decel' | 'progress'
    invertColor: false,
    colorSmoothness: 100,            // 0..100 (% plynulosti prechodu; 0 % = tvrdé ploché zóny)
    colorGroups: 0,                  // 0 = podľa aktívnych farieb palety | 2..12 skupín
    colorGrouping: 0,                // 0..8 (zoskupovanie susedných buniek do súvislých blokov)
    colorBinMode: 'linear',          // 'linear' (reálne hodnoty) | 'quantile' (vyvážené zastúpenie)

    // Posuvné okno & animácia cez celú GPX trasu
    windowSource: 'crop',            // 'crop' (orez z karty 01) | 'full' (celá GPX trasa)
    windowPct: 100,                  // 5..100 (% dĺžky trasy viditeľnej naraz na formáte)
    windowOffset: 0,                 // 0..100 (% posunu okna od štartu po cieľ)
    animStepMode: 'smooth',          // 'smooth' (plynulá vlna po metroch) | 'cell-step' (skok po bunke)
    animSpeed: 18,                   // 1..100 (% rýchlosti animácie, exponenciálna krivka)
    animLoop: true,

    // Paleta pozadia (predvolená: tmavohnedá -> terakota -> okrová -> olivovo-béžová)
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

function resolveFgPaletteStops(params) {
  const palKey = params?.fgPalette || 'custom';
  if (palKey === 'custom' && params?.fgCustomColors) {
    const c = params.fgCustomColors;
    return [
      hexToRgb(c.c0 || '#18181b'),
      hexToRgb(c.c1 || '#be123c'),
      hexToRgb(c.c2 || '#f97316'),
      hexToRgb(c.c3 || '#facc15')
    ];
  }
  return (DEFAULT_PALETTES[palKey] || DEFAULT_PALETTES.swiss).stops;
}

/* ==========================================================================
 * 1. PRESNÝ WCAG 2.1 sRGB KONTRAST & AUTO-INVERZIA
 * ========================================================================== */
function srgbChannelToLinear(c) {
  const s = clamp(c, 0, 255) / 255;
  return s <= 0.04045 ? (s / 12.92) : Math.pow((s + 0.055) / 1.055, 2.4);
}

function relativeLuminance(r, g, b) {
  return 0.2126 * srgbChannelToLinear(r) + 0.7152 * srgbChannelToLinear(g) + 0.0722 * srgbChannelToLinear(b);
}

function wcagContrastRatio(rgb1, rgb2) {
  const l1 = relativeLuminance(rgb1[0], rgb1[1], rgb1[2]);
  const l2 = relativeLuminance(rgb2[0], rgb2[1], rgb2[2]);
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
}

const RGB_WHITE = [255, 255, 255];
const RGB_INK   = [18, 19, 22];

function resolveForegroundRgb(bgRgb, mode, customRgb, stops, enabledStops, tCol) {
  if (mode === 'white') return RGB_WHITE;
  if (mode === 'custom') return customRgb;

  if (mode === 'auto-contrast') {
    const crW = wcagContrastRatio(bgRgb, RGB_WHITE);
    const crB = wcagContrastRatio(bgRgb, RGB_INK);
    return crB >= crW ? RGB_INK : RGB_WHITE;
  }

  if (mode === 'custom-invert') {
    // Zachová zvolenú farbu tam, kde má čistý čitateľný kontrast; na splývajúcom podklade ju invertuje!
    if (wcagContrastRatio(bgRgb, customRgb) >= 2.25) return customRgb;
    const inv = [255 - customRgb[0], 255 - customRgb[1], 255 - customRgb[2]];
    if (wcagContrastRatio(bgRgb, inv) >= 2.25) return inv;
    const crW = wcagContrastRatio(bgRgb, RGB_WHITE);
    const crB = wcagContrastRatio(bgRgb, RGB_INK);
    return crB >= crW ? RGB_INK : RGB_WHITE;
  }

  if (mode === 'palette-pair') {
    // Dvojtónový švajčiarsky režim: zoberie kontrastný náprotivok z aktívnej palety (min vs max uzol)
    const oppT = tCol < 0.5 ? 1.0 : 0.0;
    const cand = sampleColorStops(stops, enabledStops, oppT, false);
    if (wcagContrastRatio(bgRgb, cand) >= 2.0) return cand;
    const crW = wcagContrastRatio(bgRgb, RGB_WHITE);
    const crB = wcagContrastRatio(bgRgb, RGB_INK);
    return crB >= crW ? RGB_INK : RGB_WHITE;
  }

  return RGB_WHITE;
}

/* ==========================================================================
 * 2. TELEMETRIA CELEJ TRASY / VÝREZU + GLOBÁLNA STABILNÁ NORMALIZÁCIA PRE ANIMÁCIU
 * ========================================================================== */
const fullTrackEnrichCache = new WeakMap();

/** Doplní ľahkú krivosť a brzdenie Δv pre body celej trasy (raz na GPX, < 1 ms) */
function ensureEnrichedPoints(pts) {
  if (!pts || pts.length < 2) return pts || [];
  // Ak už body majú nCurv a nDecel (activeCropped), použijeme ich priamo
  if (typeof pts[0].nCurv === 'number' && typeof pts[0].nDecel === 'number') return pts;

  const cached = fullTrackEnrichCache.get(pts);
  if (cached) return cached;

  const n = pts.length;
  const out = new Array(n);
  const angles = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(n - 1, i + 1)];
    angles[i] = Math.atan2((b.my ?? 0) - (a.my ?? 0), (b.mx ?? 0) - (a.mx ?? 0));
  }

  const curvs = new Float64Array(n);
  const decels = new Float64Array(n);
  let maxC = 0.001, maxD = 0.001;
  let minS = Infinity, maxS = -Infinity, minG = Infinity, maxG = -Infinity;
  let minE = Infinity, maxE = -Infinity, minH = Infinity, maxH = -Infinity;

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    if (i > 0) {
      curvs[i] = Math.abs(wrapAngleDiff(angles[i] - angles[i - 1]));
      const dv = (pts[i - 1].speed ?? 0) - (p.speed ?? 0);
      const dd = Math.max(4, (p.distM ?? 0) - (pts[i - 1].distM ?? 0));
      decels[i] = Math.max(0, dv / (dd * 0.05));
    }
    if (curvs[i] > maxC) maxC = curvs[i];
    if (decels[i] > maxD) maxD = decels[i];
    const spd = p.speed ?? 0, grd = p.grade ?? 0, ele = p.eleSmooth ?? p.ele ?? 0;
    if (spd < minS) minS = spd; if (spd > maxS) maxS = spd;
    if (grd < minG) minG = grd; if (grd > maxG) maxG = grd;
    if (ele < minE) minE = ele; if (ele > maxE) maxE = ele;
    if (p.hr !== null && p.hr !== undefined) {
      if (p.hr < minH) minH = p.hr; if (p.hr > maxH) maxH = p.hr;
    }
  }

  const spanS = Math.max(1, maxS - minS);
  const spanG = Math.max(2, maxG - minG);
  const spanE = Math.max(5, maxE - minE);
  const spanH = Math.max(5, maxH - minH);

  for (let i = 0; i < n; i++) {
    const p = pts[i];
    out[i] = {
      ...p,
      curv: curvs[i],
      decel: decels[i],
      nSpeed: clamp(((p.speed ?? 0) - minS) / spanS, 0, 1),
      nGrade: clamp(((p.grade ?? 0) - minG) / spanG, 0, 1),
      nEle: clamp(((p.eleSmooth ?? p.ele ?? 0) - minE) / spanE, 0, 1),
      nHr: (p.hr !== null && p.hr !== undefined && isFinite(minH)) ? clamp((p.hr - minH) / spanH, 0, 1) : 0.5,
      nCurv: clamp(Math.sqrt(curvs[i] / maxC), 0, 1),
      nDecel: clamp(Math.sqrt(decels[i] / maxD), 0, 1)
    };
  }

  fullTrackEnrichCache.set(pts, out);
  return out;
}

/** Vzorkuje bod GPX presne na zadanej vzdialenosti `targetM` (binárne vyhľadávanie + interpolácia) */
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
    nSpeed: lerp(a.nSpeed ?? 0.5, b.nSpeed ?? 0.5, f),
    nGrade: lerp(a.nGrade ?? 0.5, b.nGrade ?? 0.5, f),
    nEle: lerp(a.nEle ?? 0.5, b.nEle ?? 0.5, f),
    nHr: lerp(a.nHr ?? 0.5, b.nHr ?? 0.5, f),
    nCurv: lerp(a.nCurv ?? 0, b.nCurv ?? 0, f),
    nDecel: lerp(a.nDecel ?? 0, b.nDecel ?? 0, f)
  };
}

const rangeExtremaCache = new WeakMap();

/** Globálne extrémy + percentilové CDF naprieč celým zdrojovým rozsahom (stabilná nadmorská výška aj kvantily pri animácii!) */
function computeRangeExtrema(points, rangeStartM, rangeEndM) {
  let byRange = rangeExtremaCache.get(points);
  const rKey = `${Math.round(rangeStartM)}_${Math.round(rangeEndM)}`;
  if (byRange && byRange.has(rKey)) return byRange.get(rKey);

  let minSpeed = Infinity, maxSpeed = -Infinity;
  let minGrade = Infinity, maxGrade = -Infinity;
  let maxPosGrade = 0, maxNegGrade = 0;
  let minEle = Infinity, maxEle = -Infinity;

  const samples = 280;
  const rawSamples = new Array(samples + 1);
  for (let i = 0; i <= samples; i++) {
    const dm = lerp(rangeStartM, rangeEndM, i / samples);
    const p = samplePointAtDistance(points, dm);
    rawSamples[i] = p;
    if (!p) continue;
    const spd = p.speed ?? 0;
    const grd = p.grade ?? 0;
    const ele = p.eleSmooth ?? 0;
    if (spd < minSpeed) minSpeed = spd;
    if (spd > maxSpeed) maxSpeed = spd;
    if (grd < minGrade) minGrade = grd;
    if (grd > maxGrade) maxGrade = grd;
    if (grd > maxPosGrade) maxPosGrade = grd;
    if (grd < maxNegGrade) maxNegGrade = grd;
    if (ele < minEle) minEle = ele;
    if (ele > maxEle) maxEle = ele;
  }

  minSpeed = isFinite(minSpeed) ? minSpeed : 0;
  maxSpeed = isFinite(maxSpeed) ? maxSpeed : 30;
  minGrade = isFinite(minGrade) ? minGrade : -5;
  maxGrade = isFinite(maxGrade) ? maxGrade : 5;
  minEle = isFinite(minEle) ? minEle : 0;
  maxEle = isFinite(maxEle) ? maxEle : 100;

  const spSpan = Math.max(0.5, maxSpeed - minSpeed);
  const grSpan = Math.max(0.5, maxGrade - minGrade);
  const elSpan = Math.max(1.0, maxEle - minEle);

  // Globálne zoradené CDF polia pre každú metriku (aby kvantilové delenie cestovalo s celou trasou!)
  const cdf = {
    grade: [], speed: [], ele: [], hr: [], curvature: [], decel: [], progress: []
  };
  for (let i = 0; i <= samples; i++) {
    const p = rawSamples[i];
    if (!p) continue;
    cdf.grade.push(clamp(((p.grade ?? 0) - minGrade) / grSpan, 0, 1));
    cdf.speed.push(clamp(((p.speed ?? 0) - minSpeed) / spSpan, 0, 1));
    cdf.ele.push(clamp(((p.eleSmooth ?? 0) - minEle) / elSpan, 0, 1));
    cdf.hr.push(clamp(p.nHr ?? 0.5, 0, 1));
    cdf.curvature.push(clamp(p.nCurv ?? 0, 0, 1));
    cdf.decel.push(clamp(p.nDecel ?? 0, 0, 1));
    cdf.progress.push(i / samples);
  }
  for (const k of Object.keys(cdf)) cdf[k].sort((a, b) => a - b);

  const res = {
    minSpeed, maxSpeed, minGrade, maxGrade, maxPosGrade, maxNegGrade, minEle, maxEle, cdf
  };
  if (!byRange) { byRange = new Map(); rangeExtremaCache.set(points, byRange); }
  if (byRange.size > 6) byRange.clear();
  byRange.set(rKey, res);
  return res;
}

/** Globálne percentilové poradie hodnoty `val` voči zoradenému poľu `sortedCdf` (binárne vyhľadávanie O(log N)) */
function lookupGlobalQuantile(sortedCdf, val, invert) {
  const n = sortedCdf ? sortedCdf.length : 0;
  if (n < 2) return val;
  const vOrig = invert ? (1 - val) : val;
  let lo = 0, hi = n - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedCdf[mid] < vOrig) lo = mid + 1;
    else hi = mid;
  }
  let hiEq = lo;
  while (hiEq + 1 < n && Math.abs(sortedCdf[hiEq + 1] - sortedCdf[lo]) < 1e-6) hiEq++;
  const rank = (0.5 * (lo + hiEq)) / (n - 1);
  return invert ? (1 - rank) : rank;
}

/** Rozdelí aktívne posuvné okno GPX trasy na `cellCount` rovnakých vzdialenostných segmentov */
function buildMatrixTelemetryCells(trackOrPoints, cellCount, params) {
  let srcPoints = null;
  let rangeStartM = 0;
  let rangeEndM = 0;

  if (Array.isArray(trackOrPoints)) {
    srcPoints = ensureEnrichedPoints(trackOrPoints);
    if (srcPoints.length >= 2) {
      rangeStartM = srcPoints[0].distM ?? 0;
      rangeEndM = srcPoints[srcPoints.length - 1].distM ?? rangeStartM;
    }
  } else if (trackOrPoints && Array.isArray(trackOrPoints.points)) {
    const useFull = (params.windowSource === 'full');
    if (useFull) {
      srcPoints = ensureEnrichedPoints(trackOrPoints.points);
      rangeStartM = srcPoints[0]?.distM ?? 0;
      rangeEndM = srcPoints[srcPoints.length - 1]?.distM ?? rangeStartM;
    } else if (trackOrPoints.activeCropped?.points?.length >= 2) {
      srcPoints = trackOrPoints.activeCropped.points;
      rangeStartM = srcPoints[0].distM ?? 0;
      rangeEndM = srcPoints[srcPoints.length - 1].distM ?? rangeStartM;
    } else {
      srcPoints = ensureEnrichedPoints(trackOrPoints.points);
      rangeStartM = clamp(trackOrPoints.cropStartM ?? 0, 0, trackOrPoints.totalDistM ?? 0);
      rangeEndM = clamp(trackOrPoints.cropEndM ?? trackOrPoints.totalDistM ?? 0, rangeStartM + 10, trackOrPoints.totalDistM ?? (rangeStartM + 10));
    }
  }

  const n = srcPoints ? srcPoints.length : 0;
  if (n < 2 || cellCount < 1) {
    return {
      cells: [], metersPerCell: 0, minGrade: 0, maxGrade: 0, minSpeed: 0, maxSpeed: 0,
      winStartM: 0, winEndM: 0, rangeStartM: 0, rangeEndM: 0
    };
  }

  const sourceSpanM = Math.max(10, rangeEndM - rangeStartM);
  const windowFrac = clamp(Number(params.windowPct ?? 100), 4, 100) / 100;
  const windowLenM = Math.max(10, sourceSpanM * windowFrac);
  const maxOffsetM = Math.max(0, sourceSpanM - windowLenM);
  const segLenM = windowLenM / cellCount;

  const offsetFrac = clamp(Number(params.windowOffset ?? 0), 0, 100) / 100;
  let offsetM = offsetFrac * maxOffsetM;
  if (params.animStepMode === 'cell-step' && segLenM > 0.5 && maxOffsetM > 0) {
    offsetM = Math.min(maxOffsetM, Math.round(offsetM / segLenM) * segLenM);
  }

  const winStartM = rangeStartM + offsetM;
  const winEndM = Math.min(rangeEndM, winStartM + windowLenM);

  const rawCells = new Array(cellCount);
  const subSamples = 4;

  for (let k = 0; k < cellCount; k++) {
    const d0 = winStartM + k * segLenM;
    const d1 = winStartM + (k + 1) * segLenM;
    const pStart = samplePointAtDistance(srcPoints, d0);
    const pEnd = samplePointAtDistance(srcPoints, d1);

    let sumSpd = 0, sumGrd = 0, sumEle = 0, sumHr = 0, hrCnt = 0;
    let sumNS = 0, sumNG = 0, sumNE = 0, sumNH = 0, sumNC = 0, sumND = 0;

    for (let s = 0; s < subSamples; s++) {
      const dm = lerp(d0, d1, (s + 0.5) / subSamples);
      const sp = samplePointAtDistance(srcPoints, dm);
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
      progress: clamp(((d0 + d1) * 0.5 - rangeStartM) / sourceSpanM, 0, 1)
    };
  }

  // Voliteľné vyhladenie sklonu medzi susednými štvorčekmi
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

  // Ak je aktívne posuvné okno (< 100 %), normalizujeme voči CELÉMU rozsahu trasy (nulové preblikávanie pri animácii!)
  let minSpeed, maxSpeed, minGrade, maxGrade, maxPosGrade, maxNegGrade, minEle, maxEle;
  let globalCdf = null;
  if (windowFrac < 0.995) {
    const ext = computeRangeExtrema(srcPoints, rangeStartM, rangeEndM);
    minSpeed = ext.minSpeed; maxSpeed = ext.maxSpeed;
    minGrade = ext.minGrade; maxGrade = ext.maxGrade;
    maxPosGrade = ext.maxPosGrade; maxNegGrade = ext.maxNegGrade;
    minEle = ext.minEle; maxEle = ext.maxEle;
    globalCdf = ext.cdf;
  } else {
    minSpeed = Infinity; maxSpeed = -Infinity;
    minGrade = Infinity; maxGrade = -Infinity;
    maxPosGrade = 0; maxNegGrade = 0;
    minEle = Infinity; maxEle = -Infinity;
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

    let angleDeg = 0;
    if (angleMode === 'relative-full') {
      angleDeg = lerp(-90, 90, c.gradeNorm);
    } else if (angleMode === 'fixed-15') {
      angleDeg = clamp(c.grade / 15, -1, 1) * 90;
    } else {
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
    maxSpeed,
    winStartM,
    winEndM,
    rangeStartM,
    rangeEndM,
    globalCdf
  };
}

/* ==========================================================================
 * 3. ZGRUPOVANIE FARIEB & PLYNULOSŤ PRECHODU
 * ========================================================================== */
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

function buildCellColorValues(cells, cfg, activeStopCount, globalCdf = null, windowPct = 100) {
  const n = cells.length;
  const metric = cfg.metric || 'grade';
  const invert = !!cfg.invert;

  const raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = resolveCellColorMetric(cells[i], metric, invert);
  }

  const grpRad = clamp(Math.round(cfg.grouping ?? 0), 0, 8);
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
    if (windowPct >= 99.5) {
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
  }

  let mapped = grouped;
  if (cfg.binMode === 'quantile') {
    const cdfArr = globalCdf ? globalCdf[metric] : null;
    if (cdfArr && cdfArr.length >= 2) {
      mapped = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        mapped[i] = lookupGlobalQuantile(cdfArr, grouped[i], invert);
      }
    } else {
      mapped = computeQuantileRanks(grouped);
    }
  }
  const requestedGroups = Math.round(Number(cfg.groups ?? 0));
  const groups = requestedGroups >= 2 ? clamp(requestedGroups, 2, 12) : Math.max(1, activeStopCount);
  const smoothness = clamp(Number(cfg.smoothness ?? 100) / 100, 0, 1);

  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    out[i] = quantizeColorSmooth(mapped[i], groups, smoothness);
  }
  return out;
}

/* ==========================================================================
 * 4. VYKRESLENIE 3 ŠTÝLOV BUNIEK (ŠÍPKA / STRED. HORIZONT / KLIN Z ROHU)
 * ========================================================================== */

/** Štýl 1: Vektorová šípka (rýchlosť -> dĺžka hrotu ALEBO pevný jednotný tvar) */
function drawArrowGlyph(ctx, cx, cy, S, cell, params, fgFill) {
  const canvasRad = (-cell.angleDeg * Math.PI) / 180;
  const maxAxis = Math.max(Math.abs(Math.cos(canvasRad)), Math.abs(Math.sin(canvasRad)), 1e-6);
  const halfLen = (S * 0.5) / maxAxis;
  const totalLen = halfLen * 2;

  const shapeMode = params.arrowShapeMode || 'speed';
  let headFrac;
  if (shapeMode === 'fixed') {
    headFrac = clamp(Number(params.fixedHeadPct ?? 34), 10, 90) / 100;
  } else {
    const headMin = clamp(Number(params.headMinPct ?? 14), 6, 48) / 100;
    const headMax = Math.max(headMin + 0.05, clamp(Number(params.headMaxPct ?? 80), 20, 94) / 100);
    const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
    const vFactor = Math.pow(cell.speedNorm, speedCurve);
    headFrac = lerp(headMin, headMax, vFactor);
  }

  const shaftFrac = clamp(Number(params.shaftPct ?? 4.5), 1.0, 18) / 100;
  const headWidthFrac = clamp(Number(params.headWidthPct ?? 36), 12, 76) / 100;

  const headLen = clamp(totalLen * headFrac, S * 0.08, totalLen * 0.96);
  const shaftHalf = Math.max(0.6, (S * shaftFrac) * 0.5);
  const headHalfW = Math.max(shaftHalf * 1.45, (S * headWidthFrac) * 0.5);

  const xBack = -halfLen - S * 0.35;
  const xTip = halfLen;
  const xBase = xTip - headLen;

  ctx.translate(cx, cy);
  ctx.rotate(canvasRad);
  ctx.fillStyle = fgFill;

  ctx.beginPath();
  if (xBase <= -halfLen + 0.5) {
    ctx.moveTo(xTip, 0);
    ctx.lineTo(xBase, -headHalfW);
    ctx.lineTo(xBase, headHalfW);
  } else {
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
}

/** Štýl 2: Stredový horizont (50:50 delenie cez stred pod uhlom sklonu + voliteľný posun/pruhy podľa rýchlosti) */
function drawHorizonGlyph(ctx, cx, cy, S, cell, params, fgFill) {
  const canvasRad = (-cell.angleDeg * Math.PI) / 180;
  const hMode = params.horizonSpeedMode || 'shift';
  const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
  const vFactor = Math.pow(cell.speedNorm, speedCurve);

  // V otočených súradniciach leží deliaca priamka vodorovne na y = lineY (dolná polrovina y >= lineY)
  let lineY = 0;
  if (hMode === 'shift') {
    const shiftFrac = clamp(Number(params.horizonShiftPct ?? 42), 0, 75) / 100;
    const maxOff = S * 0.44 * shiftFrac;
    // Pomalý úsek -> nižšia hladina (lineY > 0), rýchly úsek -> vyššia masa plochy (lineY < 0)
    lineY = lerp(maxOff, -maxOff, vFactor);
  }

  const extent = S * 1.6;
  ctx.translate(cx, cy);
  ctx.rotate(canvasRad);
  ctx.fillStyle = fgFill;

  if (hMode === 'stripes') {
    // Rytmus paralelných pruhov pod líniou horizontu: pomalé = 1 plný blok, rýchle = 2 až 4 pásy
    const bands = 1 + Math.round(vFactor * 3);
    if (bands <= 1) {
      ctx.fillRect(-extent, 0, extent * 2, extent);
    } else {
      const span = S * 0.72;
      const pitch = span / bands;
      const barH = pitch * 0.56;
      for (let b = 0; b < bands; b++) {
        ctx.fillRect(-extent, b * pitch, extent * 2, barH);
      }
      // Zvyšok za pásmi necháme prázdny, aby vynikol rytmus pruhov
    }
  } else {
    ctx.fillRect(-extent, lineY, extent * 2, extent - lineY + S * 0.2);
  }
}

/** Štýl 3: Klin z rohu (rovinka = prázdna, stúpanie rastie z ľavého dolného rohu, zjazd z pravého dolného rohu) */
function drawCornerWedgeGlyph(ctx, x0, y0, cw, ch, cell, params, fgFill) {
  const absDeg = Math.abs(cell.angleDeg);
  if (absDeg < 0.35) return; // Čistá rovinka -> prázdny štvorček (100 % podľa ukážky!)

  const isClimb = cell.angleDeg >= 0;
  const x1 = x0 + cw;
  const y1 = y0 + ch;
  const rad = (clamp(absDeg, 0, 90) * Math.PI) / 180;

  ctx.fillStyle = fgFill;

  const traceWedge = (angleRad) => {
    ctx.beginPath();
    if (angleRad >= Math.PI * 0.499) {
      ctx.rect(x0, y0, cw, ch);
      return;
    }
    const t = Math.tan(angleRad);
    if (isClimb) {
      // Stúpanie: kotva v ľavom dolnom rohu (x0, y1), lúč smeruje hore-doprava `/`
      ctx.moveTo(x0, y1);
      ctx.lineTo(x1, y1);
      if (t <= ch / Math.max(1, cw)) {
        ctx.lineTo(x1, y1 - cw * t);
      } else {
        ctx.lineTo(x1, y0);
        ctx.lineTo(x0 + ch / t, y0);
      }
    } else {
      // Zjazd: zrkadlovo kotva v pravom dolnom rohu (x1, y1), lúč smeruje hore-doľava `\`
      ctx.moveTo(x1, y1);
      ctx.lineTo(x0, y1);
      if (t <= ch / Math.max(1, cw)) {
        ctx.lineTo(x0, y1 - cw * t);
      } else {
        ctx.lineTo(x0, y0);
        ctx.lineTo(x1 - ch / t, y0);
      }
    }
    ctx.closePath();
  };

  if (params.wedgeSpeedMode === 'stripes') {
    const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
    const vFactor = Math.pow(cell.speedNorm, speedCurve);
    const bands = 1 + Math.round(vFactor * 3);
    if (bands <= 1) {
      traceWedge(rad);
      ctx.fill();
      return;
    }
    // Orez na klin a vykreslenie čistých paralelných pruhov podľa rýchlosti
    traceWedge(rad);
    ctx.clip();
    const cx = x0 + cw * 0.5;
    const cy = y0 + ch * 0.5;
    const S = Math.max(cw, ch);
    const canvasRad = (-cell.angleDeg * Math.PI) / 180;
    ctx.translate(cx, cy);
    ctx.rotate(canvasRad);
    const pitch = (S * 1.15) / bands;
    const barH = pitch * 0.58;
    for (let b = -bands; b <= bands; b++) {
      ctx.fillRect(-S * 1.4, b * pitch, S * 2.8, barH);
    }
  } else {
    traceWedge(rad);
    ctx.fill();
  }
}


/** Štýl 4: Plávajúci trojuholník / Špic bez drieku (s čistým okrajom vnútri štvorčeka, podľa spodného radu prílohy) */
function drawDartGlyph(ctx, cx, cy, S, cell, params, fgFill) {
  const canvasRad = (-cell.angleDeg * Math.PI) / 180;
  const shapeMode = params.arrowShapeMode || 'speed';
  const headWidthFrac = clamp(Number(params.headWidthPct ?? 34), 12, 68) / 100;

  let lenFrac;
  if (shapeMode === 'fixed') {
    lenFrac = clamp(Number(params.fixedHeadPct ?? 46), 14, 96) / 100;
  } else {
    const minL = clamp(Number(params.dartMinLenPct ?? 26), 10, 60) / 100;
    const maxL = Math.max(minL + 0.05, clamp(Number(params.dartMaxLenPct ?? 84), 35, 114) / 100);
    const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
    const vFactor = Math.pow(cell.speedNorm, speedCurve);
    lenFrac = lerp(minL, maxL, vFactor);
  }

  // Pri 45° má štvorec diagonálu √2·S; udržujeme bezpečný dýchajúci okraj 8 % od stien bunky
  const maxAxis = Math.max(Math.abs(Math.cos(canvasRad)), Math.abs(Math.sin(canvasRad)), 1e-6);
  const maxFitLen = (S * 0.86) / maxAxis;
  const triLen = Math.min(S * lenFrac, maxFitLen);
  const halfW = Math.min(S * 0.42, (S * headWidthFrac) * 0.5);

  ctx.translate(cx, cy);
  ctx.rotate(canvasRad);
  ctx.fillStyle = fgFill;

  ctx.beginPath();
  ctx.moveTo(triLen * 0.52, 0);
  ctx.lineTo(-triLen * 0.48, -halfW);
  ctx.lineTo(-triLen * 0.48, halfW);
  ctx.closePath();
  ctx.fill();
}

/** Štýl 5: Dvojbodka (dva plné kruhy naklonené v osi sklonu, podľa horného radu prílohy) */
function drawDotsGlyph(ctx, cx, cy, S, cell, params, fgFill) {
  const canvasRad = (-cell.angleDeg * Math.PI) / 180;
  const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
  const vFactor = Math.pow(cell.speedNorm, speedCurve);
  const dMode = params.dotsSpeedMode || 'spacing';

  const baseDiam = clamp(Number(params.dotSizePct ?? 22), 8, 40) / 100 * S;
  const baseSpacing = clamp(Number(params.dotSpacingPct ?? 36), 14, 70) / 100 * S;

  let rBack = baseDiam * 0.5;
  let rFront = baseDiam * 0.5;
  let halfSep = baseSpacing * 0.5;

  if (dMode === 'spacing') {
    // Rýchlosť rozťahuje oba body ďalej od seba (pomalé = tesne pri sebe, rýchle = široký rozstup)
    const minSep = Math.max(baseDiam * 1.08, baseSpacing * 0.62);
    const maxSep = Math.min(S * 0.68, Math.max(minSep + 2, baseSpacing * 1.48));
    halfSep = lerp(minSep, maxSep, vFactor) * 0.5;
  } else if (dMode === 'size') {
    const r = lerp(baseDiam * 0.30, baseDiam * 0.68, vFactor);
    rBack = r;
    rFront = r;
  } else if (dMode === 'asymmetric') {
    // Predný bod rastie s rýchlosťou (okamžite čitateľný smer jazdy aj rýchlosť!)
    rBack = baseDiam * 0.36;
    rFront = lerp(baseDiam * 0.36, baseDiam * 0.68, vFactor);
  }

  // Ochrana, aby kruhy nevyliezali z bunky ani pri vodorovnom/zvislom sklone
  const maxCenterOff = Math.max(0, S * 0.45 - Math.max(rBack, rFront));
  halfSep = Math.min(halfSep, maxCenterOff);

  ctx.translate(cx, cy);
  ctx.rotate(canvasRad);
  ctx.fillStyle = fgFill;

  ctx.beginPath();
  ctx.arc(-halfSep, 0, Math.max(0.8, rBack), 0, Math.PI * 2);
  ctx.arc(halfSep, 0, Math.max(0.8, rFront), 0, Math.PI * 2);
  ctx.fill();
}

/** Vráti CSS font stack pre variabilnú typografiu matice */
function resolveMatrixFontStack(params) {
  const preset = params.typoFontPreset || 'inter';
  if (preset === 'custom' && params.typoFontFamily) {
    return `"${params.typoFontFamily}", "Inter", system-ui, sans-serif`;
  }
  if (preset === 'jetbrains') {
    return '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace';
  }
  if (preset === 'space') {
    return '"Space Grotesk", "Inter", system-ui, sans-serif';
  }
  return '"Inter", system-ui, -apple-system, sans-serif';
}

/** Pripraví pole znakov z textového políčka (Unicode-safe) */
function buildTypoCharList(params) {
  let raw = typeof params.typoText === 'string' ? params.typoText : 'ŠTRBINA // ';
  if (!raw.length) raw = 'A';
  if (params.typoPreserveSpaces === false) {
    const stripped = raw.replace(/\s+/g, '');
    raw = stripped.length ? stripped : 'A';
  }
  return Array.from(raw);
}

/** Zvolí reťazec pre konkrétnu bunku `k` (text alebo živé telemetrické číslo) */
function resolveCellTypoString(cell, k, params, charList) {
  const src = params.typoSource || 'text';
  if (src === 'metric-grade') {
    const g = Math.round(cell.grade ?? 0);
    return g > 0 ? `+${g}` : `${g}`;
  }
  if (src === 'metric-speed') {
    return `${Math.round(cell.speed ?? 0)}`;
  }
  if (src === 'metric-ele') {
    return `${Math.round(cell.ele ?? 0)}`;
  }
  if (!charList || charList.length === 0) return '';
  return charList[k % charList.length];
}

/** Štýl 6: Typografia — Znak / číslo s variabilnou hrúbkou (wght) a náklonom podľa sklonu */
function drawTypoGlyph(ctx, cx, cy, S, cell, k, params, fgFill, fontStack, charList, capOffsetCache) {
  const txt = resolveCellTypoString(cell, k, params, charList);
  if (!txt || txt === ' ' || txt === '\t' || txt === '\n') return;

  const sizePct = clamp(Number(params.typoSizePct ?? 88), 20, 300) / 100;
  // Viacznakové telemetrické čísla (napr. "352") opticky prispôsobíme, aby sa pekne zmestili do bunky
  const lenScale = txt.length <= 1 ? 1.0 : (txt.length === 2 ? 0.66 : (txt.length === 3 ? 0.48 : 0.38));
  const fontPx = Math.max(4, S * sizePct * lenScale);

  // Variabilná hrúbka písma (wght 100..900)
  const wMode = params.typoWeightMode || 'speed';
  const speedCurve = clamp(Number(params.speedCurve ?? 1.0), 0.35, 3.0);
  let weight;
  if (wMode === 'fixed') {
    weight = clamp(Number(params.typoWeightFixed ?? 600), 100, 900);
  } else {
    const wMin = clamp(Number(params.typoWeightMin ?? 150), 100, 900);
    const wMax = clamp(Number(params.typoWeightMax ?? 900), 100, 900);
    const normVal = wMode === 'grade'
      ? clamp(Math.abs(cell.angleDeg) / 90, 0, 1)
      : Math.pow(cell.speedNorm, speedCurve);
    // Kvantizácia po 10 jednotkách wght zrýchli kešovanie glyfov v prehliadači pri 60fps animácii
    weight = Math.round(lerp(wMin, wMax, normVal) / 10) * 10;
  }
  weight = clamp(weight, 100, 900);

  // Náklon podľa sklonu GPX (rovnaký uhol ako šípka): rotácia alebo typografické skosenie (slant)
  const tiltMode = params.typoTiltMode || 'rotate';
  const maxTilt = clamp(Number(params.typoMaxTilt ?? 45), 0, 90);
  const slopeFrac = clamp(cell.angleDeg / 90, -1, 1);

  ctx.translate(cx, cy);
  if (tiltMode === 'rotate' && maxTilt > 0.2) {
    const rotRad = (-slopeFrac * maxTilt * Math.PI) / 180;
    ctx.rotate(rotRad);
  } else if (tiltMode === 'slant' && maxTilt > 0.2) {
    const slantDeg = clamp(slopeFrac * Math.min(55, maxTilt), -55, 55);
    const shearX = -Math.tan((slantDeg * Math.PI) / 180);
    ctx.transform(1, 0, shearX, 1, 0, 0);
  }

  ctx.font = `${weight} ${fontPx.toFixed(1)}px ${fontStack}`;
  ctx.fillStyle = fgFill;
  ctx.textAlign = 'center';

  // Optické vycentrovanie na výšku verzálky 'H' (stabilná vodorovná os bez poskakovania písmen)
  const capKey = `${weight}_${Math.round(fontPx)}`;
  let capOffset = capOffsetCache.get(capKey);
  if (capOffset === undefined) {
    const m = ctx.measureText('H');
    if (typeof m.actualBoundingBoxAscent === 'number' && m.actualBoundingBoxAscent > 0) {
      capOffset = (m.actualBoundingBoxAscent - (m.actualBoundingBoxDescent || 0)) * 0.5;
    } else {
      capOffset = null;
    }
    capOffsetCache.set(capKey, capOffset);
  }

  if (capOffset !== null) {
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(txt, 0, capOffset);
  } else {
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, 0, 0);
  }
}

/**
 * Hlavná 2-priechodová vykresľovacia funkcia vrstvy Štvorčeková matica
 * (1. priechod: pozadia štvorčekov s `bgOpacity`; 2. priechod: grafika / typografia s clip/overflow).
 */
export function drawMatrixLayerToCtx(ctx, W, H, trackOrPoints, layer, showFooter = false) {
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

  const meta = buildMatrixTelemetryCells(trackOrPoints, totalCells, params);
  if (meta.cells.length === 0) {
    return {
      cols, rows, totalCells, metersPerCell: 0, minGrade: 0, maxGrade: 0,
      winStartM: 0, winEndM: 0, rangeStartM: 0, rangeEndM: 0
    };
  }

  const windowPct = clamp(Number(params.windowPct ?? 100), 4, 100);
  const stops = resolvePaletteStops(params);
  const enabledStops = params.enabledStops || [true, true, true, true];
  const activeStopCount = Math.max(1, enabledStops.filter(Boolean).length);
  const cellColorsT = buildCellColorValues(meta.cells, {
    metric: params.colorMetric || 'grade',
    invert: !!params.invertColor,
    grouping: params.colorGrouping ?? 0,
    binMode: params.colorBinMode || 'linear',
    groups: params.colorGroups ?? 0,
    smoothness: params.colorSmoothness ?? 100
  }, activeStopCount, meta.globalCdf, windowPct);

  const fgMode = params.arrowColorMode || 'auto-contrast';
  const useFgTelemetry = fgMode === 'telemetry';
  let fgStops = null, fgEnabledStops = null, fgColorsT = null;
  if (useFgTelemetry) {
    fgStops = resolveFgPaletteStops(params);
    fgEnabledStops = params.fgEnabledStops || [true, true, true, true];
    const activeFgCount = Math.max(1, fgEnabledStops.filter(Boolean).length);
    fgColorsT = buildCellColorValues(meta.cells, {
      metric: params.fgColorMetric || 'speed',
      invert: !!params.fgInvertColor,
      grouping: params.fgColorGrouping ?? 0,
      binMode: params.fgColorBinMode || 'linear',
      groups: params.fgColorGroups ?? 0,
      smoothness: params.fgColorSmoothness ?? 100
    }, activeFgCount, meta.globalCdf, windowPct);
  }

  const readOrder = params.readOrder || 'ltr-rows';
  const cellStyle = params.cellStyle || 'arrow';
  const isTypo = cellStyle === 'typo';
  const allowOverflow = isTypo && (params.typoOverflow === 'overflow');
  const customFgRgb = hexToRgb(params.arrowColor || '#16171a');

  const op = clamp((layer.opacity ?? 100) / 100, 0, 1);
  const bgOp = clamp((params.bgOpacity ?? 100) / 100, 0, 1);
  const blend = layer.blendMode || 'source-over';
  const charBlend = (isTypo && params.typoCharBlend && params.typoCharBlend !== 'source-over')
    ? params.typoCharBlend
    : blend;

  // Predpočet geometrie a farieb všetkých buniek pre 2-priechodový render (podpora overflow cez mriežku!)
  const items = new Array(totalCells);
  for (let k = 0; k < totalCells; k++) {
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

    const x0 = Math.round(originX + col * cellSize);
    const x1 = Math.round(originX + (col + 1) * cellSize);
    const y0 = Math.round(originY + row * cellSize);
    const y1 = Math.round(originY + (row + 1) * cellSize);
    const cw = Math.max(1, x1 - x0);
    const ch = Math.max(1, y1 - y0);

    const tCol = cellColorsT[k];
    const bgRgb = sampleColorStops(stops, enabledStops, tCol, false);
    const bgR = Math.round(bgRgb[0]);
    const bgG = Math.round(bgRgb[1]);
    const bgB = Math.round(bgRgb[2]);

    let fgRgb;
    if (useFgTelemetry) {
      fgRgb = sampleColorStops(fgStops, fgEnabledStops, fgColorsT[k], false);
    } else {
      fgRgb = resolveForegroundRgb([bgR, bgG, bgB], fgMode, customFgRgb, stops, enabledStops, tCol);
    }

    items[k] = {
      x0, y0, cw, ch,
      cx: x0 + cw * 0.5,
      cy: y0 + ch * 0.5,
      S: Math.min(cw, ch),
      bgFill: `rgb(${bgR},${bgG},${bgB})`,
      fgFill: `rgb(${Math.round(fgRgb[0])},${Math.round(fgRgb[1])},${Math.round(fgRgb[2])})`
    };
  }

  ctx.save();

  // PRIECHOD 1: Pozadia všetkých štvorčekov (voliteľné krytie `bgOpacity` 0–100 %)
  if (bgOp > 0.002) {
    ctx.globalAlpha = op * bgOp;
    ctx.globalCompositeOperation = blend;
    for (let k = 0; k < totalCells; k++) {
      const it = items[k];
      ctx.fillStyle = it.bgFill;
      ctx.fillRect(it.x0, it.y0, it.cw, it.ch);
    }
  }

  // PRIECHOD 2: Samotná grafika / typografia (pri `typoOverflow === 'overflow'` preteká cez celú mriežku!)
  const fontStack = isTypo ? resolveMatrixFontStack(params) : '';
  const charList = isTypo ? buildTypoCharList(params) : null;
  const capOffsetCache = isTypo ? new Map() : null;

  ctx.globalAlpha = op;
  ctx.globalCompositeOperation = charBlend;

  for (let k = 0; k < totalCells; k++) {
    const it = items[k];
    const cell = meta.cells[k];

    ctx.save();
    if (!allowOverflow) {
      ctx.beginPath();
      ctx.rect(it.x0, it.y0, it.cw, it.ch);
      ctx.clip();
    }

    if (isTypo) {
      drawTypoGlyph(ctx, it.cx, it.cy, it.S, cell, k, params, it.fgFill, fontStack, charList, capOffsetCache);
    } else if (cellStyle === 'horizon') {
      drawHorizonGlyph(ctx, it.cx, it.cy, it.S, cell, params, it.fgFill);
    } else if (cellStyle === 'corner-wedge') {
      drawCornerWedgeGlyph(ctx, it.x0, it.y0, it.cw, it.ch, cell, params, it.fgFill);
    } else if (cellStyle === 'dart') {
      drawDartGlyph(ctx, it.cx, it.cy, it.S, cell, params, it.fgFill);
    } else if (cellStyle === 'dots') {
      drawDotsGlyph(ctx, it.cx, it.cy, it.S, cell, params, it.fgFill);
    } else {
      drawArrowGlyph(ctx, it.cx, it.cy, it.S, cell, params, it.fgFill);
    }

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
    maxSpeed: meta.maxSpeed,
    winStartM: meta.winStartM,
    winEndM: meta.winEndM,
    rangeStartM: meta.rangeStartM,
    rangeEndM: meta.rangeEndM
  };
}

/** Synchrónny render na samostatné plátno (podporuje reuseCanvas pre 60fps animáciu bez alokácie pamäte!) */
export function renderMatrixLayerToCanvas(layer, trackOrPoints, W, H, showFooter = false, reuseCanvas = null) {
  const outCanvas = reuseCanvas || document.createElement('canvas');
  if (outCanvas.width !== W || outCanvas.height !== H) {
    outCanvas.width = W;
    outCanvas.height = H;
  }
  const ctx = outCanvas.getContext('2d');
  ctx.clearRect(0, 0, W, H);
  const cleanLayer = { ...layer, opacity: 100, blendMode: 'source-over' };
  const meta = drawMatrixLayerToCtx(ctx, W, H, trackOrPoints, cleanLayer, showFooter);
  return { canvas: outCanvas, ...meta };
}

export const matrixLayerPlugin = {
  id: 'matrix',
  name: 'Štvorčeková matica (Šípky & Horizont)',
  description: 'Bezškárová mriežka štvorčekov — variabilné šípky, stredový horizont, klin z rohu & animácia',
  order: 35,
  params: [],
  renderToCanvas: renderMatrixLayerToCanvas
};

export function register(registry) {
  registry.registerLayerType(matrixLayerPlugin);
}
