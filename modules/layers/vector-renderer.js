/* ==========================================================================
 * ŠTRBINA // GPX v2.12 — Vektorová stopa: Morseovka rýchlosti & Nonius s kótami
 *
 * 1. Kontinuita linky riadená rýchlosťou (bez pridania novej farby):
 *    - 'solid'       : klasická spojitá vektorová čiara
 *    - 'speed-morse' : vysoká rýchlosť trhá čiaru na riedke dlhé segmenty až do
 *                      stratenia; brzdenie pred vracačkou ju spája do ostrej plnej linky
 *    - 'speed-grain' : tenká zrnitá čiara — pri brzdení husté nalepené body,
 *                      pri vysokej rýchlosti riedky prachový rad
 *    - 'none'        : skrytá linka (umožňuje zobraziť čisto len časový nonius)
 *
 * 2. Nonius (stupnica času) + mikroskopické typografické kóty (JetBrains Mono):
 *    - Kolmé rysky každých N sekúnd (predvolene 1.0 s) podľa reálneho GPX času.
 *    - Pri hlavných ryskách voliteľné kóty času (MM:SS), kilometrov (0.00 km),
 *      rýchlosti (km/h) alebo výšky (m) s 2D ochranou proti prekryvu v zákrutách.
 * ========================================================================== */

import { clamp, lerp, catmullRom, wrapAngleDiff, hash2D } from '../../core/utils.js?v=2.13';

export function getDefaultVectorParams() {
  return {
    trackId: null,
    lineWidth: 1.5,
    colorMode: 'auto',             // 'auto' | 'custom'
    color: '#18181b',
    showMarkers: true,

    // 1. Trhanie linky rýchlosťou (Morseovka brzdenia a akcelerácie)
    lineStyle: 'solid',            // 'solid' | 'speed-morse' | 'speed-grain' | 'none'
    tearStrength: 78,              // 0..100 (% miery roztrhania pri vysokej rýchlosti)
    segmentScale: 100,             // 35..250 (% základnej dĺžky segmentov a medzier)
    brakeSolidify: 75,             // 0..100 (% zosilnenia plnosti v brzdných zónach Δv)
    vanishAtMax: 65,               // 0..100 (% zoslabenia/miznutia linky pri max. rýchlosti)

    // 2. Nonius — mikroskopická stupnica času
    vernierEnabled: false,
    vernierInterval: 1.0,          // 0.5..10.0 s (predvolene každú 1 sekundu)
    vernierLength: 4.5,            // 1.5..24 ref px
    vernierWidth: 0.65,            // 0.25..2.5 ref px
    vernierSide: 'both',           // 'both' | 'left' | 'right' | 'outside'
    vernierMajorEvery: 5,          // 0 (vypnuté) | 5 | 10 (predĺžená hlavná ryska)
    vernierOpacity: 90,            // 10..100 (% relatívneho krytia rysiek)

    // 3. Mikroskopické typografické kóty pri hlavných ryskách (JetBrains Mono)
    vernierLabelMode: 'none',      // 'none' | 'time' | 'distance' | 'speed' | 'ele'
    vernierLabelEvery: 2,          // každá N-tá hlavná ryska (1, 2, 3, 6, 12)
    vernierLabelSize: 6.5,         // 4.5..14 ref px
    vernierLabelOffset: 4.5,       // 1.5..22 ref px (odstup od konca rysky)
    vernierLabelOrient: 'upright', // 'upright' | 'along-tick' | 'tangent'
    vernierLabelMinGap: 26,        // 0..80 ref px (ochrana proti prekryvu kót v zákrutách)
    vernierLabelUnits: true,       // zobrazovať jednotky (km, km/h, m)
    vernierFontFamily: '',         // prázdne = JetBrains Mono; inak registrovaná FontFace rodina
    vernierFontName: '',           // názov nahraného súboru fontu (.ttf / .otf / .woff2)
    vernierFontDataUrl: ''         // DataURL fontu pre JSON v4 zálohy a B1 export
  };
}

/** Robustná percentilová normalizácia rýchlosti [p5..p95] pre výraznú čitateľnosť morseovky */
function computeSpeedProfile(points) {
  const n = points.length;
  const speeds = new Array(n);
  for (let i = 0; i < n; i++) speeds[i] = points[i].speed ?? 0;
  const sorted = speeds.slice().sort((a, b) => a - b);
  const sLo = sorted[Math.floor((n - 1) * 0.05)] ?? 0;
  const sHi = Math.max(sLo + 1.0, sorted[Math.floor((n - 1) * 0.95)] ?? (sLo + 10));
  const invSpan = 1 / (sHi - sLo);

  const normSpd = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    normSpd[i] = clamp((speeds[i] - sLo) * invSpan, 0, 1);
  }
  return normSpd;
}

function computeEffectiveSpeed(sNorm, decelNorm, curvNorm, brakeSolidify) {
  const brakePull = brakeSolidify * (decelNorm * 0.55 + curvNorm * 0.22);
  return clamp(Math.pow(sNorm, 1.08) - brakePull, 0, 1);
}

/** 1A. Morseovka brzdenia a akcelerácie ('speed-morse') */
function drawSpeedMorseLine(ctx, points, normSpd, p, unit, baseAlpha, baseWidth) {
  const tear = clamp((p.tearStrength ?? 78) / 100, 0, 1);
  const segScale = clamp((p.segmentScale ?? 100) / 100, 0.35, 2.5);
  const brakeSolidify = clamp((p.brakeSolidify ?? 75) / 100, 0, 1);
  const vanish = clamp((p.vanishAtMax ?? 65) / 100, 0, 1);

  const solidThresh = lerp(0.45, 0.16, tear);
  const invUnit = 1 / Math.max(1e-6, unit);

  let inDash = true;
  let remRef = 8 * segScale;

  ctx.lineCap = 'butt';
  ctx.lineJoin = 'round';

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segPx = Math.hypot(b.cx - a.cx, b.cy - a.cy);
    if (segPx < 0.05) continue;

    const segRef = segPx * invUnit;
    const sAvg = (normSpd[i - 1] + normSpd[i]) * 0.5;
    const dAvg = ((a.nDecel ?? 0) + (b.nDecel ?? 0)) * 0.5;
    const cAvg = ((a.nCurv ?? 0) + (b.nCurv ?? 0)) * 0.5;
    const vEff = computeEffectiveSpeed(sAvg, dAvg, cAvg, brakeSolidify);

    const fastRatio = vEff <= solidThresh ? 0 : clamp((vEff - solidThresh) / Math.max(0.05, 1 - solidThresh), 0, 1);
    const alphaMul = 1 - Math.pow(fastRatio, 1.45) * vanish * 0.94;
    if (alphaMul < 0.02) {
      inDash = false;
      remRef = 4 * segScale;
      continue;
    }

    const widthMul = lerp(1.18, Math.max(0.42, 1 - tear * 0.5), fastRatio);
    ctx.globalAlpha = baseAlpha * alphaMul;
    ctx.lineWidth = Math.max(0.5 * unit, baseWidth * widthMul);

    if (fastRatio <= 0.005 || tear <= 0.01) {
      ctx.beginPath();
      ctx.moveTo(a.cx, a.cy);
      ctx.lineTo(b.cx, b.cy);
      ctx.stroke();
      inDash = true;
      remRef = 4 * segScale;
      continue;
    }

    const dashLenRef = lerp(5.5, 19.0, Math.pow(fastRatio, 0.9)) * segScale;
    const gapLenRef = lerp(2.2, 58.0 * (0.45 + tear * 0.85), Math.pow(fastRatio, 1.55)) * segScale;

    let posRef = 0;
    while (posRef < segRef - 1e-5) {
      const stepRef = Math.min(segRef - posRef, remRef);
      if (inDash && stepRef > 0.05) {
        const f0 = posRef / segRef;
        const f1 = (posRef + stepRef) / segRef;
        ctx.beginPath();
        ctx.moveTo(lerp(a.cx, b.cx, f0), lerp(a.cy, b.cy, f0));
        ctx.lineTo(lerp(a.cx, b.cx, f1), lerp(a.cy, b.cy, f1));
        ctx.stroke();
      }
      posRef += stepRef;
      remRef -= stepRef;
      if (remRef <= 1e-4) {
        inDash = !inDash;
        remRef = inDash ? dashLenRef : gapLenRef;
      }
    }
  }
}

/** 1B. Zrnitá linka riadená rýchlosťou ('speed-grain') */
function drawSpeedGrainLine(ctx, points, normSpd, p, unit, baseAlpha, baseWidth, strokeCol) {
  const tear = clamp((p.tearStrength ?? 78) / 100, 0, 1);
  const segScale = clamp((p.segmentScale ?? 100) / 100, 0.35, 2.5);
  const brakeSolidify = clamp((p.brakeSolidify ?? 75) / 100, 0, 1);
  const vanish = clamp((p.vanishAtMax ?? 65) / 100, 0, 1);
  const invUnit = 1 / Math.max(1e-6, unit);

  ctx.fillStyle = strokeCol;

  let accumRef = 0;
  let grainIdx = 0;
  const minStepRef = Math.max(0.55, baseWidth * invUnit * 0.45);
  const maxStepRef = lerp(3.0, 18.0, tear) * segScale;

  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const segPx = Math.hypot(b.cx - a.cx, b.cy - a.cy);
    if (segPx < 0.05) continue;

    const segRef = segPx * invUnit;
    let posRef = accumRef;

    while (posRef <= segRef) {
      const f = clamp(posRef / segRef, 0, 1);
      const sNorm = lerp(normSpd[i - 1], normSpd[i], f);
      const dNorm = lerp(a.nDecel ?? 0, b.nDecel ?? 0, f);
      const cNorm = lerp(a.nCurv ?? 0, b.nCurv ?? 0, f);
      const vEff = computeEffectiveSpeed(sNorm, dNorm, cNorm, brakeSolidify);

      const localStep = lerp(minStepRef, maxStepRef, Math.pow(vEff, 1.65));
      const h = hash2D(grainIdx * 3 + 7, i * 11 + 13);
      const keepProb = lerp(1.0, Math.max(0.06, 1 - tear * 0.72), Math.pow(vEff, 1.35));

      if (h <= keepProb) {
        const px = lerp(a.cx, b.cx, f);
        const py = lerp(a.cy, b.cy, f);
        const jx = (hash2D(grainIdx + 31, i) - 0.5) * baseWidth * 0.42;
        const jy = (hash2D(grainIdx + 59, i) - 0.5) * baseWidth * 0.42;
        const r = Math.max(0.45 * unit, baseWidth * 0.5 * lerp(1.08, 0.58, vEff) * (0.78 + h * 0.42));
        const aMul = 1 - Math.pow(vEff, 1.5) * vanish * 0.88;

        if (aMul > 0.03) {
          ctx.globalAlpha = baseAlpha * aMul;
          ctx.beginPath();
          ctx.arc(px + jx, py + jy, r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      posRef += localStep;
      grainIdx += 1;
    }

    accumRef = posRef - segRef;
  }
}

/** Formátovanie mikroskopickej kóty v štýle technickej tabuľkovej typografie */
function formatVernierLabel(mode, timeSec, relDistM, speedKmh, eleM, showUnits) {
  if (mode === 'time') {
    const total = Math.max(0, Math.round(timeSec));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const mm = String(mins).padStart(2, '0');
    const ss = String(secs).padStart(2, '0');
    return hrs > 0 ? `${hrs}:${mm}:${ss}` : `${mm}:${ss}`;
  }
  if (mode === 'distance') {
    const km = Math.max(0, relDistM / 1000);
    const num = km < 10 ? km.toFixed(2) : km.toFixed(1);
    return showUnits ? `${num} km` : num;
  }
  if (mode === 'speed') {
    const s = Math.max(0, Math.round(speedKmh));
    return showUnits ? `${s} km/h` : String(s);
  }
  if (mode === 'ele') {
    const e = Math.round(eleM);
    return showUnits ? `${e} m` : String(e);
  }
  return '';
}

/**
 * 2. Nonius — mikroskopická časová stupnica + typografické kóty (JetBrains Mono)
 */
function drawVernierTimeScale(ctx, points, p, unit, baseAlpha, strokeCol) {
  const intervalSec = clamp(Number(p.vernierInterval ?? 1.0), 0.25, 30);
  const tickLenPx = clamp(Number(p.vernierLength ?? 4.5), 1.0, 32) * unit;
  const tickWidthPx = Math.max(0.35 * unit, clamp(Number(p.vernierWidth ?? 0.65), 0.2, 4.0) * unit);
  const sideMode = p.vernierSide || 'both';
  const majorEvery = Math.round(clamp(Number(p.vernierMajorEvery ?? 5), 0, 30));
  const vOpacity = clamp((p.vernierOpacity ?? 90) / 100, 0.05, 1.0);

  // Parametre mikroskopických kót
  const labelMode = p.vernierLabelMode || 'none';
  const showLabels = labelMode !== 'none';
  const labelEveryMajor = Math.max(1, Math.round(Number(p.vernierLabelEvery ?? 2)));
  const labelTickStride = (majorEvery >= 2 ? majorEvery : 5) * labelEveryMajor;
  const labelFontPx = Math.max(3.5 * unit, clamp(Number(p.vernierLabelSize ?? 6.5), 4.0, 18) * unit);
  const labelOffPx = clamp(Number(p.vernierLabelOffset ?? 4.5), 1.0, 32) * unit;
  const labelOrient = p.vernierLabelOrient || 'upright';
  const minGapPx = clamp(Number(p.vernierLabelMinGap ?? 26), 0, 120) * unit;
  const minGapSq = minGapPx * minGapPx;
  const showUnits = p.vernierLabelUnits !== false;

  const n = points.length;
  const startDistM = points[0]?.distM ?? 0;

  let signedCurv = null;
  if (sideMode === 'outside') {
    signedCurv = new Float32Array(n);
    const win = Math.max(2, Math.min(6, Math.round(n * 0.01)));
    for (let i = 0; i < n; i++) {
      const a0 = points[Math.max(0, i - win)].ang;
      const a1 = points[Math.min(n - 1, i + win)].ang;
      signedCurv[i] = wrapAngleDiff(a1 - a0);
    }
  }

  let hasRealTime = false;
  for (let i = 1; i < n; i++) {
    if (points[i].time !== null && points[i - 1].time !== null && points[i].time > points[i - 1].time) {
      hasRealTime = true;
      break;
    }
  }

  ctx.save();
  ctx.strokeStyle = strokeCol;
  ctx.fillStyle = strokeCol;
  ctx.lineCap = 'butt';

  const minorPath = new Path2D();
  const majorPath = new Path2D();
  const labelCandidates = [];

  let elapsedSec = 0;
  let tickIndex = 0;
  let nextTickSec = 0;
  const MAX_TICKS = 18000;

  for (let i = 1; i < n && tickIndex < MAX_TICKS; i++) {
    const a = points[i - 1];
    const b = points[i];
    const p0 = points[Math.max(0, i - 2)];
    const p3 = points[Math.min(n - 1, i + 1)];

    const distM = Math.max(0, (b.distM ?? 0) - (a.distM ?? 0));
    const avgSpdMs = Math.max(0.8, (((a.speed ?? 18) + (b.speed ?? 18)) * 0.5) / 3.6);

    let dtSec;
    if (hasRealTime && a.time !== null && b.time !== null && b.time > a.time) {
      const rawDt = (b.time - a.time) / 1000;
      dtSec = (rawDt > 15 && distM < 4) ? (distM / avgSpdMs) : Math.min(rawDt, 45);
    } else {
      dtSec = distM / avgSpdMs;
    }
    if (dtSec <= 1e-6) continue;

    const segStartSec = elapsedSec;
    const segEndSec = elapsedSec + dtSec;

    while (nextTickSec <= segEndSec + 1e-6 && tickIndex < MAX_TICKS) {
      const f = clamp((nextTickSec - segStartSec) / dtSec, 0, 1);

      const px = catmullRom(p0.cx, a.cx, b.cx, p3.cx, f);
      const py = catmullRom(p0.cy, a.cy, b.cy, p3.cy, f);
      const ang = catmullRom(p0.ang, a.ang, b.ang, p3.ang, f);

      const nx = -Math.sin(ang);
      const ny = Math.cos(ang);

      const isMajor = (majorEvery >= 2 && tickIndex % majorEvery === 0);
      const len = isMajor ? tickLenPx * 1.75 : tickLenPx;

      let x0, y0, x1, y1, outX, outY;
      if (sideMode === 'both') {
        const half = len * 0.5;
        x0 = px - nx * half; y0 = py - ny * half;
        x1 = px + nx * half; y1 = py + ny * half;
        outX = nx; outY = ny;
      } else if (sideMode === 'left') {
        x0 = px; y0 = py;
        x1 = px + nx * len; y1 = py + ny * len;
        outX = nx; outY = ny;
      } else if (sideMode === 'right') {
        x0 = px; y0 = py;
        x1 = px - nx * len; y1 = py - ny * len;
        outX = -nx; outY = -ny;
      } else {
        const sc = lerp(signedCurv[i - 1], signedCurv[i], f);
        const dir = sc >= 0 ? -1 : 1;
        x0 = px; y0 = py;
        x1 = px + nx * (dir * len); y1 = py + ny * (dir * len);
        outX = nx * dir; outY = ny * dir;
      }

      const targetPath = isMajor ? majorPath : minorPath;
      targetPath.moveTo(x0, y0);
      targetPath.lineTo(x1, y1);

      // Zber kandidáta na mikroskopickú kótu pri hlavnej ryske
      if (showLabels && tickIndex % labelTickStride === 0) {
        const curDistM = lerp(a.distM ?? startDistM, b.distM ?? startDistM, f);
        const curSpeed = lerp(a.speed ?? 0, b.speed ?? 0, f);
        const curEle = lerp(a.eleSmooth ?? a.ele ?? 0, b.eleSmooth ?? b.ele ?? 0, f);
        const text = formatVernierLabel(labelMode, nextTickSec, curDistM - startDistM, curSpeed, curEle, showUnits);
        if (text) {
          labelCandidates.push({
            tipX: x1,
            tipY: y1,
            outX,
            outY,
            ang,
            text
          });
        }
      }

      tickIndex += 1;
      nextTickSec = tickIndex * intervalSec;
    }

    elapsedSec = segEndSec;
  }

  // 1. Vykreslenie rysiek noniusu (1–2 GPU draw calls)
  ctx.globalAlpha = baseAlpha * vOpacity * 0.85;
  ctx.lineWidth = tickWidthPx;
  ctx.stroke(minorPath);

  if (majorEvery >= 2) {
    ctx.globalAlpha = clamp(baseAlpha * vOpacity * 1.15, 0, 1);
    ctx.lineWidth = tickWidthPx * 1.3;
    ctx.stroke(majorPath);
  }

  // 2. Vykreslenie mikroskopických typografických kót (JetBrains Mono) s 2D ochranou proti kolízii
  if (showLabels && labelCandidates.length > 0) {
    ctx.globalAlpha = clamp(baseAlpha * vOpacity * 1.18, 0, 1);
    const fontStack = p.vernierFontFamily
      ? `"${p.vernierFontFamily}", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`
      : `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.font = `500 ${labelFontPx.toFixed(1)}px ${fontStack}`;
    ctx.textBaseline = 'middle';
    if ('letterSpacing' in ctx) {
      ctx.letterSpacing = `${(0.04 * labelFontPx).toFixed(2)}px`;
    }

    const placed = [];

    for (let k = 0; k < labelCandidates.length; k++) {
      const c = labelCandidates[k];
      let lx = c.tipX + c.outX * labelOffPx;
      let ly = c.tipY + c.outY * labelOffPx;

      // 2D kontrola rozstupu proti hromadeniu kót v ostrých vracačkách a križovaniach
      if (minGapSq > 1) {
        let collides = false;
        for (let m = placed.length - 1; m >= 0; m--) {
          const dx = lx - placed[m].x;
          const dy = ly - placed[m].y;
          if (dx * dx + dy * dy < minGapSq) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
      }

      placed.push({ x: lx, y: ly });

      if (labelOrient === 'upright') {
        if (Math.abs(c.outX) < 0.28) {
          ctx.textAlign = 'center';
          ly += c.outY * (labelFontPx * 0.42);
        } else {
          ctx.textAlign = c.outX >= 0 ? 'left' : 'right';
        }
        ctx.fillText(c.text, lx, ly);
      } else if (labelOrient === 'along-tick') {
        let rot = Math.atan2(c.outY, c.outX);
        let align = 'left';
        if (rot > Math.PI * 0.5 || rot <= -Math.PI * 0.5) {
          rot += Math.PI;
          align = 'right';
        }
        ctx.save();
        ctx.translate(lx, ly);
        ctx.rotate(rot);
        ctx.textAlign = align;
        ctx.fillText(c.text, 0, 0);
        ctx.restore();
      } else {
        // 'tangent': pozdĺž osi trasy, vždy otočené čitateľne (nikdy hore nohami)
        let rot = Math.atan2(Math.sin(c.ang), Math.cos(c.ang));
        if (rot > Math.PI * 0.5) rot -= Math.PI;
        else if (rot <= -Math.PI * 0.5) rot += Math.PI;
        ctx.save();
        ctx.translate(lx + c.outX * (labelFontPx * 0.35), ly + c.outY * (labelFontPx * 0.35));
        ctx.rotate(rot);
        ctx.textAlign = 'center';
        ctx.fillText(c.text, 0, 0);
        ctx.restore();
      }
    }
  }

  ctx.restore();
}

/**
 * Hlavná vykresľovacia funkcia vrstvy Vektorová stopa (náhľad aj ostrý ISO B1 300 DPI).
 */
export function renderVectorLayerToCtx(ctx, W, H, points, layer, darkBg) {
  if (!points || points.length < 2) return;
  const p = { ...getDefaultVectorParams(), ...(layer.params || {}) };
  const unit = Math.min(W, H) / 848;
  const baseAlpha = clamp((layer.opacity ?? 22) / 100, 0, 1);
  if (baseAlpha <= 0.002) return;

  const strokeCol = p.colorMode === 'custom'
    ? (p.color || '#18181b')
    : (darkBg ? 'rgba(244,246,250,0.92)' : 'rgba(18,20,24,0.90)');
  const baseWidth = Math.max(0.5 * unit, (p.lineWidth ?? 1.5) * unit);

  ctx.save();
  ctx.globalCompositeOperation = layer.blendMode || 'source-over';
  ctx.strokeStyle = strokeCol;
  ctx.fillStyle = strokeCol;

  const style = p.lineStyle || 'solid';
  if (style === 'solid') {
    ctx.globalAlpha = baseAlpha;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = baseWidth;
    ctx.beginPath();
    ctx.moveTo(points[0].cx, points[0].cy);
    for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].cx, points[i].cy);
    ctx.stroke();
  } else if (style === 'speed-morse') {
    const normSpd = computeSpeedProfile(points);
    drawSpeedMorseLine(ctx, points, normSpd, p, unit, baseAlpha, baseWidth);
  } else if (style === 'speed-grain') {
    const normSpd = computeSpeedProfile(points);
    drawSpeedGrainLine(ctx, points, normSpd, p, unit, baseAlpha, baseWidth, strokeCol);
  }

  if (p.vernierEnabled) {
    drawVernierTimeScale(ctx, points, p, unit, baseAlpha, strokeCol);
  }

  if (p.showMarkers !== false) {
    ctx.globalAlpha = baseAlpha;
    ctx.lineWidth = Math.max(1, 1.3 * unit);
    const p0 = points[0];
    const p1 = points[points.length - 1];
    ctx.fillStyle = strokeCol;
    ctx.beginPath(); ctx.arc(p0.cx, p0.cy, 3.2 * unit, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(p1.cx, p1.cy, 4.2 * unit, 0, Math.PI * 2); ctx.stroke();
  }

  ctx.restore();
}
