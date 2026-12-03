/* ==========================================================================
 * ŠTRBINA // GPX v2 — Výpočet polohy slnka z GPS súradníc a času záznamu
 * ========================================================================== */

import { clamp } from './utils.js';

const DEG = Math.PI / 180;
const RAD = 180 / Math.PI;

export function computeSolarPosition(latDeg, lonDeg, timestampMs) {
  const date = isFinite(timestampMs) ? new Date(timestampMs) : new Date();
  const jd = date.getTime() / 86400000 + 2440587.5;
  const n = jd - 2451545.0;
  const L = (280.460 + 0.9856474 * n) % 360;
  const g = ((357.528 + 0.9856003 * n) % 360) * DEG;
  const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG;
  const eps = (23.439 - 0.0000004 * n) * DEG;

  const dec = Math.asin(clamp(Math.sin(eps) * Math.sin(lambda), -1, 1));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
  const gmstDeg = (280.46061837 + 360.98564736629 * n) % 360;
  const ha = (gmstDeg + lonDeg) * DEG - ra;

  const lat = latDeg * DEG;
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(ha);
  const elevationDeg = Math.asin(clamp(sinAlt, -1, 1)) * RAD;
  let azimuthDeg = Math.atan2(-Math.sin(ha), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(ha)) * RAD;
  if (azimuthDeg < 0) azimuthDeg += 360;

  return {
    azimuthDeg: Math.round(azimuthDeg * 10) / 10,
    elevationDeg: Math.round(elevationDeg * 10) / 10,
    isNight: elevationDeg < 2
  };
}

export function resolveSolarForTrack(track, params) {
  if (!params || params.solarMode === 'manual' || !track) {
    return { azimuthDeg: params?.sunAzimuth ?? 315, elevationDeg: params?.sunElevation ?? 38, source: 'manuálne' };
  }
  const lat0 = track.origin?.lat0 ?? 48.75, lon0 = track.origin?.lon0 ?? 21.20;
  const tStart = track.timeSpan?.firstTime, tEnd = track.timeSpan?.lastTime;
  const tMid = (tStart && tEnd) ? (tStart + tEnd) * 0.5 : (tStart || null);
  if (!tMid) return { azimuthDeg: params.sunAzimuth ?? 315, elevationDeg: params.sunElevation ?? 38, source: 'GPX bez času' };

  const pos = computeSolarPosition(lat0, lon0, tMid);
  return {
    azimuthDeg: pos.azimuthDeg,
    elevationDeg: pos.isNight ? 14 : clamp(pos.elevationDeg, 6, 85),
    rawElevationDeg: pos.elevationDeg,
    isNight: pos.isNight,
    source: `GPX UTC ${new Date(tMid).toISOString().slice(11, 16)}`
  };
}
