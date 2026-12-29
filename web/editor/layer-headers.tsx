import { tr } from '../lib/i18n.ts';
import { Fragment, type ComponentProps, type ReactNode, useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { beginEdit, editProject, finishEdit, scheduleDrag } from '../app/edits.ts';
import { moveSceneObjects, configureVisualRow, deleteVisualRow, moveVisualRow, nagRowMerge, switchVisualSide, toggleVisualRow, type VisualTrack } from '../lib/annotation-track.ts';
import { atGap, belowPieces, besidePlane, maxLayerHeight, maxLayerName, minLayerHeight, type LayerBand, type LayerPosition } from '../lib/layers.ts';
import { adjacentLayer, adjacentObject, sideOf, type SceneRow, reorderAt, revealLayer, scrollLayers, type LayerLayout, type LayerReorder, type LayerResize } from './layer-layout';
import { targetIndex } from './layer-target';
import { useEditor } from './store';
import { Button } from './ui/button';
import { Action, Divider, showContextMenu } from './ui/context-menu';

export type SceneRenderer = (row: SceneRow, controls: {
  grip: ComponentProps<'button'>; actions: ReactNode; moving: boolean;
  onHeightChange: (id: string, height: number) => void;
}) => ReactNode;

type Props = {
  renderScene: SceneRenderer; onHeightChange: (id: string, height: number) => void;
  invalid?: boolean; moving?: string | number;
  track: VisualTrack; disabled: boolean; seam?: number; target?: number; selected: number;
  layout: LayerLayout; toggleStack: (id: string) => void; scroll: RefObject<HTMLDivElement | null>;
  select: (index: number) => void; insert: (index: number, plane: LayerBand, before?: string) => void;
  reorder: (drag?: LayerReorder) => void; resize: (drag?: LayerResize) => void;
};
type Drag = {
  pointer: number; handle: HTMLElement; index: number; scene?: SceneRow; y: number; moved: boolean; frame?: number;
  mode: 'move' | 'resize'; line?: number; height: number; startHeight: number;
};

const clamp = (height: number) => Math.min(maxLayerHeight, Math.max(minLayerHeight, Math.round(height)));

export function LayerHeaders({ track, disabled, seam, target, selected, layout, toggleStack, scroll, select, insert, reorder, resize,
  renderScene, onHeightChange, moving, invalid }: Props) {
  const root = useRef<HTMLDivElement>(null), drag = useRef<Drag | null>(null);
  // The first reorder converts an automatic track into a named V track.
  // Follow its identity even if that conversion replaces the focused button.
  const focus = useRef<string | undefined>(undefined);
  const suppress = useRef(false);
  const follow = (i: number, scene?: SceneRow) => { focus.current = scene?.id ?? track.rows[i].id ?? track.rows[i].keys[0]; };
  useLayoutEffect(() => {
    const id = focus.current;
    if (!id || drag.current) return;
    const index = targetIndex(track, id);
    const key = CSS.escape(id);
    const group = layout.stack.find(row => row.kind === 'group' && row.members.includes(id));
    focus.current = undefined;
    const grip = root.current?.querySelector<HTMLButtonElement>(index < 0
      ? `[data-track-id="${key}"] .scene-grip` : `[data-index="${index}"] .layer-grip`)
      ?? (group?.kind === 'group' && root.current?.querySelector<HTMLButtonElement>(`[data-track-id="${group.id}"] .scene-grip`));
    if (!grip || !scroll.current) return;
    grip.focus({ preventScroll: true });
    revealLayer(scroll.current, grip);
  });
  const [rename, setRename] = useState<number>();
  const blocked = (i: number) => disabled || layout.rows[i].locked;
  const setHeight = (i: number, height?: number) => editProject(e => configureVisualRow(e, track, i, { height }));
  const move = (from: number, to: number | LayerPosition) => {
    follow(from);
    editProject(e => moveVisualRow(e, track, from, to));
  };
  const sceneBlocked = (row: SceneRow) => useEditor.getState().fileBusy || row.members.some(id => track.lockedObjects.has(id));
  const begin = (e: PointerEvent<HTMLElement>, index: number, mode: Drag['mode'], scene?: SceneRow) => {
    suppress.current = false;
    if (e.button !== 0 || drag.current || useEditor.getState().editing || (scene ? sceneBlocked(scene) : disabled)) return;
    e.stopPropagation();
    if (!scene && mode === 'move' && blocked(index)) { select(selected === index ? -1 : index); return; }
    e.preventDefault();
    e.currentTarget.focus({ preventScroll: true });
    e.currentTarget.setPointerCapture(e.pointerId);
    const height = scene?.height ?? layout.rows[index].unit;
    drag.current = { pointer: e.pointerId, handle: e.currentTarget, index, scene, y: e.clientY, mode, moved: false, height, startHeight: height };
  };
  const update = (d: Drag, y: number) => {
    if (!root.current || !scroll.current || d !== drag.current) return;
    if (!d.moved && Math.abs(y - d.y) < 4) return;
    if (!d.moved && d.mode === 'move') beginEdit();
    d.moved = true;
    if (d.mode === 'resize') {
      d.height = clamp(d.startHeight + (y - d.y) / layout.rows[d.index].slots);
      resize({ index: d.index, height: d.height });
      return;
    }
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    if (scrollLayers(scroll.current, root.current, y)) d.frame = requestAnimationFrame(() => update(d, y));
    const offset = y - root.current.getBoundingClientRect().top;
    const position = reorderAt(track, layout, d.scene ?? d.index, offset);
    if (position?.line === d.line) return;
    d.line = position?.line;
    // Hold the original row geometry while the board previews the new order.
    // Returning to the start or cancelling restores the unmodified project.
    reorder({ from: d.scene?.id ?? d.index, line: d.line, track });
    scheduleDrag(() => editProject(edits => {
      if (!position) return;
      if (d.scene) moveSceneObjects(edits, track, d.scene.members, position.gap);
      else moveVisualRow(edits, track, d.index, position.gap);
    }, true));
  };
  const end = (cancel = false) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.frame !== undefined) cancelAnimationFrame(d.frame);
    if (d.handle.hasPointerCapture(d.pointer)) d.handle.releasePointerCapture(d.pointer);
    if (d.mode === 'move' && d.moved) {
      suppress.current = !!d.scene;
      follow(d.index, d.scene);
      finishEdit(cancel);
      reorder();
      return;
    }
    resize();
    if (cancel || useEditor.getState().editing) return;
    if (d.mode === 'resize') {
      if (d.height !== d.startHeight) setHeight(d.index, d.height);
    } else if (!d.scene) select(selected === d.index ? -1 : d.index);
  };
  useEffect(() => {
    const cancel = () => end(true);
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); cancel(); }
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', cancel);
    return () => { cancel(); window.removeEventListener('keydown', key, true); window.removeEventListener('blur', cancel); };
  }, [track]);
  const sceneTrack = (row: SceneRow) => {
    const locked = sceneBlocked(row);
    const insertAt = (below: boolean) => {
      const { index, band, before } = sideOf(layout, row, below);
      insert(index, band, before);
    };
    const moveTo = (to?: LayerPosition) => {
      if (!to || locked || useEditor.getState().editing) return;
      follow(row.index, row);
      editProject(e => moveSceneObjects(e, track, row.members, to));
    };
    const top = atGap(track.native, 0, 0), bottom = atGap(track.native, track.native.length, track.rows.length);
    const up = adjacentObject(layout, row, -1), down = adjacentObject(layout, row, 1);
    const grip: ComponentProps<'button'> = {
      className: 'track-label scene-grip' + (locked ? ' grip-locked' : ''),
      onPointerDown: e => begin(e, row.index, 'move', row),
      onClickCapture: e => {
        if (e.detail && suppress.current) { e.preventDefault(); e.stopPropagation(); }
        suppress.current = false;
      },
      onKeyDown: e => {
        if (locked || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        moveTo(({ ArrowUp: up, ArrowDown: down, Home: top, End: bottom })[e.key]);
      },
    };
    const actions = <>
      <Action icon="add" label={tr('track.above')} disabled={disabled} run={() => insertAt(false)} />
      <Action icon="add" label={tr('track.below')} disabled={disabled} run={() => insertAt(true)} />
      <Divider />
      <Action icon="first_page" label={tr('track.top')} disabled={locked || !up} run={() => moveTo(top)} />
      <Action icon="last_page" label={tr('track.bottom')} disabled={locked || !down} run={() => moveTo(bottom)} />
      <Divider />
    </>;
    return <Fragment key={row.id}>{renderScene(row, { grip, actions, moving: moving === row.id, onHeightChange })}</Fragment>;
  };
  return <div ref={root} className="layer-headers"
    onPointerMove={e => { if (e.pointerId === drag.current?.pointer) update(drag.current, e.clientY); }}
    onPointerUp={e => { if (e.pointerId === drag.current?.pointer) end(); }}
    onPointerCancel={() => end(true)} onLostPointerCapture={e => { if (e.target === drag.current?.handle) end(true); }}>
    {seam !== undefined && <div className="layer-drop" style={{ top: seam }} />}
    {layout.stack.map(item => {
      if (item.kind !== 'track') return sceneTrack(item);
      const { index: i, height } = item;
      const row = track.rows[i], id = 'V' + (track.lanes - i);
      const { bars, unit, empty, stackId, canExpand, display } = layout.rows[i];
      const names = new Set(bars.map(b => b.kind === 'nag' ? tr('nag.name') : b.kind === 'overlay'
        ? b.overlay.kind === 'text' ? tr('overlay.text') : tr('overlay.image') : b.mark.shape === 'image' ? tr('marker.image') : tr('annotation.marker')));
      const fallback = empty ? tr('track.empty') : names.size === 1 ? [...names][0] : tr('common.mixed');
      const noMove = blocked(i), position = layout.rows[i].stackIndex;
      const stackLabel = display ? tr('track.expandStack') : tr('track.compact');
      // Keep the collapse button under the pointer even on very tall stacks.
      const paddingBottom = canExpand ? Math.max(0, height - 2 * unit) : undefined;
      const editName = () => setRename(i);
      const remove = () => editProject(e => deleteVisualRow(e, track, i));
      return <div key={stackId} className="timeline-row visual-row" style={{ height }}
        data-media-target={stackId} data-locked={!!row.locked}>
        <div className="track-name layer-heading" data-target={target === i} data-selected={selected === i}
          data-band={row.band} data-index={i} style={{ paddingBottom }}
          onContextMenu={e => {
            if (useEditor.getState().editing || disabled || rename !== undefined) return;
            const merge = nagRowMerge(useEditor.getState().project.edits, track, row.id);
            showContextMenu(e, id + ' · ' + (row.name || fallback), <>
              <Action icon="add" label={tr('track.above')} run={() => insert(i, row.band, row.before)} />
              <Action icon="add" label={tr('track.below')} run={() => insert(i + 1, row.band, row.before)} />
              <Action icon="description" label={tr('track.rename')} shortcut="F2" run={editName} />
              <Divider />
              <Action icon="first_page" label={tr('track.top')} disabled={noMove || position === 0} run={() => move(i, -1)} />
              <Action icon="last_page" label={tr('track.bottom')} disabled={noMove || position === layout.stack.length - 1} run={() => move(i, track.lanes)} />
              <Action icon="swap_horiz" label={belowPieces(track.native, row) ? tr('layer.moveAbovePieces') : tr('layer.moveBelowPieces')} disabled={noMove}
                run={() => editProject(edits => switchVisualSide(edits, track, i))} />
              <Action icon="swap_horiz" label={row.band === 'underlay' ? tr('layer.moveAboveBoard') : tr('layer.moveBelowBoard')} disabled={noMove}
                run={() => move(i, besidePlane(track.rows, 'board', row.band !== 'underlay', track.native))} />
              <Divider />
              {merge && <Action icon="view_quilt" label={tr('track.mergeNags')} run={() => editProject(merge)} />}
              {canExpand && <Action icon={display ? 'expand_more' : 'chevron_right'} label={stackLabel} run={() => toggleStack(stackId)} />}
              <Action icon="restart_alt" label={tr('track.resetHeight')} disabled={!row.height} run={() => setHeight(i)} />
              <Action icon="delete" label={tr('track.deleteEmpty')} disabled={noMove || !empty} danger run={remove} />
            </>, unit + ' px');
          }}>
          {canExpand && <Button variant="ghost" size="sm" icon={display ? 'chevron_right' : 'expand_more'}
            className="layer-stack-toggle" iconSize={14} aria-label={stackLabel + ' ' + id} aria-expanded={!display}
            onClick={() => toggleStack(stackId)} />}
          {rename === i ? <input className="layer-name" aria-label={tr('track.renameId', { id })} maxLength={maxLayerName}
            defaultValue={row.name ?? ''} placeholder={fallback} autoFocus onFocus={e => e.target.select()}
            onBlur={e => {
              const name = e.currentTarget.value.trim();
              setRename(undefined);
              if (name !== (row.name || '')) editProject(edits => configureVisualRow(edits, track, i, { name }));
            }}
            onKeyDown={e => {
              e.stopPropagation();
              if (e.nativeEvent.isComposing) return;
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') { e.currentTarget.value = row.name ?? ''; e.currentTarget.blur(); }
            }} /> :
            <Button variant="plain" className="layer-grip" icon="drag_handle" iconSize={14}
              aria-label={id + ' ' + (row.name || fallback)} aria-haspopup="menu" aria-pressed={selected === i}
              data-locked={noMove} onPointerDown={e => begin(e, i, 'move')}
              onClick={e => { if (e.detail === 0) select(selected === i ? -1 : i); }}
              onDoubleClick={() => { if (!disabled) editName(); }}
              onKeyDown={e => {
                if (disabled || useEditor.getState().editing) return;
                if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'F2', 'Delete'].includes(e.key)) return;
                e.preventDefault(); e.stopPropagation();
                if (e.key === 'F2') { editName(); return; }
                if (noMove) return;
                if (e.key === 'Delete') { if (empty) remove(); return; }
                move(i, e.key === 'Home' ? -1 : e.key === 'End' ? track.lanes : adjacentLayer(layout, i, e.key === 'ArrowUp' ? -1 : 1));
              }}>
              <strong>{id}</strong><span>{row.name || fallback}</span>
            </Button>}
          <Button variant="ghost" size="sm" icon={row.locked ? 'lock' : 'lock_open'} disabled={disabled}
            aria-label={tr(row.locked ? 'track.unlockId' : 'track.lockId', { id })} aria-pressed={!!row.locked}
            onClick={() => editProject(e => toggleVisualRow(e, track, i, 'locked'))} />
          <Button variant="ghost" size="sm" icon={row.hidden ? 'visibility_off' : 'visibility'} disabled={disabled}
            aria-label={tr(row.hidden ? 'track.showId' : 'track.hideId', { id })} aria-pressed={!!row.hidden}
            onClick={() => editProject(e => toggleVisualRow(e, track, i, 'hidden'))} />
          <div className="layer-resize" role="separator" tabIndex={0} aria-orientation="horizontal"
            aria-label={tr('track.adjustHeight', { id })} aria-valuenow={unit} aria-valuemin={minLayerHeight} aria-valuemax={maxLayerHeight}
            onPointerDown={e => begin(e, i, 'resize')} onDoubleClick={() => { if (!disabled && row.height) setHeight(i); }}
            onKeyDown={e => {
              const value = { ArrowUp: unit - 4, ArrowDown: unit + 4, Home: minLayerHeight, End: maxLayerHeight }[e.key];
              if (disabled || value === undefined) return;
              e.preventDefault(); e.stopPropagation(); setHeight(i, clamp(value));
            }} />
        </div>
        <div className="track-lane layer-guide" data-layer-id={row.id} data-target={target === i}
          data-selected={selected === i} data-invalid={target === i && invalid} data-moving={moving === i}
          onPointerDown={e => { if (e.button === 0) select(i); }} />
      </div>;
    })}
  </div>;
}
