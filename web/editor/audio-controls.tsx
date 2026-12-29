import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { editProject } from '../app/edits.ts';
import { changeAudioRate, writeAudio, type AudioItem } from '../lib/audio-edit.ts';
import { fadeAt, fadePoints, levelAt, setVolumeKey, toDb } from '../lib/audio-envelope.ts';
import type { AudioEnvelope } from '../lib/types.ts';
import { useEditor } from './store';
import { NumberField } from './ui/number-field';
import { KeyframeIcon } from './ui/keyframe-icon';
import { Button } from './ui/button';
import { SaveDialogActions } from './ui/dialog-actions';

export const gainText = (value: number) => tr('unit.decibels', { value: value > 0 ? toDb(value).toFixed(1) : '−∞' });
export const volumeY = (v: number) => 88 - 76 * v;
export const volumeAtY = (v: number) => Math.max(0, Math.min(1, (88 - v * 100) / 76));

export function AudioLevelField({ id, mix, start, duration }: { id?: string; mix?: AudioEnvelope; start: number; duration: number }) {
  const animated = !!mix?.volumeKeys?.length;
  const time = useEditor(s => animated ? Math.min(duration, Math.max(0, s.timeMs - start)) : 0);
  const label = id ? tr('audio.sfxVolume') : tr('audio.musicVolume');
  return <label title={animated ? tr('audio.adjustKey') : label}>
    {id ? label : tr('audio.volume')}{animated && tr('keyframe.suffix')}
    <NumberField label={label} value={levelAt(mix || {}, time)} min={0} max={1} step={.05}
      change={value => editProject(e => {
        const next = id ? ((e.audio ||= {})[id] ||= {}) : e.music!;
        if (animated) setVolumeKey(next, { time, value }); else next.volume = value;
      })} />
  </label>;
}

export function AudioHandles({ clip, width }: { clip: AudioItem; width: number }) {
  const { mix, durationMs: duration } = clip;
  const x = (t: number) => 100 * t / duration;
  const pts = [0, ...(mix.volumeKeys || []).map(k => k.time).filter(t => t > 0 && t < duration), duration];
  const curve = pts.map(t => x(t) + ',' + volumeY(levelAt(mix, t))).join(' ');
  const fade = fadePoints(mix, duration).map(t => x(t) + ',' + (1 - fadeAt(mix, duration, t)) * 100).join(' ');
  return <>
    <svg className="audio-curves" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
      {(mix.fadeInMs || mix.fadeOutMs) ? <polygon points={'0,0 ' + fade + ' 100,0'} /> : null}
      <polyline className="audio-volume" points={curve} />
      <polyline className="volume-hit" data-audio-action="volume" points={curve}>
        <title>{tr('audio.volumeHint')}</title>
      </polyline>
    </svg>
    {mix.volumeKeys?.map((k, i) => k.time <= duration && <Button key={i} variant="plain" className="audio-key"
      data-audio-action="key" data-index={i} icon={<KeyframeIcon size={10} />} aria-label={tr('audio.volumeKey', { index: i + 1 })}
      title={tr('audio.deleteKeyHint', { gain: gainText(k.value), time: (k.time / 1000).toFixed(3) })}
      style={{ left: x(k.time) + '%', top: volumeY(k.value) + '%' }} />)}
    {width >= 26 && (['fadeInMs', 'fadeOutMs'] as const).map(k => {
      const pct = Math.min(100, x(mix[k] ?? 0));
      const label = k === 'fadeInMs' ? tr('audio.fadeIn') : tr('audio.fadeOut');
      return <Button key={k} variant="plain" role="slider" aria-label={tr('timing.durationFor', { label })} aria-valuemin={0}
        aria-valuemax={duration} aria-valuenow={mix[k] || 0} title={tr('audio.clearFadeHint', { label, time: ((mix[k] || 0) / 1000).toFixed(3) })}
        className="audio-fade" data-audio-action={k} data-set={!!mix[k]}
        style={{ [k === 'fadeInMs' ? 'left' : 'right']: 'clamp(5px, calc(' + pct + '% - 5px), 100% - 15px)' }}
        icon={<KeyframeIcon size={9} />} />;
    })}
  </>;
}

export function AudioDialog({ clip, speed, close }: { clip: AudioItem; speed: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [project] = useState(() => useEditor.getState().project);
  const [value, set] = useState(String(speed ? (clip.mix.rate ?? 1) * 100 : clip.mix.gainDb ?? 0));
  const [preservePitch, setPreservePitch] = useState(clip.mix.preservePitch !== false);
  const [error, setError] = useState('');
  const [duration, setDuration] = useState((clip.durationMs / 1000).toFixed(4));
  const source = clip.durationMs * (clip.mix.rate ?? 1);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')!.select();
  }, []);
  const num = Number(value);
  const valid = value !== '' && Number.isFinite(num) && (speed ? num >= 10 && num <= 800 && Number(duration) > 0 : num >= -60 && num <= 36);
  const label = speed ? tr('audio.speedDuration') : tr('audio.gain');
  return <dialog ref={dialog} className="audio-dialog" aria-label={label} onClose={close}
    onPointerDown={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()}>
    <form onSubmit={e => {
      e.preventDefault();
      if (!valid) return;
      if (useEditor.getState().project !== project) return setError(tr('audio.selectAgain'));
      const result = editProject(edits => {
        const next = speed ? changeAudioRate(clip, num / 100) : { ...clip, mix: { ...clip.mix, gainDb: num } };
        if (speed) next.mix.preservePitch = preservePitch;
        writeAudio(edits, next, clip);
      });
      if (result) setError(result); else dialog.current?.close();
    }}>
      <h2>{label}</h2>
      <p>{clip.name}</p>
      <label>{speed ? tr('audio.speedPercent') : tr('audio.gainDb')}
        <input type="number" min={speed ? 10 : -60} max={speed ? 800 : 36} step="any" value={value}
          onChange={e => {
            const text = e.target.value; set(text);
            if (speed) setDuration(Number(text) > 0 ? (source / Number(text) / 10).toFixed(4) : '');
          }} /></label>
      {speed && <label>{tr('audio.durationSeconds')}<input type="number" min={.001} step="any" value={duration} onChange={e => {
        const text = e.target.value; setDuration(text);
        set(Number(text) > 0 ? String(source / Number(text) / 10) : '');
      }} /></label>}
      {speed && <label className="audio-pitch"><input type="checkbox" checked={preservePitch} onChange={e => setPreservePitch(e.target.checked)} />{tr('audio.keepPitch')}</label>}
      {error && <p role="alert">{error}</p>}
      <SaveDialogActions onClose={() => dialog.current?.close()} saveDisabled={!valid} saveLabel={tr('common.apply')} />
    </form>
  </dialog>;
}
