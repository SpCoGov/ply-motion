import type { AnnotationSpan, Asset, Edits, MoveAnnotations, NagId, PathEdit, Project, Segment, SquareMark } from '../lib/types.ts';
import { placeOnTarget } from './layer-target';
import { layerOrder, nagKey } from '../lib/layers.ts';
import { timeMap } from '../lib/playback.ts';
import { nagTiming, resolvePath, solidPaint } from '../lib/annotations.ts';
import { cleanAssets, storeAsset } from '../lib/assets.ts';
import { effectTrack, trackState } from '../lib/editing.ts';

type Change = (a: MoveAnnotations, edits: Edits) => void;
export type AnnotationAction = { id: string; at: number; change: Change };

// The panel and the context menu must create the same edits and preview the same frame.
export function nagControls(project: Project, segment: Segment) {
  const clips = project.clips.filter(c => c.moveId === segment.id && !c.copied);
  const nag = clips.find(c => c.effect === 'nag')!;
  const { duration, maxStartMs } = nagTiming(project.edits, nag, clips.find(c => c.effect === 'nag-exit')!);
  const end = nag.startMs + duration;
  const original = Math.min(end + duration * .55, Math.max(end, clips.find(c => c.effect === 'settle')!.startMs));
  const preview = (span?: AnnotationSpan) => {
    if (span?.mode === 'time' && span.timelineStartMs !== undefined)
      return span.timelineStartMs - timeMap(project.segments).ranges[segment.ply - 1].start + Math.min(duration, span.durationMs / 2);
    return !span ? original : Math.min(end, span.mode === 'time' ? nag.startMs + span.durationMs / 2 : Infinity);
  };
  const at = nag.spanControlled ? nag.startMs + nag.durationMs : preview(project.edits.annotations?.[segment.id]?.nagSpan);
  const timingLocked = !!layerOrder(project).get(nagKey(segment.id))?.row?.locked || ['nag', 'nag-exit'].some(effect => trackState(project, effectTrack(segment.objectId, effect)).locked);
  const locked = timingLocked || trackState(project, effectTrack(segment.objectId, 'target')).locked;
  const update = (value: NagId | null | undefined): Change => (edit, edits) => {
    if (value === undefined) delete edit.nag;
    else edit.nag = value;
    if (!edit.nag) return;
    if (!segment.snapshot.cls) placeOnTarget(edits, nagKey(segment.id));
    for (const c of clips) if (c.effect === 'nag' || c.effect === 'nag-exit') {
      const patch = edits.clips[c.id];
      if (patch?.hidden) {
        delete patch.hidden;
        if (!Object.keys(patch).length) delete edits.clips[c.id];
      }
    }
    if (edits.pending) {
      edits.pending = edits.pending.filter(c => c.moveId !== segment.id || !['nag', 'nag-exit'].includes(c.effect));
      if (!edits.pending.length) delete edits.pending;
    }
  };
  return { at, preview, timingLocked, locked, update, nag, maxStartMs };
}

const customId = () => 'custom:' + crypto.randomUUID();
export const pathPreviewTime = (path: { exitMs: number }) => path.exitMs - Math.min(1, path.exitMs / 2);
export function newPath(project: Project, segment: Segment, square: string): AnnotationAction {
  const id = customId(), route: PathEdit = { squares: [square], kind: 'attack' };
  const at = pathPreviewTime(resolvePath(segment, id, route, project.clips.filter(c => c.moveId === segment.id)));
  return { id, at, change: edit => { (edit.paths ||= {})[id] = route; } };
}

export function setNagSpan(edit: MoveAnnotations, span?: AnnotationSpan) {
  if (span) edit.nagSpan = { ...span };
  else delete edit.nagSpan;
}

export function setMarkSpan(mark: SquareMark, span?: AnnotationSpan) {
  if (span) mark.span = span;
  else {
    delete mark.span;
    if (mark.durationMs === undefined) delete mark.startMs;
  }
}

export function removeMark(edit: MoveAnnotations, edits: Edits, mark: SquareMark) {
  edit.marks = edit.marks!.filter(m => m.id !== mark.id);
  if (mark.shape === 'image') cleanAssets(edits);
}

export function markPreviewTime(segment: Segment, mark: SquareMark, project?: Project) {
  if (project && mark.span?.mode === 'time' && mark.span.timelineStartMs !== undefined)
    return mark.span.timelineStartMs - timeMap(project.segments).ranges[segment.ply - 1].start + mark.span.durationMs / 2;
  const start = mark.startMs || 0;
  if (mark.span) {
    const visible = Math.min(start < segment.durationMs ? segment.durationMs - start : 200,
      mark.span.mode === 'time' ? mark.span.durationMs : Infinity);
    return start + Math.max(.001, visible / 2);
  }
  return start + (mark.durationMs ? mark.durationMs / 2 : Math.max(1, (segment.durationMs - start) / 2));
}
export function newMark(segment: Segment, square: string, asset?: Asset): AnnotationAction {
  const id = customId();
  const item: SquareMark = asset
    ? { id, square, shape: 'image', assetId: asset.id, opacity: 1, size: .9, rotation: 0, behind: false }
    : { id, square, shape: 'ring', paint: solidPaint('#ffd057') };
  return { id, at: markPreviewTime(segment, item), change: (edit, edits) => {
    if (asset && item.shape === 'image') item.assetId = storeAsset(edits, asset, 'image');
    (edit.marks ||= []).push(item);
    placeOnTarget(edits, segment.id + '/' + item.id);
    if (asset) cleanAssets(edits);
  } };
}
