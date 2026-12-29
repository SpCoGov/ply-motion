import { splitMessage, tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { message } from '../app/dom.ts';
import { getCurrentProject } from '../app/state.ts';
import { replayMoveAt, viewAnnotation } from '../app/transport.ts';
import { editProject } from '../app/edits.ts';
import { automaticPaths, editAnnotations, isSquare, manualPath, MAX_SPAN_MS, MAX_SPAN_STEPS, MAX_TIMELINE_MS, pathKey, resolvePath, spanEnd, spanStart } from '../lib/annotations.ts';
import { timeMap } from '../lib/playback.ts';
import { paintBackground, pathPaintAt } from '../lib/annotation-paint.ts';
import { paintKey } from '../lib/color-preview.ts';
import { pathSquares } from '../lib/animation-plan.ts';
import { IMAGE_ACCEPT, importMedia } from '../lib/assets.ts';
import { pieceSource } from '../lib/board.ts';
import { effectTrack, trackState } from '../lib/editing.ts';
import { displayNag, nagColor } from '../lib/nags.ts';
import { NagPicker } from './nag-picker';
import { NagEffects, revealNagSection } from './nag-effects';
import { MarkIcon, ShapeIcon, shapeNames, type Shape } from './mark-icon';
import { markPreviewTime, nagControls, newMark, newPath, pathPreviewTime as preview, removeMark, setMarkSpan, setNagSpan } from './annotation-actions';
import type { AnnotationSpan, Clip, NagId, Edits, Move, MoveAnnotations, PathEdit, Project, Segment, SquareMark } from '../lib/types.ts';
import { Chess } from '../vendor/chess.ts';
import { besidePlane, layerGap, layerOrder, nativeOrder } from '../lib/layers.ts';
import { annotationTrack, moveVisualBar } from '../lib/annotation-track.ts';
import { projectTimeMap } from '../lib/project.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { MaterialIcon } from './ui/material-icon';
import { NumberField } from './ui/number-field';
import { PaintControl, Swatch } from './paint-control';
import './annotation-panel.css';

type Apply = (change: (a: MoveAnnotations, edits: Edits) => void, at?: number) => boolean;
type Context = { project: Project; segment: Segment; move: Move; a: MoveAnnotations; apply: Apply };
const tabs = localizedTable(() => [['move', tr('annotation.moveAndNag'), 'tune', tr('nag.name')], ['paths', tr('annotation.path'), 'timeline', tr('annotation.path')], ['marks', tr('annotation.marksAndImages'), 'image', tr('annotation.marker')]] as const);
type Section = typeof tabs[number][0];

function landing(project: Project, index: number) {
  const id = project.segments[index].id;
  return project.clips.find(c => c.moveId === id && c.effect === 'settle')!.startMs;
}

function MoveNavigator({ project, move, index }: Pick<Context, 'project' | 'move'> & { index: number }) {
  const [draft, setDraft] = useState<string | null>(null);
  const [before, after] = splitMessage('annotation.moveNumber', 'number');
  const go = (i: number) => {
    if (Number.isInteger(i) && i >= 0 && i < project.segments.length) viewAnnotation(project.segments[i].id, landing(project, i));
  };
  return <div className="move-navigator">
    <Button icon="chevron_right" aria-label={tr('annotation.previous')} variant="ghost" size="sm" disabled={!index} onClick={() => go(index - 1)} />
    <div className="move-number-box">{before}
      <input type="number" min={1} max={project.segments.length} aria-label={tr('annotation.move')}
        value={draft ?? index + 1} onFocus={e => e.target.select()} onChange={e => setDraft(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); setDraft(null); }
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => { if (draft !== null) go(Number(draft) - 1); setDraft(null); }} />{after}
    </div>
    <span className={'move-side side-' + move.color} aria-label={move.color === 'w' ? tr('chess.white') : tr('chess.black')} />
    <strong title={move.san}>{move.san}</strong>
    <Button icon="chevron_right" aria-label={tr('annotation.next')} variant="ghost" size="sm" disabled={index === project.segments.length - 1} onClick={() => go(index + 1)} />
  </div>;
}

export function AnnotationPanel({ api }: IDockviewPanelProps) {
  const project = useEditor(s => s.project), ply = useEditor(s => s.annotationPly), moves = useEditor(s => s.moves);
  const fileBusy = useEditor(s => s.fileBusy), playing = useEditor(s => s.playing);
  const [tab, setTab] = useState<Section>('move'), [status, setStatus] = useState('');
  const request = useEditor(s => s.annotationRequest);
  const panel = useRef<HTMLDivElement>(null);
  const handled = useRef<typeof request>(null);
  const [focus, setFocus] = useState<typeof request>(null);
  const [shown, setShown] = useState(api.isVisible);
  useEffect(() => {
    const sub = api.onDidVisibilityChange(() => setShown(api.isVisible));
    return () => sub.dispose();
  }, [api]);
  const index = Math.max(0, ply - 1), segment = project.segments[index], move = moves[index];
  const a = project.edits.annotations?.[segment.id] || {};
  const selected = useEditor(s => s.selectedClipId);
  const clip = project.clips.find(c => c.id === selected && c.moveId === segment.id);
  const suggested = clip?.params.relation ? pathKey(clip.params.relation) : clip?.params.step ? 'check' : '';
  useEffect(() => { setStatus(''); }, [segment.id, project.pgn, tab]);
  useEffect(() => {
    if (!shown) return;
    if (request && request !== handled.current && request.moveId === segment.id) {
      handled.current = request;
      panel.current?.scrollTo(0, 0);
      setTab(request.section || (suggested ? 'paths' : 'move'));
      setFocus(request);
    } else if (selected) {
      setFocus(null);
      setTab(suggested ? 'paths' : 'move');
    }
  }, [request, selected, suggested, shown, segment.id]);
  const focusId = focus?.moveId === segment.id ? focus.itemId : undefined;
  const boardLocked = trackState(project, 'board').locked;
  const locked = boardLocked || tab === 'marks' && trackState(project, 'annotations').locked;
  const apply: Apply = (change, at) => {
    const error = editProject(e => editAnnotations(e, segment.id, item => change(item, e)));
    setStatus(error || '');
    if (!error && (at !== undefined || !ply)) viewAnnotation(segment.id, at ?? landing(project, index));
    return !error;
  };
  const ctx = { project, segment, move, a, apply };
  return <div ref={panel} className="panel-body inspector annotation-panel" aria-label={tr('panel.annotations')}>
    <div className="annotation-heading">
      <MoveNavigator {...{ project, move, index }} />
      {tab === 'move' && segment.snapshot.cls && <Button size="sm" icon="tune" aria-label={tr('annotation.locateEffect')}
        onClick={() => revealNagSection(panel.current?.querySelector<HTMLElement>('.nag-effects'), 'start')}>{tr('common.effects')}</Button>}
      <Button size="sm" icon="replay" aria-label={tr('annotation.replay')} disabled={playing} onClick={() => replayMoveAt(index)}>{tr('playback.replay')}</Button>
    </div>
    <div className="annotation-tabs">{tabs.map(([id, label, icon, short]) =>
      <Button key={id} size="sm" icon={icon} aria-label={label} title={label} aria-pressed={tab === id} onClick={() => setTab(id)}>
        <span>{label}</span><span className="compact-label">{short}</span>
      </Button>)}</div>
    {(locked || status) && <p role="status" className="annotation-status">{locked ? boardLocked ? tr('annotation.boardLocked') : tr('annotation.markersLocked') : status}</p>}
    <fieldset className="annotation-body" key={segment.id} disabled={locked || fileBusy}>
      {tab === 'move' && <MoveSettings {...ctx} api={api} clip={clip} />}
      {tab === 'paths' && <PathSettings {...ctx} suggested={focus?.section === 'paths' && focusId || suggested} shown={shown && !locked && !fileBusy} />}
      {tab === 'marks' && <MarkSettings initial={focus?.section === 'marks' && focusId ? focus : null} {...ctx} shown={shown && !locked && !fileBusy} report={setStatus} />}
    </fieldset>
  </div>;
}

const durationModes = localizedTable(() => [
  ['wait', tr('annotation.defaultTiming'), 'restart_alt'], ['moves', tr('annotation.byMoves'), 'skip_next'], ['time', tr('annotation.byTime'), 'timeline'], ['end', tr('annotation.toEnd'), 'last_page'],
] as const);

function SpanControl({ segment, startMs = 0, value, change, initialMs = 2000, disabled, applyAll }: {
  segment: Segment; startMs?: number;
  value?: AnnotationSpan; change: (next?: AnnotationSpan) => void; initialMs?: number; disabled?: boolean; applyAll?: () => void;
}) {
  const project = useEditor(s => s.project);
  const mode = value?.mode || 'wait';
  const map = useMemo(() => timeMap(project.segments), [project]);
  const start = spanStart(value, map.ranges[segment.ply - 1].start, startMs);
  const end = value && spanEnd(value, map, segment.ply - 1, start);
  const duration = useEditor(s => s.durationMs);
  const pastEnd = end === Infinity && map.ranges[segment.ply - 1].start + startMs >= duration;
  const choose = (next: typeof mode) => {
    if (next !== mode) change(next === 'wait' ? undefined : next === 'moves' ? { mode: next, steps: 2 } :
      next === 'time' ? { mode: next, durationMs: initialMs } : { mode: next });
  };
  return <fieldset className="annotation-span" disabled={disabled}>
    <div className="annotation-line">
      <strong>{tr('annotation.duration')}</strong>
      {applyAll && <Button variant="ghost" size="sm" icon="swap_horiz"
        onClick={applyAll}>{tr('annotation.applyAll')}</Button>}
    </div>
    <div role="group" aria-label={tr('annotation.durationMode')} className="anno-segments span-modes">
      {durationModes.map(([key, label, icon]) => <button key={key} type="button" aria-pressed={mode === key}
        title={key === 'wait' ? tr('annotation.waitForMarker') : undefined} onClick={() => choose(key)}>
        <MaterialIcon name={icon} size={15} />{label}</button>)}
    </div>
    {value?.mode === 'moves' && <label>{tr('annotation.steps')}<NumberField label={tr('annotation.markerSteps')} min={1} max={MAX_SPAN_STEPS}
      value={value.steps} change={v => change({ mode: 'moves', steps: Math.round(v) })} /></label>}
    {value?.mode === 'time' && value.timelineStartMs !== undefined && <label>{tr('annotation.timelineStartMs')}
      <NumberField label={tr('annotation.timelineStart')} min={0} max={MAX_TIMELINE_MS - value.durationMs} step={10}
        value={value.timelineStartMs} change={v => change({ ...value, timelineStartMs: v })} /></label>}
    {value?.mode === 'time' && <label>{tr('annotation.durationMs')}<NumberField label={tr('annotation.markerDuration')} min={1}
      max={Math.min(MAX_SPAN_MS, MAX_TIMELINE_MS - (value.timelineStartMs ?? 0))} step={10}
      value={value.durationMs} change={v => change({ ...value, durationMs: v })} /></label>}
    {(pastEnd || end !== undefined && start >= end) && <p className="annotation-status" role="status">{pastEnd ? tr('annotation.startAfterEnd') : tr('annotation.startAfterRange')}</p>}
  </fieldset>;
}

function MoveSettings({ a, segment, project, move, apply, api, clip }: Context & Pick<IDockviewPanelProps, 'api'> & { clip?: Clip }) {
  // The edited segment includes the override. Auto restores the saved analysis snapshot, even for older files.
  const original = displayNag(getCurrentProject().segments[segment.ply - 1].snapshot.cls);
  const manual = a.nag === undefined ? undefined : displayNag(a.nag);
  const cls = manual === undefined ? original : manual;
  const color = nagColor(cls);
  const fallback = color.startsWith('var(') ? getComputedStyle(document.documentElement).getPropertyValue(color.slice(4, -1)).trim() : color;
  const controls = nagControls(project, segment);
  const active = clip?.effect === 'nag' || clip?.effect === 'nag-exit' ? clip : undefined;
  const previewAt = () => {
    if (!active || !a.nagSpan) return controls.at;
    const map = timeMap(project.segments), index = segment.ply - 1;
    const local = useEditor.getState().timeMs - map.ranges[index].start;
    // A selected, carried badge is already visible on the current board.
    if (local >= controls.nag.startMs && local < spanEnd(a.nagSpan, map, index, controls.nag.startMs)) return;
    return controls.at;
  };
  const choose = (value: NagId | null | undefined) => apply(controls.update(value),
    (value === undefined ? original : value) ? previewAt() : controls.at);
  return <>
    <NagPicker original={original} value={manual} locked={controls.locked} choose={choose}
      locate={() => viewAnnotation(segment.id, controls.at)} />
    {cls && trackState(project, effectTrack(segment.objectId, 'nag')).hidden && <p className="annotation-note">{tr('nag.enterHidden')}</p>}
    {cls && <NagEffects api={api} current={active ?? controls.nag} />}
    {cls && <label>{tr('nag.sizePercent')}<NumberField label={tr('nag.size')} min={10} max={400} step={1} value={(a.nagSize ?? 1) * 100}
      disabled={controls.timingLocked} change={v => apply(edit => {
        if (v === 100) delete edit.nagSize; else edit.nagSize = v / 100;
      }, previewAt())} /></label>}
    {cls && a.nagSpan && !(a.nagSpan.mode === 'time' && a.nagSpan.timelineStartMs !== undefined) && <label>{tr('timing.startMs')}<NumberField label={tr('nag.start')} min={0} max={controls.maxStartMs} step={10}
      value={segment.snapshot.nagAt} disabled={controls.timingLocked} change={v => apply((_, edits) => {
        (edits.clips[controls.nag.id] ||= {}).startMs = v;
      }, v + controls.at - segment.snapshot.nagAt)} /></label>}
    {cls && <SpanControl segment={segment} startMs={segment.snapshot.nagAt} value={a.nagSpan} disabled={controls.timingLocked}
      change={next => apply(edit => setNagSpan(edit, next), controls.preview(next))}
      applyAll={() => {
        const targets = project.segments.filter(item => item.snapshot.cls);
        if (apply((_, edits) => {
          for (const item of targets) editAnnotations(edits, item.id, edit => {
            // Copy the duration, never stamp one absolute start on every badge.
            const next = a.nagSpan?.mode === 'time' ? { mode: 'time' as const, durationMs: a.nagSpan.durationMs,
              ...(edit.nagSpan?.mode === 'time' && edit.nagSpan.timelineStartMs !== undefined ? { timelineStartMs: edit.nagSpan.timelineStartMs } : {}) } : a.nagSpan;
            setNagSpan(edit, next);
          });
        }, controls.at)) message(tr('nag.synced', { count: targets.length }));
      }} />}
    <h3 className="highlights-heading">{tr('annotation.highlights')}</h3>
    <fieldset disabled={trackState(project, effectTrack(segment.objectId, 'target')).locked}>
      {(['from', 'to'] as const).map(key => <PaintControl key={key} label={tr(key === 'from' ? 'annotation.from' : 'annotation.to', { square: move[key] })}
        paintId={paintKey(segment.id, key)} automatic={tr('annotation.useNag')} value={a[key]} fallback={fallback} opacity={.55}
        change={value => apply(edit => { if (value) edit[key] = value; else delete edit[key]; })} />)}
    </fieldset>
  </>;
}

type PickerProps = Pick<Context, 'project' | 'move'> & { squares: string[]; shown: boolean; choose: (square: string) => void };
function SquarePicker({ project, move, squares, shown, choose }: PickerProps) {
  const [picking, setPicking] = useState(false);
  const chesscom = useEditor(s => s.chesscom);
  const pieces = useMemo(() => new Chess(move.fenAfter).board().flat(), [move.fenAfter]);
  useEffect(() => { if (!shown) setPicking(false); }, [shown]);
  useEffect(() => {
    if (!shown || !picking) return;
    const board = document.getElementById('board')!;
    const pick = (e: MouseEvent) => {
      const target = document.elementsFromPoint(e.clientX, e.clientY)
        .find(el => el.classList.contains('sq') && el.parentElement === board) as HTMLElement | undefined;
      if (!target?.dataset.sq) return;
      e.preventDefault(); e.stopPropagation(); choose(target.dataset.sq);
    };
    const stop = (e: KeyboardEvent) => { if (e.key === 'Escape') setPicking(false); };
    board.dataset.picking = 'true';
    board.addEventListener('click', pick, true); document.addEventListener('keydown', stop);
    return () => { delete board.dataset.picking; board.removeEventListener('click', pick, true); document.removeEventListener('keydown', stop); };
  }, [shown, picking, choose]);
  return <>
    <div className="square-picker" role="group" aria-label={tr('annotation.boardPicker')}>
      {Array.from({ length: 64 }, (_, i) => {
        const n = project.output.flip ? 63 - i : i, row = Math.floor(n / 8), col = n % 8;
        const square = 'abcdefgh'[col] + (8 - row), order = squares.indexOf(square), piece = pieces[n];
        return <button key={square} type="button" data-square={square} title={square}
          aria-pressed={order >= 0} aria-label={tr('annotation.selectSquare', { square })} onClick={() => choose(square)}>
          <svg viewBox="0 0 1 1" aria-hidden="true"><rect width="1" height="1" fill={(row + col) % 2 ? '#779556' : '#ebecd0'} /></svg>
          {piece && <img src={pieceSource(piece.type, piece.color, chesscom, project)} alt="" draggable={false} />}
          {order >= 0 && <b>{order + 1}</b>}
          {!piece && order < 0 && <small>{square}</small>}
        </button>;
      })}
    </div>
    <Button icon={picking ? 'check' : 'dashboard'} size="sm" className="pick-board" aria-pressed={picking}
      onClick={() => setPicking(!picking)}>{picking ? tr('annotation.finishPicking') : tr('annotation.pickOnBoard')}</Button>
  </>;
}

function RouteInput({ squares, change }: { squares: string[]; change: (squares: string[]) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const parsed = draft?.trim().toLowerCase().split(/[\s,，、→>\-]+/) || [];
  const valid = parsed.length > 0 && parsed.length <= 64 && parsed.every(isSquare) && new Set(parsed).size === parsed.length;
  return <>
    <input type="text" className="route-input" spellCheck={false} aria-label={tr('path.squares')} maxLength={320}
      value={draft ?? squares.join(' ')} aria-invalid={draft !== null && !valid}
      onChange={e => setDraft(e.target.value)} onKeyDown={e => {
        if (e.key === 'Escape') setDraft(null);
        if (e.key === 'Enter' && valid) e.currentTarget.blur();
      }} onBlur={() => {
        if (valid && parsed.join(' ') !== squares.join(' ')) change(parsed);
        setDraft(null);
      }} />
    {draft !== null && !valid && <p className="annotation-status">{tr('path.squareHint')}</p>}
  </>;
}

function PathIcon({ kind }: { kind: 'attack' | 'defense' }) {
  return <svg width={15} height={15} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={kind === 'attack' ? 'M3 13L13 3M5 3H13V11' : 'M8 1.5L14 4V7Q14 12 8 14.5Q2 12 2 7V4Z'} />
  </svg>;
}

const pathColor = (kind: 'attack' | 'defense') => kind === 'attack' ? '#ff6347' : '#78b0f0';

function PathSettings({ project, segment, move, a, apply, suggested, shown }: Context & { suggested: string; shown: boolean }) {
  const [chosen, setChosen] = useState(suggested);
  const [scope, setScope] = useState(''), [restart, setRestart] = useState(false);
  useEffect(() => { if (suggested) setChosen(suggested); }, [suggested]);
  const generated = automaticPaths(segment);
  const ids = [...generated.keys(), ...Object.keys(a.paths || {}).filter(manualPath)];
  const clips = project.clips.filter(c => c.moveId === segment.id);
  const paths = ids.map(id => resolvePath(segment, id, a.paths?.[id] || {}, clips));
  const path = paths.find(p => p.id === chosen) || paths[0];
  const id = path?.id, entry = a.paths?.[id] || {};
  useEffect(() => { setScope(''); setRestart(false); }, [id]);
  const select = (id: string) => {
    setChosen(id);
    const next = paths.find(p => p.id === id);
    if (next) viewAnnotation(segment.id, preview(next));
  };
  const create = () => {
    const path = newPath(project, segment, move.to);
    if (apply(path.change, path.at)) setChosen(path.id);
  };
  const patch = (change: (edit: PathEdit) => void, locate = true) => {
    const edit = structuredClone(entry);
    change(edit);
    const next = resolvePath(segment, id, edit, clips);
    return apply(item => { (item.paths ||= {})[id] = edit; }, locate ? preview(next) : undefined);
  };
  const route = (squares: string[]) => {
    setRestart(false);
    patch(edit => {
      edit.squares = squares;
      if (edit.colors) for (const key of Object.keys(edit.colors)) if (!squares.includes(key)) delete edit.colors[key];
    });
  };
  const choose = (square: string) => {
    if (restart) route([square]);
    else if (!path.squares.includes(square)) route([...path.squares, square]);
    else if (path.squares.length > 1) route(path.squares.filter(s => s !== square));
  };
  const target = scope && path?.squares.includes(scope) ? scope : '';
  const timing = (key: 'startMs' | 'stepMs' | 'holdMs' | 'fadeMs', label: string) =>
    <label>{tr('unit.msField', { label })}<NumberField label={tr('path.field', { label })} value={path[key]} min={key === 'fadeMs' ? 1 : 0} max={60000}
      step={10} change={value => patch(e => { e[key] = value; })} /></label>;
  const locked = path && ['relation', 'relation-square', 'relation-exit'].some(effect => trackState(project, effectTrack(path.owner, effect)).locked);
  return <>
    <div className="property-actions">
      <Button icon="add" size="sm" variant="accent" onClick={create}>{tr('path.add')}</Button>
      {path && <Button icon="visibility" size="sm" onClick={() => viewAnnotation(segment.id, preview(path))}>{tr('path.locate')}</Button>}
    </div>
    {path && <>
      <div className="annotation-choices path-choices" role="group" aria-label={tr('path.edit')}>
        {paths.map((p, i) => {
          const custom = a.paths?.[p.id], kind = p.kind === 'attack' ? tr('path.attack') : tr('path.defense');
          const caption = (manualPath(p.id) ? tr('common.manual') : tr('common.auto')) + kind;
          const text = p.squares.length === 1 ? p.squares[0] : p.squares[0] + ' → ' + p.squares.at(-1);
          return <button key={p.id} type="button" className="anno-option" aria-pressed={p.id === id}
            title={p.squares.join(' → ')} data-path-id={p.id} aria-label={`${i + 1}. ${caption} · ${text}`}
            onClick={() => select(p.id)}>
            <Swatch className="route-sample" background={custom?.paint ? paintBackground(custom.paint, 0, .5) : pathColor(p.kind)} />
            <span>{caption}<strong>{text}</strong></span>
            {custom?.hidden && <MaterialIcon name="visibility_off" size={14} />}
          </button>;
        })}
      </div>
      {locked && <p className="annotation-note">{tr('path.locked')}</p>}
      <fieldset key={id} disabled={locked}>
        <div className="property-actions">
          <Button icon="swap_horiz" size="sm" disabled={path.squares.length < 2} onClick={() => route([...path.squares].reverse())}>{tr('path.reverse')}</Button>
          <Button icon={entry.hidden ? 'visibility' : 'visibility_off'} size="sm" onClick={() => patch(e => { if (e.hidden) delete e.hidden; else e.hidden = true; })}>{entry.hidden ? tr('path.show') : tr('path.hide')}</Button>
          <Button icon={manualPath(id) ? 'delete' : 'restart_alt'} size="sm" disabled={!a.paths?.[id]}
            onClick={() => apply(edit => { delete edit.paths![id]; })}>{manualPath(id) ? tr('path.delete') : tr('path.restore')}</Button>
        </div>
        <RouteInput squares={path.squares} change={route} />
        <div className="property-actions">
          <Button icon="refresh" size="sm" aria-pressed={restart} onClick={() => setRestart(!restart)}>{restart ? tr('path.cancelReselect') : tr('path.reselect')}</Button>
          <Button icon="timeline" size="sm" disabled={path.squares.length < 2} onClick={() => {
            const result = [path.squares[0]];
            for (const next of path.squares.slice(1)) result.push(...pathSquares(result.at(-1)!, next).slice(1));
            route([...new Set(result)]);
          }}>{tr('path.fill')}</Button>
        </div>
        {restart && <p role="status" className="annotation-note">{tr('path.chooseStart')}</p>}
        <SquarePicker {...{ project, move, shown: shown && !locked, choose }} squares={path.squares} />
        <div className="annotation-line"><span>{tr('common.type')}</span>
          <div className="anno-segments" role="group" aria-label={tr('path.type')}>
            {(['attack', 'defense'] as const).map(kind => <button type="button" key={kind} aria-pressed={path.kind === kind}
              onClick={() => { if (path.kind !== kind) patch(e => { e.kind = kind; }); }}>
              <PathIcon kind={kind} />{kind === 'attack' ? tr('path.attack') : tr('path.defense')}
            </button>)}
          </div>
        </div>
        {path.kind === 'attack' && <label className="annotation-check"><input type="checkbox" checked={entry.hit ?? true}
          disabled={!segment.after[path.target] || path.target === segment.snapshot.check}
          onChange={event => patch(e => { e.hit = event.target.checked; })} />{tr('path.hit', { square: path.target })}</label>}
        <h3>{tr('path.color')}</h3>
        <div className="route-colors" role="group" aria-label={tr('path.colorScope')}>
          <button type="button" className="anno-option" aria-pressed={!target} onClick={() => setScope('')}><MaterialIcon name="timeline" size={15} />{tr('path.whole')}</button>
          {path.squares.map((s, i) => {
            const override = entry.colors?.[s], color = override || entry.paint;
            return <button key={s} type="button" className="anno-option" aria-pressed={target === s}
              title={tr('path.square', { index: i + 1, square: s, override: override ? tr('path.customColor') : '' })} onClick={() => setScope(s)}>
              <Swatch className={override ? 'square-color custom' : 'square-color'} opacity={color?.opacity}
                background={color ? paintBackground(color, 0, i / Math.max(1, path.squares.length - 1)) : pathColor(path.kind)} />{s}
            </button>;
          })}
        </div>
        <PaintControl key={target} label={target || tr('annotation.path')} automatic={target ? tr('path.follow') : tr('paint.autoPalette')}
          paintId={paintKey(segment.id, 'path', id, target)}
          fallback={target && entry.paint ? pathPaintAt(entry.paint, path.squares, target) : pathColor(path.kind)} along={!target}
          value={target ? entry.colors?.[target] : entry.paint} change={value => patch(e => {
            if (target) {
              if (value) (e.colors ||= {})[target] = value; else if (e.colors) delete e.colors[target];
            } else if (value) e.paint = value; else delete e.paint;
          })} />
        <details><summary>{tr('path.timing')}</summary>
          {timing('startMs', tr('timing.start'))}{timing('stepMs', tr('path.interval'))}{timing('holdMs', tr('path.hold'))}{timing('fadeMs', tr('path.fadeDuration'))}
        </details>
      </fieldset>
    </>}
  </>;
}

const shapes: Shape[] = ['fill', 'ring', 'border', 'dot', 'cross'];

function MarkSettings({ project, segment, move, a, apply, shown, report, initial }: Context & { shown: boolean; report: (s: string) => void; initial: { itemId?: string } | null }) {
  const [selected, setSelected] = useState(initial?.itemId || ''), [busy, setBusy] = useState(false);
  useEffect(() => { if (initial?.itemId) setSelected(initial.itemId); }, [initial]);
  const file = useRef<HTMLInputElement>(null);
  const marks = a.marks || [], mark = marks.find(m => m.id === selected) || marks[0];
  const key = mark && segment.id + '/' + mark.id;
  const placement = key ? layerOrder(project).get(key) : undefined;
  const order = nativeOrder(project);
  const gap = placement ? layerGap(order, placement.row ?? placement) : 0;
  const piecesAbove = gap - Number(order.indexOf('board') < gap);
  const locked = !!placement?.row?.locked;
  const choose = (square: string) => change(m => { m.square = square; });
  const moment = (m: SquareMark) => markPreviewTime(segment, m, project);
  const change = (fn: (m: SquareMark) => void, locate = false) => {
    const next = { ...mark };
    fn(next);
    apply(edit => { edit.marks![marks.indexOf(mark)] = next; }, locate ? moment(next) : undefined);
  };
  const add = () => {
    const action = newMark(segment, mark?.square || move.to);
    if (apply(action.change, action.at)) setSelected(action.id);
  };
  const addImage = async (image: File) => {
    const original = useEditor.getState().project;
    setBusy(true);
    try {
      const asset = await importMedia(image, 'image');
      const current = useEditor.getState();
      if (original !== current.project || Math.max(1, current.annotationPly) !== segment.ply || current.fileBusy)
        throw new Error(tr('annotation.changed'));
      const action = newMark(segment, mark?.square || move.to, asset);
      if (apply(action.change, action.at)) setSelected(action.id);
    } catch (error) { report(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };
  return <>
    <div className="property-actions">
      <Button icon="add" variant="accent" size="sm" onClick={add}>{tr('marker.add')}</Button>
      <Button icon="image" size="sm" disabled={busy} onClick={() => { file.current!.value = ''; file.current!.click(); }}>{tr('marker.addImage')}</Button>
      <input ref={file} hidden type="file" accept={IMAGE_ACCEPT} aria-label={tr('marker.importImage')} onChange={e => {
        const image = e.target.files?.[0]; if (image) void addImage(image);
      }} />
      <Button size="sm" icon="open_in_new" variant="ghost" onClick={() => window.dispatchEvent(new Event('plymotion-creation'))}>{tr('panel.composition')}</Button>
    </div>
    {mark && <>
      <div className="annotation-choices mark-choices" role="group" aria-label={tr('marker.editSquare')}>
        {marks.map((m, i) => <button key={m.id} type="button" data-mark-id={m.id} className="anno-option"
          aria-pressed={m.id === mark.id} aria-label={`${i + 1}. ${shapeNames[m.shape]} · ${m.square}`}
          onClick={() => { setSelected(m.id); viewAnnotation(segment.id, moment(m)); }}>
          <MarkIcon mark={m} project={project} />{shapeNames[m.shape]} <strong>{m.square}</strong>
          {m.hidden && <MaterialIcon name="visibility_off" size={14} />}
        </button>)}
      </div>
      <div className="property-actions">
        <Button size="sm" icon="visibility" onClick={() => viewAnnotation(segment.id, moment(mark))}>{tr('marker.locate')}</Button>
        <Button size="sm" disabled={locked} icon={mark.hidden ? 'visibility' : 'visibility_off'} onClick={() => change(m => {
          if (m.hidden) delete m.hidden; else m.hidden = true;
        })}>{mark.hidden ? tr('common.show') : tr('common.hide')}</Button>
        <Button size="sm" icon="delete" disabled={locked} onClick={() => apply((edit, edits) => removeMark(edit, edits, mark))}>{tr('marker.delete')}</Button>
      </div>
      {locked && <p className="annotation-note">{tr('layer.locked')}</p>}
      <fieldset disabled={locked}><SquarePicker {...{ project, move, shown: shown && !locked, choose }} squares={[mark.square]} /></fieldset>
      <fieldset key={mark.id} disabled={locked} className="mark-options">
        {mark.shape === 'image' ? <>
          <label>{tr('marker.imageSizeSquares')}<NumberField label={tr('marker.imageSize')} value={mark.size} min={.05} max={8} step={.05} change={value => change(m => { if (m.shape === 'image') m.size = value; })} /></label>
          <label>{tr('transform.rotationDegrees')}<NumberField label={tr('marker.imageRotation')} value={mark.rotation} min={-3600} max={3600} change={value => change(m => { if (m.shape === 'image') m.rotation = value; })} /></label>
          <label>{tr('transform.opacityPercent')}<NumberField label={tr('marker.imageOpacity')} value={mark.opacity * 100} min={0} max={100} change={v => change(m => { if (m.shape === 'image') m.opacity = v / 100; })} /></label>
          <label className="annotation-check"><input type="checkbox" checked={piecesAbove === order.length - 1}
            ref={el => { if (el) el.indeterminate = piecesAbove > 0 && piecesAbove < order.length - 1; }}
            onChange={e => apply((edit, edits) => {
              const m = edit.marks![marks.indexOf(mark)], behind = e.target.checked;
              if (m.shape === 'image') m.behind = behind;
              const track = annotationTrack(project, projectTimeMap(project));
              const bar = track.bars.find(b => b.key === key);
              if (bar) moveVisualBar(edits, track, bar, besidePlane(track.rows, 'pieces', behind, track.native));
            })} />{tr('layer.belowPieces')}</label>
        </> : <>
          <div className="shape-options" role="group" aria-label={tr('marker.shape')}>
            {shapes.map(shape => <button key={shape} type="button" data-shape={shape} className="anno-option"
              aria-pressed={shape === mark.shape} onClick={() => change(m => { if (m.shape !== 'image') m.shape = shape; })}>
              <ShapeIcon shape={shape} />{shapeNames[shape]}</button>)}
          </div>
          <label>{tr('marker.sizePercent')}<NumberField label={tr('marker.size')} min={5} max={800} value={(mark.size ?? 1) * 100}
            change={v => change(m => {
              if (m.shape === 'image') return;
              if (v === 100) delete m.size; else m.size = v / 100;
            }, true)} /></label>
          <PaintControl label={tr('annotation.marker')} paintId={paintKey(segment.id, 'mark', mark.id)} value={mark.paint} change={paint => change(m => { if (m.shape !== 'image' && paint) m.paint = paint; })} />
        </>}
        <SpanControl segment={segment} startMs={mark.startMs} value={mark.span} initialMs={mark.durationMs}
          change={span => change(m => setMarkSpan(m, span), true)} />
        {!mark.span && <label className="annotation-check"><input type="checkbox" checked={mark.durationMs === undefined} onChange={e => change(m => {
          if (e.target.checked) { delete m.durationMs; delete m.startMs; }
          else { m.startMs = 0; m.durationMs = segment.durationMs; }
        }, true)} />{tr('marker.fullMove')}</label>}
        {(mark.span || mark.durationMs !== undefined) && !(mark.span?.mode === 'time' && mark.span.timelineStartMs !== undefined) && <label>{tr('timing.startMs')}<NumberField label={tr('marker.start')} value={mark.startMs || 0}
          min={0} max={60000 - (mark.durationMs || 1)} step={10} change={v => change(m => { m.startMs = v; }, true)} /></label>}
        {!mark.span && mark.durationMs !== undefined && <label>{tr('timing.durationMs')}<NumberField label={tr('marker.duration')} value={mark.durationMs}
          min={1} max={60000 - (mark.startMs || 0)} step={10} change={v => change(m => { m.durationMs = v; }, true)} /></label>}
      </fieldset>
    </>}
  </>;
}
