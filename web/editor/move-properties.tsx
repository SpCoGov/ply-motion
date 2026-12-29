import { useMemo } from 'react';
import { getCurrentProject } from '../app/state.ts';
import { openAnnotations } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { tr } from '../lib/i18n';
import { switchContext, switchBatch, applySwitchBatch } from '../lib/effect-batch';
import { enabled, switchIds } from '../lib/effect-switches';
import { prepareRipple } from '../lib/ripple';
import { trackState } from '../lib/editing';
import { useEditor } from './store';
import { openAnimations } from './animation-actions';
import { switchLabel } from './effect-switches';
import { PropertyGroup, SharedField } from './selection-properties';
import { Button } from './ui/button';

export function MoveProperties() {
  const project = useEditor(s => s.project), selection = useEditor(s => s.selectedMoves), moves = useEditor(s => s.moves);
  const segments = project.segments.filter(s => selection.has(s.id));
  const rows = useMemo(() => switchContext(getCurrentProject()).filter(r => selection.has(r.id)), [project, selection]);
  const single = segments.length === 1 ? segments[0] : undefined;
  const ripple = useMemo(() => single ? prepareRipple(getCurrentProject(), single.ply - 1) : null, [single]);
  if (!segments.length) return null;
  const locked = trackState(project, 'segments').locked;
  const title = single ? tr('chess.moveLabel', { ply: single.ply, san: moves[single.ply - 1].san }) : tr('properties.common');
  return <PropertyGroup title={title} count={segments.length}>
    <SharedField label={tr('timing.duration')} values={segments.map(s => s.durationMs / 1000)} min={.001} max={60} step={.001}
      dragStep={.025} unit={tr('unit.seconds')} disabled={locked || segments.some(s => trackState(project, s.objectId).locked)}
      change={v => editProject(e => { for (const s of segments) e.segments[s.id] = { durationMs: v * 1000 }; })} />
    {ripple && <SharedField label={tr('pause.before')} values={[ripple.pause / 1000]} min={0} max={120000} step={.001}
      dragStep={.025} unit={tr('unit.seconds')} disabled={!!ripple.locked} change={v => editProject(e => ripple.apply(e, v * 1000))} />}
    <div className="property-actions">
      {single && <Button icon="dashboard" variant="ghost" size="sm" onClick={() => openAnnotations(single.id)}>{tr('panel.annotations')}</Button>}
      <Button icon="tune" variant="ghost" size="sm" onClick={() => openAnimations('switches')}>{tr('motion.switchMenu')}</Button>
    </div>
    <div className="move-effects">{switchIds.map(key => {
      if (!rows.length || !rows.every(row => row.present.has(key) || key === 'move')) return null;
      const checked = rows.every(row => enabled(row.state, key));
      const mixed = !checked && rows.some(row => enabled(row.state, key));
      return <label key={key}><input type="checkbox" checked={checked} ref={el => { if (el) el.indeterminate = mixed; }}
        disabled={locked || rows.some(r => r.guards.get(key) === 'locked' || (rows.length > 1 && r.guards.get(key) === 'manual'))}
        onChange={event => {
          const plan = switchBatch(rows, { action: event.target.checked ? 'on' : 'off', scope: 'picked',
            selected: new Set(selection), keys: [key], includeManual: !!single });
          editProject(e => applySwitchBatch(e, plan));
        }} />{switchLabel(key)}</label>;
    })}</div>
  </PropertyGroup>;
}
