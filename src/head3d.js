// Low-poly head preview in a late-90s console style: tiny bilinear-filtered
// textures, per-vertex lighting, distance fog, and a low render resolution
// scaled up with hard pixels. WebGL 1, no dependencies.
//
// The head is the game's own mesh when `setModel` is given one (read from the
// user's ROM by headmodel.js), drawn with the vertex colours the game paints in.
// Without one it is a lathed ellipsoid: the front texture wraps the front third,
// the side textures the rest.

const VS = `
attribute vec3 aPos;
attribute vec3 aNrm;
attribute vec2 aUv;
attribute vec4 aCol;
uniform mat4 uMvp;
uniform mat3 uRot;
uniform vec2 uFogRange;
uniform float uFlat;
uniform mediump float uModel;
varying vec2 vUv;
varying float vLight;
varying vec3 vCol;
varying float vFog;
void main() {
  vec3 n = normalize(uRot * aNrm);
  vec3 L = normalize(vec3(-0.45, 0.55, 0.9));
  float d = max(dot(n, L), 0.0);
  // Flat: textures near full brightness, as their shading is painted in. Shaded: stronger light and shadow.
  vLight = mix(0.38 + 0.75 * d, 0.82 + 0.26 * d, uFlat);
  vCol = vec3(1.0);
  if (uModel > 0.5) {
    // The game's head: its painted vertex colours when flat, computed light when shaded.
    vLight = mix(0.38 + 0.75 * d, 1.0, uFlat);
    vCol = mix(vec3(1.0), aCol.rgb, uFlat);
  }
  vUv = aUv;
  gl_Position = uMvp * vec4(aPos, 1.0);
  vFog = clamp((gl_Position.w - uFogRange.x) / uFogRange.y, 0.0, 1.0);
}`;

const FS = `
precision mediump float;
uniform sampler2D uTex;
uniform vec3 uFog;
uniform float uModel;
varying vec2 vUv;
varying float vLight;
varying vec3 vCol;
varying float vFog;
void main() {
  vec4 t = texture2D(uTex, vUv);
  if (uModel > 0.5 && t.a < 0.5) discard;
  vec3 c = t.rgb * vLight * vCol;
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
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}

// Camera: what to look at, how far away, and the auto-turn swing. `model` overrides
// it for the game's own heads, which are taller than the stand-in once hair and
// hats are counted.
const VIEW = { focusY: 0, dist: 5.2, swing: 1.25, fog: [4.4, 1.6], model: { focusY: 0.15, dist: 6.5, fog: [5.7, 2] } };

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
    pos: gl.getAttribLocation(prog, 'aPos'), nrm: gl.getAttribLocation(prog, 'aNrm'), uv: gl.getAttribLocation(prog, 'aUv'), col: gl.getAttribLocation(prog, 'aCol'),
    mvp: gl.getUniformLocation(prog, 'uMvp'), rot: gl.getUniformLocation(prog, 'uRot'),
    tex: gl.getUniformLocation(prog, 'uTex'), fog: gl.getUniformLocation(prog, 'uFog'), fogRange: gl.getUniformLocation(prog, 'uFogRange'), flat: gl.getUniformLocation(prog, 'uFlat'),
    model: gl.getUniformLocation(prog, 'uModel'),
  };

  const buf = (data, target = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; };
  const mesh = g => ({ pos: buf(g.pos), nrm: buf(g.nrm), uv: buf(g.uv), col: g.col ? buf(g.col) : null, idx: buf(g.idx, gl.ELEMENT_ARRAY_BUFFER), count: g.idx.length });
  const freeMesh = m => { for (const b of [m.pos, m.nrm, m.uv, m.col, m.idx]) if (b) gl.deleteBuffer(b); };
  let shape = { ...HEAD_DEFAULTS };
  const headMeshes = regions(shape.wrap).map(r => ({ ...mesh(buildRegion(r, shape.width)), tex: gl.createTexture() }));
  // Rebuild the head's geometry in place, keeping its textures.
  function reshape() {
    regions(shape.wrap).forEach((r, i) => {
      const m = headMeshes[i];
      freeMesh(m);
      Object.assign(m, mesh(buildRegion(r, shape.width)));
    });
  }
  // The game's own head, when there is one: parts drawn each with its texture, by image id.
  let modelParts = [];
  const modelTex = new Map(), modelWrap = new Map();

  // `wrapS`/`wrapT` are the N64's wrap flags (0 repeat, 1 mirror, 2 clamp). WebGL 1
  // only repeats power-of-two sizes, so other sizes clamp.
  function upload(tex, img, wrapS = 2, wrapT = 2) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, img.w, img.h, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array(img.rgba.buffer, img.rgba.byteOffset, img.rgba.length));
    // Bilinear filtering on a tiny texture: the classic soft console look.
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const pot = n => (n & (n - 1)) === 0;
    const mode = (flag, n) => !pot(n) || flag === 2 ? gl.CLAMP_TO_EDGE : flag === 1 ? gl.MIRRORED_REPEAT : gl.REPEAT;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, mode(wrapS, img.w));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, mode(wrapT, img.h));
  }
  const solid = rgb => { const t = gl.createTexture(); upload(t, { w: 1, h: 1, rgba: new Uint8Array([...rgb, 255]) }); return t; };
  const plainTex = solid([96, 90, 86]);  // for a part whose texture was not given

  let yaw = 0, pitch = -0.08, hasTex = false, visible = true, dragging = null, idleSince = 0, cam = VIEW;
  const t0 = performance.now();

  function frame(now) {
    if (visible && hasTex) draw(now);
    requestAnimationFrame(frame);
  }
  function drawMesh(m, tex, model, viewProj, cull, isModel = false) {
    gl.uniformMatrix4fv(loc.mvp, false, mul(viewProj, model));
    gl.uniformMatrix3fv(loc.rot, false, new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]));
    gl.uniform1f(loc.model, isModel ? 1 : 0);
    if (cull) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    for (const [l, b, n] of [[loc.pos, m.pos, 3], [loc.nrm, m.nrm, 3], [loc.uv, m.uv, 2]]) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0);
    }
    if (m.col) { gl.bindBuffer(gl.ARRAY_BUFFER, m.col); gl.enableVertexAttribArray(loc.col); gl.vertexAttribPointer(loc.col, 4, gl.UNSIGNED_BYTE, true, 0, 0); }
    else { gl.disableVertexAttribArray(loc.col); gl.vertexAttrib4f(loc.col, 1, 1, 1, 1); }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx);
    gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
  }
  function draw(now) {
    const t = (now - t0) / 1000;
    const view = modelParts.length ? { ...cam, ...cam.model } : cam;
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
    // The head turns about a vertical axis through the point the camera looks at.
    const world = chain(RX(pitch), RY(yaw), T(0, -view.focusY, 0));
    gl.uniform3f(loc.fog, 0.03, 0.09, 0.1);
    gl.uniform1f(loc.flat, shape.flat);
    gl.uniform2f(loc.fogRange, view.fog[0], view.fog[1]);
    gl.uniform1i(loc.tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    const head = world;
    if (modelParts.length) for (const m of modelParts) drawMesh(m, modelTex.get(m.texId) || plainTex, head, camera, m.cull, true);
    else for (const m of headMeshes) drawMesh(m, m.tex, head, camera, true);
  }

  // Drag to turn the head.
  canvas.addEventListener('pointerdown', ev => { dragging = { x: ev.clientX, yaw }; canvas.setPointerCapture(ev.pointerId); });
  canvas.addEventListener('pointermove', ev => { if (dragging) yaw = dragging.yaw + (ev.clientX - dragging.x) * 0.012; });
  const end = () => { dragging = null; idleSince = performance.now(); };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);

  if ('IntersectionObserver' in window) new IntersectionObserver(es => { visible = es[0].isIntersecting; }).observe(canvas);
  requestAnimationFrame(frame);

  return {
    // Each texture: { w, h, rgba } with rows top to bottom. `byId` (a Map of image id -> texture) is what the game's head is drawn with,
    // when `setModel` has given one.
    setTextures(front, left, right, byId) {
      upload(headMeshes[0].tex, front);
      upload(headMeshes[1].tex, left || front);
      upload(headMeshes[2].tex, right || left || front);
      if (byId) for (const [id, img] of byId) {
        if (!modelTex.has(id)) modelTex.set(id, gl.createTexture());
        const [ws, wt] = modelWrap.get(id) || [2, 2];
        upload(modelTex.get(id), img, ws, wt);
      }
      hasTex = true;
    },
    // The game's head: { parts: [{ tex, cullBack, pos, nrm, uv, col, idx }] } from
    // headmodel.js's buildHead, or null to go back to the stand-in head.
    setModel(model) {
      for (const m of modelParts) freeMesh(m);
      modelParts = model ? model.parts.map(p => ({ ...mesh(p), texId: p.tex, cull: p.cullBack })) : [];
      modelWrap.clear();
      if (model) for (const p of model.parts) modelWrap.set(p.tex, [p.wrapS, p.wrapT]);
    },
    // Whether the game's head is what is being drawn.
    hasModel() { return modelParts.length > 0; },
    // { wrap, width, flat }: any subset; see HEAD_DEFAULTS.
    setHeadShape(s) {
      const geo = (s.wrap != null && s.wrap !== shape.wrap) || (s.width != null && s.width !== shape.width);
      shape = { ...shape, ...s };
      if (geo) reshape();
    },
  };
}
