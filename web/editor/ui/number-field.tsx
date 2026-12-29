import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { beginEdit, finishEdit } from '../../app/edits.ts';
import { useEditor } from '../store';

export function NumberField({ id, label, value, min, max, step = 1, dragStep = step, digits, mixed = false, disabled = false, change, cancel }: {
  id?: string; label: string; value: number; min: number; max: number; step?: number; dragStep?: number; digits?: number; mixed?: boolean;
  disabled?: boolean; change: (value: number) => void; cancel?: (start: number) => void;
}) {
  const display = mixed ? '' : digits === undefined ? Number(value.toFixed(4)) : value.toFixed(digits);
  const [text, setText] = useState(String(value)), [typing, setTyping] = useState(false), input = useRef<HTMLInputElement>(null);
  const active = useRef<{ kind: 'text' | 'drag'; start: number } | null>(null);
  const drag = useRef<{ startX: number; x: number; value: number; moved: boolean } | null>(null);
  const finish = (rollback = false) => {
    const edit = active.current; active.current = null; drag.current = null; setTyping(false);
    if (edit) { if (rollback) cancel?.(edit.start); finishEdit(rollback); }
  };
  const enter = () => {
    if (active.current?.kind === 'text') return;
    active.current = { kind: 'text', start: value }; setText(String(display)); setTyping(true); beginEdit();
  };
  // Select as soon as the field becomes editable, before the first keystroke.
  useLayoutEffect(() => { if (typing) input.current?.select(); }, [typing]);
  useEffect(() => {
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && drag.current) { event.preventDefault(); event.stopPropagation(); finish(true); } };
    document.addEventListener('keydown', escape, true);
    return () => { document.removeEventListener('keydown', escape, true); if (active.current) finishEdit(true); };
  }, []);
  return <input ref={input} id={id} className="scrub-number" aria-label={label} type="number" readOnly={!typing}
    placeholder={mixed ? '—' : undefined} value={typing ? text : display} min={min} max={max} step={step} disabled={disabled}
    onPointerDown={e => {
      if (e.button !== 0 || !e.currentTarget.readOnly || e.currentTarget.matches(':disabled')) return;
      e.preventDefault(); (document.activeElement as HTMLElement | null)?.blur();
      drag.current = { startX: e.clientX, x: e.clientX, value, moved: false }; e.currentTarget.setPointerCapture(e.pointerId);
    }} onPointerMove={e => {
      const d = drag.current; if (!d) return;
      if (!d.moved) { if (Math.abs(e.clientX - d.startX) < 3) return; d.moved = true; active.current = { kind: 'drag', start: value }; beginEdit(); }
      if (!useEditor.getState().editing) { finish(true); return; }
      // Rounding every pointer delta can leave a tiny trim that drops a beat at time zero.
      const delta = (e.clientX - d.x) * dragStep / 4 * (e.shiftKey ? 10 : e.altKey ? .1 : 1);
      d.value = Math.max(min, Math.min(max, d.value + delta));
      d.x = e.clientX;
      change(Math.max(min, Math.min(max, Number(d.value.toFixed(6)))));
    }} onPointerUp={e => {
      const d = drag.current; if (!d) return;
      drag.current = null;
      if (d.moved) finish(); else { enter(); input.current!.focus(); }
      if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    }} onPointerCancel={() => { if (drag.current) finish(true); }} onLostPointerCapture={() => { if (drag.current) finish(true); }}
    onFocus={() => { if (!drag.current) enter(); }} onChange={e => { setText(e.target.value); const n = e.target.valueAsNumber; if (Number.isFinite(n) && n >= min && n <= max) change(n); }}
    onBlur={e => { const n = e.currentTarget.valueAsNumber; if (active.current?.kind === 'text') finish(!Number.isFinite(n) || n < min || n > max); }}
    onClick={e => { if (e.detail === 0 && !e.currentTarget.matches(':disabled')) enter(); }}
    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { e.preventDefault(); finish(true); e.currentTarget.blur(); } }} />;
}
