/* ==========================================================================
 * ŠTRBINA // GPX v2.17 — Správca vlastných & variabilných fontov (FontFace API)
 * Podporuje .ttf, .otf, .woff a .woff2 vrátane variabilnej osi wght (100–900).
 * ========================================================================== */

const loadedByHash = new Map();

function quickHashStr(str) {
  let h = 2166136261 >>> 0;
  const step = Math.max(1, Math.floor(str.length / 512));
  for (let i = 0; i < str.length; i += step) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return (h ^ str.length) >>> 0;
}

/**
 * Načíta vlastný (aj variabilný) font z DataURL do `document.fonts`
 * a zaregistruje plný rozsah hrúbky `weight: '100 900'` pre Canvas 2D.
 */
export async function loadCustomFontFromDataUrl(dataUrl, fileName = 'custom-font') {
  if (!dataUrl || typeof dataUrl !== 'string') return '';
  const key = `${quickHashStr(dataUrl).toString(36)}_${dataUrl.length}`;
  if (loadedByHash.has(key)) return loadedByHash.get(key);

  const family = `StrbinaFont_${key}`;
  try {
    let face;
    try {
      face = new FontFace(family, `url(${dataUrl})`, { weight: '100 900', style: 'normal' });
      await face.load();
    } catch (_descErr) {
      face = new FontFace(family, `url(${dataUrl})`);
      await face.load();
    }
    document.fonts.add(face);
    loadedByHash.set(key, family);
    return family;
  } catch (err) {
    throw new Error(`Font "${fileName}" sa nepodarilo načítať: ${err?.message || 'neplatný formát'}`);
  }
}

/**
 * Prečíta File z `<input type="file">` ako DataURL a zaregistruje font.
 */
export function loadCustomFontFile(file) {
  return new Promise((resolve, reject) => {
    if (!file) { reject(new Error('Chýba súbor fontu.')); return; }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Súbor "${file.name}" sa nepodarilo prečítať.`));
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        const family = await loadCustomFontFromDataUrl(dataUrl, file.name);
        resolve({
          family,
          name: file.name,
          dataUrl
        });
      } catch (err) {
        reject(err);
      }
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Zabezpečí načítanie všetkých vlastných fontov v zásobníku vrstiev (po načítaní JSON v4 / Undo).
 */
export async function ensureLayerFontsLoaded(layers) {
  if (!Array.isArray(layers)) return;
  for (const lyr of layers) {
    const p = lyr?.params;
    if (lyr?.type === 'vector' && p?.vernierFontDataUrl) {
      try {
        const fam = await loadCustomFontFromDataUrl(p.vernierFontDataUrl, p.vernierFontName || 'font');
        if (fam) p.vernierFontFamily = fam;
      } catch (_err) {
        // Ignorujeme chybný font v staršej zálohe, ostane JetBrains Mono
      }
    }
    if (lyr?.type === 'matrix' && p?.typoFontDataUrl) {
      try {
        const fam = await loadCustomFontFromDataUrl(p.typoFontDataUrl, p.typoFontName || 'font');
        if (fam) p.typoFontFamily = fam;
      } catch (_err) {
        // Ignorujeme chybný font, ostane predvolený variabilný font
      }
    }
  }
}
