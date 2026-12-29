// Selecting pieces, marks and badges on the board.
import { objectProperties } from '../lib/object-properties.ts';
import { $ } from './dom.ts';
import { state } from './state.ts';
import { notifyEditor } from './session.ts';
import { boardItems, revealProperties, selectObject, selectPropertySource } from './selection.ts';
import { stopPlaying, seekTime } from './transport.ts';
import { openAnnotations } from './annotations.ts';

export function boardItemAt(target: Element, point?: Pick<MouseEvent, 'clientX' | 'clientY'>) {
  const selector = `#board :is(${boardItems})`;
  const item = target.closest<HTMLElement>(selector);
  if (!item || !point) return item;
  // The scene keeps transparent layers mounted so that seeking can reveal them again.
  // Check opacity only on a hit, never on every frame of the animation.
  const visible = (el: Element) => {
    for (let node: Element | null = el; node && node.id !== 'board'; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.opacity === '0' || style.visibility === 'hidden') return false;
    }
    return true;
  };
  // A ring or halo can extend over a piece even when its painted edge is far from the pointer.
  if (!item.matches('.nag-ring,.nag-halo,.nag-particle') && visible(item)) return item;
  const layers = document.elementsFromPoint(point.clientX, point.clientY)
    .filter((el): el is HTMLElement => el instanceof HTMLElement && el.matches(selector));
  return layers.find(el => el.matches('.pc,.motion-piece,.badge') && visible(el)) || layers.find(visible);
}

export function selectBoardItem(el: HTMLElement) {
  const segment = el.dataset.nagPly && state.project.segments[Number(el.dataset.nagPly) - 1];
  if (segment) {
    const clipId = el.dataset.motionClipId ?? state.project.clips.find(c => c.moveId === segment.id && c.effect === 'nag')?.id;
    selectObject(segment.objectId, clipId);
    if (clipId && el.dataset.motionId) selectPropertySource({ clipId, motionId: el.dataset.motionId });
    return;
  }
  const id = el.dataset.motionObjectId || el.dataset.objectId;
  if (!id) return;
  selectObject(id, el.dataset.motionClipId || null);
  const source = el.dataset.motionClipId ? { clipId: el.dataset.motionClipId, motionId: el.dataset.motionId } : null;
  const target = objectProperties(state.project, id, source || { clipId: '' }, null, state.timeMs);
  selectPropertySource(el.matches('.pc,.motion-piece') && state.project.objects.find(o => o.id === id)?.kind === 'piece' ? 'moves' : target?.clip ? { clipId: target.clip.id, motionId: target.motion!.id } : 'object');
}

export function connectBoard() {
  const pick = (event: Event) => {
    const el = boardItemAt(event.target as Element, event instanceof MouseEvent && event.detail ? event : undefined);
    if (!el) {
      const cell = (event.target as Element).closest<HTMLElement>('[data-sq]');
      if (!cell || $('board').dataset.picking) return;
      const mark = Array.from(cell.querySelectorAll<HTMLElement>('.square-mark[data-mark]'))
        .filter(m => m.dataset.trackHidden !== 'true' && getComputedStyle(m).visibility !== 'hidden' && getComputedStyle(m).opacity !== '0')
        .sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex))[0];
      const source = mark && state.project.segments[Number(mark.dataset.sourcePly || mark.dataset.scenePly || state.ply) - 1];
      if (source && state.project.edits.annotations?.[source.id]?.marks?.some(m => m.id === mark.dataset.mark)) {
        const at = state.timeMs - state.timeMap.ranges[source.ply - 1].start;
        openAnnotations(source.id, { section: 'marks', itemId: mark.dataset.mark, fromTrack: true, at });
      } else selectObject('board');
      return;
    }
    const segment = el.dataset.nagPly && state.project.segments[Number(el.dataset.nagPly) - 1];
    if (!segment) {
      const id = el.dataset.motionObjectId || el.dataset.objectId;
      if (id && event instanceof MouseEvent && (event.ctrlKey || event.metaKey || event.shiftKey)) selectObject(id, null, true);
      else selectBoardItem(el);
      return;
    }
    // Pick the visible badge, including held and reduced-motion frames. Do not
    // jump back to the landing square of the move that created it.
    const time = state.timeMs;
    stopPlaying();
    selectBoardItem(el);
    state.inspection = { kind: 'annotations' };
    state.annotationRequest = { moveId: segment.id, section: 'move' };
    notifyEditor();
    if (time !== state.timeMs) seekTime(time);
    revealProperties();
  };
  $('board').addEventListener('click', pick);
  $('board').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(event); } });
}
