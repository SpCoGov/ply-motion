import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import { message } from '../app/dom.ts';
import { editProject } from '../app/edits.ts';
import { MAX_TIMELINE_MS } from '../lib/annotations';
import { prepareRipple } from '../lib/ripple';
import { useEditor } from './store';
import { Button } from './ui/button';
import { Action } from './ui/context-menu';
import { SaveDialogActions } from './ui/dialog-actions';
import './move-pause.css';

export function PauseActions({ index, open }: { index: number; open: () => void }) {
  const ripple = prepareRipple(useEditor.getState().project, index);
  return <>
    <Action icon="pause" label={tr('pause.settingsDialog')} disabled={!!ripple.locked} run={open} />
    {ripple.pause > 0 && <Action icon="restart_alt" label={tr('pause.remove')} disabled={!!ripple.locked} run={() => {
      if (!editProject(edits => ripple.apply(edits, 0))) message(tr('pause.removed'));
    }} />}
  </>;
}

type Unit = 'seconds' | 'frames' | 'ms';
export function MovePauseDialog({ index, onClose }: { index: number; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [{ project, moves }] = useState(() => useEditor.getState());
  const [ripple] = useState(() => prepareRipple(project, index));
  const [unit, setUnit] = useState<Unit>('seconds');
  const [value, setValue] = useState(String(Number((ripple.pause / 1000).toFixed(9))));
  const [error, setError] = useState('');
  const fps = project.output.fps;
  const factor = { seconds: 1000, frames: 1000 / fps, ms: 1 };
  const ms = Number(value) * factor[unit];
  const valid = value.trim() && Number.isFinite(ms) && ms >= 0 && ms <= MAX_TIMELINE_MS && (unit !== 'frames' || Number.isInteger(Number(value)));
  const display = (time: number, u: Unit) => String(Number((time / factor[u]).toFixed(u === 'frames' ? 0 : 9)));
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.querySelector('input')!.select();
  }, []);
  const close = () => dialog.current!.close();
  return <dialog className="move-pause" ref={dialog} aria-labelledby="pause-title" onClose={onClose}
    onPointerDown={e => e.stopPropagation()} onContextMenu={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
    <form onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      const state = useEditor.getState();
      if (project !== state.project || state.editing || state.fileBusy) { setError(tr('pause.changed')); return; }
      const failure = editProject(edits => ripple.apply(edits, ms));
      if (failure) setError(failure); else close();
    }}>
      <h2 id="pause-title">{tr('pause.settings')}</h2>
      <p>{tr('chess.moveLabel', { ply: index + 1, san: moves[index].san })}　{index === 0 ? tr('pause.opening') : tr('pause.before')}</p>
      <div className="pause-input">
        <input type="number" required aria-label={tr('pause.duration')} min={0} max={MAX_TIMELINE_MS / factor[unit]}
          step={unit === 'frames' ? 1 : 'any'} value={value} onChange={e => { setValue(e.target.value); setError(''); }} />
        <select aria-label={tr('pause.unit')} value={unit} onChange={e => {
          const next = e.target.value as Unit;
          setValue(display(valid ? ms : ripple.pause, next)); setUnit(next); setError('');
        }}>
          <option value="seconds">{tr('unit.seconds')}</option><option value="frames">{tr('pause.frames', { fps })}</option><option value="ms">{tr('unit.milliseconds')}</option>
        </select>
      </div>
      <div className="pause-presets">
        {[0, 500, 1000, 2000].map(time => <Button key={time} size="sm" icon={time ? 'pause' : 'restart_alt'}
          onClick={() => { setValue(display(time, 'seconds')); setUnit('seconds'); setError(''); }}>
          {time ? tr('time.secondsLabel', { value: time / 1000 }) : tr('pause.none')}
        </Button>)}
      </div>
      <p>{tr('pause.explanation')}</p>
      {error && <p role="alert">{error}</p>}
      <SaveDialogActions saveLabel={tr('common.apply')} saveDisabled={!valid} onClose={close} />
    </form>
  </dialog>;
}
