import { animationLockCheck } from './animation-batch.ts';
import { editedProject, effectTrack, trackState } from './editing.ts';
import { pathKey } from './annotations.ts';
import { timeMap } from './playback.ts';
import { enabled, eventSwitch, storeSwitches, switchIds, type MoveSwitches, type SwitchId } from './effect-switches.ts';
import type { Edits, Project } from './types.ts';

export type SwitchAction = 'off' | 'on' | 'only' | 'restore';
export type SwitchScope = 'all' | 'picked' | 'except' | 'range';
type Guard = 'locked' | 'manual';
type Row = { id: string; guards: Map<SwitchId,Guard>; present: Set<SwitchId> };

// A path has one entry and exit per square. Protect the whole path when
// any of those tracks is locked, so an update cannot strand a lit square.
export function switchRows(project: Project): Row[] {
  const check = animationLockCheck(project);
  const frozen = trackState(project,'segments').locked;
  const rows = project.segments.map(s => ({ id:s.id, guards:new Map<SwitchId,Guard>(), present:new Set<SwitchId>() }));
  const byId = new Map(rows.map(r => [r.id,r]));
  function mark(row: Row, keys: SwitchId[], locked: boolean, manual: boolean, present = true) {
    for (const key of keys) {
      if (present) row.present.add(key);
      if (locked || frozen) row.guards.set(key,'locked');
      else if (manual && !row.guards.has(key)) row.guards.set(key,'manual');
    }
  }
  const copies = new Set(project.edits.copies.map(c => c.sourceId));
  for (const c of project.clips) {
    if (!c.moveId || c.effect === 'sound') continue;
    const row = byId.get(c.moveId)!;
    const patch = project.edits.clips[c.id];
    const hand = copies.has(c.id) || !!patch && !patch.animationSource && Object.keys(patch).length > 0;
    const key = eventSwitch(c.effect,c.params);
    const keys: SwitchId[] = c.effect === 'nag' ? ['nag','nagEnter','particles']
      : c.effect === 'nag-exit' ? ['nag','nagExit','particles']
      : c.effect === 'move' || c.effect === 'promotion' || c.effect === 'capture' ? [c.effect] : key ? [key] : [];
    if (keys.length) mark(row,keys,check(c),hand,!!c.durationMs || c.effect === 'target');
  }
  for (const [i,s] of project.segments.entries()) {
    const row = rows[i], a = project.edits.annotations?.[s.id];
    if (frozen) for (const key of switchIds) row.guards.set(key,'locked');
    if (!a) continue;
    if (a.nag !== undefined || a.nagSize || a.nagSpan)
      mark(row,['nag','nagEnter','nagExit','particles'],false,true,!!(a.nag ?? s.snapshot.cls));
    if (a.from || a.to) mark(row,['highlight'],false,true);
    for (const [id,path] of Object.entries(a.paths || {})) {
      const source = s.snapshot.relations.find(r => pathKey(r) === id);
      const defense = (path.kind ?? source?.kind) === 'defense';
      const owner = source ? s.after[source.from] : 'board';
      const locked = ['relation-square','relation-exit','relation'].some(k => trackState(project,effectTrack(owner,k)).locked);
      mark(row,id === 'check' ? ['check'] : defense ? ['defense'] : ['attack'],locked,true);
      const target = path.squares?.at(-1) || source?.via || source?.to;
      if (!defense && target && s.after[target] && path.hit !== false)
        mark(row,['hit'],check({objectId:s.after[target],effect:'hit',moveId:s.id}),true);
    }
  }
  return rows;
}

export function generateSwitches(project: Project, moveId?: string) {
  const edits = project.edits;
  if (!edits.effectDefaults?.length && !edits.effectSwitches) return;
  const defaults = new Set(edits.effectDefaults);
  for (const { id, guards } of switchRows(project)) {
    if (moveId && id !== moveId) continue;
    const old = edits.effectSwitches?.[id];
    const generated = switchIds.filter(key => guards.has(key) ? old?.generated?.includes(key) : defaults.has(key));
    storeSwitches(edits,id,{ ...old,generated });
  }
  if (!Object.keys(edits.effectSwitches || {}).length) delete edits.effectSwitches;
}

export function switchContext(project: Project) {
  const area = project.edits.workArea;
  const map = timeMap(editedProject(project).segments);
  return switchRows(project).map((row,i) => ({ ...row, index:i, state:project.edits.effectSwitches?.[row.id],
    inRange:map.ranges[i].start >= (area?.inMs ?? 0) && map.ranges[i].start < (area?.outMs ?? Infinity) }));
}
export type SwitchOptions = {
  action: SwitchAction; scope: SwitchScope; selected: Set<string>; keys: SwitchId[]; includeManual: boolean;
};
export function switchBatch(rows: ReturnType<typeof switchContext>, options: SwitchOptions) {
  const {action, scope, selected, keys, includeManual} = options;
  const changes = new Map<string,MoveSwitches>();
  let manual = 0, locked = 0, count = 0, moves = 0;
  const hasPicks = rows.some(r => selected.has(r.id));
  for (const row of rows) {
    const picked = selected.has(row.id);
    if (action === 'only' ? !hasPicks : scope === 'picked' ? !picked :
      scope === 'except' ? picked || !hasPicks : scope === 'range' && !row.inRange) continue;
    moves++;
    const overrides = { ...row.state?.overrides };
    for (const key of keys) {
      const guard = row.guards.get(key);
      if (guard === 'locked') {locked++;continue}
      if (guard === 'manual' && !includeManual) {manual++;continue}
      if (action === 'restore') {
        if (overrides[key] === undefined) continue;
        delete overrides[key];
      } else {
        const next = action === 'only' ? picked : action === 'on';
        if (overrides[key] === next || action !== 'only' && enabled(row.state,key) === next) continue;
        overrides[key] = next;
      }
      count++;
      changes.set(row.id,{ ...row.state,overrides });
    }
  }
  return { changes, manual, locked, count, moves };
}
export function applySwitchBatch(edits: Edits, plan: ReturnType<typeof switchBatch>) {
  for (const [id,state] of plan.changes) storeSwitches(edits,id,structuredClone(state));
  if (!Object.keys(edits.effectSwitches || {}).length) delete edits.effectSwitches;
}
