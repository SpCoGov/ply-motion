import { tr } from './i18n.ts';
import { mixFields, validMix } from './audio-envelope.ts';
import type { Camera, CameraKey, CameraPose, Edits, Project } from './types.ts';
import { ease, editedProject, effectTrack, soundTrack, trackState, validEasing } from './editing.ts';
import { timeMap } from './playback.ts';
import { cloneEdits } from './assets.ts';

export const CAMERA_DEFAULT: CameraPose = { x: 0, y: 0, scale: 1, rotation: 0 };
export const emptyCamera = (): Camera => ({ keys: [], shakes: [] });
export const FOLLOW_FOCUS_DEFAULT = { scale: 1.8, durationMs: 500 };
type FocusStep = { id: string; ply: number; square: string; startMs: number; durationMs: number; scale: number };
const cameraCache = new WeakMap<Project, { camera: Camera | undefined; steps: FocusStep[] }>();

export function resolveCamera(project: Project) {
  const cached = cameraCache.get(project); if (cached) return cached;
  const camera = project.edits.camera, follow = camera?.follow;
  if (!follow?.enabled) return { camera, steps: [] as FocusStep[] };
  const effective = editedProject(project), map = timeMap(effective.segments);
  const steps = effective.segments.map((segment, i) => {
    const piece = segment.snapshot.pieces.find(p => segment.before[p.from] === segment.objectId)!;
    const setting = follow.moves[segment.id] || FOLLOW_FOCUS_DEFAULT;
    return { id: segment.id, ply: segment.ply, square: piece.to, startMs: map.ranges[i].start + piece.start, ...setting };
  }).sort((a, b) => a.startMs - b.startMs || a.ply - b.ply);
  const keys: CameraKey[] = [{ ...CAMERA_DEFAULT, time: 0, easing: 'hold' }];
  for (const [i, step] of steps.entries()) {
    // Finish before the next move takes over; retain the requested duration in saved edits.
    const end = Math.min(step.startMs + step.durationMs, steps[i + 1]?.startMs ?? 120000000);
    step.durationMs = Math.max(0, end - step.startMs);
    // Retiming can reorder moves. On a tie only the last ply takes focus.
    if (!step.durationMs) continue;
    keys.push({ ...keys.at(-1)!, time: step.startMs, easing: [.25, .1, .25, 1] });
    keys.push({ x: step.square.charCodeAt(0) - 97 - 3.5, y: 8 - Number(step.square[1]) - 3.5, scale: step.scale,
      rotation: 0, time: end, easing: 'hold' });
  }
  const result = { camera: { keys: [...new Map(keys.map(k => [k.time, k])).values()], shakes: camera!.shakes }, steps };
  cameraCache.set(project, result); return result;
}

export function cameraPose(camera: Camera | undefined, time: number, shake = true): CameraPose {
  const keys = camera?.keys || [];
  let pose = { ...CAMERA_DEFAULT }, index = -1;
  for (let i = 0; i < keys.length && keys[i].time <= time; i++) index = i;
  if (index >= 0) {
    const a = keys[index], b = keys[index + 1] || a;
    const t = a === b ? 0 : ease((time - a.time) / (b.time - a.time), a.easing);
    for (const axis of ['x', 'y', 'scale', 'rotation'] as const) pose[axis] = a[axis] + (b[axis] - a[axis]) * t;
  }
  if (shake) for (const effect of camera?.shakes || []) {
    const t = (time - effect.startMs) / effect.durationMs;
    if (t <= 0 || t >= 1) continue;
    const amplitude = effect.strength * Math.sin(Math.PI * t) * (1 - t), phase = (time - effect.startMs) / 1000 * Math.PI * (2 * (effect.frequencyHz ?? 12));
    pose.x += Math.sin(phase) * amplitude; pose.y += Math.sin(phase * 1.37) * amplitude;
    pose.rotation += Math.sin(phase * .73) * amplitude * 3;
  }
  return pose;
}

export function putCameraKey(camera: Camera, key: CameraKey) {
  if (!camera.keys.length && key.time > 0) camera.keys.push({ ...CAMERA_DEFAULT, time: 0, easing: [.25, .1, .25, 1] });
  camera.keys = [...camera.keys.filter(k => Math.abs(k.time - key.time) > .0001), key].sort((a, b) => a.time - b.time);
}

export function focusCamera(camera: Camera, time: number, durationMs: number, square: string, scale: number) {
  if (!/^[a-h][1-8]$/.test(square) || durationMs < 1) throw new Error(tr('camera.invalidFocus'));
  const start = cameraPose(camera, time, false);
  camera.keys = camera.keys.filter(k => k.time < time || k.time > time + durationMs);
  putCameraKey(camera, { ...start, time, easing: [.25, .1, .25, 1] });
  putCameraKey(camera, { x: square.charCodeAt(0) - 97 - 3.5, y: 8 - Number(square[1]) - 3.5, scale, rotation: start.rotation, time: time + durationMs, easing: 'linear' });
}

export { detectBeats } from './beat-detection.ts';

export function beatsFromTempo(anchor: number, end: number, bpm: number) {
  if (!Number.isFinite(bpm) || bpm < 30 || bpm > 300) throw new Error(tr('beat.tempoRange'));
  if (anchor >= end) throw new Error(tr('beat.beforeEnd'));
  const count = Math.ceil((end - anchor) * bpm / 60000);
  if (count > 10000) throw new Error(tr('beat.tooMany'));
  return Array.from({ length: count }, (_, i) => anchor + i * 60000 / bpm).filter(time => time < end);
}

export function alignMovesToBeats(project: Project, { every = 1, offsetMs = 0, fromMs = 0 } = {}): Edits {
  const effective = editedProject(project), beats = project.edits.beats || [], edits = cloneEdits(project.edits);
  if (![1, 2, 4].includes(every) || !Number.isFinite(offsetMs) || Math.abs(offsetMs) > 500 || !Number.isFinite(fromMs) || fromMs < 0) throw new Error(tr('beat.checkSettings'));
  if (!beats.length) throw new Error(tr('beat.needBeats'));
  if (trackState(project, 'segments').locked || effective.clips.some(c => c.moveId !== null && trackState(project, effectTrack(c.objectId, c.effect)).locked)) throw new Error(tr('track.unlockMoves'));
  let previousStart = -1, previousMotionStart = -1, beatIndex = 0;
  const ready = new Map<string, number>();
  edits.beatStarts = {};
  const byMove = new Map(effective.segments.map(s => [s.id, [] as typeof effective.clips]));
  for (const clip of effective.clips) if (clip.moveId !== null) byMove.get(clip.moveId)!.push(clip);
  for (const segment of effective.segments) {
    const clips = byMove.get(segment.id)!, land = clips.find(c => c.effect === 'land')!, settle = clips.find(c => c.effect === 'settle')!;
    // Old projects stored leading waits in every clip; remove only those auto offsets.
    const leading = project.edits.beatOffsets?.[segment.id] || 0;
    const offset = Math.min(leading, ...clips.map(c => c.startMs));
    if (offset) {
      for (const clip of clips) edits.clips[clip.id] = { ...edits.clips[clip.id], startMs: clip.startMs - offset };
      edits.segments[segment.id] = { durationMs: segment.durationMs - offset };
    }
    const moving = clips.filter(c => c.effect === 'move');
    const motionStart = Math.min(...moving.map(c => c.startMs)) - offset;
    let earliestStart = Math.max(0, previousStart + 1, previousMotionStart + 1 - motionStart, ...moving.map(c => (ready.get(c.objectId) || 0) - (c.startMs - offset)));
    const capture = clips.find(c => c.effect === 'capture');
    if (segment.capturedObjectId && capture) earliestStart = Math.max(earliestStart, (ready.get(segment.capturedObjectId) || 0) - (capture.startMs - offset));
    const localLand = land.startMs - offset;
    // Keep the selected subdivision even if motion constraints require
    // skipping a beat later in the sequence.
    const earliestBeat = Math.max(fromMs, earliestStart + localLand);
    while (beatIndex < beats.length && beats[beatIndex] < earliestBeat - .0001) beatIndex += previousStart < 0 ? 1 : every;
    if (beatIndex >= beats.length) throw new Error(tr('beat.insufficient', { ply: segment.ply }));
    // Select beats before applying compensation. A small adjustment must
    // never silently advance the entire sequence by one beat.
    const beat = beats[beatIndex], start = Math.max(0, beat - localLand);
    beatIndex += every;
    if (start + offsetMs < 0) throw new Error(tr('beat.advanceLimit', { ms: Math.floor(start) }));
    edits.beatStarts[segment.id] = start + offsetMs;
    for (const clip of moving) ready.set(clip.objectId, start + settle.startMs - offset);
    const sound = `sound:${segment.ply}`;
    if (edits.clips[sound]?.startMs === undefined && !trackState(project, soundTrack(project, sound)).locked) (edits.beatSync ||= {})[sound] = beat + offsetMs;
    previousStart = start;
    previousMotionStart = start + motionStart;
  }
  delete edits.beatOffsets;
  delete edits.movePauses;
  return edits;
}

export function validateCameraBeats(project: Project) {
  const fail = () => { throw new Error(tr('project.invalidCamera')); };
  function check(value: unknown): asserts value { if (!value) fail(); }
  const finite = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max;
  const fields = (v: unknown, keys: string[], optional: string[] = []) => check(v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every(k => keys.includes(k) || optional.includes(k)) && keys.every(k => Object.hasOwn(v, k)));
  const { camera, music, beats, beatSync, beatOffsets, beatStarts } = project.edits;
  if (camera !== undefined) {
    fields(camera, ['keys', 'shakes'], ['follow']); check(Array.isArray(camera.keys) && camera.keys.length <= 10000 && Array.isArray(camera.shakes) && camera.shakes.length <= 10000);
    if (camera.follow !== undefined) {
      fields(camera.follow, ['enabled', 'moves']); check(typeof camera.follow.enabled === 'boolean');
      const moves = camera.follow.moves;
      check(moves && typeof moves === 'object' && !Array.isArray(moves));
      const ids = new Set(project.segments.map(s => s.id));
      for (const [id, setting] of Object.entries(moves)) {
        check(ids.has(id)); fields(setting, ['scale', 'durationMs']);
        check(finite(setting.scale, .25, 8) && finite(setting.durationMs, 1, 60000));
      }
    }
    let last = -1;
    for (const key of camera.keys) {
      fields(key, ['time', 'x', 'y', 'scale', 'rotation', 'easing']);
      check(finite(key.time, 0, 120000000) && key.time > last && validEasing(key.easing)); last = key.time;
      check(finite(key.x, -32, 32) && finite(key.y, -32, 32) && finite(key.scale, .25, 8) && finite(key.rotation, -3600, 3600));
    }
    const ids = new Set<string>();
    for (const shake of camera.shakes) {
      fields(shake, ['id', 'startMs', 'durationMs', 'strength'], ['frequencyHz']);
      if (shake.frequencyHz !== undefined) check(finite(shake.frequencyHz, 1, 60));
      check(typeof shake.id === 'string' && /^[\w-]{1,80}$/.test(shake.id) && !ids.has(shake.id)); ids.add(shake.id);
      check(finite(shake.startMs, 0, 120000000) && finite(shake.durationMs, 1, 10000) && shake.startMs + shake.durationMs <= 120000000 && finite(shake.strength, 0, .5));
    }
  }
  const extras = project.edits.audioClips;
  if (extras !== undefined) {
    check(Array.isArray(extras) && extras.length <= 100);
    const ids = new Set<string>();
    for (const clip of extras) {
      check(typeof clip?.id === 'string' && /^[\w-]{1,80}$/.test(clip.id) && !ids.has(clip.id));
      ids.add(clip.id);
    }
  }
  for (const musicClip of [music, ...extras || []]) {
    if (musicClip === undefined) continue;
    fields(musicClip, ['assetId', 'startMs', 'offsetMs', 'durationMs', 'volume', ...(musicClip === music ? [] : ['id'])], [...mixFields, ...(musicClip === music ? [] : ['beatLinked'])]);
    check(validMix(musicClip, project.edits));
    if ('beatLinked' in musicClip) check(typeof musicClip.beatLinked === 'boolean');
    const asset = project.edits.assets?.find(a => a.id === musicClip.assetId && a.kind === 'audio');
    check(asset?.source.kind === 'embedded' && finite(musicClip.startMs, 0, 120000000) && finite(musicClip.offsetMs, 0, asset.source.durationMs!));
    check(finite(musicClip.durationMs, 1, (asset.source.durationMs! - musicClip.offsetMs) / (musicClip.rate || 1) + .001) && musicClip.startMs + musicClip.durationMs <= 120000000 && finite(musicClip.volume, 0, 1));
  }
  if (beats !== undefined) {
    check(Array.isArray(beats) && beats.length <= 10000); let last = -1;
    for (const time of beats) { check(finite(time, 0, 120000000) && time > last); last = time; }
  }
  if (beatSync !== undefined) {
    check(beatSync && typeof beatSync === 'object' && !Array.isArray(beatSync));
    for (const [id, time] of Object.entries(beatSync)) check(project.clips.some(c => c.id === id && c.effect === 'sound') && finite(time, 0, 120000000));
  }
  if (beatOffsets !== undefined) {
    check(beatOffsets && typeof beatOffsets === 'object' && !Array.isArray(beatOffsets));
    for (const [id, time] of Object.entries(beatOffsets)) check(project.segments.some(s => s.id === id) && finite(time, 0, 60000));
  }
  if (beatStarts !== undefined) {
    check(beatStarts && typeof beatStarts === 'object' && !Array.isArray(beatStarts) && Object.keys(beatStarts).length === project.segments.length);
    let previous = -1;
    for (const segment of project.segments) {
      const start = beatStarts[segment.id]; check(finite(start, 0, 120000000 - 60000) && start > previous); previous = start;
    }
  }
}
