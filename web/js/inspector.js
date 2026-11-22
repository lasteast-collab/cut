// Lasteast Cut — right panel: properties, color, effects, audio, text, speed, transitions, keyframes, project
import { S, $, h, bus, seq, val, setProp, setKey, hasKeyAt, getPath, setPath, commit, clamp, selected, deep, toast, defaultColor, EASES, fps, snapT, pickFiles, frame, store } from './core.js';
import { EFFECTS, E, seek, resize } from './engine.js';
import { TRANSITIONS, BLENDS } from './gl.js';
import { PRESETS, colorWheel, curveEditor, importLut, exportCube, autoColor, drawScopes, evalColor } from './color.js';
import * as ops from './ops.js';
import { normalizeClip, detectBeats } from './audio.js';
import { baseDir } from './text.js';

let host, tabsEl, body;
const TABS = [['video', 'Video'], ['color', 'Color'], ['fx', 'Effects'], ['audio', 'Audio'], ['text', 'Text'], ['speed', 'Speed'], ['anim', 'Animate']];
export function initInspector(el) {
  host = el;
  tabsEl = h('div', { class: 'ptabs' });
  body = h('div', { class: 'pbody insp' });
  host.append(tabsEl, body);
  bus.on('select', draw);
  bus.on('project', draw);
  bus.on('luts', draw);
  bus.on('fonts', draw);
  bus.on('change', () => { if (!busy) draw(); });
  bus.on('playhead', () => refreshKfButtons());
  bus.on('apply-fx', ({ clip, type }) => addEffect(clip, type));
  bus.on('apply-preset', ({ clip, name }) => applyPreset(clip, name));
  draw();
}
let busy = false;
const cur = () => selected()[0];
function tabAvail(c) {
  if (!c) return [];
  const vis = c.type !== 'audio';
  const aud = c.type === 'audio' || c.type === 'video' || c.type === 'multicam' || c.type === 'nested';
  return TABS.filter(([k]) => (k === 'video' || k === 'anim' ? vis : k === 'color' || k === 'fx' ? vis : k === 'audio' ? aud : k === 'text' ? c.type === 'text' : k === 'speed' ? c.type !== 'text' && c.type !== 'solid' && c.type !== 'adjust' : true));
}
export function draw() {
  if (!host) return;
  const c = cur();
  const sc = body.scrollTop;
  tabsEl.innerHTML = ''; body.innerHTML = '';
  if (!c) { tabsEl.append(h('div', { class: 'ptab on' }, 'Project')); body.append(projectPanel()); return; }
  if (S.inspect === 'transition' && c.trans) { tabsEl.append(h('div', { class: 'ptab on' }, 'Transition')); body.append(transPanel(c)); return; }
  const tabs = tabAvail(c);
  let tab = S.itab && tabs.some(([k]) => k === S.itab) ? S.itab : c.type === 'text' ? 'text' : tabs[0]?.[0];
  for (const [k, l] of tabs) tabsEl.append(h('div', { class: 'ptab' + (k === tab ? ' on' : ''), onclick: () => { S.itab = k; draw(); } }, l));
  const head = h('div', { class: 'insp-head' }, h('div', { class: 'ih-name', dir: 'auto' }, c.name || c.type), h('div', { class: 'muted tiny' }, `${c.type} · ${c.dur.toFixed(2)}s · starts ${c.start.toFixed(2)}s` + (S.sel.size > 1 ? ` · ${S.sel.size} selected` : '')));
  body.append(head);
  const panel = { video: videoPanel, color: colorPanel, fx: fxPanel, audio: audioPanel, text: textPanel, speed: speedPanel, anim: animPanel }[tab];
  body.append(panel(c));
  body.scrollTop = sc;
}

// ---------------------------------------------------------------- generic rows
const section = (title, ...kids) => h('details', { class: 'sec', open: store.get('sec:' + title, true), ontoggle: (e) => store.set('sec:' + title, e.target.open) }, h('summary', {}, title), h('div', { class: 'sec-b' }, kids));
function kfBtn(c, path) {
  const b = h('button', { class: 'kfb', 'data-kf': path, title: 'Keyframe (click: add/remove at playhead · right-click: clear animation · ◀▶ jump)' });
  const sync = () => { const anim = !!c.kf?.[path]?.length; b.classList.toggle('anim', anim); b.classList.toggle('on', anim && hasKeyAt(c, path, S.playhead - c.start)); };
  b.onclick = (e) => {
    e.preventDefault();
    const local = clamp(S.playhead - c.start, 0, c.dur);
    const k = (c.kf[path] ||= []);
    const ex = k.findIndex((x) => Math.abs(x.t - local) < frame() / 2);
    if (ex >= 0) { k.splice(ex, 1); if (!k.length) delete c.kf[path]; }
    else setKey(c, path, local, val(c, path, local));
    S.kfPath = path;
    commit('Keyframe'); sync();
  };
  b.oncontextmenu = (e) => { e.preventDefault(); if (c.kf[path]) { setPath(c, path, val(c, path, S.playhead - c.start)); delete c.kf[path]; commit('Clear animation'); sync(); } };
  b._sync = sync; sync();
  const jump = (dir) => h('button', { class: 'kfj', title: dir < 0 ? 'Previous keyframe' : 'Next keyframe', onclick: () => { const ks = c.kf[path] || []; const l = S.playhead - c.start; const k = dir < 0 ? [...ks].reverse().find((x) => x.t < l - 1e-4) : ks.find((x) => x.t > l + 1e-4); if (k) { S.kfPath = path; seek(c.start + k.t); } } }, dir < 0 ? '‹' : '›');
  return h('span', { class: 'kfwrap' }, jump(-1), b, jump(1));
}
function refreshKfButtons() { body?.querySelectorAll('.kfb').forEach((b) => b._sync?.()); body?.querySelectorAll('[data-live]').forEach((el) => el._live?.()); }
function num(c, path, label, min, max, step = 0.01, o = {}) {
  const local = () => S.playhead - c.start;
  const get = () => { const v = val(c, path, local()); return o.idx != null ? v[o.idx] : v; };
  const fmtv = (v) => (o.fmt ? o.fmt(v) : +(+v).toFixed(step < 0.01 ? 3 : step < 1 ? 2 : 0));
  const rng = h('input', { type: 'range', class: 'rng', min, max, step, value: get() });
  const box = h('input', { type: 'number', class: 'numb', min: o.hardMin ?? '', max: o.hardMax ?? '', step, value: fmtv(get()) });
  const write = (v) => {
    v = +v; if (isNaN(v)) return;
    if (o.idx != null) { const arr = deep(val(c, path, local())); arr[o.idx] = v; v = arr; }
    for (const x of o.multi ? selected() : [c]) { if (x.type === c.type || !o.sameType) setProp(x, path, v); }
    busy = true; bus.emit('render'); busy = false;
  };
  rng.oninput = () => { box.value = fmtv(rng.value); write(rng.value); };
  box.oninput = () => { rng.value = box.value; write(box.value); };
  rng.onchange = box.onchange = () => commit(label);
  rng.ondblclick = () => { const d = o.def ?? 0; rng.value = d; box.value = d; write(d); commit('Reset ' + label); };
  const row = h('div', { class: 'row', 'data-live': '' }, h('label', { title: 'Double-click slider to reset' }, label), rng, box, o.noKf ? h('span', { class: 'kfwrap' }) : kfBtn(c, path));
  row._live = () => { if (document.activeElement === rng || document.activeElement === box) return; const v = get(); rng.value = v; box.value = fmtv(v); };
  return row;
}
function sel(label, value, options, onchange) {
  const s = h('select', { class: 'inp', onchange: (e) => onchange(e.target.value) }, options.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return h('option', { value: v, selected: v === value }, l); }));
  return h('div', { class: 'row' }, h('label', {}, label), s);
}
function chk(label, value, onchange, tip) { return h('label', { class: 'chk', title: tip || '' }, h('input', { type: 'checkbox', checked: !!value, onchange: (e) => onchange(e.target.checked) }), label); }
function colorIn(label, value, onchange, oninput) {
  const i = h('input', { type: 'color', value: toHex(value), oninput: (e) => oninput?.(e.target.value), onchange: (e) => onchange(e.target.value) });
  return h('div', { class: 'row' }, h('label', {}, label), i);
}
const toHex = (v) => { if (/^#[0-9a-f]{6}$/i.test(v)) return v; const m = String(v).match(/\d+/g); return m ? '#' + m.slice(0, 3).map((x) => (+x).toString(16).padStart(2, '0')).join('') : '#000000'; };
const btn = (label, fn, cls = '') => h('button', { class: 'btn ' + cls, onclick: fn }, label);

// ---------------------------------------------------------------- video
function videoPanel(c) {
  const st = S.project.settings;
  return h('div', {},
    section('Transform',
      num(c, 'props.x', 'Position X', -st.width, st.width, 1, { multi: true }),
      num(c, 'props.y', 'Position Y', -st.height, st.height, 1, { multi: true }),
      num(c, 'props.scale', 'Scale', 0.05, 4, 0.01, { def: 1, multi: true }),
      num(c, 'props.scaleX', 'Stretch X', 0.1, 3, 0.01, { def: 1 }),
      num(c, 'props.scaleY', 'Stretch Y', 0.1, 3, 0.01, { def: 1 }),
      num(c, 'props.rotation', 'Rotation°', -360, 360, 0.5, { multi: true }),
      num(c, 'props.opacity', 'Opacity', 0, 1, 0.01, { def: 1, multi: true }),
      h('div', { class: 'row btns' },
        btn('⇋ Flip H', () => { c.props.flipH = !c.props.flipH; commit('Flip H'); }, c.props.flipH ? 'on' : ''),
        btn('⇵ Flip V', () => { c.props.flipV = !c.props.flipV; commit('Flip V'); }, c.props.flipV ? 'on' : ''),
        btn('⟲ 90°', () => { c.props.rotation = (c.props.rotation - 90) % 360; commit('Rotate'); }),
        btn('⟳ 90°', () => { c.props.rotation = (c.props.rotation + 90) % 360; commit('Rotate'); }),
        btn('Reset', () => { Object.assign(c.props, { x: 0, y: 0, scale: 1, scaleX: 1, scaleY: 1, rotation: 0, opacity: 1, flipH: false, flipV: false }); for (const k of Object.keys(c.kf)) if (k.startsWith('props.') && k !== 'props.volume') delete c.kf[k]; commit('Reset transform'); })),
      sel('Fit', c.props.fit || 'contain', [['contain', 'Fit (letterbox)'], ['cover', 'Fill (crop)'], ['fill', 'Stretch'], ['none', 'Original size']], (v) => { c.props.fit = v; commit('Fit'); }),
      sel('Blend', c.props.blend || 'normal', Object.keys(BLENDS), (v) => { c.props.blend = v; commit('Blend mode'); })),
    section('Crop',
      num(c, 'props.cropL', 'Left', 0, 0.95, 0.005), num(c, 'props.cropR', 'Right', 0, 0.95, 0.005),
      num(c, 'props.cropT', 'Top', 0, 0.95, 0.005), num(c, 'props.cropB', 'Bottom', 0, 0.95, 0.005)),
    c.type === 'multicam' ? section('Multicam',
      h('div', { class: 'muted tiny' }, 'Press 1–9 during playback to cut between angles (splits at the playhead).'),
      h('div', { class: 'mc-grid' }, c.angles.map((a, i) => h('button', { class: 'btn' + (c.angle === i ? ' on' : ''), onclick: () => { ops.cutToAngle(i); } }, `CAM ${i + 1}`, h('div', { class: 'tiny muted' }, (S.project.media[a.mediaId]?.name || '').slice(0, 18) + ` (${a.offset >= 0 ? '+' : ''}${a.offset.toFixed(2)}s)`)))),
      sel('Audio from', String(c.audioAngle ?? 0), c.angles.map((a, i) => [String(i), 'CAM ' + (i + 1)]), (v) => { c.audioAngle = +v; commit('Multicam audio'); }),
      c.angles.map((a, i) => num(c, `angles.${i}.offset`, `CAM ${i + 1} offset`, -10, 10, 0.01, { noKf: true }))) : null,
    c.type === 'solid' || c.type === 'gradient' ? section('Color fill', colorIn('Color', c.solid, (v) => { c.solid = v; commit('Fill'); }), c.type === 'gradient' ? colorIn('Color 2', c.solid2, (v) => { c.solid2 = v; commit('Fill'); }) : null) : null,
  );
}

// ---------------------------------------------------------------- color
function colorPanel(c) {
  const k = (p, l, mn, mx, st, def = 0) => num(c, 'color.' + p, l, mn, mx, st, { def });
  const lutOpts = [['', '— none —'], ...Object.entries(S.project.luts).filter(([id]) => S.rt.luts.has(id)).map(([id, l]) => [id, l.name])];
  const scopes = { wave: h('canvas', { width: 256, height: 110 }), parade: h('canvas', { width: 256, height: 110 }), vec: h('canvas', { width: 150, height: 150 }), hist: h('canvas', { width: 256, height: 80 }) };
  S.scopes = scopes;
  const hslNames = ['Red', 'Orange', 'Yellow', 'Green', 'Aqua', 'Blue', 'Purple', 'Magenta'];
  let hb = store.get('hslBand', 0);
  const hslBox = h('div');
  const drawHsl = () => {
    hslBox.innerHTML = '';
    hslBox.append(h('div', { class: 'seg' }, hslNames.map((n, i) => h('button', { class: 'segb sw' + (i === hb ? ' on' : ''), style: { '--sw': ['#f44', '#f93', '#fd3', '#4d4', '#3dd', '#46f', '#a4f', '#f4c'][i] }, title: n, onclick: () => { hb = i; store.set('hslBand', i); drawHsl(); } }))));
    const b = c.color.hsl[hb];
    const r = (key, l, mn, mx, st) => { const rng = h('input', { type: 'range', class: 'rng', min: mn, max: mx, step: st, value: b[key] }); rng.oninput = () => { b[key] = +rng.value; bus.emit('render'); }; rng.onchange = () => commit('HSL'); return h('div', { class: 'row' }, h('label', {}, `${hslNames[hb]} ${l}`), rng); };
    hslBox.append(r('h', 'Hue', -60, 60, 1), r('s', 'Sat', -1, 1, 0.01), r('l', 'Lum', -1, 1, 0.01));
  };
  drawHsl();
  return h('div', {},
    h('div', { class: 'row btns' },
      chk('Grade on', c.color.on !== false, (v) => { c.color.on = v; commit('Toggle grade'); }),
      btn(S.compare ? '◧ Before/After: on' : '◧ Before/After', () => { S.compare = !S.compare; draw(); bus.emit('render'); }, S.compare ? 'on' : ''),
      btn('✦ Auto', () => autoEnhance(c)),
      btn('Reset', () => { c.color = defaultColor(); for (const k2 of Object.keys(c.kf)) if (k2.startsWith('color.')) delete c.kf[k2]; commit('Reset color'); })),
    section('Presets', h('div', { class: 'preset-grid' }, Object.keys(PRESETS).map((n) => h('button', { class: 'preset', onclick: () => applyPreset(c, n) }, h('span', { class: 'pv', style: { background: presetSwatch(n) } }), n)))),
    section('Basic',
      k('exposure', 'Exposure', -4, 4, 0.01), k('contrast', 'Contrast', -100, 100, 1), k('brightness', 'Brightness', -100, 100, 1),
      k('highlights', 'Highlights', -100, 100, 1), k('shadows', 'Shadows', -100, 100, 1), k('whites', 'Whites', -100, 100, 1), k('blacks', 'Blacks', -100, 100, 1),
      k('gamma', 'Gamma', 0.2, 3, 0.01, 1), k('temperature', 'Temperature', -100, 100, 1), k('tint', 'Tint', -100, 100, 1),
      k('saturation', 'Saturation', -100, 100, 1), k('vibrance', 'Vibrance', -100, 100, 1)),
    section('Lift · Gamma · Gain', h('div', { class: 'wheels' },
      ['lift', 'gammaW', 'gain'].map((p, i) => colorWheel(['Lift', 'Gamma', 'Gain'][i], () => val(c, 'color.' + p, S.playhead - c.start), (v) => { setProp(c, 'color.' + p, v); bus.emit('render'); }, () => commit('Color wheel')))),
      h('div', { class: 'row' }, h('label', {}, 'Keyframe wheels'), kfBtn(c, 'color.lift'), kfBtn(c, 'color.gammaW'), kfBtn(c, 'color.gain'))),
    section('RGB Curves', curveEditor(() => c.color.curves, (v) => { c.color.curves = v; bus.emit('render'); }, () => commit('Curves'))),
    section('HSL', hslBox),
    section('LUT',
      sel('3D LUT', c.color.lut || '', lutOpts, (v) => { c.color.lut = v || null; commit('LUT'); }),
      num(c, 'color.lutMix', 'Intensity', 0, 1, 0.01, { def: 1 }),
      h('div', { class: 'row btns' },
        btn('Import .cube…', async () => { const f = await pickFiles('.cube', false); if (f[0]) { try { const id = await importLut(f[0]); c.color.lut = id; commit('Import LUT'); } catch (e) { toast(e.message, 'err'); } } }),
        btn('Export grade as .cube', () => exportCube(c, E.R)))),
    section('Scopes', h('div', { class: 'scopes' }, h('div', { class: 'tiny muted' }, 'Waveform'), scopes.wave, h('div', { class: 'tiny muted' }, 'RGB Parade'), scopes.parade, h('div', { class: 'scope-row' }, h('div', {}, h('div', { class: 'tiny muted' }, 'Vectorscope'), scopes.vec), h('div', { style: { flex: 1 } }, h('div', { class: 'tiny muted' }, 'Histogram'), scopes.hist)))),
  );
}
function presetSwatch(n) { const p = PRESETS[n]; const t = p.temperature || 0, s = p.saturation || 0; const a = `hsl(${30 - t * 1.6 + (p.tint || 0)},${clamp(55 + s * 0.5, 0, 100)}%,${45 + (p.exposure || 0) * 10}%)`; const b = `hsl(${250 - t + (p.tint || 0)},${clamp(45 + s * 0.4, 0, 100)}%,22%)`; return `linear-gradient(135deg,${a},${b})`; }
export function applyPreset(c, name) {
  if (!PRESETS[name]) return;
  const keep = c.color.lut;
  c.color = Object.assign(deep(PRESETS[name]), { lut: keep, lutMix: c.color.lutMix ?? 1 });
  commit('Preset ' + name);
  toast(`Applied ${name}`, 'ok', 1500);
}
function autoEnhance(c) {
  // analyze the clip's ungraded source at the playhead
  const saved = deep(c.color);
  c.color = defaultColor();
  const ctx = { R: E.R, W: 192, H: 108, k: 192 / S.project.settings.width, pref: '', tmp: [] };
  import('./engine.js').then(({ renderSeq }) => {
    E.R.releaseAll();
    const acc = renderSeq(ctx, seq(), clamp(S.playhead, c.start, c.start + c.dur - 0.01));
    const px = E.R.readSmall(acc, 192, 108);
    const a = autoColor(px);
    c.color = Object.assign(saved, a);
    commit('Auto color');
    toast(`Auto color: WB ${a.temperature}/${a.tint}, exposure ${a.exposure}, contrast ${a.contrast}`, 'ok', 4000);
  });
}
// scopes refresh
let lastScope = 0;
bus.on('frame', ({ acc }) => {
  const sc = S.scopes;
  if (!sc || !sc.wave.isConnected || performance.now() - lastScope < (E.playing ? 120 : 0)) return;
  lastScope = performance.now();
  const w = 192, hh = 108;
  const px = E.R.readSmall(acc, w, hh);
  // flip rows (GL bottom-up)
  const f = new Uint8Array(px.length);
  for (let y = 0; y < hh; y++) f.set(px.subarray((hh - 1 - y) * w * 4, (hh - y) * w * 4), y * w * 4);
  drawScopes(f, w, hh, sc);
});

// ---------------------------------------------------------------- effects
function addEffect(c, type) {
  const def = EFFECTS[type]; if (!def || !c) return;
  if (c.type === 'audio') return toast('Video effects go on visual clips', 'warn');
  const p = {};
  for (const [k, d] of Object.entries(def.p)) p[k] = d[0] === 'color' || d[0] === 'select' || d[0] === 'media' ? d[1] : d[2];
  c.effects.push({ id: 'fx' + Math.random().toString(36).slice(2, 7), type, on: true, p });
  S.itab = 'fx'; S.sel = new Set([c.id]);
  commit('Add ' + def.name);
  bus.emit('select');
  if (def.ai) bus.emit('ai-effect', { clip: c, type });
}
function fxPanel(c) {
  const list = h('div', { class: 'fx-list' });
  c.effects.forEach((fx, i) => {
    const def = EFFECTS[fx.type]; if (!def) return;
    const rows = [];
    for (const [k, d] of Object.entries(def.p)) {
      if (d[0] === 'color') rows.push(colorIn(k, fx.p[k], (v) => { fx.p[k] = v; commit('Effect color'); }, (v) => { fx.p[k] = v; bus.emit('render'); }));
      else if (d[0] === 'select') rows.push(sel(k, fx.p[k], d[2], (v) => { fx.p[k] = v; commit('Effect option'); draw(); }));
      else if (d[0] === 'media') { if (fx.p.mode === 'media') rows.push(sel('media', fx.p[k], [['', '— pick —'], ...Object.values(S.project.media).filter((m) => m.type !== 'audio').map((m) => [m.id, m.name])], (v) => { fx.p[k] = v; commit('Effect media'); })); }
      else { if (fx.type === 'bgremove' && k === 'blur' && fx.p.mode !== 'blur') continue; if (fx.type === 'bgremove' && k === 'fill' && fx.p.mode !== 'color') continue; rows.push(num(c, `effects.${fx.id}.p.${k}`, k, d[0], d[1], d[3] || 0.01, { def: d[2] })); }
    }
    const extra = [];
    if (fx.type === 'stabilize') extra.push(btn(c.stab ? '↻ Re-analyze motion' : '▶ Analyze motion', () => bus.emit('ai-run', { tool: 'stabilize', clip: c })));
    if (fx.type === 'faceblur') extra.push(btn(c.tracking?.faces ? '↻ Re-track faces' : '▶ Track faces', () => bus.emit('ai-run', { tool: 'faces', clip: c })));
    if (fx.type === 'objremove') extra.push(h('div', { class: 'tiny muted' }, 'Tip: drag the box in the viewer (Alt+drag) or keyframe x/y to follow motion.'));
    list.append(h('div', { class: 'fx-card' + (fx.on === false ? ' off' : '') },
      h('div', { class: 'fx-h' }, h('input', { type: 'checkbox', checked: fx.on !== false, title: 'Enable', onchange: (e) => { fx.on = e.target.checked; commit('Toggle effect'); } }), h('b', {}, def.name), def.ai ? h('span', { class: 'badge ai' }, 'AI') : null, h('span', { class: 'grow' }),
        h('button', { class: 'ib', title: 'Move up', onclick: () => { if (i) { c.effects.splice(i, 1); c.effects.splice(i - 1, 0, fx); commit('Reorder'); } } }, '↑'),
        h('button', { class: 'ib', title: 'Move down', onclick: () => { if (i < c.effects.length - 1) { c.effects.splice(i, 1); c.effects.splice(i + 1, 0, fx); commit('Reorder'); } } }, '↓'),
        h('button', { class: 'ib', title: 'Remove', onclick: () => { c.effects.splice(i, 1); for (const k of Object.keys(c.kf)) if (k.includes(fx.id)) delete c.kf[k]; commit('Remove effect'); } }, '✕')),
      def.info ? h('div', { class: 'tiny muted' }, def.info) : null, rows, extra));
  });
  const add = h('select', { class: 'inp', onchange: (e) => { if (e.target.value) addEffect(c, e.target.value); } }, h('option', { value: '' }, '+ Add effect…'),
    [...new Set(Object.values(EFFECTS).map((e) => e.cat))].map((cat) => h('optgroup', { label: cat }, Object.entries(EFFECTS).filter(([, e]) => e.cat === cat).map(([k, e]) => h('option', { value: k }, e.name)))));
  return h('div', {}, add, c.effects.length ? list : h('div', { class: 'empty' }, 'No effects yet. Drag one from the Effects library or use the menu above.'));
}

// ---------------------------------------------------------------- audio
function audioPanel(c) {
  const a = c.audio;
  const db = (v) => (v <= 0.0001 ? '-∞' : (20 * Math.log10(v)).toFixed(1));
  const eqRow = (i, l) => { const r = h('input', { type: 'range', class: 'rng vert', min: -15, max: 15, step: 0.5, value: a.eq[i], title: `${l}: ${a.eq[i]} dB` }); r.oninput = () => { a.eq[i] = +r.value; r.title = `${l}: ${r.value} dB`; }; r.onchange = () => { commit('EQ'); restart(); }; return h('div', { class: 'eqb' }, r, h('span', { class: 'tiny' }, l)); };
  const restart = () => import('./engine.js').then((m) => m.restartIfPlaying());
  const setA = (k, v, label) => { a[k] = v; commit(label); restart(); };
  const numA = (k, l, mn, mx, st) => { const r = h('input', { type: 'range', class: 'rng', min: mn, max: mx, step: st, value: a[k] }); const b = h('span', { class: 'val' }, a[k]); r.oninput = () => (b.textContent = r.value); r.onchange = () => setA(k, +r.value, l); return h('div', { class: 'row' }, h('label', {}, l), r, b); };
  const m = S.project.media[c.mediaId];
  return h('div', {},
    c.type === 'video' && c.audioDetached ? h('div', { class: 'note' }, 'Audio is detached to its own clip on an audio track.', btn('Re-attach', () => { c.audioDetached = false; const sq = seq(); sq.clips = sq.clips.filter((x) => !(x.linkId === c.linkId && x.type === 'audio')); c.linkId = null; commit('Reattach audio'); })) : null,
    section('Volume',
      num(c, 'props.volume', 'Volume', 0, 4, 0.01, { def: 1, fmt: (v) => +v.toFixed(2), multi: true }),
      h('div', { class: 'tiny muted', style: { textAlign: 'right' } }, 'dB: ' + db(c.props.volume)),
      num(c, 'props.fadeIn', 'Fade in (s)', 0, Math.min(10, c.dur), 0.05, { noKf: true }),
      num(c, 'props.fadeOut', 'Fade out (s)', 0, Math.min(10, c.dur), 0.05, { noKf: true }),
      num(c, 'props.pan', 'Pan', -1, 1, 0.01, { noKf: true }),
      num(c, 'props.width', 'Stereo width', 0, 2, 0.01, { def: 1, noKf: true }),
      h('div', { class: 'row btns' }, btn('Normalize −14 LUFS', () => normalizeClip(c, -14)), btn('−16 (podcast)', () => normalizeClip(c, -16)), btn('−23 (broadcast)', () => normalizeClip(c, -23))),
      a.normalize ? h('div', { class: 'tiny muted' }, `Measured ${a.normalize.measured} LUFS → target ${a.normalize.target}`) : null),
    section('Pitch & time',
      numA('pitch', 'Pitch (semitones)', -12, 12, 0.5),
      chk('Keep pitch when changing speed', a.keepPitch !== false, (v) => setA('keepPitch', v, 'Keep pitch'))),
    section('Equalizer (5-band)', h('div', { class: 'eq' }, ['80', '250', '1k', '4k', '12k'].map((l, i) => eqRow(i, l)))),
    section('Dynamics',
      chk('Compressor', a.comp, (v) => setA('comp', v, 'Compressor')),
      a.comp ? numA('compThr', 'Threshold dB', -60, 0, 1) : null, a.comp ? numA('compRatio', 'Ratio', 1, 20, 0.5) : null,
      h('div', { class: 'tiny muted' }, 'Master limiter lives in the Audio Mixer.')),
    section('Space',
      numA('reverb', 'Reverb mix', 0, 1, 0.01), numA('reverbSize', 'Reverb size (s)', 0.3, 6, 0.1),
      numA('echo', 'Echo mix', 0, 1, 0.01), numA('echoTime', 'Echo time (s)', 0.05, 1.5, 0.01), numA('echoFb', 'Echo feedback', 0, 0.9, 0.01)),
    section('Voice & cleanup',
      numA('denoise', 'Noise reduction', 0, 1, 0.05),
      chk('Voice isolation (spectral gate + speech band)', a.isolate, (v) => setA('isolate', v, 'Voice isolation')),
      chk('Vocal enhancement (HPF, de-mud, presence, air, comp)', a.enhance, (v) => setA('enhance', v, 'Vocal enhance')),
      h('div', { class: 'tiny muted' }, 'Noise reduction & isolation run as on-device DSP (STFT spectral gating). For neural voice isolation, connect an AI provider in AI Studio › Settings.')),
    m && m.hasAudio ? section('Rhythm',
      h('div', { class: 'row btns' }, btn('Detect beats → markers', () => {
        const r = detectBeats(c.mediaId, c.in, c.in + c.dur * c.speed);
        const sq = seq();
        sq.markers = sq.markers.filter((x) => !x.beat);
        for (const b of r.beats) { const t = c.start + (b - c.in) / c.speed; if (t >= c.start && t <= c.start + c.dur) sq.markers.push({ id: 'b' + Math.random().toString(36).slice(2, 7), t: snapT(t), label: '', color: '#f59e0b', beat: true }); }
        sq.markers.sort((x, y) => x.t - y.t);
        commit('Beat markers'); toast(`${r.beats.length} beats · ~${r.bpm} BPM`, 'ok');
      }), btn('Sync selected cuts to beats', () => bus.emit('beat-sync')))) : null,
  );
}

// ---------------------------------------------------------------- text
const FONTS = ['Inter', 'Poppins', 'Montserrat', 'Bebas Neue', 'Playfair Display', 'Oswald', 'Roboto Mono', 'Pacifico', 'Noto Sans', 'Noto Sans Arabic', 'Noto Sans Hebrew', 'Cairo', 'Rubik', 'Heebo', 'Assistant', 'Tajawal', 'Amiri', 'Frank Ruhl Libre', 'Noto Sans JP', 'Georgia', 'Arial', 'system-ui'];
function textPanel(c) {
  const T = c.text;
  const ta = h('textarea', { class: 'inp ta', dir: 'auto', rows: 3 }, T.content);
  ta.oninput = () => { T.content = ta.value; ta.dir = baseDir(ta.value, T.dir); c.name = ta.value.split('\n')[0].slice(0, 40) || 'Text'; bus.emit('render'); };
  ta.onchange = () => commit('Edit text');
  const set = (k, v, l) => { T[k] = v; commit(l || k); };
  const live = (k) => (v) => { T[k] = v; bus.emit('render'); };
  const fonts = [...new Set([...S.project.fonts, ...FONTS])];
  return h('div', {},
    ta,
    h('div', { class: 'row' }, h('label', {}, 'Direction'), h('div', { class: 'seg' }, [['auto', 'Auto'], ['ltr', 'LTR →'], ['rtl', '← RTL']].map(([v, l]) => h('button', { class: 'segb' + (T.dir === v ? ' on' : ''), onclick: () => set('dir', v, 'Text direction') }, l)))),
    section('Font',
      sel('Font', T.font, fonts, (v) => set('font', v, 'Font')),
      h('div', { class: 'row btns' }, btn('+ Upload font (.ttf/.otf/.woff)', async () => { const f = await pickFiles('.ttf,.otf,.woff,.woff2', true); const { importFont } = await import('./media.js'); for (const x of f) await importFont(x); T.font = S.project.fonts.at(-1) || T.font; commit('Font'); })),
      num(c, 'text.size', 'Size', 8, 400, 1, { def: 96 }),
      sel('Weight', String(T.weight), ['100', '200', '300', '400', '500', '600', '700', '800', '900'], (v) => set('weight', +v, 'Weight')),
      chk('Italic', T.italic, (v) => set('italic', v)),
      h('div', { class: 'row' }, h('label', {}, 'Align'), h('div', { class: 'seg' }, [['left', '⯇'], ['center', '≡'], ['right', '⯈']].map(([v, l]) => h('button', { class: 'segb' + (T.align === v ? ' on' : ''), onclick: () => set('align', v, 'Align') }, l)))),
      num(c, 'text.letterSpacing', 'Letter spacing', -10, 60, 0.5),
      h('div', { class: 'row' }, h('label', {}, 'Line spacing'), Object.assign(h('input', { type: 'range', class: 'rng', min: 0.7, max: 3, step: 0.05, value: T.lineHeight }), { oninput: (e) => live('lineHeight')(+e.target.value), onchange: () => commit('Line spacing') })),
      h('div', { class: 'row' }, h('label', {}, 'Box width'), Object.assign(h('input', { type: 'range', class: 'rng', min: 200, max: 3800, step: 10, value: T.boxWidth }), { oninput: (e) => live('boxWidth')(+e.target.value), onchange: () => commit('Box width') }))),
    section('Fill',
      colorIn('Color', T.color, (v) => { setProp(c, 'text.color', v); commit('Text color'); }, (v) => { setProp(c, 'text.color', v); bus.emit('render'); }),
      chk('Gradient', T.gradient, (v) => set('gradient', v, 'Gradient')),
      T.gradient ? [colorIn('From', T.grad1, (v) => set('grad1', v), live('grad1')), colorIn('To', T.grad2, (v) => set('grad2', v), live('grad2')), h('div', { class: 'row' }, h('label', {}, 'Angle'), Object.assign(h('input', { type: 'range', class: 'rng', min: 0, max: 360, value: T.gradAngle }), { oninput: (e) => live('gradAngle')(+e.target.value), onchange: () => commit('Gradient angle') }))] : null),
    section('Stroke · Shadow · Background',
      chk('Stroke', T.stroke, (v) => set('stroke', v)), T.stroke ? [colorIn('Stroke color', T.strokeColor, (v) => set('strokeColor', v), live('strokeColor')), h('div', { class: 'row' }, h('label', {}, 'Stroke width'), Object.assign(h('input', { type: 'range', class: 'rng', min: 1, max: 30, value: T.strokeWidth }), { oninput: (e) => live('strokeWidth')(+e.target.value), onchange: () => commit('Stroke') }))] : null,
      chk('Shadow', T.shadow, (v) => set('shadow', v)), T.shadow ? [h('div', { class: 'row' }, h('label', {}, 'Blur'), Object.assign(h('input', { type: 'range', class: 'rng', min: 0, max: 60, value: T.shadowBlur }), { oninput: (e) => live('shadowBlur')(+e.target.value), onchange: () => commit('Shadow') })), h('div', { class: 'row' }, h('label', {}, 'Offset Y'), Object.assign(h('input', { type: 'range', class: 'rng', min: -30, max: 30, value: T.shadowY }), { oninput: (e) => live('shadowY')(+e.target.value), onchange: () => commit('Shadow') }))] : null,
      chk('Background box', T.bg, (v) => set('bg', v)), T.bg ? [colorIn('Box color', T.bgColor, (v) => set('bgColor', v), live('bgColor')), h('div', { class: 'row' }, h('label', {}, 'Padding'), Object.assign(h('input', { type: 'range', class: 'rng', min: 0, max: 80, value: T.bgPad }), { oninput: (e) => live('bgPad')(+e.target.value), onchange: () => commit('Box') })), h('div', { class: 'row' }, h('label', {}, 'Radius'), Object.assign(h('input', { type: 'range', class: 'rng', min: 0, max: 60, value: T.bgRadius }), { oninput: (e) => live('bgRadius')(+e.target.value), onchange: () => commit('Box') }))] : null),
    section('Karaoke', colorIn('Highlight', T.karaokeColor, (v) => set('karaokeColor', v), live('karaokeColor')), h('div', { class: 'tiny muted' }, 'Choose "Karaoke" as the In animation (Animate tab) — the highlight sweeps through the words over the clip, right-to-left for Hebrew/Arabic.')),
    videoPanel(c),
  );
}

// ---------------------------------------------------------------- speed
function speedPanel(c) {
  const presets = [0.1, 0.25, 0.5, 0.75, 1, 1.5, 2, 4, 8];
  const box = h('input', { type: 'number', class: 'numb', step: 0.05, min: 0.05, max: 100, value: c.speed });
  const apply = (v) => { if (!(v > 0)) return; for (const x of selected()) { ops.setSpeed(x, v); ops.overwriteRange(x); } commit('Speed'); };
  box.onchange = () => apply(+box.value);
  return h('div', {},
    section('Speed', h('div', { class: 'row' }, h('label', {}, 'Speed ×'), box), h('div', { class: 'chips' }, presets.map((p) => h('button', { class: 'chip' + (Math.abs(c.speed - p) < 1e-3 ? ' on' : ''), onclick: () => apply(p) }, p + '×'))),
      h('div', { class: 'tiny muted' }, `Source span ${(c.dur * c.speed).toFixed(2)}s → timeline ${c.dur.toFixed(2)}s`),
      chk('Reverse playback', c.reverse, (v) => { c.reverse = v; commit('Reverse'); }),
      c.type !== 'image' ? chk('Keep audio pitch', c.audio.keepPitch !== false, (v) => { c.audio.keepPitch = v; commit('Keep pitch'); }) : null),
    section('Freeze', h('div', { class: 'row btns' }, btn('Freeze frame at playhead (2s)', () => ops.freezeFrame(c)))),
  );
}

// ---------------------------------------------------------------- animation & keyframe graph
const ANIMS = [['none', 'None'], ['fade', 'Fade'], ['zoomIn', 'Zoom in'], ['zoomOut', 'Zoom out'], ['slideL', 'Slide ←'], ['slideR', 'Slide →'], ['slideUp', 'Slide ↑'], ['slideDown', 'Slide ↓'], ['pop', 'Pop'], ['spin', 'Spin'], ['blur', 'Blur'], ['bounce', 'Bounce']];
function animPanel(c) {
  const a = c.anim;
  const textOnly = c.type === 'text' ? [['typewriter', 'Typewriter'], ['karaoke', 'Karaoke']] : [];
  const durR = (k) => { const r = h('input', { type: 'range', class: 'rng', min: 0.1, max: Math.max(0.2, Math.min(5, c.dur)), step: 0.05, value: a[k] }); const v = h('span', { class: 'val' }, a[k] + 's'); r.oninput = () => { a[k] = +r.value; v.textContent = r.value + 's'; bus.emit('render'); }; r.onchange = () => commit('Anim duration'); return h('div', { class: 'row' }, h('label', {}, 'Duration'), r, v); };
  return h('div', {},
    section('In / Out animation',
      sel('In', a.in, [...ANIMS, ...textOnly], (v) => { a.in = v; commit('In animation'); }), durR('inDur'),
      sel('Out', a.out, [...ANIMS, ...(c.type === 'text' ? [['typewriter', 'Typewriter (erase)']] : [])], (v) => { a.out = v; commit('Out animation'); }), durR('outDur')),
    section('Keyframe editor', kfGraph(c)),
  );
}
function kfGraph(c) {
  const paths = Object.keys(c.kf || {});
  if (!paths.length) return h('div', { class: 'empty' }, 'No animated properties. Click ◆ next to any property to add a keyframe at the playhead.');
  if (!S.kfPath || !paths.includes(S.kfPath)) S.kfPath = paths[0];
  const path = S.kfPath;
  const keys = c.kf[path];
  const W = 250, H = 120;
  const cv = h('canvas', { width: W, height: H, class: 'kfg' });
  const g = cv.getContext('2d');
  let selK = Math.min(S.kfSel ?? 0, keys.length - 1);
  const scalar = (v) => (Array.isArray(v) ? v.reduce((a, b) => a + b, 0) / v.length : typeof v === 'number' ? v : 0);
  const drawG = () => {
    const vs = keys.map((k) => scalar(k.v)); let mn = Math.min(...vs), mx = Math.max(...vs); if (mx - mn < 1e-6) { mn -= 1; mx += 1; }
    const pad = 10, X = (t) => pad + (t / c.dur) * (W - pad * 2), Y = (v) => H - pad - ((v - mn) / (mx - mn)) * (H - pad * 2);
    g.fillStyle = '#0c0b12'; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#a78bfa'; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i <= 200; i++) { const t = (i / 200) * c.dur; const y = Y(scalar(val(c, path, t))); i ? g.lineTo(X(t), y) : g.moveTo(X(t), y); }
    g.stroke();
    keys.forEach((k, i) => { g.fillStyle = i === selK ? '#fbbf24' : '#e9e4ff'; g.save(); g.translate(X(k.t), Y(scalar(k.v))); g.rotate(Math.PI / 4); g.fillRect(-4, -4, 8, 8); g.restore(); });
    const ph = S.playhead - c.start; if (ph >= 0 && ph <= c.dur) { g.strokeStyle = '#c4b5fd55'; g.lineWidth = 1; g.beginPath(); g.moveTo(X(ph), 0); g.lineTo(X(ph), H); g.stroke(); }
  };
  cv.onclick = (e) => { const r = cv.getBoundingClientRect(); const t = ((e.clientX - r.left) / r.width * W - 10) / (W - 20) * c.dur; let bi = 0; keys.forEach((k, i) => { if (Math.abs(k.t - t) < Math.abs(keys[bi].t - t)) bi = i; }); selK = bi; S.kfSel = bi; draw(); seek(c.start + keys[bi].t); };
  drawG();
  const k = keys[selK];
  const bz = k.bz || [0.25, 0.1, 0.25, 1];
  const bzc = h('canvas', { width: 120, height: 120, class: 'bz' });
  const drawBz = () => {
    const b = bzc.getContext('2d'), s = 100, o = 10;
    b.fillStyle = '#0c0b12'; b.fillRect(0, 0, 120, 120);
    b.strokeStyle = '#3a3450'; b.strokeRect(o, o, s, s);
    const P = (x, y) => [o + x * s, o + s - y * s];
    b.strokeStyle = '#6d5f99'; b.beginPath(); b.moveTo(...P(0, 0)); b.lineTo(...P(bz[0], bz[1])); b.moveTo(...P(1, 1)); b.lineTo(...P(bz[2], bz[3])); b.stroke();
    b.strokeStyle = '#a78bfa'; b.lineWidth = 2; b.beginPath(); b.moveTo(...P(0, 0)); b.bezierCurveTo(...P(bz[0], bz[1]), ...P(bz[2], bz[3]), ...P(1, 1)); b.stroke(); b.lineWidth = 1;
    b.fillStyle = '#fbbf24'; for (const [x, y] of [[bz[0], bz[1]], [bz[2], bz[3]]]) { b.beginPath(); b.arc(...P(x, y), 5, 0, 7); b.fill(); }
  };
  let dragH = -1;
  bzc.onpointerdown = (e) => { const r = bzc.getBoundingClientRect(); const x = ((e.clientX - r.left) / r.width * 120 - 10) / 100, y = 1 - ((e.clientY - r.top) / r.height * 120 - 10) / 100; dragH = Math.hypot(x - bz[0], y - bz[1]) < Math.hypot(x - bz[2], y - bz[3]) ? 0 : 1; bzc.setPointerCapture(e.pointerId); };
  bzc.onpointermove = (e) => { if (dragH < 0) return; const r = bzc.getBoundingClientRect(); const x = clamp(((e.clientX - r.left) / r.width * 120 - 10) / 100, 0, 1), y = clamp(1 - ((e.clientY - r.top) / r.height * 120 - 10) / 100, -0.5, 1.5); bz[dragH * 2] = +x.toFixed(3); bz[dragH * 2 + 1] = +y.toFixed(3); k.bz = bz; k.e = 'bezier'; drawBz(); drawG(); bus.emit('render'); };
  bzc.onpointerup = () => { if (dragH >= 0) commit('Bézier'); dragH = -1; };
  drawBz();
  return h('div', {},
    sel('Property', path, paths.map((p) => [p, p.replace(/^effects\.[^.]+\.p\./, 'fx: ').replace('props.', '').replace('color.', 'color: ').replace('text.', 'text: ')]), (v) => { S.kfPath = v; S.kfSel = 0; draw(); }),
    cv,
    h('div', { class: 'row' }, h('label', {}, `Key ${selK + 1}/${keys.length} @ ${k.t.toFixed(2)}s`), h('button', { class: 'ib', title: 'Delete keyframe', onclick: () => { keys.splice(selK, 1); if (!keys.length) delete c.kf[path]; commit('Delete keyframe'); } }, '✕')),
    sel('Easing (to next)', k.e || 'linear', Object.entries(EASES), (v) => { k.e = v; if (v === 'bezier' && !k.bz) k.bz = [0.25, 0.1, 0.25, 1]; commit('Easing'); }),
    k.e === 'bezier' ? h('div', { class: 'bz-wrap' }, bzc, h('div', { class: 'tiny muted' }, 'Drag the handles to shape the Bézier curve', h('br'), `cubic-bezier(${bz.join(', ')})`)) : null);
}

// ---------------------------------------------------------------- transitions
function transPanel(c) {
  const t = c.trans;
  const r = (k, l, mn, mx, st) => { const i = h('input', { type: 'range', class: 'rng', min: mn, max: mx, step: st, value: t[k] }); const v = h('span', { class: 'val' }, t[k]); i.oninput = () => { t[k] = +i.value; v.textContent = i.value; bus.emit('render'); }; i.onchange = () => commit('Transition ' + l); return h('div', { class: 'row' }, h('label', {}, l), i, v); };
  return h('div', {},
    h('div', { class: 'insp-head' }, h('div', { class: 'ih-name' }, 'Transition into ' + (c.name || 'clip'))),
    sel('Type', t.type, Object.entries(TRANSITIONS).map(([k, v]) => [k, v.name]), (v) => { t.type = v; commit('Transition type'); }),
    r('dur', 'Duration (s)', 0.1, 4, 0.05),
    h('div', { class: 'row' }, h('label', {}, 'Direction'), h('div', { class: 'seg' }, ['←', '→', '↑', '↓'].map((l, i) => h('button', { class: 'segb' + (t.dir === i ? ' on' : ''), onclick: () => { t.dir = i; commit('Direction'); draw(); } }, l)))),
    r('intensity', 'Intensity', 0, 2, 0.05),
    h('div', { class: 'row btns' }, btn('Preview', () => { seek(Math.max(0, c.start - t.dur)); import('./engine.js').then((m) => m.play()); }), btn('Remove', () => { c.trans = null; S.inspect = null; commit('Remove transition'); bus.emit('select'); }), btn('Back to clip', () => { S.inspect = null; draw(); })),
    h('div', { class: 'tiny muted' }, 'Transitions are centred on the cut and use media handles beyond each clip edge when available.'));
}

// ---------------------------------------------------------------- project settings
const RATIOS = { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1080, 1080], '4:5': [1080, 1350], '4:3': [1440, 1080], '21:9': [2560, 1080], '4K 16:9': [3840, 2160] };
function projectPanel() {
  const st = S.project.settings;
  const setS = (k, v) => { st[k] = v; commit('Project settings'); resize(); bus.emit('settings'); };
  return h('div', {},
    h('div', { class: 'insp-head' }, h('div', { class: 'ih-name' }, S.project.name), h('div', { class: 'muted tiny' }, 'Nothing selected — project settings')),
    section('Format',
      h('div', { class: 'chips' }, Object.entries(RATIOS).map(([k, [w, hh]]) => h('button', { class: 'chip' + (st.width === w && st.height === hh ? ' on' : ''), onclick: () => { st.width = w; st.height = hh; commit('Aspect ' + k); resize(); bus.emit('settings'); } }, k))),
      h('div', { class: 'row' }, h('label', {}, 'Width'), h('input', { type: 'number', class: 'numb wide', value: st.width, onchange: (e) => setS('width', Math.max(16, +e.target.value & ~1)) })),
      h('div', { class: 'row' }, h('label', {}, 'Height'), h('input', { type: 'number', class: 'numb wide', value: st.height, onchange: (e) => setS('height', Math.max(16, +e.target.value & ~1)) })),
      sel('Frame rate', String(st.fps), ['23.976', '24', '25', '29.97', '30', '50', '59.94', '60'], (v) => setS('fps', +v)),
      colorIn('Background', st.bg, (v) => setS('bg', v))),
    section('Timeline', h('div', { class: 'tiny muted' }, `${Object.keys(S.project.media).length} media · ${seq().clips.length} clips · ${seq().tracks.length} tracks · ${Object.keys(S.project.sequences).length} sequence(s)`),
      h('div', { class: 'row btns' }, btn('Add color clip', () => { ops.addSolid('#1b1230'); commit('Add color'); }), btn('Add gradient', () => { ops.addSolid('#7c3aed', S.playhead, 5, 'gradient', '#0b0714'); commit('Add gradient'); }), btn('Add adjustment layer', () => { ops.addSolid('', S.playhead, 5, 'adjust'); commit('Add adjustment layer'); }))),
    section('Keyboard', h('div', { class: 'keys' }, [['Space', 'Play/Pause'], ['J / K / L', 'Reverse·Stop·Forward'], ['← →', '±1 frame (Shift ±1s)'], ['S / Ctrl+B', 'Split'], ['V B Y U', 'Select·Blade·Slip·Slide'], ['N', 'Snapping'], ['R', 'Ripple mode'], ['M', 'Marker'], ['I / O', 'In / Out point'], ['Del / Shift+Del', 'Delete / Ripple'], ['Ctrl+Z / Ctrl+Shift+Z', 'Undo / Redo'], ['Ctrl+D', 'Duplicate'], ['Ctrl+G', 'Group'], ['Ctrl+C / V', 'Copy / Paste'], ['F', 'Freeze frame'], ['1–9', 'Multicam angle'], ['+ / −', 'Zoom timeline'], ['Ctrl+S', 'Save project'], ['Ctrl+E', 'Export']].map(([k, d]) => h('div', { class: 'key' }, h('kbd', {}, k), h('span', {}, d))))),
  );
}
