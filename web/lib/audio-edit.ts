import { tr } from './i18n.ts';
import { closeSequenceGap, type RippleScope } from './sequence-ripple.ts';
import { audioPieceKey, cleanAssets, configuredAsset } from './assets.ts';
import { applyEdit, editedProject, effectTrack, trackState } from './editing.ts';
import { audioEnd, MUSIC, SFX, retimeBeats, sliceMix, stretchMix } from './audio-envelope.ts';
import type { AudioEnvelope, Clip, Edits, Music, Project } from './types.ts';

export type AudioItem = {
  id: string; name: string; track: string; startMs: number; durationMs: number; sourceMs: number;
  assetId: string; mix: AudioEnvelope; sound?: Clip; beatLinked?: boolean;
};
export function audioItems(project: Project): AudioItem[] {
  const e = project.edits, items: AudioItem[] = [];
  const originals = new Map(project.clips.map(c => [c.id, c.durationMs]));
  for (const sound of editedProject(project).clips) {
    if (sound.effect !== 'sound' || sound.hidden) continue;
    const kind = sound.params.sound!, asset = configuredAsset(project, audioPieceKey(project, sound), kind);
    const mix = e.audio?.[sound.id] ?? {};
    items.push({ id: sound.id, track: mix.trackId ?? SFX, mix, sound, startMs: sound.startMs,
      durationMs: sound.durationMs, assetId: asset?.id ?? kind, name: kind === 'capture' ? tr('chess.capture') : tr('chess.move'),
      sourceMs: asset?.source.kind === 'embedded' ? asset.source.durationMs! :
        originals.get(sound.sourceId ?? sound.id) ?? sound.durationMs });
  }
  const add = (clip: Music, id: string, beatLinked = false) => {
    const { startMs, durationMs, assetId, ...mix } = clip;
    const src = e.assets?.find(a => a.id === assetId)?.source;
    if (src?.kind !== 'embedded') return;
    items.push({ id, track: mix.trackId ?? MUSIC, name: src.name, startMs, durationMs, assetId, mix, sourceMs: src.durationMs!, beatLinked });
  };
  if (e.music) add(e.music, 'main', true);
  for (const { id, beatLinked, ...clip } of e.audioClips || []) add(clip, 'media:' + id, beatLinked);
  return items;
}
export function audioLocked(p: Project, track: string) {
  return trackState(p, track === SFX ? effectTrack(SFX, 'sound') : track).locked;
}

export function newAudioTrack(edits: Edits, name?: string) {
  const tracks = edits.audioTracks ||= [];
  const id = 'a:' + crypto.randomUUID();
  // Skip numbers still in use after an earlier track was deleted.
  const taken = new Set(tracks.map(t => t.name));
  let index = tracks.length + 3;
  while (!name && taken.has(tr('audio.trackName', { index }))) index++;
  tracks.push({ id, name: name || tr('audio.trackName', { index }) });
  return id;
}

function asMusic(c: AudioItem): Music {
  return { ...c.mix, assetId: c.assetId, startMs: c.startMs, durationMs: c.durationMs,
    offsetMs: c.mix.offsetMs ?? 0, volume: c.mix.volume ?? 1 };
}

export function writeAudio(e: Edits, c: AudioItem, previous?: AudioItem, follow = true) {
  const { id, startMs, durationMs, track, sound } = c;
  const mix = { ...c.mix };
  if (track !== (sound ? SFX : MUSIC)) mix.trackId = track;
  else delete mix.trackId;
  if (sound) {
    if (Object.keys(mix).length) (e.audio ||= {})[id] = mix;
    else if (e.audio) delete e.audio[id];
    if (previous) {
      if (startMs !== previous.startMs) (e.clips[id] ||= {}).startMs = startMs;
      if (durationMs !== previous.durationMs) (e.clips[id] ||= {}).durationMs = durationMs;
    } else e.copies.push({ id, sourceId: sound.sourceId ?? sound.id, startMs, durationMs });
    return;
  }
  const music = asMusic({ ...c, mix });
  if (c.beatLinked && previous && follow) retimeBeats(e, asMusic(previous), music, id === 'main');
  if (id === 'main') e.music = music;
  else {
    const clip = { ...music, id: id.slice(6), ...(c.beatLinked ? { beatLinked: true } : {}) };
    const clips = e.audioClips ||= [];
    const index = clips.findIndex(o => o.id === clip.id);
    if (index >= 0) clips[index] = clip;
    else clips.push(clip);
  }
}

export function duplicateAudio(c: AudioItem, startMs: number, track = c.track, id = (c.sound ? 'copy:' : 'media:') + crypto.randomUUID()): AudioItem {
  return { ...c, id, startMs, track, mix: structuredClone(c.mix), beatLinked: false };
}
export function trimAudio(c: AudioItem, startMs: number, endMs: number) {
  return { ...c, startMs, durationMs: endMs - startMs, mix: sliceMix(c.mix, c.durationMs, startMs - c.startMs, endMs - c.startMs) };
}
export function audioBounds(c: AudioItem, side: 'left' | 'right') {
  const rate = c.mix.rate ?? 1, offset = c.mix.offsetMs ?? 0, end = audioEnd(c);
  return side === 'left' ? [Math.max(0, c.startMs - offset / rate, c.sound ? end - 60000 : 0), end - 1]
    : [c.startMs + 1, Math.min(120000000, c.startMs + (c.sound ? 60000 : (c.sourceMs - offset) / rate))];
}
export function splitAudio(e: Edits, c: AudioItem, time: number) {
  if (time < c.startMs + 1 || time > audioEnd(c) - 1) throw new Error(tr('audio.placeInside'));
  const right = duplicateAudio(trimAudio(c, time, audioEnd(c)), time);
  right.beatLinked = c.beatLinked;
  writeAudio(e, trimAudio(c, c.startMs, time), c, false);
  writeAudio(e, right);
  return right.id;
}
export function changeAudioRate(c: AudioItem, rate: number) {
  const durationMs = c.durationMs * (c.mix.rate || 1) / rate;
  if (!Number.isFinite(rate) || rate < .1 || rate > 8 || durationMs < 1 || (c.sound && durationMs > 60000) || c.startMs + durationMs > 120000000)
    throw new Error(tr('audio.clipRange'));
  return { ...c, mix: stretchMix(c.mix, rate), durationMs };
}

export function removeAudio(e: Edits, c: AudioItem, all: AudioItem[], ripple: false | RippleScope, project: Project) {
  if (audioLocked(project, c.track)) throw new Error(tr('audio.unlockFirst'));
  if (c.sound) {
    if (c.sound.copied) {
      e.copies = e.copies.filter(x => x.id !== c.id);
      delete e.clips[c.id];
      if (e.audio) delete e.audio[c.id];
      if (e.audio && !Object.keys(e.audio).length) delete e.audio;
    } else (e.clips[c.id] ||= {}).hidden = true;
  } else {
    if (c.id === 'main') delete e.music;
    else {
      e.audioClips = e.audioClips?.filter(x => x.id !== c.id.slice(6));
      if (!e.audioClips?.length) delete e.audioClips;
    }
    cleanAssets(e);
  }
  if (!ripple) return;
  // Close only the gap actually vacated on this track. Never displace a
  // simultaneous clip, or push a following clip through a surviving tail.
  const rest = all.filter(x => x.track === c.track && x.id !== c.id);
  let from = c.startMs, until = audioEnd(c);
  for (const item of rest) {
    if (item.startMs < c.startMs) from = Math.max(from, audioEnd(item));
    else until = Math.min(until, item.startMs);
  }
  const shift = Math.max(0, until - from);
  if (!shift) return;
  const sequence = ripple === 'sequence';
  const moves = sequence ? closeSequenceGap(project, e, from, until) : undefined;
  const included = (track: string) => track === c.track || (ripple !== 'track' &&
    e.trackStates?.[track]?.sync !== false && !audioLocked(project, track));
  const linked: AudioItem[] = [];
  for (const item of all) {
    if (item.id === c.id || item.startMs < until || !included(item.track)) continue;
    let delta = shift;
    // When editing the entire sequence, generated cues follow the actual
    // move displacement. A manually positioned cue is an independent clip.
    if (sequence && item.sound && !item.sound.copied && /^sound:\d+$/.test(item.id) &&
        e.clips[item.id]?.startMs === undefined && item.track !== c.track) {
      if (!moves || Number(item.id.slice(6)) <= moves.first) continue;
      delta = moves.shift;
    }
    writeAudio(e, { ...item, startMs: item.startMs - delta }, item, false);
    if (item.beatLinked) linked.push(item);
  }
  if (e.beats && !trackState(project, 'beats').locked && (sequence || c.beatLinked || linked.length)) {
    const times = e.beats.filter(t => !(sequence || c.beatLinked) || t < from || t >= until)
      .map(t => (sequence && t >= until || linked.some(item => t >= item.startMs && t < audioEnd(item))) ? t - shift : t);
    e.beats = [...new Set(times)].sort((a, b) => a - b);
  }
}

// Later clips go first, so closing a gap never moves one still to be removed.
export function removeAudioItems(e: Edits, items: AudioItem[], ripple: false | RippleScope, project: Project) {
  let next = project;
  for (const { id } of [...items].sort((a, b) => b.startMs - a.startMs)) {
    const source = next, all = audioItems(source), c = all.find(item => item.id === id);
    if (c) next = applyEdit(source, edits => removeAudio(edits, c, all, ripple, source));
  }
  for (const key of Object.keys(e) as (keyof Edits)[]) delete e[key];
  Object.assign(e, next.edits);
}
