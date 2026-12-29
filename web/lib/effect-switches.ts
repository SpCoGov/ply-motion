import type { AnimationEvent, Edits, Project } from './types.ts';

// These are presentation choices, never edits to chess facts or clip timing.
export const switchIds = ['attack', 'defense', 'hit', 'check', 'highlight', 'nag', 'nagEnter', 'nagExit',
  'particles', 'gift', 'king-fall', 'result', 'winner', 'capture', 'promotion', 'move'] as const;
export type SwitchId = typeof switchIds[number];
export type MoveSwitches = {
  generated?: SwitchId[];
  overrides?: Partial<Record<SwitchId, boolean>>;
};
export function validSwitches(value: unknown): value is SwitchId[] {
  return Array.isArray(value) && value.length <= switchIds.length && value.every(k => switchIds.includes(k))
    && new Set(value).size === value.length;
}
export function validMoveSwitches(project: Project) {
  const { effectDefaults, effectSwitches } = project.edits;
  if (effectDefaults !== undefined && !validSwitches(effectDefaults)) return false;
  if (effectSwitches === undefined) return true;
  const moves = new Set(project.segments.map(s => s.id));
  const record = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
  return record(effectSwitches) && Object.entries(effectSwitches).every(([id, state]) =>
    moves.has(id) && record(state) && Object.keys(state).every(k => k === 'generated' || k === 'overrides') &&
    (state.generated === undefined || validSwitches(state.generated)) &&
    (state.overrides === undefined || record(state.overrides) && Object.entries(state.overrides)
      .every(([k, v]) => switchIds.some(key => key === k) && typeof v === 'boolean')));
}
export function enabled(state: MoveSwitches | undefined, key: SwitchId) {
  return state?.overrides?.[key] ?? !state?.generated?.includes(key);
}
export function effectEnabled(project: Project | undefined, ply: number, key: SwitchId) {
  const id = project?.segments[ply - 1]?.id;
  return !id || enabled(project?.edits.effectSwitches?.[id], key);
}
export function storeSwitches(edits: Edits, id: string, state: MoveSwitches) {
  const map = edits.effectSwitches ??= {};
  if (!state.generated?.length) delete state.generated;
  if (!Object.keys(state.overrides || {}).length) delete state.overrides;
  if (state.generated || state.overrides) map[id] = state;
  else delete map[id];
}

// The exit also animates tactical gifts. Never suppress the whole exit
// when toggling the evaluation badge. Its phases are sampled separately.
export function eventSwitch(type: string, event: Pick<AnimationEvent, 'relation' | 'step' | 'pathId'>): SwitchId | undefined {
  switch (type) {
    case 'relation': case 'relation-square': case 'relation-exit':
      if (event.pathId === 'check' || !event.relation && !event.pathId) return 'check';
      return event.relation?.kind === 'defense' || event.step?.tone === 'defense-path' ? 'defense' : 'attack';
    case 'target': return 'highlight';
    case 'hit': case 'check': case 'nag': case 'gift': case 'king-fall': case 'result': case 'winner': return type;
  }
}
export function applyEventSwitches(events: AnimationEvent[], state?: MoveSwitches) {
  if (!state) return events;
  return events.map(event => {
    const key = eventSwitch(event.type,event);
    return key && !enabled(state,key) ? { ...event, hidden:true } : event;
  });
}
