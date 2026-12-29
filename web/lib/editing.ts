import { validMoveSwitches } from './effect-switches.ts';
import { switchRows } from './effect-batch.ts';
import { validateRules } from './animation-presets.ts';
import { reconcileAnimationEdits } from './animation-batch.ts';
import { tr, localizedTable } from './i18n.ts';
import { audioTrackIds, MUSIC, SFX } from './audio-envelope.ts';
import type { Project, Edits, Clip, Effect, Easing, Keyframe, BoardElement, PieceKey, PieceAssetField, PathEdit, AnnotationSpan, VisualLayer } from './types.ts';
import { validateCreation } from './creation.ts';
import { validEasing, trackIndex, sampleTrack, easingVelocity } from './keyframes.ts';
export { validEasing, cssEasing, ease, easingVelocity, trackIndex, sampleTrack, trackVelocity } from './keyframes.ts';
import { layerOrder, nagKey, overlayKey, reconcileLayers, validateLayers } from './layers.ts';
import { isNagId } from './glyphs.ts';
import { applyAnnotations, automaticPaths, MAX_TIMELINE_MS, nagDuration, nagLeadMs, pathOwner, replacesPath, resolvePath, spanEnd, spanStart, validateAnnotations } from './annotations.ts';
import { timeMap } from './playback.ts';
import { same } from './value.ts';
import { EFFECTS } from './types.ts';
import { PIECE_KEYS, configuredAsset, audioPieceKey, validateEmbeddedAsset, MAX_EMBEDDED_DATA, cloneEdits } from './assets.ts';
import { cameraPose, resolveCamera, validateCameraBeats } from './camera-beats.ts';
// Saved edits contain only user changes; the generated chess facts stay intact.
export const properties: Record<string, { label: string; unit: string; value: number; min: number; max: number; step: number }> = localizedTable(() => ({
  x: { label: tr('transform.x'), unit: tr('unit.square'), value: 0, min: -32, max: 32, step: .1 },
  y: { label: tr('transform.y'), unit: tr('unit.square'), value: 0, min: -32, max: 32, step: .1 },
  scale: { label: tr('transform.zoom'), unit: '×', value: 1, min: .01, max: 10, step: .01 },
  stretch: { label: tr('transform.stretch'), unit: '×', value: 1, min: .1, max: 10, step: .01 },
  rotation: { label: tr('transform.rotation'), unit: '°', value: 0, min: -3600, max: 3600, step: 1 },
  opacity: { label: tr('transform.opacity'), unit: '', value: 1, min: 0, max: 1, step: .01 },
}));
export const emptyEdits = (): Edits => ({ objects: {}, clips: {}, copies: [], segments: {} });
export const removable = (effect: string | undefined) => ['sound', 'nag', 'nag-exit', 'gift', 'hit', 'king-fall', 'relation-square', 'relation-exit'].includes(effect ?? "");
export const copyable = (effect: string | undefined) => ['sound', 'nag', 'gift', 'hit', 'relation-square'].includes(effect ?? "");
export const clipTimeLimit = (clip: Pick<Clip, 'moveId'>) => clip.moveId === null ? 120000000 : 60000;
export const editable = (clip: Pick<Clip, 'id' | 'durationMs' | 'hidden' | 'objectId' | 'effect' | 'spanControlled'>, project?: Project) => !clip.spanControlled && clip.durationMs > 0 && !clip.hidden && (!project || !trackState(project, clipTrack(project, clip)).locked);
export const effectTrack = (id: string, effect: string) => `${id}/effect/${effect}`;
export function clipTrack(project: Project, clip: Pick<Clip, 'id' | 'objectId' | 'effect'>) {
  return clip.effect === 'sound' ? soundTrack(project, clip.id) : effectTrack(clip.objectId, clip.effect);
}
export function soundTrack(project: Project, id: string) {
  const lane = project.edits.audio?.[id]?.trackId;
  return lane && lane !== SFX ? lane : effectTrack(SFX, 'sound');
}
export const propertyTrack = (id: string, property: string) => `${id}/property/${property}`;
export function trackParent(project: Project, id: string): string | undefined {
  if (id === 'annotations') return 'board';
  if (id.includes('/')) return id.split('/')[0];
  const object = project.objects.find(o => o.id === id);
  return object ? `group:${object.group}` : undefined;
}
export function trackState(project: Project, id: string, inheritedOnly = false) {
  const result = { locked: false, hidden: false, muted: false };
  for (let key: string | undefined = inheritedOnly ? trackParent(project, id) : id; key; key = trackParent(project, key)) {
    const state = project.edits.trackStates?.[key];
    result.locked ||= !!state?.locked;
    // A grid can be hidden to reveal tracks underneath it.
    if (id !== 'annotations' || key === id) result.hidden ||= !!state?.hidden;
    result.muted ||= !!state?.muted;
  }
  // A badge is also editable on the piece's individual effect tracks.
  // Its exit may be shared with a tactical gift, which should still fade out.
  const marks = project.edits.trackStates?.annotations;
  if (marks && (id.endsWith('/effect/nag') || id.endsWith('/effect/nag-exit'))) {
    result.locked ||= !!marks.locked;
    if (id.endsWith('/effect/nag')) result.hidden ||= !!marks.hidden;
  }
  return result;
}

export function pieceAssetLocked(project: Project, key: PieceKey, field: PieceAssetField) {
  if (field !== 'icon') return trackState(project, effectTrack(SFX, 'sound')).locked ||
    !!project.edits.audio && editedProject(project).clips.some(c => c.effect === 'sound' && c.params.sound === field &&
      audioPieceKey(project, c) === key && trackState(project, soundTrack(project, c.id)).locked);
  return project.objects.some(o => o.kind === 'piece' && o.color === key[0] &&
    (o.initialType === key[1] || project.segments.some(s => s.objectId === o.id && s.promotion === key[1])) &&
    trackState(project, o.id).locked);
}

// A locked track can change even if its reference stays the same, e.g. when
// replacing the contents of a shared asset through an external edit.
function validateMediaChanges(before: Project, after: Project) {
  if (same(before.edits.assets, after.edits.assets) && same(before.edits.pieceAssets, after.edits.pieceAssets)) return;
  const changed = (id?: string) => id && !same(before.edits.assets?.find(a => a.id === id), after.edits.assets?.find(a => a.id === id));
  const error = tr('media.inLockedTrack');
  for (const clip of [before.edits.music, ...before.edits.audioClips || []])
    if (clip && trackState(before, clip.trackId ?? MUSIC).locked && changed(clip.assetId)) throw new Error(error);
  if (trackState(before, 'board').locked && Object.values(before.edits.boardStyle || {}).some(s => changed(s?.texture))) throw new Error(error);
  if (trackState(before, 'annotations').locked && Object.values(before.edits.annotations || {}).some(a =>
    a.marks?.some(m => m.shape === 'image' && changed(m.assetId)))) throw new Error(error);
  if (before.edits.overlays?.some(o => o.locked && changed(o.assetId))) throw new Error(tr('overlay.unlockFirst'));
  for (const key of PIECE_KEYS) for (const field of ['icon', 'move', 'capture'] as const) {
    const id = before.edits.pieceAssets?.[key]?.[field];
    if ((id !== after.edits.pieceAssets?.[key]?.[field] || changed(id)) && pieceAssetLocked(before, key, field)) throw new Error(error);
  }
}

// The editor and MCP can preserve legacy annotations, but can only author palette entries.
export function validateTrackChanges(before: Project, after: Project) {
  for (const [id, { nag }] of Object.entries(after.edits.annotations || {})) {
    if (nag != null && nag !== before.edits.annotations?.[id]?.nag && !isNagId(nag))
      throw new Error(tr('annotation.iconsOnly'));
  }
  const lockedRows = before.edits.visualLayers?.filter(row => row.locked) || [];
  if (!lockedRows.length && !Object.values(before.edits.trackStates || {}).some(s => s.locked) && !before.edits.overlays?.some(o => o.locked)) return;
  if (!same(before.edits.effectSwitches,after.edits.effectSwitches)) {
    for (const {id,guards} of switchRows(before)) {
      const a = before.edits.effectSwitches?.[id], b = after.edits.effectSwitches?.[id];
      for (const [key,guard] of guards) if (guard === 'locked' &&
        (a?.overrides?.[key] !== b?.overrides?.[key] || !!a?.generated?.includes(key) !== !!b?.generated?.includes(key)))
        throw new Error(tr('track.unlockFirst'));
    }
  }
  validateMediaChanges(before, after);
  const changed = (a: unknown, b: unknown) => !same(a, b);
  const check = (id: string, a: unknown, b: unknown) => {
    if (changed(a, b) && trackState(before, id).locked) throw new Error(tr('track.unlockFirst'));
  };
  for (const object of before.objects) for (const property of Object.keys(properties)) {
    const a = before.edits.objects[object.id], b = after.edits.objects[object.id];
    check(propertyTrack(object.id, property), a?.visual?.[property], b?.visual?.[property]);
    check(propertyTrack(object.id, property), a?.tracks?.[property], b?.tracks?.[property]);
  }
  const clips = new Map([...editedProject(before).clips, ...before.edits.pending || []].map(c => [c.id, c]));
  for (const clip of clips.values()) if (clip.moveId !== null) check(effectTrack(clip.objectId, clip.effect), before.edits.beatStarts?.[clip.moveId], after.edits.beatStarts?.[clip.moveId]);
  if (changed(before.edits.movePauses, after.edits.movePauses)) {
    const old = timeMap(editedProject(before).segments), next = timeMap(editedProject(after).segments);
    const indices = new Map(before.segments.map((s, i) => [s.id, i]));
    for (const clip of clips.values()) if (clip.moveId) {
      const i = indices.get(clip.moveId)!;
      check(effectTrack(clip.objectId, clip.effect), old.ranges[i].start, next.ranges[i].start);
    }
  }
  const a = new Map(before.edits.copies.map(c => [c.id, c])), b = new Map(after.edits.copies.map(c => [c.id, c]));
  const checkClip = (clip: Pick<Clip, 'objectId' | 'effect'>, id: string, first: unknown, next: unknown) => {
    if (clip.effect !== 'sound') return check(effectTrack(clip.objectId, clip.effect), first, next);
    const sound = { ...clip, id };
    if (!id.startsWith('copy:') || a.has(id)) check(clipTrack(before, sound), first, next);
    if (!id.startsWith('copy:') || b.has(id)) check(clipTrack(after, sound), first, next);
  };
  for (const id of new Set([...Object.keys(before.edits.clips), ...Object.keys(after.edits.clips)])) {
    const clip = clips.get(id) || clips.get(b.get(id)?.sourceId || '');
    if (clip) {
      checkClip(clip, id, before.edits.clips[id], after.edits.clips[id]);
      const left = before.edits.clips[id]?.motions || {}, right = after.edits.clips[id]?.motions || {};
      for (const part of new Set([...Object.keys(left), ...Object.keys(right)])) for (const axis of Object.keys(properties)) {
        check(propertyTrack(clip.objectId, axis), left[part]?.tracks?.[axis as 'x'], right[part]?.tracks?.[axis as 'x']);
        check(propertyTrack(clip.objectId, axis), left[part]?.frames.map(f => f[axis as 'x']), right[part]?.frames.map(f => f[axis as 'x']));
      }
    }
  }
  for (const id of new Set([...a.keys(), ...b.keys()])) {
    const source = clips.get((a.get(id) || b.get(id))!.sourceId);
    if (source) checkClip(source, id, a.get(id), b.get(id));
  }
  check('annotations', before.edits.visualLayers, after.edits.visualLayers);
  check('annotations', before.edits.overlays, after.edits.overlays);
  if (lockedRows.length) {
    const locked = new Set(lockedRows.flatMap(row => row.keys));
    const order = layerOrder(after);
    const requireSame = (a: unknown, b: unknown) => {
      if (changed(a, b)) throw new Error(tr('layer.unlockFirst'));
    };
    // A named/id track remains lockable even with zero keys. Visibility and
    // height are display settings, but the contents and their order are fixed.
    const byId = new Map(after.edits.visualLayers?.map(row => [row.id, row]));
    for (const row of lockedRows) if (row.id) {
      const next = byId.get(row.id);
      requireSame(row.keys, next?.keys);
    }
    const prior = layerOrder(before);
    const checked = new Set<VisualLayer>();
    for (const row of lockedRows) for (const key of row.keys) {
      const next = order.get(key)?.row;
      // Beat changes can split one locked row into several displayed rows.
      // Allow unlocking those slices without merging unrelated clips into them.
      if (!next) throw new Error(tr('layer.unlockFirst'));
      if (!checked.has(next)) {
        if (next.keys.some(k => prior.get(k)?.row !== row)) throw new Error(tr('layer.unlockFirst'));
        checked.add(next);
      }
    }
    const image = (project: Project, id?: string) => id && project.edits.assets?.find(a => a.id === id);
    for (const o of before.edits.overlays || []) if (locked.has(overlayKey(o.id))) {
      requireSame(o, after.edits.overlays?.find(n => n.id === o.id));
      requireSame(image(before, o.assetId), image(after, o.assetId));
    }
    for (const { id } of before.segments) {
      const a = before.edits.annotations?.[id], b = after.edits.annotations?.[id];
      if (locked.has(nagKey(id))) requireSame([a?.nag, a?.nagSpan, a?.nagSize], [b?.nag, b?.nagSpan, b?.nagSize]);
      for (const mark of a?.marks || []) if (locked.has(id + '/' + mark.id)) {
        requireSame(mark, b?.marks?.find(n => n.id === mark.id));
        if (mark.shape === 'image') requireSame(image(before, mark.assetId), image(after, mark.assetId));
      }
    }
    for (const clip of before.clips) if (clip.moveId && locked.has(nagKey(clip.moveId)) && (clip.effect === 'nag' || clip.effect === 'nag-exit'))
      requireSame(before.edits.clips[clip.id], after.edits.clips[clip.id]);
  }
  check('segments', before.edits.segments, after.edits.segments);
  check('segments', before.edits.beatStarts, after.edits.beatStarts);
  check('segments', before.edits.movePauses, after.edits.movePauses);
  check('board', before.edits.boardStyle, after.edits.boardStyle);
  check('camera', before.edits.camera, after.edits.camera);
  for (const id of audioTrackIds(before.edits)) {
    if (!trackState(before, id).locked) continue;
    const contents = (edits: Edits) => [edits.audioTracks?.find(t => t.id === id),
      ...[edits.music, ...edits.audioClips || []].filter(c => c && (c.trackId ?? MUSIC) === id)];
    check(id, contents(before.edits), contents(after.edits));
  }
  check('board', before.edits.composition, after.edits.composition);
  check('board', before.edits.coordinates, after.edits.coordinates);
  for (const o of before.edits.overlays || []) if (o.locked) {
    const next = after.edits.overlays?.find(n => n.id === o.id);
    if (!next || changed({ ...o, locked: false }, { ...next, locked: false })) throw new Error(tr('overlay.unlockFirst'));
  }
  const audioIds = new Set([...Object.keys(before.edits.audio || {}), ...Object.keys(after.edits.audio || {}),
    ...Object.keys(before.edits.beatSync || {}), ...Object.keys(after.edits.beatSync || {})]);
  for (const id of audioIds) {
    const clip = clips.get(id) || clips.get(b.get(id)?.sourceId || '');
    if (clip) checkClip(clip, id, [before.edits.audio?.[id], before.edits.beatSync?.[id]], [after.edits.audio?.[id], after.edits.beatSync?.[id]]);
  }
  check('beats', before.edits.beats, after.edits.beats);
  for (const segment of before.segments) {
    const a = before.edits.annotations?.[segment.id], b = after.edits.annotations?.[segment.id];
    if (changed(a, b)) {
      check('board', a, b);
      const owner = segment.objectId;
      check('annotations', a?.marks, b?.marks);
      for (const effect of ['nag', 'nag-exit']) check(effectTrack(owner, effect), [a?.nag, a?.nagSpan, a?.nagSize], [b?.nag, b?.nagSpan, b?.nagSize]);
      check(effectTrack(owner, 'target'), [a?.from, a?.to, a?.nag], [b?.from, b?.to, b?.nag]);
      if (changed(a?.paths, b?.paths)) {
        const generated = automaticPaths(segment);
        for (const id of new Set([...Object.keys(a?.paths || {}), ...Object.keys(b?.paths || {})])) {
          const relation = generated.get(id), left = a?.paths?.[id], right = b?.paths?.[id];
          if (!changed(left, right)) continue;
          for (const effect of ['relation', 'relation-square', 'relation-exit'])
            check(effectTrack(pathOwner(segment, relation), effect), left, right);
          if (id === 'check') {
            check(effectTrack(segment.after[segment.snapshot.check!], 'check'), left, right);
            check(effectTrack(owner, 'relation-exit'), left, right);
          }
          // Redirecting an attack can remove one impact and add one on a different piece.
          const impact = (p?: PathEdit) => {
            if (p?.hidden || !p && !relation) return;
            const path = resolvePath(segment, id, p || {}, []);
            if (path.hit) return { target: segment.after[path.target], from: path.squares[0], at: path.hitAt, custom: replacesPath(p || {}) };
          };
          const oldHit = impact(left), newHit = impact(right);
          for (const hit of [oldHit, newHit]) if (hit) check(effectTrack(hit.target, 'hit'), oldHit, newHit);
        }
      }
    }
    check(segment.objectId, before.edits.segments[segment.id], after.edits.segments[segment.id]);
    check(segment.objectId, before.edits.beatStarts?.[segment.id], after.edits.beatStarts?.[segment.id]);
  }
}
const cache = new WeakMap<Project, Project>();

export function editedProject(project: Project): Project {
  if (!project.edits) return project;
  if (cache.has(project)) return cache.get(project)!;
  const edits = project.edits;
  const pending = new Set(edits.pending?.map(c => c.id));
  const objects = project.objects.map(o => ({ ...o, visual: { stretch: 1, ...o.visual, ...edits.objects[o.id]?.visual }, tracks: edits.objects[o.id]?.tracks || {} }));
  const originals = new Map(project.clips.map(c => [c.id, c]));
  const clips = project.clips.map(c => {
    const asset = c.effect === 'sound' && configuredAsset(project, audioPieceKey(project, c), c.params.sound!);
    const durationMs = asset && asset.source.kind === 'embedded' ? asset.source.durationMs! : nagDuration(c, edits);
    if (!durationMs && (c.effect === 'nag' || c.effect === 'nag-exit')) return { ...c, params: { ...c.params } };
    return { ...c, kind: c.kind === 'event' && durationMs ? 'clip' : c.kind, durationMs,
      ...(edits.beatSync?.[c.id] !== undefined ? { startMs: edits.beatSync[c.id] } : {}), ...(!pending.has(c.id) ? edits.clips[c.id] : {}), params: { ...c.params } };
  });
  for (const copy of edits.copies) {
    if (pending.has(copy.sourceId)) continue;
    const source = originals.get(copy.sourceId)!;
    if (source.effect === 'nag' && !nagDuration(source, edits)) continue;
    clips.push({ ...source, ...copy, ...edits.clips[copy.id], params: { ...source.params }, copied: true });
  }
  const byMove = new Map<string, Clip[]>(project.segments.map(s => [s.id, []]));
  for (const clip of clips) if (clip.moveId !== null) byMove.get(clip.moveId)!.push(clip);
  const absoluteEnds = new Map<number, number>();
  const spanning: { index: number; nag: Clip; exit: Clip; span: AnnotationSpan }[] = [];
  const segments = project.segments.map((segment, index) => {
    const list = byMove.get(segment.id)!, get = (effect: Effect) => list.find(c => c.effect === effect && !c.copied);
    const annotation = edits.annotations?.[segment.id];
    const end = (c: Clip) => c.startMs + c.durationMs;
    const land = get('land')!, oldLand = land.startMs;
    land.startMs = Math.max(...list.filter(c => c.effect === 'move').map(end));
    const promotion = get('promotion');
    if (promotion) promotion.startMs = Math.max(land.startMs, edits.clips[promotion.id]?.startMs ?? promotion.startMs + land.startMs - oldLand);
    const settle = get('settle')!;
    settle.startMs = Math.max(land.startMs, settle.startMs + land.startMs - oldLand, ...list.filter(c => ['capture', 'promotion'].includes(c.effect)).map(end));
    // Apply the same visibility rules to saved badges from the old PGN picker.
    const legacyNag = segment.snapshot.cls && !isNagId(segment.snapshot.cls);
    const custom = (annotation || legacyNag) ? applyAnnotations(segment, list, annotation ?? {}) : undefined;
    const nag = get('nag')!, exit = get('nag-exit')!;
    const span = custom?.cls && nag.durationMs && !nag.hidden ? annotation?.nagSpan : undefined;
    if (!span && nag.durationMs && !nag.hidden) exit.startMs = Math.max(exit.startMs, nag.startMs + nagLeadMs(nag.durationMs));
    for (const c of list) {
      if (c.effect === 'result') c.startMs = Math.max(c.startMs, settle.startMs);
      if (c.effect === 'winner') c.startMs = Math.max(c.startMs, get('result')!.startMs);
      if (c.effect === 'relation-exit') {
        const enter = list.find(e => ['relation-square', 'check'].includes(e.effect) && !e.copied && JSON.stringify(e.params.step) === JSON.stringify(c.params.step) && JSON.stringify(e.params.relation) === JSON.stringify(c.params.relation));
        if (enter) c.startMs = Math.max(c.startMs, enter.startMs + (enter.params.enterDuration || enter.durationMs));
      }
      if (c.params.enterDuration !== undefined) c.params.enterDuration *= c.durationMs / c.params.duration!;
      if (c.params.duration !== undefined) c.params.duration = c.durationMs;
      if (c.params.piece) c.params.piece = { ...c.params.piece, start: c.startMs, duration: c.durationMs };
    }
    const fall = get('king-fall');
    if (fall) {
      const resultAt = get('result')!.startMs;
      const reactions = list.filter(c => c.objectId === fall.objectId && (c.effect === 'check' || c.effect === 'hit') && !c.hidden);
      const hits = custom?.events.filter(e => e.type === 'hit' && e.objectId === fall.objectId) || [];
      fall.startMs = Math.max(resultAt, edits.clips[fall.id]?.startMs ?? resultAt, ...reactions.map(end), ...hits.map(e => e.at + e.duration!));
    }
    const gift = get('gift');
    const hasGift = gift && !gift.hidden;
    let overlayEndMs = 0;
    const extend = (span: AnnotationSpan, local: number) => {
      if (span.mode !== 'time') return;
      if (span.timelineStartMs === undefined) overlayEndMs = Math.max(overlayEndMs, local + span.durationMs);
      else absoluteEnds.set(index, Math.max(absoluteEnds.get(index) ?? 0, span.timelineStartMs + span.durationMs));
    };
    if (span) {
      spanning.push({ index, nag, exit, span });
      extend(span, nag.startMs);
      // The tactical gift normally shares the badge's exit. Keep its own timing.
      if (hasGift && !exit.hidden) custom!.events.push({ type: 'nag-exit', at: exit.startMs, editorDuration: exit.durationMs, objectId: exit.objectId, giftOnly: true });
    }
    for (const mark of annotation?.marks || []) if (!mark.hidden && mark.span) extend(mark.span, mark.startMs || 0);
    // The stored duration of an analysed move already includes its original badge.
    // Keep explicit edits, copies and every other visible effect as timing constraints.
    const base = edits.segments[segment.id]?.durationMs ?? (span && segment.snapshot.cls ? 0 : segment.durationMs);
    const blocking = list.filter(c => !c.hidden && (!span || c !== nag && (c !== exit || hasGift)));
    const durationMs = Math.max(base, custom?.endMs || 0, ...blocking.map(end));
    return { ...segment, durationMs, ...(overlayEndMs ? { overlayEndMs } : {}), ...(custom?.events.length ? { annotationEvents: custom.events } : {}),
      ...(edits.beatStarts?.[segment.id] !== undefined ? { startMs: edits.beatStarts[segment.id] } : {}),
      snapshot: { ...segment.snapshot, cls: custom ? custom.cls : segment.snapshot.cls, nagAt: nag.startMs, pieces: list.filter(c => c.effect === 'move').map(c => c.params.piece!) } };
  });
  // Keep pauses independent of clip durations. An ordinary move can still grow
  // after a ripple, and a sequence aligned to music retains all its overlaps.
  if (edits.movePauses) {
    let delay = 0, cursor = 0;
    for (const segment of segments) {
      delay += edits.movePauses[segment.id] ?? 0;
      const origin = segment.startMs ?? cursor;
      segment.startMs = origin + delay;
      cursor = origin + segment.durationMs;
    }
  }
  // Resolve step counts only after all move starts are known. These are derived
  // clips, never written back to the project or used to push later moves.
  if (spanning.length || absoluteEnds.size) {
    const map = timeMap(segments);
    for (const [index, end] of absoluteEnds) {
      const s = segments[index];
      s.overlayEndMs = Math.max(s.overlayEndMs ?? 0, end - map.ranges[index].start);
    }
    for (const { index, nag, exit, span } of spanning) {
      if (span.mode === 'time' && span.timelineStartMs !== undefined) {
        nag.startMs = spanStart(span, map.ranges[index].start, nag.startMs);
        nag.spanControlled = true;
        segments[index].snapshot.nagAt = nag.startMs;
      }
      const end = spanEnd(span, map, index, nag.startMs);
      exit.spanControlled = true;
      if (end <= nag.startMs) nag.hidden = true;
      if (nag.hidden || !Number.isFinite(end)) { exit.hidden = true; continue; }
      const fit = Math.min(1, (end - nag.startMs) / (nagLeadMs(nag.durationMs) + (exit.hidden ? 0 : exit.durationMs)));
      if (fit < 1) { nag.durationMs *= fit; nag.spanControlled = true; exit.durationMs *= fit; }
      exit.startMs = end - exit.durationMs;
    }
  }
  const result = { ...project, objects, clips, segments };
  cache.set(project, result); cache.set(result, result); return result;
}

// Only this path may reuse verified media. Files and MCP candidates always
// undergo the full validation below, even when IDs and lengths are unchanged.
export function applyEdit(source: Project, change: (edits: Edits) => void): Project {
  const edits = cloneEdits(source.edits);
  change(edits);
  const retime = reconcileAnimationEdits(source, edits);
  reconcileLayers(source.edits, edits);
  const reuse = same(edits.assets, source.edits.assets);
  if (reuse && source.edits.assets) edits.assets = source.edits.assets;
  const project = { ...source, edits };
  checkEdits(project, reuse);
  validateTrackChanges(source, project);
  const ripple = !same(source.edits.movePauses, edits.movePauses);
  if (retime || ripple || !same(source.edits.annotations, edits.annotations)) return followMoveTiming(source, project, ripple, retime);
  return project;
}

// Generated landing sounds live on the global clock. Shift their source times
// without creating manual clip overrides that would disable later beat alignment.
function followMoveTiming(before: Project, after: Project, ripple: boolean, retime: boolean) {
  if (!ripple && after.edits.beatStarts) return after;
  const left = editedProject(before), right = editedProject(after);
  if (!ripple && !retime && left.segments.every((s, i) => s.durationMs === right.segments[i].durationMs)) return after;
  const oldRanges = timeMap(left.segments).ranges, ranges = timeMap(right.segments).ranges;
  const land = new Map(left.clips.filter(c => c.effect === 'land').map(c => [c.moveId, c.startMs]));
  const nextLand = retime ? new Map(right.clips.filter(c => c.effect === 'land').map(c => [c.moveId, c.startMs])) : land;
  let moved = false;
  const clips = after.clips.map(clip => {
    if (clip.effect !== 'sound' || after.edits.beatSync?.[clip.id] !== undefined || trackState(before, soundTrack(before, clip.id)).locked) return clip;
    if (ripple && after.edits.trackStates?.[after.edits.audio?.[clip.id]?.trackId ?? SFX]?.sync === false) return clip;
    // When a manual cue is reset it must still fall on the retimed move.
    if (!ripple && after.edits.clips[clip.id]?.startMs !== undefined) return clip;
    const index = Number(clip.id.slice(6)) - 1, segment = left.segments[index];
    if (!segment || oldRanges[index].start === ranges[index].start && land.get(segment.id) === nextLand.get(segment.id)) return clip;
    const at = land.get(segment.id)!;
    if (!ripple && Math.abs(clip.startMs - (oldRanges[index].start + at)) > .0001) return clip;
    const startMs = ripple ? clip.startMs + (ranges[index].start - oldRanges[index].start) : ranges[index].start + nextLand.get(segment.id)!;
    if (ripple && (startMs < -1e-7 || startMs + clip.durationMs > MAX_TIMELINE_MS)) throw new Error(tr('audio.outsideTimeline'));
    moved = true;
    return { ...clip, startMs: Math.max(0, startMs) };
  });
  return moved ? { ...after, clips } : after;
}

export function validateEdits(project: Project) {
  checkEdits(project, false);
}

const fail = () => { throw new Error(tr('project.invalidEdit')); };
function check(value: unknown): asserts value { if (!value) fail(); }
const fields = (o: unknown, keys: string[]) => check(o && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).every(k => keys.includes(k)));
const finite = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

// Project clips and imported animation presets accept the same keyframe data.
export function validateMotions(motions: Clip['motions'], effect: Clip['effect']) {
  if (motions === undefined) return 0;
  let frameCount = 0;
  check(effect !== 'sound' && motions && typeof motions === 'object' && !Array.isArray(motions) && Object.keys(motions).length <= 32);
  for (const [part, motion] of Object.entries(motions)) {
    check(/^(motion-piece|pc|badge|nag-halo|nag-ring|nag-particle|move-highlight|relation-flash):[\w:-]{1,128}$/.test(part));
    if (part.startsWith('nag-particle:')) check(['nag', 'nag-exit'].includes(effect) && /^nag-particle:(burst|dust|orbit)-(?:[0-9]|1[01])$/.test(part));
    fields(motion, ['frames', 'easing', 'tracks']); check(validEasing(motion.easing));
    const frames = motion.frames; check(Array.isArray(frames) && frames.length >= 2 && frames.length <= 128);
    frameCount += frames.length;
    let last = -1;
    for (const frame of frames) {
      fields(frame, ['offset', 'x', 'y', 'rotation', 'scale', 'opacity', 'easing']);
      check(finite(frame.offset, 0, 1) && frame.offset > last && validEasing(frame.easing)); last = frame.offset;
      for (const axis of ['x', 'y', 'rotation', 'scale', 'opacity'] as const) {
        const p = properties[axis]; check(finite(frame[axis], axis === 'scale' ? 0 : p.min, p.max));
      }
    }
    check(frames[0].offset === 0 && frames.at(-1)!.offset === 1);
    if (motion.tracks !== undefined) {
      fields(motion.tracks, ['x', 'y', 'scale', 'rotation', 'opacity']);
      for (const [axis, keys] of Object.entries(motion.tracks)) {
        check(Array.isArray(keys) && keys.length <= 128); frameCount += keys.length;
        let last = -1; const p = properties[axis];
        for (const key of keys) {
          fields(key, ['time', 'value', 'easing']);
          check(finite(key.time, 0, 1) && key.time > last && finite(key.value, axis === 'scale' ? 0 : p.min, p.max) && validEasing(key.easing)); last = key.time;
        }
      }
    }
  }
  return frameCount;
}

function checkEdits(project: Project, reuseMedia: boolean) {
  const edits = project.edits;
  fields(edits, ['objects', 'clips', 'copies', 'segments', 'movePauses', 'pending', 'trackStates', 'assets', 'library', 'audioClips', 'audioTracks', 'pieceAssets', 'boardStyle', 'camera', 'music', 'beats', 'beatSync', 'beatOffsets', 'beatStarts', 'fadePreviousPaths', 'overlays', 'composition', 'coordinates', 'audio', 'annotations', 'visualLayers', 'objectOrder', 'workArea', 'animationDefaults', 'effectDefaults', 'effectSwitches']);
  if (!validMoveSwitches(project)) throw new Error(tr('motion.invalid'));
  if (edits.animationDefaults !== undefined) validateRules(edits.animationDefaults);
  check(edits.fadePreviousPaths === undefined || typeof edits.fadePreviousPaths === 'boolean');
  if (edits.movePauses !== undefined) {
    check(edits.movePauses && typeof edits.movePauses === 'object' && !Array.isArray(edits.movePauses));
    const ids = new Set(project.segments.map(s => s.id));
    for (const [id, time] of Object.entries(edits.movePauses)) check(ids.has(id) && finite(time, 0, MAX_TIMELINE_MS));
  }
  if (edits.workArea !== undefined) {
    fields(edits.workArea, ['inMs', 'outMs']);
    const { inMs, outMs } = edits.workArea;
    check(inMs !== undefined || outMs !== undefined);
    if (inMs !== undefined) check(finite(inMs, 0, MAX_TIMELINE_MS - 1));
    if (outMs !== undefined) check(finite(outMs, (inMs ?? 0) + 1, MAX_TIMELINE_MS));
  }
  for (const key of ['objects', 'clips', 'segments'] as const) check(edits[key] && typeof edits[key] === 'object' && !Array.isArray(edits[key]));
  check(Array.isArray(edits.copies) && edits.copies.length <= 10000);
  if (!reuseMedia && edits.assets !== undefined) {
    const assetIds = new Set(project.assets.map(a => a.id));
    check(Array.isArray(edits.assets) && edits.assets.length <= 139);
    for (const asset of edits.assets) { validateEmbeddedAsset(asset); check(!assetIds.has(asset.id)); assetIds.add(asset.id); }
    check(edits.assets.reduce((sum, a) => sum + (a.source.kind === 'embedded' ? a.source.data.length : 0), 0) <= MAX_EMBEDDED_DATA);
  }
  if (edits.library !== undefined) {
    check(Array.isArray(edits.library) && edits.library.length <= (edits.assets?.length ?? 0));
    check(new Set(edits.library).size === edits.library.length && edits.library.every(id => edits.assets?.some(asset => asset.id === id)));
  }
  validateAnnotations(project);
  if (edits.pieceAssets !== undefined) {
    fields(edits.pieceAssets, PIECE_KEYS);
    for (const setting of Object.values(edits.pieceAssets)) {
      fields(setting, ['icon', 'move', 'capture']);
      for (const [field, id] of Object.entries(setting || {})) {
        const asset = edits.assets?.find(a => a.id === id);
        check(asset && asset.kind === (field === 'icon' ? 'image' : 'audio'));
        if (field !== 'icon') check(asset.source.kind === 'embedded' && asset.source.durationMs! <= 60000);
      }
    }
  }
  if (edits.boardStyle !== undefined) {
    fields(edits.boardStyle, ['light', 'dark']);
    for (const setting of Object.values(edits.boardStyle)) {
      fields(setting, ['color', 'texture']);
      if (setting?.color !== undefined) check(typeof setting.color === 'string' && /^#[\da-f]{6}$/i.test(setting.color));
      if (setting?.texture !== undefined) check(edits.assets?.some(a => a.id === setting.texture && a.kind === 'image'));
    }
  }
  if (edits.audioTracks !== undefined) {
    check(Array.isArray(edits.audioTracks) && edits.audioTracks.length <= 64);
    const ids = new Set<string>();
    for (const track of edits.audioTracks) {
      fields(track, ['id', 'name']);
      check(typeof track.id === 'string' && /^a:[\w-]{1,80}$/.test(track.id) && !ids.has(track.id));
      check(typeof track.name === 'string' && track.name.trim() && track.name.length <= 48);
      ids.add(track.id);
    }
  }
  if (edits.trackStates !== undefined) {
    check(edits.trackStates && typeof edits.trackStates === 'object' && !Array.isArray(edits.trackStates));
    const tracks = new Map<string, boolean>([['segments', false], ['annotations', false], ['plane:board', false], ['plane:pieces', false], ['camera', false], ['beats', false], ['music', true]]);
    for (const object of project.objects) {
      const audio = object.kind === 'audio'; tracks.set(object.id, audio); tracks.set(`group:${object.group}`, audio);
      if (!audio) for (const property of Object.keys(properties)) tracks.set(propertyTrack(object.id, property), false);
      for (const effect of audio ? ['sound'] : EFFECTS) tracks.set(effectTrack(object.id, effect), audio);
    }
    const audioIds = new Set(audioTrackIds(edits));
    for (const id of audioIds) tracks.set(id, true);
    for (const [id, state] of Object.entries(edits.trackStates)) {
      check(tracks.has(id)); fields(state, tracks.get(id) ? ['locked', 'muted', ...(audioIds.has(id) ? ['solo', 'sync'] : [])] : ['locked', 'hidden']);
      check(Object.values(state).every(value => typeof value === 'boolean'));
    }
  }
  const clips = new Map<string, Pick<Clip, 'id' | 'objectId' | 'moveId' | 'effect' | 'durationMs'>>(project.clips.map(c => [c.id, c]));
  if (edits.pending !== undefined) {
    check(Array.isArray(edits.pending) && edits.pending.length <= 10000);
    const ids = new Set<string>();
    for (const c of edits.pending) {
      fields(c, ['id', 'objectId', 'moveId', 'effect', 'durationMs']);
      check(typeof c.id === 'string' && c.id.length <= 512 && !c.id.startsWith('copy:') && !ids.has(c.id)); ids.add(c.id);
      check(project.objects.some(o => o.id === c.objectId) && (c.moveId === null || project.segments.some(s => s.id === c.moveId)));
      check([...EFFECTS, 'sound'].includes(c.effect) && finite(c.durationMs, 0, 60000));
      check(!!edits.clips[c.id] || edits.copies.some(copy => copy.sourceId === c.id));
      check(!clips.has(c.id) || clips.get(c.id)!.durationMs === 0);
      clips.set(c.id, c);
    }
  }
  for (const c of edits.copies) {
    fields(c, ['id', 'sourceId', 'startMs', 'durationMs']);
    check(typeof c.id === 'string' && /^copy:[\w-]{1,80}$/.test(c.id) && !clips.has(c.id) && copyable(clips.get(c.sourceId)?.effect) && !c.sourceId.startsWith('copy:'));
    check(finite(c.startMs, 0, clipTimeLimit(clips.get(c.sourceId)!)) && finite(c.durationMs, 1, Math.min(60000, clipTimeLimit(clips.get(c.sourceId)!) - c.startMs)));
    clips.set(c.id, { ...clips.get(c.sourceId)!, ...c });
  }
  let frameCount = 0;
  for (const [id, c] of Object.entries(edits.clips)) {
    fields(c, ['startMs', 'durationMs', 'hidden', 'easing', 'motions', 'animationSource']);
    const base = clips.get(id); check(base);
    if ('hidden' in c) check(typeof c.hidden === 'boolean' && (removable(base.effect) || id.startsWith('copy:')));
    if ('startMs' in c) check(finite(c.startMs, 0, clipTimeLimit(base)));
    if ('durationMs' in c) check((base.durationMs > 0 || base.effect === 'nag' || base.effect === 'nag-exit') && finite(c.durationMs, 1, 60000));
    if ('easing' in c) check(validEasing(c.easing));
    if ('animationSource' in c) check(base.effect !== 'sound' && (c.animationSource === 'auto' || c.animationSource === 'batch'));
    frameCount += validateMotions(c.motions, base.effect);
  }
  for (const [id, value] of Object.entries(edits.segments)) {
    fields(value, ['durationMs']); check(project.segments.some(s => s.id === id) && finite(value.durationMs, 1, 60000));
  }
  for (const [id, object] of Object.entries(edits.objects)) {
    check(project.objects.some(o => o.id === id && o.kind !== 'audio')); fields(object, ['visual', 'tracks']);
    if (object.visual !== undefined) fields(object.visual, Object.keys(properties));
    if (object.tracks !== undefined) fields(object.tracks, Object.keys(properties));
    for (const [prop, value] of Object.entries(object.visual || {})) {
      const p = properties[prop]; check(p && finite(value, p.min, p.max));
    }
    for (const [prop, frames] of Object.entries(object.tracks || {})) {
      const p = properties[prop]; check(p && Array.isArray(frames)); frameCount += frames.length;
      let last = -1;
      for (const frame of frames) {
        fields(frame, ['time', 'value', 'easing']);
        check(finite(frame.time, 0, 120000000) && frame.time > last && finite(frame.value, p.min, p.max) && validEasing(frame.easing)); last = frame.time;
      }
    }
  }
  check(frameCount <= 100000);
  validateCameraBeats(project);
  validateCreation(project);
  validateLayers(project);
  check(editedProject(project).segments.every(s => s.durationMs <= 60000));
  if (edits.movePauses) check(timeMap(editedProject(project).segments).duration <= MAX_TIMELINE_MS);
  check(editedProject(project).clips.filter(c => c.moveId === null).every(c => c.startMs + c.durationMs <= clipTimeLimit(c)));
}

// Pair the edited position segment while retaining all existing key times and values.
export function positionEasing(tracks: Record<string, Keyframe[]>, visual: Record<string, number>, from: number, to: number, easing: Easing, link: boolean | 0 | 2 = true): Record<string, Keyframe[]> {
  let result: Record<string, Keyframe[]> = Object.fromEntries(['x', 'y'].map(axis => {
    const source = tracks[axis] || [], next = source.map(k => ({ ...k }));
    for (const time of [from, to]) if (!next.some(k => k.time === time)) next.push({ time, value: sampleTrack(source, time, visual[axis]), easing: source[trackIndex(source, time)]?.easing || 'linear' });
    next.find(k => k.time === from)!.easing = easing;
    return [axis, next.sort((a, b) => a.time - b.time)];
  }));
  if (link === false || !Array.isArray(easing)) return result;
  const times = [...new Set(Object.values(result).flat().map(k => k.time))].sort((a, b) => a - b);
  const average = (a: number, b: number) => Math.hypot(...['x', 'y'].map(axis => sampleTrack(result[axis], b, visual[axis]) - sampleTrack(result[axis], a, visual[axis]))) * 1000 / (b - a);
  for (const time of link === 0 ? [from] : link === 2 ? [to] : [from, to]) {
    const control = time === from ? 0 : 2, i = times.indexOf(time), otherTime = times[i + (control === 0 ? -1 : 1)];
    if (otherTime === undefined) continue;
    const a = Math.min(time, otherTime), b = Math.max(time, otherTime), otherControl = control === 0 ? 2 : 0;
    const axis = Math.abs(sampleTrack(result.x, b, visual.x) - sampleTrack(result.x, a, visual.x)) >= Math.abs(sampleTrack(result.y, b, visual.y) - sampleTrack(result.y, a, visual.y)) ? 'x' : 'y';
    const neighbor = result[axis][trackIndex(result[axis], a)]?.easing || 'linear', edited = result.x.find(k => k.time === from)!.easing;
    const currentAverage = average(from, to), otherAverage = average(a, b);
    const velocity = neighbor === 'hold' ? 0 : Math.min(Math.abs(easingVelocity(control === 0 ? 0 : 1, edited)) * currentAverage, currentAverage * (control === 0 ? 10 : 11) / .001, otherAverage * (otherControl === 0 ? 10 : 11) / .001);
    const influence = (curve: Easing, c: number, avg: number) => Math.min(Array.isArray(curve) ? c === 0 ? curve[0] : 1 - curve[2] : 1 / 3, velocity ? avg * (c === 0 ? 10 : 11) / velocity : 1);
    result = positionEasing(result, visual, from, to, velocityEasing(edited, control, currentAverage, velocity, influence(edited, control, currentAverage)), false);
    if (neighbor !== 'hold') result = positionEasing(result, visual, a, b, velocityEasing(neighbor, otherControl, otherAverage, velocity, influence(neighbor, otherControl, otherAverage)), false);
  }
  return result;
}
export function velocityEasing(easing: Easing, control: number, average: number, velocity: number, influence: number) {
  const next = Array.isArray(easing) ? [...easing] : [1 / 3, 1 / 3, 2 / 3, 2 / 3];
  influence = Math.max(.001, Math.min(.999, influence)); next[control] = control === 0 ? influence : 1 - influence;
  if (average) next[control + 1] = control === 0 ? Math.max(0, Math.min(10, velocity / average * influence)) : Math.max(-10, Math.min(1, 1 - velocity / average * influence));
  return next;
}
// A new scene replaces the square elements. Track visibility, coordinate placement
// and unanimated transforms are invariant between seeks in the same scene.
const visualCache = new WeakMap<BoardElement, ReturnType<typeof prepareVisuals>>();
function prepareVisuals(board: BoardElement, project: Project, width: number, height: number, cameraView: boolean) {
  const unit = width / 8, objects = new Map(project.objects.map(o => [o.id, o]));
  const animated: ((time: number) => void)[] = [];
  let moving = false;
  for (const badge of board.querySelectorAll<HTMLElement>('.badge:not([data-track-id])')) {
    const result = badge.classList.contains('outcome-badge');
    const owner = result ? 'board' : badge.parentElement?.querySelector<HTMLElement>('.pc')?.dataset.objectId;
    if (owner) badge.dataset.trackId = effectTrack(owner, result ? badge.classList.contains('status-win') ? 'winner' : 'result' : 'nag');
  }
  // Surface and piece visibility are independent of scene transforms and
  // effect tracks. Hiding the grid must reveal what's underneath it.
  board.dataset.surfaceHidden = String(trackState(project, 'board').hidden);
  const order = layerOrder(project);
  const highlights = [...board.querySelectorAll<HTMLElement>('.sq.hl')];
  const highlightOwner = highlights.map(square => square.querySelector<HTMLElement>('.pc')?.dataset.objectId).find(Boolean);
  for (const square of highlights) square.dataset.trackHighlightHidden = String(!!highlightOwner && trackState(project, effectTrack(highlightOwner, 'target')).hidden);
  for (const el of board.querySelectorAll<HTMLElement>('[data-object-id],[data-track-id]')) {
    const id = el.dataset.trackId || el.dataset.objectId;
    const key = el.dataset.layerKey || (el.matches('.pc,.motion-piece') && el.dataset.objectId);
    const placement = key && order.get(key);
    if (id) el.dataset.trackHidden = String(trackState(project, id).hidden || !!(placement && placement.row?.hidden));
    if (placement) el.style.zIndex = String(placement.z + Number(el.classList.contains('nag-particle-anchor')));
  }
  for (const el of [board, ...board.querySelectorAll<HTMLElement>('[data-object-id]')]) {
    const object = objects.get(el === board ? 'board' : el.dataset.objectId ?? ""); if (!object) continue;
    const axes = Object.entries(properties).map(([key, p]) => ({
      key, base: object.visual[key] ?? p.value,
      keys: trackState(project, propertyTrack(object.id, key)).hidden ? undefined : object.tracks?.[key],
    }));
    const sample = (time: number) => {
      const v = Object.fromEntries(axes.map(axis => [axis.key, sampleTrack(axis.keys, time, axis.base)]));
      // Independent CSS transforms compose outside the existing WAAPI transform.
      el.style.translate = `${v.x * unit}px ${v.y * unit}px`;
      el.style.rotate = `${v.rotation}deg`;
      el.style.scale = v.stretch === 1 ? String(v.scale) : `${v.scale * v.stretch} ${v.scale / v.stretch}`;
      el.style.filter = v.opacity === 1 ? '' : `opacity(${Math.max(0, Math.min(1, v.opacity))})${el === board ? '' : ' drop-shadow(0 2px 1px #0002)'}`;
    };
    if (axes.some(a => a.keys?.length)) animated.push(sample);
    else sample(0);
    if (el === board) moving = axes.some(a => a.key !== 'opacity' && a.keys?.length);
  }
  const coordinate = project.edits.coordinates;
  for (const el of board.querySelectorAll<HTMLElement>('.coord')) {
    const square = el.parentElement!;
    el.style.visibility = project.edits.composition?.coordinates === false ? 'hidden' : '';
    el.style.transformOrigin = coordinate ? `${width / 2 - square.offsetLeft - el.offsetLeft}px ${height / 2 - square.offsetTop - el.offsetTop}px` : '';
    el.style.transform = coordinate ? `translate(${coordinate.x * unit}px, ${coordinate.y * unit}px) rotate(${coordinate.rotation}deg) scale(${coordinate.scale})` : '';
    el.style.opacity = String(coordinate?.opacity ?? 1);
  }
  const camera = !cameraView || trackState(project, 'camera').hidden ? undefined : resolveCamera(project).camera;
  const cameraActive = !!camera && !!(camera.keys.length || camera.shakes.length);
  board.dataset.cameraActive = String(cameraActive);
  // Set for the whole project rather than per frame, so that the borders do not
  // change their look when the camera comes to rest.
  board.dataset.moving = String(cameraActive || moving);
  if (!camera) board.style.transform = '';
  return { project, first: board.firstElementChild, width, height, cameraView, camera, animated };
}

export function applyVisuals(board: BoardElement, project: Project, time: number, reduced = false, cameraView = true) {
  let state = visualCache.get(board);
  const width = board.clientWidth, height = board.clientHeight;
  if (!state || state.project !== project || state.first !== board.firstElementChild || state.width !== width || state.height !== height || state.cameraView !== cameraView) {
    state = prepareVisuals(board, project, width, height, cameraView);
    visualCache.set(board, state);
  }
  for (const sample of state.animated) sample(time);
  if (state.camera) {
    const pose = cameraPose(state.camera, reduced ? state.camera.keys.filter(k => k.time <= time).at(-1)?.time ?? 0 : time, !reduced);
    const direction = project.output.flip ? -1 : 1, unit = width / 8;
    board.style.transform = `scale(${pose.scale}) rotate(${-pose.rotation}deg) translate(${-pose.x * unit * direction}px,${-pose.y * unit * direction}px)`;
  }
}

// Store changed top-level fields by reference, never DOM or per-frame snapshots.
export function createHistory(limit = 100) {
  type Command = [string[], unknown, unknown][];
  const past: Command[] = [], future: Command[] = [];
  const apply = (project: Project, command: Command, side: "before" | "after") => {
    const next = { ...project, edits: { ...project.edits } };
    for (const [path, before, after] of command) {
      const value = side === 'before' ? before : after;
      if (path.length === 1) Object.assign(next, { [path[0]]: value });
      else if (path.length === 2) { if (value === undefined) delete next.edits[path[1] as keyof Edits]; else Object.assign(next.edits, { [path[1]]: value }); }
      else { const group: Record<string, unknown> = { ...(next.edits[path[1] as 'objects' | 'clips' | 'segments' | 'trackStates']) }; Object.assign(next.edits, { [path[1]]: group }); if (value === undefined) delete group[path[2]]; else group[path[2]] = value; }
    }
    return next;
  };
  return {
    get canUndo() { return past.length > 0; }, get canRedo() { return future.length > 0; },
    push(before: Project, after: Project) {
      const command: Command = (Object.keys(after) as (keyof Project)[]).filter(k => k !== 'edits' && before[k] !== after[k]).map(k => [[k], before[k], after[k]]);
      for (const category of ['objects', 'clips', 'segments'] as const) {
        const a = before.edits[category], b = after.edits[category];
        for (const id of new Set([...Object.keys(a), ...Object.keys(b)])) if (!same(a[id], b[id])) command.push([['edits', category, id], a[id], b[id]]);
      }
      if (!same(before.edits.copies, after.edits.copies)) command.push([['edits', 'copies'], before.edits.copies, after.edits.copies]);
      for (const category of ['pending', 'trackStates', 'assets', 'library', 'audioClips', 'audioTracks', 'pieceAssets', 'boardStyle', 'camera', 'music', 'beats', 'beatSync', 'beatOffsets', 'beatStarts', 'fadePreviousPaths', 'movePauses', 'overlays', 'composition', 'coordinates', 'audio', 'annotations', 'visualLayers', 'objectOrder', 'workArea', 'animationDefaults', 'effectDefaults', 'effectSwitches'] as const)
        if (!same(before.edits[category], after.edits[category])) command.push([['edits', category], before.edits[category], after.edits[category]]);
      if (!command.length) return;
      past.push(command); if (past.length > limit) past.shift(); future.length = 0;
    },
    undo(project: Project) { const c = past.pop(); if (!c) return project; future.push(c); return apply(project, c, 'before'); },
    redo(project: Project) { const c = future.pop(); if (!c) return project; past.push(c); return apply(project, c, 'after'); },
    clear() { past.length = future.length = 0; },
  };
}
