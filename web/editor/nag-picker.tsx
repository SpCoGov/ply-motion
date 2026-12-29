import { tr } from '../lib/i18n.ts';
import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import type { NagId } from '../lib/types.ts';
import { nagImage } from '../lib/glyphs.ts';
import { MOVE_NAGS, nagInfo } from '../lib/nags.ts';
import { Button } from './ui/button';
import { MaterialIcon } from './ui/material-icon';
import './nag-picker.css';

type Choice = NagId | null;
type Props = { original: Choice; value?: Choice; locked: boolean; choose: (value: Choice | undefined) => void; locate: () => void };

// A palette has one tab stop. Arrow keys browse without changing the move.
function navigateGrid(event: KeyboardEvent<HTMLDivElement>) {
  const grid = event.currentTarget;
  const cells = [...grid.querySelectorAll<HTMLButtonElement>('button[data-nag]')];
  const i = cells.indexOf(event.target as HTMLButtonElement);
  if (i < 0 || event.altKey || event.metaKey || event.ctrlKey) return;
  const width = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
  const next: Record<string, number> = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - width, ArrowDown: i + width, Home: 0, End: cells.length - 1 };
  if (!Object.hasOwn(next, event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  cells[next[event.key]]?.focus();
}

type GridProps = { current: Choice; choose: (id: NagId) => void };

function NagGrid({ current, choose }: GridProps) {
  const index = current ? MOVE_NAGS.indexOf(current) : -1;
  return <div className="nag-main" role="group" aria-label={tr('nag.moveIcon')} onKeyDown={navigateGrid}>
    {MOVE_NAGS.map((id, i) => {
      const { label, detail, color } = nagInfo(id);
      return <button key={id} type="button" data-nag={id} aria-label={label} title={detail}
        tabIndex={i === Math.max(index, 0) ? 0 : -1} className="nag-tile" style={{ '--nag-tint': color } as CSSProperties}
        aria-pressed={i === index} onClick={() => choose(id)}>
        <img src={nagImage(id)} alt="" draggable={false} /><span>{label}</span>
      </button>;
    })}
  </div>;
}

function ExpandedGrid({ current, choose, close }: GridProps & { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('.nag-main [tabindex="0"]')?.focus({ preventScroll: true });
  }, []);
  return <dialog ref={ref} className="nag-gallery" aria-label={tr('nag.all')} onClose={close}
    onClick={e => { if (e.target === e.currentTarget) ref.current!.close(); }}>
    <div>
      <div className="nag-heading">
        <h3>{tr('nag.all')}</h3>
        <Button size="sm" variant="ghost" icon="close" aria-label={tr('nag.closeAll')} onClick={() => ref.current!.close()} />
      </div>
      <NagGrid current={current} choose={id => { ref.current!.close(); choose(id); }} />
    </div>
  </dialog>;
}

export function NagPicker({ original, value, locked, choose, locate }: Props) {
  const [expanded, setExpanded] = useState(false);
  const current = value === undefined ? original : value;
  const selected = current && nagInfo(current);
  return <div className="nag-picker" role="group" aria-label={tr('nag.marker')}>
    <div className="nag-heading">
      <h3>{tr('review.moveRating')}</h3>
      <Button size="sm" variant="ghost" icon="open_in_new" aria-label={tr('nag.expandAll')} disabled={locked}
        onClick={() => setExpanded(true)} />
      <div className="anno-segments">
        <button type="button" aria-label={tr('nag.restoreAuto')} aria-pressed={value === undefined} disabled={locked}
          title={tr('nag.followSource', { label: original ? nagInfo(original).label : tr('common.none') })} onClick={() => choose(undefined)}>
          <MaterialIcon name="restart_alt" size={15} />{tr('common.auto')}</button>
        <button type="button" disabled={locked} aria-pressed={value === null} onClick={() => choose(null)}>
          <MaterialIcon name="visibility_off" size={15} />{tr('annotation.noMark')}</button>
      </div>
    </div>
    <fieldset disabled={locked}>
      <NagGrid current={current} choose={choose} />
      {expanded && <ExpandedGrid current={current} choose={choose} close={() => setExpanded(false)} />}
    </fieldset>
    <div className="nag-current">
      <span aria-live="polite" title={selected?.detail}>{value === undefined ? tr('common.auto') : tr('common.manual')} · {selected?.label || tr('annotation.noMark')}</span>
      <Button icon="visibility" size="sm" variant="ghost" aria-label={tr('marker.locate')} onClick={locate}>{tr('common.locate')}</Button>
    </div>
    {locked && <p className="annotation-status">{tr('nag.locked')}</p>}
  </div>;
}
