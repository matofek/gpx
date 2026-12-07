/* ==========================================================================
 * ŠTRBINA // GPX v2 — Web Worker pre ťažký B1 export bez zasekávania UI
 * ========================================================================== */

import { PluginRegistry } from './registry.js';
import { createSlitSimulation, stepSlitSimulation } from './slit-engine.js?v=2.10.1';
import { getScannerMaxCursor } from './slit-geometry.js';

import { register as regImpasto } from '../modules/brushes/impasto.js';
import { register as regStretch } from '../modules/brushes/stretch.js';
import { register as regToner } from '../modules/brushes/toner.js?v=2.10.1';
import { register as regMagnet } from '../modules/brushes/magnet.js';
import { register as regWetInk } from '../modules/brushes/wet-ink.js';
import { register as regIves } from '../modules/brushes/ives-fragment.js?v=2.10.1';
import { register as regRadialToner } from '../modules/brushes/radial-toner.js?v=2.10.1';
import { register as regAngled } from '../modules/scanners/angled-linear.js?v=2.10.1';
import { register as regNormal } from '../modules/scanners/normal-arc.js';

const workerRegistry = new PluginRegistry();
regImpasto(workerRegistry); regStretch(workerRegistry); regToner(workerRegistry);
regMagnet(workerRegistry); regWetInk(workerRegistry);
regIves(workerRegistry); regRadialToner(workerRegistry);
regAngled(workerRegistry); regNormal(workerRegistry);

self.postMessage({ type: 'ready' });

self.onmessage = (e) => {
  const msg = e.data;
  if (!msg || msg.type !== 'run-slit') return;
  try {
    const { jobId, W, H, scaleF, points, hasHr, routeBuffer, bgBuffer, cfg, targetFrac = 1.0 } = msg;
    const brush = workerRegistry.getBrush(cfg.brushId) || workerRegistry.getBrush('impasto');
    const scanner = workerRegistry.getScanner(cfg.scannerId) || workerRegistry.getScanner('angled-linear');

    const sim = createSlitSimulation({
      W, H, scaleF, points, hasHr,
      routePixels: routeBuffer ? new Uint8ClampedArray(routeBuffer) : null,
      bgPixels: bgBuffer ? new Uint8ClampedArray(bgBuffer) : null,
      cfg, scanner, brush
    });

    const maxCursor = getScannerMaxCursor(sim, scanner);
    const targetCursor = Math.max(0, Math.min(1, targetFrac)) * maxCursor;
    const isUnidir = cfg.scannerId === 'angled-linear' && cfg.scannerParams?.directionMode === 'unidirectional';
    const stepSize = isUnidir ? 4 * scaleF : 2.5;

    let lastReport = 0;
    while (sim.cursor < targetCursor - 0.01 && !sim.isFinished) {
      stepSlitSimulation(sim, Math.min(stepSize, targetCursor - sim.cursor));
      const pct = Math.min(99, Math.round((sim.cursor / Math.max(1, targetCursor)) * 100));
      if (pct >= lastReport + 2) { lastReport = pct; self.postMessage({ type: 'progress', jobId, pct }); }
    }

    const hasPaint = sim.paintA.length > 0;
    const transfer = [];
    if (hasPaint) {
      transfer.push(sim.paintR.buffer, sim.paintG.buffer, sim.paintB.buffer, sim.paintA.buffer);
    }
    if (sim.bgPixels) transfer.push(sim.bgPixels.buffer);
    self.postMessage({
      type: 'done', jobId, W, H,
      paintR: hasPaint ? sim.paintR.buffer : null,
      paintG: hasPaint ? sim.paintG.buffer : null,
      paintB: hasPaint ? sim.paintB.buffer : null,
      paintA: hasPaint ? sim.paintA.buffer : null,
      bgPixels: sim.bgPixels ? sim.bgPixels.buffer : null
    }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', jobId: msg?.jobId, message: err?.message || String(err) });
  }
};
