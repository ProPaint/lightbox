'use strict';
/* Lightbox: trace images through paper laid on a phone or tablet screen.
   Units: everything geometric is in millimetres; S.pxPerMm converts to CSS px. */

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const cm = (mm) => (mm / 10).toFixed(1);

const CARD_W = 85.6, CARD_H = 53.98;
const PAPERS = { A6: [105, 148], A5: [148, 210], A4: [210, 297], A3: [297, 420], A2: [420, 594], A1: [594, 841], A0: [841, 1189],
  Letter: [215.9, 279.4], Tabloid: [279.4, 431.8] };
const SERIES = ['A6', 'A5', 'A4', 'A3', 'A2', 'A1', 'A0'];

const DEFAULTS = {
  pxPerMm: 6.3, calibrated: false,
  widthMm: 300,
  orient: 'portrait', overlapMm: 15,
  mode: 'outline', edge: 55, lineMm: 0.6, thresh: 128,
  invert: false, mirror: false, grid: false, gridCm: 2,
  paper: 'A3', customW: 500, customH: 700, marginMm: 10,
  move: 'tiles',        // 'tiles' (step between overlapping tiles) or 'pan' (drag the image freely)
  zoomLock: true,       // ignore pinch-to-resize while tracing
  view: { x: 0, y: 0 }, // free pan: tiled-area mm shown at the screen's top-left
  place: 'center',      // drawing on the sheet: 'center' or 'corner' (top-left, at the margin)
  tile: { c: 0, r: 0 }, done: [], gridKey: '',
  crop: null,           // {x, y, w, h} as fractions of the full picture, or null for none
  viewport: { portrait: null, landscape: null },
  brightTip: false,
};

/* ---------------- persistence ---------------- */
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem('lightbox') || '{}');
    return { ...DEFAULTS, ...s, viewport: { ...DEFAULTS.viewport, ...(s.viewport || {}) } };
  } catch { return { ...DEFAULTS }; }
}
let S = loadState();
const save = () => localStorage.setItem('lightbox', JSON.stringify(S));

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('lightbox', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function idbSet(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(v, k);
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}
async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const r = db.transaction('kv').objectStore('kv').get(k);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}

/* ---------------- toast ---------------- */
let toastTimer;
function toast(msg, ms = 1800) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

/* ---------------- image loading ---------------- */
let orig = null;     // the whole picture (canvas, ≤3000 px)
let src = null;      // the cropped part of it that gets traced
let proc = null;     // processed canvas actually drawn
let procKey = '';
let aspect = 1;      // height / width

async function blobToCanvas(blob) {
  let img;
  try {
    img = await createImageBitmap(blob, { imageOrientation: 'from-image' });
  } catch {
    img = await new Promise((res, rej) => {
      const u = URL.createObjectURL(blob), im = new Image();
      im.onload = () => { URL.revokeObjectURL(u); res(im); };
      im.onerror = () => { URL.revokeObjectURL(u); rej(new Error('not an image')); };
      im.src = u;
    });
  }
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error('empty image');
  const k = Math.min(1, 3000 / Math.max(w0, h0));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  if (img.close) img.close();
  return c;
}

/* Build `src` from `orig` using the saved crop (fractions of the full picture). */
function applyCrop() {
  const cr = S.crop;
  if (!cr) {
    src = orig;
  } else {
    const sx = Math.round(cr.x * orig.width), sy = Math.round(cr.y * orig.height);
    const sw = Math.max(1, Math.round(cr.w * orig.width)), sh = Math.max(1, Math.round(cr.h * orig.height));
    const c = document.createElement('canvas');
    c.width = sw; c.height = sh;
    c.getContext('2d').drawImage(orig, sx, sy, sw, sh, 0, 0, sw, sh);
    src = c;
  }
  aspect = src.height / src.width;
  proc = null; procKey = '';
}

async function setImage(blob, fresh) {
  let c;
  try { c = await blobToCanvas(blob); } catch { toast('Could not open that image'); return false; }
  orig = c;
  if (fresh) {
    S.crop = null; S.tile = { c: 0, r: 0 }; S.done = []; save();
    idbSet('image', blob).catch(() => toast('Image too big to remember'));
  }
  applyCrop();
  process();
  syncInputs();
  renderSetup();
  return true;
}

async function loadUrl(u) {
  try {
    const r = await fetch(u, { mode: 'cors' });
    if (!r.ok) throw new Error(r.status);
    if (!(await setImage(await r.blob(), true))) return;
  } catch {
    toast("Couldn't load that URL (the site probably blocks it). Long-press the image → Share → Lightbox, or save it and pick it.", 5000);
  }
}

async function checkShared() {
  if (!new URLSearchParams(location.search).has('shared')) return false;
  history.replaceState(null, '', location.pathname);
  if (!('caches' in window)) return false;
  const c = await caches.open('lightbox-share');
  const img = await c.match('shared-image');
  if (img) { await c.delete('shared-image'); return setImage(await img.blob(), true); }
  const url = await c.match('shared-url');
  if (url) { const u = await url.text(); await c.delete('shared-url'); await loadUrl(u); return !!src; }
  return false;
}

/* ---------------- image processing ---------------- */
function procSize() {
  const longMm = Math.max(S.widthMm, S.widthMm * aspect);
  const L = clamp(Math.round(longMm * 6), 400, 2400);       // ~6 px per mm of the final drawing
  const w = aspect <= 1 ? L : Math.round(L / aspect);
  const h = aspect <= 1 ? Math.round(L * aspect) : L;
  return { w: Math.max(1, w), h: Math.max(1, h), ppm: L / longMm };
}

function process() {
  if (!src) return;
  const { w, h, ppm } = procSize();
  const key = [w, h, S.mode, S.edge, S.lineMm, S.thresh, S.invert, S.mirror].join('|');
  if (proc && key === procKey) return;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  x.imageSmoothingQuality = 'high';
  if (S.mirror) { x.translate(w, 0); x.scale(-1, 1); }
  x.drawImage(src, 0, 0, w, h);
  x.setTransform(1, 0, 0, 1, 0, 0);

  if (S.mode !== 'original' || S.invert) {
    const id = x.getImageData(0, 0, w, h), d = id.data, n = w * h;
    if (S.mode === 'original') {
      for (let i = 0; i < d.length; i += 4) { d[i] = 255 - d[i]; d[i + 1] = 255 - d[i + 1]; d[i + 2] = 255 - d[i + 2]; }
    } else {
      const g = new Float32Array(n);
      for (let i = 0, j = 0; j < n; i += 4, j++) g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
      let ink;
      if (S.mode === 'threshold') {
        ink = new Uint8Array(n);
        for (let j = 0; j < n; j++) ink[j] = g[j] < S.thresh ? 1 : 0;
      } else {
        ink = sobel(g, w, h, 12 + (100 - S.edge) * 2.5);
        ink = dilate(ink, w, h, Math.max(0, Math.round((S.lineMm * ppm - 1) / 2)));
      }
      const on = S.invert ? 255 : 0, off = 255 - on;
      for (let i = 0, j = 0; j < n; i += 4, j++) { const v = ink[j] ? on : off; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
    }
    x.putImageData(id, 0, 0);
  }
  proc = c; procKey = key;
}

function sobel(g, w, h, t) {
  const tmp = new Float32Array(w * h), b = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) {
      const l = x > 0 ? x - 1 : x, r = x < w - 1 ? x + 1 : x;
      tmp[o + x] = (g[o + l] + 2 * g[o + x] + g[o + r]) * 0.25;
    }
  }
  for (let y = 0; y < h; y++) {
    const u = (y > 0 ? y - 1 : y) * w, o = y * w, dn = (y < h - 1 ? y + 1 : y) * w;
    for (let x = 0; x < w; x++) b[o + x] = (tmp[u + x] + 2 * tmp[o + x] + tmp[dn + x]) * 0.25;
  }
  const out = new Uint8Array(w * h), t2 = t * t;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const a = b[i - w - 1], bb = b[i - w], c = b[i - w + 1], d = b[i - 1], f = b[i + 1],
        gg = b[i + w - 1], hh = b[i + w], ii = b[i + w + 1];
      const gx = (c + 2 * f + ii) - (a + 2 * d + gg);
      const gy = (gg + 2 * hh + ii) - (a + 2 * bb + c);
      if (gx * gx + gy * gy > t2) out[i] = 1;
    }
  }
  return out;
}

function dilate(m, w, h, r) {
  if (r < 1) return m;
  const t = new Uint8Array(w * h), o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {           // horizontal pass
    const row = y * w; let cnt = 0;
    for (let k = 0; k < r && k < w; k++) cnt += m[row + k];
    for (let x = 0; x < w; x++) {
      if (x + r < w) cnt += m[row + x + r];
      if (x - r - 1 >= 0) cnt -= m[row + x - r - 1];
      t[row + x] = cnt > 0 ? 1 : 0;
    }
  }
  for (let x = 0; x < w; x++) {           // vertical pass
    let cnt = 0;
    for (let k = 0; k < r && k < h; k++) cnt += t[k * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) cnt += t[(y + r) * w + x];
      if (y - r - 1 >= 0) cnt -= t[(y - r - 1) * w + x];
      o[y * w + x] = cnt > 0 ? 1 : 0;
    }
  }
  return o;
}

let procTimer;
function scheduleProcess() {
  clearTimeout(procTimer);
  procTimer = setTimeout(() => {
    process();
    if (tracing) renderTrace(); else renderPreview();
  }, 150);
}

/* ---------------- geometry ---------------- */
function viewportPx(o = S.orient) {
  const v = S.viewport[o];
  if (v) return v;
  const a = Math.min(screen.width, screen.height), b = Math.max(screen.width, screen.height);
  return o === 'portrait' ? { w: a, h: b } : { w: b, h: a };
}

/* The tile grid is anchored to the paper: tile A1 shows the sheet's top-left corner
   INSET mm in from the screen corner, so the first placement is "paper corner on the mark".
   Coordinates are "tiled-area" mm: the grid starts at (0,0); the sheet sits at g.sheet and the
   drawing (centred on the sheet) at (ox,oy). Tile (c,r) covers [c*sx, c*sx+tw] × [r*sy, r*sy+th]. */
const INSET = 8;

function sheetDims(W, H) {
  const dims = paperDims();
  const o = fitOrient(W, H, dims, S.marginMm) || (W > H ? 'landscape' : 'portrait');
  return o === 'landscape' ? [dims[1], dims[0]] : dims;
}

function grid() {
  const v = viewportPx();
  const tw = v.w / S.pxPerMm, th = v.h / S.pxPerMm;
  const W = S.widthMm, H = S.widthMm * aspect;
  const ov = Math.min(S.overlapMm, tw / 4, th / 4);
  const sx = tw - ov, sy = th - ov;
  const [pw, ph] = sheetDims(W, H);
  const corner = S.place === 'corner';
  const dx = corner ? S.marginMm : (pw - W) / 2;              // drawing position on the sheet
  const dy = corner ? S.marginMm : (ph - H) / 2;
  const x0 = Math.min(-INSET, dx), y0 = Math.min(-INSET, dy); // grid origin, in sheet mm
  const ox = dx - x0, oy = dy - y0;
  const cols = Math.max(1, Math.ceil((ox + W - ov) / sx - 1e-9));
  const rows = Math.max(1, Math.ceil((oy + H - ov) / sy - 1e-9));
  return { tw, th, ov, sx, sy, cols, rows, totalW: cols * sx + ov, totalH: rows * sy + ov,
    W, H, ox, oy, sheet: { x: -x0, y: -y0, w: pw, h: ph } };
}

const hasInk = (g, c, r) => c * g.sx < g.ox + g.W && c * g.sx + g.tw > g.ox && r * g.sy < g.oy + g.H && r * g.sy + g.th > g.oy;

const panMode = () => S.move === 'pan';

/* Tiled-area mm at the screen's top-left: the current tile, or the free-pan view. */
function viewOrigin(g) {
  return panMode() ? { x: S.view.x, y: S.view.y } : { x: S.tile.c * g.sx, y: S.tile.r * g.sy };
}

function clampView(g) {
  const s = g.sheet;
  const minX = Math.min(0, s.x, g.ox) - g.tw * 0.75, maxX = Math.max(g.totalW, s.x + s.w, g.ox + g.W) - g.tw * 0.25;
  const minY = Math.min(0, s.y, g.oy) - g.th * 0.75, maxY = Math.max(g.totalH, s.y + s.h, g.oy + g.H) - g.th * 0.25;
  S.view = { x: clamp(S.view.x, minX, maxX), y: clamp(S.view.y, minY, maxY) };
}

/* Paper corners that show on a screen whose top-left is at (x0,y0), as words ("top-left"…). */
function cornersAt(g, x0, y0) {
  const s = g.sheet, out = [];
  for (const [n, X, Y] of [['top-left', s.x, s.y], ['top-right', s.x + s.w, s.y],
    ['bottom-left', s.x, s.y + s.h], ['bottom-right', s.x + s.w, s.y + s.h]]) {
    if (X > x0 + 1 && X < x0 + g.tw - 1 && Y > y0 + 1 && Y < y0 + g.th - 1) out.push(n);
  }
  return out;
}
const cornersIn = (g, c, r) => cornersAt(g, c * g.sx, r * g.sy);
function placeHint(g, x0, y0) {
  const k = cornersAt(g, x0, y0);
  return k.length ? `Put the paper's ${k[0]} corner on the blue corner mark (grey is off the paper)` : '';
}

function syncGrid() {
  const g = grid();
  const key = g.cols + 'x' + g.rows;
  if (S.gridKey !== key) { S.gridKey = key; S.done = []; }
  S.tile = { c: clamp(S.tile.c, 0, g.cols - 1), r: clamp(S.tile.r, 0, g.rows - 1) };
  return g;
}

function colName(c) {
  const L = (i) => String.fromCharCode(65 + i);
  return c < 26 ? L(c) : L(Math.floor(c / 26) - 1) + L(c % 26);
}
const tileName = (c, r) => colName(c) + (r + 1);
const isDone = (c, r) => S.done.includes(c + ',' + r);

/* Alignment crosshairs, in tiled-area mm, centred in each overlap strip. */
function marks(g) {
  const out = [];
  for (let c = 0; c < g.cols - 1; c++)
    for (let r = 0; r < g.rows; r++)
      for (const f of [0.3, 0.7]) out.push([(c + 1) * g.sx + g.ov / 2, r * g.sy + g.th * f]);
  for (let r = 0; r < g.rows - 1; r++)
    for (let c = 0; c < g.cols; c++)
      for (const f of [0.3, 0.7]) out.push([c * g.sx + g.tw * f, (r + 1) * g.sy + g.ov / 2]);
  return out;
}

/* ---------------- paper ---------------- */
const paperDims = () => (S.paper === 'Custom' ? [S.customW, S.customH] : PAPERS[S.paper]);

function fitOrient(W, H, [pw, ph], m) {
  const aw = pw - 2 * m, ah = ph - 2 * m, e = 0.05;
  const p = W <= aw + e && H <= ah + e, l = W <= ah + e && H <= aw + e;
  if (p && l) return W > H ? 'landscape' : 'portrait';
  return p ? 'portrait' : l ? 'landscape' : null;
}

function maxFitWidth() {
  const [pw, ph] = paperDims(), m = S.marginMm;
  return Math.max(...[[pw - 2 * m, ph - 2 * m], [ph - 2 * m, pw - 2 * m]]
    .map(([aw, ah]) => Math.min(aw, ah / aspect)));
}

/* ---------------- drawing helpers ---------------- */
function drawGrid(x, g, lw) {
  const step = Math.max(5, S.gridCm * 10);
  x.save();
  x.strokeStyle = S.invert ? 'rgba(116,192,252,.75)' : 'rgba(28,126,214,.6)';
  x.lineWidth = lw;
  x.beginPath();
  for (let X = g.ox; X <= g.ox + g.W + 0.01; X += step) { x.moveTo(X, g.oy); x.lineTo(X, g.oy + g.H); }
  for (let Y = g.oy; Y <= g.oy + g.H + 0.01; Y += step) { x.moveTo(g.ox, Y); x.lineTo(g.ox + g.W, Y); }
  x.stroke();
  x.restore();
}

function drawCross(x, X, Y, s) {
  x.beginPath();
  x.moveTo(X - s, Y); x.lineTo(X + s, Y);
  x.moveTo(X, Y - s); x.lineTo(X, Y + s);
  x.moveTo(X + s * 0.6, Y); x.arc(X, Y, s * 0.6, 0, Math.PI * 2);
  x.stroke();
}

function sizeCanvas(cv) {
  const dpr = devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
    cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  }
  const x = cv.getContext('2d');
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { x, W, H };
}

/* ---------------- setup screen ---------------- */
let pv = { k: 1, ox: 0, oy: 0 };

function renderPreview() {
  const { x, W, H } = sizeCanvas($('#preview'));
  x.clearRect(0, 0, W, H);
  if (!src) return;
  const g = syncGrid(), sh = g.sheet;
  const minX = Math.min(0, sh.x), minY = Math.min(0, sh.y);
  const maxX = Math.max(g.totalW, sh.x + sh.w), maxY = Math.max(g.totalH, sh.y + sh.h);
  const pad = 14;
  const k = Math.min((W - 2 * pad) / (maxX - minX), (H - 2 * pad) / (maxY - minY));
  const ox = (W - (maxX - minX) * k) / 2 - minX * k, oy = (H - (maxY - minY) * k) / 2 - minY * k;
  pv = { k, ox, oy };

  x.save();
  x.translate(ox, oy); x.scale(k, k);
  // sheet + margin
  x.shadowColor = 'rgba(0,0,0,.45)'; x.shadowBlur = 18; x.shadowOffsetY = 4;
  x.fillStyle = '#fffdf9'; x.fillRect(sh.x, sh.y, sh.w, sh.h);
  x.shadowColor = 'transparent';
  if (S.marginMm > 0) {
    x.setLineDash([3 / k, 3 / k]); x.strokeStyle = '#cfc6b8'; x.lineWidth = 1 / k;
    x.strokeRect(sh.x + S.marginMm, sh.y + S.marginMm, sh.w - 2 * S.marginMm, sh.h - 2 * S.marginMm);
    x.setLineDash([]);
  }
  // image
  if (proc) x.drawImage(proc, g.ox, g.oy, g.W, g.H);
  if (S.grid) drawGrid(x, g, 1 / k);
  if (panMode()) {               // free pan: show the screen's current spot
    const v = S.view;
    x.fillStyle = 'rgba(228,87,46,.12)'; x.fillRect(v.x, v.y, g.tw, g.th);
    x.strokeStyle = '#e4572e'; x.lineWidth = 2.5 / k; x.strokeRect(v.x, v.y, g.tw, g.th);
    x.restore();
    return;
  }
  // tiles
  const { c, r } = S.tile;
  for (let rr = 0; rr < g.rows; rr++) {
    for (let cc = 0; cc < g.cols; cc++) {
      if (isDone(cc, rr)) { x.fillStyle = 'rgba(43,138,62,.22)'; x.fillRect(cc * g.sx, rr * g.sy, g.tw, g.th); }
    }
  }
  x.fillStyle = 'rgba(228,87,46,.1)';
  x.fillRect(c * g.sx, r * g.sy, g.tw, g.th);
  x.strokeStyle = 'rgba(41,98,255,.55)'; x.lineWidth = 1 / k;
  for (let rr = 0; rr < g.rows; rr++)
    for (let cc = 0; cc < g.cols; cc++) x.strokeRect(cc * g.sx, rr * g.sy, g.tw, g.th);
  x.strokeStyle = '#e4572e'; x.lineWidth = 2.5 / k;
  x.strokeRect(c * g.sx, r * g.sy, g.tw, g.th);
  // tile labels, with a halo so they read on the image and on the mat
  if (g.sx * k > 24 && g.sy * k > 18) {
    x.font = `700 ${11 / k}px ui-sans-serif, system-ui, sans-serif`;
    x.textAlign = 'center'; x.textBaseline = 'middle'; x.lineJoin = 'round';
    for (let rr = 0; rr < g.rows; rr++) {
      for (let cc = 0; cc < g.cols; cc++) {
        const lx = cc * g.sx + g.ov / 2 + g.sx / 2, ly = rr * g.sy + g.ov / 2 + g.sy / 2, cur = cc === c && rr === r;
        x.strokeStyle = 'rgba(255,253,249,.9)'; x.lineWidth = 4 / k;
        x.strokeText(tileName(cc, rr), lx, ly);
        x.fillStyle = cur ? '#e4572e' : hasInk(g, cc, rr) ? 'rgba(41,98,255,.9)' : 'rgba(41,98,255,.4)';
        x.fillText(tileName(cc, rr), lx, ly);
      }
    }
  }
  x.restore();
}

function setSeg(id, val) { $$(`#${id} button`).forEach((b) => b.classList.toggle('on', b.dataset.v === val)); }

function syncInputs() {
  const set = (id, v) => { const el = $('#' + id); if (document.activeElement !== el) el.value = v; };
  set('wCm', cm(S.widthMm));
  set('hCm', cm(S.widthMm * aspect));
  set('paper', S.paper);
  set('margin', S.marginMm / 10);
  set('pW', S.customW / 10); set('pH', S.customH / 10);
  set('overlap', S.overlapMm);
  set('edge', S.edge); set('line', S.lineMm); set('thresh', S.thresh);
  set('gridCm', S.gridCm);
  $('#invert').checked = S.invert; $('#mirror').checked = S.mirror; $('#gridOn').checked = S.grid;
}

function renderSetup() {
  const has = !!src;
  $('#empty').hidden = has;
  for (const id of ['controls', 'previewHint', 'badges', 'stageActions', 'dock']) $('#' + id).hidden = !has;
  $('#calWarn').hidden = S.calibrated || !has;
  $('#calBtn').classList.toggle('ok', S.calibrated);
  $('#calLabel').textContent = S.calibrated ? 'Calibrated' : 'Calibrate';
  if (!has) { renderPreview(); return; }

  const g = syncGrid(); save();
  syncInputs();
  const n = g.cols * g.rows;
  $('#sizeBadge').textContent = `${cm(g.W)} × ${cm(g.H)} cm`;
  const pan = panMode();
  $('#tileBadge').textContent = pan ? 'Free pan' : `${n} tile${n > 1 ? 's' : ''}` + (S.done.length ? ` · ${S.done.length} done` : '');
  $('#tileInfo').textContent = pan
    ? `The screen shows ${cm(g.tw)} × ${cm(g.th)} cm of the drawing at a time.`
    : `${g.cols} × ${g.rows} tiles, each ${cm(g.tw)} × ${cm(g.th)} cm, overlapping by ${cm(g.ov)} cm.` +
      (cornersIn(g, 0, 0).length ? " To start, put the paper's top-left corner on the blue mark on tile A1." : '');
  $('#moveInfo').textContent = pan
    ? 'Unlock, drag the image until it lines up with what you have traced (or with the paper edges), then lock again. Tap the preview to choose where to start.'
    : 'Step from tile to tile, lining up the red crosshairs in the overlaps.';
  $('#previewHint').textContent = pan ? 'Pinch to resize · tap to choose where to start' : 'Pinch to resize · tap a tile to start there';
  let blank = 0;
  for (let rr = 0; rr < g.rows; rr++) for (let cc = 0; cc < g.cols; cc++) if (!hasInk(g, cc, rr)) blank++;
  $('#placeHint').textContent = !pan && blank && S.place === 'center'
    ? `${blank} tile${blank > 1 ? 's are' : ' is'} blank paper between the corner and the drawing. Top-left avoids ${blank > 1 ? 'them' : 'it'}.` : '';

  const dims = paperDims();
  const o = fitOrient(g.W, g.H, dims, S.marginMm);
  const name = S.paper === 'Custom' ? `${cm(dims[0])}×${cm(dims[1])} cm` : S.paper;
  const st = $('#paperStatus');
  if (o) {
    st.className = 'ok';
    st.textContent = `✓ Fits ${name}, ${o}`;
  } else {
    const fits = SERIES.find((p) => fitOrient(g.W, g.H, PAPERS[p], S.marginMm));
    st.className = 'bad';
    st.textContent = `✕ Too big for ${name}` + (fits ? `: ${fits} fits` : ': tape sheets together');
  }
  $('#customRow').hidden = S.paper !== 'Custom';
  $('#fitBtn').textContent = `Fit to ${name}`;

  setSeg('orient', S.orient); setSeg('mode', S.mode); setSeg('place', S.place); setSeg('move', S.move);
  $('#overlapRow').hidden = pan;
  $('#zoomLock').checked = S.zoomLock;
  $$('[data-for]').forEach((l) => { l.hidden = l.dataset.for !== S.mode; });
  $('#gridSpacing').hidden = !S.grid;
  $('#ovVal').textContent = `${S.overlapMm} mm`;
  $('#edgeVal').textContent = S.edge;
  $('#lineVal').textContent = `${S.lineMm.toFixed(1)} mm`;
  $('#threshVal').textContent = S.thresh;
  $('#startTile').textContent = pan ? 'free pan' : `at tile ${tileName(S.tile.c, S.tile.r)}`;
  $('#resetDone').hidden = pan || !S.done.length;
  renderPreview();
}

function update() { renderSetup(); scheduleProcess(); }

function bindSetup() {
  $('#file').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (f) await setImage(f, true);
    e.target.value = '';
  });
  const dlg = $('#urlDlg');
  $$('.urlBtn').forEach((b) => { b.onclick = () => { $('#urlInput').value = ''; dlg.showModal(); }; });
  dlg.addEventListener('close', () => {
    const u = $('#urlInput').value.trim();
    if (dlg.returnValue === 'ok' && /^https?:\/\//i.test(u)) loadUrl(u);
  });
  $('#cropBtn').onclick = openCrop;
  const num = (id, fn) => $('#' + id).addEventListener('input', (e) => {
    const v = parseFloat(e.target.value);
    if (v > 0 || (v === 0 && id === 'margin')) { fn(v); update(); }
  });
  num('wCm', (v) => { S.widthMm = v * 10; });
  num('hCm', (v) => { S.widthMm = v * 10 / aspect; });
  num('margin', (v) => { S.marginMm = v * 10; });
  num('pW', (v) => { S.customW = v * 10; });
  num('pH', (v) => { S.customH = v * 10; });
  num('gridCm', (v) => { S.gridCm = v; });
  ['wCm', 'hCm', 'margin', 'pW', 'pH', 'gridCm'].forEach((id) =>
    $('#' + id).addEventListener('blur', () => syncInputs()));
  $('#paper').onchange = (e) => { S.paper = e.target.value; update(); };
  $('#fitBtn').onclick = () => { S.widthMm = maxFitWidth(); update(); };
  const range = (id, key) => $('#' + id).addEventListener('input', (e) => { S[key] = +e.target.value; update(); });
  range('overlap', 'overlapMm'); range('edge', 'edge'); range('line', 'lineMm'); range('thresh', 'thresh');
  const check = (id, key) => $('#' + id).addEventListener('change', (e) => { S[key] = e.target.checked; update(); });
  check('invert', 'invert'); check('mirror', 'mirror'); check('gridOn', 'grid');
  $$('#orient button').forEach((b) => { b.onclick = () => { S.orient = b.dataset.v; update(); }; });
  $$('#place button').forEach((b) => { b.onclick = () => { S.place = b.dataset.v; update(); }; });
  $$('#move button').forEach((b) => { b.onclick = () => { S.move = b.dataset.v; update(); }; });
  $('#zoomLock').addEventListener('change', (e) => { S.zoomLock = e.target.checked; save(); });
  $$('#mode button').forEach((b) => { b.onclick = () => { S.mode = b.dataset.v; update(); }; });
  $('#resetDone').onclick = () => { S.done = []; update(); };
  $('#startBtn').onclick = startTrace;
  $('#calBtn').onclick = openCal;
  $('#calWarnBtn').onclick = openCal;

  // preview: pinch to resize, tap to choose a tile, wheel on desktop
  const cv = $('#preview'), pts = new Map();
  let pinch = null, tap = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  cv.addEventListener('pointerdown', (e) => {
    if (!src) return;
    cv.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) tap = { x: e.clientX, y: e.clientY };
    if (pts.size === 2) { pinch = { d: dist(), w: S.widthMm }; tap = null; }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) > 10) tap = null;
    if (pinch && pts.size === 2) { S.widthMm = clamp(pinch.w * dist() / pinch.d, 20, 5000); renderSetup(); }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (tap && pts.size === 0 && e.type === 'pointerup') {
      const r = cv.getBoundingClientRect(), g = grid();
      const mx = (e.clientX - r.left - pv.ox) / pv.k, my = (e.clientY - r.top - pv.oy) / pv.k;
      if (panMode()) {
        S.view = { x: mx - g.tw / 2, y: my - g.th / 2 }; clampView(g);
        renderSetup();
      } else if (mx >= 0 && my >= 0 && mx <= g.totalW && my <= g.totalH) {
        S.tile = { c: clamp(Math.floor(mx / g.sx), 0, g.cols - 1), r: clamp(Math.floor(my / g.sy), 0, g.rows - 1) };
        renderSetup();
      }
    }
    if (pts.size === 0) tap = null;
    if (pinch && pts.size < 2) { pinch = null; update(); }
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
  cv.addEventListener('wheel', (e) => {
    if (!src) return;
    e.preventDefault();
    S.widthMm = clamp(S.widthMm * Math.exp(-e.deltaY * 0.001), 20, 5000);
    update();
  }, { passive: false });
}

/* ---------------- crop ---------------- */
let cropRect = null;                    // in full-picture pixels
let cropRatio = 0;                      // width / height, 0 = free
let cropView = { k: 1, ox: 0, oy: 0 };

function openCrop() {
  if (!orig) return;
  const W = orig.width, H = orig.height, cr = S.crop || { x: 0, y: 0, w: 1, h: 1 };
  cropRect = { x: cr.x * W, y: cr.y * H, w: cr.w * W, h: cr.h * H };
  cropRatio = 0;
  setSeg('cropRatio', '0');
  $('#setup').hidden = true; $('#cropView').hidden = false;
  requestAnimationFrame(renderCrop);
}

function closeCrop() {
  $('#cropView').hidden = true; $('#setup').hidden = false;
  renderSetup();
}

function renderCrop() {
  if ($('#cropView').hidden || !orig) return;
  const { x, W, H } = sizeCanvas($('#cropCanvas'));
  x.clearRect(0, 0, W, H);
  const pad = 26, k = Math.min((W - 2 * pad) / orig.width, (H - 2 * pad) / orig.height);
  const iw = orig.width * k, ih = orig.height * k, ox = (W - iw) / 2, oy = (H - ih) / 2;
  cropView = { k, ox, oy };
  x.imageSmoothingQuality = 'high';
  x.drawImage(orig, ox, oy, iw, ih);

  const r = cropRect, rx = ox + r.x * k, ry = oy + r.y * k, rw = r.w * k, rh = r.h * k;
  x.fillStyle = 'rgba(12,11,10,.66)';
  x.beginPath(); x.rect(ox, oy, iw, ih); x.rect(rx, ry, rw, rh); x.fill('evenodd');
  x.strokeStyle = 'rgba(255,255,255,.35)'; x.lineWidth = 1;
  x.beginPath();
  for (const f of [1 / 3, 2 / 3]) {
    x.moveTo(rx + rw * f, ry); x.lineTo(rx + rw * f, ry + rh);
    x.moveTo(rx, ry + rh * f); x.lineTo(rx + rw, ry + rh * f);
  }
  x.stroke();
  x.strokeStyle = '#fff'; x.lineWidth = 1.5;
  x.strokeRect(rx, ry, rw, rh);
  x.lineWidth = 4; x.lineCap = 'round'; x.lineJoin = 'round';
  const L = Math.min(24, rw / 3, rh / 3);
  x.beginPath();
  for (const [cx, cy, sx, sy] of [[rx, ry, 1, 1], [rx + rw, ry, -1, 1], [rx, ry + rh, 1, -1], [rx + rw, ry + rh, -1, -1]]) {
    x.moveTo(cx, cy + sy * L); x.lineTo(cx, cy); x.lineTo(cx + sx * L, cy);
  }
  if (!cropRatio) {
    const e = Math.min(14, rw / 5, rh / 5);
    x.moveTo(rx + rw / 2 - e, ry); x.lineTo(rx + rw / 2 + e, ry);
    x.moveTo(rx + rw / 2 - e, ry + rh); x.lineTo(rx + rw / 2 + e, ry + rh);
    x.moveTo(rx, ry + rh / 2 - e); x.lineTo(rx, ry + rh / 2 + e);
    x.moveTo(rx + rw, ry + rh / 2 - e); x.lineTo(rx + rw, ry + rh / 2 + e);
  }
  x.stroke();
  const pw = Math.round(100 * r.w / orig.width), ph = Math.round(100 * r.h / orig.height);
  $('#cropInfo').textContent = (pw === 100 && ph === 100)
    ? 'Drag a corner or an edge to crop'
    : `Keeping ${pw}% × ${ph}% of the picture · drag inside to move`;
}

function bindCrop() {
  const cv = $('#cropCanvas');
  let drag = null;
  const toImg = (e) => {
    const b = cv.getBoundingClientRect();
    return { x: (e.clientX - b.left - cropView.ox) / cropView.k, y: (e.clientY - b.top - cropView.oy) / cropView.k };
  };
  cv.addEventListener('pointerdown', (e) => {
    if (drag) return;
    const p = toImg(e), r = cropRect, tol = 28 / cropView.k;
    const dl = Math.abs(p.x - r.x), dr = Math.abs(p.x - (r.x + r.w));
    const dt = Math.abs(p.y - r.y), db = Math.abs(p.y - (r.y + r.h));
    const inX = p.x > r.x - tol && p.x < r.x + r.w + tol, inY = p.y > r.y - tol && p.y < r.y + r.h + tol;
    const s = {
      l: inY && dl < tol && dl <= dr, r: inY && dr < tol && dr < dl,
      t: inX && dt < tol && dt <= db, b: inX && db < tol && db < dt,
    };
    const corner = (s.l || s.r) && (s.t || s.b), edge = !corner && (s.l || s.r || s.t || s.b);
    let mode;
    if (corner || (edge && !cropRatio)) mode = 'resize';
    else if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) mode = 'move';
    else return;
    drag = { id: e.pointerId, mode, s, p0: p, r0: { ...r } };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = toImg(e), dx = p.x - drag.p0.x, dy = p.y - drag.p0.y, r0 = drag.r0;
    const W = orig.width, H = orig.height, min = Math.max(16, Math.min(W, H) * 0.04);
    if (drag.mode === 'move') {
      cropRect = { ...r0, x: clamp(r0.x + dx, 0, W - r0.w), y: clamp(r0.y + dy, 0, H - r0.h) };
    } else {
      const s = drag.s;
      let l = r0.x, t = r0.y, rr = r0.x + r0.w, b = r0.y + r0.h;
      if (s.l) l = clamp(l + dx, 0, rr - min);
      if (s.r) rr = clamp(rr + dx, l + min, W);
      if (s.t) t = clamp(t + dy, 0, b - min);
      if (s.b) b = clamp(b + dy, t + min, H);
      if (cropRatio) {                       // keep the ratio, anchored on the opposite corner
        const ax = s.l ? rr : l, ay = s.t ? b : t;
        let w = rr - l, h = b - t;
        if (w / h > cropRatio) h = w / cropRatio; else w = h * cropRatio;
        const maxW = s.l ? ax : W - ax, maxH = s.t ? ay : H - ay;
        if (w > maxW) { w = maxW; h = w / cropRatio; }
        if (h > maxH) { h = maxH; w = h * cropRatio; }
        l = s.l ? ax - w : ax; t = s.t ? ay - h : ay; rr = l + w; b = t + h;
      }
      cropRect = { x: l, y: t, w: rr - l, h: b - t };
    }
    renderCrop();
  });
  const end = (e) => { if (drag && e.pointerId === drag.id) drag = null; };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);

  $$('#cropRatio button').forEach((btn) => {
    btn.onclick = () => {
      cropRatio = +btn.dataset.v;
      setSeg('cropRatio', btn.dataset.v);
      if (cropRatio) {
        const W = orig.width, H = orig.height, r = cropRect;
        let w = r.w, h = w / cropRatio;
        if (h > r.h) { h = r.h; w = h * cropRatio; }
        const cx = r.x + r.w / 2, cy = r.y + r.h / 2;
        cropRect = { x: clamp(cx - w / 2, 0, W - w), y: clamp(cy - h / 2, 0, H - h), w, h };
      }
      renderCrop();
    };
  });
  $('#cropReset').onclick = () => {
    cropRect = { x: 0, y: 0, w: orig.width, h: orig.height };
    cropRatio = 0; setSeg('cropRatio', '0');
    renderCrop();
  };
  $('#cropCancel').onclick = closeCrop;
  $('#cropApply').onclick = () => {
    const W = orig.width, H = orig.height, r = cropRect;
    const full = r.x < 1 && r.y < 1 && r.w > W - 2 && r.h > H - 2;
    S.crop = full ? null : { x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H };
    S.tile = { c: 0, r: 0 }; S.done = [];
    applyCrop(); process(); save();
    closeCrop();
  };
}

/* ---------------- calibration ---------------- */
function openCal() {
  $('#setup').hidden = true; $('#cal').hidden = false;
  $('#calRange').value = S.pxPerMm;
  renderCal();
}
function renderCal() {
  const k = S.pxPerMm;
  const card = $('#card');
  // card shown upright (short side across) so it fits a portrait phone
  card.style.width = CARD_H * k + 'px';
  card.style.height = CARD_W * k + 'px';
  $('#calStage').style.height = CARD_W * k + 72 + 'px';
  const { x, W, H } = sizeCanvas($('#ruler'));
  x.clearRect(0, 0, W, H);
  x.fillStyle = '#fff'; x.fillRect(0, 0, W, H);
  x.strokeStyle = '#1f2328'; x.fillStyle = '#1f2328'; x.lineWidth = 1;
  x.font = '11px system-ui, sans-serif'; x.textAlign = 'center';
  x.beginPath();
  for (let mm = 0; mm * k <= W; mm++) {
    const X = Math.round(mm * k) + 0.5, len = mm % 10 === 0 ? 26 : mm % 5 === 0 ? 17 : 10;
    x.moveTo(X, 0); x.lineTo(X, len);
    if (mm % 10 === 0 && mm > 0) x.fillText(mm / 10, X, 40);
  }
  x.stroke();
  x.textAlign = 'left'; x.fillText('cm', 4, 54);
  $('#calVal').textContent =
    `${k.toFixed(2)} px/mm · screen ≈ ${cm(screen.width / k)} × ${cm(screen.height / k)} cm`;
}
function bindCal() {
  $('#calRange').addEventListener('input', (e) => { S.pxPerMm = +e.target.value; renderCal(); });
  const nudge = (d) => { S.pxPerMm = clamp(+(S.pxPerMm + d).toFixed(3), 3, 14); $('#calRange').value = S.pxPerMm; renderCal(); };
  $('#calMinus').onclick = () => nudge(-0.02);
  $('#calPlus').onclick = () => nudge(0.02);
  $('#calDone').onclick = () => {
    S.calibrated = true; save();
    $('#cal').hidden = true; $('#setup').hidden = false;
    renderSetup(); scheduleProcess();
  };
}

/* ---------------- tracing ---------------- */
let tracing = false, wentFull = false, wakeLock = null;

async function wake() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
}

async function startTrace() {
  if (!proc) return;
  tracing = true;
  $('#setup').hidden = true; $('#traceView').hidden = false;
  history.pushState({ trace: 1 }, '');
  wentFull = false;
  const de = document.documentElement;
  try { await (de.requestFullscreen ? de.requestFullscreen({ navigationUI: 'hide' }) : de.webkitRequestFullscreen()); wentFull = true; } catch { /* not supported */ }
  try { await screen.orientation.lock(S.orient); } catch { /* not supported */ }
  wake();
  setLocked(true);
  renderTrace();
  setTimeout(measure, 450);
  const g0 = grid(), o0 = viewOrigin(g0), corner = placeHint(g0, o0.x, o0.y);
  const hint = panMode() ? [corner, 'Unlock to drag the image'].filter(Boolean).join('. ') : corner;
  const msg = [hint, S.brightTip ? '' : 'Turn screen brightness all the way up'].filter(Boolean).join('. ');
  if (msg) toast(msg, 6000); else toast(`${tileName(S.tile.c, S.tile.r)} · locked`, 1200);
  if (!S.brightTip) { S.brightTip = true; save(); }
}

function exitTrace(fromPop) {
  if (!tracing) return;
  tracing = false;
  setLocked(false);
  clearTimeout(idleTimer);
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
  try { screen.orientation.unlock(); } catch { /* ignore */ }
  wakeLock?.release().catch(() => {}); wakeLock = null;
  $('#traceView').hidden = true; $('#setup').hidden = false;
  if (!fromPop && history.state?.trace) history.back();
  renderSetup();
}

/* Remember the real tracing viewport (fullscreen size) so tile sizes are exact. */
function measure() {
  if (!tracing) return;
  const w = innerWidth, h = innerHeight, o = w < h ? 'portrait' : 'landscape';
  if (o !== S.orient) { toast(`Turn the screen to ${S.orient}`, 2500); renderTrace(); return; }
  const v = S.viewport[o];
  if (!v || Math.abs(v.w - w) > 1 || Math.abs(v.h - h) > 1) { S.viewport[o] = { w, h }; save(); }
  renderTrace(); updatePanel();
}

function renderTrace() {
  const { x, W, H } = sizeCanvas($('#trace'));
  x.fillStyle = S.invert ? '#000' : '#fff';
  x.fillRect(0, 0, W, H);
  if (!proc) return;
  const g = syncGrid(), k = S.pxPerMm, { c, r } = S.tile, pan = panMode();
  const ink = S.invert ? '#ff8787' : '#e03131';
  if (pan) clampView(g);
  const s = g.sheet, { x: x0, y: y0 } = viewOrigin(g);
  x.save();
  x.scale(k, k);
  x.translate(-x0, -y0);
  // grey off the paper, white (or black when inverted) on it
  x.fillStyle = S.invert ? '#3b3b3b' : '#bcbcbc';
  x.fillRect(x0 - 1, y0 - 1, g.tw + 2, g.th + 2);
  x.fillStyle = S.invert ? '#000' : '#fff';
  x.fillRect(s.x, s.y, s.w, s.h);
  x.imageSmoothingQuality = 'high';
  x.drawImage(proc, g.ox, g.oy, g.W, g.H);
  if (S.grid) drawGrid(x, g, 0.3);
  x.strokeStyle = ink; x.lineWidth = 0.35;
  for (const [mx, my] of pan ? [] : marks(g)) {
    if (mx < x0 - 1 || mx > x0 + g.tw + 1 || my < y0 - 1 || my > y0 + g.th + 1) continue;
    drawCross(x, mx, my, g.ov * 0.42);
  }
  // paper edge, with bold corner marks to put the paper's corners on
  x.strokeStyle = S.invert ? '#74c0fc' : '#1971c2';
  x.lineWidth = 0.4;
  x.strokeRect(s.x, s.y, s.w, s.h);
  x.lineWidth = 1.4; x.lineCap = 'square';
  x.beginPath();
  for (const [X, Y, dx, dy] of [[s.x, s.y, 1, 1], [s.x + s.w, s.y, -1, 1], [s.x, s.y + s.h, 1, -1], [s.x + s.w, s.y + s.h, -1, -1]]) {
    x.moveTo(X + dx * 12, Y); x.lineTo(X, Y); x.lineTo(X, Y + dy * 12);
  }
  x.stroke();
  x.restore();
  if (pan) return;

  // overlap guides + tile label, in tile-local mm
  x.save();
  x.scale(k, k);
  x.strokeStyle = S.invert ? 'rgba(255,135,135,.6)' : 'rgba(224,49,49,.5)';
  x.lineWidth = 0.25; x.setLineDash([2, 2]);
  x.beginPath();
  if (c > 0) { x.moveTo(g.ov, 0); x.lineTo(g.ov, g.th); }
  if (c < g.cols - 1) { x.moveTo(g.tw - g.ov, 0); x.lineTo(g.tw - g.ov, g.th); }
  if (r > 0) { x.moveTo(0, g.ov); x.lineTo(g.tw, g.ov); }
  if (r < g.rows - 1) { x.moveTo(0, g.th - g.ov); x.lineTo(g.tw, g.th - g.ov); }
  x.stroke();
  x.setLineDash([]);
  x.fillStyle = ink; x.font = '600 4.5px system-ui, sans-serif'; x.textBaseline = 'top';
  const lx = Math.min(Math.max(c > 0 ? g.ov : 0, s.x - x0 + 1), g.tw - 14) + 2.5;
  const ly = Math.min(Math.max(r > 0 ? g.ov : 0, s.y - y0 + 1), g.th - 10) + 2.5;
  x.fillText(tileName(c, r), lx, ly);
  x.restore();
}

/* ---- lock: 4 quick taps anywhere, or hold a top corner for 2 s ---- */
let locked = true, taps = [], lpTimer = null, idleTimer = null, dotsTimer = null;
const downs = new Map();

function setLocked(on) {
  locked = on;
  $('#lock').hidden = !on;
  $('#panel').hidden = on || !tracing;
  $('#tapDots').innerHTML = '';
  downs.clear(); taps = [];
  clearTimeout(lpTimer);
  if (!on && tracing) { updatePanel(); armIdle(); } else clearTimeout(idleTimer);
}
function armIdle() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (tracing && !locked) { setLocked(true); toast('Locked', 900); } }, 20000);
}
function showDots(n) {
  $('#tapDots').innerHTML = '<i></i>'.repeat(n);
  clearTimeout(dotsTimer);
  dotsTimer = setTimeout(() => { $('#tapDots').innerHTML = ''; }, 1500);
}
function unlock() { setLocked(false); }

function bindLock() {
  const L = $('#lock');
  L.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    downs.set(e.pointerId, { x: e.clientX, y: e.clientY, t: performance.now() });
    const corner = e.clientY < 90 && (e.clientX < 90 || e.clientX > innerWidth - 90);
    clearTimeout(lpTimer);
    if (corner && downs.size === 1) lpTimer = setTimeout(unlock, 2000);
  });
  L.addEventListener('pointermove', (e) => {
    const d = downs.get(e.pointerId);
    if (d && !d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 15) { d.moved = true; clearTimeout(lpTimer); }
  });
  const up = (e) => {
    const d = downs.get(e.pointerId);
    downs.delete(e.pointerId);
    clearTimeout(lpTimer);
    if (!d || d.moved || e.type !== 'pointerup' || downs.size) return;
    const now = performance.now();
    if (now - d.t > 350) { taps = []; return; }
    taps = taps.filter((t) => now - t < 1500);
    taps.push(now);
    if (taps.length >= 4) unlock(); else showDots(taps.length);
  };
  L.addEventListener('pointerup', up);
  L.addEventListener('pointercancel', up);
}

/* ---- unlocked panel ---- */
function sizeLabel(g) { return `${cm(g.W)} × ${cm(g.H)} cm`; }

function updatePanel() {
  if (!tracing || locked) return;
  const g = syncGrid(), { c, r } = S.tile, pan = panMode();
  $('#liveSize').textContent = sizeLabel(g);
  $('#zoomLockP').checked = S.zoomLock;
  const how = pan ? (S.zoomLock ? 'Drag to move the image. ' : 'Drag to move, pinch to resize. ')
    : (S.zoomLock ? '' : 'Pinch to resize. ');
  $('#panelNote').textContent = how + 'To unlock later, tap 4× or hold a top corner.';
  $('#map').hidden = pan; $('#mini').hidden = !pan;
  $('#doneNext').hidden = pan; $('#resetView').hidden = !pan;
  if (pan) {
    $('#tileName').textContent = 'Free pan';
    $('#tileProg').textContent = '';
    drawMini();
    return;
  }
  $('#tileName').textContent = tileName(c, r);
  $('#tileProg').textContent = `${S.done.length}/${g.cols * g.rows} done`;
  const map = $('#map');
  map.style.gridTemplateColumns = `repeat(${g.cols}, 22px)`;
  let html = '';
  for (let rr = 0; rr < g.rows; rr++)
    for (let cc = 0; cc < g.cols; cc++)
      html += `<b data-c="${cc}" data-r="${rr}" class="${isDone(cc, rr) ? 'done' : ''} ${cc === c && rr === r ? 'cur' : ''} ${hasInk(g, cc, rr) ? '' : 'empty'}">${tileName(cc, rr)}</b>`;
  map.innerHTML = html;
}

/* Free-pan overview: sheet, drawing and where the screen is. Tap it to jump. */
let mini = { k: 1, ox: 0, oy: 0 };
function drawMini() {
  const cv = $('#mini');
  if (cv.hidden) return;
  const { x, W, H } = sizeCanvas(cv);
  x.clearRect(0, 0, W, H);
  const g = grid(), s = g.sheet, v = S.view;
  const minX = Math.min(s.x, g.ox, v.x), minY = Math.min(s.y, g.oy, v.y);
  const maxX = Math.max(s.x + s.w, g.ox + g.W, v.x + g.tw), maxY = Math.max(s.y + s.h, g.oy + g.H, v.y + g.th);
  const pad = 8, k = Math.min((W - 2 * pad) / (maxX - minX), (H - 2 * pad) / (maxY - minY));
  const ox = (W - (maxX - minX) * k) / 2 - minX * k, oy = (H - (maxY - minY) * k) / 2 - minY * k;
  mini = { k, ox, oy };
  x.save(); x.translate(ox, oy); x.scale(k, k);
  x.fillStyle = 'rgba(255,253,249,.92)'; x.fillRect(s.x, s.y, s.w, s.h);
  if (proc) { x.globalAlpha = 0.85; x.drawImage(proc, g.ox, g.oy, g.W, g.H); x.globalAlpha = 1; }
  x.fillStyle = 'rgba(228,87,46,.18)'; x.fillRect(v.x, v.y, g.tw, g.th);
  x.strokeStyle = '#e4572e'; x.lineWidth = 2 / k; x.strokeRect(v.x, v.y, g.tw, g.th);
  x.restore();
}

let rafPending = 0;
function requestTrace() {
  if (rafPending) return;
  rafPending = requestAnimationFrame(() => { rafPending = 0; renderTrace(); if (!locked) drawMini(); });
}

function goTile(c, r) {
  const g = syncGrid();
  c = clamp(c, 0, g.cols - 1); r = clamp(r, 0, g.rows - 1);
  const dc = c - S.tile.c, dr = r - S.tile.r;
  if (!dc && !dr) { toast('Edge of the drawing', 900); return; }
  S.tile = { c, r }; save();
  renderTrace(); updatePanel();
  const dir = dr === 0 ? (dc > 0 ? 'right' : 'left') : dc === 0 ? (dr > 0 ? 'down' : 'up') : 'to it';
  const hint = placeHint(g, c * g.sx, r * g.sy);
  toast(`Slide the screen ${dir} to ${tileName(c, r)}. Line up the red crosshairs` +
    (hint ? `, and the paper's ${cornersIn(g, c, r)[0]} corner with the blue mark` : ', and any paper edge with the blue line') +
    ', then lock', 4000);
}

function bindPanel() {
  const moves = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
  $$('.pad4 button').forEach((b) => {
    b.onclick = () => {
      const [dc, dr] = moves[b.dataset.d];
      if (panMode()) {               // nudge the image 1 mm in the arrow's direction
        S.view = { x: S.view.x - dc, y: S.view.y - dr }; clampView(grid()); save(); requestTrace();
      } else goTile(S.tile.c + dc, S.tile.r + dr);
    };
  });
  $('#resetView').onclick = () => {
    S.view = { x: 0, y: 0 }; save(); renderTrace(); drawMini();
    const h = placeHint(grid(), 0, 0);
    if (h) toast(h, 3500);
  };
  $('#mini').addEventListener('click', (e) => {
    const b = e.currentTarget.getBoundingClientRect(), g = grid();
    const mx = (e.clientX - b.left - mini.ox) / mini.k, my = (e.clientY - b.top - mini.oy) / mini.k;
    S.view = { x: mx - g.tw / 2, y: my - g.th / 2 }; clampView(g); save();
    renderTrace(); drawMini();
  });
  $('#zoomLockP').addEventListener('change', (e) => { S.zoomLock = e.target.checked; save(); updatePanel(); });
  $('#map').addEventListener('click', (e) => {
    const b = e.target.closest('b');
    if (b) goTile(+b.dataset.c, +b.dataset.r);
  });
  $('#doneNext').onclick = () => {
    const g = syncGrid(), { c, r } = S.tile, key = c + ',' + r;
    if (!S.done.includes(key)) S.done.push(key);
    save();
    const n = g.cols * g.rows, cur = r * g.cols + c;
    for (let i = 1; i <= n; i++) {
      const j = (cur + i) % n, cc = j % g.cols, rr = Math.floor(j / g.cols);
      if (!isDone(cc, rr)) { goTile(cc, rr); return; }
    }
    updatePanel(); renderTrace();
    toast('All tiles done!', 2500);
  };
  $('#lockBtn').onclick = () => setLocked(true);
  $('#exitBtn').onclick = () => exitTrace(false);
  $('#traceView').addEventListener('pointerdown', () => { if (tracing && !locked) armIdle(); }, true);

  /* While unlocked: one finger drags the image (free pan); two fingers pinch to resize at
     true scale unless the zoom is locked. In free pan the pinch keeps the spot between the
     fingers under the fingers. */
  const cv = $('#trace'), pts = new Map(), panel = $('#panel');
  let pinch = null, drag = null;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a.x - b.x, a.y - b.y) || 1; };
  const mid = () => { const [a, b] = [...pts.values()]; return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  cv.addEventListener('pointerdown', (e) => {
    cv.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1 && panMode()) {
      drag = { x: e.clientX, y: e.clientY, vx: S.view.x, vy: S.view.y };
      panel.classList.add('ghost');
    }
    if (pts.size === 2) {
      drag = null;
      if (S.zoomLock) { toast('Zoom is locked', 900); return; }
      const g = grid(), m = mid(), k = S.pxPerMm;
      pinch = { d: dist(), w: S.widthMm,
        u: (S.view.x + m.x / k - g.ox) / g.W, v: (S.view.y + m.y / k - g.oy) / g.H };
      panel.classList.add('ghost');
    }
  });
  cv.addEventListener('pointermove', (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const k = S.pxPerMm;
    if (drag && pts.size === 1) {
      S.view = { x: drag.vx - (e.clientX - drag.x) / k, y: drag.vy - (e.clientY - drag.y) / k };
      requestTrace();
    } else if (pinch && pts.size === 2) {
      S.widthMm = clamp(pinch.w * dist() / pinch.d, 20, 5000);
      if (panMode()) {
        const g = grid(), m = mid();
        S.view = { x: g.ox + pinch.u * g.W - m.x / k, y: g.oy + pinch.v * g.H - m.y / k };
      }
      requestTrace(); updatePanel();
    }
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    if (pinch && pts.size < 2) { pinch = null; save(); scheduleProcess(); }
    if (pts.size === 0) {
      if (drag) { drag = null; save(); }
      panel.classList.remove('ghost');
      updatePanel();
    }
  };
  cv.addEventListener('pointerup', up);
  cv.addEventListener('pointercancel', up);
}

/* ---------------- global wiring ---------------- */
window.addEventListener('popstate', () => { if (tracing) exitTrace(true); });
document.addEventListener('fullscreenchange', () => {
  if (tracing && wentFull && !document.fullscreenElement) exitTrace(false);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && tracing) wake();
});
document.addEventListener('contextmenu', (e) => { if (tracing) e.preventDefault(); });
let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (tracing) measure();
    else if (!$('#cal').hidden) renderCal();
    else if (!$('#cropView').hidden) renderCrop();
    else renderPreview();
  }, 200);
});

bindSetup(); bindCrop(); bindCal(); bindLock(); bindPanel();
if ('serviceWorker' in navigator) {
  // When a new version takes over, reload once so it is used right away (not mid-trace).
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController && !reloaded && !tracing) { reloaded = true; location.reload(); }
  });
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

(async function boot() {
  syncInputs();
  let shared = false;
  try { shared = await checkShared(); } catch { /* ignore */ }
  if (!shared) {
    try { const b = await idbGet('image'); if (b) await setImage(b, false); } catch { /* ignore */ }
  }
  renderSetup();
})();
