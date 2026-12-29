import { openAnimations, basicAnimations } from './animation-actions';
import { tr } from '../lib/i18n.ts';
import type { KeyboardEvent, MouseEvent, ReactNode } from 'react';
import * as Menu from '@radix-ui/react-dropdown-menu';
import { message } from '../app/dom.ts';
import { selectMoveRange, selectObject } from '../app/selection.ts';
import { replayMoveAt, selectMove, viewAnnotation } from '../app/transport.ts';
import { openAnnotations } from '../app/annotations.ts';
import { editProject, regenerateAnimation } from '../app/edits.ts';
import { flipBoard } from '../app/commands.ts';
import { boardItemAt, selectBoardItem } from '../app/board-picking.ts';
import { editAnnotations } from '../lib/annotations.ts';
import { IMAGE_ACCEPT, importMedia } from '../lib/assets.ts';
import { effectTrack, trackState } from '../lib/editing.ts';
import { isNagId, nagImage } from '../lib/glyphs.ts';
import { displayNag, MOVE_NAGS, nagInfo } from '../lib/nags.ts';
import { regenerationLocked } from '../lib/project.ts';
import type { Project, Segment } from '../lib/types.ts';
import { markPreviewTime, nagControls, newMark, newPath, type AnnotationAction } from './annotation-actions';
import { useEditor } from './store';
import { Action, Divider, showContextMenu } from './ui/context-menu';
import { MaterialIcon } from './ui/material-icon';

function navigateGrid(event: KeyboardEvent<HTMLDivElement>) {
  const cells = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role=menuitemradio]'));
  const i = cells.indexOf(event.target as HTMLElement);
  if (i < 0) return;
  const next = event.key === 'ArrowUp' ? i - 5 : event.key === 'ArrowDown' ? i + 5
    : event.key === 'ArrowLeft' && i % 5 ? i - 1 : event.key === 'ArrowRight' && i % 5 < 4 ? i + 1 : -1;
  if (cells[next]) {
    event.preventDefault(); event.stopPropagation(); cells[next].focus();
  }
}

function NagMenu({ project, segment }: { project: Project; segment: Segment }) {
  const controls = nagControls(project, segment);
  const manual = project.edits.annotations?.[segment.id]?.nag;
  const current = displayNag(segment.snapshot.cls);
  const choose = (value: string) => {
    const update = controls.update(isNagId(value) ? value : value === 'auto' ? undefined : null);
    if (!editProject(edits => editAnnotations(edits, segment.id, item => update(item, edits)))) {
      viewAnnotation(segment.id, controls.at);
    }
  };
  return <Menu.Sub>
    <Menu.SubTrigger className="ui-menu-item" aria-label={tr('review.moveRating')} disabled={controls.locked || trackState(project, 'board').locked}>
      {current ? <img alt="" src={nagImage(current)} /> : <MaterialIcon name="dashboard" size={17} />}{tr('review.moveRating')}
      <span className="action-tail">{current ? nagInfo(current).label : manual === undefined ? tr('common.auto') : tr('annotation.noMark')}<MaterialIcon name="chevron_right" size={16} /></span>
    </Menu.SubTrigger>
    <Menu.Portal><Menu.SubContent className="ui-menu context-menu context-nags" sideOffset={4} collisionPadding={8}>
      <Menu.RadioGroup value={manual === undefined ? 'auto' : displayNag(manual) ?? 'none'} onValueChange={choose}>
        <div className="context-nag-options">
          <Menu.RadioItem className="ui-menu-item" value="auto"><MaterialIcon name="restart_alt" size={17} />{tr('common.auto')}</Menu.RadioItem>
          <Menu.RadioItem className="ui-menu-item" value="none"><MaterialIcon name="visibility_off" size={17} />{tr('annotation.noMark')}</Menu.RadioItem>
        </div>
        <Divider />
        <div className="context-nag-grid" onKeyDownCapture={navigateGrid}>
          {MOVE_NAGS.map(id => <Menu.RadioItem className="ui-menu-item" key={id} value={id} title={nagInfo(id).detail}>
            <img alt="" src={nagImage(id)} />{nagInfo(id).label}
          </Menu.RadioItem>)}
        </div>
      </Menu.RadioGroup>
    </Menu.SubContent></Menu.Portal>
  </Menu.Sub>;
}

function AnnotationItems({ project, segment }: { project: Project; segment: Segment }) {
  return <>
    <NagMenu project={project} segment={segment} />
    <Action icon="tune" label={tr('annotation.editBoard')} run={() => openAnnotations(segment.id)} />
  </>;
}

export function showMoveMenu(event: MouseEvent, index: number, timelineActions?: ReactNode) {
  const { project, moves, fileBusy, editing } = useEditor.getState();
  const segment = project.segments[index], move = moves[index];
  if (!segment || fileBusy || editing) return;
  if (!useEditor.getState().selectedMoves.has(segment.id))
    selectMoveRange(index,{ctrlKey:false,shiftKey:false,metaKey:false});
  const selected = useEditor.getState().selectedMoves;
  const title = selected.size > 1 ? tr('motion.pickedCount',{count:selected.size}) : tr('chess.moveLabel',{ply:index+1,san:move.san});
  showContextMenu(event, title, <>
    <Action icon="timeline" label={tr('chess.goToMove')} run={() => selectMove(index + 1)} />
    <Action icon="replay" label={tr('playback.replayMove')} run={() => replayMoveAt(index)} />
    {timelineActions}
    <Divider />
    <AnnotationItems project={project} segment={segment} />
    <Divider />
    <Action icon="tune" label={tr('motion.switchMenu')} run={() => openAnimations('switches')} />
    <Action icon="visibility_off" label={tr('motion.basic')} run={() => basicAnimations(selected)} />
    <Divider />
    <Action icon="refresh" label={tr('animation.regenerateMove')} disabled={regenerationLocked(project, segment.id)}
      run={() => regenerateAnimation(segment.id)} />
  </>, selected.size>1 ? undefined : move.color === 'w' ? tr('chess.white') : tr('chess.black'));
}

function addAnnotation(segment: Segment, section: 'marks' | 'paths', action: AnnotationAction) {
  const error = editProject(edits => editAnnotations(edits, segment.id, item => action.change(item, edits)));
  if (!error) openAnnotations(segment.id, { section, itemId: action.id, at: action.at });
}

function addImage(project: Project, segment: Segment, square: string) {
  const file = document.createElement('input');
  file.type = 'file'; file.accept = IMAGE_ACCEPT;
  file.onchange = async () => {
    const image = file.files?.[0];
    if (!image) return;
    try {
      const asset = await importMedia(image, 'image');
      const state = useEditor.getState();
      if (project !== state.project || state.fileBusy || state.editing) throw new Error(tr('media.importImageAgain'));
      addAnnotation(segment, 'marks', newMark(segment, square, asset));
    } catch (error) { message(error instanceof Error ? error.message : String(error)); }
  };
  file.click();
}

export function showBoardMenu(event: MouseEvent) {
  const { project, moves, ply, fileBusy, editing } = useEditor.getState();
  const target = event.target as HTMLElement, board = target.closest('#board');
  const index = Math.max(0, ply - 1), segment = project.segments[index];
  if (!board || !segment || fileBusy || editing) return;
  // Moving pieces and effects live above the squares. Read the actual square beneath them, even on a flipped board.
  const pointed = event.button === 2 && document.elementsFromPoint(event.clientX, event.clientY)
    .find((el): el is HTMLElement => el instanceof HTMLElement && el.matches('#board [data-sq]'));
  const cell = pointed || target.closest<HTMLElement>('[data-sq]');
  const square = cell?.dataset.sq;
  const occupant = cell?.querySelector<HTMLElement>('.pc[data-object-id]');
  const object = boardItemAt(target, event) || (occupant && boardItemAt(occupant, event));
  const piece = object?.matches('.pc,.motion-piece');
  const locked = trackState(project, 'board').locked;
  const marksLocked = trackState(project, 'annotations').locked;
  const pathsLocked = locked || ['relation', 'relation-square', 'relation-exit'].some(effect => trackState(project, effectTrack('board', effect)).locked);
  // The painter assigns the same z order used by the timeline and export.
  // Creation order is not a reliable hit test after a row or slot is moved.
  const visible = Array.from(cell?.querySelectorAll<HTMLElement>('.square-mark,.nag-badge[data-source-ply]') || [])
    .filter(el => el.dataset.trackHidden !== 'true' && getComputedStyle(el).visibility !== 'hidden')
    .sort((a, b) => Number(b.style.zIndex) - Number(a.style.zIndex));
  const sourcePly = (el: HTMLElement) => Number(el.dataset.sourcePly ?? el.dataset.scenePly ?? segment.ply);
  const marks = visible.filter(el => el.classList.contains('square-mark'));
  const local = marks.find(el => sourcePly(el) === segment.ply);
  const choices = project.edits.annotations?.[segment.id]?.marks?.filter(m => m.square === square) ?? [];
  const mark = choices.find(m => m.id === local?.dataset.mark) ?? choices.at(-1);
  const carried = marks.find(el => sourcePly(el) !== segment.ply);
  const source = carried && project.segments[sourcePly(carried) - 1];
  const other = source && project.edits.annotations?.[source.id]?.marks?.find(m => m.id === carried.dataset.mark);
  const badge = object?.closest<HTMLElement>('.nag-badge[data-source-ply]') ||
    visible.find(el => el.classList.contains('nag-badge') && sourcePly(el) !== segment.ply);
  const nagSource = badge && project.segments[sourcePly(badge) - 1];
  showContextMenu(event, [square, piece && object?.getAttribute('alt')].filter(Boolean).join(' · ') || tr('board.name'), <>
    <Action icon="tune" label={piece ? tr('piece.properties') : object ? tr('object.properties') : tr('board.properties')} run={() => {
      if (object) selectBoardItem(object); else selectObject('board');
      window.dispatchEvent(new Event('plymotion-inspector'));
    }} />
    {square && <>
      <Divider />
      {mark && <Action icon="settings" label={tr('marker.editHere')} run={() => openAnnotations(segment.id,
        { section: 'marks', itemId: mark.id, at: markPreviewTime(segment, mark, project) })} />}
      {source && other && <Action icon="settings" label={tr('marker.editAtMove', { ply: source.ply })}
        run={() => openAnnotations(source.id, { section: 'marks', itemId: other.id, at: markPreviewTime(source, other, project) })} />}
      {nagSource && nagSource.ply !== segment.ply && <Action icon="tune" label={tr('nag.editAtMove', { ply: nagSource.ply })}
        run={() => openAnnotations(nagSource.id, { section: 'move', at: nagControls(project, nagSource).at })} />}
      <Action icon="add" label={tr('marker.addSquare')} disabled={marksLocked} run={() => addAnnotation(segment, 'marks', newMark(segment, square))} />
      <Action icon="image" label={tr('marker.addImageDialog')} disabled={marksLocked} run={() => addImage(project, segment, square)} />
      <Action icon="timeline" label={tr('path.startHere')} disabled={pathsLocked} run={() => addAnnotation(segment, 'paths', newPath(project, segment, square))} />
    </>}
    <Divider />
    <AnnotationItems project={project} segment={segment} />
    <Divider />
    <Action icon="replay" label={tr('playback.replayMove')} run={() => replayMoveAt(index)} />
    <Action icon="swap_horiz" label={tr('board.flip')} run={flipBoard} />
  </>, tr('chess.moveLabel', { ply: index + 1, san: moves[index].san }));
}
