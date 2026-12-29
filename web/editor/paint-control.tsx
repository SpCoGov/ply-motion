import { tr, localizedTable } from '../lib/i18n.ts';
import { useState } from 'react';
import type { SquarePaint } from '../lib/types.ts';
import { paintBackground } from '../lib/annotation-paint.ts';
import { solidPaint } from '../lib/annotations.ts';
import { NumberField } from './ui/number-field';
import { MaterialIcon } from './ui/material-icon';
import { ColorField } from './ui/color-field';
import type { ColorPreview } from '../lib/color-preview.ts';

type Mode = SquarePaint['mode'];
const names: Record<Mode, string> = localizedTable(() => ({
  solid: tr('paint.solid'), linear: tr('paint.linear'), radial: tr('paint.radial'), along: tr('paint.along'),
  cycle: tr('paint.cycle'), flow: tr('paint.spin'), rainbow: tr('paint.rainbowCycle'),
}));

function ColorInput({ label, role, value, change, preview }: {
  label: string; role: 'start' | 'end' | 'solid'; value: string; change: (hex: string) => void; preview: (hex?: string) => ColorPreview | undefined;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const hex = draft !== null ? '#' + draft.trim().replace(/^#/, '') : value;
  const valid = /^#[a-f\d]{6}$/i.test(hex);
  return <label className="paint-color">{tr(role === 'start' ? 'paint.first' : role === 'end' ? 'paint.last' : 'paint.color')}
    <ColorField label={label} value={value} change={change} preview={hex => { setDraft(hex); return preview(hex); }}
      reset={() => { setDraft(null); preview(); }} />
    <input type="text" className="hex-field" aria-label={tr('paint.hex', { label })} value={draft ?? value} spellCheck={false}
      aria-invalid={!valid} maxLength={7} onChange={e => setDraft(e.target.value)}
      onFocus={e => e.target.select()} onKeyDown={e => {
        if (e.key === 'Escape') { e.preventDefault(); setDraft(null); }
        if (e.key === 'Enter' && valid) e.currentTarget.blur();
      }}
      onBlur={() => { if (valid && hex !== value) change(hex.toLowerCase()); setDraft(null); }} />
  </label>;
}

type Props = {
  paintId: string;
  label: string; value?: SquarePaint; fallback?: string | SquarePaint; opacity?: number; automatic?: string; along?: boolean;
  change: (value?: SquarePaint) => void;
};

const modes = Object.keys(names) as Mode[];
const shortNames: Record<Mode, string> = localizedTable(() => ({
  solid: tr('paint.solid'), linear: tr('easing.linear'), radial: tr('paint.radialShort'), along: tr('paint.alongShort'), cycle: tr('paint.cycleShort'), flow: tr('transform.rotation'), rainbow: tr('paint.rainbow'),
}));

export function Swatch({ background, opacity = 1, className }: { background: string; opacity?: number; className: string }) {
  return <svg className={className} style={{ background, opacity }} aria-hidden="true">
    <rect width="100%" height="100%" rx="2" fill="none" stroke="#ffffff24" />
  </svg>;
}

function modeSample(mode: Mode, a: string, b: string) {
  switch (mode) {
    case 'solid': return a;
    case 'linear': return `linear-gradient(95deg,${a},${b})`;
    case 'radial': return `radial-gradient(circle,${a},${b})`;
    case 'along': return `linear-gradient(90deg,${a} 30%,transparent 30% 35%,color-mix(in srgb,${a},${b}) 35% 65%,transparent 65% 70%,${b} 70%)`;
    case 'cycle': return `linear-gradient(115deg,${a} 47%,transparent 47% 53%,${b} 53%)`;
    case 'flow': return `conic-gradient(from 40deg,${a},${b},${a})`;
    case 'rainbow': return 'linear-gradient(105deg,#ff635e,#f5d24d,#5bdea0,#50acff,#aa79fa)';
  }
}

export function PaintControl({ label, paintId, value, fallback = '#4da3ff', opacity = 1, automatic, along = false, change }: Props) {
  const [draft, setDraft] = useState<Partial<SquarePaint>>();
  const base = value || (typeof fallback === 'string' ? solidPaint(fallback, opacity) : fallback);
  const paint = { ...base, ...draft };
  const preview = (fields?: Partial<SquarePaint>): ColorPreview | undefined => {
    setDraft(fields);
    return fields && { kind: 'paint', key: paintId, value: { ...base, ...fields } };
  };
  const update = (fields: Partial<SquarePaint>) => change({ ...paint, ...fields });
  const two = ['linear', 'radial', 'along', 'cycle', 'flow'].includes(paint.mode);
  const yellow = parseInt(paint.color.slice(1, 3), 16) > 190 && parseInt(paint.color.slice(3, 5), 16) > 170;
  const endColor = paint.endColor || (yellow ? '#4da3ff' : '#ffd057');
  return <div className="paint-control" role="group" aria-label={tr('paint.mode', { label })}>
    <div className="paint-header">
      <span className="paint-chip" style={{ background: paint.mode === 'along'
        ? modeSample('along', paint.color, endColor) : paintBackground(paint, 0), opacity: paint.opacity }} />
      <span>{label}</span>
      {value && <small>{names[paint.mode]}</small>}
      {automatic && <button type="button" className="paint-auto" aria-pressed={!value}
        aria-label={tr('paint.reset', { label })} title={tr(value ? 'paint.restore' : 'paint.current', { automatic })}
        onClick={() => { if (value) change(); }}>
        <MaterialIcon name={value ? 'restart_alt' : 'check'} size={14} />{automatic}</button>}
    </div>
    <div className="paint-modes">
      {modes.filter(m => along || m !== 'along').map(mode =>
        <button key={mode} type="button" className="anno-option" data-mode={mode} aria-label={names[mode]} title={names[mode]}
          aria-pressed={value?.mode === mode} onClick={() => { if (mode !== value?.mode) update({ mode, endColor }); }}>
          <Swatch className="mode-swatch" background={modeSample(mode, paint.color, endColor)} />{shortNames[mode]}
        </button>)}
    </div>
    {value && <div className="paint-values">
      {paint.mode !== 'rainbow' && <ColorInput role={two ? 'start' : 'solid'} label={tr(two ? 'paint.startFor' : 'paint.colorFor', { label })} value={base.color}
        preview={color => preview(color ? { color } : undefined)} change={color => update({ color })} />}
      {two && <ColorInput role="end" label={tr('paint.endFor', { label })} value={base.endColor!}
        preview={endColor => preview(endColor ? { endColor } : undefined)} change={endColor => update({ endColor })} />}
      {['linear', 'flow'].includes(paint.mode) && <label>{tr('paint.angle')}<NumberField label={tr('paint.angleFor', { label })} min={-360} max={360} value={paint.angle ?? 90} change={angle => update({ angle })} /></label>}
      {['flow', 'rainbow', 'cycle'].includes(paint.mode) && <label>{tr('paint.period')}<NumberField label={tr('paint.periodFor', { label })} min={100} max={60000} step={25} value={paint.periodMs ?? 1200} change={periodMs => update({ periodMs })} /></label>}
      <label>{tr('transform.opacityPercent')}<NumberField label={tr('paint.opacityFor', { label })} min={0} max={100} value={paint.opacity * 100} change={v => update({ opacity: v / 100 })} /></label>
    </div>}
  </div>;
}
