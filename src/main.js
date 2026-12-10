import './style.css';
import { GE } from './characters.js';
import { decodeTexture, encodeTexture, normalizeRom, checkRomHeader, allTextures } from './core.js';
import { readHeadModel, buildHead, decodeExtraTexture } from './headmodel.js';
import { createHeadPreview, HEAD_DEFAULTS } from './head3d.js';

const $ = id => document.getElementById(id);
const SC = 8; // editor works at 8x the texture resolution
const PREVIEW_SC = 4; // textures that aren't being edited are previewed at 4x

// A subject is one person: a front photo, an optional side (profile) photo,
// and their own colour settings, since each photo has its own lighting.
let faceSeq = 0;
const DEFAULT_ADJ = { b: 0, c: 0, sat: 0, w: 0, tone: 0.2, skin: 0.7 };
function newFace() {
  const id = ++faceSeq;
  return { id, name: `Subject ${id}`, front: null, side: null, adj: { ...DEFAULT_ADJ } };
}
// Progress is autosaved to localStorage (never the ROM: it is large and not ours to store).
const STORE_KEY = 'fyfo64:state:v1';
let restored = false, saveTimer = null, saveWarned = false;
function scheduleSave() {
  if (!restored) return;
  clearTimeout(saveTimer); saveTimer = setTimeout(saveState, 300);
}
const firstFace = newFace();
const S = {
  rom: null, romName: 'GoldenEye 007', orig: new Map(),
  faces: [firstFace], active: firstFace.id, shotSide: 'front',
  assign: new Map([['James Bond', firstFace.id]]), // character name -> subject id; the selected characters
  src: new Map(),  // texture id -> 'front' | 'side' | 'keep', when the user picked one
  fits: new Map(), // `${subject}:${source}:${texture}` -> fit
  curChar: null, current: null,
  ghost: false, px: false,
};
const CHAR = new Map(GE.chars.map(c => [c.name, c]));
const faceById = id => S.faces.find(f => f.id === id);
const activeFace = () => faceById(S.active);
const charFace = ch => faceById(S.assign.get(ch.name));
const hasPhoto = f => !!(f && (f.front || f.side));

// Every texture of a character, fronts first.
function texList(ch) {
  return [
    ...ch.front.map((t, i) => ({ t, kind: 'front', label: ch.front.length > 1 ? `Face ${i + 1}` : 'Face' })),
    ...ch.sides.map((t, i) => ({ t, kind: 'side', label: `Side ${i + 1}` })),
  ];
}
// What a texture is made from: the subject's 'front' or 'side' photo, or 'keep'
// (the original, recoloured). Falls back to 'keep' when that photo is missing.
function wantedSrc(e) { return S.src.get(e.t[0]) ?? e.kind; }
function srcFor(e, face) {
  const s = wantedSrc(e);
  return s !== 'keep' && face && face[s] ? s : 'keep';
}

// 3D head preview (optional: skipped if WebGL is unavailable)
let head = null;
try { head = createHeadPreview($('head3d')); } catch (e) { console.warn('3D preview disabled:', e); }
if (!head) $('monitor').classList.add('off');

// The game's own head model for a character, read from the user's ROM the first
// time it is shown: { model, extras }. `extras` holds the textures a head uses
// besides the character's own (hair, hats), by image id. null if the ROM has no
// readable head for them, in which case the preview falls back to a stand-in.
const headCache = new Map();
const PLAIN = { w: 1, h: 1, rgba: new Uint8ClampedArray([96, 90, 86, 255]) };
function gameHead(ch) {
  if (!S.rom) return null;
  if (!headCache.has(ch.name)) {
    let found = null;
    try {
      const own = texList(ch).map(e => e.t[0]);
      const model = buildHead(readHeadModel(S.rom, GE.models[ch.model]), own);
      if (model.parts.length) {
        const extras = new Map();
        for (const id of model.textures) {
          if (own.includes(id)) continue;
          const at = GE.extra.find(x => x[0] === id);
          extras.set(id, (at && decodeExtraTexture(S.rom, at[1])) || PLAIN);
        }
        found = { model, extras };
      }
    } catch (e) { console.warn(`No 3D head for ${ch.name}:`, e); }
    headCache.set(ch.name, found);
  }
  return headCache.get(ch.name);
}
let shownHead;  // the cache entry the preview is showing, to know when to swap
function showHead(ch) {
  const gh = gameHead(ch);
  if (gh !== shownHead) {
    shownHead = gh;
    head.setModel(gh ? gh.model : null);
    // The shape sliders only shape the stand-in head.
    for (const id of ['hWrapL', 'hWidthL']) $(id).hidden = !!gh;
    $('headHint').textContent = gh
      ? "Click a texture to edit it. The head is the game's own model, read from your ROM."
      : "Click a texture to edit it. The head is a stand-in, not the game's model; the textures are exact. Compare with the game in an emulator and use “Match the game” to bring the two closer.";
  }
  return gh;
}

function unlock(id) { $(id).classList.remove('locked'); }
function lock(id) { $(id).classList.add('locked'); }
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
    headCache.clear(); shownHead = undefined;
    const conv = format !== 'z64' ? ` Converted from .${format} byte order.` : '';
    if (hash === GE.sha1) status(st, `Verified: original GoldenEye 007 cartridge (US v1.0).${conv}`, 'ok');
    else status(st, `GoldenEye 007 (US) detected. It isn't byte-identical to the original release (perhaps already patched here), but every face texture was found.${conv}`, 'warn');
    buildGrids(); unlock('s2'); unlock('s3');
    renderSubjects(); syncCards();
    if (S.faces.some(hasPhoto)) { unlock('s4'); unlock('s5'); refreshEditor(); }
  } catch (e) { status(st, e.message, 'err'); }
}

// ---------- step 2: subjects and photos ----------
const video = $('video'), guide = $('guide');
let stream = null;
// Face landmarks inside the 1:2 capture box, measured from the game's front-face textures.
const LM = { eyes: 0.51, mouth: 0.69, cx: 0.5, cy: 0.53, rx: 0.36, ry: 0.28, boxH: 0.92 };

// A small canvas with a subject's photo (front if there is one), or an empty frame.
function faceThumb(face, w = 24, h = 48) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'), p = face && (face.front || face.side);
  g.fillStyle = '#11161a'; g.fillRect(0, 0, w, h);
  if (p) { g.imageSmoothingQuality = 'high'; g.drawImage(p, 0, 0, w, h); }
  else { g.fillStyle = '#5b6a70'; g.font = `bold ${Math.round(w * 0.6)}px ui-monospace, monospace`; g.textAlign = 'center'; g.fillText('?', w / 2, h * 0.62); }
  return c;
}

// The subject chips, in step 2 (with "New subject") and step 3 (to pick who you're assigning).
function renderSubjects() {
  scheduleSave();
  for (const [el, withAdd] of [[$('subjects'), true], [$('subjects3'), false]]) {
    el.innerHTML = '';
    for (const f of S.faces) {
      const b = document.createElement('button');
      b.className = 'chip' + (f.id === S.active ? ' on' : '');
      b.setAttribute('aria-pressed', f.id === S.active);
      const nm = document.createElement('span'); nm.textContent = f.name;
      const n = [...S.assign.values()].filter(id => id === f.id).length;
      const sub = document.createElement('small');
      sub.textContent = withAdd ? (f.front ? (f.side ? 'front + side' : 'front') : f.side ? 'side' : 'no photo') : `${n} target${n === 1 ? '' : 's'}`;
      const txt = document.createElement('span'); txt.className = 'txt'; txt.append(nm, sub);
      b.append(faceThumb(f), txt);
      b.onclick = () => { S.active = f.id; renderSubjects(); renderShots(); };
      el.append(b);
    }
    if (withAdd) {
      const add = document.createElement('button'); add.className = 'chip add'; add.textContent = '+ New subject';
      add.onclick = () => {
        const f = newFace(); S.faces.push(f); S.active = f.id;
        setShotSide('front');
        renderSubjects(); renderShots(); syncCards(); syncFaceSelect();
        status($('photoStatus'), `${f.name} added. Take or load their front photo, then assign them to characters in step 3.`, 'ok');
        $('faceName').focus(); $('faceName').select();
      };
      el.append(add);
    }
  }
}

function renderShots() {
  const f = activeFace();
  for (const fig of document.querySelectorAll('.shots .polaroid')) {
    const side = fig.dataset.side, c = fig.querySelector('canvas'), g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    if (f[side]) g.drawImage(f[side], 0, 0);
    fig.classList.toggle('on', side === S.shotSide);
    fig.classList.toggle('empty', !f[side]);
  }
  $('faceName').value = f.name;
  $('faceDel').disabled = S.faces.length < 2;
}

function setShotSide(side) {
  S.shotSide = side; scheduleSave();
  for (const [id, sd] of [['takeFront', 'front'], ['takeSide', 'side']]) {
    $(id).classList.toggle('on', sd === side); $(id).setAttribute('aria-pressed', sd === side);
  }
  $('camHint').textContent = side === 'front'
    ? "Face the camera straight on in even light. Put your eyes on the upper line, your mouth on the lower line, and your face inside the oval. There's a 3-second countdown."
    : "Optional. Turn your head 90° to your right so the camera sees your left ear, keeping your eyes and mouth on the same lines. Used for the side textures of the head.";
  renderShots();
}
$('takeFront').onclick = () => setShotSide('front');
$('takeSide').onclick = () => setShotSide('side');
for (const fig of document.querySelectorAll('.shots .polaroid')) {
  fig.addEventListener('click', ev => { if (!ev.target.closest('.clear')) setShotSide(fig.dataset.side); });
  fig.querySelector('.clear').onclick = () => {
    activeFace()[fig.dataset.side] = null;
    renderShots(); renderSubjects(); syncCards(); refreshEditor();
  };
}
$('faceName').addEventListener('input', ev => {
  activeFace().name = ev.target.value.trim() || `Subject ${S.active}`;
  renderSubjects(); syncCards(); syncFaceSelect(); refreshEditorTabs();
});
$('faceName').addEventListener('change', renderShots);
$('faceDel').onclick = () => {
  if (S.faces.length < 2) return;
  const f = activeFace();
  S.faces = S.faces.filter(x => x !== f);
  for (const [name, id] of [...S.assign]) if (id === f.id) S.assign.delete(name);
  for (const k of [...S.fits.keys()]) if (k.startsWith(f.id + ':')) S.fits.delete(k);
  S.active = S.faces[0].id;
  renderSubjects(); renderShots(); syncCards(); refreshEditor();
  status($('photoStatus'), `${f.name} removed, along with their targets.`, 'ok');
};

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
    g.font = 'bold 12px ui-monospace, Menlo, monospace';
    if (S.shotSide === 'front') {
      g.strokeStyle = '#f2c14e'; g.lineWidth = 2;
      g.beginPath(); g.ellipse(b.x + b.w * LM.cx, b.y + b.h * LM.cy, b.w * LM.rx, b.h * LM.ry, 0, 0, Math.PI * 2); g.stroke();
    } else {
      // Profile: an ear marker in the middle of the head, and a reminder which way to turn.
      g.strokeStyle = '#f2c14e'; g.lineWidth = 2;
      g.beginPath(); g.ellipse(b.x + b.w * 0.5, b.y + b.h * 0.58, b.w * 0.09, b.h * 0.07, 0, 0, Math.PI * 2); g.stroke();
      g.fillStyle = '#f2c14e'; g.textAlign = 'center';
      g.fillText('PROFILE · EAR HERE', b.x + b.w / 2, b.y + b.h * 0.58 + b.h * 0.07 + 16);
      g.textAlign = 'start';
    }
    g.setLineDash([6, 5]); g.strokeStyle = 'rgba(160,255,200,.9)';
    for (const [yy, label] of [[LM.eyes, 'eyes'], [LM.mouth, 'mouth']]) {
      const y = b.y + b.h * yy;
      g.beginPath(); g.moveTo(b.x + b.w * 0.08, y); g.lineTo(b.x + b.w * 0.92, y); g.stroke();
      g.fillStyle = 'rgba(200,255,220,.95)'; g.fillText(label.toUpperCase(), b.x + b.w + 8, y + 4);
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
    const keepGoing = S.shotSide === 'front' && !activeFace().side;
    setPhoto(c);
    // Straight on to the optional profile shot, with the camera still running.
    if (keepGoing) { setShotSide('side'); $('camShoot').disabled = false; }
    else stopCamera();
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
    setPhoto(c);
  };
  img.onerror = () => { URL.revokeObjectURL(url); status($('photoStatus'), 'Could not read that image.', 'err'); };
  img.src = url;
  ev.target.value = '';
});

function setPhoto(c) {
  const f = activeFace(), side = S.shotSide;
  f[side] = c;
  renderShots(); renderSubjects(); syncCards();
  const msg = side === 'front'
    ? (f.side ? `${f.name}: front photo saved.` : `${f.name}: front photo saved. A side photo is optional: it's used for the side textures of the head.`)
    : `${f.name}: side photo saved. Side textures now use it; you can change that per texture in step 4.`;
  status($('photoStatus'), msg, 'ok');
  if (S.rom) { unlock('s4'); unlock('s5'); }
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
      const who = document.createElement('span'); who.className = 'who';
      const nm = document.createElement('div'); nm.className = 'nm'; nm.textContent = ch.name;
      const sub = document.createElement('div'); sub.className = 'sub';
      card.append(cv, who, nm, sub);
      card.onclick = () => {
        // Assign the highlighted subject; clicking a character that already has them removes it.
        if (S.assign.get(ch.name) === S.active) S.assign.delete(ch.name); else S.assign.set(ch.name, S.active);
        syncCards(); refreshEditor();
      };
      card.dataset.name = ch.name;
      el.append(card);
    }
  }
  syncCards();
}
function syncCards() {
  scheduleSave();
  const many = S.faces.length > 1;
  document.querySelectorAll('.card').forEach(c => {
    const ch = CHAR.get(c.dataset.name), f = charFace(ch);
    c.classList.toggle('on', !!f);
    c.dataset.stamp = f && many ? f.name : 'Target';
    const who = c.querySelector('.who'); who.innerHTML = '';
    if (f) who.append(faceThumb(f, 20, 40));
    const n = ch.front.length + ch.sides.length;
    c.querySelector('.sub').textContent = f && many ? `${f.name}` : `${n} texture${n === 1 ? '' : 's'}`;
  });
  if ($('subjects3').childElementCount) {
    // keep the target counts on the step-3 chips current
    const chips = $('subjects3').querySelectorAll('.chip');
    S.faces.forEach((f, i) => {
      const n = [...S.assign.values()].filter(id => id === f.id).length;
      if (chips[i]) chips[i].querySelector('small').textContent = `${n} target${n === 1 ? '' : 's'}`;
    });
  }
}
function assignAll(chars) { for (const c of chars) S.assign.set(c.name, S.active); syncCards(); refreshEditor(); }
$('selMain').onclick = () => assignAll(GE.chars.filter(c => c.group === 'main'));
$('selAll').onclick = () => assignAll(GE.chars);
$('selRandom').onclick = () => {
  const ids = S.faces.filter(hasPhoto).map(f => f.id);
  if (!ids.length) { status($('photoStatus'), 'Take at least one photo first.', 'err'); return; }
  // Shuffle so every subject gets a fair share before anyone repeats.
  const order = GE.chars.map(c => c.name).sort(() => Math.random() - 0.5);
  order.forEach((name, i) => S.assign.set(name, ids[i % ids.length]));
  syncCards(); refreshEditor();
};
$('selNone').onclick = () => { S.assign.clear(); syncCards(); refreshEditor(); };

// ---------- step 4: editor ----------
function defaultFit(w, h, src) {
  if (h >= 2 * w) {
    // A profile replaces more of the texture than a front face does.
    const m = src === 'side' ? { cx: 0.5, cy: 0.52, rx: 0.46, ry: 0.36, f: 0.35 } : { cx: 0.5, cy: 0.55, rx: 0.40, ry: 0.29, f: 0.35 };
    return { t: { x: 0, y: 0, s: 1, sx: 1, sy: 1, r: 0, flip: false }, m };
  }
  // square textures: keep the photo's aspect, centre the face
  const s = 0.85, photoH = 2 * s; // in units of texture width (= height here)
  return { t: { x: 0, y: -(LM.cy - 0.5) * photoH, s, sx: 1, sy: 1, r: 0, flip: false }, m: { cx: 0.5, cy: 0.5, rx: 0.42, ry: 0.42, f: 0.35 } };
}
function getFit(face, src, id) {
  const k = `${face.id}:${src}:${id}`;
  if (!S.fits.has(k)) { const o = S.orig.get(id); S.fits.set(k, defaultFit(o.w, o.h, src)); }
  return S.fits.get(k);
}
function selectedChars() { return GE.chars.filter(c => S.assign.has(c.name)); }

// What the editor is working on: character, subject, texture and its fit (null when it keeps the original).
function cur() {
  const ch = S.curChar != null && CHAR.get(S.curChar), face = ch && charFace(ch);
  const e = face && texList(ch).find(e => e.t[0] === S.current);
  if (!e) return null;
  const src = srcFor(e, face);
  return { ch, face, e, src, fit: src === 'keep' ? null : getFit(face, src, e.t[0]) };
}

function refreshEditorTabs() {
  const tabs = $('tabs'), chars = selectedChars(), many = S.faces.length > 1;
  tabs.innerHTML = '';
  if (!chars.length) { tabs.textContent = 'Pick at least one character in step 3.'; return; }
  for (const ch of chars) {
    const b = document.createElement('button');
    const label = document.createElement('span'); label.textContent = ch.name.replace(/ \(.*\)/, '');
    b.append(texCanvas(ch.front[0][0]), label);
    if (many) { const w = document.createElement('small'); w.textContent = charFace(ch).name; b.append(w); }
    b.classList.toggle('on', ch.name === S.curChar);
    b.onclick = () => { S.curChar = ch.name; S.current = ch.front[0][0]; refreshEditor(); };
    tabs.append(b);
  }
}
function syncFaceSelect() {
  const sel = $('faceSel'), c = cur();
  sel.innerHTML = '';
  for (const f of S.faces) sel.append(new Option(f.name + (hasPhoto(f) ? '' : ' (no photo)'), f.id));
  sel.disabled = !c;
  if (c) sel.value = c.face.id;
}
function renderTexList() {
  const el = $('texList'), c = cur();
  el.innerHTML = '';
  if (!c) return;
  for (const e of texList(c.ch)) {
    const b = document.createElement('button');
    b.className = 'tex' + (e.t[0] === S.current ? ' on' : '');
    const cv = document.createElement('canvas'); cv.dataset.id = e.t[0];
    const o = S.orig.get(e.t[0]); cv.width = o.w; cv.height = o.h; cv.style.height = (64 * o.h / o.w) + 'px';
    const lb = document.createElement('span'), src = srcFor(e, c.face);
    lb.innerHTML = `${e.label}<small>${{ front: 'front photo', side: 'side photo', keep: 'original' }[src]}</small>`;
    b.append(cv, lb);
    b.onclick = () => { S.current = e.t[0]; refreshEditor(); };
    el.append(b);
  }
}
function syncTextureFields() {
  const c = cur(), sel = $('srcSel');
  syncFaceSelect();
  sel.disabled = !c;
  for (const opt of sel.options) opt.disabled = !!c && opt.value !== 'keep' && !c.face[opt.value];
  const hint = $('srcHint');
  if (!c) { hint.textContent = ''; }
  else {
    sel.value = c.src;
    const wanted = wantedSrc(c.e);
    hint.textContent = c.src === 'keep'
      ? (wanted !== 'keep'
        ? `${c.face.name} has no ${wanted} photo, so this texture keeps the original art, recoloured to the subject's skin. Add one in step 2 or pick another source.`
        : "This texture keeps the original art, recoloured to the subject's skin by “Recolour skin to mine”.")
      : c.e.kind === 'side' && c.src === 'front'
        ? 'Some side textures are close to a front view; the front photo can fit them better than a profile.'
        : '';
  }
  $('fsPhoto').disabled = $('fsBlend').disabled = !c || !c.fit;
}

function refreshEditor() {
  scheduleSave();
  if (!S.rom) return;
  const chars = selectedChars();
  if (!chars.some(c => c.name === S.curChar)) S.curChar = chars.length ? chars[0].name : null;
  const ch = S.curChar != null ? CHAR.get(S.curChar) : null;
  if (ch && !texList(ch).some(e => e.t[0] === S.current)) S.current = ch.front[0][0];
  if (!ch) S.current = null;
  refreshEditorTabs(); renderTexList(); syncTextureFields(); syncControls(); drawEditor();
}
$('faceSel').onchange = ev => {
  if (S.curChar == null) return;
  S.assign.set(S.curChar, +ev.target.value);
  syncCards(); renderSubjects(); refreshEditor();
};
$('srcSel').onchange = ev => { if (S.current == null) return; S.src.set(S.current, ev.target.value); refreshEditor(); };

// controls
const fitPart = k => () => cur()?.fit?.[k];
const adj = () => cur()?.face.adj;
const CTRL = [
  ['tS', fitPart('t'), 's', v => v.toFixed(2) + '×'],
  ['tSx', fitPart('t'), 'sx', v => Math.round(v * 100) + '%'],
  ['tSy', fitPart('t'), 'sy', v => Math.round(v * 100) + '%'],
  ['tR', fitPart('t'), 'r', v => v.toFixed(1) + '°'],
  ['mRx', fitPart('m'), 'rx', v => Math.round(v * 200) + '%'],
  ['mRy', fitPart('m'), 'ry', v => Math.round(v * 200) + '%'],
  ['mCy', fitPart('m'), 'cy', v => Math.round(v * 100) + '%'],
  ['mF', fitPart('m'), 'f', v => Math.round(v * 100) + '%'],
  ['aB', adj, 'b', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aC', adj, 'c', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aSat', adj, 'sat', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aW', adj, 'w', v => (v > 0 ? '+' : '') + Math.round(v * 100)],
  ['aTone', adj, 'tone', v => Math.round(v * 100) + '%'],
  ['aSkin', adj, 'skin', v => Math.round(v * 100) + '%'],
];
for (const [id, obj, key, fmt] of CTRL) {
  $(id).addEventListener('input', ev => {
    const o = obj(); if (!o) return;
    o[key] = parseFloat(ev.target.value); $(id + 'o').textContent = fmt(o[key]); scheduleDraw();
  });
}
function syncControls() {
  for (const [id, obj, key, fmt] of CTRL) {
    const o = obj();
    $(id).disabled = !o;
    if (o) { $(id).value = o[key]; $(id + 'o').textContent = fmt(o[key]); }
  }
}
$('flipBtn').onclick = () => { const c = cur(); if (!c?.fit) return; c.fit.t.flip = !c.fit.t.flip; scheduleDraw(); };
$('resetBtn').onclick = () => {
  const c = cur(); if (!c?.fit) return;
  S.fits.delete(`${c.face.id}:${c.src}:${c.e.t[0]}`); syncControls(); scheduleDraw();
};
$('copyBtn').onclick = () => {
  const c = cur(); if (!c?.fit) return;
  const so = S.orig.get(c.e.t[0]);
  let n = 0;
  for (const ch of selectedChars()) {
    const face = charFace(ch);
    if (face !== c.face) continue;
    for (const e of texList(ch)) {
      const o = S.orig.get(e.t[0]);
      if (e.t[0] === c.e.t[0] || srcFor(e, face) !== c.src || o.w !== so.w || o.h !== so.h) continue;
      S.fits.set(`${face.id}:${c.src}:${e.t[0]}`, structuredClone(c.fit)); n++;
    }
  }
  status($('buildStatus'), n ? `Fit copied to ${n} more texture${n === 1 ? '' : 's'} made from ${c.face.name}'s ${c.src} photo.` : `No other selected texture of this size uses ${c.face.name}'s ${c.src} photo.`, n ? 'ok' : 'warn');
  renderTexList(); scheduleDraw();
};
const ghostBtn = $('ghostBtn');
const ghostOn = ev => { ev.preventDefault(); S.ghost = true; scheduleDraw(); };
const ghostOff = () => { if (S.ghost) { S.ghost = false; scheduleDraw(); } };
ghostBtn.addEventListener('pointerdown', ghostOn);
['pointerup', 'pointerleave', 'pointercancel'].forEach(e => ghostBtn.addEventListener(e, ghostOff));
$('pxBtn').onclick = () => { S.px = !S.px; $('pxBtn').textContent = S.px ? 'Smooth view' : 'Pixel view'; scheduleDraw(); };
// Stand-in head shape, so the preview can be brought closer to what the game shows.
const headShape = { ...HEAD_DEFAULTS };
const SHAPE_CTRL = [['hWrap', 'wrap', v => `±${v}°`], ['hWidth', 'width', v => Math.round(v * 100) + '%']];
function syncHeadShapeUi() {
  for (const [id, key, fmt] of SHAPE_CTRL) { $(id).value = headShape[key]; $(id + 'o').textContent = fmt(headShape[key]); }
  $('hLight').value = String(headShape.flat);
}
syncHeadShapeUi();
for (const [id, key, fmt] of SHAPE_CTRL) {
  $(id).addEventListener('input', ev => {
    headShape[key] = parseFloat(ev.target.value); $(id + 'o').textContent = fmt(headShape[key]);
    if (head) head.setHeadShape({ [key]: headShape[key] });
    scheduleSave();
  });
}
$('hLight').onchange = ev => { headShape.flat = +ev.target.value; if (head) head.setHeadShape({ flat: headShape.flat }); scheduleSave(); };
if (!head) for (const id of ['hWrap', 'hWidth', 'hLight']) $(id).disabled = true;

// drag & zoom on the editor
const wrap = $('editWrap');
let drag = null;
wrap.addEventListener('pointerdown', ev => {
  const t = cur()?.fit?.t; if (!t) return;
  wrap.setPointerCapture(ev.pointerId); wrap.classList.add('dragging');
  drag = { x: ev.clientX, y: ev.clientY, tx: t.x, ty: t.y, t };
});
wrap.addEventListener('pointermove', ev => {
  if (!drag) return;
  const r = wrap.getBoundingClientRect();
  drag.t.x = drag.tx + (ev.clientX - drag.x) / r.width;
  drag.t.y = drag.ty + (ev.clientY - drag.y) / r.height;
  scheduleDraw();
});
['pointerup', 'pointercancel'].forEach(e => wrap.addEventListener(e, () => { drag = null; wrap.classList.remove('dragging'); }));
wrap.addEventListener('wheel', ev => {
  const t = cur()?.fit?.t; if (!t) return;
  ev.preventDefault();
  // Shift: stretch wider/narrower. Alt: taller/shorter. Plain: zoom.
  // (Some browsers report Shift+wheel as horizontal scrolling, hence deltaX.)
  const d = Math.exp(-(ev.deltaY || ev.deltaX) * 0.0015);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  if (ev.shiftKey) t.sx = clamp(t.sx * d, 0.6, 1.6);
  else if (ev.altKey) t.sy = clamp(t.sy * d, 0.6, 1.6);
  else t.s = clamp(t.s * d, 0.4, 3);
  syncControls(); scheduleDraw();
}, { passive: false });

let drawPending = false;
function scheduleDraw() { scheduleSave(); if (!drawPending) { drawPending = true; requestAnimationFrame(() => { drawPending = false; drawEditor(); }); } }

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
// Photo layer (with feathered mask as alpha) at W×H.
function photoLayer(photo, F, W, H) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high';
  g.save();
  g.translate(W / 2 + F.t.x * W, H / 2 + F.t.y * H);
  g.rotate(F.t.r * Math.PI / 180);
  g.scale(F.t.flip ? -1 : 1, 1);
  // Zoom scales both ways; the stretches act along the photo's own axes, after rotation.
  const pw = W * F.t.s * F.t.sx, ph = W * F.t.s * F.t.sy * photo.height / photo.width;
  g.drawImage(photo, -pw / 2, -ph / 2, pw, ph);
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
// Composite a photo onto one texture at sc× resolution. Returns hi-res and final (w×h) RGBA plus tone info.
function compose(id, photo, F, A, sc) {
  const o = S.orig.get(id), W = o.w * sc, H = o.h * sc;
  const layer = photoLayer(photo, F, W, H);
  // stats at texture resolution
  const small = boxDown(layer, W, H, sc);
  const origMean = regionMean(o.rgba, o.w, o.h, F.m, 128);
  const photoMean = regionMean(small, o.w, o.h, F.m, 230);
  let ratio = [1, 1, 1];
  if (origMean && photoMean && A.tone > 0)
    ratio = [0, 1, 2].map(k => 1 + ((origMean[k] + 4) / (photoMean[k] + 4) - 1) * A.tone);
  const userMean = photoMean ? adjustPx(photoMean[0], photoMean[1], photoMean[2], A, ratio) : null;
  const base = skinShift(o.rgba, origMean, userMean, A.skin);
  const hi = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, bi = (((y / sc) | 0) * o.w + ((x / sc) | 0)) * 4;
    const a = layer[i + 3] / 255;
    if (a > 0) {
      const p = adjustPx(layer[i], layer[i + 1], layer[i + 2], A, ratio);
      hi[i] = base[bi] * (1 - a) + p[0] * a; hi[i + 1] = base[bi + 1] * (1 - a) + p[1] * a; hi[i + 2] = base[bi + 2] * (1 - a) + p[2] * a;
    } else { hi[i] = base[bi]; hi[i + 1] = base[bi + 1]; hi[i + 2] = base[bi + 2]; }
    hi[i + 3] = base[bi + 3]; // keep the game's transparency exactly
  }
  const fin = boxDown(hi, W, H, sc);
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
// Final pixels for every texture of a character, keyed by texture id.
// Photo-based textures go first: the first of them sets the skin tone that the
// textures keeping their original art are recoloured towards.
// `scFor(id)` gives the working resolution of each photo-based texture.
function charResults(ch, scFor) {
  const face = charFace(ch), list = texList(ch), res = new Map();
  if (!face) return res;
  let ref = null;
  for (const e of list) {
    const src = srcFor(e, face); if (src === 'keep') continue;
    const r = compose(e.t[0], face[src], getFit(face, src, e.t[0]), face.adj, scFor(e.t[0]));
    r.src = src; r.changed = true;
    if (!ref && r.userMean) ref = r;
    res.set(e.t[0], r);
  }
  for (const e of list) {
    if (res.has(e.t[0])) continue;
    const o = S.orig.get(e.t[0]);
    const rgba = ref ? skinShift(o.rgba, ref.origMean, ref.userMean, face.adj.skin) : o.rgba;
    res.set(e.t[0], { src: 'keep', hi: null, fin: rgba, w: o.w, h: o.h, changed: rgba !== o.rgba });
  }
  return res;
}

function drawEditor() {
  const ec = $('editCanvas'), ov = $('editOverlay');
  const og = ov.getContext('2d'); og.clearRect(0, 0, ov.width, ov.height);
  const c = cur();
  if (!c) { ec.getContext('2d').clearRect(0, 0, ec.width, ec.height); return; }
  const id = c.e.t[0], o = S.orig.get(id), F = c.fit;
  const all = charResults(c.ch, tid => tid === id ? SC : PREVIEW_SC), res = all.get(id);
  // main view
  ec.width = o.w * SC; ec.height = o.h * SC;
  ov.width = ec.width; ov.height = ec.height;
  wrap.style.height = (256 * o.h / o.w) + 'px';
  wrap.classList.toggle('static', !F);
  const pixel = S.px || !res.hi;
  ec.classList.toggle('px', pixel);
  const g = ec.getContext('2d');
  if (pixel) {
    const t = document.createElement('canvas'); t.width = o.w; t.height = o.h;
    t.getContext('2d').putImageData(new ImageData(res.fin, o.w, o.h), 0, 0);
    g.imageSmoothingEnabled = false; g.clearRect(0, 0, ec.width, ec.height); g.drawImage(t, 0, 0, ec.width, ec.height);
  } else g.putImageData(new ImageData(res.hi, ec.width, ec.height), 0, 0);
  if (S.ghost) {
    og.globalAlpha = 0.55; og.imageSmoothingEnabled = false;
    og.drawImage(texCanvas(id), 0, 0, ov.width, ov.height); og.globalAlpha = 1;
  }
  if (F) {
    og.setLineDash([5, 4]); og.strokeStyle = 'rgba(179,38,30,.9)'; og.lineWidth = 1.5;
    og.beginPath(); og.ellipse(F.m.cx * ov.width, F.m.cy * ov.height, F.m.rx * ov.width, F.m.ry * ov.height, 0, 0, Math.PI * 2); og.stroke();
  }
  // every texture of this character
  for (const cv of $('texList').querySelectorAll('canvas')) {
    const r = all.get(+cv.dataset.id);
    if (r) cv.getContext('2d').putImageData(new ImageData(r.fin, r.w, r.h), 0, 0);
  }
  // 3D head
  if (head) {
    const tex = t => { const r = all.get(t[0]); return { w: r.w, h: r.h, rgba: r.fin }; };
    const sides = c.ch.sides.map(tex);
    const gh = showHead(c.ch);
    const byId = gh && new Map([...gh.extras, ...texList(c.ch).map(e => [e.t[0], tex(e.t)])]);
    head.setTextures(tex(c.ch.front[0]), sides[0], sides[1] || sides[0], byId);
  }
}

// ---------- step 5: build ----------
let dlUrl = null;
$('buildBtn').onclick = async () => {
  const st = $('buildStatus'), log = $('log'), btn = $('buildBtn'), dl = $('dlLink');
  if (!S.rom) return;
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
      const face = charFace(ch);
      if (!hasPhoto(face)) { L(`${ch.name.padEnd(22)} skipped: ${face.name} has no photo`); continue; }
      const res = charResults(ch, () => SC);
      for (const e of texList(ch)) {
        const [id, off, slot, w, h] = e.t, r = res.get(id);
        if (!r.changed || done.has(id)) continue;
        const enc = await encodeTexture(r.fin, w, h, S.orig.get(id).flags, slot);
        out.set(enc.bytes, off); out.fill(0, off + enc.bytes.length, off + slot);
        done.add(id); count++;
        L(`${ch.name.padEnd(22)} ${e.label.toLowerCase().padEnd(6)} 0x${id.toString(16)}  ${r.src.padEnd(5)} ${enc.bytes.length}/${slot} bytes, ${enc.colors} colours`);
      }
      await new Promise(r => setTimeout(r, 0));
    }
    if (!count) throw new Error('nothing to patch. Give the selected characters a subject with a photo.');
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

// ---------- saved progress ----------
const photoUrls = new WeakMap(); // encoding a photo is slow, so only do it once per canvas
function photoUrl(c) {
  if (!c) return null;
  let u = photoUrls.get(c);
  if (!u) { u = c.toDataURL('image/jpeg', 0.9); photoUrls.set(c, u); }
  return u;
}
function saveState() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!restored) return;
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify({
      v: 1,
      faces: S.faces.map(f => ({ id: f.id, name: f.name, adj: f.adj, front: photoUrl(f.front), side: photoUrl(f.side) })),
      active: S.active, shotSide: S.shotSide,
      assign: [...S.assign], src: [...S.src], fits: [...S.fits],
      curChar: S.curChar, current: S.current, px: S.px, headShape,
    }));
    saveWarned = false;
  } catch (e) {
    if (!saveWarned) { saveWarned = true; status($('photoStatus'), 'Could not autosave your progress (browser storage is full or disabled).', 'warn'); }
  }
}
function loadPhoto(url) {
  return new Promise(resolve => {
    if (!url) return resolve(null);
    const img = new Image();
    img.onload = () => {
      const c = document.createElement('canvas'); c.width = 400; c.height = 800;
      c.getContext('2d').drawImage(img, 0, 0, 400, 800);
      photoUrls.set(c, url);
      resolve(c);
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
async function restoreState() {
  let d;
  try { d = JSON.parse(localStorage.getItem(STORE_KEY)); } catch { return; }
  if (!d || d.v !== 1 || !Array.isArray(d.faces) || !d.faces.length) return;
  try {
    const faces = await Promise.all(d.faces.map(async f => ({
      id: f.id, name: String(f.name), adj: { ...DEFAULT_ADJ, ...f.adj },
      front: await loadPhoto(f.front), side: await loadPhoto(f.side),
    })));
    S.faces = faces;
    faceSeq = Math.max(...faces.map(f => f.id));
    S.active = faces.some(f => f.id === d.active) ? d.active : faces[0].id;
    S.shotSide = d.shotSide === 'side' ? 'side' : 'front';
    S.assign = new Map((d.assign || []).filter(([n, id]) => CHAR.has(n) && faceById(id)));
    S.src = new Map(d.src || []);
    S.fits = new Map((d.fits || []).filter(([k]) => faceById(+k.split(':')[0])));
    S.curChar = d.curChar ?? null; S.current = d.current ?? null;
    S.px = !!d.px; $('pxBtn').textContent = S.px ? 'Smooth view' : 'Pixel view';
    Object.assign(headShape, d.headShape);
    syncHeadShapeUi();
    if (head) head.setHeadShape({ ...headShape });
  } catch (e) { console.warn('Could not restore saved progress:', e); }
}

$('clearAll').onclick = () => {
  if (!confirm('Clear all saved progress? This removes every subject, photo, target and edit.')) return;
  clearTimeout(saveTimer); saveTimer = null;
  try { localStorage.removeItem(STORE_KEY); } catch { /* ignore */ }
  if (stream) stopCamera();
  faceSeq = 0;
  const f = newFace();
  S.faces = [f]; S.active = f.id; S.assign = new Map([['James Bond', f.id]]);
  S.src.clear(); S.fits.clear(); S.curChar = null; S.current = null;
  S.px = false; $('pxBtn').textContent = 'Pixel view';
  Object.assign(headShape, HEAD_DEFAULTS); syncHeadShapeUi();
  if (head) head.setHeadShape({ ...headShape });
  setShotSide('front'); renderSubjects(); syncCards(); syncFaceSelect();
  if (S.rom) { lock('s4'); lock('s5'); refreshEditor(); }
  status($('photoStatus'), 'All saved progress cleared.', 'ok');
};

restoreState().finally(() => {
  restored = true;
  renderSubjects(); setShotSide(S.shotSide); syncCards();
  if (S.rom) { if (S.faces.some(hasPhoto)) { unlock('s4'); unlock('s5'); } refreshEditor(); }
});
window.addEventListener('pagehide', () => { saveState(); if (stream) stopCamera(); });
