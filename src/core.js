// Pure logic, no DOM: ROM format, texture codec, palette quantizer.
// Runs in the browser and in Node (see test/core.test.mjs).

import { GE } from './characters.js';

// Pure logic (no DOM): ROM format, texture codec, quantizer. Testable in Node.


const LBASE = [3,4,5,6,7,8,9,10,11,13,15,17,19,23,27,31,35,43,51,59,67,83,99,115,131,163,195,227,258];
const LEXT  = [0,0,0,0,0,0,0,0,1,1,1,1,2,2,2,2,3,3,3,3,4,4,4,4,5,5,5,5,0];
const DBASE = [1,2,3,4,5,7,9,13,17,25,33,49,65,97,129,193,257,385,513,769,1025,1537,2049,3073,4097,6145,8193,12289,16385,24577];
const DEXT  = [0,0,0,0,1,1,2,2,3,3,4,4,5,5,6,6,7,7,8,8,9,9,10,10,11,11,12,12,13,13];
const CLORDER = [16,17,18,0,8,7,9,6,10,5,11,4,12,3,13,2,14,1,15];

// The game's inflate (gzip 1.2.4) builds Huffman lookup tables in a fixed
// 0x2100-byte stack buffer = 1056 table entries, with no bounds check.
// This counts exactly how many entries gzip's huft_build would allocate.
export const GAME_HUFT_LIMIT = 1056;
export function huftCount(lengths, m) {
  const BMAX = 16, n = lengths.length;
  const c = new Int32Array(BMAX + 1);
  for (let i = 0; i < n; i++) c[lengths[i]]++;
  if (c[0] === n) return 0;
  let l = m, j, i, k;
  for (j = 1; j <= BMAX; j++) if (c[j]) break;
  k = j;
  if (l < j) l = j;
  for (i = BMAX; i; i--) if (c[i]) break;
  const g = i;
  if (l > i) l = i;
  let y;
  for (y = 1 << j; j < i; j++, y <<= 1) if ((y -= c[j]) < 0) return Infinity;
  if ((y -= c[i]) < 0) return Infinity;
  c[i] += y;
  const x = new Int32Array(BMAX + 1);
  let h = -1, w = -l, z = 0, total = 0;
  i = 0;
  for (; k <= g; k++) {
    let a = c[k];
    while (a--) {
      while (k > w + l) {
        h++; w += l;
        z = (g - w) > l ? l : (g - w);
        let f;
        if ((f = 1 << (j = k - w)) > a + 1) {
          f -= a + 1;
          let xp = k;
          if (j < z) while (++j < z) { if ((f <<= 1) <= c[++xp]) break; f -= c[xp]; }
        }
        z = 1 << j;
        total += z + 1;
        if (h) x[h] = i;
      }
      // backwards increment the k-bit code i
      for (j = 1 << (k - 1); i & j; j >>= 1) i ^= j;
      i ^= j;
      while ((i & ((1 << w) - 1)) !== x[h]) { h--; w -= l; }
    }
  }
  return total;
}

// Raw DEFLATE decoder. Returns {out, end, maxHufts}.
export function inflateRaw(src, pos, maxOut) {
  const out = new Uint8Array(maxOut);
  let op = 0, bitbuf = 0, bitcnt = 0, maxHufts = 0;
  function bits(n) {
    while (bitcnt < n) {
      if (pos >= src.length) throw new Error('inflate: unexpected end of data');
      bitbuf |= src[pos++] << bitcnt; bitcnt += 8;
    }
    const v = bitbuf & ((1 << n) - 1);
    bitbuf >>>= n; bitcnt -= n;
    return v;
  }
  function table(lengths) {
    const counts = new Uint16Array(16), offs = new Uint16Array(16), syms = new Uint16Array(lengths.length);
    for (const L of lengths) counts[L]++;
    counts[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) syms[offs[lengths[i]]++] = i;
    return { counts, syms };
  }
  function sym(t) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const c = t.counts[len];
      if (code - c < first) return t.syms[index + (code - first)];
      index += c; first += c; first <<= 1; code <<= 1;
    }
    throw new Error('inflate: bad code');
  }
  function put(b) { if (op >= maxOut) throw new Error('inflate: output too large'); out[op++] = b; }
  let last;
  do {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitbuf = 0; bitcnt = 0;
      const len = src[pos] | (src[pos + 1] << 8); pos += 4;
      for (let i = 0; i < len; i++) put(src[pos++]);
      continue;
    }
    let lt, dt;
    if (type === 1) {
      const ll = new Uint8Array(288);
      for (let i = 0; i < 288; i++) ll[i] = i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8;
      const dl = new Uint8Array(30).fill(5);
      lt = table(ll); dt = table(dl);
      maxHufts = Math.max(maxHufts, huftCount(ll, 7) + huftCount(dl, 5));
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CLORDER[i]] = bits(3);
      const ct = table(cl);
      const lens = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist;) {
        const s = sym(ct);
        if (s < 16) lens[i++] = s;
        else if (s === 16) { if (!i) throw new Error('inflate: bad repeat'); const p = lens[i - 1]; for (let r = 3 + bits(2); r--;) lens[i++] = p; }
        else if (s === 17) { for (let r = 3 + bits(3); r--;) lens[i++] = 0; }
        else { for (let r = 11 + bits(7); r--;) lens[i++] = 0; }
      }
      const ll = lens.subarray(0, hlit), dl = lens.subarray(hlit);
      lt = table(ll); dt = table(dl);
      maxHufts = Math.max(maxHufts, huftCount(cl, 7) + huftCount(ll, 9) + huftCount(dl, 6));
    } else throw new Error('inflate: bad block type');
    for (;;) {
      const s = sym(lt);
      if (s < 256) put(s);
      else if (s === 256) break;
      else {
        const li = s - 257, len = LBASE[li] + bits(LEXT[li]);
        const di = sym(dt), dist = DBASE[di] + bits(DEXT[di]);
        if (dist > op) throw new Error('inflate: bad distance');
        for (let i = 0; i < len; i++) put(out[op - dist]);
      }
    }
  } while (!last);
  return { out: out.subarray(0, op), end: pos, maxHufts };
}

export function c5551(c) {
  const r = (c >> 11) & 31, g = (c >> 6) & 31, b = (c >> 1) & 31;
  return [(r << 3) | (r >> 2), (g << 3) | (g >> 2), (b << 3) | (b >> 2), (c & 1) ? 255 : 0];
}

// Decode a zlib-type paletted texture (format 9 = RGBA16 palette, 8-bit indices).
// Returns pixels top-to-bottom (the ROM stores rows bottom-to-top).
export function decodeTexture(buf, off) {
  const flags = buf[off];
  if (!(flags & 0x40)) throw new Error('not a zlib texture');
  if (buf[off + 1] !== 9) throw new Error('unexpected texture format ' + buf[off + 1]);
  const n = buf[off + 2] + 1;
  const pal = [];
  for (let i = 0; i < n; i++) pal.push(c5551((buf[off + 3 + 2 * i] << 8) | buf[off + 4 + 2 * i]));
  const p = off + 3 + 2 * n;
  const w = buf[p], h = buf[p + 1];
  if (!w || !h || w * h > 4096) throw new Error('bad texture size');
  if (buf[p + 2] !== 0x11 || buf[p + 3] !== 0x72) throw new Error('missing 1172 header');
  const inf = inflateRaw(buf, p + 4, w * h);
  if (inf.out.length !== w * h) throw new Error('short texture data');
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const ci = inf.out[(h - 1 - y) * w + x];
    if (ci >= n) throw new Error('palette index out of range');
    const c = pal[ci], o = (y * w + x) * 4;
    rgba[o] = c[0]; rgba[o + 1] = c[1]; rgba[o + 2] = c[2]; rgba[o + 3] = c[3];
  }
  return { flags, w, h, n, rgba, indices: inf.out, end: inf.end, maxHufts: inf.maxHufts };
}

// Median-cut quantizer in RGB555 space with one optional transparent entry.
export function quantize(rgba, w, h, maxColors) {
  const N = w * h, keys = new Int32Array(N), hist = new Map();
  let hasT = false;
  for (let i = 0; i < N; i++) {
    if (rgba[i * 4 + 3] < 128) { keys[i] = -1; hasT = true; continue; }
    const k = ((rgba[i * 4] >> 3) << 10) | ((rgba[i * 4 + 1] >> 3) << 5) | (rgba[i * 4 + 2] >> 3);
    keys[i] = k; hist.set(k, (hist.get(k) || 0) + 1);
  }
  const budget = Math.max(1, maxColors - (hasT ? 1 : 0));
  const cols = [...hist].map(([k, c]) => ({ r: k >> 10, g: (k >> 5) & 31, b: k & 31, c }));
  let boxes = [cols];
  const range = (bx, ch) => { let lo = 99, hi = -1; for (const e of bx) { if (e[ch] < lo) lo = e[ch]; if (e[ch] > hi) hi = e[ch]; } return hi - lo; };
  while (boxes.length < budget) {
    let best = -1, bestScore = 0, bestCh = 'r';
    boxes.forEach((bx, bi) => {
      if (bx.length < 2) return;
      let tot = 0; for (const e of bx) tot += e.c;
      for (const [ch, wgt] of [['r', 1.0], ['g', 1.2], ['b', 0.9]]) {
        const s = range(bx, ch) * wgt * Math.sqrt(tot);
        if (s > bestScore) { bestScore = s; best = bi; bestCh = ch; }
      }
    });
    if (best < 0) break;
    const bx = boxes[best].slice().sort((a, b) => a[bestCh] - b[bestCh]);
    let tot = 0; for (const e of bx) tot += e.c;
    let acc = 0, cut = 1;
    for (let i = 0; i < bx.length - 1; i++) { acc += bx[i].c; if (acc >= tot / 2) { cut = i + 1; break; } cut = i + 1; }
    boxes.splice(best, 1, bx.slice(0, cut), bx.slice(cut));
  }
  const pal = [];
  if (hasT) pal.push({ r: 0, g: 0, b: 0, a: 0 });
  for (const bx of boxes) {
    if (!bx.length) continue;
    let r = 0, g = 0, b = 0, t = 0;
    for (const e of bx) { r += e.r * e.c; g += e.g * e.c; b += e.b * e.c; t += e.c; }
    pal.push({ r: Math.round(r / t), g: Math.round(g / t), b: Math.round(b / t), a: 1 });
  }
  if (!pal.length) pal.push({ r: 0, g: 0, b: 0, a: 0 });
  const first = hasT ? 1 : 0, cache = new Map(), idx = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    const k = keys[i];
    if (k < 0) { idx[i] = 0; continue; }
    let v = cache.get(k);
    if (v === undefined) {
      const r = k >> 10, g = (k >> 5) & 31, b = k & 31;
      let bd = Infinity;
      for (let j = first; j < pal.length; j++) {
        const dr = pal[j].r - r, dg = pal[j].g - g, db = pal[j].b - b;
        const d = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
        if (d < bd) { bd = d; v = j; }
      }
      cache.set(k, v);
    }
    idx[i] = v;
  }
  const palette = new Uint16Array(pal.map(p => (p.r << 11) | (p.g << 6) | (p.b << 1) | p.a));
  return { palette, indices: idx };
}

export async function deflateRawBytes(u8) {
  const cs = new CompressionStream('deflate-raw');
  const wr = cs.writable.getWriter();
  wr.write(u8); wr.close();
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

// Encode top-to-bottom RGBA into the game's texture format, fitting in `slot` bytes.
// Lowers the palette size until it fits, then re-decodes the result to check it.
export async function encodeTexture(rgba, w, h, flags, slot) {
  const tries = [256, 224, 192, 160, 128, 112, 96, 80, 64, 48, 32, 24, 16, 8];
  for (const maxC of tries) {
    const q = quantize(rgba, w, h, maxC);
    const n = q.palette.length;
    const rows = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) rows.set(q.indices.subarray(y * w, (y + 1) * w), (h - 1 - y) * w);
    const z = await deflateRawBytes(rows);
    const total = 3 + 2 * n + 4 + z.length;
    if (total > slot) continue;
    const out = new Uint8Array(total);
    out[0] = flags; out[1] = 9; out[2] = n - 1;
    for (let i = 0; i < n; i++) { out[3 + 2 * i] = q.palette[i] >> 8; out[4 + 2 * i] = q.palette[i] & 255; }
    let p = 3 + 2 * n;
    out[p++] = w; out[p++] = h; out[p++] = 0x11; out[p++] = 0x72;
    out.set(z, p);
    // Verify: decode exactly as the game would, and check the table-size limit.
    const chk = decodeTexture(out, 0);
    if (chk.maxHufts > GAME_HUFT_LIMIT) continue;
    for (let i = 0; i < w * h; i++) if (chk.indices[i] !== rows[i]) throw new Error('round-trip mismatch');
    return { bytes: out, colors: n, hufts: chk.maxHufts };
  }
  throw new Error('could not fit texture in its slot');
}

export function normalizeRom(u8) {
  const magic = ((u8[0] << 24) | (u8[1] << 16) | (u8[2] << 8) | u8[3]) >>> 0;
  const out = new Uint8Array(u8);
  if (magic === 0x80371240) return { rom: out, format: 'z64' };
  if (magic === 0x37804012) { for (let i = 0; i + 1 < out.length; i += 2) { const t = out[i]; out[i] = out[i + 1]; out[i + 1] = t; } return { rom: out, format: 'v64' }; }
  if (magic === 0x40123780) { for (let i = 0; i + 3 < out.length; i += 4) { let t = out[i]; out[i] = out[i + 3]; out[i + 3] = t; t = out[i + 1]; out[i + 1] = out[i + 2]; out[i + 2] = t; } return { rom: out, format: 'n64' }; }
  throw new Error('This does not look like an N64 ROM.');
}

export function checkRomHeader(rom) {
  const name = String.fromCharCode(...rom.subarray(0x20, 0x34)).trim();
  const code = String.fromCharCode(...rom.subarray(0x3b, 0x3f));
  return { name, code, rev: rom[0x3f], ok: name === 'GOLDENEYE' && code === 'NGEE' && rom[0x3f] === 0 };
}

export function allTextures() {
  const m = new Map();
  for (const c of GE.chars) for (const t of [...c.front, ...c.sides]) m.set(t[0], t);
  return m;
}
