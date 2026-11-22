// Lasteast Cut — multitrack timeline UI
import { S, $, h, bus, seq, clamp, commit, fps, frame, snapT, fmtTC, clipsOn, selected, uid, isVisualKind, toast, findClip, deep, promptText, seqDuration } from './core.js';
import { seek, E } from './engine.js';
import * as ops from './ops.js';
import { TRANSITIONS } from './gl.js';

const HEAD_W = 168, RULER_H = 28;
let root, headCol, scroller, tracksEl, ruler, rctx, playheadEl, marquee, inner;

export function initTimeline(host) {
  root = host;
  root.innerHTML = '';
  const bar = toolbar();
  headCol = h('div', { class: 'tl-heads' });
  ruler = h('canvas', { class: 'tl-ruler', height: RULER_H });
  tracksEl = h('div', { class: 'tl-tracks' });
  playheadEl = h('div', { class: 'tl-playhead' }, h('div', { class: 'tl-ph-cap' }));
  marquee = h('div', { class: 'tl-marquee' });
  inner = h('div', { class: 'tl-inner' }, tracksEl, playheadEl, marquee);
  scroller = h('div', { class: 'tl-scroll' }, inner);
  const rulerWrap = h('div', { class: 'tl-ruler-wrap' }, h('div', { class: 'tl-corner' }, seqTabs()), ruler);
  root.append(bar, rulerWrap, h('div', { class: 'tl-body' }, headCol, scroller));
  rctx = ruler.getContext('2d');
  scroller.addEventListener('scroll', () => { headCol.scrollTop = scroller.scrollTop; S.scrollX = scroller.scrollLeft; drawRuler(); });
  headCol.addEventListener('wheel', (e) => { scroller.scrollTop += e.deltaY; e.preventDefault(); }, { passive: false });
  scroller.addEventListener('wheel', onWheel, { passive: false });
  ruler.addEventListener('pointerdown', onRulerDown);
  ruler.addEventListener('dblclick', onRulerDbl);
  scroller.addEventListener('pointerdown', onBgDown);
  scroller.addEventListener('dragover', onDragOver);
  scroller.addEventListener('drop', onDrop);
  scroller.addEventListener('dragleave', () => dropHint(null));
  new ResizeObserver(() => { sizeRuler(); drawRuler(); }).observe(scroller);
  bus.on('change', render);
  bus.on('project', render);
  bus.on('media', render);
  bus.on('sequences', render);
  bus.on('playhead', () => { placePlayhead(); drawRuler(); follow(); });
  bus.on('select', renderSel);
  render();
}

// ---------------------------------------------------------------- toolbar
function toolbar() {
  const tool = (id, ic, tip) => h('button', { class: 'tb' + (S.tool === id ? ' on' : ''), 'data-tool': id, title: tip, onclick: () => setTool(id) }, h('i', { class: 'ic ic-' + ic }));
  const tog = (key, ic, tip) => h('button', { class: 'tb' + (S[key] ? ' on' : ''), 'data-tog': key, title: tip, onclick: (e) => { S[key] = !S[key]; e.currentTarget.classList.toggle('on', S[key]); toast(tip.split(' (')[0] + (S[key] ? ' on' : ' off'), 'info', 1200); } }, h('i', { class: 'ic ic-' + ic }));
  const zoom = h('input', { type: 'range', class: 'rng zoom', min: 0, max: 100, step: 0.5, value: zoomToSlider(S.zoom), title: 'Timeline zoom (Ctrl+wheel, +/−)' });
  zoom.oninput = () => setZoom(sliderToZoom(+zoom.value));
  bus.on('zoom', () => (zoom.value = zoomToSlider(S.zoom)));
  return h('div', { class: 'tl-bar' },
    tool('select', 'cursor', 'Select (V)'), tool('blade', 'blade', 'Blade / split (B)'), tool('slip', 'slip', 'Slip – change source in-point (Y)'), tool('slide', 'slide', 'Slide – move between neighbours (U)'),
    h('span', { class: 'sep' }),
    tog('snapping', 'magnet', 'Magnetic snapping (N)'), tog('ripple', 'ripple', 'Ripple editing (R)'), tog('rippleAll', 'ripple-all', 'Ripple affects all tracks'),
    h('span', { class: 'sep' }),
    h('button', { class: 'tb', title: 'Split at playhead (S / Ctrl+B)', onclick: () => ops.splitAt() }, h('i', { class: 'ic ic-split' })),
    h('button', { class: 'tb', title: 'Delete (Del)', onclick: () => ops.deleteSel(false) }, h('i', { class: 'ic ic-trash' })),
    h('button', { class: 'tb', title: 'Ripple delete (Shift+Del)', onclick: () => ops.deleteSel(true) }, h('i', { class: 'ic ic-ripple-del' })),
    h('button', { class: 'tb', title: 'Freeze frame (F)', onclick: () => ops.freezeFrame() }, h('i', { class: 'ic ic-freeze' })),
    h('button', { class: 'tb', title: 'Add marker (M)', onclick: () => { ops.addMarker(); commit('Marker'); } }, h('i', { class: 'ic ic-marker' })),
    h('span', { class: 'sep' }),
    h('button', { class: 'tb', title: 'Add video track', onclick: () => { ops.addTrack('overlay'); commit('Add track'); } }, 'V+'),
    h('button', { class: 'tb', title: 'Add audio track', onclick: () => { ops.addTrack('audio'); commit('Add track'); } }, 'A+'),
    h('button', { class: 'tb', title: 'Add text track', onclick: () => { ops.addTrack('text'); commit('Add track'); } }, 'T+'),
    h('span', { class: 'grow' }),
    h('span', { class: 'tl-tc', id: 'tlTC' }, '00:00:00:00'),
    h('button', { class: 'tb', title: 'Zoom to fit (Shift+Z)', onclick: fitZoom }, h('i', { class: 'ic ic-fit' })),
    h('i', { class: 'ic ic-zoom-out muted' }), zoom, h('i', { class: 'ic ic-zoom-in muted' }));
}
export function setTool(t) {
  S.tool = t;
  root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === t));
  scroller.dataset.tool = t;
}
export function syncToggles() { root.querySelectorAll('[data-tog]').forEach((b) => b.classList.toggle('on', !!S[b.dataset.tog])); }
const zoomToSlider = (z) => (Math.log(z / 2) / Math.log(600 / 2)) * 100;
const sliderToZoom = (v) => 2 * Math.pow(600 / 2, v / 100);
export function setZoom(z, anchorX) {
  const old = S.zoom;
  z = clamp(z, 2, 600);
  const ax = anchorX ?? (S.playhead * old - scroller.scrollLeft);
  const tAt = (scroller.scrollLeft + ax) / old;
  S.zoom = z;
  render();
  scroller.scrollLeft = tAt * z - ax;
  bus.emit('zoom');
}
export function fitZoom() { const d = Math.max(5, seqDuration()); setZoom((scroller.clientWidth - 40) / d); scroller.scrollLeft = 0; }

function seqTabs() {
  const el = h('div', { class: 'seq-tabs' });
  const draw = () => {
    el.innerHTML = '';
    for (const sq of Object.values(S.project.sequences)) {
      el.append(h('button', { class: 'seq-tab' + (sq.id === S.seqId ? ' on' : ''), title: sq.id === S.project.root ? 'Main sequence' : 'Nested sequence (double-click to rename)', onclick: () => openSeq(sq.id), ondblclick: async () => { const n = await promptText('Rename sequence', sq.name); if (n) { sq.name = n; commit('Rename sequence'); } } }, sq.id === S.project.root ? '◆ ' + sq.name : sq.name));
    }
  };
  bus.on('change', draw); bus.on('sequences', draw); bus.on('project', draw);
  draw();
  return el;
}
export function openSeq(id) { S.seqId = id; S.sel.clear(); bus.emit('sequences'); bus.emit('change'); }

// ---------------------------------------------------------------- render
const X = (t) => t * S.zoom;
const T = (x) => x / S.zoom;
function render() {
  if (!root) return;
  const sq = seq();
  const dur = Math.max(seqDuration() + 30, T(scroller.clientWidth + 200));
  inner.style.width = X(dur) + 'px';
  headCol.innerHTML = '';
  tracksEl.innerHTML = '';
  for (const tr of sq.tracks) {
    headCol.append(trackHead(tr));
    const row = h('div', { class: `tl-row k-${tr.kind}${tr.locked ? ' locked' : ''}${tr.hidden ? ' hidden' : ''}`, 'data-track': tr.id, style: { height: tr.h + 'px' } });
    for (const c of sq.clips.filter((c) => c.trackId === tr.id)) row.append(clipEl(c, tr));
    tracksEl.append(row);
  }
  headCol.append(h('div', { class: 'tl-head-pad' }));
  tracksEl.append(h('div', { class: 'tl-row-pad', 'data-track': '' }));
  placePlayhead();
  sizeRuler(); drawRuler();
}
function trackHead(tr) {
  const isA = tr.kind === 'audio';
  const b = (on, ic, tip, fn) => h('button', { class: 'th-b' + (on ? ' on' : ''), title: tip, onclick: (e) => { e.stopPropagation(); fn(); commit('Track ' + tip); } }, h('i', { class: 'ic ic-' + ic }));
  const name = h('span', { class: 'th-name', title: 'Double-click to rename', ondblclick: async () => { const n = await promptText('Track name', tr.name); if (n) { tr.name = n; commit('Rename track'); } } }, tr.name);
  return h('div', { class: `tl-head k-${tr.kind}` + (S.selTrack === tr.id ? ' sel' : ''), style: { height: tr.h + 'px' }, onclick: () => { S.selTrack = tr.id; bus.emit('select'); render(); }, oncontextmenu: (e) => { e.preventDefault(); trackMenu(e, tr); } },
    h('div', { class: 'th-top' }, h('span', { class: 'th-kind' }, isA ? '♪' : tr.kind === 'text' ? 'T' : '▣'), name, h('button', { class: 'th-b', title: 'Track menu', onclick: (e) => { e.stopPropagation(); trackMenu(e, tr); } }, '⋯')),
    h('div', { class: 'th-btns' },
      b(tr.locked, tr.locked ? 'lock' : 'unlock', 'Lock', () => (tr.locked = !tr.locked)),
      !isA ? b(tr.hidden, tr.hidden ? 'eye-off' : 'eye', 'Visibility', () => (tr.hidden = !tr.hidden)) : null,
      b(tr.muted, tr.muted ? 'mute' : 'speaker', 'Mute', () => (tr.muted = !tr.muted)),
      b(tr.solo, 'solo', 'Solo', () => (tr.solo = !tr.solo)),
      tr.duckSource ? h('span', { class: 'badge', title: 'Duck source (voice)' }, 'VOX') : null,
      tr.duckTarget ? h('span', { class: 'badge', title: 'Ducked under voice' }, 'DUCK') : null),
    h('div', { class: 'th-resize', onpointerdown: (e) => resizeTrack(e, tr) }));
}
function resizeTrack(e, tr) {
  e.stopPropagation();
  const y0 = e.clientY, h0 = tr.h;
  const mv = (ev) => { tr.h = clamp(h0 + ev.clientY - y0, 30, 220); render(); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); commit('Track height'); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function trackMenu(e, tr) {
  const sq = seq();
  const i = sq.tracks.indexOf(tr);
  menu(e, [
    ['Rename…', async () => { const n = await promptText('Track name', tr.name); if (n) { tr.name = n; commit('Rename'); } }],
    ['Move up', () => { if (i > 0) { sq.tracks.splice(i, 1); sq.tracks.splice(i - 1, 0, tr); commit('Move track'); } }],
    ['Move down', () => { if (i < sq.tracks.length - 1) { sq.tracks.splice(i, 1); sq.tracks.splice(i + 1, 0, tr); commit('Move track'); } }],
    tr.kind === 'audio' ? ['Mark as voice (duck source)', () => { tr.duckSource = !tr.duckSource; commit('Duck source'); }, tr.duckSource] : null,
    tr.kind === 'audio' ? ['Mark as music (duck target)', () => { tr.duckTarget = !tr.duckTarget; commit('Duck target'); }, tr.duckTarget] : null,
    ['Select all clips on track', () => { S.sel = new Set(sq.clips.filter((c) => c.trackId === tr.id).map((c) => c.id)); bus.emit('select'); }],
    ['Close gap at playhead', () => ops.closeGap(tr.id, S.playhead)],
    '-',
    ['Delete track', () => { if (sq.tracks.length <= 1) return; sq.clips = sq.clips.filter((c) => c.trackId !== tr.id); sq.tracks.splice(i, 1); commit('Delete track'); }],
  ]);
}

function clipEl(c, tr) {
  const m = S.project.media[c.mediaId];
  const w = Math.max(2, X(c.dur));
  const el = h('div', { class: `clip t-${c.type}` + (S.sel.has(c.id) ? ' sel' : '') + (c.locked ? ' locked' : '') + (c.label ? ' lb-' + c.label : ''), 'data-clip': c.id, style: { left: X(c.start) + 'px', width: w + 'px' } });
  // visual body
  if ((c.type === 'video' || c.type === 'image') && m && S.rt.thumbs.get(m.id)?.length && tr.h > 34) {
    const th = S.rt.thumbs.get(m.id);
    const tw = Math.max(30, ((tr.h - 16) * (m.width || 16)) / (m.height || 9));
    const strip = h('div', { class: 'thumbs' });
    const n = Math.min(60, Math.ceil(w / tw));
    for (let i = 0; i < n; i++) {
      const srcT = c.in + ((i + 0.5) * tw / S.zoom) * c.speed;
      const idx = m.type === 'video' ? clamp(Math.floor((srcT / Math.max(0.01, m.duration)) * th.length), 0, th.length - 1) : 0;
      strip.append(h('img', { src: th[idx], style: { width: tw + 'px' }, draggable: false }));
    }
    el.append(strip);
  }
  if (c.type === 'multicam') el.append(h('div', { class: 'mc-ang' }, `CAM ${c.angle + 1}`));
  if (c.type === 'text') el.append(h('div', { class: 'txt-prev', dir: 'auto' }, c.text.content.split('\n')[0]));
  if (c.type === 'solid' || c.type === 'gradient') el.style.setProperty('--solid', c.solid);
  // waveform
  const amid = c.type === 'multicam' ? c.angles[c.audioAngle ?? 0]?.mediaId : c.mediaId;
  if ((c.type === 'audio' || ((c.type === 'video' || c.type === 'multicam') && !c.audioDetached)) && S.rt.peaks.get(amid)) {
    const cv = h('canvas', { class: 'wave', width: Math.min(8000, Math.ceil(w)), height: c.type === 'audio' ? Math.max(10, tr.h - 16) : 16 });
    drawWave(cv, c, amid);
    el.append(cv);
  }
  const badges = [];
  if (c.speed !== 1) badges.push(`${+c.speed.toFixed(2)}×`);
  if (c.reverse) badges.push('◀ rev');
  if (c.effects?.length) badges.push('fx ' + c.effects.length);
  if (Object.keys(c.kf || {}).length) badges.push('◆');
  if (c.groupId) badges.push('⛓');
  if (c.linkId) badges.push('🔗');
  if (c.locked) badges.push('🔒');
  el.append(h('div', { class: 'clip-label' }, h('span', { class: 'nm' }, c.name || c.type), badges.map((b) => h('span', { class: 'cb' }, b))));
  if (c.trans) el.append(h('div', { class: 'trans-mk', title: (TRANSITIONS[c.trans.type]?.name || c.trans.type) + ` ${c.trans.dur}s – click to edit`, style: { width: Math.max(8, X(c.trans.dur) / 2) + 'px' }, onpointerdown: (e) => { e.stopPropagation(); S.sel = new Set([c.id]); S.inspect = 'transition'; bus.emit('select'); } }));
  // fades
  if (c.props.fadeIn > 0) el.append(h('div', { class: 'fade fi', style: { width: X(c.props.fadeIn) + 'px' } }));
  if (c.props.fadeOut > 0) el.append(h('div', { class: 'fade fo', style: { width: X(c.props.fadeOut) + 'px' } }));
  // keyframes for selected clip
  if (S.sel.has(c.id)) {
    const times = new Map();
    for (const [p, k] of Object.entries(c.kf || {})) for (const x of k) { const key = x.t.toFixed(3); if (!times.has(key)) times.set(key, []); times.get(key).push(p); }
    for (const [tk, paths] of times) {
      const t0 = +tk;
      el.append(h('div', { class: 'kf' + (S.kfPath && paths.includes(S.kfPath) ? ' on' : ''), title: paths.join(', '), style: { left: X(t0) + 'px' }, onpointerdown: (e) => dragKey(e, c, t0, paths) }));
    }
  }
  el.append(h('div', { class: 'trim l', 'data-trim': 'l' }), h('div', { class: 'trim r', 'data-trim': 'r' }));
  el.addEventListener('pointerdown', (e) => onClipDown(e, c));
  el.addEventListener('dblclick', () => { if (c.type === 'nested') openSeq(c.seqId); });
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!S.sel.has(c.id)) { S.sel = new Set([c.id]); bus.emit('select'); } clipMenu(e, c); });
  return el;
}
function drawWave(cv, c, mid) {
  const pk = S.rt.peaks.get(mid); if (!pk) return;
  const g = cv.getContext('2d'), W = cv.width, H = cv.height;
  g.fillStyle = c.type === 'audio' ? 'rgba(190,170,255,.85)' : 'rgba(200,190,255,.55)';
  const vol = c.props.volume ?? 1;
  for (let x = 0; x < W; x++) {
    const tl = (x / S.zoom);
    const st = c.reverse ? c.in + (c.dur - tl) * c.speed : c.in + tl * c.speed;
    const i = Math.floor(st * 200);
    const span = Math.max(1, Math.ceil((c.speed * 200) / S.zoom));
    let v = 0; for (let j = i; j < i + span; j++) v = Math.max(v, pk[j] || 0);
    v = Math.min(1, v * vol);
    const hh = Math.max(1, v * H);
    g.fillRect(x, (H - hh) / 2, 1, hh);
  }
}
function renderSel() {
  tracksEl.querySelectorAll('.clip').forEach((el) => el.classList.toggle('sel', S.sel.has(el.dataset.clip)));
  render();
}

// ---------------------------------------------------------------- ruler & playhead
function sizeRuler() { ruler.width = Math.max(10, scroller.clientWidth); ruler.style.width = scroller.clientWidth + 'px'; }
function drawRuler() {
  if (!rctx) return;
  const W = ruler.width, Hh = RULER_H, g = rctx;
  g.fillStyle = '#121019'; g.fillRect(0, 0, W, Hh);
  const sx = scroller.scrollLeft;
  const steps = [1 / fps(), 2 / fps(), 5 / fps(), 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  let major = steps.find((s) => s * S.zoom >= 80) || 600;
  const minor = major / (major >= 1 ? 5 : 2);
  // in/out
  if (S.inPoint != null || S.outPoint != null) { const a = X(S.inPoint ?? 0) - sx, b = X(S.outPoint ?? seqDuration()) - sx; g.fillStyle = 'rgba(124,58,237,.25)'; g.fillRect(a, 0, b - a, Hh); }
  g.strokeStyle = '#3a3450'; g.fillStyle = '#9b93b8'; g.font = '10px Inter, sans-serif';
  const t0 = Math.floor(T(sx) / minor) * minor;
  for (let t = t0; X(t) - sx < W; t += minor) {
    const x = Math.round(X(t) - sx) + 0.5;
    const isMaj = Math.abs(t / major - Math.round(t / major)) < 1e-6;
    g.beginPath(); g.moveTo(x, isMaj ? 12 : 20); g.lineTo(x, Hh); g.stroke();
    if (isMaj) g.fillText(major < 1 ? fmtTC(t, fps()).slice(3) : fmtTC(t, fps()).slice(0, 8), x + 3, 10);
  }
  for (const m of seq().markers) {
    const x = X(m.t) - sx; if (x < -10 || x > W + 10) continue;
    g.fillStyle = m.color || '#a78bfa'; g.beginPath(); g.moveTo(x - 5, 14); g.lineTo(x + 5, 14); g.lineTo(x + 5, 22); g.lineTo(x, 27); g.lineTo(x - 5, 22); g.fill();
    if (m.label) { g.fillStyle = '#e9e4ff'; g.fillText(m.label, x + 7, 24); }
  }
  const px = X(S.playhead) - sx;
  g.fillStyle = '#c4b5fd'; g.beginPath(); g.moveTo(px - 6, 0); g.lineTo(px + 6, 0); g.lineTo(px + 6, 8); g.lineTo(px, 14); g.lineTo(px - 6, 8); g.fill();
  const tc = $('#tlTC'); if (tc) tc.textContent = fmtTC(S.playhead, fps());
}
function placePlayhead() { playheadEl.style.transform = `translateX(${X(S.playhead)}px)`; }
function follow() {
  if (!E.playing) return;
  const x = X(S.playhead) - scroller.scrollLeft;
  if (x > scroller.clientWidth - 60) scroller.scrollLeft = X(S.playhead) - 80;
}
function onRulerDown(e) {
  const r = ruler.getBoundingClientRect();
  const tAt = (ev) => T(ev.clientX - r.left + scroller.scrollLeft);
  // marker drag?
  const mk = seq().markers.find((m) => Math.abs(X(m.t) - scroller.scrollLeft - (e.clientX - r.left)) < 6 && e.clientY - r.top > 12);
  if (mk) {
    const mv = (ev) => { mk.t = Math.max(0, snapT(tAt(ev))); drawRuler(); };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); commit('Move marker'); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
    return;
  }
  const go = (ev) => { let t = Math.max(0, tAt(ev)); if (S.snapping && !ev.shiftKey) t = snapPoint(t, new Set(), 8)?.t ?? t; seek(snapT(t)); };
  go(e);
  const up = () => { removeEventListener('pointermove', go); removeEventListener('pointerup', up); };
  addEventListener('pointermove', go); addEventListener('pointerup', up);
}
async function onRulerDbl(e) {
  const r = ruler.getBoundingClientRect();
  const mk = seq().markers.find((m) => Math.abs(X(m.t) - scroller.scrollLeft - (e.clientX - r.left)) < 6);
  if (!mk) { ops.addMarker(T(e.clientX - r.left + scroller.scrollLeft)); commit('Add marker'); return; }
  const lab = h('input', { class: 'inp', value: mk.label || '' });
  const col = h('input', { type: 'color', value: mk.color || '#a78bfa' });
  const res = await (await import('./core.js')).modal('Marker', h('div', { class: 'form' }, h('label', {}, 'Label', lab), h('label', {}, 'Color', col)), [{ label: 'Delete', value: 'del' }, { label: 'Cancel', value: null }, { label: 'Save', primary: true, value: 'ok' }]);
  if (res === 'ok') { mk.label = lab.value; mk.color = col.value; commit('Edit marker'); }
  if (res === 'del') { seq().markers.splice(seq().markers.indexOf(mk), 1); commit('Delete marker'); }
}

// ---------------------------------------------------------------- snapping
function snapPoint(t, ignore, px = 8) {
  const cands = [0, S.playhead, ...seq().markers.map((m) => m.t)];
  if (S.inPoint != null) cands.push(S.inPoint);
  if (S.outPoint != null) cands.push(S.outPoint);
  for (const c of seq().clips) if (!ignore.has(c.id)) cands.push(c.start, c.start + c.dur);
  let best = null;
  for (const v of cands) { const d = Math.abs(X(v) - X(t)); if (d <= px && (!best || d < best.d)) best = { t: v, d }; }
  return best;
}
function showSnap(t) {
  let ln = inner.querySelector('.snapline');
  if (t == null) { ln?.remove(); return; }
  if (!ln) { ln = h('div', { class: 'snapline' }); inner.append(ln); }
  ln.style.left = X(t) + 'px';
}

// ---------------------------------------------------------------- interactions
function rowAt(clientY) {
  const rows = [...tracksEl.querySelectorAll('.tl-row')];
  return rows.find((r) => { const b = r.getBoundingClientRect(); return clientY >= b.top && clientY < b.bottom; });
}
function selectClick(e, c) {
  const group = c.groupId ? seq().clips.filter((x) => x.groupId === c.groupId) : [c];
  const linked = S.linkAV && c.linkId ? seq().clips.filter((x) => x.linkId === c.linkId) : [];
  const all = [...new Set([...group, ...linked])];
  if (e.shiftKey || e.ctrlKey || e.metaKey) {
    const on = !S.sel.has(c.id);
    all.forEach((x) => (on ? S.sel.add(x.id) : S.sel.delete(x.id)));
  } else if (!S.sel.has(c.id)) S.sel = new Set(all.map((x) => x.id));
  S.inspect = null;
  bus.emit('select');
}
function onClipDown(e, c) {
  if (e.button !== 0) return;
  e.stopPropagation();
  const tr = seq().tracks.find((t) => t.id === c.trackId);
  const rect = e.currentTarget.getBoundingClientRect();
  const xIn = e.clientX - rect.left;
  const tClick = c.start + T(xIn);
  if (S.tool === 'blade') {
    let t = tClick; if (S.snapping && !e.altKey) t = snapPoint(t, new Set([c.id]), 6)?.t ?? t;
    if (e.shiftKey) ops.splitAt(t, true); else { const r = ops.splitClip(c, t); if (r) commit('Blade'); }
    return;
  }
  selectClick(e, c);
  if (tr?.locked || c.locked) return;
  const trim = e.target.dataset?.trim;
  if (trim) return dragTrim(e, c, trim);
  if (S.tool === 'slip') return dragSlip(e, c);
  if (S.tool === 'slide') return dragSlide(e, c);
  dragMove(e, c);
}
function dragMove(e, c) {
  const sq = seq();
  const sel = sq.clips.filter((x) => S.sel.has(x.id) && !x.locked);
  const orig = new Map(sel.map((x) => [x.id, { start: x.start, trackId: x.trackId }]));
  const x0 = e.clientX;
  const tracks = sq.tracks;
  const ti0 = tracks.findIndex((t) => t.id === c.trackId);
  let moved = false, alt = e.altKey;
  const ign = new Set(sel.map((x) => x.id));
  const mv = (ev) => {
    const dx = ev.clientX - x0;
    if (!moved && Math.abs(dx) < 3 && Math.abs(ev.movementY) < 3) return;
    moved = true;
    let dt = T(dx);
    const minStart = Math.min(...sel.map((x) => orig.get(x.id).start));
    dt = Math.max(dt, -minStart);
    // snap the edges of the primary clip
    if (S.snapping && !ev.altKey) {
      const o = orig.get(c.id);
      const s1 = snapPoint(o.start + dt, ign), s2 = snapPoint(o.start + c.dur + dt, ign);
      const best = [s1 && { d: s1.d, dt: s1.t - o.start }, s2 && { d: s2.d, dt: s2.t - o.start - c.dur }].filter(Boolean).sort((a, b) => a.d - b.d)[0];
      if (best) { dt = best.dt; showSnap(s1 && s1.d === best.d ? s1.t : s2.t); } else showSnap(null);
    }
    // vertical track change
    const row = rowAt(ev.clientY);
    let dti = 0;
    if (row && row.dataset.track) dti = tracks.findIndex((t) => t.id === row.dataset.track) - ti0;
    for (const x of sel) {
      const o = orig.get(x.id);
      x.start = snapT(Math.max(0, o.start + dt));
      const oi = tracks.findIndex((t) => t.id === o.trackId), ni = oi + dti;
      const nt = tracks[ni];
      x.trackId = nt && ops.trackAccepts(nt, x.type) && !nt.locked ? nt.id : o.trackId;
    }
    render();
  };
  const up = () => {
    removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
    showSnap(null);
    if (!moved) return;
    if (alt) { // alt-drag = duplicate: restore originals and add copies
      for (const x of sel) { const d = deep(x); d.id = uid('clp'); sq.clips.push(d); const o = orig.get(x.id); x.start = o.start; x.trackId = o.trackId; }
    }
    for (const x of sel) ops.overwriteRange(x, ign);
    commit(alt ? 'Duplicate (Alt-drag)' : 'Move');
  };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function dragTrim(e, c, side) {
  const o = { start: c.start, dur: c.dur, in: c.in };
  const x0 = e.clientX;
  const max = ops.maxDur({ ...c, in: 0 });
  const ign = new Set([c.id]);
  const neighborsAfter = seq().clips.filter((x) => x.trackId === c.trackId && x.start >= o.start + o.dur - 1e-6).map((x) => [x, x.start]);
  const mv = (ev) => {
    let dt = T(ev.clientX - x0);
    if (side === 'r') {
      let end = o.start + o.dur + dt;
      if (S.snapping && !ev.altKey) { const s = snapPoint(end, ign); if (s) { end = s.t; showSnap(s.t); } else showSnap(null); }
      const maxEnd = c.reverse ? o.start + (o.in / c.speed + o.dur) : o.start + max - o.in / c.speed;
      end = clamp(end, o.start + frame(), isFinite(maxEnd) ? maxEnd : 1e9);
      c.dur = snapT(end - o.start);
      if (c.reverse) c.in = Math.max(0, o.in - (c.dur - o.dur) * c.speed);
      if (S.ripple) for (const [x, s0] of neighborsAfter) x.start = Math.max(0, s0 + (c.dur - o.dur));
    } else {
      let st = o.start + dt;
      if (S.snapping && !ev.altKey) { const s = snapPoint(st, ign); if (s) { st = s.t; showSnap(s.t); } else showSnap(null); }
      const minStart = (c.type === 'video' || c.type === 'audio' || c.type === 'multicam' || c.type === 'nested') && !c.reverse ? o.start - o.in / c.speed : -1e9;
      st = clamp(st, Math.max(0, minStart), o.start + o.dur - frame());
      st = snapT(st);
      const d = st - o.start;
      c.start = st; c.dur = o.dur - d;
      if (!c.reverse) c.in = Math.max(0, o.in + d * c.speed);
      if (S.ripple) { c.start = o.start; for (const [x, s0] of neighborsAfter) x.start = Math.max(0, s0 - d); }
    }
    render(); bus.emit('render');
  };
  const up = () => {
    removeEventListener('pointermove', mv); removeEventListener('pointerup', up); showSnap(null);
    const dStart = c.start - o.start;
    if (side === 'l' && !S.ripple && dStart) ops.shiftKeys(c, -dStart);
    if (!S.ripple) ops.overwriteRange(c);
    commit(S.ripple ? 'Ripple trim' : 'Trim');
  };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function dragSlip(e, c) {
  if (!(c.type === 'video' || c.type === 'audio' || c.type === 'multicam' || c.type === 'nested')) return toast('Slip works on video/audio clips');
  const o = c.in, x0 = e.clientX;
  const maxIn = Math.max(0, (c.type === 'nested' ? seqDuration(S.project.sequences[c.seqId]) : S.project.media[c.type === 'multicam' ? c.angles[0].mediaId : c.mediaId]?.duration || 0) - c.dur * c.speed);
  const mv = (ev) => { c.in = clamp(o - T(ev.clientX - x0) * c.speed, 0, maxIn); S.playhead = clamp(S.playhead, c.start, c.start + c.dur); bus.emit('render'); render(); toastSlip(c); };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); commit('Slip'); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
let slipT = 0; function toastSlip(c) { if (Date.now() - slipT > 600) { slipT = Date.now(); toast(`In: ${c.in.toFixed(2)}s`, 'info', 700); } }
function dragSlide(e, c) {
  const list = clipsOn(c.trackId);
  const i = list.indexOf(c), pv = list[i - 1], nx = list[i + 1];
  const o = { s: c.start, pd: pv?.dur, ns: nx?.start, nd: nx?.dur, nin: nx?.in }, x0 = e.clientX;
  const mv = (ev) => {
    let dt = snapT(T(ev.clientX - x0));
    const lo = pv ? -(o.pd - frame()) : -o.s; const hi = nx ? o.nd - frame() : 1e9;
    if (pv) dt = Math.max(dt, Math.max(lo, -(pv.start + o.pd - pv.start)));
    dt = clamp(dt, lo, hi);
    if (pv && (pv.type === 'video' || pv.type === 'audio')) dt = Math.min(dt, ops.maxDur({ ...pv, in: 0 }) - pv.in / pv.speed - o.pd);
    if (nx && (nx.type === 'video' || nx.type === 'audio')) dt = Math.max(dt, -o.nin / nx.speed);
    c.start = o.s + dt;
    if (pv && Math.abs(pv.start + o.pd - o.s) < frame()) pv.dur = o.pd + dt;
    if (nx && Math.abs(o.ns - (o.s + c.dur)) < frame()) { nx.start = o.ns + dt; nx.dur = o.nd - dt; nx.in = o.nin + dt * nx.speed; }
    render(); bus.emit('render');
  };
  const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); commit('Slide'); };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function dragKey(e, c, t0, paths) {
  e.stopPropagation();
  seek(c.start + t0);
  const x0 = e.clientX;
  let moved = false;
  const mv = (ev) => {
    const nt = clamp(snapT(t0 + T(ev.clientX - x0)), 0, c.dur);
    if (Math.abs(ev.clientX - x0) > 2) moved = true;
    for (const p of paths) { const k = c.kf[p].find((x) => Math.abs(x.t - t0) < 1e-3 || x._drag); if (k) { k.t = nt; k._drag = true; } c.kf[p].sort((a, b) => a.t - b.t); }
    render(); bus.emit('render');
  };
  const up = () => {
    removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
    for (const p of paths) for (const k of c.kf[p]) delete k._drag;
    if (moved) commit('Move keyframe');
  };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function onBgDown(e) {
  if (e.target.closest('.clip') || e.button !== 0) return;
  const r = inner.getBoundingClientRect();
  if (S.tool === 'blade') return;
  const x0 = e.clientX - r.left, y0 = e.clientY - r.top;
  if (!e.shiftKey) S.sel.clear();
  const startSel = new Set(S.sel);
  let dragged = false;
  const mv = (ev) => {
    const x1 = ev.clientX - r.left, y1 = ev.clientY - r.top;
    if (!dragged && Math.hypot(x1 - x0, y1 - y0) < 4) return;
    dragged = true;
    Object.assign(marquee.style, { display: 'block', left: Math.min(x0, x1) + 'px', top: Math.min(y0, y1) + 'px', width: Math.abs(x1 - x0) + 'px', height: Math.abs(y1 - y0) + 'px' });
    const mr = marquee.getBoundingClientRect();
    S.sel = new Set(startSel);
    tracksEl.querySelectorAll('.clip').forEach((el) => { const b = el.getBoundingClientRect(); if (b.right > mr.left && b.left < mr.right && b.bottom > mr.top && b.top < mr.bottom) S.sel.add(el.dataset.clip); el.classList.toggle('sel', S.sel.has(el.dataset.clip)); });
  };
  const up = (ev) => {
    removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
    marquee.style.display = 'none';
    if (!dragged) { seek(snapT(Math.max(0, T(ev.clientX - r.left)))); }
    bus.emit('select');
  };
  addEventListener('pointermove', mv); addEventListener('pointerup', up);
}
function onWheel(e) {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault();
    const r = scroller.getBoundingClientRect();
    setZoom(S.zoom * Math.pow(1.0018, -e.deltaY), e.clientX - r.left);
  } else if (e.shiftKey) { e.preventDefault(); scroller.scrollLeft += e.deltaY; }
}

// ---------------------------------------------------------------- drag & drop from libraries
function onDragOver(e) {
  const types = [...e.dataTransfer.types];
  if (!types.some((t) => t.startsWith('lc/') || t === 'Files')) return;
  e.preventDefault();
  const r = inner.getBoundingClientRect();
  const t = snapT(Math.max(0, T(e.clientX - r.left)));
  const row = rowAt(e.clientY);
  const overClip = e.target.closest?.('.clip');
  dropHint({ t, row, overClip });
}
function dropHint(o) {
  inner.querySelectorAll('.drop-hl').forEach((x) => x.classList.remove('drop-hl'));
  if (!o) { showSnap(null); return; }
  if (o.overClip) o.overClip.classList.add('drop-hl');
  else if (o.row) o.row.classList.add('drop-hl');
  showSnap(o.t);
}
async function onDrop(e) {
  e.preventDefault();
  dropHint(null);
  const r = inner.getBoundingClientRect();
  let t = Math.max(0, T(e.clientX - r.left));
  if (S.snapping) t = snapPoint(t, new Set(), 10)?.t ?? t;
  t = snapT(t);
  const row = rowAt(e.clientY);
  const trackId = row?.dataset.track || null;
  const clipNode = e.target.closest?.('.clip');
  const clip = clipNode ? findClip(clipNode.dataset.clip)?.clip : null;
  const dt = e.dataTransfer;
  if (dt.files?.length) {
    const { importFiles } = await import('./media.js');
    const ms = await importFiles([...dt.files]);
    let at = t;
    for (const m of ms) { const c = ops.addMediaToTimeline(m, at, trackId); at = c.start + c.dur; }
    if (ms.length) commit('Add to timeline');
    return;
  }
  const get = (k) => dt.getData(k);
  if (get('lc/media')) {
    const ids = JSON.parse(get('lc/media'));
    let at = t;
    for (const id of ids) { const m = S.project.media[id]; if (!m) continue; const c = ops.addMediaToTimeline(m, at, trackId); at = c.start + c.dur; S.sel = new Set([c.id]); }
    commit('Add to timeline');
    bus.emit('select');
  } else if (get('lc/fx')) {
    const target = clip || selected()[0];
    if (!target) return toast('Drop the effect onto a clip', 'warn');
    bus.emit('apply-fx', { clip: target, type: get('lc/fx') });
  } else if (get('lc/preset')) {
    const target = clip || selected()[0];
    if (!target) return toast('Drop the filter onto a clip', 'warn');
    bus.emit('apply-preset', { clip: target, name: get('lc/preset') });
  } else if (get('lc/trans')) {
    const target = clip;
    if (!target) return toast('Drop the transition onto a clip (its start edge)', 'warn');
    target.trans = { type: get('lc/trans'), dur: 0.8, dir: 0, intensity: 1 };
    S.sel = new Set([target.id]); S.inspect = 'transition';
    commit('Add transition'); bus.emit('select');
  } else if (get('lc/text')) {
    const p = JSON.parse(get('lc/text'));
    const c = ops.addText(p, t);
    if (trackId && seq().tracks.find((x) => x.id === trackId)?.kind !== 'audio') { c.trackId = trackId; ops.overwriteRange(c); }
    S.sel = new Set([c.id]); commit('Add text'); bus.emit('select');
  } else if (get('lc/anim')) {
    const target = clip || selected()[0]; if (!target) return;
    const a = JSON.parse(get('lc/anim')); Object.assign(target.anim, a); commit('Apply animation');
  } else if (get('lc/template')) {
    bus.emit('apply-template', { name: get('lc/template'), t });
  }
}

// ---------------------------------------------------------------- context menus
export function menu(e, items) {
  document.querySelectorAll('.ctx').forEach((x) => x.remove());
  const m = h('div', { class: 'ctx', style: { left: e.clientX + 'px', top: e.clientY + 'px' } });
  for (const it of items) {
    if (!it) continue;
    if (it === '-') { m.append(h('div', { class: 'ctx-sep' })); continue; }
    const [label, fn, checked, sub] = it;
    m.append(h('div', { class: 'ctx-i' + (checked ? ' chk' : ''), onclick: () => { m.remove(); fn(); } }, label, sub ? h('span', { class: 'kbd' }, sub) : null));
  }
  document.body.append(m);
  const b = m.getBoundingClientRect();
  if (b.bottom > innerHeight) m.style.top = Math.max(4, innerHeight - b.height - 4) + 'px';
  if (b.right > innerWidth) m.style.left = Math.max(4, innerWidth - b.width - 4) + 'px';
  setTimeout(() => addEventListener('pointerdown', function off(ev) { if (!m.contains(ev.target)) { m.remove(); removeEventListener('pointerdown', off); } }), 0);
}
function clipMenu(e, c) {
  const sel = selected();
  const media = S.project.media[c.mediaId];
  menu(e, [
    ['Split at playhead', () => ops.splitAt(), false, 'S'],
    ['Duplicate', () => ops.duplicateSel(), false, 'Ctrl+D'],
    ['Delete', () => ops.deleteSel(false), false, 'Del'],
    ['Ripple delete', () => ops.deleteSel(true), false, 'Shift+Del'],
    '-',
    c.type === 'video' || c.type === 'multicam' ? ['Freeze frame at playhead', () => ops.freezeFrame(c)] : null,
    ['Reverse', () => { c.reverse = !c.reverse; commit('Reverse'); }, c.reverse],
    ['Speed…', async () => { const v = await promptText('Clip speed (e.g. 0.5, 2)', String(c.speed)); if (v && +v > 0) { ops.setSpeed(c, +v); ops.overwriteRange(c); commit('Speed'); } }],
    c.type === 'video' && media?.hasAudio ? ['Detach audio', () => ops.detachAudio(c), c.audioDetached] : null,
    ['Replace media with library selection', () => { const id = S.libSel; if (!id) return toast('Select a media item in the Media library first', 'warn'); ops.replaceMedia(c, S.project.media[id]); }],
    '-',
    sel.length > 1 ? ['Group', () => ops.groupSel(), false, 'Ctrl+G'] : null,
    c.groupId ? ['Ungroup', () => ops.ungroupSel(), false, 'Ctrl+Shift+G'] : null,
    ['Nest into sequence', () => ops.nestSel()],
    sel.length > 1 && sel.every((x) => x.type === 'video') ? ['Create multicam (sync by audio)', () => ops.makeMulticam(sel.map((x) => x.mediaId), true)] : null,
    c.type === 'nested' ? ['Open nested sequence', () => openSeq(c.seqId)] : null,
    [c.locked ? 'Unlock clip' : 'Lock clip', () => { sel.forEach((x) => (x.locked = !c.locked)); commit('Lock'); }],
    c.trans ? ['Remove transition', () => { c.trans = null; commit('Remove transition'); }] : ['Add cross dissolve', () => { c.trans = { type: 'dissolve', dur: 0.8, dir: 0, intensity: 1 }; commit('Add transition'); }],
    ['Color label', () => { const order = [null, 'violet', 'blue', 'green', 'amber', 'rose']; c.label = order[(order.indexOf(c.label) + 1) % order.length]; commit('Label'); }],
    ['Rename…', async () => { const n = await promptText('Clip name', c.name); if (n != null) { c.name = n; commit('Rename'); } }],
  ]);
}
export const timelineScroller = () => scroller;
