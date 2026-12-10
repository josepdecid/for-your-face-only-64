// Run with `npm test`. The synthetic tests build a tiny model by hand and always
// run; the ROM tests use $GE_ROM or ./GoldenEye 007.z64 and are skipped without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { GE } from '../src/characters.js';
import { normalizeRom } from '../src/core.js';
import { parseModel, faceMeshes, buildHead, readHeadModel, decodeExtraTexture } from '../src/headmodel.js';

const ROM_PATH = process.env.GE_ROM || fileURLToPath(new URL('../GoldenEye 007.z64', import.meta.url));
const haveRom = fs.existsSync(ROM_PATH);

// A hand-made model image: one texture (id 0x123, 32x64), a root node, and
// whatever display-list nodes `nodes` asks for.
// Layout: texture entry, then the nodes, then each node's data, vertices and list.
function makeModel(nodes) {
  const buf = new Uint8Array(0x400), dv = new DataView(buf.buffer);
  const P = o => 0x05000000 + o;
  dv.setUint32(0, 0x123); buf[4] = 32; buf[5] = 64;            // texture table: one entry, 12 bytes
  const rec = new Map();                                       // node name -> its record offset
  let at = 12;
  for (const n of nodes) { rec.set(n.name, at); at += 0x18; }
  let tail = at;
  for (const n of nodes) {
    const o = rec.get(n.name);
    dv.setUint16(o, n.type);
    if (n.parent) dv.setUint32(o + 8, P(rec.get(n.parent)));
    if (n.next) dv.setUint32(o + 0x0c, P(rec.get(n.next)));
    if (n.prev) dv.setUint32(o + 0x10, P(rec.get(n.prev)));
    if (n.child) dv.setUint32(o + 0x14, P(rec.get(n.child)));
    if (n.type !== 0x18) { dv.setUint32(o + 4, P(tail)); tail += 0x10; continue; }
    const data = tail, verts = tail + 0x10, list = verts + n.verts.length * 16;
    dv.setUint32(o + 4, P(data));
    dv.setUint32(data, P(list)); dv.setUint32(data + 8, P(verts)); dv.setInt16(data + 0x0c, n.verts.length);
    n.verts.forEach((v, i) => {
      const a = verts + i * 16;
      dv.setInt16(a, v.pos[0]); dv.setInt16(a + 2, v.pos[1]); dv.setInt16(a + 4, v.pos[2]);
      dv.setInt16(a + 8, v.st[0]); dv.setInt16(a + 10, v.st[1]);
      buf.set(v.col, a + 12);
    });
    n.dl.forEach(([w0, w1], i) => { dv.setUint32(list + i * 8, w0); dv.setUint32(list + i * 8 + 4, w1); });
    tail = list + n.dl.length * 8;
  }
  return buf.subarray(0, tail);
}

const V = (x, y, z, s, t, c = 255) => ({ pos: [x, y, z], st: [s * 32, t * 32], col: [c, c, c, 255] });
const verts = [V(0, 0, 0, 0, 0), V(10, 0, 0, 32, 0), V(10, 10, 0, 32, 32), V(0, 10, 0, 0, 32, 128)];
const dl = [
  [0xb7000000, 0x2000],                       // cull back
  [0xc0080003, 0x123],                        // texture 0x123
  [0x04300040, 0x04000000],                   // 4 vertices into slots 0..3
  [0xbf000000, 0x00000a14],                   // one triangle: 0, 1, 2
  [0xb1000000 | 0x0123, 0x12 << 24 | 0x23 << 16 | 0x30 << 8 | 0x01], // four triangles
  [0xb8000000, 0],
];

test('parseModel reads vertices, the texture table and both triangle commands', () => {
  const m = parseModel(makeModel([{ name: 'a', type: 0x18, verts, dl }]));
  assert.deepEqual(m.textures, [{ id: 0x123, w: 32, h: 64, wrapS: 0, wrapT: 0 }]);
  assert.equal(m.meshes.length, 1);
  const me = m.meshes[0];
  assert.equal(me.tex, 0x123); assert.equal(me.cullBack, true);
  assert.equal(me.pos.length / 3, 4);
  assert.deepEqual([...me.pos.subarray(3, 6)], [10, 0, 0]);
  assert.deepEqual([...me.uv.subarray(2, 4)], [32, 0]);          // texels, not fractions
  assert.deepEqual([...me.col.subarray(12, 16)], [128, 128, 128, 255]);
  // G_TRI1 is (0,1,2). G_TRI4 stores each triangle as a nibble plus a byte; the
  // byte's two halves are in the opposite order, which keeps every face counter-clockwise.
  assert.equal(me.idx.length, 15);
  assert.deepEqual([...me.idx.subarray(0, 3)], [0, 1, 2]);
  assert.deepEqual([...me.idx.subarray(3, 6)], [0, 2, 1]);       // nibble 0, byte 0x12
  assert.deepEqual([...me.idx.subarray(6, 9)], [1, 3, 2]);       // nibble 1, byte 0x23
  assert.deepEqual([...me.idx.subarray(9, 12)], [2, 0, 3]);      // nibble 2, byte 0x30
  assert.deepEqual([...me.idx.subarray(12, 15)], [3, 1, 0]);     // nibble 3, byte 0x01
});

test('parseModel notes double-sided lists', () => {
  const open = dl.slice();
  open[0] = [0xb6000000, 0x2000];                                // clear the cull bit
  const m = parseModel(makeModel([{ name: 'a', type: 0x18, verts, dl: open }]));
  assert.equal(m.meshes[0].cullBack, false);
});

test('level-of-detail copies are skipped by faceMeshes', () => {
  const m = parseModel(makeModel([
    { name: 'lod1', type: 0x08, next: 'lod2', child: 'hi' },
    { name: 'hi', type: 0x18, parent: 'lod1', verts, dl },
    { name: 'lod2', type: 0x08, prev: 'lod1', child: 'lo' },
    { name: 'lo', type: 0x18, parent: 'lod2', verts, dl },
  ]));
  assert.equal(m.meshes.length, 2);
  assert.deepEqual(m.meshes.map(x => x.low), [false, true]);
  assert.equal(faceMeshes(m, [0x123]).length, 1);
  assert.equal(faceMeshes(m, [0x999]).length, 0, 'nodes that never show the face are left out');
});

test('buildHead scales into preview units, flips v and gives unit normals', () => {
  // A counter-clockwise quad in the xy plane, as two triangles: (0, 1, 2) and (0, 2, 3).
  const quad = [dl[0], dl[1], dl[2], [0xbf000000, 0x00000a14], [0xbf000000, 0x0000141e], [0xb8000000, 0]];
  const m = parseModel(makeModel([{ name: 'a', type: 0x18, verts, dl: quad }]));
  const h = buildHead(m, [0x123]);
  assert.deepEqual(h.textures, [0x123]);
  const p = h.parts[0];
  assert.ok(Math.abs(p.pos[0]) < 1 && Math.abs(p.pos[1]) < 1, 'preview-sized');
  assert.ok(Math.abs(p.uv[0]) < 1e-6 && Math.abs(p.uv[1] - 1) < 1e-6, 'texel (0,0) is the bottom-left of the image');
  assert.ok(Math.abs(p.uv[2 * 2 + 1] - 0.5) < 1e-6, 't = 32 of 64 rows is halfway up');
  for (let i = 0; i < 4; i++) assert.ok(Math.abs(Math.hypot(p.nrm[i * 3], p.nrm[i * 3 + 1], p.nrm[i * 3 + 2]) - 1) < 1e-5);
  assert.ok(p.nrm[2] > 0.99, 'a counter-clockwise quad in the xy plane faces +z');
});

test('ROM: every character has a head the preview can draw', { skip: !haveRom && 'no ROM found' }, () => {
  const { rom } = normalizeRom(new Uint8Array(fs.readFileSync(ROM_PATH)));
  const extra = new Map(GE.extra);
  for (const c of GE.chars) {
    const ids = [...c.front, ...c.sides].map(t => t[0]);
    assert.ok(c.model in GE.models, `${c.name} names a model`);
    const model = readHeadModel(rom, GE.models[c.model]);
    const head = buildHead(model, ids);
    assert.ok(head.parts.length > 0, `${c.name} has parts`);
    for (const id of ids) assert.ok(head.textures.includes(id), `${c.name} shows face texture 0x${id.toString(16)}`);
    for (const id of head.textures) if (!ids.includes(id)) assert.ok(extra.has(id), `${c.name}: 0x${id.toString(16)} is a known extra`);
    for (const p of head.parts) {
      const n = p.pos.length / 3;
      assert.ok(p.idx.length > 0 && p.idx.length % 3 === 0);
      for (const i of p.idx) assert.ok(i < n, 'index inside the part');
      // Textures wrap in the game, so coordinates may run past 0..1; they are never wild.
      for (const x of p.uv) assert.ok(Number.isFinite(x) && Math.abs(x) < 64, `${c.name}: uv ${x}`);
      assert.ok(Number.isInteger(p.wrapS) && Number.isInteger(p.wrapT));
      for (const v of p.pos) assert.ok(Math.abs(v) < 4, 'a head fits the preview');
    }
  }
});

test('ROM: head triangles wind counter-clockwise, as WebGL expects', { skip: !haveRom && 'no ROM found' }, () => {
  const { rom } = normalizeRom(new Uint8Array(fs.readFileSync(ROM_PATH)));
  for (const c of GE.chars) {
    const head = buildHead(readHeadModel(rom, GE.models[c.model]), [...c.front, ...c.sides].map(t => t[0]));
    let out = 0, inn = 0;
    for (const p of head.parts) {
      if (!p.cullBack) continue;
      for (let t = 0; t < p.idx.length; t += 3) {
        const [a, b, d] = [p.idx[t], p.idx[t + 1], p.idx[t + 2]].map(i => [p.pos[i * 3], p.pos[i * 3 + 1], p.pos[i * 3 + 2]]);
        const u = a.map((x, k) => b[k] - x), v = a.map((x, k) => d[k] - x);
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const ctr = [0, 1, 2].map(k => a[k] + b[k] + d[k]);
        if (n[0] * ctr[0] + n[1] * ctr[1] + n[2] * ctr[2] > 0) out++; else inn++;
      }
    }
    // Hair and ears fold inwards a little, but a wrong winding would flip nearly all of them.
    assert.ok(out > 3 * inn, `${c.name}: ${out} outward vs ${inn} inward`);
  }
});

test('ROM: extra textures decode or are reported as unreadable', { skip: !haveRom && 'no ROM found' }, () => {
  const { rom } = normalizeRom(new Uint8Array(fs.readFileSync(ROM_PATH)));
  let readable = 0;
  for (const [id, off] of GE.extra) {
    const t = decodeExtraTexture(rom, off);
    if (!t) continue;
    readable++;
    assert.equal(t.rgba.length, t.w * t.h * 4, `0x${id.toString(16)}`);
  }
  assert.ok(readable >= GE.extra.length - 3, 'only a handful of hair textures use a format we skip');
});
