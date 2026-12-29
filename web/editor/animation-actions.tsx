import { message } from '../app/dom.ts';
import { getCurrentProject } from '../app/state.ts';
import { stopPlaying } from '../app/transport.ts';
import { editProject } from '../app/edits.ts';
import { switchIds } from '../lib/effect-switches';
import { switchContext, switchBatch, applySwitchBatch } from '../lib/effect-batch';
import { tr } from '../lib/i18n.ts';
import { supportsPreset } from '../lib/animation-presets.ts';
import type { Clip } from '../lib/types.ts';
import { Action, Divider } from './ui/context-menu';

export type AnimationRequest = { mode: 'defaults' | 'batch' | 'save' | 'switches'; clipId?: string };
export const openAnimations = (mode: AnimationRequest['mode'], clipId?: string) =>
  window.dispatchEvent(new CustomEvent<AnimationRequest>('plymotion-animations', { detail: { mode, clipId } }));

export function basicAnimations(ids?: ReadonlySet<string>) {
  stopPlaying();
  const plan = switchBatch(switchContext(getCurrentProject()),{
    keys:[...switchIds], action:'off', scope:ids ? 'picked' : 'all', selected:new Set(ids),includeManual:false
  });
  const counts = tr('motion.skipped',{ manual:plan.manual,locked:plan.locked });
  if (!plan.count) return message(tr('motion.switchIdle')+' · '+counts);
  if (!editProject(edits => applySwitchBatch(edits,plan)))
    message(tr('motion.switchDone',{count:plan.changes.size})+' '+counts);
}

export function AnimationActions({ clip }: { clip?: Clip }) {
  if (!clip?.durationMs || !supportsPreset(clip.effect)) return null;
  return <>
    <Action icon="save_as" label={tr('motion.saveAs')} run={() => openAnimations('save', clip.id)} />
    <Action icon="swap_horiz" label={tr('motion.similar')} run={() => openAnimations('batch', clip.id)} />
    <Divider />
  </>;
}
