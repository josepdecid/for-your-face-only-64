// Low-poly figure preview in a late-90s console style: tiny bilinear-filtered
// textures, per-vertex lighting, distance fog, and a low render resolution
// scaled up with hard pixels. WebGL 1, no dependencies.
//
// Neither the head nor the body is the game's mesh. The head is a lathed
// ellipsoid: the front texture wraps the front third, the side textures the
// rest. The bodies are original stand-ins made of tapered boxes (suit, guard,
// soldier, scientist, woman), with a procedural idle loop (breathing, weight
// shift, looking around).

const VS = `
attribute vec3 aPos;
attribute vec3 aNrm;
attribute vec2 aUv;
uniform mat4 uMvp;
uniform mat3 uRot;
uniform vec2 uFogRange;
uniform float uFlat;
varying vec2 vUv;
varying float vLight;
varying float vFog;
void main() {
  vec3 n = normalize(uRot * aNrm);
  vec3 L = normalize(vec3(-0.45, 0.55, 0.9));
  float d = max(dot(n, L), 0.0);
  // Flat: textures near full brightness, as their shading is painted in. Shaded: stronger light and shadow.
  vLight = mix(0.38 + 0.75 * d, 0.82 + 0.26 * d, uFlat);
  vUv = aUv;
  gl_Position = uMvp * vec4(aPos, 1.0);
  vFog = clamp((gl_Position.w - uFogRange.x) / uFogRange.y, 0.0, 1.0);
}`;

const FS = `
precision mediump float;
uniform sampler2D uTex;
uniform vec3 uFog;
varying vec2 vUv;
varying float vLight;
varying float vFog;
void main() {
  vec3 c = texture2D(uTex, vUv).rgb * vLight;
  gl_FragColor = vec4(mix(c, uFog, vFog * 0.7), 1.0);
}`;

const SEG = 8;     // segments per texture region (3 regions -> 24 around)
const RINGS = 14;  // rings from neck to crown

// Head silhouette: radius as a function of height t (0 = neck, 1 = crown).
function profile(t) {
  const smooth = (a, b, x) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };
  let r;
  if (t < 0.62) r = 0.52 + 0.30 * smooth(0.06, 0.30, t) + 0.08 * smooth(0.30, 0.62, t);
  else r = 0.9 * Math.sqrt(Math.max(0.0004, 1 - ((t - 0.62) / 0.38) ** 2));
  const ny = t > 0.62 ? ((t - 0.62) / 0.38) * 1.4 : (t < 0.3 ? -0.25 : 0);
  return { r, y: -1.15 + 2.3 * t, ny };
}

// Regions: angle range (degrees, 0 = facing the viewer, +90 = viewer's right)
// and how u runs across it. `wrap` is how far round the head the front texture
// reaches on each side, in degrees.
function regions(wrap) {
  const A = wrap;
  return [
    { a0: -A, a1: A, u: a => (a + A) / (2 * A) },              // front
    { a0: -180, a1: -A, u: a => (a + 180) / (180 - A) },       // viewer's left side
    { a0: A, a1: 180, u: a => (180 - a) / (180 - A) },         // viewer's right side (mirrored)
  ];
}

// Stand-in head shape, adjustable to match what the game shows in an emulator.
export const HEAD_DEFAULTS = { wrap: 50, width: 0.78, flat: 1 };

function buildRegion(reg, width) {
  const pos = [], nrm = [], uv = [], idx = [];
  for (let j = 0; j <= RINGS; j++) {
    const t = j / RINGS, p = profile(t);
    for (let i = 0; i <= SEG; i++) {
      const deg = reg.a0 + (reg.a1 - reg.a0) * (i / SEG), a = deg * Math.PI / 180;
      const sx = Math.sin(a), cz = Math.cos(a);
      pos.push(sx * p.r * width, p.y, cz * p.r);
      const n = [sx / width, p.ny, cz], l = Math.hypot(...n);
      nrm.push(n[0] / l, n[1] / l, n[2] / l);
      uv.push(reg.u(deg), 1 - t);
    }
  }
  const row = SEG + 1;
  for (let j = 0; j < RINGS; j++) for (let i = 0; i < SEG; i++) {
    const a = j * row + i, b = a + 1, c = a + row, d = c + 1;
    idx.push(a, b, d, a, d, c);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
}

// A flat-shaded hexahedron: a w0×d0 rectangle at height y0 joined to a w1×d1
// rectangle at y1, both centred on x and on z + dz. Normals point outwards.
function taper(w0, d0, w1, d1, y0, y1, dz = 0, z0 = null, z1 = null) {
  const zb = z0 ?? [-d0 / 2 + dz, d0 / 2 + dz], zt = z1 ?? [-d1 / 2 + dz, d1 / 2 + dz];
  const c = [
    [-w0 / 2, y0, zb[0]], [w0 / 2, y0, zb[0]], [w0 / 2, y0, zb[1]], [-w0 / 2, y0, zb[1]],
    [-w1 / 2, y1, zt[0]], [w1 / 2, y1, zt[0]], [w1 / 2, y1, zt[1]], [-w1 / 2, y1, zt[1]],
  ];
  const mid = c.reduce((m, p) => [m[0] + p[0] / 8, m[1] + p[1] / 8, m[2] + p[2] / 8], [0, 0, 0]);
  const quads = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const pos = [], nrm = [], uv = [], idx = [];
  for (const q of quads) {
    const [a, b, , d] = q.map(i => c[i]);
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const ctr = q.reduce((m, i) => [m[0] + c[i][0] / 4, m[1] + c[i][1] / 4, m[2] + c[i][2] / 4], [0, 0, 0]);
    if (n[0] * (ctr[0] - mid[0]) + n[1] * (ctr[1] - mid[1]) + n[2] * (ctr[2] - mid[2]) < 0) n = n.map(x => -x);
    const l = Math.hypot(...n) || 1;
    const base = pos.length / 3;
    for (const i of q) { pos.push(...c[i]); nrm.push(n[0] / l, n[1] / l, n[2] / l); uv.push(0.5, 0.5); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return { pos: new Float32Array(pos), nrm: new Float32Array(nrm), uv: new Float32Array(uv), idx: new Uint16Array(idx) };
}

// ---- 4×4 matrices, column-major ----
function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
const chain = (...ms) => ms.reduce(mul);
const T = (x, y, z) => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const RX = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]); };
const RY = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]); };
const RZ = a => { const c = Math.cos(a), s = Math.sin(a); return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]); };
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

// ---- figure proportions, in head units (the head mesh is 2.3 tall) ----
const SHIN = 3.4, THIGH = 3.4, FOOT = 0.5, HIP_Y = 0.6 + THIGH + SHIN + FOOT;
const TORSO = 4.8, NECK = 0.5, UPPER_ARM = 2.9, FOREARM = 2.6;
const HEAD_Y = HIP_Y + 0.3 + TORSO + NECK + 1.0; // head centre at rest

// Original stand-in bodies, one per kind of role. Proportions are in head units;
// colours are per body; extras are role cues attached to a joint of the pose.
export const BODIES = {
  suit: {
    label: 'Suit', shoulder: 3.5, waist: 2.6, hip: 2.7, limb: 1,
    colors: { top: [62, 68, 82], bottom: [46, 50, 60], shoe: [22, 23, 26], shirt: [214, 212, 202], accent: [118, 32, 38], thigh: 'bottom', shin: 'bottom' },
    extras: ['collar', 'tie'],
  },
  guard: {
    label: 'Guard', shoulder: 3.6, waist: 2.7, hip: 2.7, limb: 1.05,
    colors: { top: [66, 82, 104], bottom: [40, 46, 58], shoe: [20, 20, 22], shirt: [150, 168, 190], accent: [24, 24, 26], thigh: 'bottom', shin: 'bottom' },
    extras: ['collar', 'belt', 'cap', 'capBrim'],
  },
  soldier: {
    label: 'Soldier', shoulder: 3.7, waist: 2.8, hip: 2.8, limb: 1.08,
    colors: { top: [92, 102, 70], bottom: [80, 88, 62], shoe: [48, 36, 26], shirt: [92, 102, 70], accent: [62, 70, 48], belt: [40, 34, 26], thigh: 'bottom', shin: 'bottom' },
    extras: ['vest', 'belt', 'helmet'],
  },
  scientist: {
    label: 'Scientist', shoulder: 3.4, waist: 2.7, hip: 2.8, limb: 1,
    colors: { top: [228, 228, 220], bottom: [88, 90, 96], shoe: [40, 30, 24], shirt: [170, 196, 222], accent: [50, 62, 96], thigh: 'bottom', shin: 'bottom' },
    extras: ['collar', 'tie', 'coat'],
  },
  female: {
    label: 'Woman', shoulder: 3.0, waist: 2.2, hip: 2.8, limb: 0.86,
    colors: { top: [128, 52, 66], bottom: [40, 44, 66], shoe: [28, 18, 20], shirt: [128, 52, 66], accent: [128, 52, 66], thigh: 'skin', shin: 'skin' },
    extras: ['neckline', 'skirt'],
  },
};

// Extra parts: mesh builder (given the body), colour key, and the joint it rides on.
const EXTRAS = {
  collar: { joint: 'chest', color: 'shirt', mesh: () => taper(1.3, 0.2, 1.0, 0.2, TORSO - 1.6, TORSO + 0.05, 0.72) },
  tie: { joint: 'chest', color: 'accent', mesh: () => taper(0.22, 0.12, 0.3, 0.12, TORSO - 2.6, TORSO - 0.25, 0.82) },
  neckline: { joint: 'chest', color: 'skin', mesh: () => taper(0.15, 0.2, 1.1, 0.2, TORSO - 1.1, TORSO + 0.05, 0.72) },
  belt: { joint: 'torso', color: 'belt', mesh: b => taper(b.waist + 0.12, 1.6, b.waist + 0.12, 1.6, -0.05, 0.4) },
  vest: { joint: 'chest', color: 'accent', mesh: b => taper(b.waist + 0.3, 1.8, b.shoulder - 0.5, 1.9, 0.5, TORSO - 0.45) },
  coat: { joint: 'pelvis', color: 'top', mesh: b => taper(b.hip + 0.5, 1.75, b.waist + 0.2, 1.6, -3.0, 0.35) },
  skirt: { joint: 'pelvis', color: 'bottom', mesh: b => taper(b.hip + 0.9, 1.95, b.hip + 0.1, 1.55, -3.3, 0.3) },
  cap: { joint: 'head', color: 'top', mesh: () => taper(1.55, 1.85, 1.65, 1.95, 0.5, 1.2, -0.05) },
  capBrim: { joint: 'head', color: 'accent', mesh: () => taper(1.4, 0, 1.4, 0, 0.48, 0.58, 0, [0.7, 1.45], [0.7, 1.4]) },
  helmet: { joint: 'head', color: 'accent', mesh: () => taper(1.95, 2.2, 1.15, 1.35, 0.2, 1.45, -0.05) },
};

// The meshes of one body.
function bodyParts(b) {
  const k = b.limb;
  return {
    pelvis: taper(b.hip - 0.2, 1.4, b.hip, 1.5, -0.9, 0.3),
    torso: taper(b.waist, 1.45, b.shoulder, 1.6, 0, TORSO),
    neck: taper(0.85, 0.85, 0.75, 0.75, -0.1, NECK + 0.1),
    thigh: taper(0.95 * k, 1.0 * k, 1.2 * k, 1.25 * k, -THIGH, 0),
    shin: taper(0.75 * k, 0.8 * k, 0.95 * k, 1.0 * k, -SHIN, 0),
    foot: taper(0.9 * k, 0, 0.9 * k, 0, -FOOT, 0, 0, [-0.5, 1.35 * k], [-0.5, 0.9 * k]),
    upperArm: taper(0.7 * k, 0.75 * k, 0.95 * k, 0.95 * k, -UPPER_ARM, 0.15),
    forearm: taper(0.6 * k, 0.62 * k, 0.75 * k, 0.75 * k, -FOREARM, 0),
    hand: taper(0.42 * k, 0.6 * k, 0.52 * k, 0.68 * k, -0.9, 0),
    ...Object.fromEntries(b.extras.map(e => [e, EXTRAS[e].mesh(b)])),
  };
}

// Where every part sits at time t (seconds): [part, colour key, matrix] triples,
// plus the head's matrix.
function pose(t, b) {
  const breathe = Math.sin(t * 1.7), sway = Math.sin(t * 0.5);
  const out = [];
  const pelvis = chain(T(sway * 0.12, HIP_Y + breathe * 0.01, 0), RZ(sway * 0.02));
  out.push(['pelvis', 'bottom', pelvis]);
  for (const s of [-1, 1]) {
    const bend = 0.04 + (s > 0 ? 0.05 : 0) * (1 + sway) / 2; // the free leg relaxes as weight shifts
    const thigh = chain(pelvis, T(s * b.hip * 0.27, -0.6, 0), RZ(-sway * 0.02), RX(-bend));
    const shin = chain(thigh, T(0, -THIGH, 0), RX(bend * 2));
    const foot = chain(shin, T(0, -SHIN, 0), RX(-bend));
    out.push(['thigh', b.colors.thigh, thigh], ['shin', b.colors.shin, shin], ['foot', 'shoe', foot]);
  }
  const torso = chain(pelvis, T(0, 0.3, 0), RY(Math.sin(t * 0.31) * 0.05), RX(-0.03));
  const chest = chain(torso, T(0, breathe * 0.04, 0));
  out.push(['torso', 'top', torso]);
  const neck = chain(chest, T(0, TORSO, 0), RX(0.05));
  out.push(['neck', 'skin', neck]);
  for (const s of [-1, 1]) {
    const shoulder = chain(chest, T(s * (b.shoulder / 2 + 0.2), TORSO - 0.35, 0), RZ(s * (0.1 + breathe * 0.012)), RX(Math.sin(t * 0.6 + s) * 0.04));
    const fore = chain(shoulder, T(0, -UPPER_ARM, 0), RX(-0.18));
    const hand = chain(fore, T(0, -FOREARM, 0));
    out.push(['upperArm', 'top', shoulder], ['forearm', 'top', fore], ['hand', 'skin', hand]);
  }
  const look = Math.sin(t * 0.23) * 0.28 + Math.sin(t * 0.71) * 0.08;
  const head = chain(neck, T(0, NECK + 1.0, 0), RY(look), RX(Math.sin(t * 0.4) * 0.04));
  const joints = { pelvis, torso, chest, head };
  for (const e of b.extras) out.push([e, EXTRAS[e].color, joints[EXTRAS[e].joint]]);
  return { parts: out, head };
}

// Camera per view mode: what to look at, how far away, and the auto-turn swing.
const VIEWS = {
  figure: { focusY: HIP_Y + 0.2, dist: 34, swing: 0.7, fog: [32, 6] },
  head: { focusY: HEAD_Y, dist: 5.2, swing: 1.25, fog: [4.4, 1.6] },
};

export function createHeadPreview(canvas) {
  const gl = canvas.getContext('webgl', { antialias: false, alpha: true, premultipliedAlpha: true });
  if (!gl) return null;

  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const loc = {
    pos: gl.getAttribLocation(prog, 'aPos'), nrm: gl.getAttribLocation(prog, 'aNrm'), uv: gl.getAttribLocation(prog, 'aUv'),
    mvp: gl.getUniformLocation(prog, 'uMvp'), rot: gl.getUniformLocation(prog, 'uRot'),
    tex: gl.getUniformLocation(prog, 'uTex'), fog: gl.getUniformLocation(prog, 'uFog'), fogRange: gl.getUniformLocation(prog, 'uFogRange'), flat: gl.getUniformLocation(prog, 'uFlat'),
  };

  const buf = (data, target = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; };
  const mesh = g => ({ pos: buf(g.pos), nrm: buf(g.nrm), uv: buf(g.uv), idx: buf(g.idx, gl.ELEMENT_ARRAY_BUFFER), count: g.idx.length });
  let shape = { ...HEAD_DEFAULTS };
  const headMeshes = regions(shape.wrap).map(r => ({ ...mesh(buildRegion(r, shape.width)), tex: gl.createTexture() }));
  // Rebuild the head's geometry in place, keeping its textures.
  function reshape() {
    regions(shape.wrap).forEach((r, i) => {
      const m = headMeshes[i];
      for (const b of [m.pos, m.nrm, m.uv, m.idx]) gl.deleteBuffer(b);
      Object.assign(m, mesh(buildRegion(r, shape.width)));
    });
  }
  const bodyMeshes = Object.fromEntries(Object.entries(BODIES).map(([key, b]) =>
    [key, Object.fromEntries(Object.entries(bodyParts(b)).map(([k, g]) => [k, mesh(g)]))]));

  function upload(tex, img) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.w, img.h, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array(img.rgba.buffer, img.rgba.byteOffset, img.rgba.length));
    // Bilinear filtering on a tiny texture: the classic soft console look.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  const solid = rgb => { const t = gl.createTexture(); upload(t, { w: 1, h: 1, rgba: new Uint8Array([...rgb, 255]) }); return t; };
  // One 1×1 texture per colour of every body, plus the skin colour shared by all.
  const bodyTex = Object.fromEntries(Object.entries(BODIES).map(([key, b]) => [key, Object.fromEntries(
    ['top', 'bottom', 'shoe', 'shirt', 'accent'].map(k => [k, solid(b.colors[k])]).concat([['belt', solid(b.colors.belt || [24, 22, 20])]]))]));
  const skinTex = solid([200, 160, 130]);

  let yaw = 0, pitch = -0.08, hasTex = false, visible = true, dragging = null, idleSince = 0, view = VIEWS.head, body = 'suit';
  const t0 = performance.now();

  function frame(now) {
    if (visible && hasTex) draw(now);
    requestAnimationFrame(frame);
  }
  function drawMesh(m, tex, model, viewProj, cull) {
    gl.uniformMatrix4fv(loc.mvp, false, mul(viewProj, model));
    gl.uniformMatrix3fv(loc.rot, false, new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]));
    if (cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [l, b, n] of [[loc.pos, m.pos, 3], [loc.nrm, m.nrm, 3], [loc.uv, m.uv, 2]]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0);
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx);
    gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
  }
  function draw(now) {
    const t = (now - t0) / 1000;
    if (!dragging && now - idleSince > 1500) {
      // Swing left and right so both sides of the head come into view.
      const target = Math.sin(t * 0.7) * view.swing;
      yaw += (target - yaw) * 0.06;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
    const camera = chain(perspective(0.55, canvas.width / canvas.height, 0.5, 80), T(0, 0.05, -view.dist));
    // The figure turns about a vertical axis through the point the camera looks at.
    const world = chain(RX(pitch), RY(yaw), T(0, -view.focusY, 0));
    gl.uniform3f(loc.fog, 0.03, 0.09, 0.1);
    gl.uniform1f(loc.flat, shape.flat);
    gl.uniform2f(loc.fogRange, view.fog[0], view.fog[1]);
    gl.uniform1i(loc.tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    const P = pose(t, BODIES[body]), meshes = bodyMeshes[body], tex = bodyTex[body];
    for (const [name, color, m] of P.parts) drawMesh(meshes[name], color === 'skin' ? skinTex : tex[color], mul(world, m), camera, false);
    const head = mul(world, P.head);
    for (const m of headMeshes) drawMesh(m, m.tex, head, camera, true);
  }

  // Drag to turn the figure.
  canvas.addEventListener('pointerdown', ev => { dragging = { x: ev.clientX, yaw }; canvas.setPointerCapture(ev.pointerId); });
  canvas.addEventListener('pointermove', ev => { if (dragging) yaw = dragging.yaw + (ev.clientX - dragging.x) * 0.012; });
  const end = () => { dragging = null; idleSince = performance.now(); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  if ('IntersectionObserver' in window) new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(canvas);
  requestAnimationFrame(frame);

  return {
    // Each texture: { w, h, rgba } with rows top to bottom. `skin` is an [r, g, b]
    // colour for the neck and hands; without it, the front texture's centre is used.
    setTextures(front, left, right, skin) {
      upload(headMeshes[0].tex, front);
      upload(headMeshes[1].tex, left || front);
      upload(headMeshes[2].tex, right || left || front);
      upload(skinTex, { w: 1, h: 1, rgba: new Uint8Array([...(skin || centreColour(front)).map(v => Math.round(Math.min(255, Math.max(0, v)))), 255]) });
      hasTex = true;
    },
    // 'figure' (whole body) or 'head' (close-up).
    setView(mode) { view = VIEWS[mode] || VIEWS.head; },
    // { wrap, width, flat }: any subset; see HEAD_DEFAULTS.
    setHeadShape(s) {
      const geo = (s.wrap != null && s.wrap !== shape.wrap) || (s.width != null && s.width !== shape.width);
      shape = { ...shape, ...s };
      if (geo) reshape();
    },
    // One of the keys of BODIES.
    setBody(key) { if (BODIES[key]) body = key; },
  };
}

function centreColour(img) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = Math.floor(img.h * 0.45); y < Math.floor(img.h * 0.7); y++) for (let x = Math.floor(img.w * 0.3); x < Math.ceil(img.w * 0.7); x++) {
    const i = (y * img.w + x) * 4;
    if (img.rgba[i + 3] < 128) continue;
    r += img.rgba[i]; g += img.rgba[i + 1]; b += img.rgba[i + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : [200, 160, 130];
}
