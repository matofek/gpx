/* ==========================================================================
 * ŠTRBINA // GPX v2 — Štetec: Natiahnutie (Čistý slit-scan, zamknutá fyzika v1)
 * ========================================================================== */

export const stretchBrush = {
  id: 'stretch',
  name: 'Natiahnutie',
  description: 'Čisté ostré slit-scan pásy bez difúzie',
  order: 20,
  depositScale: 0.92,
  params: []
};

export function register(registry) { registry.registerBrush(stretchBrush); }
