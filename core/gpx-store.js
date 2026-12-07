/* ==========================================================================
 * ŠTRBINA // GPX v2 — Multi-GPX úložisko, orez 10m, vyhladenie & projekcia
 * ========================================================================== */

import { bus, EVENTS } from './events.js';
import { clamp, lerp, smoothArr, haversineM, wrapAngleDiff, createId } from './utils.js?v=2.10.1';

export function buildFullTrack(rawPts, name, id = null) {
  if (!rawPts || rawPts.length < 2) throw new Error('Trasa musí obsahovať aspoň 2 GPS body.');

  let sumLat = 0, sumLon = 0;
  for (const p of rawPts) { sumLat += p.lat; sumLon += p.lon; }
  const lat0 = sumLat / rawPts.length;
  const lon0 = sumLon / rawPts.length;
  const cosLat0 = Math.cos(lat0 * Math.PI / 180);
  const mPerDegLat = 111132.92;
  const mPerDegLon = 111412.84 * cosLat0;

  const pts = [];
  let cumDist = 0, hasHr = false, firstTime = null, lastTime = null;

  for (let i = 0; i < rawPts.length; i++) {
    const r = rawPts[i];
    const prev = i > 0 ? rawPts[i - 1] : r;
    const segM = i > 0 ? haversineM(prev.lat, prev.lon, r.lat, r.lon) : 0;
    cumDist += segM;

    let speed = 22;
    if (i > 0 && r.time !== null && prev.time !== null && r.time > prev.time) {
      const dtSec = (r.time - prev.time) / 1000;
      if (dtSec > 0.05) speed = clamp((segM / dtSec) * 3.6, 0, 120);
    } else if (typeof r.speed === 'number' && isFinite(r.speed)) {
      speed = clamp(r.speed, 0, 120);
    }

    if (r.time !== null && isFinite(r.time)) {
      if (firstTime === null) firstTime = r.time;
      lastTime = r.time;
    }

    const hr = (r.hr !== null && r.hr !== undefined && isFinite(r.hr) && r.hr > 25) ? Number(r.hr) : null;
    if (hr !== null) hasHr = true;

    pts.push({
      lat: r.lat, lon: r.lon,
      mx: (r.lon - lon0) * mPerDegLon,
      my: (r.lat - lat0) * mPerDegLat,
      ele: typeof r.ele === 'number' && isFinite(r.ele) ? r.ele : 0,
      eleSmooth: 0,
      time: r.time !== undefined ? r.time : null,
      distM: cumDist,
      speed,
      grade: 0,
      hr
    });
  }

  const eleSm = smoothArr(pts.map(p => p.ele), 4);
  const spdSm = smoothArr(pts.map(p => p.speed), 3);
  for (let i = 0; i < pts.length; i++) {
    pts[i].eleSmooth = eleSm[i];
    pts[i].speed = spdSm[i];
  }

  const rawGrade = new Array(pts.length).fill(0);
  for (let i = 1; i < pts.length; i++) {
    const dd = pts[i].distM - pts[i - 1].distM;
    rawGrade[i] = dd > 1.5
      ? clamp(((pts[i].eleSmooth - pts[i - 1].eleSmooth) / dd) * 100, -35, 35)
      : rawGrade[i - 1];
  }
  const gradeSm = smoothArr(rawGrade, 4);
  for (let i = 0; i < pts.length; i++) pts[i].grade = gradeSm[i];

  if (hasHr) {
    let lastHr = pts.find(p => p.hr !== null).hr;
    for (let i = 0; i < pts.length; i++) {
      if (pts[i].hr !== null) lastHr = pts[i].hr;
      else pts[i].hr = lastHr;
    }
  }

  const totalDistM = Math.max(10, cumDist);
  const totalRoundedM = Math.max(10, Math.round(totalDistM / 10) * 10);

  return {
    id: id || createId('trk'),
    name: (name || 'GPX Trasa').replace(/\.gpx$/i, ''),
    origin: { lat0, lon0, mPerDegLat, mPerDegLon },
    timeSpan: { firstTime, lastTime },
    rawPts: rawPts.map(p => ({
      lat: p.lat, lon: p.lon, ele: p.ele,
      time: p.time !== undefined ? p.time : null,
      hr: p.hr !== undefined ? p.hr : null,
      speed: p.speed !== undefined ? p.speed : undefined
    })),
    points: pts,
    totalDistM,
    totalRoundedM,
    hasHr,
    cropStartM: 0,
    cropEndM: totalRoundedM,
    curveSmooth: 25,
    activeCropped: null
  };
}

export function parseGpxXml(xmlStr, fileName, id = null) {
  const doc = new DOMParser().parseFromString(xmlStr, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('Neplatný XML / GPX formát súboru.');

  let nodes = Array.from(doc.getElementsByTagName('trkpt'));
  if (nodes.length < 2) nodes = Array.from(doc.getElementsByTagName('rtept'));
  if (nodes.length < 2) throw new Error('V súbore sa nenašli žiadne body trasy (<trkpt>).');

  const nameEl = doc.querySelector('trk > name') || doc.querySelector('metadata > name') || doc.querySelector('rte > name');
  const trackName = (nameEl && nameEl.textContent.trim()) || fileName || 'Nahraná GPX trasa';

  const rawPts = [];
  for (const node of nodes) {
    const lat = parseFloat(node.getAttribute('lat'));
    const lon = parseFloat(node.getAttribute('lon'));
    if (!isFinite(lat) || !isFinite(lon)) continue;

    const eleNode = node.getElementsByTagName('ele')[0];
    const ele = eleNode ? parseFloat(eleNode.textContent) : 0;

    const timeNode = node.getElementsByTagName('time')[0];
    let time = null;
    if (timeNode && timeNode.textContent) {
      const ms = Date.parse(timeNode.textContent.trim());
      if (isFinite(ms)) time = ms;
    }

    let hr = null;
    const allChildren = node.getElementsByTagName('*');
    for (let c = 0; c < allChildren.length; c++) {
      const ln = (allChildren[c].localName || allChildren[c].nodeName || '').toLowerCase();
      if (ln === 'hr' || ln === 'heartrate' || ln === 'heart_rate') {
        const v = parseFloat(allChildren[c].textContent);
        if (isFinite(v) && v > 25 && v < 240) { hr = v; break; }
      }
    }
    rawPts.push({ lat, lon, ele: isFinite(ele) ? ele : 0, time, hr });
  }
  return buildFullTrack(rawPts, trackName, id);
}

function samplePointAtDist(pts, targetM) {
  if (targetM <= pts[0].distM) return { ...pts[0] };
  const last = pts[pts.length - 1];
  if (targetM >= last.distM) return { ...last };
  let lo = 0, hi = pts.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].distM <= targetM) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  const f = clamp((targetM - a.distM) / Math.max(1e-6, b.distM - a.distM), 0, 1);
  return {
    lat: lerp(a.lat, b.lat, f), lon: lerp(a.lon, b.lon, f),
    mx: lerp(a.mx, b.mx, f), my: lerp(a.my, b.my, f),
    ele: lerp(a.ele, b.ele, f), eleSmooth: lerp(a.eleSmooth, b.eleSmooth, f),
    time: (a.time !== null && b.time !== null) ? lerp(a.time, b.time, f) : (a.time ?? b.time),
    distM: targetM,
    speed: lerp(a.speed, b.speed, f), grade: lerp(a.grade, b.grade, f),
    hr: (a.hr !== null && b.hr !== null) ? lerp(a.hr, b.hr, f) : (a.hr ?? b.hr)
  };
}

export function buildCroppedTrack(track) {
  const startM = clamp(track.cropStartM, 0, Math.max(0, track.totalDistM - 10));
  const endM = clamp(track.cropEndM, startM + 10, track.totalDistM);
  const lengthM = Math.max(10, endM - startM);

  const sampleCount = clamp(Math.round(lengthM / 18), 280, 1100);
  const pts = [];
  for (let i = 0; i <= sampleCount; i++) {
    pts.push(samplePointAtDist(track.points, startM + (i / sampleCount) * lengthM));
  }

  const smoothPct = clamp(track.curveSmooth, 0, 100) / 100;
  if (smoothPct > 0.001 && pts.length > 4) {
    const rad = Math.max(1, Math.round(smoothPct * 14));
    let xs = pts.map(p => p.mx), ys = pts.map(p => p.my);
    const x0 = xs[0], y0 = ys[0], xN = xs[xs.length - 1], yN = ys[ys.length - 1];
    for (let pass = 0; pass < 3; pass++) {
      xs = smoothArr(xs, rad); ys = smoothArr(ys, rad);
      xs[0] = x0; ys[0] = y0; xs[xs.length - 1] = xN; ys[ys.length - 1] = yN;
    }
    for (let i = 0; i < pts.length; i++) { pts[i].mx = xs[i]; pts[i].my = ys[i]; }
  }

  const n = pts.length;
  let txs = new Array(n), tys = new Array(n);
  for (let i = 0; i < n; i++) {
    const pA = pts[Math.max(0, i - 1)], pB = pts[Math.min(n - 1, i + 1)];
    const dx = pB.mx - pA.mx, dy = pB.my - pA.my;
    const len = Math.hypot(dx, dy) || 1;
    txs[i] = dx / len; tys[i] = dy / len;
  }
  if (smoothPct > 0.001) {
    const tRad = Math.max(1, Math.round(smoothPct * 8));
    txs = smoothArr(smoothArr(txs, tRad), Math.max(1, Math.round(tRad * 0.6)));
    tys = smoothArr(smoothArr(tys, tRad), Math.max(1, Math.round(tRad * 0.6)));
  }

  const curvs = new Array(n).fill(0);
  for (let i = 0; i < n; i++) {
    const len = Math.hypot(txs[i], tys[i]) || 1;
    pts[i].tx = txs[i] / len; pts[i].ty = tys[i] / len;
    if (i > 0) {
      curvs[i] = Math.abs(wrapAngleDiff(Math.atan2(pts[i].ty, pts[i].tx) - Math.atan2(pts[i - 1].ty, pts[i - 1].tx)));
    }
  }
  const curvSm = smoothArr(curvs, 4);

  // Výpočet spomalenia Δv (brzdné zóny pred vracačkami)
  const rawDecel = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const dv = pts[i - 1].speed - pts[i].speed; // kladná hodnota = brzdenie
    const dd = Math.max(5, pts[i].distM - pts[i - 1].distM);
    rawDecel[i] = Math.max(0, dv / (dd * 0.05));
  }
  const decelSm = smoothArr(rawDecel, 3);
  let maxDecel = 0.001;
  for (let i = 0; i < n; i++) {
    pts[i].decel = decelSm[i];
    if (decelSm[i] > maxDecel) maxDecel = decelSm[i];
  }

  let minS = Infinity, maxS = -Infinity, minG = Infinity, maxG = -Infinity;
  let minE = Infinity, maxE = -Infinity, minH = Infinity, maxH = -Infinity, maxC = 0.001;
  for (let i = 0; i < n; i++) {
    const p = pts[i]; p.curv = curvSm[i];
    if (p.speed < minS) minS = p.speed; if (p.speed > maxS) maxS = p.speed;
    if (p.grade < minG) minG = p.grade; if (p.grade > maxG) maxG = p.grade;
    if (p.eleSmooth < minE) minE = p.eleSmooth; if (p.eleSmooth > maxE) maxE = p.eleSmooth;
    if (p.hr !== null) { if (p.hr < minH) minH = p.hr; if (p.hr > maxH) maxH = p.hr; }
    if (p.curv > maxC) maxC = p.curv;
  }

  const spanS = Math.max(1, maxS - minS), spanG = Math.max(2, maxG - minG);
  const spanE = Math.max(5, maxE - minE), spanH = Math.max(5, maxH - minH);
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    p.nSpeed = clamp((p.speed - minS) / spanS, 0, 1);
    p.nGrade = clamp((p.grade - minG) / spanG, 0, 1);
    p.nEle = clamp((p.eleSmooth - minE) / spanE, 0, 1);
    p.nHr = (p.hr !== null && isFinite(minH)) ? clamp((p.hr - minH) / spanH, 0, 1) : 0.5;
    p.nCurv = clamp(Math.sqrt(p.curv / maxC), 0, 1);
    p.nDecel = clamp(Math.sqrt((p.decel || 0) / maxDecel), 0, 1);
  }

  track.activeCropped = {
    startM, endM, lengthM, points: pts,
    stats: { minEle: Math.round(minE), maxEle: Math.round(maxE), maxSpeed: Math.round(maxS) }
  };
  return track.activeCropped;
}

export function computeTrackProjection(track, W, H, transform) {
  if (!track) return { points: [], geo: null };
  if (!track.activeCropped) buildCroppedTrack(track);
  const cropped = track.activeCropped;
  const { autoZoomCrop = true, rotationDeg = 0, trackZoom = 100, trackOffsetX = 0, trackOffsetY = 0, showFooter = true } = transform || {};
  const refPts = autoZoomCrop ? cropped.points : track.points;

  let minX0 = Infinity, maxX0 = -Infinity, minY0 = Infinity, maxY0 = -Infinity;
  for (const p of refPts) {
    if (p.mx < minX0) minX0 = p.mx; if (p.mx > maxX0) maxX0 = p.mx;
    if (p.my < minY0) minY0 = p.my; if (p.my > maxY0) maxY0 = p.my;
  }
  const midX = (minX0 + maxX0) * 0.5, midY = (minY0 + maxY0) * 0.5;
  const rad = (rotationDeg * Math.PI) / 180;
  const cosA = Math.cos(rad), sinA = Math.sin(rad);

  let rMinX = Infinity, rMaxX = -Infinity, rMinY = Infinity, rMaxY = -Infinity;
  for (const p of refPts) {
    const sx = p.mx - midX, sy = -(p.my - midY);
    const rx = sx * cosA - sy * sinA, ry = sx * sinA + sy * cosA;
    if (rx < rMinX) rMinX = rx; if (rx > rMaxX) rMaxX = rx;
    if (ry < rMinY) rMinY = ry; if (ry > rMaxY) rMaxY = ry;
  }

  const spanX = Math.max(10, rMaxX - rMinX), spanY = Math.max(10, rMaxY - rMinY);
  const rMidX = (rMinX + rMaxX) * 0.5, rMidY = (rMinY + rMaxY) * 0.5;
  const padX = W * 0.085, padTop = H * 0.075, padBottom = showFooter ? H * 0.145 : H * 0.075;
  const availW = Math.max(40, W - padX * 2), availH = Math.max(40, H - padTop - padBottom);
  const finalScale = Math.min(availW / spanX, availH / spanY) * (trackZoom / 100);
  const frameCX = padX + availW * 0.5 + (trackOffsetX / 100) * W;
  const frameCY = padTop + availH * 0.5 + (trackOffsetY / 100) * H;

  const projected = cropped.points.map(p => {
    const sx = p.mx - midX, sy = -(p.my - midY);
    const rx = sx * cosA - sy * sinA, ry = sx * sinA + sy * cosA;
    const rtx = p.tx * cosA - (-p.ty) * sinA;
    const rty = p.tx * sinA + (-p.ty) * cosA;
    const tLen = Math.hypot(rtx, rty) || 1;
    return {
      ...p,
      cx: frameCX + (rx - rMidX) * finalScale,
      cy: frameCY + (ry - rMidY) * finalScale,
      rtx: rtx / tLen, rty: rty / tLen, ang: 0
    };
  });

  for (let i = 0; i < projected.length; i++) {
    const a = Math.atan2(projected[i].rty, projected[i].rtx);
    projected[i].ang = i === 0 ? a : projected[i - 1].ang + wrapAngleDiff(a - projected[i - 1].ang);
  }

  const { lat0, lon0, mPerDegLat, mPerDegLon } = track.origin;
  const invScale = 1 / Math.max(1e-9, finalScale);
  function canvasToLatLon(cx, cy) {
    const rx = (cx - frameCX) * invScale + rMidX;
    const ry = (cy - frameCY) * invScale + rMidY;
    const sx = rx * cosA + ry * sinA;
    const sy = -rx * sinA + ry * cosA;
    return { lat: lat0 + (-sy + midY) / mPerDegLat, lon: lon0 + (sx + midX) / mPerDegLon };
  }

  const corners = [canvasToLatLon(0, 0), canvasToLatLon(W, 0), canvasToLatLon(W, H), canvasToLatLon(0, H)];
  return {
    points: projected,
    geo: {
      W, H, metersPerPx: invScale, rotationDeg, origin: track.origin,
      bounds: {
        minLat: Math.min(...corners.map(c => c.lat)), maxLat: Math.max(...corners.map(c => c.lat)),
        minLon: Math.min(...corners.map(c => c.lon)), maxLon: Math.max(...corners.map(c => c.lon))
      },
      canvasToLatLon
    }
  };
}

export class GpxStore {
  constructor() {
    this.tracks = [];
    this.activeTrackId = null;
    this.transform = { autoZoomCrop: true, rotationDeg: 0, trackZoom: 100, trackOffsetX: 0, trackOffsetY: 0, showFooter: true };
  }

  addTrack(track, setActive = true) {
    buildCroppedTrack(track);
    this.tracks.push(track);
    if (setActive || !this.activeTrackId) this.activeTrackId = track.id;
    bus.emit(EVENTS.TRACKS_CHANGED, { tracks: this.tracks, activeTrackId: this.activeTrackId });
    return track;
  }

  replaceAll(tracks, activeId = null) {
    this.tracks = [];
    for (const trk of tracks) { buildCroppedTrack(trk); this.tracks.push(trk); }
    this.activeTrackId = (activeId && this.getById(activeId)) ? activeId : (this.tracks[0]?.id || null);
    bus.emit(EVENTS.TRACKS_CHANGED, { tracks: this.tracks, activeTrackId: this.activeTrackId });
  }

  removeTrack(id) {
    if (this.tracks.length <= 1) return false;
    this.tracks = this.tracks.filter(t => t.id !== id);
    if (this.activeTrackId === id) this.activeTrackId = this.tracks[0]?.id || null;
    bus.emit(EVENTS.TRACKS_CHANGED, { tracks: this.tracks, activeTrackId: this.activeTrackId });
    return true;
  }

  setActive(id) {
    if (!this.getById(id)) return;
    this.activeTrackId = id;
    bus.emit(EVENTS.TRACK_ACTIVE, { track: this.getActive() });
  }

  getById(id) { return id ? (this.tracks.find(t => t.id === id) || this.getActive()) : this.getActive(); }
  getActive() { return this.tracks.find(t => t.id === this.activeTrackId) || this.tracks[0] || null; }

  updateCrop(trackId, startM, endM, emit = true) {
    const trk = this.getById(trackId);
    if (!trk) return;
    const maxM = trk.totalRoundedM;
    trk.cropStartM = Math.round(clamp(startM, 0, Math.max(0, maxM - 10)) / 10) * 10;
    trk.cropEndM = Math.round(clamp(endM, trk.cropStartM + 10, maxM) / 10) * 10;
    buildCroppedTrack(trk);
    if (emit) bus.emit(EVENTS.TRACK_CROP_CHANGE, { track: trk });
  }

  updateCurveSmooth(trackId, smoothPct, emit = true) {
    const trk = this.getById(trackId);
    if (!trk) return;
    trk.curveSmooth = clamp(Math.round(smoothPct), 0, 100);
    buildCroppedTrack(trk);
    if (emit) bus.emit(EVENTS.TRACK_CROP_CHANGE, { track: trk });
  }

  updateTransform(patch, emit = true) {
    Object.assign(this.transform, patch);
    if (emit) bus.emit(EVENTS.TRACK_TRANSFORM, { transform: this.transform });
  }

  project(trackId, W, H, showFooterOverride = null) {
    const trk = this.getById(trackId);
    const tf = showFooterOverride === null ? this.transform : { ...this.transform, showFooter: showFooterOverride };
    return computeTrackProjection(trk, W, H, tf);
  }

  serialize() {
    return {
      activeTrackId: this.activeTrackId,
      transform: { ...this.transform },
      tracks: this.tracks.map(t => ({
        id: t.id, name: t.name, rawPts: t.rawPts,
        cropStartM: t.cropStartM, cropEndM: t.cropEndM, curveSmooth: t.curveSmooth
      }))
    };
  }
}

export const gpxStore = new GpxStore();
