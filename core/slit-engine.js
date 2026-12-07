/* ==========================================================================
 * ŠTRBINA // GPX v2 — Fyzikálne jadro štrbiny (Zamknutá fyzika v1 + pluginy)
 * ========================================================================== */

import { clamp, lerp } from './utils.js?v=2.10.1';
import { resolveBladeGeometry, getScannerMaxCursor, getScannerBladeSamples } from './slit-geometry.js';

export function computeModulatedRetention(cfg, normMetric, hasHr = true) {
  const base = (cfg.retention ?? 84) / 100;
  const depth = (cfg.modMetric === 'manual' || (cfg.modMetric === 'hr' && !hasHr)) ? 0 : (cfg.modDepth ?? 65) / 100;
  const modVal = clamp(lerp(base, base * (0.2 + normMetric * 1.15), depth), 0.05, 0.996);
  const perPx = 0.84 + Math.pow(modVal, 0.65) * 0.157;
  return { perPx, pct: Math.round(modVal * 100) };
}

export function splatPixelToSim(paintR, paintG, paintB, paintA, idx, r, g, b, a) {
  if (a < 0.008) return;
  const oldA = paintA[idx];
  const inv = 1 - a;
  const outA = a + oldA * inv;
  if (outA > 0.001) {
    paintR[idx] = (r * a + paintR[idx] * oldA * inv) / outA;
    paintG[idx] = (g * a + paintG[idx] * oldA * inv) / outA;
    paintB[idx] = (b * a + paintB[idx] * oldA * inv) / outA;
    paintA[idx] = outA > 1 ? 1 : outA;
  }
}

export function splatBgPixel(bgPixels, pIdx, r, g, b, a) {
  if (a < 0.008) return;
  const j = pIdx * 4;
  const oldA = bgPixels[j + 3] / 255;
  const inv = 1 - a;
  const outA = a + oldA * inv;
  if (outA > 0.001) {
    const wOld = oldA * inv;
    bgPixels[j]     = (r * a + bgPixels[j]     * wOld) / outA;
    bgPixels[j + 1] = (g * a + bgPixels[j + 1] * wOld) / outA;
    bgPixels[j + 2] = (b * a + bgPixels[j + 2] * wOld) / outA;
    bgPixels[j + 3] = outA >= 1 ? 255 : (outA * 255);
  }
}

export function initBladeBuffers(sim, scanner) {
  const samples = getScannerBladeSamples(sim, scanner);
  sim.bladeSamples = samples;
  sim.bladeR = new Float32Array(samples);
  sim.bladeG = new Float32Array(samples);
  sim.bladeB = new Float32Array(samples);
  sim.bladeA = new Float32Array(samples);
  sim.bladeTempR = new Float32Array(samples);
  sim.bladeTempG = new Float32Array(samples);
  sim.bladeTempB = new Float32Array(samples);
  sim.bladeTempA = new Float32Array(samples);
  sim.bgBladeR = new Float32Array(samples);
  sim.bgBladeG = new Float32Array(samples);
  sim.bgBladeB = new Float32Array(samples);
  sim.bgBladeA = new Float32Array(samples);

  sim.bladeBristle = new Float32Array(samples);
  const invS = 1 / sim.scaleF;
  for (let k = 0; k < samples; k++) {
    const pos = k * invS;
    const v = 0.5 + 0.25 * Math.sin(pos * 0.43) + 0.15 * Math.sin(pos * 1.37 + 1.1) + 0.1 * Math.cos(pos * 3.11);
    sim.bladeBristle[k] = clamp(v, 0.05, 1.0);
  }
  sim.bladeEdgeMask = new Float32Array(samples);
  updateBladeEdgeMask(sim);
}

export function updateBladeEdgeMask(sim) {
  if (!sim || !sim.bladeEdgeMask) return;
  const samples = sim.bladeSamples;
  const isNormal = sim.cfg.scannerId === 'normal-arc';
  const edgeFeather = (sim.cfg.scannerParams?.edgeSoftness ?? sim.cfg.edgeSoftness ?? 0) / 100;
  const mask = sim.bladeEdgeMask;
  for (let k = 0; k < samples; k++) {
    if (!isNormal || edgeFeather <= 0.005) {
      mask[k] = 1.0;
    } else {
      const u = samples > 1 ? k / (samples - 1) : 0.5;
      const edgeDist = u < 0.5 ? (u * 2) : ((1 - u) * 2);
      if (edgeDist < edgeFeather) {
        const t = edgeDist / edgeFeather;
        mask[k] = t * t * (3 - 2 * t);
      } else {
        mask[k] = 1.0;
      }
    }
  }
}

export function createSlitSimulation(opts) {
  const { W, H, scaleF, points, hasHr = true, routePixels, bgPixels = null, cfg, scanner, brush } = opts;
  const size = W * H;
  const needPaint = cfg?.drawRoute !== false;
  const paintSize = needPaint ? size : 0;
  const sim = {
    W, H, scaleF, points: points || [], hasHr, cfg, scanner, brush,
    paintR: new Float32Array(paintSize), paintG: new Float32Array(paintSize),
    paintB: new Float32Array(paintSize), paintA: new Float32Array(paintSize),
    routePixels, bgPixels,
    bgSourcePixels: (bgPixels && brush?.needsBgSource) ? new Uint8ClampedArray(bgPixels) : null,
    wetMap: (needPaint && brush?.needsWetMap) ? new Float32Array(size) : null,
    rowDensity: new Float32Array(H), rowSpeed: new Float32Array(H),
    cursor: 0, prevBlade: null, isReversed: false, dirText: '↓ NADOL',
    lastRetPct: cfg.retention ?? 84, isFinished: false
  };
  computeRowStats(sim);
  initBladeBuffers(sim, scanner);
  if (brush && typeof brush.onInit === 'function') brush.onInit(sim);
  return sim;
}

function computeRowStats(sim) {
  const { H, points, scaleF, rowDensity, rowSpeed } = sim;
  rowDensity.fill(0); rowSpeed.fill(0.5);
  if (!points || points.length === 0) return;
  const rowSpdSum = new Float32Array(H), rowCnt = new Float32Array(H);
  const band = Math.max(2, Math.round(14 * scaleF));
  for (let i = 0; i < points.length; i++) {
    const p = points[i], cy = Math.round(p.cy);
    const y0 = Math.max(0, cy - band), y1 = Math.min(H - 1, cy + band);
    for (let y = y0; y <= y1; y++) {
      const w = 1 - Math.abs(y - cy) / (band + 1);
      rowCnt[y] += w * (0.6 + (p.nCurv || 0) * 1.4);
      rowSpdSum[y] += (p.nSpeed ?? 0.5) * w;
    }
  }
  let maxD = 0.001;
  for (let y = 0; y < H; y++) if (rowCnt[y] > maxD) maxD = rowCnt[y];
  for (let y = 0; y < H; y++) {
    rowDensity[y] = clamp(rowCnt[y] / maxD, 0, 1);
    if (rowCnt[y] > 0.01) rowSpeed[y] = clamp(rowSpdSum[y] / rowCnt[y], 0, 1);
  }
}

export function sweepBladeOnSim(sim, prevB, currB, normMetric, startCursor, endCursor) {
  const { cfg, scanner, brush, W, H, scaleF } = sim;
  const samples = sim.bladeSamples;
  const isCurvedArc = !!(scanner?.curvedArc && startCursor !== undefined && endCursor > startCursor);

  let maxDisp = 0;
  if (isCurvedArc) {
    const checkSteps = Math.max(2, Math.ceil((endCursor - startCursor) * 3));
    let pb = prevB;
    for (let c = 1; c <= checkSteps; c++) {
      const cb = resolveBladeGeometry(sim, scanner, lerp(startCursor, endCursor, c / checkSteps), false);
      if (cb) {
        const s0 = Math.hypot(cb.x0 - pb.x0, cb.y0 - pb.y0);
        const s1 = Math.hypot(cb.x1 - pb.x1, cb.y1 - pb.y1);
        maxDisp += s0 > s1 ? s0 : s1;
        pb = cb;
      }
    }
  } else {
    maxDisp = Math.max(Math.hypot(currB.x0 - prevB.x0, currB.y0 - prevB.y0), Math.hypot(currB.x1 - prevB.x1, currB.y1 - prevB.y1));
  }
  if (maxDisp < 0.05 && !brush?.ignoreMinDisp) return;

  const invScaleF = 1 / scaleF;
  const maxSubSteps = isCurvedArc ? Math.max(64, Math.round(160 * scaleF)) : Math.max(48, Math.round(64 * scaleF));
  const subSteps = Math.max(1, Math.min(maxSubSteps, Math.ceil(maxDisp * 1.2)));
  const { perPx, pct } = computeModulatedRetention(cfg, normMetric, sim.hasHr);
  sim.lastRetPct = pct;

  const pickupBase = ((cfg.pickup ?? 78) / 100) * 0.85;
  const tex = (cfg.texture ?? 52) / 100;
  const wet = cfg.wetOnWet !== false;
  const drawRoute = cfg.drawRoute !== false;
  const hasBgSmear = !!(sim.bgPixels && cfg.affectUnderlay !== false);
  const edgeSoft = cfg.scannerParams?.edgeSoftness ?? cfg.edgeSoftness ?? 0;
  const useEdgeMask = (cfg.scannerId === 'normal-arc' && edgeSoft > 0);
  const depScale = brush?.depositScale ?? 0.86;

  if (brush && typeof brush.customSweep === 'function') {
    brush.customSweep(sim, {
      prevB, currB, isCurvedArc, startCursor, endCursor,
      subSteps, perPx, pickupBase, tex, wet, drawRoute, hasBgSmear, useEdgeMask, depScale, invScaleF
    });
    return;
  }

  const paintR = sim.paintR, paintG = sim.paintG, paintB = sim.paintB, paintA = sim.paintA;
  const routePixels = sim.routePixels, bgPixels = sim.bgPixels;
  const bladeR = sim.bladeR, bladeG = sim.bladeG, bladeB = sim.bladeB, bladeA = sim.bladeA;
  const bgBladeR = sim.bgBladeR, bgBladeG = sim.bgBladeG, bgBladeB = sim.bgBladeB, bgBladeA = sim.bgBladeA;
  const bladeEdgeMask = sim.bladeEdgeMask;
  const dStep = Math.max(1, Math.round(scaleF));
  const stepNorm = clamp((maxDisp / Math.max(1, subSteps)) * invScaleF, 0.02, 1.5);
  const invSamplesM1 = samples > 1 ? 1 / (samples - 1) : 0;

  const hasPreStep = typeof brush?.preSubStep === 'function';
  const hasLocalRet = typeof brush?.modifyRetention === 'function';
  const hasDepositMod = typeof brush?.modifyDeposit === 'function';
  const hasPostDeposit = typeof brush?.postPixelDeposit === 'function';

  let stepPrevX0 = prevB.x0, stepPrevY0 = prevB.y0, stepPrevX1 = prevB.x1, stepPrevY1 = prevB.y1;

  for (let s = 1; s <= subSteps; s++) {
    const fCurr = s / subSteps;
    let bx0, by0, bx1, by1;
    if (isCurvedArc) {
      const bCurr = (s === subSteps) ? currB : resolveBladeGeometry(sim, scanner, lerp(startCursor, endCursor, fCurr), false);
      bx0 = bCurr.x0; by0 = bCurr.y0; bx1 = bCurr.x1; by1 = bCurr.y1;
    } else {
      bx0 = lerp(prevB.x0, currB.x0, fCurr); by0 = lerp(prevB.y0, currB.y0, fCurr);
      bx1 = lerp(prevB.x1, currB.x1, fCurr); by1 = lerp(prevB.y1, currB.y1, fCurr);
    }

    const ax0 = stepPrevX0, ay0 = stepPrevY0, ax1 = stepPrevX1, ay1 = stepPrevY1;
    stepPrevX0 = bx0; stepPrevY0 = by0; stepPrevX1 = bx1; stepPrevY1 = by1;

    if (hasPreStep) brush.preSubStep(sim, { tex, dStep, hasBgSmear, drawRoute, stepNorm });

    const dpx = (bx1 - bx0) * invSamplesM1, dpy = (by1 - by0) * invSamplesM1;
    const dox = (ax1 - ax0) * invSamplesM1, doy = (ay1 - ay0) * invSamplesM1;
    let px = bx0, py = by0, ox = ax0, oy = ay0;

    for (let k = 0; k < samples; k++, px += dpx, py += dpy, ox += dox, oy += doy) {
      if (px < 0 || px >= W - 1 || py < 0 || py >= H - 1) {
        bladeA[k] *= 0.85;
        if (hasBgSmear) bgBladeA[k] *= 0.85;
        continue;
      }

      const ix = px | 0, iy = py | 0;
      const pIdx = iy * W + ix, rIdx = pIdx * 4;
      const srcA = (drawRoute && routePixels) ? (routePixels[rIdx + 3] / 255) : 0;
      const hasWetPx = drawRoute && wet && paintA.length > 0 && (
        paintA[pIdx] > 0.02 || paintA[pIdx + 1] > 0.02 ||
        paintA[pIdx + W] > 0.02 || paintA[pIdx + W + 1] > 0.02
      );
      const hasGpxWork = drawRoute && (bladeA[k] > 0.008 || srcA > 0 || hasWetPx);
      const bgRowOff = W * 4;
      const hasBgPx = hasBgSmear && (
        bgPixels[rIdx + 3] > 5 || bgPixels[rIdx + 7] > 5 ||
        bgPixels[rIdx + bgRowOff + 3] > 5 || bgPixels[rIdx + bgRowOff + 7] > 5
      );
      const hasBgWork = hasBgSmear && (bgBladeA[k] > 0.008 || hasBgPx);
      if (!hasGpxWork && !hasBgWork) continue;

      const ds = Math.hypot(px - ox, py - oy);
      if (ds < 0.001) continue;
      const dsNorm = ds * invScaleF;

      const localRet = hasLocalRet ? brush.modifyRetention(perPx, sim, k, pIdx, tex) : perPx;
      const retPow = Math.pow(localRet, dsNorm);
      const fx = px - ix, fy = py - iy;
      const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;

      if (hasGpxWork) {
        const rR = routePixels[rIdx], rG = routePixels[rIdx + 1], rB = routePixels[rIdx + 2];
        // Symetrické bilineárne vzorkovanie mokrého povrchu (identický efekt 90° pre všetky uhly 0°–359°)
        let wetR = 0, wetG = 0, wetB = 0, wetA = 0;
        if (hasWetPx) {
          const p00 = paintA[pIdx] * w00;
          const p10 = paintA[pIdx + 1] * w10;
          const p01 = paintA[pIdx + W] * w01;
          const p11 = paintA[pIdx + W + 1] * w11;
          const bilA = p00 + p10 + p01 + p11;
          if (bilA > 0.02) {
            const invBilA = 1 / bilA;
            wetR = (paintR[pIdx] * p00 + paintR[pIdx + 1] * p10 + paintR[pIdx + W] * p01 + paintR[pIdx + W + 1] * p11) * invBilA;
            wetG = (paintG[pIdx] * p00 + paintG[pIdx + 1] * p10 + paintG[pIdx + W] * p01 + paintG[pIdx + W + 1] * p11) * invBilA;
            wetB = (paintB[pIdx] * p00 + paintB[pIdx + 1] * p10 + paintB[pIdx + W] * p01 + paintB[pIdx + W + 1] * p11) * invBilA;
            wetA = bilA * 0.55;
          }
        }
        let bA = bladeA[k] * retPow, bR = bladeR[k], bG = bladeG[k], bB = bladeB[k];

        if (wetA > 0.02 && srcA < 0.85) {
          const pickWet = clamp(pickupBase * wetA * (1 - srcA) * Math.min(1.5, dsNorm + 0.35), 0, 1);
          const outA = Math.min(1, bA * (1 - pickWet * 0.45) + pickWet);
          if (outA > 0.001) {
            const wOld = bA * (1 - pickWet), wTot = wOld + pickWet + 1e-6;
            bR = (bR * wOld + wetR * pickWet) / wTot;
            bG = (bG * wOld + wetG * pickWet) / wTot;
            bB = (bB * wOld + wetB * pickWet) / wTot;
          }
          bA = outA;
        }

        if (srcA > 0.02) {
          const pick = clamp(pickupBase * srcA * Math.min(1.5, dsNorm + 0.35), 0, 1);
          const outA = Math.min(1, bA * (1 - pick * 0.5) + pick);
          if (outA > 0.001) {
            const wOld = bA * (1 - pick * 0.5), wTot = wOld + pick + 1e-6;
            bR = (bR * wOld + rR * pick) / wTot;
            bG = (bG * wOld + rG * pick) / wTot;
            bB = (bB * wOld + rB * pick) / wTot;
          }
          bA = outA;
        }

        bladeR[k] = bR; bladeG[k] = bG; bladeB[k] = bB; bladeA[k] = bA;

        if (bA > 0.012) {
          let depAlpha = bA * depScale;
          if (useEdgeMask) depAlpha *= bladeEdgeMask[k];
          let dR = bR, dG = bG, dB = bB;
          if (hasDepositMod) {
            const mod = brush.modifyDeposit(dR, dG, dB, depAlpha, sim, k, pIdx, tex);
            dR = mod.r; dG = mod.g; dB = mod.b; depAlpha = mod.a;
          }
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx,         dR, dG, dB, depAlpha * w00);
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + 1,     dR, dG, dB, depAlpha * w10);
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W,     dR, dG, dB, depAlpha * w01);
          splatPixelToSim(paintR, paintG, paintB, paintA, pIdx + W + 1, dR, dG, dB, depAlpha * w11);
          if (hasPostDeposit) brush.postPixelDeposit(sim, ix, iy, pIdx, dR, dG, dB, depAlpha);
        }
      }

      if (hasBgWork) {
        const j00 = rIdx, j10 = rIdx + 4, j01 = rIdx + bgRowOff, j11 = j01 + 4;
        const ba00 = (bgPixels[j00 + 3] / 255) * w00;
        const ba10 = (bgPixels[j10 + 3] / 255) * w10;
        const ba01 = (bgPixels[j01 + 3] / 255) * w01;
        const ba11 = (bgPixels[j11 + 3] / 255) * w11;
        const rawBgA = ba00 + ba10 + ba01 + ba11;
        let bgR = bgPixels[j00], bgG = bgPixels[j00 + 1], bgB = bgPixels[j00 + 2];
        if (rawBgA > 0.002) {
          const invBa = 1 / rawBgA;
          bgR = (bgPixels[j00] * ba00 + bgPixels[j10] * ba10 + bgPixels[j01] * ba01 + bgPixels[j11] * ba11) * invBa;
          bgG = (bgPixels[j00 + 1] * ba00 + bgPixels[j10 + 1] * ba10 + bgPixels[j01 + 1] * ba01 + bgPixels[j11 + 1] * ba11) * invBa;
          bgB = (bgPixels[j00 + 2] * ba00 + bgPixels[j10 + 2] * ba10 + bgPixels[j01 + 2] * ba01 + bgPixels[j11 + 2] * ba11) * invBa;
        }
        let bbA = bgBladeA[k] * retPow, bbR = bgBladeR[k], bbG = bgBladeG[k], bbB = bgBladeB[k];
        if (rawBgA > 0.02) {
          let pickBg;
          if (bbA > 0.15) {
            const steadyRate = clamp((1 - localRet) * (1.25 + pickupBase * 3.8), 0.008, 0.48);
            pickBg = clamp(steadyRate * rawBgA * Math.min(2.0, dsNorm + 0.15), 0, 0.85);
          } else {
            pickBg = clamp(pickupBase * rawBgA * Math.min(1.5, dsNorm + 0.35), 0, 1);
          }
          const outA = Math.min(1, bbA * (1 - pickBg * 0.45) + pickBg);
          if (outA > 0.001) {
            const wOld = bbA * (1 - pickBg), wTot = wOld + pickBg + 1e-6;
            bbR = (bbR * wOld + bgR * pickBg) / wTot;
            bbG = (bbG * wOld + bgG * pickBg) / wTot;
            bbB = (bbB * wOld + bgB * pickBg) / wTot;
          }
          bbA = outA;
        }
        bgBladeR[k] = bbR; bgBladeG[k] = bbG; bgBladeB[k] = bbB; bgBladeA[k] = bbA;

        if (bbA > 0.012 && (
          Math.abs(bbA - rawBgA) > 0.015 ||
          Math.abs(bbR - bgR) + Math.abs(bbG - bgG) + Math.abs(bbB - bgB) > 2.5
        )) {
          let depBgA = bbA * depScale;
          if (useEdgeMask) depBgA *= bladeEdgeMask[k];
          let bdR = bbR, bdG = bbG, bdB = bbB;
          if (hasDepositMod) {
            const mod = brush.modifyDeposit(bdR, bdG, bdB, depBgA, sim, k, pIdx, tex);
            bdR = mod.r; bdG = mod.g; bdB = mod.b; depBgA = mod.a;
          }
          splatBgPixel(bgPixels, pIdx,         bdR, bdG, bdB, depBgA * w00);
          splatBgPixel(bgPixels, pIdx + 1,     bdR, bdG, bdB, depBgA * w10);
          splatBgPixel(bgPixels, pIdx + W,     bdR, bdG, bdB, depBgA * w01);
          splatBgPixel(bgPixels, pIdx + W + 1, bdR, bdG, bdB, depBgA * w11);
        }
      }
    }
  }

  if (brush && typeof brush.postSweep === 'function') brush.postSweep(sim);
}

export function stepSlitSimulation(sim, deltaCursor) {
  if (!sim || sim.isFinished) return null;
  const maxCursor = getScannerMaxCursor(sim, sim.scanner);
  if (maxCursor <= 0) { sim.isFinished = true; return null; }

  if (!sim.prevBlade) sim.prevBlade = resolveBladeGeometry(sim, sim.scanner, sim.cursor, true);
  const nextCursor = Math.min(maxCursor, sim.cursor + deltaCursor);
  let currBlade = null;

  if (sim.scanner?.curvedArc) {
    let cur = sim.cursor;
    while (cur < nextCursor - 1e-6) {
      const chunkEnd = Math.min(nextCursor, cur + 1.0);
      currBlade = resolveBladeGeometry(sim, sim.scanner, chunkEnd, true);
      if (sim.prevBlade && currBlade) {
        sweepBladeOnSim(sim, sim.prevBlade, currBlade, currBlade.metric, cur, chunkEnd);
        sim.prevBlade = currBlade;
      }
      cur = chunkEnd;
    }
  } else {
    currBlade = resolveBladeGeometry(sim, sim.scanner, nextCursor, true);
    if (sim.prevBlade && currBlade) {
      sweepBladeOnSim(sim, sim.prevBlade, currBlade, currBlade.metric, sim.cursor, nextCursor);
      sim.prevBlade = currBlade;
    }
  }

  if (currBlade) {
    sim.dirText = currBlade.dirText || sim.dirText;
    sim.isReversed = !!currBlade.reversed;
  }
  sim.cursor = nextCursor;
  if (sim.cursor >= maxCursor - 0.001) {
    sim.isFinished = true;
    if (sim.brush && typeof sim.brush.onFinish === 'function') sim.brush.onFinish(sim);
  }
  return {
    blade: currBlade || sim.prevBlade,
    progress: clamp(sim.cursor / Math.max(1, maxCursor), 0, 1),
    isFinished: sim.isFinished,
    retPct: sim.lastRetPct
  };
}
