import { tr } from './i18n.ts';
import { scheduleStretch, type ScheduledAudio } from './audio-stretch.ts';
import { dbGain, fadeAt, fadePoints, levelAt, MUSIC, SFX } from './audio-envelope.ts';
import type { SoundKind, SoundCue, Project, Edits } from './types.ts';
export type SoundBuffers = Partial<Record<string, AudioBuffer>>;
declare const __CHESSCOM_SOUNDS__: Record<SoundKind, string>;

const importedBuffers = new Map<string, { data: string; promise: Promise<AudioBuffer> }>();
export function activeAudioIds(edits: Edits) {
  return new Set([edits.music?.assetId, ...edits.audioClips?.map(c => c.assetId) || [],
    ...Object.values(edits.pieceAssets || {}).flatMap(s => [s?.move, s?.capture])].filter((id): id is string => !!id));
}
export function allowsLongAudio(edits: Edits, id: string) {
  return edits.music?.assetId === id || !!edits.library?.includes(id) || !!edits.audioClips?.some(c => c.assetId === id);
}

export async function customBuffers(project: Project, signal?: AbortSignal, verify?: Set<string>): Promise<SoundBuffers> {
  let decoder: OfflineAudioContext | undefined;
  const assets = (project.edits.assets || []).filter(a => a.kind === 'audio');
  const ids = activeAudioIds(project.edits);
  for (const id of importedBuffers.keys()) if (!ids.has(id)) importedBuffers.delete(id);
  const buffers: SoundBuffers = {};
  // Validate library-only files sequentially when opening the project. Holding
  // all their decoded samples during playback can cost hundreds of MB per file.
  for (const asset of assets) {
    if (verify ? !verify.has(asset.id) : !ids.has(asset.id)) continue;
    signal?.throwIfAborted();
    if (asset.source.kind !== 'embedded') throw new Error(tr('audio.invalidSource'));
    const { data, name, durationMs } = asset.source;
    let cached = importedBuffers.get(asset.id);
    if (cached?.data !== data) {
      const ctx = decoder ??= new OfflineAudioContext(1, 1, 48000);
      const promise = fetch(data).then(response => response.arrayBuffer()).then(bytes => ctx.decodeAudioData(bytes))
        .catch(() => { importedBuffers.delete(asset.id); throw new Error(tr('audio.decodeEffect', { name })); });
      cached = { data, promise };
      if (ids.has(asset.id)) importedBuffers.set(asset.id, cached);
    }
    const buffer = await cached.promise; signal?.throwIfAborted();
    if (buffer.duration <= 0 || buffer.duration > (allowsLongAudio(project.edits, asset.id) ? 600 : 60) || Math.abs(buffer.duration * 1000 - durationMs!) > 1) throw new Error(tr('audio.invalidDuration', { name }));
    if (!verify) buffers[asset.id] = buffer;
  }
  return buffers;
}

// Share the same decoded samples across the timeline, playback, audition and export.
let defaultBuffers: Promise<SoundBuffers> | undefined;
async function loadChesscomSounds(): Promise<SoundBuffers> {
  const ctx = new OfflineAudioContext(1, 1, 48000);
  const decode = (kind: SoundKind) => ctx.decodeAudioData(Uint8Array.from(atob(__CHESSCOM_SOUNDS__[kind]), c => c.charCodeAt(0)).buffer);
  const [move, capture] = await Promise.all([decode('move'), decode('capture')]);
  return { move, capture };
}

export async function soundBuffers(project: Project, signal?: AbortSignal): Promise<SoundBuffers> {
  signal?.throwIfAborted();
  defaultBuffers ??= loadChesscomSounds().catch(error => { defaultBuffers = undefined; throw error; });
  const [defaults, custom] = await Promise.all([defaultBuffers, customBuffers(project, signal)]);
  signal?.throwIfAborted();
  return { ...defaults, ...custom };
}

export function scheduleSound(ctx: BaseAudioContext, buffer: AudioBuffer, at: number, duration = buffer.duration, offset = 0, volume = 1, rate = 1, destination: AudioNode = ctx.destination): AudioBufferSourceNode | null {
  const length = Math.min(duration * rate, buffer.duration - offset);
  if (length <= 0 || volume === 0) return null;
  const source = ctx.createBufferSource(); source.buffer = buffer;
  if (rate !== 1) source.playbackRate.value = rate;
  const gain = volume === 1 ? null : ctx.createGain();
  if (gain) { gain.gain.value = volume; source.connect(gain).connect(destination); } else source.connect(destination);
  source.start(at, offset, length); source.onended = () => { source.disconnect(); gain?.disconnect(); }; return source;
}

// Web Audio owns cue timing, including cues crossed while the UI thread is busy.
export function scheduleSounds(ctx: BaseAudioContext, cues: SoundCue[], fromMs: number, untilMs: number,
  buffers: SoundBuffers, speed = 1, start = ctx.currentTime,
  output?: (id: string) => AudioNode): ScheduledAudio[] {
  if (cues.some(cue => (output || !cue.muted) && !buffers[cue.assetId || cue.kind])) throw new Error(tr('audio.missing'));
  const sources: ScheduledAudio[] = [];
  for (const cue of cues) {
    if (cue.muted && !output) continue;
    const begin = Math.max(cue.at, fromMs), end = Math.min(cue.at + cue.durationMs, untilMs);
    if (end <= begin) continue;
    let dest = output?.(cue.trackId ?? (cue.kind === 'music' ? MUSIC : SFX)) ?? ctx.destination;
    const first = begin - cue.at, last = end - cue.at, anchor = start + (begin - fromMs) / 1000 / speed;
    const nodes: GainNode[] = [];
    // Independent gain stages preserve the product of a fade and an animated
    // volume line, including a seek into the middle of either ramp.
    const automate = (points: number[], value: (time: number) => number) => {
      const node = ctx.createGain();
      node.connect(dest); dest = node; nodes.push(node);
      node.gain.setValueAtTime(value(first), anchor);
      for (const t of [...new Set([...points.filter(t => t > first && t < last), last])])
        node.gain.linearRampToValueAtTime(value(t), anchor + (t - first) / 1000 / speed);
    };
    if (cue.fadeInMs || cue.fadeOutMs)
      automate(fadePoints(cue, cue.durationMs), t => fadeAt(cue, cue.durationMs, t));
    if (cue.volumeKeys?.length) automate(cue.volumeKeys.map(k => k.time), t => levelAt(cue, t));
    const volume = dbGain(cue.gainDb) * (cue.volumeKeys?.length ? 1 : cue.volume ?? 1);
    const rate = (cue.rate ?? 1) * (cue.kind === 'music' ? speed : 1);
    const offset = (cue.offsetMs || 0) / 1000 + first / 1000 * rate / speed;
    const input = buffers[cue.assetId || cue.kind]!;
    const play = (end - begin) / 1000 / speed;
    const source = cue.preservePitch !== false && Math.abs(rate - 1) > 1e-8
      ? scheduleStretch(ctx, input, dest, anchor, (cue.offsetMs || 0) / 1000, cue.durationMs * rate / 1000 / speed,
        rate, first / 1000 / speed, play, volume)
      : scheduleSound(ctx, input, anchor, play, offset, volume, rate, dest);
    const release = () => nodes.forEach(n => n.disconnect());
    if (source) {
      if (nodes.length) source.addEventListener('ended', release, { once: true });
      sources.push(source);
    } else release();
  }
  return sources;
}

const envelopes = new WeakMap<AudioBuffer, { samples: Float32Array; peak: number; stride: number }>();
// Sample the source on the clip's time scale; extending a clip adds silence.
export function waveformPath(buffer: AudioBuffer | undefined, durationMs: number, width: number, offsetMs = 0): string {
  let path = `M0 13H${width.toFixed(2)}`;
  if (!buffer) return path;
  let envelope = envelopes.get(buffer);
  if (!envelope) {
    const stride = 128;
    const samples = new Float32Array(Math.ceil(buffer.length / stride)); let peak = 0;
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const source = buffer.getChannelData(channel);
      for (let i = 0; i < source.length; i++) { const amplitude = Math.abs(source[i]); samples[Math.floor(i / stride)] = Math.max(samples[Math.floor(i / stride)], amplitude); peak = Math.max(peak, amplitude); }
    }
    envelope = { samples, peak, stride }; envelopes.set(buffer, envelope);
  }
  const { samples, peak, stride } = envelope, columns = Math.max(1, Math.ceil(width));
  if (!peak) return path;
  const sources = Array.from({ length: buffer.numberOfChannels }, (_, channel) => buffer.getChannelData(channel));
  const step = durationMs / 1000 * buffer.sampleRate / columns, offset = offsetMs / 1000 * buffer.sampleRate;
  for (let column = 0; column < columns; column++) {
    let amplitude = 0;
    // Use cached peaks only for whole blocks so zooming and trimming cannot smear nearby attacks.
    for (let i = Math.max(0, Math.floor(offset + column * step)), end = Math.min(buffer.length, Math.ceil(offset + (column + 1) * step)); i < end;) {
      if (i % stride === 0 && i + stride <= end) { amplitude = Math.max(amplitude, samples[i / stride]); i += stride; }
      else { for (const source of sources) amplitude = Math.max(amplitude, Math.abs(source[i])); i++; }
    }
    if (amplitude) {
      const height = 11 * amplitude / peak;
      path += `M${((column + .5) * width / columns).toFixed(2)} ${(13 - height).toFixed(2)}V${(13 + height).toFixed(2)}`;
    }
  }
  return path;
}
