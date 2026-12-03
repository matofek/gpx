/* ==========================================================================
 * ŠTRBINA // GPX v2 — Plugin register (štetce, skenery, typy vrstiev)
 * ========================================================================== */

import { bus, EVENTS } from './events.js';
import { deepClone } from './utils.js';

export class PluginRegistry {
  constructor() {
    this.stores = { brushes: new Map(), scanners: new Map(), layers: new Map() };
  }

  _ensureCategory(category) {
    if (!this.stores[category]) throw new Error(`Neznáma kategória registra: ${category}`);
    return this.stores[category];
  }

  register(category, plugin) {
    const store = this._ensureCategory(category);
    if (!plugin || typeof plugin.id !== 'string' || !plugin.id.trim()) {
      throw new Error(`Plugin v kategórii "${category}" musí mať platné "id".`);
    }
    const entry = { order: store.size * 10, params: [], ...plugin };
    store.set(entry.id, entry);
    bus.emit(EVENTS.PLUGIN_REGISTERED, { category, id: entry.id, plugin: entry });
    return entry;
  }

  get(category, id) { return this._ensureCategory(category).get(id) || null; }
  has(category, id) { return this._ensureCategory(category).has(id); }

  list(category) {
    return Array.from(this._ensureCategory(category).values())
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  }

  getDefault(category) { return this.list(category)[0] || null; }

  getDefaults(category, id) {
    const plugin = this.get(category, id);
    if (!plugin || !Array.isArray(plugin.params)) return {};
    const defaults = {};
    for (const field of plugin.params) {
      if (field && field.key !== undefined && field.default !== undefined) {
        defaults[field.key] = deepClone(field.default);
      }
    }
    return defaults;
  }

  registerBrush(plugin) { return this.register('brushes', plugin); }
  getBrush(id) { return this.get('brushes', id); }
  listBrushes() { return this.list('brushes'); }

  registerScanner(plugin) { return this.register('scanners', plugin); }
  getScanner(id) { return this.get('scanners', id); }
  listScanners() { return this.list('scanners'); }

  registerLayerType(plugin) { return this.register('layers', plugin); }
  getLayerType(id) { return this.get('layers', id); }
  listLayerTypes() { return this.list('layers'); }
}

export const registry = new PluginRegistry();
