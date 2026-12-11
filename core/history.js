/* ==========================================================================
 * ŠTRBINA // GPX v2.13 — História úprav (Krok späť / Krok vpred · Undo/Redo)
 *
 * Ukladá ľahké snímky zásobníka vrstiev, GPX transformácií a orezov.
 * Veľké binárne DataURL reťazce (podkladové PNG, vlastné fonty) zdieľa
 * referenciou bez kopírovania, takže 40 krokov histórie zaberá len pár KB RAM.
 * ========================================================================== */

function clonePreservingLargeStrings(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(clonePreservingLargeStrings);
  const out = {};
  for (const k of Object.keys(val)) {
    const v = val[k];
    if (typeof v === 'string' && (k === 'dataUrl' || k === 'vernierFontDataUrl' || k === 'typoFontDataUrl' || v.length > 4096)) {
      out[k] = v; // Nemenný reťazec — zdieľame odkaz bez alokácie
    } else {
      out[k] = clonePreservingLargeStrings(v);
    }
  }
  return out;
}

/** Rýchly podpis snímky pre deduplikáciu zhodných po sebe idúcich stavov */
function snapshotSignature(snap) {
  return JSON.stringify(snap, (k, v) => {
    if (typeof v === 'string' && (k === 'dataUrl' || k === 'vernierFontDataUrl' || k === 'typoFontDataUrl' || v.length > 2048)) {
      return `__STR_${v.length}_${v.slice(0, 24)}_${v.slice(-16)}`;
    }
    return v;
  });
}

export class HistoryManager {
  constructor(maxSteps = 40) {
    this.maxSteps = maxSteps;
    this.stack = [];
    this.index = -1;
    this.isRestoring = false;
  }

  clear() {
    this.stack = [];
    this.index = -1;
  }

  canUndo() {
    return this.index > 0;
  }

  canRedo() {
    return this.index >= 0 && this.index < this.stack.length - 1;
  }

  /** Uloží novú snímku, ak sa líši od aktuálnej */
  push(rawSnapshot, label = '') {
    if (this.isRestoring || !rawSnapshot) return false;
    const snap = clonePreservingLargeStrings(rawSnapshot);
    const sig = snapshotSignature(snap);

    if (this.index >= 0 && this.stack[this.index]?.sig === sig) {
      return false;
    }

    // Ak sme po Undo spravili novú zmenu, odrežeme vetvu Redo
    if (this.index < this.stack.length - 1) {
      this.stack.splice(this.index + 1);
    }

    this.stack.push({ snap, sig, label });
    if (this.stack.length > this.maxSteps) {
      this.stack.shift();
    }
    this.index = this.stack.length - 1;
    return true;
  }

  undo() {
    if (!this.canUndo()) return null;
    this.index -= 1;
    return clonePreservingLargeStrings(this.stack[this.index].snap);
  }

  redo() {
    if (!this.canRedo()) return null;
    this.index += 1;
    return clonePreservingLargeStrings(this.stack[this.index].snap);
  }

  getStats() {
    return {
      index: this.index,
      total: this.stack.length,
      canUndo: this.canUndo(),
      canRedo: this.canRedo()
    };
  }
}
