// Lasteast Cut — application shell: layout, menus, shortcuts, project I/O, autosave
import { S, $, $$, h, bus, seq, commit, undo, redo, resetHistory, toast, modal, promptText, saveFile, pickFiles, newProject, store, deep, uid, selected, snapT, frame, clamp, seqDuration, fps, sleep } from './core.js';
import { initViewer, toggleMixer, dragWin } from './viewer.js';
import { initTimeline, setTool, setZoom, fitZoom, syncToggles, openSeq } from './timeline.js';
import { initInspector } from './inspector.js';
import { initLibrary, importDialog, restoreGenerated } from './library.js';
import { importFiles, importMedia, resetPool, kindOf, missingMedia, relink } from './media.js';
import { toggle, seek, pause, play, E, requestRender, restartIfPlaying } from './engine.js';
import { exportDialog } from './export.js';
import * as ops from './ops.js';
import './ai.js';
import { importLut } from './color.js';

const VERSION = '1.0.0';
S.previewScale = store.get('pscale', 0.5);

// ---------------------------------------------------------------- layout
function layout() {
  const app = $('#app');
  app.innerHTML = '';
  const menubar = h('header', { class: 'menubar' },
    h('div', { class: 'brand' }, h('img', { src: 'img/logo64.png', alt: '' }), h('span', {}, 'Lasteast ', h('b', {}, 'Cut'))),
    h('nav', { class: 'menus' }, ['File', 'Edit', 'Clip', 'View', 'Help'].map((m) => h('button', { class: 'menu-b', onclick: (e) => openMenu(e, m) }, m))),
    h('div', { class: 'proj-name', title: 'Click to rename project', onclick: async () => { const n = await promptText('Project name', S.project.name); if (n) { S.project.name = n; commit('Rename project'); } } }, h('span', { id: 'projName' }, S.project.name), h('span', { id: 'dirty', class: 'dirty' })),
    h('div', { class: 'mb-c' },
      h('button', { class: 'tb', title: 'Undo (Ctrl+Z)', onclick: undo }, h('i', { class: 'ic ic-undo' })),
      h('button', { class: 'tb', title: 'Redo (Ctrl+Shift+Z)', onclick: redo }, h('i', { class: 'ic ic-redo' })),
      h('span', { class: 'sep' }),
      h('button', { class: 'tb', title: 'Play / Pause (Space)', onclick: toggle }, h('i', { class: 'ic ic-play', id: 'mbPlay' }))),
    h('span', { class: 'grow' }),
    h('div', { class: 'ws-tabs' }, ['Edit', 'Color', 'Audio', 'AI'].map((w) => h('button', { class: 'ws' + (store.get('ws', 'Edit') === w ? ' on' : ''), onclick: () => workspace(w) }, w))),
    window.LC_DESKTOP ? null : h('button', { class: 'btn dl-app', title: 'Download Lasteast Cut for Windows, macOS or Linux', onclick: downloadDialog }, h('i', { class: 'ic ic-download' }), h('span', {}, 'Download app')),
    h('button', { class: 'btn ghost', title: 'Save project (Ctrl+S)', onclick: () => saveProject() }, h('i', { class: 'ic ic-save' }), 'Save'),
    h('button', { class: 'btn primary', title: 'Export (Ctrl+E)', onclick: exportDialog }, h('i', { class: 'ic ic-export' }), 'Export'));
  const left = h('aside', { class: 'panel left', id: 'pLeft' });
  const center = h('section', { class: 'panel center', id: 'pCenter' });
  const right = h('aside', { class: 'panel right', id: 'pRight' });
  const bottom = h('section', { class: 'panel bottom', id: 'pBottom' });
  const sp = (id, dir) => h('div', { class: 'split ' + dir, id });
  const top = h('div', { class: 'top-row', id: 'topRow' }, left, sp('spL', 'v'), center, sp('spR', 'v'), right);
  const work = h('main', { class: 'work' }, top, sp('spB', 'h'), bottom);
  app.append(menubar, work, h('div', { id: 'toasts' }), h('div', { class: 'drop-overlay', id: 'dropOv' }, h('div', {}, h('i', { class: 'ic ic-upload big' }), 'Drop to import')));
  initLibrary(left);
  initViewer(center);
  initInspector(right);
  initTimeline(bottom);
  splitters();
  applyLayout();
  bus.on('play-state', (p) => { const i = $('#mbPlay'); if (i) i.className = 'ic ic-' + (p ? 'pause' : 'play'); });
  bus.on('change', () => { $('#projName').textContent = S.project.name; $('#dirty').textContent = S.dirty ? '●' : ''; scheduleAutosave(); });
}
const L = () => store.get('layout', { left: 330, right: 340, bottom: 330, hideL: false, hideR: false, hideB: false, swap: false });
function applyLayout() {
  const l = L();
  const top = $('#topRow');
  top.style.gridTemplateColumns = `${l.hideL ? 0 : l.left}px ${l.hideL ? 0 : 5}px 1fr ${l.hideR ? 0 : 5}px ${l.hideR ? 0 : l.right}px`;
  top.classList.toggle('swap', !!l.swap);
  $('#pLeft').style.display = l.hideL ? 'none' : ''; $('#pRight').style.display = l.hideR ? 'none' : '';
  $('.work').style.gridTemplateRows = `1fr ${l.hideB ? 0 : 5}px ${l.hideB ? 0 : l.bottom}px`;
  $('#pBottom').style.display = l.hideB ? 'none' : '';
  bus.emit('viewer-resize');
}
function splitters() {
  const drag = (id, fn) => $('#' + id).addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const l = L(); const s = { x: e.clientX, y: e.clientY, l: { ...l } };
    document.body.classList.add('resizing');
    const mv = (ev) => { fn(s, ev, l); store.set('layout', l); applyLayout(); };
    const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); document.body.classList.remove('resizing'); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up);
  });
  drag('spL', (s, ev, l) => { const d = ev.clientX - s.x; if (l.swap) l.right = clamp(s.l.right + d, 240, 640); else l.left = clamp(s.l.left + d, 220, 640); });
  drag('spR', (s, ev, l) => { const d = s.x - ev.clientX; if (l.swap) l.left = clamp(s.l.left + d, 220, 640); else l.right = clamp(s.l.right + d, 240, 640); });
  drag('spB', (s, ev, l) => { l.bottom = clamp(s.l.bottom + (s.y - ev.clientY), 140, innerHeight - 220); });
}
function setLayout(patch) { store.set('layout', { ...L(), ...patch }); applyLayout(); }
function workspace(w) {
  store.set('ws', w);
  $$('.ws').forEach((b) => b.classList.toggle('on', b.textContent === w));
  if (w === 'Color') { setLayout({ hideR: false, right: 380, hideL: true }); S.itab = 'color'; bus.emit('select'); }
  else if (w === 'Audio') { setLayout({ hideL: false, hideR: false }); S.itab = 'audio'; bus.emit('select'); S.libTab = 'audio'; bus.emit('lib-tab', 'audio'); setTimeout(() => { if (!$('.mixer')) toggleMixer(); }, 50); }
  else if (w === 'AI') { setLayout({ hideL: false, left: 360 }); bus.emit('lib-tab', 'ai'); }
  else { setLayout({ hideL: false, hideR: false, hideB: false, left: 330, right: 340 }); S.itab = null; bus.emit('select'); bus.emit('lib-tab', 'media'); }
}

// ---------------------------------------------------------------- menus
function openMenu(e, name) {
  const r = e.currentTarget.getBoundingClientRect();
  const ev = { clientX: r.left, clientY: r.bottom + 2 };
  const l = L();
  const items = {
    File: [
      ['New project', newProj, false, 'Ctrl+Alt+N'], ['Open project (.lcut)…', openProjectFile, false, 'Ctrl+O'], ['Recent projects…', recentDialog],
      '-', ['Save', () => saveProject(), false, 'Ctrl+S'], ['Save as file (.lcut)…', () => saveProject(true)],
      '-', ['Import media…', importDialog, false, 'Ctrl+I'], ['Relink offline media…', async () => relink(await pickFiles('*/*', true))], ['Import LUT (.cube)…', async () => { const f = await pickFiles('.cube', false); if (f[0]) importLut(f[0]).catch((er) => toast(er.message, 'err')); }], ['Import subtitles (SRT/VTT)…', async () => { const f = await pickFiles('.srt,.vtt', false); if (f[0]) bus.emit('import-srt', f[0]); }],
      '-', ['Export video…', exportDialog, false, 'Ctrl+E'], ['Export subtitles (SRT)', () => bus.emit('export-srt')], ['Project settings', () => { S.sel.clear(); bus.emit('select'); }],
    ],
    Edit: [
      ['Undo', undo, false, 'Ctrl+Z'], ['Redo', redo, false, 'Ctrl+Shift+Z'], '-',
      ['Cut', () => { copySel(); ops.deleteSel(false); }, false, 'Ctrl+X'], ['Copy', copySel, false, 'Ctrl+C'], ['Paste at playhead', paste, false, 'Ctrl+V'], ['Duplicate', ops.duplicateSel, false, 'Ctrl+D'], '-',
      ['Select all', () => { S.sel = new Set(seq().clips.map((c) => c.id)); bus.emit('select'); }, false, 'Ctrl+A'], ['Deselect', () => { S.sel.clear(); bus.emit('select'); }, false, 'Esc'], '-',
      ['Ripple editing', () => { S.ripple = !S.ripple; syncToggles(); }, S.ripple, 'R'], ['Magnetic snapping', () => { S.snapping = !S.snapping; syncToggles(); }, S.snapping, 'N'], ['Linked selection (A/V)', () => { S.linkAV = !S.linkAV; }, S.linkAV],
    ],
    Clip: [
      ['Split at playhead', () => ops.splitAt(), false, 'S'], ['Split all tracks', () => ops.splitAt(S.playhead, true), false, 'Shift+S'], ['Delete', () => ops.deleteSel(false), false, 'Del'], ['Ripple delete', () => ops.deleteSel(true), false, 'Shift+Del'], '-',
      ['Speed…', async () => { const c = selected()[0]; if (!c) return; const v = await promptText('Speed multiplier', String(c.speed)); if (+v > 0) { selected().forEach((x) => { ops.setSpeed(x, +v); ops.overwriteRange(x); }); commit('Speed'); } }],
      ['Reverse', () => { selected().forEach((c) => (c.reverse = !c.reverse)); commit('Reverse'); }], ['Freeze frame', () => ops.freezeFrame(), false, 'F'], ['Detach audio', () => ops.detachAudio()], '-',
      ['Group', ops.groupSel, false, 'Ctrl+G'], ['Ungroup', ops.ungroupSel, false, 'Ctrl+Shift+G'], ['Lock / unlock', () => { const c = selected()[0]; if (c) { selected().forEach((x) => (x.locked = !c.locked)); commit('Lock'); } }, false, 'Ctrl+L'],
      ['Nest into sequence', ops.nestSel], ['Create multicam from selected media/clips', () => { const ids = selected().filter((c) => c.type === 'video').map((c) => c.mediaId); const lib = ids.length ? ids : []; if (lib.length < 2) return toast('Select 2+ video clips on the timeline', 'warn'); ops.makeMulticam(lib, true); }],
      '-', ['Add text', () => { const c = ops.addText({}); S.sel = new Set([c.id]); commit('Add text'); bus.emit('select'); }, false, 'T'], ['Add color clip', () => { ops.addSolid(); commit('Add color'); }], ['Add adjustment layer', () => { ops.addSolid('', S.playhead, 5, 'adjust'); commit('Adjustment layer'); }], ['Add marker', () => { ops.addMarker(); commit('Marker'); }, false, 'M'],
    ],
    View: [
      ['Media panel', () => setLayout({ hideL: !l.hideL }), !l.hideL], ['Inspector panel', () => setLayout({ hideR: !l.hideR }), !l.hideR], ['Timeline', () => setLayout({ hideB: !l.hideB }), !l.hideB],
      ['Swap side panels', () => setLayout({ swap: !l.swap }), l.swap], ['Audio mixer', toggleMixer], ['Reset layout', () => { store.set('layout', null); applyLayout(); }], '-',
      ['Zoom timeline in', () => setZoom(S.zoom * 1.4), false, '+'], ['Zoom timeline out', () => setZoom(S.zoom / 1.4), false, '−'], ['Zoom to fit', fitZoom, false, 'Shift+Z'], '-',
      ['Preview: full resolution', () => setPreview(1), S.previewScale === 1], ['Preview: 1/2', () => setPreview(0.5), S.previewScale === 0.5], ['Preview: 1/4', () => setPreview(0.25), S.previewScale === 0.25],
      ['Use proxies', () => { S.useProxies = !S.useProxies; bus.emit('sources'); bus.emit('render'); }, S.useProxies],
    ],
    Help: [['Keyboard shortcuts', () => { S.sel.clear(); bus.emit('select'); }], ['AI Studio settings', () => import('./ai.js').then((m) => m.settings())], ['Download desktop app…', downloadDialog], ['About Lasteast Cut', about]],
  }[name];
  import('./timeline.js').then(({ menu }) => menu(ev, items));
}
function setPreview(v) { S.previewScale = v; store.set('pscale', v); import('./engine.js').then((m) => { m.resize(); requestRender(); }); }
function about() {
  modal('About', h('div', { class: 'about' }, h('img', { src: 'img/logo.png', width: 96 }), h('h3', {}, 'Lasteast Cut ' + VERSION), h('p', {}, 'Professional AI-powered video & audio editor by Lasteast.'),
    h('p', { class: 'tiny muted' }, 'Engine: WebGL2 compositor · Web Audio · WebCodecs (mediabunny) · MediaPipe on-device ML.'),
    h('p', { class: 'tiny muted' }, 'Runtime: ' + (window.LC_DESKTOP ? 'Desktop (Electron)' : window.claude ? 'Claude artifact' : 'Web')),
    h('p', {}, h('a', { href: 'https://github.com/lasteast-collab/cut', target: '_blank' }, 'github.com/lasteast-collab/cut'))));
}

// ---------------------------------------------------------------- desktop downloads
const REPO = 'lasteast-collab/cut';
const OSES = [
  { id: 'win', name: 'Windows', meta: 'Windows 10 / 11 · 64-bit', files: [['Lasteast-Cut-Setup.exe', 'Installer (.exe)', 'recommended'], ['Lasteast-Cut-Portable.exe', 'Portable (.exe)', 'no install']], note: 'If SmartScreen warns you, click More info › Run anyway.' },
  { id: 'mac', name: 'macOS', meta: 'macOS 12+ · Apple silicon & Intel', files: [['Lasteast-Cut-mac.dmg', 'Disk image (.dmg)', 'universal'], ['Lasteast-Cut-mac.zip', 'App archive (.zip)', '']], note: 'First launch: right-click the app in Applications › Open.' },
  { id: 'linux', name: 'Linux', meta: 'x64 · Ubuntu, Debian, Fedora, Arch', files: [['Lasteast-Cut-linux.AppImage', 'AppImage', 'any distro'], ['Lasteast-Cut-linux.deb', 'Debian / Ubuntu (.deb)', '']], note: 'AppImage: chmod +x, then run it.' },
];
function detectOS() { const ua = navigator.userAgent, p = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase(); return /win/.test(p) || /Windows/.test(ua) ? 'win' : /mac/.test(p) || /Mac OS/.test(ua) ? 'mac' : /linux|x11|cros/.test(p) || /Linux/.test(ua) ? 'linux' : 'win'; }
export async function downloadDialog() {
  const me = detectOS();
  const base = `https://github.com/${REPO}/releases/latest/download/`;
  const info = h('div', { class: 'tiny muted dl-status' }, 'Checking the latest release…');
  const cards = OSES.map((o) => h('div', { class: 'dl-os' + (o.id === me ? ' me' : '') },
    o.id === me ? h('span', { class: 'dl-me' }, 'Your system') : null,
    h('div', { class: 'dl-name' }, o.name), h('div', { class: 'tiny muted' }, o.meta),
    h('div', { class: 'dl-links' }, o.files.map(([f, label, tag], i) => h('a', { class: 'dl-link' + (i === 0 ? ' main' : ''), href: base + f, target: '_blank', rel: 'noopener', 'data-asset': f }, h('i', { class: 'ic ic-download' }), h('span', { class: 'grow' }, label), h('span', { class: 'tiny dl-tag' }, tag)))),
    h('div', { class: 'tiny muted' }, o.note)));
  const body = h('div', { class: 'dl-dialog' },
    h('div', { class: 'dl-hero' }, h('img', { src: 'img/logo.png' }), h('div', {}, h('h3', {}, 'Lasteast Cut for desktop'), h('p', { class: 'muted' }, 'The same editor as a native app — works offline, opens .lcut projects and saves exports straight to disk.'))),
    h('div', { class: 'dl-grid' }, cards), info);
  modal('Download Lasteast Cut', body, [{ label: 'All downloads & install notes', value: 'page' }, { label: 'Close', primary: true }], { wide: true }).then((v) => { if (v === 'page') window.open('./#download', '_blank'); });
  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
    if (!r.ok) throw new Error(r.status);
    const rel = await r.json();
    const by = new Map(rel.assets.map((a) => [a.name, a]));
    body.querySelectorAll('[data-asset]').forEach((a) => { const as = by.get(a.dataset.asset); if (as) a.querySelector('.dl-tag').textContent = [a.querySelector('.dl-tag').textContent, (as.size / 1048576).toFixed(0) + ' MB'].filter(Boolean).join(' · '); else a.classList.add('off'); });
    info.innerHTML = '';
    info.append(`Latest: ${rel.name || rel.tag_name} · ${new Date(rel.published_at).toLocaleDateString()} · `, h('a', { href: rel.html_url, target: '_blank' }, 'release notes'));
  } catch { info.textContent = 'Downloads come from GitHub Releases (github.com/' + REPO + ').'; }
}

// ---------------------------------------------------------------- clipboard
let clip = null;
function copySel() { const s = selected(); if (!s.length) return; const t0 = Math.min(...s.map((c) => c.start)); clip = s.map((c) => ({ ...deep(c), start: c.start - t0 })); toast(`Copied ${s.length} clip(s)`, 'info', 1200); }
function paste() {
  if (!clip) return;
  S.sel.clear();
  for (const c of clip) {
    const d = deep(c); d.id = uid('clp'); d.start = snapT(S.playhead + c.start);
    if (!seq().tracks.some((t) => t.id === d.trackId)) d.trackId = ops.findTrack(ops.kindForClip(d.type)).id;
    seq().clips.push(d); ops.overwriteRange(d); S.sel.add(d.id);
  }
  commit('Paste');
}

// ---------------------------------------------------------------- shortcuts
function keys(e) {
  const tag = e.target.tagName;
  if ((tag === 'INPUT' && !['range', 'checkbox', 'color'].includes(e.target.type)) || tag === 'TEXTAREA' || tag === 'SELECT' || e.target.isContentEditable) return;
  const mod = e.ctrlKey || e.metaKey, k = e.key;
  const go = (fn) => { e.preventDefault(); fn(); };
  if (mod) {
    switch (k.toLowerCase()) {
      case 'z': return go(e.shiftKey ? redo : undo);
      case 'y': return go(redo);
      case 's': return go(() => saveProject());
      case 'e': return go(exportDialog);
      case 'o': return go(openProjectFile);
      case 'i': return go(importDialog);
      case 'd': return go(ops.duplicateSel);
      case 'c': return go(copySel);
      case 'x': return go(() => { copySel(); ops.deleteSel(false); });
      case 'v': return go(paste);
      case 'a': return go(() => { S.sel = new Set(seq().clips.map((c) => c.id)); bus.emit('select'); });
      case 'b': return go(() => ops.splitAt());
      case 'g': return go(e.shiftKey ? ops.ungroupSel : ops.groupSel);
      case 'l': return go(() => { const c = selected()[0]; if (c) { selected().forEach((x) => (x.locked = !c.locked)); commit('Lock'); } });
      case 'n': if (e.altKey) return go(newProj); return;
    }
    return;
  }
  switch (k) {
    case ' ': return go(toggle);
    case 'ArrowLeft': return go(() => seek(S.playhead - (e.shiftKey ? 1 : frame())));
    case 'ArrowRight': return go(() => seek(S.playhead + (e.shiftKey ? 1 : frame())));
    case 'ArrowUp': return go(() => { const pts = editPoints().filter((t) => t < S.playhead - 1e-4); if (pts.length) seek(pts.at(-1)); });
    case 'ArrowDown': return go(() => { const pt = editPoints().find((t) => t > S.playhead + 1e-4); if (pt != null) seek(pt); });
    case 'Home': return go(() => seek(0));
    case 'End': return go(() => seek(seqDuration()));
    case 'Delete': case 'Backspace': return go(() => ops.deleteSel(e.shiftKey));
    case 'Escape': S.sel.clear(); S.inspect = null; bus.emit('select'); return;
    case 'j': case 'J': return go(() => { pause(); seek(Math.max(0, S.playhead - 1)); });
    case 'k': case 'K': return go(pause);
    case 'l': case 'L': return go(play);
    case 'i': case 'I': S.inPoint = S.playhead; bus.emit('playhead'); return;
    case 'o': case 'O': S.outPoint = S.playhead; bus.emit('playhead'); return;
    case 's': return go(() => ops.splitAt());
    case 'S': return go(() => ops.splitAt(S.playhead, true));
    case 'v': case 'V': return setTool('select');
    case 'b': case 'B': return setTool('blade');
    case 'y': case 'Y': return setTool('slip');
    case 'u': case 'U': return setTool('slide');
    case 'n': case 'N': S.snapping = !S.snapping; syncToggles(); toast('Snapping ' + (S.snapping ? 'on' : 'off'), 'info', 900); return;
    case 'r': case 'R': S.ripple = !S.ripple; syncToggles(); toast('Ripple ' + (S.ripple ? 'on' : 'off'), 'info', 900); return;
    case 'm': case 'M': ops.addMarker(); commit('Marker'); return;
    case 'f': case 'F': return go(() => ops.freezeFrame());
    case 't': case 'T': { const c = ops.addText({}); S.sel = new Set([c.id]); commit('Add text'); bus.emit('select'); return; }
    case '+': case '=': return setZoom(S.zoom * 1.4);
    case '-': case '_': return setZoom(S.zoom / 1.4);
    case 'Z': return fitZoom();
  }
  if (/^[1-9]$/.test(k)) { ops.cutToAngle(+k - 1); }
}
const editPoints = () => [...new Set([0, ...seq().clips.flatMap((c) => [c.start, c.start + c.dur]), ...seq().markers.map((m) => m.t)])].sort((a, b) => a - b);

// ---------------------------------------------------------------- project I/O (IndexedDB library + .lcut files)
const DB = 'lasteast-cut';
function idb() {
  return new Promise((res, rej) => {
    try {
      const r = indexedDB.open(DB, 2);
      r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('projects')) d.createObjectStore('projects'); if (!d.objectStoreNames.contains('files')) d.createObjectStore('files'); };
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    } catch (e) { rej(e); }
  });
}
const tx = async (store, mode, fn) => { const d = await idb(); return new Promise((res, rej) => { const t = d.transaction(store, mode); const s = t.objectStore(store); const r = fn(s); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); };
function serialize() {
  const luts = {}; for (const [id, txt] of S.rt.lutText || []) luts[id] = txt;
  return { app: 'Lasteast Cut', version: VERSION, saved: new Date().toISOString(), project: S.project, luts };
}
export async function saveProject(asFile = false) {
  const data = serialize();
  if (asFile) { await saveFile((S.project.name || 'project') + '.lcut', JSON.stringify(data), 'application/json'); S.dirty = false; bus.emit('change'); return; }
  try {
    await tx('projects', 'readwrite', (s) => s.put({ ...data, thumb: S.thumb || null }, S.project.id));
    for (const [id, f] of S.rt.files) if (f && f.size && (id.startsWith('med_') || id.startsWith('font:'))) await tx('files', 'readwrite', (s) => s.put(f, S.project.id + '|' + id));
    S.dirty = false; bus.emit('change');
    toast('Project saved in this browser · File › Save as file for a portable .lcut', 'ok', 2600);
  } catch (e) { toast('Browser storage unavailable — saving as file instead', 'warn'); await saveFile((S.project.name || 'project') + '.lcut', JSON.stringify(data), 'application/json'); }
}
let asT = 0;
function scheduleAutosave() { clearTimeout(asT); asT = setTimeout(async () => { if (!S.dirty || !Object.keys(S.project.media).length) return; try { await tx('projects', 'readwrite', (s) => s.put({ ...serialize(), autosave: true }, S.project.id)); } catch {} }, 8000); }
async function loadData(data, files = null) {
  pause();
  resetPool();
  const p = data.project;
  if (!p?.sequences) throw new Error('Not a Lasteast Cut project');
  for (const k of Object.keys(S.rt)) S.rt[k] = new Map();
  S.project = p; S.seqId = p.root; S.sel.clear(); S.playhead = 0; S.inPoint = S.outPoint = null;
  for (const [id, txt] of Object.entries(data.luts || {})) { try { const { parseCube } = await import('./color.js'); S.rt.luts.set(id, parseCube(txt, p.luts[id]?.name || id)); S.rt.lutText = S.rt.lutText || new Map(); S.rt.lutText.set(id, txt); } catch {} }
  for (const m of Object.values(p.media)) if (m.generated) await restoreGenerated(m).catch(() => {});
  if (files) for (const m of Object.values(p.media)) { const f = files.get(m.id); if (f) { try { await importMedia(f, m.type === 'imgseq' ? 'image' : m.type, m.id); } catch (e) { console.warn(e); } } }
  for (const fn of p.fonts || []) { const f = files?.get('font:' + fn); if (f) { try { const ff = new FontFace(fn, await f.arrayBuffer()); await ff.load(); document.fonts.add(ff); } catch {} } }
  resetHistory();
  S.dirty = false;
  bus.emit('project'); bus.emit('settings'); bus.emit('media'); bus.emit('sequences'); bus.emit('change');
  import('./engine.js').then((m) => m.resize());
  const miss = missingMedia();
  if (miss.length) toast(`${miss.length} media file(s) offline — use Media › Relink to reconnect them`, 'warn', 8000);
  setTimeout(fitZoom, 50);
}
async function openProjectFile() { const f = await pickFiles('.lcut,application/json', false); if (f[0]) bus.emit('open-project', f[0]); }
bus.on('open-project', async (f) => { try { await loadData(JSON.parse(await f.text())); toast('Opened ' + f.name, 'ok'); } catch (e) { toast('Could not open project: ' + e.message, 'err'); } });
bus.on('import-lut', (f) => importLut(f).catch((e) => toast(e.message, 'err')));
async function listProjects() { try { const d = await idb(); return await new Promise((res) => { const out = []; const t = d.transaction('projects').objectStore('projects').openCursor(); t.onsuccess = () => { const c = t.result; if (c) { out.push({ id: c.key, name: c.value.project.name, saved: c.value.saved, n: Object.keys(c.value.project.media).length }); c.continue(); } else res(out.sort((a, b) => b.saved.localeCompare(a.saved))); }; t.onerror = () => res([]); }); } catch { return []; } }
async function openStored(id) {
  const data = await tx('projects', 'readonly', (s) => s.get(id));
  const files = new Map();
  const d = await idb();
  await new Promise((res) => { const c = d.transaction('files').objectStore('files').openCursor(); c.onsuccess = () => { const r = c.result; if (r) { const [pid, mid] = String(r.key).split('|'); if (pid === id) files.set(mid, r.value); r.continue(); } else res(); }; c.onerror = res; });
  await loadData(data, files);
}
async function recentDialog() {
  const list = await listProjects();
  const body = h('div', { class: 'recent' }, list.length ? list.map((p) => h('div', { class: 'rec-row' }, h('div', {}, h('b', {}, p.name), h('div', { class: 'tiny muted' }, new Date(p.saved).toLocaleString() + ` · ${p.n} media`)), h('span', { class: 'grow' }),
    h('button', { class: 'btn sm primary', onclick: async () => { document.querySelector('.modal-wrap')?.remove(); await openStored(p.id); toast('Opened ' + p.name, 'ok'); } }, 'Open'),
    h('button', { class: 'btn sm', onclick: async (e) => { await tx('projects', 'readwrite', (s) => s.delete(p.id)); e.target.closest('.rec-row').remove(); } }, 'Delete'))) : h('div', { class: 'empty' }, 'No projects saved in this browser yet.'));
  modal('Recent projects', body, [{ label: 'Close' }], { wide: true });
}
async function newProj() {
  if (S.dirty && (await modal('New project', 'Discard unsaved changes in the current project?', [{ label: 'Cancel', value: null }, { label: 'Discard', primary: true, value: 'ok' }])) !== 'ok') return;
  await loadData({ project: newProject() });
}

// ---------------------------------------------------------------- welcome
async function welcome() {
  const list = await listProjects();
  const pick = (w, hh, label) => h('button', { class: 'fmt-card', onclick: () => { S.project.settings.width = w; S.project.settings.height = hh; bus.emit('settings'); import('./engine.js').then((m) => m.resize()); document.querySelector('.modal-wrap')?.remove(); importDialog(); } }, h('div', { class: 'fmt-shape', style: { aspectRatio: `${w}/${hh}` } }), h('b', {}, label), h('span', { class: 'tiny muted' }, `${w}×${hh}`));
  const body = h('div', { class: 'welcome' },
    h('div', { class: 'wl-hero' }, h('img', { src: 'img/logo.png' }), h('div', {}, h('h2', {}, 'Lasteast Cut'), h('p', { class: 'muted' }, 'Professional AI-powered video & audio editing'))),
    h('div', { class: 'wl-sec' }, 'Start a new project'),
    h('div', { class: 'fmt-row' }, pick(1920, 1080, 'YouTube 16:9'), pick(1080, 1920, 'Reels / TikTok 9:16'), pick(1080, 1080, 'Square 1:1'), pick(1080, 1350, 'Portrait 4:5'), pick(3840, 2160, '4K UHD')),
    list.length ? [h('div', { class: 'wl-sec' }, 'Recent'), h('div', { class: 'recent' }, list.slice(0, 4).map((p) => h('div', { class: 'rec-row' }, h('b', {}, p.name), h('span', { class: 'tiny muted' }, new Date(p.saved).toLocaleString()), h('span', { class: 'grow' }), h('button', { class: 'btn sm primary', onclick: async () => { document.querySelector('.modal-wrap')?.remove(); await openStored(p.id); } }, 'Open'))))] : null,
    h('div', { class: 'wl-foot' }, h('button', { class: 'btn', onclick: () => { document.querySelector('.modal-wrap')?.remove(); demoProject(); } }, '✦ Open demo project'), h('button', { class: 'btn', onclick: () => { document.querySelector('.modal-wrap')?.remove(); openProjectFile(); } }, 'Open .lcut file…'), h('span', { class: 'grow' }), window.LC_DESKTOP ? null : h('button', { class: 'btn', onclick: () => { document.querySelector('.modal-wrap')?.remove(); downloadDialog(); } }, h('i', { class: 'ic ic-download' }), 'Download desktop app')));
  modal('Welcome', body, [{ label: 'Skip' }], { wide: true });
}
async function demoProject() {
  const { TEMPLATES, synthSfx } = await import('./library.js');
  await TEMPLATES['Lasteast logo intro'].build(0);
  await TEMPLATES['YouTube intro'].build(4);
  const m = await synthSfx('Lo-fi beat 90 BPM');
  const c = ops.addMediaToTimeline(m, 0, null, false); c.props.volume = 0.5; c.props.fadeOut = 1.5; c.dur = 9;
  const t2 = seq().clips.filter((x) => x.type === 'gradient');
  if (t2[1]) t2[1].trans = { type: 'whip', dur: 0.8, dir: 0, intensity: 1 };
  S.project.name = 'Demo — Lasteast intro';
  commit('Demo project'); bus.emit('media');
  setTimeout(fitZoom, 50); seek(1.6);
}

// ---------------------------------------------------------------- global drag & drop of files
function globalDrop() {
  let depth = 0;
  addEventListener('dragenter', (e) => { if ([...e.dataTransfer.types].includes('Files')) { depth++; $('#dropOv').classList.add('on'); } });
  addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('#dropOv').classList.remove('on'); });
  addEventListener('dragover', (e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); });
  addEventListener('drop', async (e) => {
    depth = 0; $('#dropOv').classList.remove('on');
    if (e.defaultPrevented || !e.dataTransfer.files.length) return;
    e.preventDefault();
    await importFiles([...e.dataTransfer.files]);
  });
}

// ---------------------------------------------------------------- boot
async function boot() {
  try {
    layout();
  } catch (e) {
    $('#app').innerHTML = `<div class="fatal"><h2>Lasteast Cut could not start</h2><p>${e.message}</p><p>WebGL2 and a modern Chromium/Firefox/Safari 17+ are required.</p></div>`;
    throw e;
  }
  addEventListener('keydown', keys);
  globalDrop();
  resetHistory();
  bus.emit('settings');
  requestRender();
  addEventListener('beforeunload', (e) => { if (S.dirty) { e.preventDefault(); e.returnValue = ''; } });
  if (!('VideoEncoder' in window)) toast('This browser lacks WebCodecs: editing works, but export needs Chrome/Edge 113+ or the desktop app', 'warn', 9000);
  if (!store.get('noWelcome', false) && !location.hash.includes('nowelcome')) welcome();
  window.LC = { S, bus, ops, seek, commit, importFiles };
  // used by the desktop shell's close prompt
  window.LC_isDirty = () => !!S.dirty;
  window.LC_save = async () => { await saveProject(); return !S.dirty; };
}
boot();
