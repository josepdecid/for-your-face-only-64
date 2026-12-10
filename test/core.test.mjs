// Run with `npm test`. ROM-based tests use $GE_ROM or ./GoldenEye 007.z64 and are
// skipped when no ROM is present (e.g. in CI); the synthetic tests always run.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { GE } from '../src/characters.js';
import {
  GAME_HUFT_LIMIT, huftCount, inflateRaw, decodeTexture, encodeTexture,
  normalizeRom, checkRomHeader, allTextures,
} from '../src/core.js';

const ROM_PATH = process.env.GE_ROM || fileURLToPath(new URL('../GoldenEye 007.z64', import.meta.url));
const haveRom = fs.existsSync(ROM_PATH);

// Deterministic pseudo-random generator for test data.
function rng(seed) { return () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff; }

function syntheticFace(w, h, seed) {
  const r = rng(seed), px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4, d = Math.hypot((x - w / 2) / w, (y - h / 2) / h);
    px[i] = 200 - d * 150 + r() * 20; px[i + 1] = 150 - d * 120 + r() * 20; px[i + 2] = 120 - d * 100 + r() * 20; px[i + 3] = 255;
  }
  return px;
}

test('inflateRaw matches zlib on random and repetitive data', () => {
  const r = rng(7);
  for (const n of [0, 1, 100, 2048, 4096]) {
    const data = Buffer.from(Array.from({ length: n }, (_, i) => (i % 17 < 9 ? i & 255 : (r() * 256) | 0)));
    for (const level of [0, 1, 6, 9]) {
      const z = zlib.deflateRawSync(data, { level });
      assert.deepEqual(Buffer.from(inflateRaw(z, 0, Math.max(n, 1)).out), data);
    }
  }
});

test('huftCount reproduces gzip table sizes for the fixed Huffman code', () => {
  const ll = Array.from({ length: 288 }, (_, i) => (i < 144 ? 8 : i < 256 ? 9 : i < 280 ? 7 : 8));
  // gzip's inflate_fixed with bl=7: a 128-entry root table plus subtables for 8/9-bit codes.
  assert.ok(huftCount(ll, 7) > 128 && huftCount(ll, 7) < GAME_HUFT_LIMIT);
  assert.equal(huftCount(new Array(30).fill(5), 5), 33);
});

test('encodeTexture round-trips and respects the slot size', async () => {
  for (const [w, h, slot] of [[32, 64, 2300], [32, 64, 1600], [32, 32, 1200]]) {
    const px = syntheticFace(w, h, w + h + slot);
    const enc = await encodeTexture(px, w, h, 0x40, slot);
    assert.ok(enc.bytes.length <= slot, `fits ${slot}`);
    assert.ok(enc.hufts <= GAME_HUFT_LIMIT);
    const dec = decodeTexture(enc.bytes, 0);
    assert.equal(dec.w, w); assert.equal(dec.h, h);
    for (let i = 0; i < px.length; i += 4) assert.ok(Math.abs(dec.rgba[i] - px[i]) < 48, 'colour close to source');
  }
});

test('character table is well formed', () => {
  const ids = new Set();
  for (const c of GE.chars) {
    assert.ok(c.front.length >= 1, c.name);
    for (const t of [...c.front, ...c.sides]) { assert.equal(t.length, 5); ids.add(t[0]); }
  }
  assert.equal(allTextures().size, ids.size);
});

test('ROM: header and every face texture decode', { skip: !haveRom && 'no ROM found' }, () => {
  const { rom } = normalizeRom(new Uint8Array(fs.readFileSync(ROM_PATH)));
  assert.ok(checkRomHeader(rom).ok);
  for (const [id, t] of allTextures()) {
    const d = decodeTexture(rom, t[1]);
    assert.equal(d.w, t[3]); assert.equal(d.h, t[4]);
    assert.ok(d.end <= t[1] + t[2], `0x${id.toString(16)} stays in its slot`);
    assert.ok(d.maxHufts <= GAME_HUFT_LIMIT, `0x${id.toString(16)} original fits the game's table buffer`);
  }
});

test('ROM: patching every slot leaves all other bytes untouched', { skip: !haveRom && 'no ROM found' }, async () => {
  const { rom } = normalizeRom(new Uint8Array(fs.readFileSync(ROM_PATH)));
  const out = new Uint8Array(rom), inSlot = new Uint8Array(rom.length);
  let k = 0;
  for (const [, t] of allTextures()) {
    const [, off, slot, w, h] = t;
    const enc = await encodeTexture(syntheticFace(w, h, k++), w, h, rom[off], slot);
    out.set(enc.bytes, off); out.fill(0, off + enc.bytes.length, off + slot); inSlot.fill(1, off, off + slot);
    const d = decodeTexture(out, off);
    const z = zlib.inflateRawSync(out.subarray(off + 3 + 2 * d.n + 4, off + slot), { finishFlush: zlib.constants.Z_SYNC_FLUSH });
    assert.deepEqual(Buffer.from(z.subarray(0, w * h)), Buffer.from(d.indices), 'zlib agrees');
  }
  for (let i = 0; i < rom.length; i++) if (!inSlot[i]) assert.equal(out[i], rom[i]);
  assert.deepEqual(out.subarray(0, 0x101000), rom.subarray(0, 0x101000), 'boot checksum region untouched');
});
