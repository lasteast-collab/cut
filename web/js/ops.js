// Lasteast Cut — editing operations (shared by timeline, menus, shortcuts and AI tools)
import { S, seq, uid, deep, newClip, newTrack, newSequence, commit, toast, clipsOn, snapT, fps, selected, frame, clamp, isVisualKind, defaultText, findClip, clipHasAudio, seqDuration, bus } from './core.js';
import { grabFrame } from './media.js';

export const kindForClip = (type) => (type === 'audio' ? 'audio' : type === 'text' ? 'text' : 'video');
export const trackAccepts = (tr, type) => (type === 'audio' ? tr.kind === 'audio' : tr.kind !== 'audio');
export const maxDur = (c) => {
  if (c.type === 'video' || c.type === 'audio') { const m = S.project.media[c.mediaId]; return m ? (m.duration - c.in) / c.speed : Infinity; }
  if (c.type === 'multicam') { const m = Math.min(...c.angles.map((a) => (S.project.media[a.mediaId]?.duration || 0) - (a.offset || 0))); return (m - c.in) / c.speed; }
  if (c.type === 'nested') return (seqDuration(S.project.sequences[c.seqId]) - c.in) / c.speed;
  return Infinity;
};

export function findTrack(kind, prefer) {
  const sq = seq();
  if (prefer) { const t = sq.tracks.find((x) => x.id === prefer); if (t && trackAccepts(t, kind === 'audio' ? 'audio' : 'video')) return t; }
  const want = kind === 'audio' ? ['audio'] : kind === 'text' ? ['text', 'overlay', 'video'] : ['video', 'overlay'];
  for (const k of want) { const t = [...sq.tracks].reverse().find((x) => x.kind === k); if (t) return t; }
  return addTrack(kind === 'audio' ? 'audio' : kind === 'text' ? 'text' : 'video');
}
export function addTrack(kind) {
  const sq = seq();
  const n = sq.tracks.filter((t) => (kind === 'audio' ? t.kind === 'audio' : t.kind !== 'audio')).length + 1;
  const t = newTrack(kind, (kind === 'audio' ? 'A' : kind === 'text' ? 'T' : 'V') + n);
  if (kind === 'audio') sq.tracks.push(t);
  else sq.tracks.unshift(t);
  return t;
}
// free slot: if overlapping, place on another compatible track (or a new one)
export function freeTrackFor(type, start, dur, preferId) {
  const sq = seq();
  const ok = (t) => trackAccepts(t, type) && !t.locked && !sq.clips.some((c) => c.trackId === t.id && c.start < start + dur - 1e-6 && c.start + c.dur > start + 1e-6);
  const pref = sq.tracks.find((t) => t.id === preferId);
  if (pref && ok(pref)) return pref;
  const order = type === 'audio' ? sq.tracks.filter((t) => t.kind === 'audio') : type === 'text' ? [...sq.tracks.filter((t) => t.kind === 'text'), ...sq.tracks.filter((t) => t.kind === 'overlay').reverse()] : [...sq.tracks.filter((t) => t.kind === 'video').reverse(), ...sq.tracks.filter((t) => t.kind === 'overlay').reverse()];
  return order.find(ok) || addTrack(type === 'audio' ? 'audio' : type === 'text' ? 'text' : 'overlay');
}

export function clipFromMedia(m, start, trackId) {
  const type = m.type === 'audio' ? 'audio' : m.type === 'video' ? 'video' : 'image';
  const dur = m.type === 'video' || m.type === 'audio' ? m.duration : m.type === 'imgseq' ? m.duration : 5;
  const c = newClip({ type, mediaId: m.id, name: m.name, start: snapT(start), dur, in: 0 });
  if (m.type === 'image' && m.generated === 'sticker') { c.props.scale = 0.35; c.props.fit = 'contain'; }
  return c;
}
export function addMediaToTimeline(m, start = S.playhead, trackId = null, overwrite = true) {
  const c = clipFromMedia(m, start, trackId);
  const tr = trackId ? seq().tracks.find((t) => t.id === trackId) : freeTrackFor(c.type, c.start, c.dur);
  c.trackId = (tr && trackAccepts(tr, c.type) ? tr : freeTrackFor(c.type, c.start, c.dur)).id;
  seq().clips.push(c);
  if (overwrite) overwriteRange(c);
  return c;
}
// remove anything under clip c on its track (overwrite edit)
export function overwriteRange(c, ignore = new Set()) {
  const sq = seq();
  const a = c.start, b = c.start + c.dur;
  for (const o of [...sq.clips]) {
    if (o === c || ignore.has(o.id) || o.trackId !== c.trackId) continue;
    const oa = o.start, ob = o.start + o.dur;
    if (ob <= a + 1e-6 || oa >= b - 1e-6) continue;
    if (oa >= a - 1e-6 && ob <= b + 1e-6) sq.clips.splice(sq.clips.indexOf(o), 1);
    else if (oa < a && ob > b) { const right = splitClip(o, b); trimEnd(o, a - oa); if (right) right.trans = null; }
    else if (oa < a) trimEnd(o, a - oa);
    else { const d = b - oa; o.in += d * o.speed * (o.reverse ? 0 : 1); o.start = b; o.dur -= d; shiftKeys(o, -d); }
  }
}
function trimEnd(o, nd) { o.dur = nd; }
export function shiftKeys(c, dt) { for (const k of Object.values(c.kf || {})) for (const x of k) x.t += dt; }

export function splitClip(c, t) {
  t = snapT(t);
  if (t <= c.start + frame() / 2 || t >= c.start + c.dur - frame() / 2 || c.locked) return null;
  const sq = seq();
  const local = t - c.start;
  const r = deep(c);
  r.id = uid('clp');
  r.start = t; r.dur = c.dur - local;
  if (c.reverse) { c.in = c.in + r.dur * c.speed; /* left part shows later source */ }
  else r.in = c.in + local * c.speed;
  r.trans = null;
  // keyframes: shift into right part
  for (const [p, k] of Object.entries(r.kf)) r.kf[p] = k.map((x) => ({ ...x, t: x.t - local })).filter((x) => x.t >= -1e-6);
  for (const [p, k] of Object.entries(c.kf)) c.kf[p] = k.filter((x) => x.t <= local + 1e-6);
  // keep values continuous at the cut
  for (const p of Object.keys(c.kf)) { if (!r.kf[p]?.length && c.kf[p]?.length) r.kf[p] = []; }
  c.dur = local;
  c.props.fadeOut = 0; r.props.fadeIn = 0;
  if (c.type === 'text' && c.anim) { c.anim.out = 'none'; r.anim = { ...r.anim, in: 'none' }; }
  if (r.linkId) r.linkId = c.linkId ? c.linkId + '_' + Math.round(t * 1000) : null;
  sq.clips.push(r);
  return r;
}
export function splitAt(t = S.playhead, all = false) {
  const sq = seq();
  let list = all || !S.sel.size ? sq.clips.filter((c) => c.start < t && c.start + c.dur > t) : selected().filter((c) => c.start < t && c.start + c.dur > t);
  list = list.filter((c) => !trackLocked(c));
  if (!list.length) return toast('No clip under the playhead');
  const linkMap = new Map();
  for (const c of list) { const r = splitClip(c, t); if (r && c.linkId) { const k = c.linkId; if (!linkMap.has(k)) linkMap.set(k, uid('lnk')); r.linkId = linkMap.get(k); } }
  commit('Split');
}
export const trackLocked = (c) => seq().tracks.find((t) => t.id === c.trackId)?.locked;

export function deleteSel(ripple = false) {
  const sq = seq();
  const sel = selected().filter((c) => !c.locked && !trackLocked(c));
  if (!sel.length) return;
  for (const c of sel) {
    sq.clips.splice(sq.clips.indexOf(c), 1);
    if (ripple) rippleShift(c.trackId, c.start + c.dur, -c.dur, true);
  }
  S.sel.clear();
  commit(ripple ? 'Ripple delete' : 'Delete');
}
// shift clips on a track (and linked-group clips on other tracks when allTracks) after time t by dt
export function rippleShift(trackId, t, dt, allTracksIfSyncLocked = false) {
  const sq = seq();
  for (const c of sq.clips) {
    if (c.start >= t - 1e-6 && (c.trackId === trackId || allTracksIfSyncLocked && S.rippleAll)) c.start = Math.max(0, c.start + dt);
  }
  for (const m of sq.markers) if (allTracksIfSyncLocked && S.rippleAll && m.t >= t) m.t += dt;
}
export function closeGap(trackId, t) {
  const list = clipsOn(trackId);
  const before = list.filter((c) => c.start + c.dur <= t + 1e-6).pop();
  const after = list.find((c) => c.start >= t - 1e-6);
  if (!after) return;
  const gap = after.start - (before ? before.start + before.dur : 0);
  if (gap > 1e-6) { rippleShift(trackId, after.start, -gap); commit('Close gap'); }
}

export function duplicateSel() {
  const sq = seq();
  const sel = selected();
  if (!sel.length) return;
  const end = Math.max(...sel.map((c) => c.start + c.dur)), st = Math.min(...sel.map((c) => c.start));
  S.sel.clear();
  const gmap = new Map();
  for (const c of sel) {
    const d = deep(c); d.id = uid('clp'); d.start = c.start + (end - st);
    if (c.groupId) { if (!gmap.has(c.groupId)) gmap.set(c.groupId, uid('grp')); d.groupId = gmap.get(c.groupId); }
    sq.clips.push(d); overwriteRange(d); S.sel.add(d.id);
  }
  commit('Duplicate');
}

export async function freezeFrame(c = selected()[0], t = S.playhead) {
  if (!c || !(c.type === 'video' || c.type === 'multicam')) return toast('Select a video clip under the playhead', 'warn');
  if (t <= c.start || t >= c.start + c.dur) return toast('Move the playhead inside the clip', 'warn');
  const mid = c.type === 'multicam' ? c.angles[c.angle].mediaId : c.mediaId;
  const st = c.reverse ? c.in + (c.dur - (t - c.start)) * c.speed : c.in + (t - c.start) * c.speed;
  const cv = await grabFrame(mid, st);
  const bmp = await createImageBitmap(cv);
  const m = { id: uid('med'), name: `Freeze ${c.name} @${st.toFixed(2)}s`, type: 'image', width: cv.width, height: cv.height, duration: 3, generated: 'freeze', data: cv.toDataURL('image/jpeg', 0.92) };
  S.project.media[m.id] = m;
  S.rt.images.set(m.id, bmp);
  S.rt.thumbs.set(m.id, [cv.toDataURL('image/jpeg', 0.5)]);
  // split, insert 2s freeze, ripple the remainder
  const right = splitClip(c, t);
  const fz = newClip({ type: 'image', mediaId: m.id, name: 'Freeze frame', start: snapT(t), dur: 2, trackId: c.trackId, props: deep(c.props), color: deep(c.color), effects: deep(c.effects) });
  fz.props.fadeIn = fz.props.fadeOut = 0;
  rippleShift(c.trackId, t, 2);
  if (right) right.start = snapT(t) + 2;
  seq().clips.push(fz);
  commit('Freeze frame');
  bus.emit('media');
}

export function setSpeed(c, speed) {
  const old = c.speed;
  speed = clamp(speed, 0.05, 100);
  const srcLen = c.dur * old;
  c.speed = speed;
  c.dur = srcLen / speed;
  for (const k of Object.values(c.kf)) for (const x of k) x.t *= old / speed;
}

export function groupSel() {
  const sel = selected(); if (sel.length < 2) return toast('Select 2+ clips to group');
  const g = uid('grp'); sel.forEach((c) => (c.groupId = g)); commit('Group'); toast(`Grouped ${sel.length} clips`);
}
export function ungroupSel() { selected().forEach((c) => (c.groupId = null)); commit('Ungroup'); }

// nest selection into a new sequence and replace with a compound clip
export function nestSel() {
  const sq = seq();
  const sel = selected();
  if (!sel.length) return toast('Select clips to nest');
  const st = Math.min(...sel.map((c) => c.start)), en = Math.max(...sel.map((c) => c.start + c.dur));
  const sub = newSequence('Nested ' + (Object.keys(S.project.sequences).length));
  sub.tracks = [];
  const trackMap = new Map();
  for (const tr of sq.tracks) if (sel.some((c) => c.trackId === tr.id)) { const nt = { ...deep(tr), id: uid('trk') }; trackMap.set(tr.id, nt.id); sub.tracks.push(nt); }
  if (!sub.tracks.some((t) => t.kind === 'audio')) sub.tracks.push(newTrack('audio', 'A1'));
  for (const c of sel) { sq.clips.splice(sq.clips.indexOf(c), 1); const d = deep(c); d.start -= st; d.trackId = trackMap.get(c.trackId); sub.clips.push(d); }
  S.project.sequences[sub.id] = sub;
  const visualTrack = sel.find((c) => c.type !== 'audio') ? sel.find((c) => c.type !== 'audio').trackId : sel[0].trackId;
  const nc = newClip({ type: 'nested', seqId: sub.id, name: sub.name, start: st, dur: en - st, trackId: visualTrack });
  if (seq().tracks.find((t) => t.id === visualTrack)?.kind === 'audio') nc.trackId = findTrack('video').id;
  sq.clips.push(nc);
  S.sel = new Set([nc.id]);
  commit('Nest sequence');
  bus.emit('sequences');
}

// multicam from selected video clips (or media ids): angles synced by audio
export async function makeMulticam(mediaIds, syncByAudio = true) {
  const { syncOffset } = await import('./audio.js');
  if (mediaIds.length < 2) return toast('Pick 2+ video sources for multicam', 'warn');
  const angles = mediaIds.map((id) => ({ mediaId: id, offset: 0 }));
  if (syncByAudio) {
    for (let i = 1; i < angles.length; i++) {
      if (S.rt.buffers.has(angles[0].mediaId) && S.rt.buffers.has(angles[i].mediaId)) angles[i].offset = +syncOffset(angles[0].mediaId, angles[i].mediaId).toFixed(3);
    }
  }
  const dur = Math.min(...angles.map((a) => (S.project.media[a.mediaId].duration - Math.max(0, a.offset))));
  const minOff = Math.min(0, ...angles.map((a) => a.offset));
  const c = newClip({ type: 'multicam', name: 'Multicam (' + angles.length + ' angles)', angles, angle: 0, audioAngle: 0, start: S.playhead, dur: Math.max(1, dur + minOff), in: -minOff });
  c.trackId = freeTrackFor('video', c.start, c.dur).id;
  seq().clips.push(c);
  S.sel = new Set([c.id]);
  commit('Create multicam');
  toast('Multicam created' + (syncByAudio ? ' (synced by audio: ' + angles.map((a) => a.offset.toFixed(2) + 's').join(', ') + ')' : ''), 'ok', 6000);
  return c;
}
export function cutToAngle(n) {
  const sq = seq();
  const c = sq.clips.find((x) => x.type === 'multicam' && x.start <= S.playhead && x.start + x.dur > S.playhead);
  if (!c || n >= c.angles.length) return;
  if (Math.abs(S.playhead - c.start) < frame()) { c.angle = n; commit('Switch angle'); return; }
  const r = splitClip(c, S.playhead);
  if (r) { r.angle = n; commit('Cut to angle ' + (n + 1)); }
}

export function detachAudio(c = selected()[0]) {
  if (!c || c.type !== 'video' || !S.project.media[c.mediaId]?.hasAudio) return toast('Select a video clip that has audio', 'warn');
  const a = newClip({ type: 'audio', mediaId: c.mediaId, name: c.name + ' (audio)', start: c.start, dur: c.dur, in: c.in, speed: c.speed, reverse: c.reverse });
  a.props.volume = c.props.volume; a.audio = deep(c.audio);
  a.trackId = freeTrackFor('audio', a.start, a.dur).id;
  const lk = uid('lnk'); a.linkId = lk; c.linkId = lk;
  c.audioDetached = true;
  seq().clips.push(a);
  commit('Detach audio');
}

export function addText(preset = {}, start = S.playhead, dur = 4) {
  const c = newClip({ type: 'text', name: preset.name || 'Text', start: snapT(start), dur, text: Object.assign(defaultText(), preset.text || {}) });
  if (preset.props) Object.assign(c.props, preset.props);
  if (preset.anim) Object.assign(c.anim, preset.anim);
  c.trackId = freeTrackFor('text', c.start, c.dur).id;
  seq().clips.push(c);
  return c;
}
export function addSolid(color = '#1b1230', start = S.playhead, dur = 5, type = 'solid', color2) {
  const c = newClip({ type, solid: color, solid2: color2, name: type === 'adjust' ? 'Adjustment layer' : type === 'gradient' ? 'Gradient' : 'Color', start, dur });
  c.trackId = freeTrackFor(type === 'adjust' ? 'text' : 'video', c.start, c.dur).id;
  seq().clips.push(c);
  return c;
}

export function addMarker(t = S.playhead, label = '', color = '#a78bfa') {
  seq().markers.push({ id: uid('mrk'), t: snapT(t), label, color });
  seq().markers.sort((a, b) => a.t - b.t);
}

export function replaceMedia(c, m) {
  if (!c || !m) return;
  if ((c.type === 'audio') !== (m.type === 'audio')) return toast('Replace with the same kind of media', 'warn');
  c.mediaId = m.id; c.name = m.name;
  c.type = m.type === 'audio' ? 'audio' : m.type === 'video' ? 'video' : 'image';
  if (c.type === 'video' || c.type === 'audio') { c.in = clamp(c.in, 0, Math.max(0, m.duration - 0.1)); c.dur = Math.min(c.dur, (m.duration - c.in) / c.speed); }
  commit('Replace media');
}

// remove ranges [a,b] (timeline time) from a clip, rippling the track
export function cutRanges(c, ranges) {
  ranges = [...ranges].sort((a, b) => b[0] - a[0]);
  let removed = 0;
  for (const [a, b] of ranges) {
    const target = seq().clips.find((x) => x.trackId === c.trackId && x.start <= a + 1e-6 && x.start + x.dur >= b - 1e-6);
    if (!target) continue;
    const right = splitClip(target, b);
    const mid = splitClip(target, a);
    const kill = mid || (Math.abs(target.start - a) < frame() ? target : null);
    if (kill) { seq().clips.splice(seq().clips.indexOf(kill), 1); rippleShift(c.trackId, b, -(b - a)); removed += b - a; }
    void right;
  }
  return removed;
}
