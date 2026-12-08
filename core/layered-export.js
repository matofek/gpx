/* ==========================================================================
 * ŠTRBINA // GPX v2.13 — Natívny ZIP (PNG vrstvy) & PSD (8BPS) Encoder
 *
 * - buildZipBlob(entries): Štandardný PKZIP (STORE, CRC-32, UTF-8 názvy),
 *   okamžitý bez rekompresie už komprimovaných PNG súborov.
 * - buildPsdBlob(width, height, dpi, layersBottomToTop, compositeRgba):
 *   Plnohodnotný Adobe Photoshop .PSD (8BPS v1, RGB 8-bit, 4 kanály RGBA,
 *   PackBits RLE kompresia, orez vrstiev na presný bounding box, Unicode
 *   názvy vrstiev 'luni', krytie, blend módy a presné DPI v ResolutionInfo).
 * ========================================================================== */

const textEncoder = new TextEncoder();

/* --------------------------------------------------------------------------
 * 1. CRC-32 & PKZIP (STORE) ENCODER
 * -------------------------------------------------------------------------- */
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  }
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(date = new Date()) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime = ((date.getHours() & 0x1F) << 11) | ((date.getMinutes() & 0x3F) << 5) | ((date.getSeconds() >> 1) & 0x1F);
  const dosDate = (((year - 1980) & 0x7F) << 9) | (((date.getMonth() + 1) & 0x0F) << 5) | (date.getDate() & 0x1F);
  return { dosTime, dosDate };
}

/**
 * Zabalí pole `{ name: string, bytes: Uint8Array }` do štandardného ZIP Blobu.
 */
export function buildZipBlob(entries) {
  const { dosTime, dosDate } = dosDateTime();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = textEncoder.encode(entry.name);
    const data = entry.bytes instanceof Uint8Array ? entry.bytes : new Uint8Array(entry.bytes);
    const crc = crc32(data);
    const size = data.length;

    // Local File Header (30 B + name)
    const lh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lh.buffer);
    lv.setUint32(0, 0x04034B50, true);      // PK
    lv.setUint16(4, 20, true);              // version needed: 2.0
    lv.setUint16(6, 0x0800, true);          // UTF-8 filename flag
    lv.setUint16(8, 0, true);               // compression: 0 (STORE)
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lh.set(nameBytes, 30);

    localParts.push(lh, data);

    // Central Directory Header (46 B + name)
    const ch = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(ch.buffer);
    cv.setUint32(0, 0x02014B50, true);      // PK
    cv.setUint16(4, 20, true);              // version made by
    cv.setUint16(6, 20, true);              // version needed
    cv.setUint16(8, 0x0800, true);          // UTF-8 flag
    cv.setUint16(10, 0, true);              // STORE
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    ch.set(nameBytes, 46);

    centralParts.push(ch);
    offset += lh.length + size;
  }

  let cdSize = 0;
  for (const c of centralParts) cdSize += c.length;

  // End of Central Directory (22 B)
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054B50, true);        // PK
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, eocd], { type: 'application/zip' });
}

/* --------------------------------------------------------------------------
 * 2. ADOBE PHOTOSHOP PSD (8BPS v1) ENCODER WITH PACKBITS RLE + LUNI + DPI
 * -------------------------------------------------------------------------- */
const PSD_BLEND_KEYS = {
  'source-over': 'norm',
  'multiply':    'mul ',
  'screen':      'scrn',
  'lighter':     'lddg',
  'overlay':     'over',
  'lighten':     'lite',
  'difference':  'diff'
};

function writeAscii(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i) & 0x7F);
  }
}

function toAsciiSafe(str) {
  return String(str || 'Vrstva')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7E]/g, '_')
    .slice(0, 120) || 'Vrstva';
}

/** PackBits RLE kompresia jedného riadku kanála (vracia Uint8Array) */
function packBitsRow(src, start, len) {
  // Najhorší prípad je ~1.01× dĺžky + 2 B
  const out = new Uint8Array(len + Math.ceil(len / 128) + 4);
  let outPos = 0;
  let i = 0;

  while (i < len) {
    // Skontrolujeme opakovanie (run >= 3 rovnaké bajty)
    let runLen = 1;
    const v0 = src[start + i];
    while (runLen < 128 && i + runLen < len && src[start + i + runLen] === v0) {
      runLen += 1;
    }

    if (runLen >= 3) {
      out[outPos++] = (257 - runLen) & 0xFF; // -(runLen - 1) v int8
      out[outPos++] = v0;
      i += runLen;
    } else {
      // Literálový úsek (max 128 bajtov), prerušíme pred run >= 3
      const litStart = i;
      i += runLen;
      while (i - litStart < 128 && i < len) {
        if (i + 2 < len && src[start + i] === src[start + i + 1] && src[start + i] === src[start + i + 2]) {
          break;
        }
        i += 1;
      }
      const litLen = i - litStart;
      out[outPos++] = (litLen - 1) & 0xFF;
      for (let k = 0; k < litLen; k++) {
        out[outPos++] = src[start + litStart + k];
      }
    }
  }
  return out.subarray(0, outPos);
}

/**
 * Nájde tesný bounding box nepriehľadných pixelov (alpha > 0) a zakóduje 4 kanály (-1, 0, 1, 2) do RLE.
 */
export function encodeCanvasToPsdLayer(canvas, meta) {
  const W = canvas.width;
  const H = canvas.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const rgba = ctx.getImageData(0, 0, W, H).data;

  let minX = W, minY = H, maxX = -1, maxY = -1;
  for (let y = 0; y < H; y++) {
    const rowOff = y * W * 4;
    for (let x = 0; x < W; x++) {
      if (rgba[rowOff + x * 4 + 3] > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  const isEmpty = maxX < minX || maxY < minY;
  const left = isEmpty ? 0 : minX;
  const top = isEmpty ? 0 : minY;
  const right = isEmpty ? 0 : (maxX + 1);
  const bottom = isEmpty ? 0 : (maxY + 1);
  const bw = right - left;
  const bh = bottom - top;

  // Kanály v poradí: -1 (Alpha), 0 (Red), 1 (Green), 2 (Blue)
  const channelDefs = [
    { id: -1, offset: 3 },
    { id: 0,  offset: 0 },
    { id: 1,  offset: 1 },
    { id: 2,  offset: 2 }
  ];

  const channels = [];
  const rowBuf = bw > 0 ? new Uint8Array(bw) : null;

  for (const ch of channelDefs) {
    if (isEmpty) {
      // Prázdna vrstva: len 2-bajtová hlavička kompresie = 0 (RAW)
      const emptyBytes = new Uint8Array(2);
      channels.push({ id: ch.id, data: emptyBytes });
      continue;
    }

    const rowCounts = new Uint16Array(bh);
    const encodedRows = new Array(bh);
    let totalBody = 0;

    for (let ry = 0; ry < bh; ry++) {
      const srcRow = ((top + ry) * W + left) * 4 + ch.offset;
      for (let rx = 0; rx < bw; rx++) {
        rowBuf[rx] = rgba[srcRow + rx * 4];
      }
      const enc = packBitsRow(rowBuf, 0, bw);
      encodedRows[ry] = enc;
      rowCounts[ry] = enc.length;
      totalBody += enc.length;
    }

    // 2 B compression (1=RLE) + 2*bh B row lengths + body
    const out = new Uint8Array(2 + bh * 2 + totalBody);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, 1, false); // RLE
    for (let ry = 0; ry < bh; ry++) {
      dv.setUint16(2 + ry * 2, rowCounts[ry], false);
    }
    let pos = 2 + bh * 2;
    for (let ry = 0; ry < bh; ry++) {
      out.set(encodedRows[ry], pos);
      pos += encodedRows[ry].length;
    }
    channels.push({ id: ch.id, data: out });
  }

  return {
    name: String(meta?.name || 'Vrstva'),
    opacity: Math.max(0, Math.min(255, Math.round(((meta?.opacity ?? 100) / 100) * 255))),
    blendMode: meta?.blendMode || 'source-over',
    visible: meta?.visible !== false,
    top, left, bottom, right,
    channels
  };
}

/** Zostaví PSD blok ResolutionInfo (8BIM 0x03ED) s presným DPI pre B1 tlač */
function buildImageResourcesBlock(dpi = 150) {
  const safeDpi = Math.max(72, Math.min(600, Math.round(dpi || 150)));
  // 4 ('8BIM') + 2 (1005) + 2 (empty name) + 4 (size=16) + 16 (data) = 28 bytes
  const buf = new Uint8Array(28);
  const dv = new DataView(buf.buffer);
  writeAscii(dv, 0, '8BIM');
  dv.setUint16(4, 1005, false);             // ResolutionInfo ID
  dv.setUint16(6, 0, false);                // Pascal string len 0 + pad
  dv.setUint32(8, 16, false);               // data length
  dv.setUint32(12, safeDpi << 16, false);   // hRes (16.16 fixed)
  dv.setUint16(16, 1, false);               // hResUnit: pixels/inch
  dv.setUint16(18, 2, false);               // widthUnit: cm
  dv.setUint32(20, safeDpi << 16, false);   // vRes (16.16 fixed)
  dv.setUint16(24, 1, false);               // vResUnit: pixels/inch
  dv.setUint16(26, 2, false);               // heightUnit: cm
  return buf;
}

/** Zostaví binárny Layer Record pre jednu vrstvu (vrátane Unicode názvu 'luni') */
function buildLayerRecordBytes(layer) {
  const asciiName = toAsciiSafe(layer.name);
  const nameLen = Math.min(255, asciiName.length);
  const pascalTotal = Math.ceil((1 + nameLen) / 4) * 4;

  // Additional Layer Info: '8BIM' 'luni' (UTF-16BE Unicode name pre slovenské znaky)
  const uniStr = String(layer.name || 'Vrstva').slice(0, 128);
  const luniPayloadLen = 4 + uniStr.length * 2;
  const luniPaddedLen = (luniPayloadLen + 3) & ~3;
  const luniTotal = 12 + luniPaddedLen; // '8BIM'(4) + 'luni'(4) + len(4) + payload

  const extraLen = 4 + 4 + pascalTotal + luniTotal;
  const chCount = layer.channels.length;
  const recSize = 16 + 2 + chCount * 6 + 4 + 4 + 4 + 4 + extraLen;

  const buf = new Uint8Array(recSize);
  const dv = new DataView(buf.buffer);
  let p = 0;

  dv.setInt32(p, layer.top, false); p += 4;
  dv.setInt32(p, layer.left, false); p += 4;
  dv.setInt32(p, layer.bottom, false); p += 4;
  dv.setInt32(p, layer.right, false); p += 4;

  dv.setUint16(p, chCount, false); p += 2;
  for (const ch of layer.channels) {
    dv.setInt16(p, ch.id, false); p += 2;
    dv.setUint32(p, ch.data.length, false); p += 4;
  }

  writeAscii(dv, p, '8BIM'); p += 4;
  writeAscii(dv, p, PSD_BLEND_KEYS[layer.blendMode] || 'norm'); p += 4;

  dv.setUint8(p++, layer.opacity & 0xFF);
  dv.setUint8(p++, 0); // clipping = base
  dv.setUint8(p++, layer.visible ? 0x00 : 0x02);
  dv.setUint8(p++, 0); // filler

  dv.setUint32(p, extraLen, false); p += 4;
  dv.setUint32(p, 0, false); p += 4; // layer mask data = 0
  dv.setUint32(p, 0, false); p += 4; // layer blending ranges = 0

  // Pascal string padded to 4 bytes
  dv.setUint8(p, nameLen);
  for (let i = 0; i < nameLen; i++) dv.setUint8(p + 1 + i, asciiName.charCodeAt(i));
  p += pascalTotal;

  // Unicode layer name ('luni')
  writeAscii(dv, p, '8BIM'); p += 4;
  writeAscii(dv, p, 'luni'); p += 4;
  dv.setUint32(p, luniPaddedLen, false); p += 4;
  dv.setUint32(p, uniStr.length, false);
  for (let i = 0; i < uniStr.length; i++) {
    dv.setUint16(p + 4 + i * 2, uniStr.charCodeAt(i), false);
  }

  return buf;
}

/** Zakóduje finálnu zlúčenú (composite) sekciu PSD do PackBits RLE (R, G, B, A) */
function encodeCompositeImageSection(compositeCanvas, width, height) {
  const ctx = compositeCanvas.getContext('2d', { willReadFrequently: true });
  const rgba = ctx.getImageData(0, 0, width, height).data;

  // V Image Data sekcii idú najprv všetky dĺžky riadkov pre všetky 4 kanály: 4 * height * uint16
  const totalRows = 4 * height;
  const rowCounts = new Uint16Array(totalRows);
  const chunks = [];
  const rowBuf = new Uint8Array(width);
  let rowIdx = 0;

  for (let ch = 0; ch < 4; ch++) {
    for (let y = 0; y < height; y++) {
      const srcRow = y * width * 4 + ch;
      for (let x = 0; x < width; x++) {
        rowBuf[x] = rgba[srcRow + x * 4];
      }
      const enc = packBitsRow(rowBuf, 0, width);
      rowCounts[rowIdx++] = enc.length;
      chunks.push(enc);
    }
  }

  const header = new Uint8Array(2 + totalRows * 2);
  const dv = new DataView(header.buffer);
  dv.setUint16(0, 1, false); // RLE
  for (let i = 0; i < totalRows; i++) {
    dv.setUint16(2 + i * 2, rowCounts[i], false);
  }
  return [header, ...chunks];
}

/**
 * Zostaví kompletný Adobe Photoshop .PSD Blob z predzakódovaných vrstiev (zdola nahor).
 */
export function buildPsdBlob(width, height, dpi, encodedLayersBottomToTop, compositeCanvas) {
  const parts = [];

  // 1. File Header (26 bytes)
  const header = new Uint8Array(26);
  const hv = new DataView(header.buffer);
  writeAscii(hv, 0, '8BPS');
  hv.setUint16(4, 1, false);       // version 1
  hv.setUint16(12, 4, false);      // 4 channels (RGBA)
  hv.setUint32(14, height, false);
  hv.setUint32(18, width, false);
  hv.setUint16(22, 8, false);      // 8-bit
  hv.setUint16(24, 3, false);      // RGB mode
  parts.push(header);

  // 2. Color Mode Data (0 bytes)
  parts.push(new Uint8Array(4));

  // 3. Image Resources (ResolutionInfo DPI)
  const resBlock = buildImageResourcesBlock(dpi);
  const resLen = new Uint8Array(4);
  new DataView(resLen.buffer).setUint32(0, resBlock.length, false);
  parts.push(resLen, resBlock);

  // 4. Layer and Mask Information Section
  const layerRecords = encodedLayersBottomToTop.map(buildLayerRecordBytes);
  let layerInfoSize = 2; // layer count (int16)
  for (const rec of layerRecords) layerInfoSize += rec.length;
  for (const lyr of encodedLayersBottomToTop) {
    for (const ch of lyr.channels) layerInfoSize += ch.data.length;
  }
  const padLayerInfo = (layerInfoSize % 2 !== 0) ? 1 : 0;
  const paddedLayerInfoSize = layerInfoSize + padLayerInfo;
  // Total Layer & Mask section: 4 (layerInfoLen) + paddedLayerInfoSize + 4 (globalMaskLen = 0)
  const lmiTotalSize = 4 + paddedLayerInfoSize + 4;

  const lmiHeader = new Uint8Array(10);
  const lmv = new DataView(lmiHeader.buffer);
  lmv.setUint32(0, lmiTotalSize, false);
  lmv.setUint32(4, paddedLayerInfoSize, false);
  // Záporný počet vrstiev (-N) signalizuje Photoshopu, že 4. kanál zloženého obrazu je alfa
  lmv.setInt16(8, -encodedLayersBottomToTop.length, false);
  parts.push(lmiHeader);

  for (const rec of layerRecords) parts.push(rec);
  for (const lyr of encodedLayersBottomToTop) {
    for (const ch of lyr.channels) parts.push(ch.data);
  }
  if (padLayerInfo) parts.push(new Uint8Array(1));
  parts.push(new Uint8Array(4)); // Global layer mask info length = 0

  // 5. Image Data Section (zlúčený náhľad dokumentu v PackBits RLE)
  const compParts = encodeCompositeImageSection(compositeCanvas, width, height);
  for (const cp of compParts) parts.push(cp);

  return new Blob(parts, { type: 'application/octet-stream' });
}

/** Stiahne ľubovoľný Blob do prehliadača */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 6000);
}
