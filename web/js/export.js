// Lasteast Cut — export: WebCodecs encode (MP4 H.264/HEVC/AV1 + AAC, WebM VP9 + Opus), WAV, stills
import { S, h, bus, seq, modal, toast, saveFile, fmtTC, seqDuration, store, clamp } from './core.js';
import { Renderer } from './gl.js';
import { E, prepare, drawFrame } from './engine.js';
import { mixdown, wavBlob } from './audio.js';
import { mb } from './media.js';

const FORMATS = {
  mp4: { label: 'MP4 · H.264 + AAC (most compatible)', ext: 'mp4', v: ['avc', 'hevc', 'av1', 'vp9'], a: ['aac', 'opus'], mime: 'video/mp4' },
  mp4hevc: { label: 'MP4 · H.265/HEVC + AAC', ext: 'mp4', v: ['hevc', 'avc'], a: ['aac', 'opus'], mime: 'video/mp4' },
  mp4av1: { label: 'MP4 · AV1 + Opus', ext: 'mp4', v: ['av1', 'avc'], a: ['opus', 'aac'], mime: 'video/mp4' },
  webm: { label: 'WebM · VP9 + Opus', ext: 'webm', v: ['vp9', 'vp8', 'av1'], a: ['opus', 'vorbis'], mime: 'video/webm' },
  mov: { label: 'MOV · H.264 + AAC', ext: 'mov', v: ['avc', 'hevc'], a: ['aac', 'pcm-s16'], mime: 'video/quicktime' },
  wav: { label: 'Audio · WAV 48 kHz 16-bit', ext: 'wav', audioOnly: true },
  m4a: { label: 'Audio · M4A (AAC)', ext: 'm4a', audioOnly: true, a: ['aac', 'opus'], mime: 'audio/mp4' },
  png: { label: 'Still · PNG of current frame', ext: 'png', still: true },
};
const RES = { project: 'Project', 2160: '2160p (4K)', 1440: '1440p', 1080: '1080p', 720: '720p', 480: '480p' };
const QUAL = { high: ['High', 1], max: ['Maximum', 2], medium: ['Medium', 0.55], low: ['Small file', 0.3] };

export async function exportDialog() {
  if (!seqDuration()) return toast('Timeline is empty — add some media first', 'warn');
  const st = S.project.settings;
  const prefs = store.get('export', { fmt: 'mp4', res: 'project', q: 'high', range: 'all', fill: false });
  const name = h('input', { class: 'inp', value: (S.project.name || 'Lasteast Cut').replace(/[^\w\-. ]+/g, '') });
  const fmt = h('select', { class: 'inp' }, Object.entries(FORMATS).map(([k, f]) => h('option', { value: k, selected: k === prefs.fmt }, f.label)));
  const res = h('select', { class: 'inp' }, Object.entries(RES).map(([k, l]) => h('option', { value: k, selected: k === prefs.res }, l + (k === 'project' ? ` (${st.width}×${st.height})` : ''))));
  const q = h('select', { class: 'inp' }, Object.entries(QUAL).map(([k, [l]]) => h('option', { value: k, selected: k === prefs.q }, l)));
  const fpsSel = h('select', { class: 'inp' }, ['project', '24', '25', '30', '50', '60'].map((v) => h('option', { value: v }, v === 'project' ? `Project (${st.fps})` : v)));
  const seqSel = h('select', { class: 'inp' }, Object.values(S.project.sequences).map((sq) => h('option', { value: sq.id, selected: sq.id === S.seqId }, sq.name)));
  const range = h('select', { class: 'inp' }, h('option', { value: 'all' }, 'Entire sequence'), h('option', { value: 'io', disabled: S.inPoint == null && S.outPoint == null }, `In/Out (${fmtTC(S.inPoint ?? 0, st.fps)} – ${fmtTC(S.outPoint ?? seqDuration(), st.fps)})`));
  const aspect = h('select', { class: 'inp' }, ['project', '16:9', '9:16', '1:1', '4:5'].map((v) => h('option', { value: v }, v === 'project' ? 'Project aspect' : v)));
  const fill = h('input', { type: 'checkbox', checked: prefs.fill });
  const support = h('div', { class: 'tiny muted' }, 'Checking encoder support…');
  const v = await modal('Export', h('div', { class: 'form two' },
    h('label', {}, 'File name', name), h('label', {}, 'Format', fmt), h('label', {}, 'Sequence', seqSel), h('label', {}, 'Range', range),
    h('label', {}, 'Resolution', res), h('label', {}, 'Aspect', aspect), h('label', {}, 'Frame rate', fpsSel), h('label', {}, 'Quality', q),
    h('label', { class: 'chk span2' }, fill, 'Fill frame (crop-to-fill when the export aspect differs)'),
    h('div', { class: 'span2' }, support)), [{ label: 'Cancel', value: null }, { label: 'Export', primary: true, value: 'ok' }], { wide: true });
  if (!('VideoEncoder' in window)) support.textContent = 'This browser lacks WebCodecs — use Chrome/Edge 113+, or the desktop app.';
  if (v !== 'ok') return;
  store.set('export', { fmt: fmt.value, res: res.value, q: q.value, range: range.value, fill: fill.checked });
  const sq = S.project.sequences[seqSel.value];
  let [W, H] = [st.width, st.height];
  if (aspect.value !== 'project') { const [a, b] = aspect.value.split(':').map(Number); if (a / b > W / H) H = Math.round(W * b / a); else W = Math.round(H * a / b); }
  if (res.value !== 'project') { const r = +res.value; const short = Math.min(W, H); const s = r / short; W = Math.round(W * s); H = Math.round(H * s); }
  W -= W % 2; H -= H % 2;
  const fps = fpsSel.value === 'project' ? st.fps : +fpsSel.value;
  const dur = seqDuration(sq);
  const t0 = range.value === 'io' ? S.inPoint ?? 0 : 0, t1 = range.value === 'io' ? S.outPoint ?? dur : dur;
  await runExport({ name: name.value || 'export', fmtKey: fmt.value, W, H, fps, t0, t1, sq, quality: QUAL[q.value][1], fill: fill.checked || aspect.value !== 'project' });
}

let cancelFlag = false;
export async function runExport(o) {
  const F = FORMATS[o.fmtKey];
  const wasPlaying = E.playing;
  if (wasPlaying) (await import('./engine.js')).pause();
  cancelFlag = false;
  const bar = h('div', { class: 'pbar big' }, h('div'));
  const txt = h('div', { class: 'muted' }, 'Preparing…');
  const prevCv = h('canvas', { class: 'exp-prev' });
  const dlg = modal('Exporting ' + o.name + '.' + F.ext, h('div', {}, prevCv, bar, txt), [{ label: 'Cancel', value: 'cancel' }], { sticky: true });
  dlg.then((v) => { if (v === 'cancel' || v === null) cancelFlag = true; });
  const closeDlg = () => document.querySelectorAll('.modal-wrap').forEach((m) => { if (m.textContent.includes('Exporting ' + o.name)) m.remove(); });
  const setP = (p, msg) => { bar.firstChild.style.width = (p * 100).toFixed(1) + '%'; txt.textContent = msg; };
  try {
    if (F.still) {
      const blob = await stillPNG(o);
      closeDlg(); await saveFile(o.name + '.png', blob, 'image/png'); return;
    }
    setP(0, 'Mixing audio…');
    const audio = await mixdown(o.t0, o.t1, 48000, o.sq);
    if (cancelFlag) throw new Error('cancelled');
    if (F.ext === 'wav') { closeDlg(); await saveFile(o.name + '.wav', wavBlob(audio), 'audio/wav'); return; }
    const M = await mb();
    const format = F.ext === 'webm' ? new M.WebMOutputFormat() : F.ext === 'mov' ? new M.MovOutputFormat({ fastStart: 'in-memory' }) : new M.Mp4OutputFormat({ fastStart: 'in-memory' });
    const output = new M.Output({ format, target: new M.BufferTarget() });
    let vs = null, vcodec = null;
    const canvas = document.createElement('canvas');
    canvas.width = o.W; canvas.height = o.H;
    const R = new Renderer(canvas);
    const ctx = { R, W: o.W, H: o.H, k: o.W / S.project.settings.width, pref: 'x:', export: true, tmp: [], seq: o.sq, forceCover: o.fill };
    if (!F.audioOnly) {
      const pixels = o.W * o.H;
      const br = Math.round(clamp(pixels * o.fps * 0.12 * o.quality, 1.5e6, 120e6));
      vcodec = await M.getFirstEncodableVideoCodec(F.v, { width: o.W, height: o.H, bitrate: br });
      if (!vcodec) throw new Error(`No ${F.v.join('/')} encoder available at ${o.W}×${o.H} in this browser. Try WebM, a lower resolution, or the desktop app.`);
      vs = new M.CanvasSource(canvas, { codec: vcodec, bitrate: br, keyFrameInterval: 2 });
      output.addVideoTrack(vs, { frameRate: o.fps });
    }
    const acodec = await M.getFirstEncodableAudioCodec(F.a || ['aac', 'opus'], { numberOfChannels: 2, sampleRate: 48000 });
    let as = null;
    if (acodec) { as = new M.AudioBufferSource({ codec: acodec, bitrate: 192000 }); output.addAudioTrack(as); }
    else if (F.audioOnly) throw new Error('No AAC/Opus audio encoder available — export WAV instead');
    await output.start();
    if (as) { await as.add(audio); as.close(); }
    const n = Math.max(1, Math.round((o.t1 - o.t0) * o.fps));
    const start = performance.now();
    const pg = prevCv.getContext('2d'); prevCv.width = 320; prevCv.height = Math.round((320 * o.H) / o.W);
    if (vs) {
      for (let i = 0; i < n; i++) {
        if (cancelFlag) throw new Error('cancelled');
        const t = o.t0 + i / o.fps;
        await prepare(t, true, ctx);
        drawFrame(t, ctx);
        await vs.add(i / o.fps, 1 / o.fps);
        if (i % 6 === 0) {
          pg.drawImage(canvas, 0, 0, prevCv.width, prevCv.height);
          const el = (performance.now() - start) / 1000, eta = (el / (i + 1)) * (n - i - 1);
          setP((i + 1) / n, `Frame ${i + 1}/${n} · ${vcodec.toUpperCase()} ${o.W}×${o.H}@${o.fps} · ${(((i + 1) / el) || 0).toFixed(1)} fps · ETA ${Math.ceil(eta)}s`);
        }
      }
      vs.close();
    }
    setP(1, 'Finalizing…');
    await output.finalize();
    const blob = new Blob([output.target.buffer], { type: F.mime });
    closeDlg();
    const { dropPrefix } = await import('./media.js');
    dropPrefix('x:');
    R.gl.getExtension('WEBGL_lose_context')?.loseContext();
    toast(`Export complete · ${(blob.size / 1048576).toFixed(1)} MB · ${vcodec || ''} ${acodec || ''}`, 'ok', 6000);
    await saveFile(`${o.name}.${F.ext}`, blob, F.mime);
  } catch (e) {
    closeDlg();
    if (e.message !== 'cancelled') { console.error(e); toast('Export failed: ' + e.message, 'err', 10000); } else toast('Export cancelled');
  }
}
async function stillPNG(o) {
  const canvas = document.createElement('canvas'); canvas.width = o.W; canvas.height = o.H;
  const R = new Renderer(canvas);
  const ctx = { R, W: o.W, H: o.H, k: o.W / S.project.settings.width, pref: 'x:', export: true, tmp: [], seq: o.sq, forceCover: o.fill };
  await prepare(S.playhead, true, ctx);
  drawFrame(S.playhead, ctx);
  const b = await new Promise((r) => canvas.toBlob(r, 'image/png'));
  (await import('./media.js')).dropPrefix('x:');
  return b;
}
bus.on('export', exportDialog);
