import { tr } from './i18n.ts';
import type { TimeMap } from './playback.ts';
import type { AnnotationSpan, AnimationEvent, Clip, Edits, MoveAnnotations, PathEdit, Project, Relation, RelationStep, Segment, SquarePaint } from './types.ts';
import { displayNag, isStoredNag } from './nags.ts';
import { NAG_ENTER_MS, NAG_EXIT_MS, NAG_RING_MS, PATH_ENTER_MS, PATH_FADE_MS, PATH_STEP_MS, relationSteps, THREAT_MS } from './animation-plan.ts';

export const MAX_SPAN_STEPS = 10000;
export const MAX_SPAN_MS = 600000;
export const MAX_TIMELINE_MS = 120000000;

export function spanStart(span: AnnotationSpan | undefined, origin: number, local: number) {
  return span?.mode === 'time' && span.timelineStartMs !== undefined ? span.timelineStartMs - origin : local;
}

// The ring starts halfway through the entrance. A timed badge can be compressed
// to fit a short window, but restoring default timing reuses the original phase lengths.
export const nagLeadMs = (duration: number) => duration * (.5 + NAG_RING_MS / NAG_ENTER_MS);
export function nagTiming(edits: Edits, nag: Clip, exit: Clip) {
  const duration = (nag.spanControlled ? edits.clips[nag.id]?.durationMs : nag.durationMs) || NAG_ENTER_MS;
  const fade = (nag.spanControlled ? edits.clips[exit.id]?.durationMs : exit.durationMs) || NAG_EXIT_MS;
  const required = edits.clips[exit.id]?.hidden ? duration : nagLeadMs(duration) + fade;
  return { duration, maxStartMs: Math.max(0, 60000 - required) };
}

// Resolve against the actual move starts (including beat alignment). A span with
// no following boundary stays visible on the final frame, including audio tails.
export function spanEnd(span: AnnotationSpan, map: TimeMap, index: number, startMs: number) {
  if (span.mode === 'time') return spanStart(span, map.ranges[index].start, startMs) + span.durationMs;
  if (span.mode === 'end') return Infinity;
  return (map.ranges[index + span.steps]?.start ?? Infinity) - map.ranges[index].start;
}

export const pathKey = (r: Relation) => `${r.kind}:${r.from}:${r.via || '-'}:${r.to}`;
export const solidPaint = (color: string, opacity = 1): SquarePaint => ({ mode: 'solid', color, opacity });
export const isSquare = (s: unknown): s is string => typeof s === 'string' && /^[a-h][1-8]$/.test(s);
export const manualPath = (id: string) => id.startsWith('custom:');

// Store just the differences. Resetting all the controls restores the original project.
export function editAnnotations(edits: Edits, moveId: string, change: (a: MoveAnnotations) => void) {
  const all = edits.annotations ||= {}, a = all[moveId] ||= {};
  change(a);
  if (a.paths) {
    for (const [id, path] of Object.entries(a.paths)) {
      if (path.colors && !Object.keys(path.colors).length) delete path.colors;
      if (!Object.keys(path).length) delete a.paths[id];
    }
    if (!Object.keys(a.paths).length) delete a.paths;
  }
  if (!a.marks?.length) delete a.marks;
  if (!Object.keys(a).length) delete all[moveId];
  if (!Object.keys(all).length) delete edits.annotations;
}

// The original NAG events exist even on unanalysed moves, with zero duration.
// Activate those same IDs so timing edits, presets and copies survive a change of class.
export function nagDuration(clip: Pick<Clip, 'moveId' | 'effect' | 'durationMs'>, edits: Edits) {
  if (clip.durationMs || !clip.moveId || !edits.annotations?.[clip.moveId]?.nag) return clip.durationMs;
  return clip.effect === 'nag' ? NAG_ENTER_MS : clip.effect === 'nag-exit' ? NAG_EXIT_MS : clip.durationMs;
}

export function automaticPaths(segment: Segment) {
  const { relations, check } = segment.snapshot;
  const paths = new Map<string, Relation | null>(relations.map(r => [pathKey(r), r]));
  if (check && !relations.some(r => r.kind !== 'defense' && (r.via || r.to) === check)) paths.set('check', null);
  return paths;
}

export function pathOwner(segment: Segment, relation?: Relation | null) {
  return relation ? segment.after[relation.from] : 'board';
}

// Colour-only edits retain the original animation clips and their hand-edited timings.
export function replacesPath(path: PathEdit) {
  return !!path.squares || path.kind !== undefined || path.hit !== undefined || path.startMs !== undefined ||
    path.stepMs !== undefined || path.holdMs !== undefined || path.fadeMs !== undefined;
}

export function resolvePath(segment: Segment, id: string, path: PathEdit, clips: Clip[]) {
  const relation = segment.snapshot.relations.find(r => pathKey(r) === id);
  const original = relation ? relationSteps(relation).map(s => s.square) : id === 'check' ? [segment.snapshot.check!] : [];
  const squares = path.squares || original;
  const kind = path.kind ?? (relation?.kind === 'defense' ? 'defense' : 'attack');
  const target = !path.squares && relation?.via || squares.at(-1)!;
  const source = clips.find(c => !c.copied && (id === 'check' ? c.effect === 'check' :
    c.effect === 'relation' && c.params.relation && pathKey(c.params.relation) === id));
  const settle = clips.find(c => c.effect === 'settle')?.startMs ?? 0;
  const startMs = path.startMs ?? source?.startMs ?? settle, stepMs = path.stepMs ?? PATH_STEP_MS;
  const holdMs = path.holdMs ?? (manualPath(id) ? 300 : 0), fadeMs = path.fadeMs ?? PATH_FADE_MS;
  const span = (squares.length - 1) * stepMs;
  const exitMs = startMs + span + PATH_ENTER_MS + holdMs;
  const hit = squares.length > 1 && kind === 'attack' && (path.hit ?? true) && !!segment.after[target] && target !== segment.snapshot.check;
  // A reversed path may now strike the mover. Its stationary sprite appears at settle.
  const hitAt = Math.max(startMs + squares.indexOf(target) * stepMs + 40, segment.snapshot.pieces.some(p => p.to === target) ? settle : 0);
  const endMs = Math.max(exitMs + span + fadeMs, hit ? hitAt + THREAT_MS : 0);
  return { id, relation, squares, kind, target, hit, hitAt, startMs, stepMs, holdMs, fadeMs, exitMs, endMs, owner: pathOwner(segment, relation) };
}
export type ResolvedPath = ReturnType<typeof resolvePath>;

// These events are kept out of the saved chess facts. Reuse the live renderer's
// entry, impact and exit animations, with a separate step identity for each path.
export function pathEvents(segment: Segment, path: ResolvedPath): AnimationEvent[] {
  const events: AnimationEvent[] = [];
  const { squares, kind, target, owner, id } = path;
  const blocker = squares.indexOf(target);
  squares.forEach((square, i) => {
    const step: RelationStep = { square, attacked: kind === 'attack' && square === target && (squares.length > 1 || id === 'check'),
      tone: kind === 'defense' ? 'defense-path' : i > blocker ? 'xray-path' : 'attack-path' };
    const data = { pathId: id, objectId: owner, step };
    events.push({ ...data, type: 'relation-square', at: path.startMs + i * path.stepMs, duration: PATH_ENTER_MS },
      { ...data, type: 'relation-exit', at: path.exitMs + i * path.stepMs, duration: path.fadeMs });
  });
  if (path.hit) events.push({ pathId: id, type: 'hit', at: path.hitAt, duration: THREAT_MS, impact: { from: squares[0], target }, objectId: segment.after[target] });
  return events;
}

export function applyAnnotations(segment: Segment, clips: Clip[], a: MoveAnnotations) {
  const events: AnimationEvent[] = [];
  const cls = displayNag(a.nag === undefined ? segment.snapshot.cls : a.nag);
  const gift = segment.snapshot.freePiece;
  let endMs = 0;
  for (const clip of clips) {
    if (!cls && (clip.effect === 'nag' || clip.effect === 'nag-exit' && !(gift && gift.to !== segment.snapshot.pieces[0].to))) clip.hidden = true;
    if (!a.paths || clip.copied) continue;
    const id = clip.params.relation ? pathKey(clip.params.relation) : clip.params.step ? 'check' : '';
    const path = a.paths[id];
    if (!path || (!path.hidden && !replacesPath(path))) continue;
    // Suppress just the check flash, never the underlying check or king animation.
    if (clip.effect === 'check') delete clip.params.step;
    else clip.hidden = true;
  }
  for (const [id, edit] of Object.entries(a.paths || {})) {
    if (edit.hidden || !replacesPath(edit)) continue;
    const path = resolvePath(segment, id, edit, clips);
    events.push(...pathEvents(segment, path));
    endMs = Math.max(endMs, path.endMs);
  }
  for (const mark of a.marks || []) if (!mark.hidden && !mark.span && mark.durationMs !== undefined)
    endMs = Math.max(endMs, (mark.startMs || 0) + mark.durationMs);
  return { cls, events, endMs };
}

export function validateAnnotations(project: Project) {
  const all = project.edits.annotations;
  if (all === undefined) return;
  function check(valid: unknown): asserts valid {
    if (!valid) throw new Error(tr('project.invalidAnnotation'));
  }
  const record = (v: unknown) => v && typeof v === 'object' && !Array.isArray(v);
  const fields = (o: object, names: string[]) => check(record(o) && Object.keys(o).every(k => names.includes(k)));
  const range = (v: number, min: number, max: number) => check(Number.isFinite(v) && v >= min && v <= max);
  function span(value: AnnotationSpan) {
    check(record(value));
    if (value.mode === 'moves') {
      fields(value, ['mode', 'steps']);
      check(Number.isInteger(value.steps));
      range(value.steps, 1, MAX_SPAN_STEPS);
    } else if (value.mode === 'time') {
      fields(value, ['mode', 'durationMs', 'timelineStartMs']);
      range(value.durationMs, 1, MAX_SPAN_MS);
      if (value.timelineStartMs !== undefined) range(value.timelineStartMs, 0, MAX_TIMELINE_MS - value.durationMs);
    } else {
      fields(value, ['mode']);
      check(value.mode === 'end');
    }
  }
  const color = (v: unknown) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v);
  const paint = (p: SquarePaint, path = false) => {
    fields(p, ['mode', 'color', 'endColor', 'angle', 'periodMs', 'opacity']);
    check(['solid', 'linear', 'radial', 'cycle', 'flow', 'rainbow'].includes(p.mode) || path && p.mode === 'along');
    check(color(p.color));
    if (p.endColor !== undefined || !['solid', 'rainbow'].includes(p.mode)) check(color(p.endColor));
    range(p.opacity, 0, 1);
    if (p.angle !== undefined) range(p.angle, -360, 360);
    if (p.periodMs !== undefined) range(p.periodMs, 100, 60000);
  };
  const segments = new Map(project.segments.map(s => [s.id, s]));
  const images = new Set(project.edits.assets?.filter(a => a.kind === 'image').map(a => a.id));
  const customId = (v: unknown) => typeof v === 'string' && /^custom:[\w-]{1,80}$/.test(v);
  let count = 0;
  check(record(all));
  for (const [moveId, a] of Object.entries(all)) {
    const segment = segments.get(moveId);
    check(segment);
    fields(a, ['nag', 'nagSpan', 'nagSize', 'from', 'to', 'paths', 'marks']);
    if (a.nagSpan !== undefined) span(a.nagSpan);
    if (a.nagSize !== undefined) range(a.nagSize, .1, 4);
    if (a.nag !== undefined && a.nag !== null) check(isStoredNag(a.nag));
    if (a.from !== undefined) paint(a.from);
    if (a.to !== undefined) paint(a.to);
    if (a.paths !== undefined) {
      check(record(a.paths) && Object.keys(a.paths).length <= 160);
      const generated = automaticPaths(segment);
      for (const [id, p] of Object.entries(a.paths)) {
        fields(p, ['squares', 'kind', 'hidden', 'hit', 'startMs', 'stepMs', 'holdMs', 'fadeMs', 'paint', 'colors']);
        check(generated.has(id) || customId(id) && p.squares !== undefined);
        if (p.kind !== undefined) check(p.kind === 'attack' || p.kind === 'defense');
        if (p.hidden !== undefined) check(typeof p.hidden === 'boolean');
        if (p.hit !== undefined) check(typeof p.hit === 'boolean');
        if (p.squares !== undefined) {
          check(Array.isArray(p.squares) && p.squares.length >= 1 && p.squares.length <= 64);
          check(p.squares.every(isSquare) && new Set(p.squares).size === p.squares.length);
        }
        if (p.startMs !== undefined) range(p.startMs, 0, 60000);
        if (p.stepMs !== undefined) range(p.stepMs, 0, 60000);
        if (p.holdMs !== undefined) range(p.holdMs, 0, 60000);
        if (p.fadeMs !== undefined) range(p.fadeMs, 1, 60000);
        if (p.paint !== undefined) paint(p.paint, true);
        const squares = p.squares || resolvePath(segment, id, p, []).squares;
        if (p.colors !== undefined) {
          check(record(p.colors));
          for (const [square, style] of Object.entries(p.colors)) { check(squares.includes(square)); paint(style); }
        }
        count += squares.length;
      }
    }
    if (a.marks !== undefined) {
      check(Array.isArray(a.marks) && a.marks.length <= 128);
      const ids = new Set<string>();
      for (const mark of a.marks) {
        check(record(mark));
        const base = ['id', 'shape', 'square', 'hidden', 'startMs', 'durationMs', 'span'];
        if (mark.span !== undefined) span(mark.span);
        check(customId(mark.id) && !ids.has(mark.id) && isSquare(mark.square));
        ids.add(mark.id);
        if (mark.hidden !== undefined) check(typeof mark.hidden === 'boolean');
        if (mark.startMs !== undefined) range(mark.startMs, 0, 59999);
        if (mark.durationMs !== undefined) range(mark.durationMs, 1, 60000 - (mark.startMs || 0));
        if (mark.shape === 'image') {
          fields(mark, [...base, 'assetId', 'size', 'rotation', 'opacity', 'behind']);
          check(images.has(mark.assetId) && typeof mark.behind === 'boolean');
          range(mark.size, .05, 8); range(mark.opacity, 0, 1); range(mark.rotation, -3600, 3600);
        } else {
          fields(mark, [...base, 'paint', 'size']);
          if (mark.size !== undefined) range(mark.size, .05, 8);
          check(['fill', 'ring', 'border', 'dot', 'cross'].includes(mark.shape));
          paint(mark.paint);
        }
      }
      count += ids.size;
    }
    check(count <= 50000);
  }
}
