import { tr } from '../lib/i18n.ts';
import { useEffect, useRef } from 'react';
import { beginEdit, editProject, finishEdit } from '../app/edits.ts';
import { clipTimeLimit, ease, editable } from '../lib/editing.ts';
import type { Clip } from '../lib/types.ts';
import { useEditor } from './store';
import { NumberField } from './ui/number-field';

export function ClipTiming({ clip, prefix = tr('clip.name') }: { clip: Clip; prefix?: string }) {
  if (!editable(clip)) return <p className="muted">{clip.spanControlled ? tr('clip.followMarker') : tr('clip.followGame')}</p>;
  const limit = clipTimeLimit(clip);
  return <>
    <label>{tr('unit.msField', { label: clip.moveId === null ? tr('timing.globalStart') : tr('timing.start') })}<NumberField label={tr('timing.startFor', { label: prefix })} value={clip.startMs} min={0} max={limit - clip.durationMs}
      change={value => editProject(e => { (e.clips[clip.id] ||= {}).startMs = value; })} /></label>
    <label>{tr('timing.durationMs')}<NumberField label={tr('timing.durationFor', { label: prefix })} value={clip.durationMs} min={1} max={Math.min(60000, limit - clip.startMs)}
      change={value => editProject(e => { (e.clips[clip.id] ||= {}).durationMs = value; })} /></label>
    {clip.effect !== 'sound' && <>
      <label>{tr('clip.easing')}<select aria-label={tr('clip.easingFor', { label: prefix })} value={Array.isArray(clip.easing) ? 'bezier' : clip.easing || 'default'} onChange={e => editProject(edits => {
        const patch = edits.clips[clip.id] ||= {};
        if (e.target.value === 'default') delete patch.easing;
        else patch.easing = e.target.value === 'bezier' ? [.25, .1, .25, 1] : e.target.value === 'hold' ? 'hold' : 'linear';
      })}>
        <option value="default">{tr('easing.original')}</option><option value="linear">{tr('easing.linear')}</option><option value="hold">{tr('easing.hold')}</option><option value="bezier">{tr('easing.bezier')}</option>
      </select></label>
      {Array.isArray(clip.easing) && <Bezier value={clip.easing} change={value => editProject(e => { (e.clips[clip.id] ||= {}).easing = value; })} />}
    </>}
  </>;
}

function Bezier({ value, change }: { value: number[]; change: (v: number[]) => void }) {
  const drag = useRef<{ index: number; value: number[] } | null>(null);
  const xy = (x: number, y: number) => `${20 + x * 260},${100 - y * 60}`;
  const finish = (cancel = false) => { if (drag.current) { drag.current = null; finishEdit(cancel); } };
  useEffect(() => () => finish(true), []);
  return <div className="bezier"><span className="muted">{tr('easing.graph')}</span><svg viewBox="0 0 300 140" aria-label={tr('easing.bezierTitle')} onPointerMove={e => {
    if (!drag.current || !useEditor.getState().editing) return;
    const r = e.currentTarget.getBoundingClientRect(), next = [...drag.current.value], i = drag.current.index;
    next[i] = Math.max(0, Math.min(1, ((e.clientX - r.left) / r.width * 300 - 20) / 260));
    next[i + 1] = Math.max(-10, Math.min(10, (100 - (e.clientY - r.top) / r.height * 140) / 60)); change(next);
  }} onPointerUp={() => finish()} onPointerCancel={() => finish(true)} onLostPointerCapture={() => finish(true)}>
    <path d="M20 100H280 M20 40H280" stroke="#404040" />
    <polyline points={Array.from({ length: 81 }, (_, i) => xy(i / 80, ease(i / 80, value))).join(' ')} fill="none" stroke="var(--accent)" strokeWidth="2" />
    <path d={`M20 100L${xy(value[0], value[1])} M280 40L${xy(value[2], value[3])}`} stroke="#8a8a8a" />
    {[0, 2].map(i => <circle key={i} cx={20 + value[i] * 260} cy={100 - value[i + 1] * 60} r="5" fill="var(--accent)" aria-label={tr('easing.point', { index: i / 2 + 1 })} onPointerDown={e => { if (e.currentTarget.closest('fieldset:disabled')) return; e.preventDefault(); beginEdit(); drag.current = { index: i, value }; e.currentTarget.ownerSVGElement!.setPointerCapture(e.pointerId); }} />)}
  </svg><div className="bezier-values">{['X1', 'Y1', 'X2', 'Y2'].map((label, i) => <label key={label}>{label}<NumberField label={tr('easing.coordinate', { label })} value={value[i]} min={i % 2 ? -10 : 0} max={i % 2 ? 10 : 1} step={.01} change={n => change(value.map((v, j) => i === j ? n : v))} /></label>)}</div></div>;
}
