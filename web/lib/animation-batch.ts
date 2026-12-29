import { badgeEffect, ruleKey, ruleMotions, validateRules, type AnimationRule } from './animation-presets.ts';
import { editedProject, effectTrack, propertyTrack, trackState, properties } from './editing.ts';
import { nagKey } from './layers.ts';
import { displayNag } from './nags.ts';
import { timeMap } from './playback.ts';
import type { Clip, Edits, Project, Segment } from './types.ts';
import { same } from './value.ts';

export type AnimationScope = 'all' | 'selected' | 'range';
export type BatchOptions = { scope: AnimationScope; selected?: string[]; includeManual?: boolean; sourceId?: string };
type Patch = Edits['clips'][string];
const written = new WeakSet<Patch>();
const hasChanges = (patch?: Patch) => !!patch && (patch.hidden !== undefined || patch.durationMs !== undefined ||
  patch.startMs !== undefined || patch.easing !== undefined || !!Object.keys(patch.motions || {}).length);

export function animationLockCheck(project: Project) {
  const locked = new Set(project.edits.visualLayers?.filter(row => row.locked).flatMap(row => row.keys));
  const axes = new Map<string, boolean>();
  return (clip: Pick<Clip,'effect' | 'objectId' | 'moveId'>) => {
    if (badgeEffect(clip.effect) && locked.has(nagKey(clip.moveId!))) return true;
    if (!axes.has(clip.objectId)) axes.set(clip.objectId, Object.keys(properties)
      .some(axis => trackState(project, propertyTrack(clip.objectId, axis)).locked));
    return axes.get(clip.objectId) || trackState(project, effectTrack(clip.objectId, clip.effect)).locked;
  };
}

function makePatch(rule: AnimationRule, clip: Clip, segment: Segment, original?: Patch) {
  const patch = { ...original };
  delete patch.animationSource;
  if (rule.style || rule.particles) {
    const motions = ruleMotions(rule,clip,segment);
    if (Object.keys(motions).length) patch.motions = motions;
    else delete patch.motions;
  }
  if (rule.durationMs !== undefined && !clip.spanControlled) patch.durationMs = rule.durationMs;
  if (rule.easing === 'original') delete patch.easing;
  else if (rule.easing !== undefined) patch.easing = rule.easing;
  return patch;
}

function write(edits: Edits, id: string, patch: Patch, origin?: Patch['animationSource']) {
  if (!hasChanges(patch)) { delete edits.clips[id]; return; }
  const entry = structuredClone(patch);
  if (origin) entry.animationSource = origin;
  edits.clips[id] = entry;
  written.add(entry);
}

export function animationBatch(project: Project, rule: AnimationRule, options: BatchOptions) {
  validateRules([rule]);
  const effective = editedProject(project), isLocked = animationLockCheck(project);
  const selected = new Set(options.selected);
  const area = project.edits.workArea;
  const ranges = timeMap(effective.segments).ranges;
  const entries = new Map(effective.segments.map((s,i) => [s.id,{ segment: s, start: ranges[i].start }]));
  const changes = new Map<string,Patch>();
  let manual = 0, locked = 0, matched = 0, controlled = 0;
  for (const clip of effective.clips) {
    if (clip.effect !== rule.effect || !clip.moveId || clip.hidden || !clip.durationMs || clip.id === options.sourceId) continue;
    const { segment, start } = entries.get(clip.moveId)!;
    if (badgeEffect(clip.effect)) {
      const nag = displayNag(segment.snapshot.cls);
      if (!nag || rule.nag && rule.nag !== nag) continue;
    }
    if (options.scope === 'selected' && !selected.has(clip.id)) continue;
    const time = start + clip.startMs;
    if (options.scope === 'range' && (time < (area?.inMs ?? 0) || time >= (area?.outMs ?? Infinity))) continue;
    if (isLocked(clip)) { locked++; continue; }
    const patch = project.edits.clips[clip.id];
    const custom = clip.copied || hasChanges(patch) && !patch?.animationSource;
    if (custom && !options.includeManual) { manual++; continue; }
    if (rule.durationMs && clip.spanControlled) controlled++;
    const next = makePatch(rule,clip,segment,patch);
    const previous = { ...patch };
    delete previous.animationSource;
    if (same(previous,next)) { matched++; continue; }
    // Keep a partially overwritten hand edit protected on future batches.
    if (hasChanges(next) && !custom) next.animationSource = 'batch';
    changes.set(clip.id,next);
  }
  return { changes, manual, locked, matched, controlled };
}

export function applyBatch(edits: Edits, batch: ReturnType<typeof animationBatch>) {
  for (const [id,patch] of batch.changes) write(edits,id,patch);
}

// Automatic rules are materialized only on generation. A settings change must
// never rewrite existing clips, or make old projects depend on this machine.
export function generateAnimations(project: Project, edits: Edits, include: (clip: Clip) => boolean = () => true) {
  const rules = edits.animationDefaults || [];
  const byKey = new Map(rules.map(rule => [ruleKey(rule), rule]));
  const segments = new Map(project.segments.map(s => [s.id,s]));
  const locked = animationLockCheck(project);
  for (const clip of project.clips) {
    if (!clip.moveId || !include(clip)) continue;
    const old = edits.clips[clip.id];
    if (hasChanges(old) && old.animationSource !== 'auto') continue;
    const segment = segments.get(clip.moveId)!;
    const badge = badgeEffect(clip.effect);
    const annotation = edits.annotations?.[clip.moveId];
    const nag = badge ? displayNag(annotation?.nag === undefined ? segment.snapshot.cls : annotation.nag) : null;
    const common = byKey.get(clip.effect + '/*');
    const special = nag && byKey.get(clip.effect + '/' + nag);
    if (!old && !special && !common || locked(clip)) continue;
    if (old?.animationSource === 'auto') delete edits.clips[clip.id];
    if (badge && !nag || !common && !special) continue;
    let patch: Patch = {};
    if (common) patch = makePatch(common,clip,segment);
    if (special) patch = makePatch(special,{ ...clip,...patch },segment,patch);
    write(edits,clip.id,patch,'auto');
  }
}

// A later drag or keyframe edit promotes an automatically styled clip to a
// hand edit. A write through the preset dialog remains eligible for batching.
export function reconcileAnimationEdits(before: Project, edits: Edits) {
  let retime = false;
  for (const [id,patch] of Object.entries(edits.clips)) {
    const old = before.edits.clips[id];
    if (written.has(patch)) {
      if (old?.durationMs !== patch.durationMs) retime = true;
    } else if (patch.animationSource && !same(old,patch)) {
      delete patch.animationSource;
      if (!hasChanges(patch)) delete edits.clips[id];
    }
  }
  const changed = new Set<string>();
  for (const move of new Set([...Object.keys(edits.annotations || {}),...Object.keys(before.edits.annotations || {})]))
    if (before.edits.annotations?.[move]?.nag !== edits.annotations?.[move]?.nag) changed.add(move);
  if (changed.size) generateAnimations(before,edits,c => badgeEffect(c.effect) && changed.has(c.moveId!));
  return retime;
}
