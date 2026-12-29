import { tr, locale } from '../lib/i18n.ts';
import { useEffect, useRef } from 'react';
import { readPeak } from '../lib/audio-monitor.ts';
import { toDb } from '../lib/audio-envelope.ts';
import { useEditor } from './store';

export function AudioMeter({ id }: { id: string }) {
  const ref = useRef<HTMLDivElement>(null), playing = useEditor(s => s.playing);
  const master = id === 'master';
  useEffect(() => {
    const el = ref.current!, bars = el.querySelectorAll('i');
    let frame = 0, held = 0, holdUntil = 0, last = 0;
    const update = (time: number) => {
      if (playing) frame = requestAnimationFrame(update);
      if (last && time - last < 30) return;
      last = time;
      const peaks = playing && readPeak(id) || [0, 0];
      const max = Math.max(...peaks);
      if (max >= held || time > holdUntil) { held = max; holdUntil = time + 800; }
      const label = held > .001 ? toDb(held).toFixed(1) : '−∞';
      el.dataset.clip = String(held >= 1);
      el.setAttribute('aria-valuenow', String(Math.max(-60, Math.min(0, toDb(max)))));
      el.setAttribute('aria-valuetext', tr('unit.peak', { value: label }));
      const text = el.querySelector('output');
      if (text && text.textContent !== label) text.textContent = label;
      bars.forEach((bar, i) => {
        const percent = Math.min(100, Math.max(0, (toDb(peaks[i]) + 60) / .6));
        bar.style.clipPath = 'inset(0 ' + (100 - percent) + '% 0 0)';
      });
    };
    update(0);
    return () => cancelAnimationFrame(frame);
  }, [id, playing, locale]);
  return <div className={'audio-meter' + (master ? ' master-meter' : '')} ref={ref} role="meter"
    aria-label={master ? tr('audio.masterLevel') : tr('audio.trackLevel')} aria-valuemin={-60} aria-valuemax={0}
    title={master ? tr('audio.masterPeak') : tr('audio.trackPeak')}>
    <div><i /><i /></div>{master && <><output>−∞</output><span>{tr('unit.db')}</span></>}
  </div>;
}
