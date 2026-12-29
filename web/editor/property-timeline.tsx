import { tr } from '../lib/i18n.ts';
import type { PointerEvent, ReactNode } from 'react';
import { seekTime } from '../app/transport.ts';
import { snapTime } from '../lib/playback.ts';
import { Button } from './ui/button';
import { KeyframeIcon } from './ui/keyframe-icon';
import { TimelineScrollbar } from './timeline-scrollbar';

type TimeRange = { from: number; to: number; total: number };

export function KeyframeNavigation({ label, times, time, navigate, record, disabled, recordTitle }: {
  label: string | { previous: string; record: string; next: string };
  times: number[]; time: number; navigate: (time: number) => void; record: () => void; disabled: boolean; recordTitle?: string;
}) {
  const names = typeof label === 'string' ? {
    previous: tr('keyframe.previousFor', { label }), record: tr('keyframe.addFor', { label }), next: tr('keyframe.nextFor', { label }),
  } : label;
  let previous: number | undefined, next: number | undefined, current = false;
  for (const at of times) {
    if (at < time - .0001) previous = at;
    else if (at > time + .0001) { next = at; break; }
    else if (Math.abs(at - time) < .0001) current = true;
  }
  return <span className="keyframe-navigation">
    <Button icon="skip_previous" size="sm" title={tr('keyframe.jumpPrevious')} aria-label={names.previous} disabled={previous === undefined} onClick={() => navigate(previous!)} />
    <Button icon={<KeyframeIcon />} size="sm" title={recordTitle ?? tr('keyframe.addAtPlayhead')} aria-label={names.record} disabled={disabled} aria-pressed={current} onClick={record} />
    <Button icon="skip_next" size="sm" title={tr('keyframe.jumpNext')} aria-label={names.next} disabled={next === undefined} onClick={() => navigate(next!)} />
  </span>;
}

export function PropertyTimeHeader({ label, time, from, to, total, fps, reset, children }: TimeRange & {
  label: string; time: number; fps: number; reset: () => void; children?: ReactNode;
}) {
  return <div className="effect-header inspector-row">
    <div className="effect-header-values">
      {children}
      <output aria-label={tr('keyframe.timeFor', { label })}>{tr('unit.shortSeconds', { value: (time / 1000).toFixed(3) })}</output>
      <Button icon="refresh" variant="ghost" size="sm" aria-label={tr('timeline.showFull', { label })} title={tr('timeline.showRange')} onClick={reset} />
    </div>
    <PropertyTimeRuler label={tr('timeline.rulerFor', { label })} time={time} from={from} to={to} total={total} fps={fps} />
  </div>;
}

export function PropertyTimeRange({ label, controls, total, from, to, minSpan, setRange }: TimeRange & {
  label: string; controls: string; minSpan: number; setRange: (range: number[]) => void;
}) {
  return <div className="inspector-row effect-range"><span />
    <TimelineScrollbar label={label} controls={controls} total={total} from={from} to={to} minSpan={minSpan} onChange={(a, b) => setRange([a, b])} />
  </div>;
}

function PropertyTimeRuler({ label, time, from, to, total, fps }: TimeRange & { label: string; time: number; fps: number }) {
  const scrub = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = from + ((e.clientX - r.left) / r.width * 300 - 12) / 276 * (to - from);
    seekTime(t <= from ? from : t >= to ? to : Math.max(from, Math.min(to, snapTime(t, fps))));
  };
  const step = 10 ** Math.floor(Math.log10((to - from) / 4)), tick = [1, 2, 5, 10].map(n => n * step).find(n => n >= (to - from) / 4)!;
  const ticks = Array.from({ length: Math.floor((to - from) / tick) + 2 }, (_, i) => (Math.ceil(from / tick) + i) * tick).filter(t => t <= to);
  return <div className="effect-ruler effect-time-cell" role="slider" tabIndex={0} aria-label={label} aria-valuemin={0} aria-valuemax={total} aria-valuenow={time} aria-valuetext={tr('time.secondsLabel', { value: (time / 1000).toFixed(3) })}
    onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); e.currentTarget.setPointerCapture(e.pointerId); scrub(e); }} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) scrub(e); }}
    onPointerUp={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId); }}
    onKeyDown={e => { const delta = { ArrowLeft: -1000 / fps, ArrowRight: 1000 / fps, Home: -time, End: total - time }[e.key]; if (delta !== undefined) { e.preventDefault(); e.stopPropagation(); seekTime(time + delta); } }}>
    {ticks.map(t => <span key={t} className="effect-tick" data-end={t > from + (to - from) * .85}
      style={{ left: `${4 + (t - from) / (to - from) * 92}%` }}>{tr('unit.shortSeconds', { value: Number((t / 1000).toFixed(3)) })}</span>)}
    <PropertyPlayhead time={time} from={from} to={to} />
  </div>;
}

export function PropertyPlayhead({ time, from, to }: { time: number; from: number; to: number }) {
  return <div className="effect-playhead" hidden={time < from || time > to} style={{ left: `${4 + (time - from) / (to - from) * 92}%` }} />;
}
