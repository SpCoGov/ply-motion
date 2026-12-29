import { effectEnabled } from './effect-switches.ts';
import { tr, localizedTable } from './i18n.ts';
import type { BoardElement, Project, Move, SceneOptions, Scene, AnimationEvent, AnimationPlan, RelationStep, TimelineOptions, Color, OutcomeMarker, Motion, Segment } from './types.ts';
import { layerOrder, nagKey } from './layers.ts';
import { timeMap } from './playback.ts';
import { Chess } from '../vendor/chess.ts';
import { renderBoard, pieceSource, sizeNag, sqCR } from './board.ts';
import { glyphSvg, statusGlyph, tacticGlyph } from './glyphs.ts';
import { outcomeMarkers } from './game.ts';
import { nagColor } from './nags.ts';
import { addSquareMarks, spanningAnnotations, type SpanningAnnotations, attachPaint, keepHighlight, moveHighlights, stylePath, type PaintSampler } from './annotation-paint.ts';
import { buildAnimationPlan, kingFallFrames, nagFrames, timelineTime, HIGHLIGHT_FADE_MS, NAG_ENTER_MS, NAG_RING_MS, NAG_EXIT_MS } from './animation-plan.ts';
import { cssEasing, editedProject, effectTrack, propertyTrack, trackState } from './editing.ts';
import { motionFrames, motionKeyframes, motionEasing, sampleMotion } from './motion-keyframes.ts';
import { nagExitFrames, NAG_PARTICLE_PREFIX } from './nag-presets.ts';

const EASE = 'cubic-bezier(.2,.8,.2,1)';
const partLabels: Record<string, string> = localizedTable(() => ({
  'motion-piece': tr('piece.name'), pc: tr('piece.name'), badge: tr('effect.badge'),
  'nag-halo': tr('effect.halo'), 'nag-ring': tr('effect.ring'),
  'move-highlight': tr('effect.highlight'), 'relation-flash': tr('annotation.path'),
}));

// One clock for every primitive. Abort wakes the pending delay immediately.
export async function runTimeline(events: AnimationEvent[], duration: number, { signal, dispatch, now = () => performance.now() }: TimelineOptions) {
  if (signal?.aborted) return false;
  const start = now();
  let timer: ReturnType<typeof setTimeout> | undefined, wake: (() => void) | undefined;
  const abort = () => { clearTimeout(timer); wake?.(); };
  signal?.addEventListener('abort', abort, { once: true });
  try {
    for (const event of [...events, { at: duration, type: 'complete' as const }]) {
      if (signal?.aborted) return false;
      const delay = event.at - (now() - start);
      if (delay > 0) await new Promise<void>(resolve => { wake = resolve; timer = setTimeout(resolve, delay); });
      if (signal?.aborted) return false;
      dispatch(event);
    }
    return true;
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', abort); }
}

// Build once per move. DOM lifetimes are reversible, including captures and promotion.
export function createMoveScene(board: BoardElement, move: Move, options: SceneOptions = {}): Scene {
  return buildMoveScene(board, move, options);
}

function buildMoveScene(board: BoardElement, move: Move, options: SceneOptions, spans?: SpanningAnnotations): Scene {
  const { flip = false, chesscom = false, outcome = null, identity = null, project } = options;
  const speed = Math.min(2, Math.max(.5, Number(options.speed) || 1));
  const plan = options.plan || buildAnimationPlan(move, { outcome });
  const animations: Animation[] = [], temporary: HTMLElement[] = [], ghosts = new Map<string, { img: HTMLImageElement; x: number; y: number; tilt: number }>(), paths = new Map<RelationStep, HTMLElement>();
  const motions: Motion[] = [];
  const samplers: PaintSampler[] = [];
  const motionElements = new Map<HTMLElement, { motion: Motion; objectId: string }[]>();
  let logicalTime = 0, activeEvent: AnimationEvent | null = null;
  const lifetimes = new Map<HTMLElement, [number, number]>();
  const initialized = new Set<HTMLElement>();
  const previous = options.previousMove;
  const oldHighlights = 'previousMove' in options
    ? previous ? moveHighlights(project, previous) : []
    : Array.from(board.querySelectorAll<HTMLElement>('.hl'), el => ({ square: el.dataset.sq!, color: el.style.getPropertyValue('--hl-col') || '#edf272', paint: undefined }));
  const unit = board.clientWidth / 8;
  const square = (sq: string) => board.querySelector<HTMLElement>(`[data-sq="${sq}"]`)!;
  const piece = (sq: string) => square(sq)?.querySelector<HTMLImageElement>('.pc')!;
  const animate = (el: HTMLElement | null | undefined, frames: Keyframe[], duration: number, delay = 0, easing = EASE) => {
    if (!el) return;
    const base = ({ promotion: 200, nag: NAG_ENTER_MS, 'nag-exit': NAG_EXIT_MS, gift: 220, result: 240, winner: 240 } as Record<string, number>)[activeEvent?.type ?? ''];
    const ratio = base && activeEvent?.editorDuration !== undefined ? activeEvent!.editorDuration! / base : 1;
    if (activeEvent?.easing) { easing = cssEasing(activeEvent.easing); frames = frames.map(({ easing, ...frame }) => frame); }
    // The king's foot slides relative to its own sprite, independent of board orientation.
    const flipMotion = flip && activeEvent?.type !== 'king-fall';
    let motion: Motion | undefined, rendered: Motion | undefined;
    if (activeEvent?.clipId) {
      const part = el.className.split(' ')[0], square = el.closest<HTMLElement>('.sq')?.dataset.sq;
      const id = el.dataset.partId || `${part}:${square || el.dataset.objectId || 'board'}`;
      const edit = activeEvent.motions?.[id];
      const label = part === 'nag-particle' ? tr('effect.particle', { index: el.dataset.particleIndex })
        : partLabels[part] ?? tr('inspector.part');
      motion = { id, clipId: activeEvent.clipId, label: square ? `${label} · ${square}` : label,
        startMs: logicalTime + delay * ratio, durationMs: duration * ratio,
        frames: edit && activeEvent.easing ? edit.frames.map(f => ({ ...f, easing: 'linear' as const })) : edit?.frames || motionFrames(frames, unit, flipMotion),
        easing: activeEvent.easing || edit?.easing || motionEasing(easing), tracks: edit?.tracks };
      motions.push(motion);
      const objectId = el.dataset.objectId || activeEvent.objectId || 'board';
      const parts = motionElements.get(el);
      if (parts) parts.push({ motion, objectId });
      else motionElements.set(el, [{ motion, objectId }]);
      const tracks = Object.fromEntries(Object.entries(edit?.tracks || {}).filter(([axis]) => !project || !trackState(project, propertyTrack(objectId, axis)).hidden));
      rendered = { ...motion, tracks: Object.keys(tracks).length ? tracks : undefined };
      if (edit) { frames = motionKeyframes(rendered.tracks ? [0, 1].map(offset => ({ ...sampleMotion(rendered!, 0), offset, easing: 'linear' })) : rendered.frames, unit, flipMotion); easing = cssEasing(rendered.easing); }
    }
    // An entrance entirely before this scene is a static pose, including when
    // seeking backwards inside this move. Only its future exit needs an animation.
    const settled = logicalTime < 0 && logicalTime + (duration + delay) * ratio <= 0 && !rendered?.tracks;
    if (!initialized.has(el) || settled) {
      const frame = settled ? frames.at(-1)! : frames[0];
      for (const key of ['opacity', 'transform'] as const) if (frame[key] !== undefined) el.style[key] = String(frame[key]);
      initialized.add(el);
    }
    if (settled) return;
    const animation = el.animate(frames, { duration: duration * ratio / speed, delay: delay * ratio / speed, easing, fill: 'forwards' });
    animation.pause(); animation.currentTime = -1;
    // Hold the first/last state instead of resetting a paused animation every
    // frame for the rest of the game. A backward seek re-enters the interval.
    const start = logicalTime, end = (delay + duration) * ratio;
    let last = -1;
    samplers.push(time => {
      const elapsed = time - start;
      const at = elapsed < delay * ratio ? -1 : Math.min(elapsed, end) / speed;
      if (at === last) return;
      animation.currentTime = at; last = at;
      if (rendered?.tracks && at >= 0) {
        const frame = sampleMotion(rendered, (time - rendered.startMs) / rendered.durationMs);
        (animation.effect as KeyframeEffect).setKeyframes(motionKeyframes([0, 1].map(offset => ({ ...frame, offset, easing: 'linear' })), unit, flipMotion));
      }
    });
    animations.push(animation); return animation;
  };
  const add = <T extends HTMLElement>(el: T, parent: HTMLElement = board): T => { parent.appendChild(el); temporary.push(el); lifetimes.set(el, [logicalTime / speed, activeEvent?.copied ? (logicalTime + activeEvent.editorDuration!) / speed : Infinity]); if (activeEvent?.copied) el.dataset.copy = 'true'; if (activeEvent?.objectId) el.dataset.trackId = effectTrack(activeEvent.objectId, activeEvent.type); return el; };
  function ghost(type: string, color: Color, sq: string) {
    const img = document.createElement('img'), p = sqCR(sq, flip);
    img.dataset.objectId = identity?.before[sq] || '';
    if (img.dataset.objectId) img.dataset.trackId = effectTrack(img.dataset.objectId, 'move');
    img.className = 'motion-piece'; img.src = pieceSource(type, color, chesscom, project); img.alt = ''; img.draggable = false;
    img.style.left = (p.c * 12.5 + .625) + '%'; img.style.top = (p.r * 12.5 + .625) + '%';
    return add(img);
  }
  function hit(sq: string, from: string, duration: number) {
    const a = sqCR(from, flip), b = sqCR(sq, flip);
    const tilt = (Math.sign(b.c - a.c || a.r - b.r) || 1) * 32;
    animate(piece(sq), [
      { transform: 'rotate(0deg)', offset: 0 },
      { transform: `rotate(${tilt}deg)`, offset: .25 },
      { transform: `rotate(${-tilt * .45}deg)`, offset: .55 },
      { transform: `rotate(${tilt * .18}deg)`, offset: .78 },
      { transform: 'rotate(0deg)', offset: 1 },
    ], duration, 0, 'ease-in-out');
  }
  function flashPath(step: RelationStep, duration: number) {
    const tile = document.createElement('span');
    tile.className = `relation-flash ${step.tone}${step.attacked ? ' under-attack' : ''}`;
    add(tile, square(step.square));
    keepHighlight(tile);
    stylePath(tile, activeEvent!, project, identity?.id, samplers);
    paths.set(step, tile);
    // Keep each cell lit until its own scheduled exit, for both path colors.
    animate(tile, [{ opacity: 0 }, { opacity: 1 }], duration, 0, 'linear');
  }
  function highlight(mark: typeof oldHighlights[number], outgoing = false) {
    const tile = document.createElement('span'); tile.className = `move-highlight${outgoing ? ' previous-highlight' : ''}`;
    tile.dataset.trackId = effectTrack(outgoing ? 'board' : identity?.objectId || 'board', outgoing ? 'previous' : 'target');
    tile.style.background = mark.color; add(tile, square(mark.square));
    if (mark.paint) {
      const samples: PaintSampler[] = [];
      attachPaint(tile, mark.paint, samples, mark.key);
      let offset = 0;
      if (outgoing && previous && project) {
        const segments = editedProject(project).segments;
        const last = segments[previous.ply - 1], current = segments[move.ply - 1];
        offset = last.startMs !== undefined && current.startMs !== undefined ? current.startMs - last.startMs : last.durationMs;
      }
      for (const sample of samples) samplers.push(t => sample(t + offset));
    }
    const opacity = mark.paint ? 1 : .55;
    animate(tile, [{ opacity: outgoing ? opacity : 0 }, { opacity: outgoing ? 0 : opacity }], HIGHLIGHT_FADE_MS, 0, 'linear');
  }
  function badge(sq: string, html: string, extra = '', opposite = false, carried = false) {
    const slot = opposite ? '.badge.nag-opposite' : '.badge:not(.nag-opposite)';
    if (!carried && !activeEvent?.copied && square(sq).querySelector(slot + ':not([data-copy]):not(.nag-particle-anchor)')) return null;
    const el = document.createElement('span'); el.className = `badge ${extra}`; el.innerHTML = html;
    if (opposite) el.classList.add('nag-opposite');
    return add(el, square(sq));
  }
  function resultBadge(mark: OutcomeMarker) {
    const icon = mark.icon;
    const el = badge(mark.square, statusGlyph(icon), `outcome-badge status-${icon}`);
    if (!el) return;
    el.title = mark.title;
    const frames = icon === 'win' ? [ { transform: 'translateY(-10px) scale(0)', opacity: 0 }, { transform: 'translateY(2px) scale(1.25)', opacity: 1, offset: .7 }, { transform: 'translateY(0) scale(1)', opacity: 1 } ]
      : [{ transform: 'scale(.8)', opacity: 0 }, { transform: 'scale(1.04)', opacity: 1, offset: .7 }, { transform: 'scale(1)', opacity: 1 }];
    animate(el, frames, 240);
  }
  function particles(sq: string, duration: number, opposite = false, cls = plan.cls, ply = move.ply) {
    if (!effectEnabled(project,ply,'particles') || !effectEnabled(project,ply,'nag')) return;
    const parts = Object.entries(activeEvent?.motions || {}).filter(([id]) => id.startsWith(NAG_PARTICLE_PREFIX));
    if (!parts.length) return;
    const anchor = document.createElement('span'); anchor.className = 'badge nag-particle-anchor';
    if (opposite) anchor.classList.add('nag-opposite');
    sizeNag(anchor, project, ply);
    anchor.style.setProperty('--nag-color', nagColor(cls || 'best')); add(anchor, square(sq));
    for (const [id, motion] of parts) {
      const el = document.createElement('span'); el.className = 'nag-particle'; el.dataset.partId = id;
      el.dataset.particleIndex = String(Number(id.split('-').at(-1)) + 1); add(el, anchor);
      animate(el, motionKeyframes(motion.frames, unit, flip), duration, 0, 'linear');
    }
  }
  function enterNag(sq: string, cls: NonNullable<AnimationPlan['cls']>, opposite: boolean, sourcePly?: number) {
    const el = badge(sq, glyphSvg(cls), 'nag-badge', opposite, sourcePly !== undefined);
    if (!el) return;
    sizeNag(el, project, sourcePly ?? move.ply);
    el.style.setProperty('--nag-color', nagColor(cls));
    if (!effectEnabled(project, sourcePly ?? move.ply, 'nagEnter')) {
      particles(sq, NAG_ENTER_MS, opposite, cls, sourcePly);
      initialized.add(el);
      return el;
    }
    animate(el, nagFrames(cls), NAG_ENTER_MS, 0, 'linear');
    const halo = document.createElement('span'); halo.className = 'nag-halo'; add(halo, el);
    animate(halo, [{ opacity: 0 }, { opacity: .55, offset: .6 }, { opacity: .25 }], NAG_ENTER_MS, 0, 'linear');
    const ring = document.createElement('span'); ring.className = 'nag-ring'; add(ring, el);
    animate(ring, [{ transform: 'scale(.8)', opacity: 0 }, { transform: 'scale(1.4)', opacity: .8, offset: .3 },
      { transform: 'scale(3.1)', opacity: 0 }], NAG_RING_MS, NAG_ENTER_MS / 2, 'linear');
    particles(sq, NAG_ENTER_MS, opposite, cls, sourcePly);
    return el;
  }
  function exitBadge(el: HTMLElement, ply: number) {
    if (el.classList.contains('nag-badge') && !effectEnabled(project,ply,'nagExit')) {
      // Keep the badge static until the original out point, including reverse seeks.
      lifetimes.get(el)![1] = (logicalTime + (activeEvent?.editorDuration ?? NAG_EXIT_MS)) / speed;
    } else animate(el, nagExitFrames(), NAG_EXIT_MS, 0, 'ease-in');
  }
  const owner = {};
  board.animationOwner = owner;
  try {
    renderBoard(board, move.fenAfter, { flip, chesscom, lastMove: move, hlClass: plan.cls, project });
    board.classList.add('motion-active');
    if (identity) for (const [sq, id] of Object.entries(identity.after)) {
      if (piece(sq)) piece(sq).dataset.objectId = id;
    }
    activeEvent = plan.events.find(event => event.type === 'previous') || null;
    if (effectEnabled(project,move.ply,'highlight')) oldHighlights.forEach(mark => highlight(mark, true));
    activeEvent = plan.events.find(event => event.type === 'target') || null;
    moveHighlights(project, move).forEach(mark => highlight(mark));
    activeEvent = null;
    // Reconstruct the previous visual position with movable sprites over the final
    // DOM. This keeps square layout fixed while captures and promotions overlap.
    for (const p of plan.pieces) {
      lifetimes.set(piece(p.to), [Infinity, Infinity]);
      const img = ghost(p.type, p.color, p.from);
      const a = sqCR(p.from, flip), b = sqCR(p.to, flip);
      ghosts.set(p.to, { img, x: (b.c - a.c) * unit, y: (b.r - a.r) * unit,
        tilt: Math.sign(b.c - a.c || a.r - b.r) * (p.type === 'n' ? 32 : 26) });
    }
    const victim = plan.capturedSquare ? new Chess(move.fenBefore).get(plan.capturedSquare as import("./types.ts").Square) : null;
    const captured = victim ? ghost(victim.type, victim.color, plan.capturedSquare!) : null;
    if (captured?.dataset.objectId) captured.dataset.trackId = effectTrack(captured.dataset.objectId, 'capture');
    captured?.classList.add('motion-victim');
    const terminalMarks = outcomeMarkers(plan.outcome, move.fenAfter);
    const visibleMarks = terminalMarks.filter(m => effectEnabled(project,move.ply,m.icon === 'win' ? 'winner' : 'result'));
    const dispatch = (event: AnimationEvent) => {
      const main = ghosts.get(move.to)!, end = `translate(${main.x}px,${main.y}px)`;
      switch (event.type) {
        case 'previous': break;
        case 'target':

          break;
        case 'move': {
          const p = event.piece!, sprite = ghosts.get(p.to)!, { x, y, tilt } = sprite;
          if (!effectEnabled(project,move.ply,'move')) {
            activeEvent = { ...event, motions:undefined, easing:undefined };
            animate(sprite.img, [{ transform:'translate(0px,0px)' },{ transform:`translate(${x}px,${y}px)` }], p.duration, 0, 'linear');
            break;
          }
          const hop = p.type === 'n' ? unit * .28 : 0;
          // Keep the lean during travel. Translation and rotation share one linear
          // final segment, so neither can finish before the other.
          animate(sprite.img, [
            { transform: 'translate(0px,0px) rotate(0deg)', offset: 0, easing: 'ease-out' },
            { transform: `translate(0px,0px) rotate(${-tilt}deg)`, offset: .18, easing: 'cubic-bezier(.45,0,.25,1)' },
            { transform: `translate(${x * .8}px,${y * .8 - hop}px) rotate(${-tilt * .85}deg)`, offset: .75, easing: 'linear' },
            { transform: `translate(${x}px,${y}px) rotate(0deg)`, offset: 1 },
          ], p.duration, 0, 'linear');
          break;
        }
        case 'land':
          break;
        case 'capture': {
          if (!effectEnabled(project,move.ply,'capture')) break;
          animate(captured, [{ transform: 'scale(1) rotate(0deg)', opacity: 1 },
            { transform: `scale(.65) rotate(${main.tilt * .2}deg)`, opacity: .85, offset: .55 },
            { transform: `scale(0) rotate(${main.tilt * .4}deg)`, opacity: 0 }], event.duration!, 0, 'ease-in');
          break;
        }
        case 'promotion':
          if (!effectEnabled(project,move.ply,'promotion')) break;
          animate(main.img, [{ transform: `${end} rotate(0deg) scale(1)`, opacity: 1 }, { transform: `${end} rotate(0deg) scale(0)`, opacity: 0 }], 100);
          lifetimes.set(piece(move.to), [logicalTime / speed, Infinity]);
          animate(piece(move.to), [{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], 100, 100);
          break;
        case 'settle':
          for (const p of plan.pieces) {
            lifetimes.get(ghosts.get(p.to)!.img)![1] = logicalTime / speed;
            if (lifetimes.get(piece(p.to))![0] === Infinity) lifetimes.set(piece(p.to), [logicalTime / speed, Infinity]);
          }
          if (captured) lifetimes.get(captured)![1] = (effectEnabled(project,move.ply,'capture') ? logicalTime :
            plan.events.find(e => e.type === 'land')!.at) / speed;
          break;
        case 'check':
          hit(plan.check!, move.to, event.duration!);
          if (event.step) flashPath(event.step, event.enterDuration!);
          break;
        case 'relation':

          break;
        case 'relation-square':
          flashPath(event.step!, event.duration!);
          break;
        case 'hit': hit(event.impact?.target || event.relation!.via || event.relation!.to, event.impact?.from || event.relation!.from, event.duration!); break;
        case 'relation-exit':
          animate(paths.get(event.step!), [{ opacity: 1 }, { opacity: 0 }], event.duration!, 0, 'linear');
          break;
        case 'gift': {
          if (plan.freePiece!.to !== move.to && !visibleMarks.some(mark => mark.square === plan.freePiece!.to)) {
            const gift = badge(plan.freePiece!.to, tacticGlyph('free_piece'), 'tactic-badge'); animate(gift, nagFrames('best'), 220);
          }
          break;
        }
        case 'nag': {
          const occupied = visibleMarks.some(mark => mark.square === move.to);
          const manual = identity && project?.edits.annotations?.[identity.id]?.nag;
          if (plan.cls && (!occupied || manual)) enterNag(move.to, plan.cls, occupied);
          break;
        }
        case 'result': terminalMarks.filter(mark => mark.icon !== 'win').forEach(mark => resultBadge(mark)); break;
        case 'king-fall': {
          const loser = terminalMarks.find(mark => mark.icon === 'loss');
          if (loser) animate(piece(loser.square), kingFallFrames(unit), event.duration!, 0, 'linear');
          break;
        }
        case 'winner': terminalMarks.filter(mark => mark.icon === 'win').forEach(mark => resultBadge(mark)); break;
        case 'nag-exit': {
          const selector = event.giftOnly ? '.tactic-badge' : '.nag-badge,.tactic-badge';
          const badges = [...board.querySelectorAll<HTMLElement>(selector)].filter(el => !el.dataset.copy);
          badges.forEach(el => exitBadge(el,move.ply));
          const anchor = badges.find(el => el.classList.contains('nag-badge')) || badges[0];
          if (anchor) particles(anchor.closest<HTMLElement>('.sq')!.dataset.sq!, NAG_EXIT_MS, anchor.classList.contains('nag-opposite'));
          break;
        }
      }
    };
    const separateNag = spans && plan.cls && identity && project?.edits.annotations?.[identity.id]?.nagSpan;
    for (const event of plan.events) {
      if (event.hidden || (separateNag && event.clipId && !event.copied && (event.type === 'nag' || event.type === 'nag-exit'))) continue;
      logicalTime = event.at; activeEvent = event; dispatch(event);
    }
    if (project && identity) temporary.push(...addSquareMarks(board, project, identity.id, samplers, spans?.marks));
    // Attach only the badge and its particles. Its own exit must never animate
    // another move's badge or restart the entrance when the board changes.
    const badgeLayers: BadgeLayer[] = [];
    for (const { square: sq, cls, ply, enter, exit, end } of spans?.badges || []) {
      const first = temporary.length;
      const opposite = !!square(sq).querySelector('.outcome-badge,.tactic-badge');
      logicalTime = enter.at; activeEvent = enter;
      const el = enterNag(sq, cls, opposite, ply)!;
      if (exit) {
        logicalTime = exit.at; activeEvent = exit;
        exitBadge(el,ply);
        particles(sq, NAG_EXIT_MS, opposite, cls, ply);
      }
      const nodes = temporary.slice(first).filter(el => el.classList.contains('badge')).map(el => {
        const start = lifetimes.get(el)![0] * speed;
        lifetimes.delete(el);
        el.dataset.sourcePly = String(ply);
        return { el, start };
      });
      badgeLayers.push({ square: sq, nodes, start: enter.at, end });
    }
    if (badgeLayers.length && project) samplers.push(badgeVisibility(board, project, badgeLayers, plan, !!separateNag));
    // Most elements belong to a single motion for their entire lifetime. Only
    // switch hit-test metadata for elements shared by multiple animation clips.
    for (const [el, entries] of motionElements) {
      let last: Motion | undefined;
      const pick = (time: number) => {
        let index = entries.length - 1;
        while (index > 0 && entries[index].motion.startMs > time) index--;
        const { motion, objectId } = entries[index];
        if (motion === last) return;
        last = motion;
        el.dataset.motionObjectId = objectId; el.dataset.motionClipId = motion.clipId; el.dataset.motionId = motion.id;
      };
      if (entries.length === 1) pick(0);
      else samplers.push(pick);
    }
    const scene = {
      motions,
      seek(time: number) {
        for (const [el, [start, end]] of lifetimes) el.style.visibility = time >= start && time < end ? '' : 'hidden';
        for (const sample of samplers) sample(time * speed);
      },
      dispose() {
        animations.forEach(animation => animation.cancel()); temporary.forEach(el => el.remove());
        if (board.animationOwner === owner) {
          board.classList.remove('motion-active'); delete board.animationOwner;
        }
      },
    };
    scene.seek(0);
    return scene;
  } catch (error) {
    animations.forEach(animation => animation.cancel()); temporary.forEach(el => el.remove());
    board.classList.remove('motion-active'); delete board.animationOwner;
    throw error;
  }
}

type BadgeLayer = { square: string; nodes: { el: HTMLElement; start: number }[]; start: number; end: number };

// The highest visible layer owns a shared corner. When it ends or is hidden,
// the next badge is revealed, even when the older move was raised manually.
function badgeVisibility(board: BoardElement, project: Project, layers: BadgeLayer[], plan: AnimationPlan, separateNag: boolean): PaintSampler {
  const local = !separateNag && plan.cls && plan.events.find(e => e.type === 'nag' && !e.copied && !e.hidden);
  if (local) {
    const key = nagKey(project.segments[plan.move.ply - 1].id);
    const exit = plan.events.find(e => e.type === 'nag-exit' && !e.copied && !e.hidden);
    const end = exit ? exit.at + (exit.editorDuration ?? NAG_EXIT_MS) : Infinity;
    const nodes = [...board.querySelectorAll<HTMLElement>('.badge[data-layer-key]:not([data-source-ply]):not([data-copy])')]
      .filter(el => el.dataset.layerKey === key)
      .map(el => ({ el, start: el.dataset.trackId?.endsWith('/nag-exit') ? exit?.at ?? local.at : local.at }));
    if (nodes.length) layers.push({ square: plan.move.to, nodes, start: local.at, end });
  }
  const order = layerOrder(project);
  const placement = (layer: BadgeLayer) => order.get(layer.nodes[0].el.dataset.layerKey!)!;
  layers = layers.filter(layer => !placement(layer).row?.hidden && !trackState(project, layer.nodes[0].el.dataset.trackId || 'annotations').hidden);
  layers.sort((a, b) => placement(a).z - placement(b).z);
  const occupied = new Set<string>();
  return time => {
    occupied.clear();
    for (let i = layers.length - 1; i >= 0; i--) {
      const { square, nodes, start, end } = layers[i];
      const shown = time >= start && time < end && !occupied.has(square);
      if (shown) occupied.add(square);
      for (const node of nodes) node.el.style.visibility = shown && time >= node.start ? '' : 'hidden';
    }
  };
}

// Reduced motion uses the same absolute boundaries with static badge artwork.
export function staticSpans(board: BoardElement, project: Project, plan: AnimationPlan, spans: SpanningAnnotations) {
  const samplers: PaintSampler[] = [];
  addSquareMarks(board, project, null, samplers, spans.marks);
  const layers: BadgeLayer[] = [];
  for (const { square, ply, cls, enter, end } of spans.badges) {
    const tile = board.querySelector<HTMLElement>(`[data-sq="${square}"]`)!;
    const el = document.createElement('span');
    el.className = 'badge nag-badge';
    if (tile.querySelector('.outcome-badge')) el.classList.add('nag-opposite');
    el.dataset.sourcePly = String(ply);
    el.dataset.trackId = effectTrack(enter.objectId!, 'nag');
    sizeNag(el, project, ply);
    el.style.setProperty('--nag-color', nagColor(cls));
    el.innerHTML = glyphSvg(cls);
    tile.append(el);
    layers.push({ square, nodes: [{ el, start: enter.at }], start: enter.at, end });
  }
  if (layers.length) samplers.push(badgeVisibility(board, project, layers, plan, !!project.edits.annotations?.[project.segments[plan.move.ply - 1].id]?.nagSpan));
  return samplers;
}

// Reuse each move's authored scene, composing only unfinished moves on one board.
// Every move fades out the highlight of the one before it, so an unfinished move
// must not keep showing its own copy. Highlights stay below all paths, including
// the paths of earlier moves that are still fading.
export function createSequenceScene(board: BoardElement, plans: AnimationPlan[], segments: Segment[], index: number, options: SceneOptions = {}): Scene {
  const map = timeMap(plans), origin = map.ranges[index].start;
  const active = map.ranges.filter(r => r.index <= index && (r.index === index || r.end > origin));
  const spans = options.project ? spanningAnnotations(options.project, plans, map, index) : undefined;
  const build = (i: number) => buildMoveScene(board, plans[i].move,
    { ...options, plan: plans[i], identity: segments[i], previousMove: plans[i - 1]?.move || null },
    i === index ? spans : { marks: [], badges: [] });
  if (active.length === 1) return build(index);
  const layers: { index: number; start: number; end: number; scene: Scene; nodes: { el: HTMLElement; square?: string }[] }[] = [];
  const capturedAt = new Map(segments.slice(0, index + 1).filter(s => s.capturedObjectId).map(s => {
    const i = s.ply - 1;
    return [s.capturedObjectId!, map.ranges[i].start + plans[i].events.find(e => e.type === 'settle')!.at];
  }));
  const moves = plans.slice(0, index + 1).flatMap((plan, i) => plan.pieces.map(piece => ({
    id: segments[i].before[piece.from], index: i, start: map.ranges[i].start + piece.start,
    end: map.ranges[i].start + plan.events.find(e => e.type === 'settle')!.at,
  })));
  try {
    for (const range of active) {
      const scene = build(range.index);
      const nodes: typeof layers[number]['nodes'] = [];
      for (const child of [...board.children] as HTMLElement[]) {
        if (child.classList.contains('sq')) {
          for (const el of [...child.children] as HTMLElement[]) {
            if (el.classList.contains('coord')) continue;
            if (range.index === index || !el.matches('.move-highlight:not(.previous-highlight)')) nodes.push({ el, square: child.dataset.sq });
            el.remove();
          }
        } else { nodes.push({ el: child }); child.remove(); }
      }
      layers.push({ ...range, scene, nodes });
    }
    for (const highlights of [true, false]) for (const layer of layers) for (const { el, square } of layer.nodes) {
      if (el.classList.contains('move-highlight') !== highlights) continue;
      (square ? board.querySelector(`[data-sq="${square}"]`)! : board).appendChild(el);
      el.dataset.scenePly = String(layer.index + 1);
    }
    // Paths fade from the strength they had when the next move started. A path
    // that wasn't lit yet stays dark, and its target doesn't react either.
    const nextStart = (layer: { index: number }) => map.ranges[layer.index + 1]?.start ?? Infinity;
    const fades: { el: HTMLElement; opacity: number; start: number }[] = [];
    const fadePaths = options.project?.edits.fadePreviousPaths;
    if (fadePaths) for (const layer of layers) if (layer.index !== index) {
      const start = nextStart(layer);
      layer.scene.seek(start - layer.start);
      for (const { el } of layer.nodes) if (el.classList.contains('relation-flash')) fades.push({ el, opacity: Number(getComputedStyle(el).opacity), start });
    }
    return {
      motions: layers.flatMap(layer => layer.scene.motions.map(m => ({ ...m, startMs: m.startMs + layer.start - origin }))),
      seek(local: number) {
        const time = origin + local, owners = new Map<string, number>();
        for (const layer of layers) {
          layer.scene.seek(Math.max(0, time - layer.start));
          if (layer.index !== index && time >= layer.end) continue;
          const plan = plans[layer.index], identity = segments[layer.index];
          for (const event of plan.events) if (!event.hidden && ['hit', 'check'].includes(event.type) && time >= layer.start + event.at && time < layer.start + event.at + (event.duration || 0)) {
            if (fadePaths && layer.start + event.at >= nextStart(layer)) continue;
            const square = event.type === 'check' ? plan.check : event.impact?.target || event.relation?.via || event.relation?.to;
            if (square && identity.after[square] && identity.after[square] === segments[index].after[square]) owners.set(identity.after[square], layer.index);
          }
        }
        const currentMoves = new Map<string, typeof moves[number]>();
        for (const move of moves) if (!currentMoves.has(move.id) || time >= move.start) currentMoves.set(move.id, move);
        for (const move of currentMoves.values()) if (time < move.end) owners.set(move.id, move.index);
        for (const layer of layers) if (layer.index === index || time < layer.end) {
          const identity = segments[layer.index];
          const capture = plans[layer.index].events.find(e => e.type === 'capture');
          if (identity.capturedObjectId && capture && time >= layer.start + capture.at) owners.set(identity.capturedObjectId, layer.index);
        }
        for (const layer of layers) for (const { el } of layer.nodes) {
          const piece = el.matches('.pc,.motion-piece');
          const id = el.dataset.objectId!;
          el.style.display = (layer.index !== index && time >= layer.end) || piece && ((owners.get(id) ?? index) !== layer.index || time >= (capturedAt.get(id) ?? Infinity)) ? 'none' : '';
        }
        // Only an important declaration takes precedence over the tile's own animation.
        for (const { el, opacity, start } of fades)
          el.style.setProperty('opacity', String(opacity * Math.max(0, 1 - (time - start) / HIGHLIGHT_FADE_MS)), 'important');
      },
      dispose() { for (const layer of layers) { layer.scene.dispose(); for (const { el } of layer.nodes) el.remove(); } },
    };
  } catch (error) { for (const layer of layers) layer.scene.dispose(); throw error; }
}

export function animationPhase(plan: AnimationPlan, time: number) {
  let phase = tr('animation.previousPosition');
  for (const event of plan.events) {
    if (event.at > time) break;
    if (event.hidden) continue;
    const r = event.relation;
    phase = ({ target: tr('animation.targetCue'), move: tr('chess.move'), land: tr('effect.landing'), check: plan.mate ? tr('chess.mate') : tr('chess.check'),
      'nag-exit': tr('animation.finish'), result: tr('effect.result'), 'king-fall': tr('effect.kingFall'), winner: tr('chess.win') } as Record<string, string>)[event.type] || (event.type === 'relation'
        ? r!.kind === 'defense' ? tr('animation.defense') : tr('animation.attack') : phase);
  }
  return phase;
}

// Existing offline frame driver and standalone demos share the same sampled scene.
// The editor owns its RAF clock and samples createMoveScene() directly.
export async function animateMove(board: BoardElement, move: Move, options: SceneOptions = {}) {
  const { flip = false, chesscom = false, outcome = null, signal, onLand = () => {}, onEvaluation = () => {}, onPhase = (_phase: string) => {} } = options;
  const speed = Math.min(2, Math.max(.5, Number(options.speed) || 1));
  const plan = options.plan || buildAnimationPlan(move, { outcome });
  const finalOptions = { flip, chesscom, lastMove: move, project: options.project, outcomeBadges: outcomeMarkers(plan.outcome, move.fenAfter)
    .filter(m => effectEnabled(options.project,move.ply,m.icon === 'win' ? 'winner' : 'result')),
    kingFallen: plan.events.some(e => e.type === 'king-fall' && !e.hidden) };
  if (signal?.aborted) return false;
  if (options.reduced || typeof board.animate !== 'function') {
    renderBoard(board, move.fenAfter, finalOptions); onLand(); onEvaluation(); onPhase(tr('animation.static'));
    return runTimeline([], Math.max(350, 700 / speed), { signal, dispatch() {} });
  }
  const scene = createMoveScene(board, move, { ...options, plan });
  const start = performance.now();
  const timer = options.timeline ? null : setInterval(() => scene.seek(performance.now() - start), 16);
  try {
    return await (options.timeline || runTimeline)(plan.events.map(event => ({ ...event, at: timelineTime(event.at, speed) })), timelineTime(plan.duration, speed), {
      signal, seek: (time: number) => scene.seek(time), dispatch(event: AnimationEvent) {
        scene.seek(event.at); onPhase(animationPhase(plan, event.at * speed));
        if (event.type === 'land') { onLand(); onEvaluation(); }
      },
    });
  } finally {
    if (timer !== null) clearInterval(timer); scene.dispose();
    if (!signal?.aborted) renderBoard(board, move.fenAfter, finalOptions);
  }
}
