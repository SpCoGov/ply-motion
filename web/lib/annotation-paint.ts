import { effectEnabled } from './effect-switches.ts';
import type { AnimationEvent, AnimationPlan, BoardElement, Move, Project, SquareMark, SquarePaint } from './types.ts';
import { layerOrder, nagKey } from './layers.ts';
import { displayNag, moveNag, nagColor } from './nags.ts';
import { pathKey, spanEnd } from './annotations.ts';
import type { TimeMap } from './playback.ts';
import { relationSteps } from './animation-plan.ts';
import { colorSampler, paintKey } from './color-preview.ts';

export type PaintSampler = (time: number) => void;
type Shape = Exclude<SquareMark['shape'], 'image'>;

export function moveHighlights(project: Project | undefined, move: Move) {
  if (!effectEnabled(project,move.ply,'highlight')) return [];
  const segment = project?.segments[move.ply - 1], a = segment && project?.edits.annotations?.[segment.id];
  const cls = displayNag(a?.nag === undefined ? (segment ? segment.snapshot.cls : moveNag(move)) : a.nag);
  return (['from', 'to'] as const).map(key => ({ square: move[key], color: nagColor(cls), paint: a?.[key], key: paintKey(segment?.id, key) }));
}

function mix(a: string, b: string, t: number) {
  const c = (i: number) => parseInt(a.slice(i, i + 2), 16), d = (i: number) => parseInt(b.slice(i, i + 2), 16);
  return '#' + [1, 3, 5].map(i => Math.round(c(i) * (1 - t) + d(i) * t).toString(16).padStart(2, '0')).join('');
}

// Time is the authored local time in ms, so pause, seek, reverse and offline rendering agree.
export function samplePaint(p: SquarePaint, ms: number, progress = 0) {
  const phase = (ms / (p.periodMs || 1200)) % 1;
  const angle = (p.angle ?? 90) + (p.mode === 'flow' ? 360 * phase : 0);
  const color = p.mode === 'cycle' ? mix(p.color, p.endColor!, .5 - .5 * Math.cos(2 * Math.PI * phase))
    : p.mode === 'along' ? mix(p.color, p.endColor!, progress)
    : p.mode === 'rainbow' ? `hsl(${360 * phase} 90% 60%)` : p.color;
  return { color, angle };
}

export function paintBackground(p: SquarePaint, ms: number, progress = 0) {
  const { color, angle } = samplePaint(p, ms, progress);
  if (p.mode === 'radial') return `radial-gradient(circle, ${color}, ${p.endColor})`;
  if (p.mode === 'linear' || p.mode === 'flow') return `linear-gradient(${angle}deg, ${color}, ${p.endColor})`;
  return color;
}

const stepProgress = (squares: string[], square: string) => Math.max(0, squares.indexOf(square)) / Math.max(1, squares.length - 1);

export function pathPaintAt(paint: SquarePaint, squares: string[], square: string) {
  if (paint.mode !== 'along') return paint;
  const progress = stepProgress(squares, square);
  return { ...paint, mode: 'solid' as const, color: samplePaint(paint, 0, progress).color };
}

function drawTile(ctx: CanvasRenderingContext2D, shape: Shape, p: SquarePaint, time: number, at: number) {
  const { color, angle } = samplePaint(p, time, at);
  let fill: string | CanvasGradient = color;
  if (p.mode === 'linear' || p.mode === 'flow') {
    const rad = angle * Math.PI / 180, dx = Math.sin(rad), dy = -Math.cos(rad);
    const r = (Math.abs(dx) + Math.abs(dy)) / 2;
    fill = ctx.createLinearGradient(.5 - dx * r, .5 - dy * r, .5 + dx * r, .5 + dy * r);
  } else if (p.mode === 'radial') fill = ctx.createRadialGradient(.5, .5, 0, .5, .5, Math.SQRT1_2);
  if (typeof fill !== 'string') { fill.addColorStop(0, color); fill.addColorStop(1, p.endColor!); }
  ctx.fillStyle = ctx.strokeStyle = fill;
  ctx.lineWidth = .065;
  ctx.beginPath();
  switch (shape) {
    case 'fill': ctx.fillRect(0, 0, 1, 1); break;
    case 'ring': ctx.arc(.5, .5, .45, 0, Math.PI * 2); ctx.stroke(); break;
    case 'border': ctx.strokeRect(.035, .035, .93, .93); break;
    case 'dot': ctx.arc(.5, .5, .15, 0, Math.PI * 2); ctx.fill(); break;
    case 'cross':
      ctx.lineCap = 'round';
      ctx.moveTo(.23, .23); ctx.lineTo(.77, .77); ctx.moveTo(.77, .23); ctx.lineTo(.23, .77); ctx.stroke();
      break;
  }
}

export function attachPaint(tile: HTMLElement, paint: SquarePaint, samplers: PaintSampler[], key: string, shape: Shape = 'fill', progress = 0) {
  tile.dataset.paint = paint.mode;
  // Flat colours use the existing CSS/Canvas fill path, even on a 64-square chase.
  if (shape === 'fill' && !['linear', 'radial', 'flow'].includes(paint.mode)) {
    const alpha = Math.round(paint.opacity * 255).toString(16).padStart(2, '0');
    const draw = colorSampler(tile, key, paint, (value, time) => {
      const { color } = samplePaint(value, time, progress);
      tile.style.background = color.startsWith('#') ? color + alpha : color.replace(')', ` / ${paint.opacity})`);
    });
    draw(0);
    if (paint.mode === 'cycle' || paint.mode === 'rainbow') samplers.push(draw);
    return;
  }
  tile.style.background = 'transparent';
  const layer = document.createElement('canvas');
  layer.className = 'annotation-paint';
  layer.width = layer.height = 192;
  layer.style.opacity = String(paint.opacity);
  const ctx = layer.getContext('2d')!;
  const draw = colorSampler(tile, key, paint, (value, time) => {
    ctx.setTransform(layer.width, 0, 0, layer.height, 0, 0);
    ctx.clearRect(0, 0, 1, 1);
    drawTile(ctx, shape, value, time, progress);
  });
  draw(0);
  tile.append(layer);
  if (['cycle', 'flow', 'rainbow'].includes(paint.mode)) samplers.push(draw);
}

// A move's own squares keep their highlight color under its attack and x-ray paths.
// Mark the tile itself, since overlapping moves share the squares of one board.
export function keepHighlight(tile: HTMLElement) {
  tile.classList.toggle('on-highlight', !!tile.parentElement?.classList.contains('hl'));
}

export function stylePath(tile: HTMLElement, event: AnimationEvent, project: Project | undefined, moveId: string | undefined, samplers: PaintSampler[]) {
  const id = event.pathId || (event.relation ? pathKey(event.relation) : 'check');
  const path = moveId && project?.edits.annotations?.[moveId]?.paths?.[id];
  if (!path) return;
  const square = event.step!.square, paint = path.colors?.[square] || path.paint;
  if (event.pathId || paint) tile.dataset.path = id;
  if (!paint) return;
  let progress = 0;
  if (paint.mode === 'along') {
    const relation = event.relation || (!path.squares && project?.segments.find(s => s.id === moveId)?.snapshot.relations.find(r => pathKey(r) === id));
    const squares = path.squares || (relation ? relationSteps(relation).map(s => s.square) : [square]);
    progress = stepProgress(squares, square);
  }
  attachPaint(tile, paint, samplers, paintKey(moveId, 'path', id, path.colors?.[square] ? square : ''), 'fill', progress);
}

type TimedMark = { mark: SquareMark; offset: number; end: number; ply: number };
type TimedBadge = { square: string; cls: NonNullable<AnimationPlan['cls']>; enter: AnimationEvent; exit?: AnimationEvent; end: number; ply: number };

// Index authored spans once per project. A timed annotation can now start
// before its source move. Avoid scanning unannotated future moves on every cut.
const spanSources = new WeakMap<Project, number[]>();
function sourceIndices(project: Project) {
  let indices = spanSources.get(project);
  if (!indices) {
    indices = [];
    const all = project.edits.annotations;
    if (all) project.segments.forEach(({ id }, i) => {
      const a = all[id];
      if (a?.nagSpan || a?.marks?.some(mark => mark.span)) indices!.push(i);
    });
    spanSources.set(project, indices);
  }
  return indices;
}

// Only carry the annotation into the new scene. Replaying the old move would also
// bring back captured pieces. Negative starts preserve the phase when scrubbing.
export function spanningAnnotations(project: Project, plans: AnimationPlan[], map: TimeMap, index: number) {
  const marks: TimedMark[] = [], badges: TimedBadge[] = [];
  const covering = new Map<string, number>();
  const order = layerOrder(project);
  const priority = (ply: number) => order.get(nagKey(project.segments[ply - 1].id))!.z;
  const all = project.edits.annotations;
  const scene = map.ranges[index];
  const until = Math.max(scene.end, map.ranges[index + 1]?.start ?? Infinity);
  if (all) for (const i of sourceIndices(project)) {
    const a = all[project.segments[i].id];
    if (!a) continue;
    const offset = scene.start - map.ranges[i].start;
    for (const mark of a.marks || []) if (mark.span && !mark.hidden) {
      const start = mark.startMs ?? 0;
      if (mark.span.mode === 'time' && mark.span.timelineStartMs !== undefined) {
        const at = mark.span.timelineStartMs;
        if (at < until && at + mark.span.durationMs > scene.start)
          marks.push({ mark, offset: scene.start - at + start, end: start + mark.span.durationMs, ply: i + 1 });
      } else if (i <= index) {
        const end = spanEnd(mark.span, map, i, start);
        if (end > offset && end > start) marks.push({ mark, offset, end, ply: i + 1 });
      }
    }
    const plan = plans[i];
    if (!a.nagSpan || !plan.cls || order.get(nagKey(project.segments[i].id))?.row?.hidden) continue;
    if (i > index && (a.nagSpan.mode !== 'time' || a.nagSpan.timelineStartMs === undefined || a.nagSpan.timelineStartMs >= until)) continue;
    const event = (type: 'nag' | 'nag-exit') => plan.events.find(e => e.type === type && e.clipId && !e.copied && !e.hidden);
    const enter = event('nag');
    if (!enter) continue;
    const end = spanEnd(a.nagSpan, map, i, enter.at) - offset;
    if (end <= 0) continue;
    // A permanent badge already present at this scene's start fully covers
    // lower layers on that square. They need no DOM or animation objects.
    if (enter.at <= offset && end === Infinity)
      covering.set(plan.move.to, Math.max(covering.get(plan.move.to) || 0, priority(i + 1)));
    const exit = event('nag-exit');
    badges.push({ square: plan.move.to, cls: plan.cls, ply: i + 1, end, enter: { ...enter, at: enter.at - offset },
      exit: exit && { ...exit, at: exit.at - offset } });
  }
  return { marks, badges: badges.filter(b => priority(b.ply) >= (covering.get(b.square) || 0)) };
}
export type SpanningAnnotations = ReturnType<typeof spanningAnnotations>;

export function addSquareMarks(board: BoardElement, project: Project, moveId: string | null, samplers: PaintSampler[], carried: TimedMark[] = []) {
  const added: HTMLElement[] = [];
  const local = moveId ? project.edits.annotations?.[moveId]?.marks || [] : [];
  function add(mark: SquareMark, offset: number, end: number, ply?: number) {
    if (mark.hidden) return;
    const tile = document.createElement('span');
    tile.className = 'square-mark';
    tile.dataset.mark = mark.id;
    tile.dataset.layerKey = (ply ? project.segments[ply - 1].id : moveId) + '/' + mark.id;
    if (ply) tile.dataset.sourcePly = String(ply);
    tile.dataset.shape = mark.shape;
    tile.dataset.trackId = 'annotations';
    if (mark.shape === 'image') {
      const source = project.edits.assets?.find(a => a.id === mark.assetId)?.source;
      if (source?.kind !== 'embedded') return;
      const img = document.createElement('img');
      img.src = source.data; img.alt = ''; img.draggable = false;
      tile.style.transform = `rotate(${mark.rotation}deg) scale(${mark.size})`;
      tile.style.opacity = String(mark.opacity);
      if (mark.behind) tile.dataset.behind = 'true';
      tile.append(img);
    } else {
      if (mark.size && mark.size !== 1) tile.style.scale = String(mark.size);
      const paints: PaintSampler[] = [];
      attachPaint(tile, mark.paint, paints, paintKey(ply ? project.segments[ply - 1].id : moveId, 'mark', mark.id), mark.shape);
      for (const paint of paints) samplers.push(time => {
        const local = time + offset;
        if (local >= (mark.startMs || 0) && local < end) paint(local);
      });
    }
    const start = mark.startMs || 0;
    if (start > offset || Number.isFinite(end))
      samplers.push(time => { tile.style.visibility = time + offset >= start && time + offset < end ? '' : 'hidden'; });
    board.querySelector(`[data-sq="${mark.square}"]`)!.append(tile);
    added.push(tile);
  }
  for (const item of carried) add(item.mark, item.offset, item.end, item.ply);
  for (const mark of local) if (!mark.span) add(mark, 0, (mark.startMs || 0) + (mark.durationMs ?? Infinity));
  return added;
}

// Reduced motion keeps the same authored colours and squares, without entrance or impact motion.
export function staticAnnotations(board: BoardElement, project: Project, plan: AnimationPlan) {
  const segment = project.segments[plan.move.ply - 1], a = project.edits.annotations?.[segment.id];
  const samplers: PaintSampler[] = [];
  if (!a) return samplers;
  const square = (name: string) => board.querySelector<HTMLElement>(`[data-sq="${name}"]`)!;
  for (const mark of moveHighlights(project, plan.move)) {
    if (!mark.paint) continue;
    const parent = square(mark.square), tile = document.createElement('span');
    parent.dataset.customHighlight = 'true';
    tile.className = 'move-highlight';
    tile.dataset.trackId = segment.objectId + '/effect/target';
    attachPaint(tile, mark.paint, [], mark.key);
    parent.append(tile);
  }
  for (const event of plan.events) {
    if (!event.step || event.hidden || !['relation-square', 'check'].includes(event.type)) continue;
    const id = event.pathId || (event.relation ? pathKey(event.relation) : 'check');
    if (!a.paths?.[id]) continue;
    const tile = document.createElement('span');
    tile.className = `relation-flash ${event.step.tone}${event.step.attacked ? ' under-attack' : ''}`;
    stylePath(tile, event, project, segment.id, []);
    square(event.step.square).append(tile);
    keepHighlight(tile);
  }
  addSquareMarks(board, project, segment.id, samplers);
  return samplers;
}
