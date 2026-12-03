/* ==========================================================================
 * ŠTRBINA // GPX v2 — Centrálna zbernica udalostí (EventBus)
 * ========================================================================== */

export const EVENTS = Object.freeze({
  TRACKS_CHANGED:    'tracks:changed',
  TRACK_ACTIVE:      'tracks:active',
  TRACK_CROP_CHANGE: 'tracks:crop-change',
  TRACK_TRANSFORM:   'tracks:transform',
  LAYERS_CHANGED:    'layers:changed',
  LAYER_SELECTED:    'layers:selected',
  LAYER_UPDATED:     'layers:updated',
  RENDER_REQUEST:    'render:request',
  RENDER_PREVIEW:    'render:live-slice',
  RENDER_PROGRESS:   'render:progress',
  PLAYBACK_STATE:    'playback:state',
  HUD_UPDATE:        'hud:update',
  ASPECT_CHANGED:    'project:aspect',
  PROJECT_LOADED:    'project:loaded',
  EXPORT_START:      'export:start',
  EXPORT_PROGRESS:   'export:progress',
  EXPORT_DONE:       'export:done',
  PLUGIN_REGISTERED: 'registry:registered',
  TOAST:             'ui:toast'
});

export class EventBus {
  constructor() { this.listeners = new Map(); }

  on(event, handler) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event).add(handler);
    return () => this.off(event, handler);
  }

  once(event, handler) {
    const off = this.on(event, (payload) => { off(); handler(payload); });
    return off;
  }

  off(event, handler) {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) this.listeners.delete(event);
  }

  emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const handler of Array.from(set)) {
      try { handler(payload); }
      catch (err) { console.error(`[EventBus] Chyba v "${event}":`, err); }
    }
  }

  clear(event) {
    if (event) this.listeners.delete(event);
    else this.listeners.clear();
  }
}

export const bus = new EventBus();
