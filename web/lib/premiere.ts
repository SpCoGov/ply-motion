import { tr } from './i18n.ts';
import { audioTrackIds, MUSIC, SFX } from './audio-envelope.ts';
import { projectSounds } from './project.ts';
import type { Project, SoundCue, VideoSettings } from './types.ts';
import type { VideoSchedule } from './video.ts';
import type { exportSpan } from './work-area.ts';

type Cut = { start: number; name: string };
type AudioCut = Cut & { end: number; cue: SoundCue };
type Lane = { name: string; clips: AudioCut[] };

// Use the same frame clock as the renderer. The first sample at or after a
// move belongs to that move, including when the in point bisects a segment.
export function premiereTimeline(name: string, project: Project, schedule: VideoSchedule,
  span: ReturnType<typeof exportSpan>, settings: VideoSettings, script = false) {
  const { fps, speed } = settings;
  const frame = (ms: number) => (ms - span.start) * fps / (1000 * speed);
  const video: Cut[] = [{ start: 0, name: tr('board.initialPosition') }];
  for (const { start: time, move } of schedule.clips) {
    const start = Math.max(0, Math.ceil(frame(time * speed) - 1e-7));
    if (start >= span.frames) break;
    const name = move.moveNo + (move.color === 'w' ? '. ' : '... ') + move.san;
    if (video.at(-1)!.start === start) video.at(-1)!.name = name;
    else video.push({ start, name });
  }
  const beats = (project.edits.beats ?? []).flatMap((ms, index) => ms >= span.start && ms < span.end
    ? [{ start: Math.min(span.frames - 1, Math.round(frame(ms))), name: tr('beat.name') + ' ' + (index + 1) }] : []);

  const groups = new Map<string, Lane[]>();
  if (settings.sound) {
    const assets = new Map(project.edits.assets?.map(asset => [asset.id, asset.source]));
    for (const cue of projectSounds(project)) {
      if (cue.muted || cue.at >= span.end || cue.at + cue.durationMs <= span.start) continue;
      const track = cue.trackId ?? (cue.kind === 'music' ? MUSIC : SFX);
      const asset = cue.assetId && assets.get(cue.assetId);
      const name = asset && asset.kind === 'embedded' ? asset.name :
        cue.kind === 'capture' ? tr('audio.captureSound') : cue.kind === 'move' ? tr('audio.moveSound') : tr('music.name');
      // WAVs include sub-frame leading/trailing silence. Never shorten a cue
      // or overwrite another clip to make two frame-rounded edges fit.
      const start = Math.max(0, Math.floor(frame(cue.at) + 1e-7));
      const end = Math.min(span.frames, Math.ceil(frame(cue.at + cue.durationMs) - 1e-7));
      if (end <= start) continue;
      let lanes = groups.get(track);
      if (!lanes) groups.set(track, lanes = []);
      let lane = lanes.find(l => l.clips.at(-1)!.end <= start);
      if (!lane) {
        const label = track === SFX ? tr('audio.effects') : track === MUSIC ? tr('music.name') :
          project.edits.audioTracks?.find(t => t.id === track)?.name ?? tr('audio.name');
        lane = { name: lanes.length ? label + ' ' + (lanes.length + 1) : label, clips: [] };
        lanes.push(lane);
      }
      lane.clips.push({ name, start, end, cue });
    }
  }
  const lanes = audioTrackIds(project.edits).flatMap(id => groups.get(id) ?? []);
  const audio = lanes.map(({ name, clips }) => ({ name, clips: clips.map(({ name, start, end }) => ({ name, start, end })) }));
  const renders = lanes.flatMap(lane => lane.clips);
  return { sequence: { name: name.replace(/\.plymotion$/i, '') || 'PlyMotion', script, video, audio, beats }, renders };
}
