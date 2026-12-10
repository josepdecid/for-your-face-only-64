// Low-poly head preview in a late-90s console style: tiny bilinear-filtered
// textures, per-vertex (Gouraud) lighting, distance fog, and a low render
// resolution scaled up with hard pixels. WebGL 1, no dependencies.
//
// The head is an approximation (a lathed ellipsoid), not the game's mesh: the
// front texture wraps the front third of the head, the side textures the rest.

const VS = `
attribute vec3 aPos;
attribute vec3 aNrm;
attribute vec2 aUv;
uniform mat4 uMvp;
uniform mat3 uRot;
varying vec2 vUv;
varying float vLight;
varying float vFog;
void main() {
  vec3 n = normalize(uRot * aNrm);
  vec3 L = normalize(vec3(-0.45, 0.55, 0.9));
  vLight = 0.38 + 0.75 * max(dot(n, L), 0.0);
  vUv = aUv;
  gl_Position = uMvp * vec4(aPos, 1.0);
  vFog = clamp((gl_Position.w - 4.4) / 1.6, 0.0, 1.0);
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
// and how u runs across it.
const REGIONS = [
  { a0: -60, a1: 60, u: a => (a + 60) / 120 },     // front
  { a0: -180, a1: -60, u: a => (a + 180) / 120 },  // viewer's left side
  { a0: 60, a1: 180, u: a => (180 - a) / 120 },    // viewer's right side (mirrored)
];

function buildRegion(reg) {
  const pos = [], nrm = [], uv = [], idx = [];
  for (let j = 0; j <= RINGS; j++) {
    const t = j / RINGS, p = profile(t);
    for (let i = 0; i <= SEG; i++) {
      const deg = reg.a0 + (reg.a1 - reg.a0) * (i / SEG), a = deg * Math.PI / 180;
      const sx = Math.sin(a), cz = Math.cos(a);
      pos.push(sx * p.r * 0.84, p.y, cz * p.r);
      const n = [sx / 0.84, p.ny, cz], l = Math.hypot(...n);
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

function mat4Mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
}
function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2), nf = 1 / (near - far);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
}
function rotation(yaw, pitch) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  // R = Rx(pitch) * Ry(yaw), column-major
  return new Float32Array([cy, sp * sy, -cp * sy, 0, 0, cp, sp, 0, sy, -sp * cy, cp * cy, 0, 0, 0, 0, 1]);
}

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
    tex: gl.getUniformLocation(prog, 'uTex'), fog: gl.getUniformLocation(prog, 'uFog'),
  };

  const buf = (data, target = gl.ARRAY_BUFFER) => { const b = gl.createBuffer(); gl.bindBuffer(target, b); gl.bufferData(target, data, gl.STATIC_DRAW); return b; };
  const meshes = REGIONS.map(r => {
    const g = buildRegion(r);
    return { pos: buf(g.pos), nrm: buf(g.nrm), uv: buf(g.uv), idx: buf(g.idx, gl.ELEMENT_ARRAY_BUFFER), count: g.idx.length, tex: gl.createTexture() };
  });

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

  let yaw = 0, pitch = -0.08, hasTex = false, visible = true, dragging = null, idleSince = 0;
  const t0 = performance.now();

  function frame(now) {
    if (visible && hasTex) draw(now);
    requestAnimationFrame(frame);
  }
  function draw(now) {
    if (!dragging && now - idleSince > 1500) {
      // Swing left and right so both sides of the head come into view.
      const target = Math.sin((now - t0) / 1000 * 0.7) * 1.25;
      yaw += (target - yaw) * 0.06;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK); gl.frontFace(gl.CCW);
    const model = rotation(yaw, pitch);
    const view = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0.05, -5.2, 1]);
    const mvp = mat4Mul(perspective(0.55, canvas.width / canvas.height, 0.1, 20), mat4Mul(view, model));
    gl.uniformMatrix4fv(loc.mvp, false, mvp);
    gl.uniformMatrix3fv(loc.rot, false, new Float32Array([model[0], model[1], model[2], model[4], model[5], model[6], model[8], model[9], model[10]]));
    gl.uniform3f(loc.fog, 0.03, 0.09, 0.1);
    gl.uniform1i(loc.tex, 0);
    gl.activeTexture(gl.TEXTURE0);
    for (const m of meshes) {
      gl.bindTexture(gl.TEXTURE_2D, m.tex);
      for (const [l, b, n] of [[loc.pos, m.pos, 3], [loc.nrm, m.nrm, 3], [loc.uv, m.uv, 2]]) {
        gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, n, gl.FLOAT, false, 0, 0);
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, m.idx);
      gl.drawElements(gl.TRIANGLES, m.count, gl.UNSIGNED_SHORT, 0);
    }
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
    // Each texture: { w, h, rgba } with rows top to bottom.
    setTextures(front, left, right) {
      upload(meshes[0].tex, front);
      upload(meshes[1].tex, left || front);
      upload(meshes[2].tex, right || left || front);
      hasTex = true;
    },
  };
}
