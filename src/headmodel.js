// Reads the 3D head models out of the user's own ROM. Pure logic, no DOM; it
// runs in the browser and in Node (see test/headmodel.test.mjs).
//
// A head file is a gzip-style "1172" blob that inflates to an image meant to be
// loaded at segment 5 (every pointer is 0x05000000 + offset). It holds a texture
// table, a small tree of nodes, and for each display-list node an array of
// 16-byte N64 vertices plus the Fast3D-style display list that draws them.
// Only geometry is read: no mesh is stored in this repository.

import { inflateRaw, decodeTexture, c5551 } from './core.js';

const MAX_IMAGE = 0x20000;

// Decompress one model file at `offset` (a '1172' blob) into its segment-5 image.
export function inflateModel(rom, offset) {
  if (rom[offset] !== 0x11 || rom[offset + 1] !== 0x72) throw new Error('not a compressed model file');
  return inflateRaw(rom, offset + 2, MAX_IMAGE).out;
}

const NODE_SIZE = 0x18;
const T_LOD = 0x08, T_DL = 0x04, T_DL_PRIMARY = 0x16, T_DL_COLLISION = 0x18;

// Parse a decompressed model image.
// Returns { textures: [{ id, w, h, wrapS, wrapT }], meshes: [...] }. The wrap flags
// are the N64's: 0 repeats the texture, 1 mirrors it, 2 clamps it.
// Each mesh is the part of
// one display-list node drawn with one texture:
//   { node, low, tex, cullBack, pos: Float32Array(3n), uv: Float32Array(2n) in texels,
//     col: Uint8Array(4n), idx: Uint16Array }
// Positions are in the model's own units; `uv` is in texels (not yet divided by
// the texture size) with t counted upwards from the bottom row, as the game does.
export function parseModel(img) {
  const dv = new DataView(img.buffer, img.byteOffset, img.byteLength);
  const u32 = o => dv.getUint32(o), u16 = o => dv.getUint16(o);
  const seg = v => v & 0xffffff;
  const inside = (o, n = 4) => o >= 0 && o + n <= img.length;

  // Leading switch pointers, then the texture table, then the root node.
  let p = 0;
  while (inside(p) && (u32(p) >>> 24 === 5 || u32(p) === 0)) p += 4;
  const textures = [];
  while (inside(p, 12) && u32(p) > 0 && u32(p) < 0x1000 && img[p + 4] && img[p + 5]) {
    textures.push({ id: u32(p), w: img[p + 4], h: img[p + 5], wrapS: img[p + 9], wrapT: img[p + 10] });
    p += 12;
  }
  const root = p;
  if (!inside(root, NODE_SIZE)) throw new Error('model has no node tree');

  // Level-of-detail nodes (type 0x08) come as siblings, most detailed first;
  // anything under a later one is a cheaper copy of the first.
  const nodes = [];
  const seen = new Set();
  (function walk(o, low) {
    let lodSeen = false;
    while (o && inside(o, NODE_SIZE) && !seen.has(o)) {
      seen.add(o);
      const isLod = (u16(o) & 0xff) === T_LOD;
      nodes.push({ o, low: low || (isLod && lodSeen) });
      if (isLod) lodSeen = true;
      walk(seg(u32(o + 0x14)), nodes[nodes.length - 1].low);
      o = seg(u32(o + 0x0c));
    }
  })(root, false);

  const meshes = [];
  for (const { o, low } of nodes) {
    const type = u16(o) & 0xff, d = seg(u32(o + 4));
    let lists, vtx;
    if (type === T_DL) lists = [seg(u32(d)), seg(u32(d + 4))], vtx = seg(u32(d + 0x0c));
    else if (type === T_DL_COLLISION) lists = [seg(u32(d)), seg(u32(d + 4))], vtx = seg(u32(d + 8));
    else if (type === T_DL_PRIMARY) lists = [seg(u32(d + 8))], vtx = seg(u32(d + 4));
    else continue;
    for (const list of lists) if (list) for (const m of drawList(list, vtx)) meshes.push({ ...m, node: o, low });
  }
  return { textures, meshes };

  // Run one display list and gather its triangles per texture.
  function drawList(start, vtxBase) {
    const slots = new Array(32).fill(-1);   // vertex buffer slot -> index in the node's array
    const groups = new Map();               // `${tex}/${cull}` -> { tex, cullBack, map, verts, idx }
    let tex = -1, cullBack = false;

    const tri = (a, b, c) => {
      if (a < 0 || b < 0 || c < 0) return;
      const key = tex + '/' + cullBack;
      let g = groups.get(key);
      if (!g) groups.set(key, g = { tex, cullBack, map: new Map(), verts: [], idx: [] });
      for (const v of [a, b, c]) {
        let i = g.map.get(v);
        if (i === undefined) { i = g.verts.length; g.map.set(v, i); g.verts.push(v); }
        g.idx.push(i);
      }
    };

    const run = (o, depth) => {
      for (; inside(o, 8); o += 8) {
        const w0 = u32(o), w1 = u32(o + 4), op = w0 >>> 24;
        if (op === 0xb8) return;                                 // G_ENDDL
        if (op === 0x04) {                                       // G_VTX
          const n = ((w0 >>> 20) & 0xf) + 1, first = (w0 >>> 16) & 0xf;
          const base = seg(w1) >> 4;
          for (let i = 0; i < n; i++) slots[first + i] = base + i;
        } else if (op === 0xbf) {                                // G_TRI1
          tri(slots[((w1 >>> 16) & 0xff) / 10], slots[((w1 >>> 8) & 0xff) / 10], slots[(w1 & 0xff) / 10]);
        } else if (op === 0xb1) {                                // G_TRI4
          for (let k = 0; k < 4; k++) {
            const a = (w0 >>> (12 - 4 * k)) & 0xf, b = (w1 >>> (24 - 8 * k)) & 0xff;
            tri(slots[a], slots[b & 0xf], slots[b >> 4]);
          }
        } else if (op === 0xc0) {                                // G_SETTEX (Rare)
          tex = w1 & 0xfff;
        } else if (op === 0xb7) {                                // G_SETGEOMETRYMODE
          if (w1 & 0x2000) cullBack = true;
        } else if (op === 0xb6) {                                // G_CLEARGEOMETRYMODE
          if (w1 & 0x2000) cullBack = false;
        } else if (op === 0x06 && depth < 4) {                   // G_DL
          run(seg(w1), depth + 1);
          if ((w0 >>> 16) & 0xff) return;                        // a jump never returns
        }
      }
    };
    run(start, 0);

    const out = [];
    for (const g of groups.values()) {
      const n = g.verts.length;
      const m = { tex: g.tex, cullBack: g.cullBack, pos: new Float32Array(n * 3), uv: new Float32Array(n * 2), col: new Uint8Array(n * 4), idx: Uint16Array.from(g.idx) };
      g.verts.forEach((v, i) => {
        const a = vtxBase + v * 16;
        if (!inside(a, 16)) throw new Error('vertex outside the model file');
        m.pos.set([dv.getInt16(a), dv.getInt16(a + 2), dv.getInt16(a + 4)], i * 3);
        m.uv.set([dv.getInt16(a + 8) / 32, dv.getInt16(a + 10) / 32], i * 2);
        m.col.set(img.subarray(a + 12, a + 16), i * 4);
      });
      out.push(m);
    }
    return out;
  }
}

// The meshes that make up a character's head, given the texture ids of its
// face. Cheaper level-of-detail copies are left out, and so are nodes that
// show none of the face textures (the optional eyewear, hats and the like).
export function faceMeshes(model, ids) {
  const nodes = new Set(model.meshes.filter(m => !m.low && ids.includes(m.tex)).map(m => m.node));
  return model.meshes.filter(m => !m.low && nodes.has(m.node));
}

// Convenience: inflate and parse in one go.
export function readHeadModel(rom, offset) {
  return parseModel(inflateModel(rom, offset));
}

// The game's head units are scaled into the preview's, where a head is about 2.4
// tall and centred on the origin. One fixed scale for every head, so hats and big
// hair keep their proportions. The game's y is up and its faces look along +z,
// as in the preview.
const SCALE = 0.0105, CENTRE = [0, 65, 10];

// Everything the preview needs to draw one character's head: parts with positions
// in preview units, uv in 0..1 (row 0 on top, as the app's textures are), smooth
// normals and the vertex colours the game paints in. `tex` names the image id.
export function buildHead(model, ids) {
  const size = new Map(model.textures.map(t => [t.id, t]));
  const sums = new Map();   // smooth normals: summed per position, across parts
  const key = (m, i) => m.pos[i * 3] + ',' + m.pos[i * 3 + 1] + ',' + m.pos[i * 3 + 2];
  const meshes = faceMeshes(model, ids);
  for (const m of meshes) {
    for (let t = 0; t < m.idx.length; t += 3) {
      const [a, b, c] = [m.idx[t], m.idx[t + 1], m.idx[t + 2]];
      const p = i => [m.pos[i * 3], m.pos[i * 3 + 1], m.pos[i * 3 + 2]];
      const [A, B, C] = [p(a), p(b), p(c)];
      const u = [B[0] - A[0], B[1] - A[1], B[2] - A[2]], v = [C[0] - A[0], C[1] - A[1], C[2] - A[2]];
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
      for (const i of [a, b, c]) {
        const s = sums.get(key(m, i)) || [0, 0, 0];
        s[0] += n[0]; s[1] += n[1]; s[2] += n[2];
        sums.set(key(m, i), s);
      }
    }
  }
  const parts = meshes.map(m => {
    const n = m.pos.length / 3;
    const tex = size.get(m.tex) || { w: 32, h: 32, wrapS: 2, wrapT: 2 };
    const pos = new Float32Array(n * 3), nrm = new Float32Array(n * 3), uv = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) pos[i * 3 + k] = (m.pos[i * 3 + k] - CENTRE[k]) * SCALE;
      const s = sums.get(key(m, i)), l = Math.hypot(...s) || 1;
      nrm.set([s[0] / l, s[1] / l, s[2] / l], i * 3);
      uv[i * 2] = m.uv[i * 2] / tex.w;
      uv[i * 2 + 1] = 1 - m.uv[i * 2 + 1] / tex.h;
    }
    return { tex: m.tex, wrapS: tex.wrapS, wrapT: tex.wrapT, cullBack: m.cullBack, pos, nrm, uv, col: m.col, idx: m.idx };
  });
  return { parts, textures: [...new Set(parts.map(p => p.tex))] };
}

// A texture that is not one of the character's own (hair, hat, beard) decoded from
// the ROM, as { w, h, rgba }. The game has a few formats this does not read; those
// come back as null and the caller uses a plain colour.
export function decodeExtraTexture(rom, offset) {
  try {
    const t = decodeTexture(rom, offset);
    return { w: t.w, h: t.h, rgba: t.rgba };
  } catch { /* fall through */ }
  // A 1x1 paletted image of the other format (hair colour): its single palette entry.
  if ((rom[offset] & 0x40) && rom[offset + 1] === 10 && rom[offset + 2] === 0 && rom[offset + 5] === 1 && rom[offset + 6] === 1) {
    const [r, g, b] = c5551((rom[offset + 3] << 8) | rom[offset + 4]);
    return { w: 1, h: 1, rgba: new Uint8ClampedArray([r, g, b, 255]) };
  }
  return null;
}
