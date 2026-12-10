import './style.css';
import { GE } from './characters.js';
import { decodeTexture, encodeTexture, normalizeRom, checkRomHeader, allTextures } from './core.js';
import { createHeadPreview } from './head3d.js';

const $ = id => document.getElementById(id);
const S = {
  rom: null, romName: 'GoldenEye 007', orig: new Map(), photo: null,
  selected: new Set(['James Bond']), fits: new Map(), current: null,
  adj: { b: 0, c: 0, sat: 0, w: 0, tone: 0.2, skin: 0.7 },
  ghost: false, px: false,
};
const SC = 8; // editor works at 8x the texture resolution

// 3D head preview (optional: skipped if WebGL is unavailable)
let head = null;
try { head = createHeadPreview($('head3d')); } catch (e) { console.warn('3D preview disabled:', e); }
if (!head) $('monitor').classList.add('off');

function unlock(id) { $(id).classList.remove('locked'); }
function status(el, msg, kind) { el.textContent = msg; el.className = 'status' + (kind ? ' ' + kind : ''); }

// ---------- step 1: ROM ----------
const drop = $('drop');
['dragenter', 'dragover'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach(e => drop.addEventListener(e, ev => { ev.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) loadRom(f); });
$('romFile').addEventListener('change', ev => { const f = ev.target.files[0]; if (f) loadRom(f); });

async function sha1hex(u8) {
  if (!(window.crypto && crypto.subtle)) return null;
  const d = await crypto.subtle.digest('SHA-1', u8);
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function loadRom(file) {
  const st = $('romStatus');
  status(st, 'Reading cartridge…');
  try {
    const { rom, format } = normalizeRom(new Uint8Array(await file.arrayBuffer()));
    const hdr = checkRomHeader(rom);
    if (!hdr.ok) throw new Error(`This is “${hdr.name || '?'}” (${hdr.code}, rev ${hdr.rev}). Only the US v1.0 GoldenEye 007 ROM (NGEE) is supported.`);
    const orig = new Map();
    for (const [id, t] of allTextures()) {
      try { orig.set(id, decodeTexture(rom, t[1])); }
      catch (e) { throw new Error(`Face texture 0x${id.toString(16)} could not be read (${e.message}). This ROM appears to be modified in a way this tool doesn't understand.`); }
    }
    const hash = await sha1hex(rom);
    S.rom = rom; S.orig = orig; S.romName = file.name.replace(/\.[^.]+$/, '');
    const conv = format !== 'z64' ? ` Converted from .${format} byte order.` : '';
    if (hash === GE.sha1) status(st, `Verified: original GoldenEye 007 cartridge (US v1.0).${conv}`, 'ok');
    else status(st, `GoldenEye 007 (US) detected. It isn't byte-identical to the original release (perhaps already patched here), but every face texture was found.${conv}`, 'warn');
    buildGrids(); unlock('s2'); unlock('s3');
    if (S.photo) { unlock('s4'); unlock('s5'); refreshEditor(); }
  } catch (e) { status(st, e.message, 'err'); }
}

// ---------- step 2: photo ----------
const video = $('video'), guide = $('guide');
let stream = null;
// Face landmarks inside the 1:2 capture box, measured from the game's front-face textures.
const LM = { eyes: 0.51, mouth: 0.69, cx: 0.5, cy: 0.53, rx: 0.36, ry: 0.28, boxH: 0.92 };

$('camStart').onclick = async () => {
  const ps = $('photoStatus');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { status(ps, 'Camera not available in this browser. Use an existing photo instead.', 'err'); return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    video.srcObject = stream; await video.play();
    $('camPlaceholder').style.display = 'none';
    $('stage').classList.add('live');
    $('camShoot').disabled = false; $('camStart').textContent = 'Restart camera';
    status(ps, '');
    drawGuideLoop();
  } catch (e) { status(ps, 'Could not open the camera: ' + e.message, 'err'); }
};

function guideBox(vw, vh) {
  const h = vh * LM.boxH, w = h / 2;
  return { x: (vw - w) / 2, y: (vh - h) / 2, w, h };
}
function drawGuideLoop() {
  if (!stream) return;
  const r = $('stage').getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  guide.width = r.width * dpr; guide.height = r.height * dpr;
  const g = guide.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, r.width, r.height);
  const vw = video.videoWidth, vh = video.videoHeight;
  if (vw && vh) {
    const sc = Math.min(r.width / vw, r.height / vh), dw = vw * sc, dh = vh * sc, ox = (r.width - dw) / 2, oy = (r.height - dh) / 2;
    const b = guideBox(dw, dh); b.x += ox; b.y += oy;
    g.fillStyle = 'rgba(0,8,4,.6)';
    g.beginPath(); g.rect(0, 0, r.width, r.height); g.rect(b.x + b.w, b.y, -b.w, b.h); g.fill('evenodd');
    g.strokeStyle = 'rgba(160,255,200,.55)'; g.lineWidth = 1; g.strokeRect(b.x, b.y, b.w, b.h);
    g.strokeStyle = '#f2c14e'; g.lineWidth = 2;
    g.beginPath(); g.ellipse(b.x + b.w * LM.cx, b.y + b.h * LM.cy, b.w * LM.rx, b.h * LM.ry, 0, 0, Math.PI * 2); g.stroke();
    g.setLineDash([6, 5]); g.strokeStyle = 'rgba(160,255,200,.9)';
    for (const [yy, label] of [[LM.eyes, 'eyes'], [LM.mouth, 'mouth']]) {
      const y = b.y + b.h * yy;
      g.beginPath(); g.moveTo(b.x + b.w * 0.08, y); g.lineTo(b.x + b.w * 0.92, y); g.stroke();
      g.fillStyle = 'rgba(200,255,220,.95)'; g.font = 'bold 12px ui-monospace, Menlo, monospace'; g.fillText(label.toUpperCase(), b.x + b.w + 8, y + 4);
    }
    g.setLineDash([]);
  }
  requestAnimationFrame(drawGuideLoop);
}

$('camShoot').onclick = () => {
  const cnt = $('count'); let n = 3;
  $('camShoot').disabled = true;
  cnt.textContent = n;
  const tick = setInterval(() => {
    n--;
    if (n > 0) { cnt.textContent = n; return; }
    clearInterval(tick); cnt.textContent = '';
    const vw = video.videoWidth, vh = video.videoHeight, b = guideBox(vw, vh);
    const c = document.createElement('canvas'); c.width = 400; c.height = 800;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    // The preview is mirrored for comfort; the photo is captured unmirrored (as others see you).
    g.drawImage(video, b.x, b.y, b.w, b.h, 0, 0, 400, 800);
    stopCamera();
    setPhoto(c, 'Photo taken. The camera is off. Retake any time.');
  }, 1000);
};
function stopCamera() {
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null; video.srcObject = null;
  $('camShoot').disabled = true; $('camStart').textContent = 'Retake with camera';
  $('camPlaceholder').style.display = '';
  $('stage').classList.remove('live');
  guide.getContext('2d').clearRect(0, 0, guide.width, guide.height);
}

$('photoFile').addEventListener('change', ev => {
  const f = ev.target.files[0]; if (!f) return;
  const url = URL.createObjectURL(f), img = new Image();
  img.onload = () => {
    const c = document.createElement('canvas'); c.width = 400; c.height = 800;
    const g = c.getContext('2d'); g.imageSmoothingQuality = 'high';
    g.fillStyle = '#000'; g.fillRect(0, 0, 400, 800);
    const s = Math.max(400 / img.width, 800 / img.height);
    g.drawImage(img, (400 - img.width * s) / 2, (800 - img.height * s) / 2, img.width * s, img.height * s);
    URL.revokeObjectURL(url);
    if (stream) stopCamera();
    setPhoto(c, 'Photo loaded. Use step 4 to zoom and line it up.');
  };
  img.onerror = () => { URL.revokeObjectURL(url); status($('photoStatus'), 'Could not read that image.', 'err'); };
  img.src = url;
  ev.target.value = '';
});

function setPhoto(c, msg) {
  S.photo = c;
  const g = $('shot').getContext('2d'); g.clearRect(0, 0, 400, 800); g.drawImage(c, 0, 0);
  status($('photoStatus'), msg, 'ok');
  unlock('s4'); unlock('s5');
  refreshEditor();
}

// ---------- step 3: characters ----------
function texCanvas(id) {
  const o = S.orig.get(id), c = document.createElement('canvas');
  c.width = o.w; c.height = o.h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(o.rgba), o.w, o.h), 0, 0);
  return c;
}
function buildGrids() {
  for (const [gid, grp] of [['gridMain', 'main'], ['gridGeneric', 'generic']]) {
    const el = $(gid); el.innerHTML = '';
    for (const ch of GE.chars.filter(c => c.group === grp)) {
      const card = document.createElement('div'); card.className = 'card';
      const cv = texCanvas(ch.front[0][0]);
      const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = ch.name;
      const sub = document.createElement('div'); sub.className = 'sub';
      sub.textContent = ch.front.length > 1 ? `${ch.front.length} face textures` : '';
      card.append(cv, nm, sub);
      card.onclick = () => { S.selected.has(ch.name) ? S.selected.delete(ch.name) : S.selected.add(ch.name); syncCards(); refreshEditor(); };
      card.dataset.name = ch.name;
      el.append(card);
    }
  }
  syncCards();
}
function syncCards() { document.querySelectorAll('.card').forEach(c => c.classList.toggle('on', S.selected.has(c.dataset.name))); }
$('selMain').onclick = () => { S.selected = new Set(GE.chars.filter(c => c.group === 'main').map(c => c.name)); syncCards(); refreshEditor(); };
$('selAll').onclick = () => { S.selected = new Set(GE.chars.map(c => c.name)); syncCards(); refreshEditor(); };
$('selNone').onclick = () => { S.selected.clear(); syncCards(); refreshEditor(); };

// ---------- step 4: editor ----------
function defaultFit(w, h) {
  if (h >= 2 * w) return { t: { x: 0, y: 0, s: 1, r: 0, flip: false }, m: { cx: 0.5, cy: 0.55, rx: 0.40, ry: 0.29, f: 0.35 } };
  // square textures: keep the photo's aspect, centre the face
  const s = 0.85, photoH = 2 * s; // in units of texture width (= height here)
  return { t: { x: 0, y: -(LM.cy - 0.5) * photoH, s, r: 0, flip: false }, m: { cx: 0.5, cy: 0.5, rx: 0.42, ry: 0.42, f: 0.35 } };
}
function fitFor(id) {
  if (!S.fits.has(id)) { const o = S.orig.get(id); S.fits.set(id, defaultFit(o.w, o.h)); }
  return S.fits.get(id);
}
function selectedChars() { return GE.chars.filter(c => S.selected.has(c.name)); }
function selectedFronts() {
  const seen = new Map();
  for (const c of selectedChars()) for (const t of c.front) if (!seen.has(t[0])) seen.set(t[0], { t, ch: c });
  return [...seen.values()];
}

function refreshEditor() {
  if (!S.rom || !S.photo) return;
  const fronts = selectedFronts(), tabs = $('tabs');
  tabs.innerHTML = '';
  if (!fronts.length) { S.current = null; tabs.textContent = 'Pick at least one character in step 3.'; drawEditor(); return; }
  if (!fronts.some(f => f.t[0] === S.current)) S.current = fronts[0].t[0];
  fronts.forEach(({ t, ch }) => {
    const b = document.createElement('button');
    const cv = texCanvas(t[0]);
    const extra = ch.front.length > 1 ? ' ' + (ch.front.indexOf(t) + 1) : '';
    b.append(cv, document.createTextNode(ch.name.replace(/ \(.*\)/, '') + extra));
    b.classList.toggle('on', t[0] === S.current);
    b.onclick = () => { S.current = t[0]; refreshEditor(); };
    tabs.append(b);
  });
  syncControls(); drawEditor();
}

// controls
const CTRL = [
  ['tS', () => fitFor(S.current).t, 's', v => v.toFixed(2) + '×'],
  ['tR', () => fitFor(S.current).t, 'r', v => v.toFixed(1) + '°'],
  ['mRx', () => fitFor(S.current).m, 'rx', v => Math.round(v * 200) + '%'],
  ['mRy', () => fitFor(S.current).m, 'ry', v => Math.round(v * 200) + '%'],
  ['mCy', () => fitFor(S.current).m, 'cy', v => Math.round(v * 100) + '%'],
  ['mF', () => fitFor(S.current).m, 'f', v => Math.round(v * 100) + '%'],
  ['aB', () => S.adj, 'b', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aC', () => S.adj, 'c', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aSat', () => S.adj, 'sat', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aW', () => S.adj, 'w', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aTone', () => S.adj, 'tone', v => Math.round(v * 100) + '%'],
  ['aSkin', () => S.adj, 'skin', v => Math.round(v * 100) + '%'],
];
for (const [id, obj, key, fmt] of CTRL) {
  $(id).addEventListener('input', ev => {
    if (S.current == null && !id.startsWith('a')) return;
    obj()[key] = parseFloat(ev.target.value); $(id + 'o').textContent = fmt(obj()[key]); scheduleDraw();
  });
}
function syncControls() {
  for (const [id, obj, key, fmt] of CTRL) {
    if (S.current == null && !id.startsWith('a')) continue;
    $(id).value = obj()[key]; $(id + 'o').textContent = fmt(obj()[key]);
  }
}
$('flipBtn').onclick = () => { if (S.current == null) return; const t = fitFor(S.current).t; t.flip = !t.flip; scheduleDraw(); };
$('resetBtn').onclick = () => { if (S.current == null) return; S.fits.delete(S.current); syncControls(); scheduleDraw(); };
$('copyBtn').onclick = () => {
  if (S.current == null) return;
  const src = fitFor(S.current), so = S.orig.get(S.current);
  for (const { t } of selectedFronts()) {
    const o = S.orig.get(t[0]);
    if (o.w === so.w && o.h === so.h) S.fits.set(t[0], JSON.parse(JSON.stringify(src)));
  }
  status($('buildStatus'), 'Fit copied to every selected face of the same size.', 'ok');
};
const ghostBtn = $('ghostBtn');
const ghostOn = ev => { ev.preventDefault(); S.ghost = true; scheduleDraw(); };
const ghostOff = () => { if (S.ghost) { S.ghost = false; scheduleDraw(); } };
ghostBtn.addEventListener('pointerdown', ghostOn);
['pointerup', 'pointerleave', 'pointercancel'].forEach(e => ghostBtn.addEventListener(e, ghostOff));
$('pxBtn').onclick = () => { S.px = !S.px; $('pxBtn').textContent = S.px ? 'Smooth view' : 'Pixel view'; scheduleDraw(); };

// drag & zoom on the editor
const wrap = $('editWrap');
let drag = null;
wrap.addEventListener('pointerdown', ev => {
  if (S.current == null) return;
  wrap.setPointerCapture(ev.pointerId); wrap.classList.add('dragging');
  const t = fitFor(S.current).t; drag = { x: ev.clientX, y: ev.clientY, tx: t.x, ty: t.y };
});
wrap.addEventListener('pointermove', ev => {
  if (!drag) return;
  const r = wrap.getBoundingClientRect(), t = fitFor(S.current).t;
  t.x = drag.tx + (ev.clientX - drag.x) / r.width;
  t.y = drag.ty + (ev.clientY - drag.y) / r.height;
  scheduleDraw();
});
['pointerup', 'pointercancel'].forEach(e => wrap.addEventListener(e, () => { drag = null; wrap.classList.remove('dragging'); }));
wrap.addEventListener('wheel', ev => {
  if (S.current == null) return;
  ev.preventDefault();
  const t = fitFor(S.current).t;
  t.s = Math.min(3, Math.max(0.4, t.s * Math.exp(-ev.deltaY * 0.0015)));
  syncControls(); scheduleDraw();
}, { passive: false });

let drawPending = false;
function scheduleDraw() { if (!drawPending) { drawPending = true; requestAnimationFrame(() => { drawPending = false; drawEditor(); }); } }

// --- compositing ---
function adjustPx(r, g, b, A, ratio) {
  r *= ratio[0]; g *= ratio[1]; b *= ratio[2];
  const k = 1 + A.c;
  r = (r - 128) * k + 128 + A.b * 255; g = (g - 128) * k + 128 + A.b * 255; b = (b - 128) * k + 128 + A.b * 255;
  const l = 0.299 * r + 0.587 * g + 0.114 * b, s = 1 + A.sat;
  r = l + (r - l) * s; g = l + (g - l) * s; b = l + (b - l) * s;
  r += A.w * 25; b -= A.w * 25;
  return [r, g, b];
}
// Photo layer (with feathered mask as alpha) at hi-res.
function photoLayer(id) {
  const o = S.orig.get(id), F = fitFor(id), W = o.w * SC, H = o.h * SC;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.save();
  g.translate(W / 2 + F.t.x * W, H / 2 + F.t.y * H);
  g.rotate(F.t.r * Math.PI / 180);
  g.scale(F.t.flip ? -1 : 1, 1);
  const pw = W * F.t.s, ph = pw * S.photo.height / S.photo.width;
  g.drawImage(S.photo, -pw / 2, -ph / 2, pw, ph);
  g.restore();
  g.globalCompositeOperation = 'destination-in';
  g.save();
  g.translate(F.m.cx * W, F.m.cy * H); g.scale(F.m.rx * W, F.m.ry * H);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  gr.addColorStop(0, '#000'); gr.addColorStop(Math.max(0, 1 - F.m.f), '#000'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(-50, -50, 100, 100);
  g.restore();
  return g.getImageData(0, 0, W, H).data;
}
// Mean colour of the central face region (inside 60% of the mask ellipse).
function regionMean(rgba, w, h, m, alphaMin) {
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = ((x + 0.5) / w - m.cx) / m.rx, dy = ((y + 0.5) / h - m.cy) / m.ry;
    if (dx * dx + dy * dy > 0.36) continue;
    const i = (y * w + x) * 4;
    if (rgba[i + 3] < alphaMin) continue;
    r += rgba[i]; g += rgba[i + 1]; b += rgba[i + 2]; n++;
  }
  return n ? [r / n, g / n, b / n] : null;
}
function skinShift(rgba, origMean, userMean, amount) {
  if (!origMean || !userMean || amount <= 0) return rgba;
  const out = new Uint8ClampedArray(rgba);
  const R = [0, 1, 2].map(k => Math.min(2.5, Math.max(0.4, (userMean[k] + 4) / (origMean[k] + 4))));
  const sig2 = 2 * 45 * 45;
  for (let i = 0; i < out.length; i += 4) {
    if (!out[i + 3]) continue;
    const dr = out[i] - origMean[0], dg = out[i + 1] - origMean[1], db = out[i + 2] - origMean[2];
    const wgt = Math.exp(-(dr * dr + dg * dg + db * db) / 3 / sig2) * amount;
    for (let k = 0; k < 3; k++) out[i + k] = out[i + k] * (1 + (R[k] - 1) * wgt);
  }
  return out;
}
// Full composite for one front texture. Returns hi-res and final (w×h) RGBA plus tone info.
function compose(id) {
  const o = S.orig.get(id), F = fitFor(id), W = o.w * SC, H = o.h * SC, A = S.adj;
  const layer = photoLayer(id);
  // stats at texture resolution
  const small = boxDown(layer, W, H, SC);
  const origMean = regionMean(o.rgba, o.w, o.h, F.m, 128);
  const photoMean = regionMean(small, o.w, o.h, F.m, 230);
  let ratio = [1, 1, 1];
  if (origMean && photoMean && A.tone > 0)
    ratio = [0, 1, 2].map(k => 1 + ((origMean[k] + 4) / (photoMean[k] + 4) - 1) * A.tone);
  const userMean = photoMean ? adjustPx(photoMean[0], photoMean[1], photoMean[2], A, ratio) : null;
  const base = skinShift(o.rgba, origMean, userMean, A.skin);
  const hi = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, bi = (((y / SC) | 0) * o.w + ((x / SC) | 0)) * 4;
    const a = layer[i + 3] / 255;
    if (a > 0) {
      const p = adjustPx(layer[i], layer[i + 1], layer[i + 2], A, ratio);
      hi[i] = base[bi] * (1 - a) + p[0] * a; hi[i + 1] = base[bi + 1] * (1 - a) + p[1] * a; hi[i + 2] = base[bi + 2] * (1 - a) + p[2] * a;
    } else { hi[i] = base[bi]; hi[i + 1] = base[bi + 1]; hi[i + 2] = base[bi + 2]; }
    hi[i + 3] = base[bi + 3]; // keep the game's transparency exactly
  }
  const fin = boxDown(hi, W, H, SC);
  for (let i = 3; i < fin.length; i += 4) fin[i] = o.rgba[i];
  return { hi, fin, w: o.w, h: o.h, origMean, userMean };
}
function boxDown(src, W, H, f) {
  const w = W / f, h = H / f, out = new Uint8ClampedArray(w * h * 4), n = f * f;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) {
      const i = ((y * f + yy) * W + x * f + xx) * 4;
      r += src[i]; g += src[i + 1]; b += src[i + 2]; a += src[i + 3];
    }
    const o = (y * w + x) * 4;
    out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = a / n;
  }
  return out;
}
function sidesFor(frontId) {
  const ch = selectedChars().find(c => c.front.some(t => t[0] === frontId));
  return ch ? ch.sides.map(t => t[0]) : [];
}

function drawEditor() {
  const ec = $('editCanvas'), ov = $('editOverlay'), rc = $('resultCanvas'), sp = $('sidesPreview');
  const og = ov.getContext('2d'); og.clearRect(0, 0, ov.width, ov.height);
  if (S.current == null || !S.photo) { ec.getContext('2d').clearRect(0, 0, ec.width, ec.height); sp.innerHTML = ''; return; }
  const id = S.current, o = S.orig.get(id), F = fitFor(id);
  const res = compose(id);
  // main view
  ec.width = o.w * SC; ec.height = o.h * SC;
  ov.width = ec.width; ov.height = ec.height;
  wrap.style.height = (256 * o.h / o.w) + 'px';
  ec.classList.toggle('px', S.px);
  const g = ec.getContext('2d');
  if (S.px) {
    const t = document.createElement('canvas'); t.width = o.w; t.height = o.h;
    t.getContext('2d').putImageData(new ImageData(res.fin, o.w, o.h), 0, 0);
    g.imageSmoothingEnabled = false; g.clearRect(0, 0, ec.width, ec.height); g.drawImage(t, 0, 0, ec.width, ec.height);
  } else g.putImageData(new ImageData(res.hi, ec.width, ec.height), 0, 0);
  if (S.ghost) {
    og.globalAlpha = 0.55; og.imageSmoothingEnabled = false;
    og.drawImage(texCanvas(id), 0, 0, ov.width, ov.height); og.globalAlpha = 1;
  }
  og.setLineDash([5, 4]); og.strokeStyle = 'rgba(179,38,30,.9)'; og.lineWidth = 1.5;
  og.beginPath(); og.ellipse(F.m.cx * ov.width, F.m.cy * ov.height, F.m.rx * ov.width, F.m.ry * ov.height, 0, 0, Math.PI * 2); og.stroke();
  // result preview
  rc.width = o.w; rc.height = o.h; rc.style.height = (64 * o.h / o.w) + 'px';
  rc.getContext('2d').putImageData(new ImageData(res.fin, o.w, o.h), 0, 0);
  // sides preview
  sp.innerHTML = '';
  const sides = [];
  for (const sid of sidesFor(id)) {
    const so = S.orig.get(sid), c = document.createElement('canvas');
    const rgba = skinShift(so.rgba, res.origMean, res.userMean, S.adj.skin);
    c.width = so.w; c.height = so.h; c.style.height = (64 * so.h / so.w) + 'px';
    c.getContext('2d').putImageData(new ImageData(rgba, so.w, so.h), 0, 0);
    sp.append(c);
    sides.push({ w: so.w, h: so.h, rgba });
  }
  if (head) head.setTextures({ w: o.w, h: o.h, rgba: res.fin }, sides[0], sides[1] || sides[0]);
}

// ---------- step 5: build ----------
let dlUrl = null;
$('buildBtn').onclick = async () => {
  const st = $('buildStatus'), log = $('log'), btn = $('buildBtn'), dl = $('dlLink');
  if (!S.rom || !S.photo) return;
  if (typeof CompressionStream === 'undefined') { status(st, 'This browser lacks CompressionStream. Please use a current Chrome, Edge, Firefox or Safari.', 'err'); return; }
  const chars = selectedChars();
  if (!chars.length) { status(st, 'Pick at least one character in step 3.', 'err'); return; }
  btn.disabled = true; dl.hidden = true; log.textContent = '';
  if (dlUrl) { URL.revokeObjectURL(dlUrl); dlUrl = null; }
  const out = new Uint8Array(S.rom);
  const done = new Set();
  const L = s => { log.textContent += s + '\n'; log.scrollTop = log.scrollHeight; };
  try {
    let count = 0;
    for (const ch of chars) {
      let firstRes = null;
      for (const t of ch.front) {
        const [id, off, slot, w, h] = t;
        const res = compose(id);
        if (!firstRes) firstRes = res;
        if (done.has(id)) continue;
        const enc = await encodeTexture(res.fin, w, h, S.orig.get(id).flags, slot);
        out.set(enc.bytes, off); out.fill(0, off + enc.bytes.length, off + slot);
        done.add(id); count++;
        L(`${ch.name.padEnd(22)} face  0x${id.toString(16)}  ${enc.bytes.length}/${slot} bytes, ${enc.colors} colours`);
      }
      if (S.adj.skin > 0 && firstRes) {
        for (const t of ch.sides) {
          const [id, off, slot, w, h] = t;
          if (done.has(id)) continue;
          const so = S.orig.get(id);
          const rgba = skinShift(so.rgba, firstRes.origMean, firstRes.userMean, S.adj.skin);
          const enc = await encodeTexture(rgba, w, h, so.flags, slot);
          out.set(enc.bytes, off); out.fill(0, off + enc.bytes.length, off + slot);
          done.add(id); count++;
          L(`${ch.name.padEnd(22)} side  0x${id.toString(16)}  ${enc.bytes.length}/${slot} bytes, ${enc.colors} colours`);
        }
      }
      await new Promise(r => setTimeout(r, 0));
    }
    // Final self-check: every patched slot must decode from the finished ROM.
    const tex = allTextures();
    for (const id of done) decodeTexture(out, tex.get(id)[1]);
    const blob = new Blob([out], { type: 'application/octet-stream' });
    dlUrl = URL.createObjectURL(blob);
    dl.href = dlUrl; dl.download = `${S.romName} (your face).z64`; dl.textContent = `Download ROM`; dl.title = dl.download;
    dl.hidden = false;
    status(st, `Patched ${count} textures. The ROM exists only in this tab's memory until you download it.`, 'ok');
  } catch (e) {
    status(st, 'Build failed: ' + e.message, 'err');
  } finally { btn.disabled = false; }
};

window.addEventListener('pagehide', () => { if (stream) stopCamera(); });
