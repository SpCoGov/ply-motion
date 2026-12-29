import { effectEnabled } from './lib/effect-switches.ts';
import { readLibrary } from './lib/animation-presets.ts';
import { tr, locale, stripRecoverySuffix, subscribeLocale } from './lib/i18n.ts';
import type { ScheduledAudio } from './lib/audio-stretch.ts';
import { startMix, stopMix, setMixMutes } from './lib/audio-monitor.ts';
import { audioItems, audioLocked, removeAudio } from './lib/audio-edit.ts';
import type { Game, Move, AnalyzedMove, Review, Project, Edits, Clip, AnimationPlan, Scene, NagId, StatusKind, Outcome } from './lib/types.ts';
import { displayNag, nagInfo } from './lib/nags.ts';
import type { Engine } from './lib/engine.ts';
import { parsePgn, SAMPLE_PGN, outcomeLabel, outcomeMarkers } from './lib/game.ts';
import { readyEngine, stopEngine, engineSnapshot, subscribeEngine, currentEngineProfile, setEngineAnalyzing, setEngineDepth } from './lib/engine-manager.ts';
import { reviewGame, CLASSES, winPct, formatEval, EXPECTED_SCORE_MODEL } from './lib/review.ts';
import { pieceSource, renderBoard } from './lib/board.ts';
import { statusGlyph } from './lib/glyphs.ts';
import { analysisAction, setButtonContent, setPlayButton } from './editor/ui/dom-button';
import { attachMoveEvaluation, dismissMoveEvaluation, KEY_MOVE_NAGS, nagBadge } from './editor/move-evaluation';
import { audioCommands, type Command } from './lib/shortcuts.ts';
import { openShortcuts, shortcutCommand, toggleSnap } from './editor/shortcut-store';
import { createSequenceScene, staticSpans } from './lib/animation.ts';
import { staticAnnotations, spanningAnnotations, type PaintSampler } from './lib/annotation-paint.ts';
import { timeMap, locateTime, adjacentFrame, previewFrameTime, createPlayback } from './lib/playback.ts';
import { exportVideo, videoSchedule, type VideoExportMetrics } from './lib/video.ts';
import { launchPremiere, premierePicker, waitForPremiere, type Launch } from './editor/premiere-connection';
import { premiereTimeline } from './lib/premiere.ts';
import { exportSpan, markPoint, workBounds, type WorkPoint } from './lib/work-area.ts';
import { exportDurationError, videoSettings } from './lib/video-settings.ts';
import { createVideoPreview } from './editor/video-preview.ts';
import { createAutosave } from './editor/autosave.ts';
import { updateCameraFrame } from './editor/camera-frame.ts';
import { createProject, parseProject, serializeProject, projectPlans, projectSounds, mutedAudioTracks, projectTimeMap, regenerateProject } from './lib/project.ts';
import { soundBuffers, scheduleSounds, type SoundBuffers } from './lib/audio.ts';
import { annotationTrack } from './lib/annotation-track.ts';
import { reconcileLayers } from './lib/layers.ts';
import { checkProjectMedia } from './lib/assets.ts';
import { editedProject, applyEdit, validateTrackChanges, applyVisuals, createHistory, editable, removable, copyable, properties, sampleTrack, trackState, clipTrack } from './lib/editing.ts';
import { objectProperties, type PropertySource } from './lib/object-properties.ts';
import { validateMcpRequest, type McpPermissions } from './lib/mcp.ts';
import { same } from './lib/value.ts';

type AppElements = {
  eventName: HTMLElement;
  board: HTMLElement;
  flip: HTMLButtonElement;
  first: HTMLButtonElement;
  prev: HTMLButtonElement;
  framePrev: HTMLButtonElement;
  play: HTMLButtonElement;
  frameNext: HTMLButtonElement;
  next: HTMLButtonElement;
  last: HTMLButtonElement;
  replayMove: HTMLButtonElement;
  gameResult: HTMLElement;
  topPlayer: HTMLElement;
  topSide: HTMLElement;
  topAccuracy: HTMLElement;
  bottomPlayer: HTMLElement;
  bottomSide: HTMLElement;
  bottomAccuracy: HTMLElement;
  evalFill: HTMLElement;
  evalText: HTMLElement;
  positionCount: HTMLElement;
  reviewStats: HTMLElement;
  reviewStatsBody: HTMLElement;
  depth: HTMLSelectElement;
  analyze: HTMLButtonElement;
  engineStatus: HTMLElement;
  progressText: HTMLElement;
  progress: HTMLProgressElement;
  moves: HTMLElement;
  opening: HTMLElement;
  nagSource: HTMLElement;
  message: HTMLElement;
  importDialog: HTMLDialogElement;
  importForm: HTMLFormElement;
  closeImport: HTMLButtonElement;
  pgn: HTMLTextAreaElement;
  importError: HTMLElement;
  fileButton: HTMLButtonElement;
  sampleButton: HTMLButtonElement;
  pgnFile: HTMLInputElement;
  unsavedDialog: HTMLDialogElement;
  archiveDialog: HTMLDialogElement;
  videoDialog: HTMLDialogElement;
  videoForm: HTMLFormElement;
  closeVideo: HTMLButtonElement;
  videoFields: HTMLFieldSetElement;
  videoRange: HTMLSelectElement;
  videoPreview: HTMLElement;
  videoPreset: HTMLSelectElement;
  videoWidth: HTMLInputElement;
  videoHeight: HTMLInputElement;
  videoFps: HTMLSelectElement;
  videoPlaybackRate: HTMLSelectElement;
  videoCrf: HTMLInputElement;
  videoBitrate: HTMLInputElement;
  videoSound: HTMLInputElement;
  nativeDetail: HTMLSelectElement;
  sendPremiere: HTMLButtonElement;
  stopPremiere: HTMLButtonElement;
  copyNativePath: HTMLButtonElement;
  videoShowNames: HTMLInputElement;
  videoShowMove: HTMLInputElement;
  videoShowEvaluation: HTMLInputElement;
  videoEstimate: HTMLElement;
  videoProgress: HTMLProgressElement;
  videoMetrics: HTMLElement;
  videoSpeed: HTMLElement;
  videoEta: HTMLElement;
  videoStatus: HTMLElement;
  cancelVideo: HTMLButtonElement;
  startVideo: HTMLButtonElement;
};
let detachedRoots: HTMLElement[] = [];
function $<K extends keyof AppElements>(id: K): AppElements[K];
function $<T extends HTMLElement = HTMLElement>(id: string): T;
function $(id: string): HTMLElement {
  const element = document.getElementById(id) || detachedRoots.map(root => root.querySelector<HTMLElement>(`[id="${id}"]`)).find(Boolean);
  if (!element) throw new Error(tr('app.missingElement', { id }));
  return element;
}
type AnalysisJob = { engine: Engine | null; signal: { cancelled: boolean }; done: Promise<void>; game: Game; progress?: { done: number; total: number } };
type AppState = { game: Game; project: Project; review: Review | null; ply: number; flip: boolean; sound: boolean; playing: boolean; motion: { index: number; scene: Scene } | null; job: AnalysisJob | null; chesscom: boolean; dirty: boolean; projectPath: string | null; projectName: string; fileBusy: boolean; timeMs: number; selectedObjectId: string | null; selectedClipId: string | null; selectedClipIds: string[]; selectedBeatTimes: number[]; selectedProperty: string | null; selectedKeyTime: number | null; autoKey: boolean; follow: boolean };
function newAnimationProject(game: Game, chesscom: boolean) {
  try {
    const { defaults, effectDefaults } = readLibrary();
    return createProject(game, { chesscom, animationDefaults: defaults, effectDefaults });
  }
  catch (error) {
    // Invalid local preferences must never prevent launching or opening a PGN.
    const project = createProject(game, { chesscom });
    setTimeout(() => message(tr('motion.skippedDefaults', { reason: String(error) })), 0);
    return project;
  }
}
const initialGame = parsePgn(SAMPLE_PGN);
const state: AppState = { game: initialGame, review: null, ply: 0, flip: false, sound: true, playing: false, motion: null, job: null, chesscom: false,
  project: newAnimationProject(initialGame, false), dirty: false, projectPath: null, projectName: tr('project.untitled'), fileBusy: false, timeMs: 0, selectedObjectId: null, selectedClipId: null, selectedClipIds: [], selectedBeatTimes: [], selectedProperty: null, selectedKeyTime: null, autoKey: false, follow: true };
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
// During a move jump, the requested ply can differ from the last segment that started.
let navigation: { index: number; local?: number; carried?: boolean } | null = null;
let replayIndex: number | null = null;
let loopPlayback = false;
let staticPaints: PaintSampler[] = [];
let displayedNags: Record<string, NagId | null> = {};
let toastTimer: ReturnType<typeof setTimeout> | undefined, audioContext: AudioContext | undefined, videoJob: AbortController | null = null, playback: ReturnType<typeof createPlayback>, map = timeMap([]), plans: AnimationPlan[] = [], staticKey: string | null = null;
let videoPreview: ReturnType<typeof createVideoPreview> | undefined;
let evalFrame = 0, displayedCp: number | null = null, evalTarget: string | null = null;
let soundEpoch = 0, pendingPlay = false;
let playbackNow = () => performance.now();
const history = createHistory();
const autosave = createAutosave(message);
let editBase: Project | null = null, savedProject: Project | null = null;
const hasChanges = () => !same(state.project, savedProject);
const sounding = new Set<ScheduledAudio>();
let buffers: SoundBuffers | null = null;
const rows = (): (Move & Partial<AnalyzedMove>)[] => state.review?.moves || state.game.moves;
const current = () => rows()[state.ply - 1];
let selectedMoves: ReadonlySet<string> = new Set();
let moveAnchor: number | undefined;
export function selectMoveRange(index: number, event: Pick<MouseEvent,'ctrlKey'|'metaKey'|'shiftKey'>) {
  const moves = state.project.segments;
  if (!moves[index] || state.fileBusy || editBase) return;
  const additive = event.ctrlKey || event.metaKey;
  const next = additive ? new Set(selectedMoves) : new Set<string>();
  if (event.shiftKey) {
    const from = moveAnchor ?? Math.max(0,state.ply-1);
    for (let i=Math.min(from,index); i<=Math.max(from,index); i++) next.add(moves[i].id);
    moveAnchor = from;
  } else {
    const id = moves[index].id;
    if (!additive || !next.delete(id)) next.add(id);
    moveAnchor = index;
  }
  resetSelection();
  selectedMoves = next;
  if (next.size) inspection = { kind: 'moves' };
  if (next.size === 1) state.selectedObjectId = moves.find(m => next.has(m.id))!.objectId;
  decorateSelection();
  refreshMoveSelection();
  revealProperties();
}
function refreshMoveSelection() {
  for (const button of $('moves').querySelectorAll<HTMLButtonElement>('.move-button')) {
    const segment = state.project.segments[Number(button.dataset.ply)-1];
    button.setAttribute('aria-pressed', String(!!segment && selectedMoves.has(segment.id)));
  }
  notifyEditor();
}
const editorListeners = new Set<(snapshot: ReturnType<typeof editorSnapshot>) => void>();
let selectedPropertySource: PropertySource = null;
// A move, an annotation and a piece can refer to the same chess object.
// Keep the user's explicit selection independent of the current playback frame.
type Inspection = { kind: 'camera' | 'annotations' | 'moves' } |
  { kind: 'shakes' | 'music' | 'layers' | 'objects'; ids: string[] };
let inspection: Inspection | null = null;
function revealProperties() { window.dispatchEvent(new Event('plymotion-inspector')); }
function resetSelection() {
  state.selectedBeatTimes = [];
  setClipSelection([]);
}
function presentSelection() {
  decorateSelection();
  notifyEditor();
  revealProperties();
}
function toggleId(ids: string[], id: string) {
  return ids.includes(id) ? ids.filter(key => key !== id) : [...ids, id];
}
export function selectCamera() {
  resetSelection();
  inspection = { kind: 'camera' };
  presentSelection();
}
export function selectShake(id: string, additive = false) {
  const ids = additive && inspection?.kind === 'shakes' ? toggleId(inspection.ids, id) : [id];
  resetSelection();
  inspection = ids.length ? { kind: 'shakes', ids } : null;
  presentSelection();
}
export function selectAudioItem(id: string, sound: boolean, additive: boolean) {
  const music = additive && inspection?.kind === 'music' ? inspection.ids : [];
  const clips = additive ? state.selectedClipIds : [];
  const ids = sound ? music : toggleId(music, id);
  state.selectedBeatTimes = [];
  setClipSelection(timelineClips(sound ? toggleId(clips, id) : clips), id);
  if (ids.length) inspection = { kind: 'music', ids };
  presentSelection();
}
export function showAnnotations() {
  if (!state.project.segments.length) return;
  const move = inspection?.kind === 'moves' && selectedMoves.size === 1
    ? state.project.segments.find(s => selectedMoves.has(s.id))
    : state.project.segments[Math.max(0, editorSnapshot().annotationPly - 1)];
  if (!move) return;
  if (inspection?.kind === 'moves') return openAnnotations(move.id, { fromTrack: true });
  if (inspection?.kind !== 'annotations') {
    if (state.selectedClipIds.length !== 1 || !timelineClips(state.selectedClipIds).some(c => c.moveId === move.id)) resetSelection();
    annotationRequest = { moveId: move.id };
    inspection = { kind: 'annotations' };
  }
  presentSelection();
}
type AnnotationTarget = { section?: 'move' | 'paths' | 'marks'; itemId?: string; at?: number; fromTrack?: boolean };
export type OverlayRequest = { id: string; source: 'timeline' | 'preview' | 'insert' | 'transform' };
let overlayRequest: OverlayRequest | null = null;
let annotationRequest: (AnnotationTarget & { moveId: string }) | null = null;
export const getCurrentProject = () => state.project;
let mcpProject = state.project, mcpRevision = 0;
function currentMcpRevision() {
  if (mcpProject !== state.project) { mcpProject = state.project; mcpRevision++; }
  return mcpRevision;
}
export const editorSnapshot = () => {
  const propertyTarget = objectProperties(state.project, state.selectedObjectId, selectedPropertySource, state.selectedClipId, state.timeMs, state.selectedKeyTime);
  // A badge can enter before its move or exit several moves later. Scrubbing
  // the selected animation must keep its controls on the authoring move.
  const clip = propertyTarget?.clip;
  const badgePly = !state.playing && clip && (clip.effect === 'nag' || clip.effect === 'nag-exit')
    ? state.project.segments.find(s => s.id === clip.moveId)?.ply : undefined;
  return {
    moves: state.game ? rows() : [], move: state.game ? current() : null,
    inspection, propertyTarget, annotationRequest, overlayRequest, annotationPly: badgePly ?? (navigation?.carried ? navigation.index + 1 : state.ply),
    ply: state.ply, flip: state.flip, chesscom: state.chesscom, game: state.game, project: state.project && editedProject(state.project),
    plan: state.project && state.ply ? projectPlans(state.project)[state.ply - 1] : null,
    timeMs: state.timeMs, durationMs: map.duration, playing: !!state.playing, loopPlayback, selectedObjectId: state.selectedObjectId, selectedClipId: state.selectedClipId, follow: state.follow,
    selectedMoves, selectedClipIds: state.selectedClipIds, selectedBeatTimes: state.selectedBeatTimes, selectedProperty: state.selectedProperty, selectedKeyTime: state.selectedKeyTime,
    autoKey: state.autoKey, canUndo: history.canUndo, canRedo: history.canRedo, editing: !!editBase,
    dirty: state.dirty, projectName: state.projectName, projectPath: state.projectPath, fileBusy: state.fileBusy,
  };
};
export function subscribeEditor(listener: (snapshot: ReturnType<typeof editorSnapshot>) => void) { editorListeners.add(listener); return () => editorListeners.delete(listener); }
function notifyEditor() {
  if (!editBase && !state.fileBusy) autosave.observe(state);
  currentMcpRevision();
  const snapshot = editorSnapshot();
  for (const listener of editorListeners) listener(snapshot);
}
function updateProject(project: Project) { history.push(state.project, project); state.project = project; state.dirty = hasChanges(); notifyEditor(); }
export function beginEdit() { if (!editBase) { stopPlaying(); editBase = state.project; notifyEditor(); } }
// Each drag computes an absolute change relative to editBase. Only the last
// pointer position in a frame is needed. Save and pointer-up must flush it.
let pendingDrag: { frame: number; apply: () => void } | undefined;
export function scheduleDrag(apply: () => void) {
  if (!editBase) return;
  if (pendingDrag) pendingDrag.apply = apply;
  else pendingDrag = { apply, frame: requestAnimationFrame(() => flushDrag()) };
}
function flushDrag(cancel = false) {
  const update = pendingDrag;
  if (!update) return;
  pendingDrag = undefined;
  cancelAnimationFrame(update.frame);
  if (!cancel && editBase) update.apply();
}
export function finishEdit(cancel = false) {
  flushDrag(cancel);
  if (!editBase) return;
  const before = editBase; editBase = null;
  if (cancel || same(before.edits, state.project.edits)) state.project = before;
  else history.push(before, state.project);
  state.dirty = hasChanges();
  if (cancel) rebuildPreview();
  else notifyEditor();
}
function rebuildPreview() {
  if (inspection && 'ids' in inspection) {
    const { kind, ids } = inspection, e = state.project.edits;
    const valid = new Set(kind === 'shakes' ? e.camera?.shakes.map(s => s.id) :
      kind === 'music' ? [...(e.music ? ['main'] : []), ...e.audioClips?.map(c => 'media:' + c.id) || []] :
      kind === 'layers' ? annotationTrack(state.project, projectTimeMap(state.project)).bars.map(b => b.key) : state.project.objects.map(o => o.id));
    const remaining = ids.filter(id => valid.has(id));
    if (ids.length !== remaining.length) inspection = remaining.length ? { kind, ids: remaining } : kind === 'shakes' ? { kind: 'camera' } : null;
  }
  if (overlayRequest && !state.project.edits.overlays?.some(o => o.id === overlayRequest?.id)) overlayRequest = null;
  if (!same(displayedNags, manualNags())) { renderMoves(); renderNagSource(); }
  const beats = new Set(state.project.edits.beats);
  state.selectedBeatTimes = state.selectedBeatTimes.filter(time => beats.has(time));
  if (state.selectedClipIds.length) {
    const remaining = timelineClips(state.selectedClipIds);
    if (remaining.length !== state.selectedClipIds.length) setClipSelection(remaining);
  }
  const time = state.timeMs;
  configurePlayback();
  // A removed path or undo can shorten the move being edited.
  if (navigation?.local !== undefined && plans[navigation.index]) viewAnnotation(state.project.segments[navigation.index].id, navigation.local);
  else playback.seek(time);
}
export function editProject(change: (edits: Edits) => void, fromStart = false) {
  const own = !editBase; if (own) beginEdit();
  const source = fromStart ? editBase : state.project;
  try {
    state.project = applyEdit(source!, change);
    state.dirty = true;
    rebuildPreview();
    if (own) finishEdit();
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); if (own) finishEdit(true); message(error.message); return error.message; }
}
export function regenerateAnimation(moveId?: string) {
  finishEdit(); stopPlaying();
  try {
    const project = regenerateProject(state.project, { moveId });
    updateProject(project); rebuildPreview();
    const pending = project.edits.pending?.length || 0;
    message(pending ? tr('animation.regeneratedPending', { count: pending }) : tr('animation.regenerated'));
  } catch (error) { message(error instanceof Error ? error.message : String(error)); }
}

export function addBeatAtPlayhead() { return addBeat(playback.currentTime); }
export function addBeat(time: number) {
  if (state.fileBusy || editBase) return;
  const beats = state.project.edits.beats || [];
  if (beats.some(t => Math.abs(t - time) < .0001)) return;
  try {
    const project = applyEdit(state.project, e => { e.beats = [...beats, time].sort((a, b) => a - b); });
    // Marking a beat does not change animation timing or restart playing audio.
    updateProject(project);
  } catch (error) { const text = error instanceof Error ? error.message : String(error); message(text); return text; }
}

export function clearBeats() {
  if (trackState(state.project, 'beats').locked || !state.project.edits.beats?.length) return;
  return editProject(edits => { edits.beats = []; });
}

export function jumpBeat(direction: -1 | 1) {
  const beats = state.project.edits.beats || [], now = playback.currentTime;
  const next = beats.findIndex(t => t >= now - .0001);
  const time = direction > 0 ? beats.find(t => t > now + .0001) : beats[(next < 0 ? beats.length : next) - 1];
  if (time === undefined || time > map.duration) return message(direction > 0 ? tr('beat.noNext') : tr('beat.noPrevious'));
  seekTime(time); selectBeat(time);
}

export function auditionBeat() {
  const beats = state.project.edits.beats || [], now = playback.currentTime;
  if (!beats.length) return message(tr('beat.addFirst'));
  const time = beats.reduce((best, t) => Math.abs(t - now) < Math.abs(best - now) ? t : best);
  if (time > map.duration) return message(tr('beat.outOfRange'));
  seekTime(Math.max(0, time - 300));
  selectBeat(time);
  void startPlaying(Math.min(map.duration, time + 350), null, () => seekTime(time));
}

function removeCurrentBeat() {
  const now = playback.currentTime;
  const index = state.project.edits.beats?.findIndex(t => Math.abs(t - now) < .0001) ?? -1;
  if (index < 0) return message(tr('beat.emptyAtPlayhead'));
  editProject(edits => { edits.beats!.splice(index, 1); });
}

function removeCopies(edits: Edits, ids: Set<string>) {
  if (!ids.size) return;
  edits.copies = edits.copies.filter(copy => !ids.has(copy.id));
  for (const id of ids) {
    delete edits.clips[id];
    if (edits.audio) delete edits.audio[id];
  }
  if (edits.audio && !Object.keys(edits.audio).length) delete edits.audio;
}
export function clearDirectorOverride(kind: 'clips' | 'objects' | 'segments' | 'copies' | 'pending', id: string) {
  editProject(edits => {
    if (kind === 'pending') {
      delete edits.clips[id];
      removeCopies(edits, new Set(edits.copies.filter(c => c.sourceId === id).map(c => c.id)));
    } else if (kind === 'copies') {
      removeCopies(edits, new Set([id]));
    } else delete edits[kind][id];
    if (kind === 'clips' && edits.audio) delete edits.audio[id];
    if (edits.pending) {
      edits.pending = edits.pending.filter(c => edits.clips[c.id] || edits.copies.some(copy => copy.sourceId === c.id));
      if (!edits.pending.length) delete edits.pending;
    }
  });
}
export function undoEdit(redo = false) {
  if (editBase) { finishEdit(true); return; }
  const project = redo ? history.redo(state.project) : history.undo(state.project);
  if (project === state.project) return;
  state.project = project; state.dirty = hasChanges();
  state.review = project.analysis?.review || null; state.flip = project.output.flip;
  syncOutput(); renderMoves(); syncAnalyzeButton(); renderReviewStatus(); syncEngineControls();
  rebuildPreview();
}
export function setAutoKey(value: boolean) { state.autoKey = value; state.selectedKeyTime = null; notifyEditor(); }
export function selectKey(property: string, time: number | null) {
  state.selectedBeatTimes = [];
  state.selectedProperty = ['x', 'y'].includes(property) ? 'position' : property; state.selectedKeyTime = time;
  if (selectedPropertySource === 'moves' && time !== null) {
    const target = objectProperties(state.project, state.selectedObjectId, 'moves', null, time, time);
    if (target?.clip) { state.selectedClipId = target.clip.id; state.selectedClipIds = [target.clip.id]; }
  }
  notifyEditor();
}
export function editVisual(target: string | string[], property: string, value: number) {
  const p = properties[property]; if (!p || !Number.isFinite(value)) return;
  value = Math.max(p.min, Math.min(p.max, value));
  const position = ['x', 'y'].includes(property), selection = position ? 'position' : property;
  const selected = state.selectedProperty === property || state.selectedProperty === selection;
  const ids = Array.isArray(target) ? target : [target];
  editProject(edits => {
    for (const id of ids) {
      const o = edits.objects[id] ||= { visual: {}, tracks: {} };
      if (selected && state.selectedKeyTime !== null || state.autoKey || ids.length > 1 && o.tracks?.[property]?.length) {
        const time = !state.autoKey && selected && state.selectedKeyTime !== null ? state.selectedKeyTime : state.timeMs;
        if (position) for (const axis of ['x', 'y']) {
          const frames = (o.tracks ||= {})[axis] ||= [];
          if (!frames.some(k => Math.abs(k.time - time) < .0001)) frames.push({ time, value: sampleTrack(frames, time, o.visual?.[axis] ?? editedProject(state.project).objects.find(object => object.id === id)!.visual[axis]), easing: 'linear' });
          frames.sort((a, b) => a.time - b.time);
        }
        const frames = (o.tracks ||= {})[property] ||= [], existing = frames.find(k => Math.abs(k.time - time) < .0001);
        if (existing) existing.value = value; else frames.push({ time, value, easing: 'linear' });
        frames.sort((a, b) => a.time - b.time);
        if (ids.length === 1) { state.selectedProperty = selection; state.selectedKeyTime = time; }
      } else (o.visual ||= {})[property] = value;
    }
  });
}
export function deleteTimelineSelection() {
  if (inspection?.kind === 'shakes') {
    if (trackState(state.project, 'camera').locked) return;
    const ids = new Set(inspection.ids);
    return editProject(e => { if (e.camera) e.camera.shakes = e.camera.shakes.filter(s => !ids.has(s.id)); });
  }
  const clips = timelineClips(state.selectedClipIds).filter(c =>
    !trackState(state.project, clipTrack(state.project, c)).locked && (removable(c.effect) || c.copied));
  const beats = new Set(trackState(state.project, 'beats').locked ? [] : state.selectedBeatTimes);
  const musicIds = inspection?.kind === 'music' ? inspection.ids : [];
  const music = musicIds.length ? audioItems(state.project).filter(c => musicIds.includes(c.id) && !audioLocked(state.project, c.track)) : [];
  if (!clips.length && !beats.size && !music.length) return;
  return editProject(edits => {
    for (const c of music) removeAudio(edits, c, [], false, state.project);
    removeCopies(edits, new Set(clips.filter(c => c.copied).map(c => c.id)));
    for (const clip of clips) if (!clip.copied) edits.clips[clip.id] = { ...edits.clips[clip.id], hidden: true };
    if (beats.size) edits.beats = (edits.beats || []).filter(time => !beats.has(time));
  });
}
export function copyClips() {
  const sources = timelineClips(state.selectedClipIds).filter(c => editable(c, state.project) && copyable(c.effect));
  if (!sources.length) return;
  const ids: string[] = [];
  let preferred: string | null = null;
  const error = editProject(edits => {
    for (const clip of sources) {
      const id = `copy:${crypto.randomUUID()}`;
      ids.push(id);
      if (clip.id === state.selectedClipId) preferred = id;
      edits.copies.push({ id, sourceId: clip.sourceId || clip.id, startMs: clip.startMs + clip.durationMs, durationMs: clip.durationMs });
      if (edits.audio?.[clip.id]) edits.audio[id] = { ...edits.audio[clip.id] };
      if (clip.easing) edits.clips[id] = { easing: clip.easing };
      if (clip.motions) edits.clips[id] = { ...edits.clips[id], motions: structuredClone(clip.motions) };
    }
  });
  if (!error) selectTimelineItems(ids, [], preferred ?? ids[0]);
}
export function selectMove(ply: number) { stopPlaying(); return navigate(ply); }
// Layout and visibility refreshes must not interrupt the shared transport or audio.
export function refreshPreview() { cancelMotion(); if (state.game) samplePosition(state.timeMs, true); }
export function seekTime(time: number) { navigation = null; stopSounds(); playback?.seek(time); }
export function stepFrame(direction: number) { seekTime(adjacentFrame(state.timeMs, direction, state.project.output.fps)); }
export function stepPreviewFrame(direction: number) {
  const { fps, speed } = state.project.output;
  const shown = previewFrameTime(state.timeMs / speed, fps, map.duration / speed);
  seekTime(adjacentFrame(shown, direction, fps) * speed);
}
export function setFollow(value: boolean) { state.follow = value; notifyEditor(); }
export function selectObject(id: string, clipId: string | null = null, additive = false) {
  if (clipId) {
    const ids = additive ? state.selectedClipIds : [];
    const removing = ids.includes(clipId);
    selectTimelineItems(removing ? ids.filter(key => key !== clipId) : [...ids, clipId],
      additive ? state.selectedBeatTimes : [], removing ? state.selectedClipId : clipId);
    return;
  }
  const current = inspection?.kind === 'objects' ? inspection.ids : state.selectedObjectId ? [state.selectedObjectId] : [];
  const ids = state.project.objects.some(o => o.id === id) ? additive ? toggleId(current, id) : [id] : [];
  resetSelection();
  if (ids.length > 1) inspection = { kind: 'objects', ids };
  state.selectedObjectId = ids.at(-1) ?? null;
  presentSelection();
}
function timelineClips(ids: string[]) {
  const wanted = new Set(ids);
  return editedProject(state.project).clips.filter(c => wanted.has(c.id) && !c.hidden);
}
function setClipSelection(clips: Clip[], preferred = state.selectedClipId) {
  inspection = null;
  annotationRequest = null;
  if (selectedMoves.size) {
    selectedMoves = new Set();
    for (const button of $('moves').querySelectorAll('.move-button[aria-pressed=true]')) button.setAttribute('aria-pressed', 'false');
  }
  overlayRequest = null;
  const active = clips.find(c => c.id === preferred) || clips.at(-1);
  state.selectedClipIds = clips.map(c => c.id); state.selectedClipId = active?.id || null;
  state.selectedObjectId = active?.objectId || null;
  state.selectedProperty = null; state.selectedKeyTime = null; selectedPropertySource = active ? { clipId: active.id } : null;
}
export function selectTimelineItems(ids: string[], beatTimes: number[] = [], preferred = state.selectedClipId) {
  const beats = new Set(beatTimes); state.selectedBeatTimes = (state.project.edits.beats || []).filter(time => beats.has(time));
  setClipSelection(timelineClips(ids), preferred);
  decorateSelection(); notifyEditor();
  if (ids.length || beatTimes.length) revealProperties();
}
export function selectBeat(time: number, additive = false) {
  const beats = additive ? state.selectedBeatTimes.includes(time) ? state.selectedBeatTimes.filter(t => t !== time) : [...state.selectedBeatTimes, time] : [time];
  selectTimelineItems(additive ? state.selectedClipIds : [], beats);
}
export function selectPropertySource(source: PropertySource) {
  state.selectedBeatTimes = [];
  selectedPropertySource = source; state.selectedProperty = null; state.selectedKeyTime = null;
  if (source && typeof source === 'object') {
    const clip = timelineClips([source.clipId])[0];
    if (clip) {
      state.selectedObjectId = clip.objectId;
      state.selectedClipId = clip.id; state.selectedClipIds = [clip.id];
      decorateSelection();
    }
  }
  notifyEditor();
}
const boardItems = '[data-object-id],[data-motion-object-id],[data-nag-ply]';
function decorateSelection() {
  for (const el of $('board').querySelectorAll<HTMLElement>(boardItems)) {
    const id = el.dataset.motionObjectId || el.dataset.objectId;
    const selected = String(inspection?.kind === 'objects' ? !!id && inspection.ids.includes(id) : id === state.selectedObjectId), tab = el.style.visibility === 'hidden' ? -1 : 0;
    if (el.dataset.selected !== selected) el.dataset.selected = selected;
    if (el.style.pointerEvents !== 'auto') el.style.pointerEvents = 'auto';
    if (el.tabIndex !== tab) el.tabIndex = tab;
    if (el.getAttribute('role') !== 'button') el.setAttribute('role', 'button');
    const label = el.dataset.nagPly ? tr('annotation.editMoveNag', { ply: el.dataset.nagPly }) : tr('board.selectPiece', { id });
    if (el.getAttribute('aria-label') !== label) el.setAttribute('aria-label', label);
  }
}
export function message(text: string) {
  const toast = $('message');
  toast.textContent = text.replace(/(?<!\.)[。.]$/, '');
  toast.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.hidden = true, 5000);
}
async function startPlaying(until: number, onlyMove: number | null = null, completed?: () => void, loopStart?: number) {
  const epoch = soundEpoch, clock = playback;
  pendingPlay = true;
  try {
    if (state.sound) {
      audioContext ||= new AudioContext();
      const [, decoded] = await Promise.all([audioContext.resume(), soundBuffers(state.project)]);
      if (epoch !== soundEpoch || clock !== playback) return;
      buffers = decoded;
    }
  } catch (error) {
    if (epoch === soundEpoch) {
      buffers = null;
      message(tr('audio.initFailed', { error: error instanceof Error ? error.message : '' }));
    }
  }
  if (epoch !== soundEpoch || clock !== playback) return;
  playbackNow = audioContext?.state === 'running' ? () => audioContext!.currentTime * 1000 : () => performance.now();
  pendingPlay = false;
  replayIndex = onlyMove;
  clock.play(until, completed, () => loopPlayback ? loopStart : undefined);
}
// Mute and solo are live mix controls. Switching them must not reset the clock.
export function toggleAudioSwitch(id: string, key: 'muted' | 'solo') {
  if (editBase || state.fileBusy) return;
  const project = applyEdit(state.project, e => {
    const row = ((e.trackStates ||= {})[id] ||= {});
    row[key] = !row[key];
  });
  updateProject(project);
  setMixMutes(mutedAudioTracks(project));
}
function stopSounds() {
  stopMix();
  soundEpoch++; pendingPlay = false;
  for (const source of sounding) { try { source.stop(); } catch { /* Already ended. */ } }
  sounding.clear();
}
function pieceIcon(type: string, color: string) {
  const icon = document.createElement('img');
  icon.className = 'piece-icon'; icon.alt = ''; icon.draggable = false;
  icon.src = pieceSource(type, color);
  return icon;
}
function statusBadge(icon: StatusKind, title: string) {
  const element = document.createElement('span');
  element.className = `status-icon status-${icon}`;
  element.title = title; element.setAttribute('aria-label', title);
  element.innerHTML = statusGlyph(icon);
  return element;
}
function outcomeText(outcome: Outcome) {
  return `${outcomeLabel(outcome)} · ${outcome.result}`;
}
function renderEvaluation(move: Move | null | undefined) {
  const target = `${move?.cpWhite}:${move?.mateWhite}:${move?.san?.endsWith('#')}`;
  if (evalTarget === target) return;
  evalTarget = target;
  cancelAnimationFrame(evalFrame);
  $('evalFill').style.width = (move?.cpWhite == null ? 50 : move.mateWhite != null ? (move.mateWhite > 0 ? 100 : 0) : winPct(move.cpWhite)) + '%';
  const label = $('evalText'), text = formatEval(move);
  label.dataset.target = text;
  const cp = move?.mateWhite == null && !move?.san?.endsWith('#') && Number.isFinite(move?.cpWhite) ? move!.cpWhite! : null;
  if (cp === null || displayedCp === null || reducedMotion.matches) {
    displayedCp = cp; label.textContent = text; return;
  }
  const from = displayedCp, start = performance.now();
  const tick = (now: number) => {
    const t = reducedMotion.matches ? 1 : Math.min(1, (now - start) / 350);
    displayedCp = from + (cp - from) * (1 - (1 - t) ** 3);
    label.textContent = t === 1 ? text : formatEval({ ...move!, cpWhite: displayedCp });
    evalFrame = t < 1 ? requestAnimationFrame(tick) : 0;
  };
  evalFrame = requestAnimationFrame(tick);
}
function renderReviewStats() {
  $('reviewStats').hidden = !state.review;
  $('reviewStatsBody').replaceChildren();
  if (!state.review) return;
  for (const cls of ['brilliant', 'great', 'book', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder', 'forced'] as const) {
    const row = document.createElement('tr'); row.dataset.class = cls; row.style.color = `var(${CLASSES[cls].v})`;
    const name = document.createElement('th'); name.scope = 'row'; name.textContent = CLASSES[cls].label; name.title = nagInfo(cls).detail; row.append(name);
    for (const color of ['w', 'b'] as const) {
      if (color === 'b') { const icon = document.createElement('td'); icon.append(nagBadge(cls)); row.append(icon); }
      const count = document.createElement('td'); count.dataset.side = color; count.textContent = String(state.review.counts[color][cls]); row.append(count);
    }
    $('reviewStatsBody').append(row);
  }
}
function manualNags() {
  const values: Record<string, NagId | null> = {};
  for (const [id, edit] of Object.entries(state.project.edits.annotations || {}))
    if (edit.nag !== undefined) values[id] = displayNag(edit.nag);
  return values;
}
function renderNagSource() {
  const count = Object.keys(manualNags()).length;
  const source = state.review ? state.review.scoreModel === EXPECTED_SCORE_MODEL ? tr('review.engineMarks') : tr('review.outdated') : tr('review.notAnalyzed');
  $('nagSource').textContent = count ? tr('review.manualMarks', { source, count }) : source;
}
function renderMoves() {
  dismissMoveEvaluation();
  displayedNags = manualNags();
  renderReviewStats();
  $('moves').replaceChildren();
  let row: HTMLDivElement; let number: number | undefined;
  rows().forEach((move, index) => {
    if (move.moveNo !== number) {
      number = move.moveNo; row = document.createElement('div'); row.className = 'move-row';
      const label = document.createElement('span'); label.className = 'move-number'; label.textContent = number + '.';
      row.append(label); $('moves').append(row);
      if (move.color === 'b') row.append(document.createElement('span'));
    }
    const button = document.createElement('button');
    button.className = 'move-button'; button.dataset.ply = String(index + 1);
    const segment = state.project.segments[index], original = displayNag(segment.snapshot.cls);
    const manual = displayedNags[segment.id], cls = manual === undefined ? original : manual;
    button.setAttribute('aria-label', `${move.moveNo}${move.color === 'w' ? '. ' + tr('chess.white') : '... ' + tr('chess.black')} ${move.san}${cls ? ' ' + nagInfo(cls).label : ''}`);
    const review = state.review?.moves[index];
    if (review && cls && KEY_MOVE_NAGS.has(cls)) {
      button.append(nagBadge(cls, false));
    } else {
      button.append(pieceIcon(segment.snapshot.pieces[0].type, move.color));
    }
    const san = document.createElement('span'); san.className = 'move-san'; san.textContent = move.san; button.append(san);
    if (manual !== undefined) button.dataset.manualNag = manual || 'none';
    attachMoveEvaluation(button, move, review, original, manual);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-pressed',String(selectedMoves.has(segment.id)));
    button.onclick = event => {
      selectMoveRange(index,event);
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      if ((event.target as Element).closest('.mini-badge')) openAnnotations(segment.id, { section: 'move', fromTrack: true });
      else { stopPlaying(); navigate(index + 1, true); }
    };
    row.append(button);
  });
  const outcome = state.game.outcome;
  if (outcome) {
    const end = document.createElement('button'); end.className = 'move-outcome';
    end.append(statusBadge(outcome.winner ? 'win' : 'draw', outcomeLabel(outcome)), document.createTextNode(outcomeText(outcome)));
    end.onclick = () => { stopPlaying(); navigate(rows().length); };
    $('moves').append(end);
  }
}
function renderPosition() {
  const move = current();
  $('board').setAttribute('aria-label', move ? tr('board.currentMove', { ply: state.ply, san: move.san }) : tr('board.initialPosition'));
  const headers = state.game.headers;
  for (const [where, color] of [['top', 'b'], ['bottom', 'w']]) {
    $(where + 'Player').textContent = headers[color === 'w' ? 'White' : 'Black'] || (color === 'w' ? tr('chess.white') : tr('chess.black'));
    $(where + 'Side').textContent = (color === 'w' ? tr('chess.white') : tr('chess.black')) + (headers[color === 'w' ? 'WhiteElo' : 'BlackElo'] ? ' · ' + headers[color === 'w' ? 'WhiteElo' : 'BlackElo'] : '');
    const avatar = $(where + 'Player').parentElement!.previousElementSibling!;
    if (!avatar.firstElementChild) avatar.append(pieceIcon('p', color));
    const acc = state.review?.[color === 'w' ? 'accWhite' : 'accBlack'];
    $(where + 'Accuracy').replaceChildren(document.createTextNode(acc == null ? '—' : acc.toFixed(1)));
    const small = document.createElement('small'); small.textContent = tr('review.accuracy'); $(where + 'Accuracy').append(small);
  }
  $('positionCount').textContent = `${state.ply} / ${rows().length}`;
  $('prev').disabled = state.ply === 0;
  $('next').disabled = state.ply === rows().length;
  $('moves').querySelectorAll<HTMLButtonElement>('.move-button').forEach(button => {
    const active = Number(button.dataset.ply) === state.ply;
    button.classList.toggle('active', active); button.setAttribute('aria-current', active ? 'step' : 'false');
  });
  const selected = $('moves').querySelector<HTMLElement>('.move-button.active');
  if (selected && state.follow) {
    const top = selected.offsetTop - $('moves').offsetTop;
    if (top < $('moves').scrollTop || top + selected.offsetHeight > $('moves').scrollTop + $('moves').clientHeight) $('moves').scrollTop = top - $('moves').clientHeight / 2;
  }
  renderEvaluation(move);
}
function cancelMotion() {
  staticPaints = [];
  state.motion?.scene.dispose(); state.motion = null; staticKey = null;
  $('board').removeAttribute('aria-busy');
}
function configurePlayback() {
  stopPlaying(); cancelMotion();
  plans = projectPlans(state.project); map = projectTimeMap(state.project);
  let initial = true;
  playback = createPlayback({ duration: map.duration,
    sample(time) { samplePosition(time, initial); initial = false; },
    now: () => playbackNow(),
    onStart: (time, end, speed, anchor) => {
      stopSounds();
      if (!state.sound || !buffers || audioContext?.state !== 'running') return;
      for (const source of scheduleSounds(audioContext, projectSounds(state.project), time, end, buffers, speed, anchor / 1000, startMix(audioContext, mutedAudioTracks(state.project)))) {
        sounding.add(source); source.addEventListener('ended', () => sounding.delete(source), { once: true });
      }
    },
    onState: playing => {
      if (playing) navigation = null;
      else { replayIndex = null; stopSounds(); }
      state.playing = playing; setPlayButton($('play'), playing);
      notifyEditor();
    },
  });
}
function moveStop(index: number, local = plans[index].events.find(e => e.type === 'settle')!.at) {
  return { index, local, time: map.ranges[index].start + local };
}
function samplePosition(time: number, force = false) {
  // During a single-move replay, overlapping moves and the next segment's first
  // frame must not change the move being edited. Keep its last frame on pause.
  if (replayIndex !== null && time === map.ranges[replayIndex].end)
    navigation = { index: replayIndex, local: plans[replayIndex].duration };
  // Keep the exact settled board across redraws, even on a shared segment boundary.
  const stop = navigation && plans[navigation.index] && moveStop(navigation.index, navigation.local);
  if (stop?.time !== time) navigation = null;
  const at = replayIndex !== null ? { index: replayIndex, local: time - map.ranges[replayIndex].start, time }
    : stop?.time === time && !navigation?.carried ? stop : locateTime(map, time);
  const oldPly = state.ply, plan = plans[at.index], segment = state.project.segments[at.index];
  const source = selectedPropertySource;
  if (at.time !== state.timeMs && source && typeof source === 'object') {
    const selected = editedProject(state.project).clips.find(c => c.id === source.clipId);
    const moving = plan?.events.find(e => e.type === 'move' && e.objectId === state.selectedObjectId);
    // Only follow another move from a move clip. An overlapping effect can belong to an earlier ply.
    if (selected?.effect === 'move' && selected.moveId !== segment.id && moving?.clipId && state.selectedClipIds.length === 1 && !state.selectedBeatTimes.length) {
      selectedPropertySource = { clipId: moving.clipId };
      state.selectedClipId = moving.clipId; state.selectedClipIds = [moving.clipId];
      state.selectedProperty = null; state.selectedKeyTime = null;
    }
  }
  state.timeMs = at.time; state.ply = at.time <= map.ranges[0].start ? 0 : at.index + 1;
  $('first').disabled = at.time === 0; $('last').disabled = at.time >= map.duration;
  $('framePrev').disabled = at.time === 0; $('frameNext').disabled = at.time >= map.duration;
  if (force || oldPly !== state.ply) renderPosition();
  // A hidden desktop window still needs its initial board before it can be shown.
  const board = $('board'), visible = board.getClientRects().length && (!state.ply || document.visibilityState !== 'hidden');
  if (!visible) { cancelMotion(); notifyEditor(); return; }
  const reduced = reducedMotion.matches;
  if (!state.ply || reduced) {
    const landedIndex = (navigation?.carried ? undefined : navigation?.index) ?? (state.ply ? plans.reduce((found, p, i) =>
      i <= at.index && map.ranges[i].start + p.events.find(e => e.type === 'land')!.at <= at.time ? i : found, -1) : -1);
    const kingFallen = landedIndex === plans.length - 1 && plan.events.some(e => e.type === 'king-fall' && !e.hidden && at.local >= e.at);
    const key = `${landedIndex}:${state.ply}:${state.flip}:${kingFallen}`;
    if (force || staticKey !== key || state.motion) {
      cancelMotion();
      const landed = plans[landedIndex], move = landed?.move;
      const fen = move?.fenAfter || state.game.startFen;
      renderBoard(board, fen, { flip: state.flip, chesscom: state.chesscom, lastMove: move, project: state.project, kingFallen,
        hlClass: landed?.cls, badge: landed?.cls && !state.project.edits.annotations?.[state.project.segments[landedIndex].id]?.nagSpan && landed.events.some(e => e.type === 'nag' && !e.hidden && !e.copied) ? { square: move.to, cls: landed.cls } : null,
        outcomeBadges: outcomeMarkers(landedIndex === plans.length - 1 ? state.game.outcome : null, fen)
          .filter(m => effectEnabled(state.project,landedIndex+1,m.icon === 'win' ? 'winner' : 'result')) });
      if (landed) {
        const offset = map.ranges[at.index].start - map.ranges[landedIndex].start;
        for (const sample of staticAnnotations(board, state.project, landed)) staticPaints.push(time => sample(time + offset));
      }
      if (state.ply) staticPaints.push(...staticSpans(board, state.project, plan, spanningAnnotations(state.project, plans, map, at.index)));
      const positions = state.project.segments[landedIndex]?.after || state.project.segments[0]?.before || {};
      for (const [sq, id] of Object.entries(positions)) { const pc = board.querySelector<HTMLElement>(`[data-sq="${sq}"] .pc`); if (pc) pc.dataset.objectId = id; }
      staticKey = key;
    }
    for (const sample of staticPaints) sample(at.local);
  } else {
    if (!state.motion || state.motion.index !== at.index || force) {
      cancelMotion();
      state.motion = { index: at.index, scene: createSequenceScene(board, plans, state.project.segments, at.index, { flip: state.flip, chesscom: state.chesscom, project: state.project }) };
    }
    state.motion.scene.seek(Math.max(0, at.local));
  }
  const effective = editedProject(state.project);
  applyVisuals(board, effective, at.time, reduced, false);
  updateCameraFrame(board, effective, at.time, reduced);
  decorateSelection();
  notifyEditor();
}
function navigate(ply: number, keepSelection = false) {
  const target = Math.max(0, Math.min(rows().length, ply));
  if (target === 0 || target === rows().length) seekTime(target ? map.duration : 0);
  else {
    navigation = { index: target - 1 };
    playback.seek(moveStop(navigation.index).time);
  }
  if (target && !keepSelection) selectObject(state.project.segments[target - 1].objectId);
}
export function viewAnnotation(moveId: string, localMs: number) {
  const index = state.project.segments.findIndex(s => s.id === moveId);
  if (index < 0) return;
  stopPlaying();
  const selected = state.selectedClipId && editedProject(state.project).clips.find(c => c.id === state.selectedClipId);
  if (selected && selected.moveId !== moveId && (selected.effect === 'nag' || selected.effect === 'nag-exit')) {
    resetSelection();
    inspection = { kind: 'annotations' };
    state.selectedObjectId = state.project.segments[index].objectId;
  }
  // An annotation may start several moves earlier or later. Show the real position
  // at that time, while keeping the annotation panel on its authoring move.
  const annotations = state.project.edits.annotations?.[moveId];
  const carried = (localMs < 0 || localMs > plans[index].duration) && !!(annotations?.nagSpan || annotations?.marks?.some(m => m.span));
  const limit = carried ? map.duration - map.ranges[index].start : plans[index].duration;
  const first = carried ? .001 - map.ranges[index].start : .001;
  navigation = { index, carried, local: Math.max(first, Math.min(limit, localMs)) };
  playback.seek(moveStop(index, navigation.local).time);
}
export function selectVisualLayers(ids: string[]) {
  resetSelection();
  if (ids.length) inspection = { kind: 'layers', ids };
  presentSelection();
}
export function openOverlay(id: string, source: OverlayRequest['source'] = 'timeline', frameTime?: number) {
  const overlay = state.project.edits.overlays?.find(o => o.id === id);
  if (!overlay || state.fileBusy || editBase) return;
  // pause() normally advances to the current clock. Picking a playing preview
  // should stop on the image that was clicked, even across the window bridge.
  const clickedAt = source === 'preview' || source === 'transform' ? frameTime ?? (state.playing ? state.timeMs : undefined) : undefined;
  stopPlaying();
  state.selectedBeatTimes = [];
  setClipSelection([]);
  overlayRequest = { id, source };
  decorateSelection();
  // Only seek when opening a clip outside its interval. Selecting an item
  // in the rendered frame must keep that exact frame under the pointer.
  if (clickedAt !== undefined) seekTime(clickedAt);
  else if (source === 'timeline' && (state.timeMs < overlay.startMs || state.timeMs >= overlay.startMs + overlay.durationMs))
    seekTime(overlay.startMs + overlay.durationMs / 2);
  else notifyEditor();
  window.dispatchEvent(new Event('plymotion-inspector'));
}
export function clearOverlaySelection() {
  if (!overlayRequest || editBase) return;
  overlayRequest = null;
  notifyEditor();
}
export function openAnnotations(moveId?: string | null, target?: AnnotationTarget) {
  const index = moveId ? state.project.segments.findIndex(s => s.id === moveId) : Math.max(0, state.ply - 1);
  const segment = state.project.segments[index];
  if (!segment) return;
  const selected = editedProject(state.project).clips.find(c => c.id === state.selectedClipId && c.moveId === segment.id);
  if (target?.fromTrack) resetSelection();
  else if (!selected || state.selectedClipIds.length > 1) { resetSelection(); state.selectedObjectId = segment.objectId; }
  inspection = { kind: 'annotations' };
  annotationRequest = { moveId: segment.id, ...target };
  viewAnnotation(segment.id, target?.at ?? moveStop(index).local);
  revealProperties();
}
export function stopPlaying() { playback?.pause(); stopSounds(); }
export function toggleLoop() { loopPlayback = !loopPlayback; notifyEditor(); }
export function changeWorkArea(area?: Edits['workArea']) {
  if (state.fileBusy || editBase || same(area, state.project.edits.workArea)) return;
  editProject(edits => {
    if (area) edits.workArea = area;
    else delete edits.workArea;
  });
}
export function setWorkPoint(point: WorkPoint, time = playback.currentTime) {
  const resume = playback.playing && point === 'inMs' && replayIndex === null;
  changeWorkArea(markPoint(state.project.edits.workArea, point, time));
  if (resume && !playback.playing) togglePlaying();
}
export function clearWorkPoint(point: WorkPoint) {
  const area = { ...state.project.edits.workArea };
  delete area[point];
  changeWorkArea(Object.keys(area).length ? area : undefined);
}
export function playWorkArea(restart = true) {
  const { start, end } = workBounds(state.project.edits.workArea, map.duration);
  if (restart || state.timeMs < start || state.timeMs >= end) seekTime(start);
  void startPlaying(end, null, undefined, start);
}
export function togglePlaying() {
  if (playback?.playing || pendingPlay) { stopPlaying(); return; }
  playWorkArea(false);
}
export function replayMove() { replayMoveAt(Math.max(0, state.ply - 1)); }
export function replayMoveAt(index: number) {
  const range = map.ranges[index];
  if (!range) return;
  seekTime(range.start); void startPlaying(range.end, index);
}
function cancelAnalysis() {
  if (state.job) { state.job.signal.cancelled = true; stopEngine(); }
}
export async function cancelEngineAnalysis() { const job = state.job; cancelAnalysis(); if (job) await job.done; }
function syncAnalyzeButton() {
  const { icon, label } = analysisAction(!!state.job, !!state.review);
  setButtonContent($('analyze'), icon, label);
}
function syncEngineControls() {
  const snapshot = engineSnapshot(), depth = snapshot.settings.depth;
  if (![...$('depth').options].some(o => Number(o.value) === depth)) $('depth').add(new Option(depth ? String(depth) : tr('engine.timeOnly'), String(depth)));
  const timeOnly = $('depth').querySelector('option[value="0"]');
  if (timeOnly) timeOnly.textContent = tr('engine.timeOnly');
  $('depth').value = String(depth);
  $('depth').disabled = snapshot.busy || snapshot.analyzing;
  $('analyze').disabled = snapshot.busy && !state.job;
  if (!state.job) $('engineStatus').textContent = state.review ? tr('review.engineDone', { engine: state.project.analysis!.engine }) : `${currentEngineProfile().name} · ${snapshot.ready ? tr('engine.ready') : tr('engine.idle')}`;
}
function syncOutput() {
  const project = state.project;
  state.sound = project.output.sound;
  for (const key of ['width', 'height', 'fps', 'crf', 'bitrate'] as const) $<HTMLInputElement>('video' + key[0].toUpperCase() + key.slice(1)).value = String(project.output[key]);
  $('videoSound').checked = project.output.sound; $('videoPreset').value = 'custom';
  $('videoPlaybackRate').value = String(project.output.speed);
  $('videoShowNames').checked = project.output.showNames;
  $('videoShowMove').checked = project.output.showMove;
  $('videoShowEvaluation').checked = project.output.showEvaluation;
}
function renderEventName() {
  const { headers } = state.game;
  $('eventName').textContent = state.game === initialGame ? tr('pgn.sampleTitle') :
    headers.Event || tr('chess.matchup', { white: headers.White || tr('chess.white'), black: headers.Black || tr('chess.black') });
}
let recoveryName: string | null = null;
function projectTitle() {
  if (state.projectPath) return state.projectPath.split(/[\\/]/).at(-1)!;
  if (recoveryName !== null) return recoveryName + tr('recovery.copySuffix');
  return state.game === initialGame ? tr('project.sample') : tr('project.untitled');
}
function refreshLanguage() {
  // The language belongs to the workspace. Never reload the project or reset
  // its history, media, selection, analysis job or playback clock here.
  state.projectName = projectTitle();
  $('message').hidden = true;
  const scrollTop = $('moves').scrollTop;
  renderEventName();
  syncAnalyzeButton(); renderReviewStatus(); syncEngineControls();
  if (state.job) renderAnalysisProgress(state.job);
  if (state.playing) setPlayButton($('play'), true);
  renderMoves();
  refreshPreview();
  $('moves').scrollTop = scrollTop;
  if ($('videoDialog').open) {
    renderVideoRange();
    renderVideoStatus();
    if (!$('videoDialog').matches(':modal')) videoEstimate();
  }
}
function loadGame(game: Game, project = newAnimationProject(game, state.chesscom), path: string | null = null, recovered: string | null = null, dirty = true) {
  flushDrag(true);
  cancelAnimationFrame(evalFrame); evalFrame = 0; displayedCp = null; evalTarget = null;
  cancelAnalysis(); stopPlaying(); cancelMotion(); state.job = null; setEngineAnalyzing(false);
  selectedMoves = new Set(); moveAnchor = undefined;
  state.game = game; state.review = project.analysis?.review || null; state.ply = 0; navigation = null;
  void autosave.reset();
  history.clear(); editBase = null; savedProject = dirty ? null : project;
  recoveryName = recovered;
  state.project = project; state.projectPath = path; state.projectName = projectTitle(); state.dirty = dirty;
  state.flip = project.output.flip; state.sound = project.output.sound;
  const source = project.assets.find(a => a.id === 'pieces')!.source;
  state.chesscom = source.kind === 'builtin' && source.id === 'chesscom-neo';
  syncOutput();
  renderEventName();
  $('gameResult').textContent = game.outcome?.result || game.headers.Result || '*';
  syncAnalyzeButton(); renderReviewStatus(); syncEngineControls();
  state.selectedObjectId = null; state.selectedClipId = null; state.selectedClipIds = []; state.selectedBeatTimes = []; state.selectedProperty = null; state.selectedKeyTime = null;
  selectedPropertySource = null; inspection = null; annotationRequest = null; overlayRequest = null;
  configurePlayback(); renderMoves(); playback.seek(0);
}
function renderReviewStatus() {
  const result = state.review;
  renderNagSource();
  if (!result) {
    $('opening').textContent = tr('chess.standard'); $('opening').title = '';
    if (!state.job) { $('progressText').textContent = tr('review.waiting'); $('progress').value = 0; }
    return;
  }
  $('engineStatus').textContent = tr('review.engineDone', { engine: state.project.analysis!.engine });
  $('progressText').textContent = tr('review.markedCount', { count: result.moves.length }); $('progress').value = 1;
  $('opening').textContent = result.opening ? result.opening.join(' · ') : tr('review.unknownOpening');
  $('opening').title = $('opening').textContent;
}
export async function executeMcpTool(name: string, value: unknown, permissions: McpPermissions, isActive: () => boolean) {
  const args = validateMcpRequest(name, value, permissions);
  const checkRequest = () => {
    if (!isActive()) throw new Error(tr('mcp.inactive'));
    if (name === 'get_project') return;
    if (state.fileBusy || editBase || state.job) throw new Error(tr('mcp.editorBusy'));
    if ('revision' in args && args.revision !== currentMcpRevision()) throw new Error(tr('mcp.projectChanged'));
  };
  checkRequest();
  if (name === 'set_pgn') {
    const game = parsePgn(args.pgn as string), project = newAnimationProject(game, state.chesscom);
    if (state.dirty && args.replaceUnsaved !== true) throw new Error(tr('mcp.unsaved'));
    loadGame(game, project);
  } else if (name === 'update_animation') {
    const updates = args.edits as Partial<Edits>;
    const edits = { ...state.project.edits, ...updates };
    if (updates.annotations && edits.visualLayers) {
      // Removing an annotated mark also removes its saved timeline reference.
      // Never mutate the live layout before validation or revision checks.
      edits.visualLayers = structuredClone(edits.visualLayers);
      reconcileLayers(state.project.edits, edits);
    }
    const candidate = parseProject(JSON.stringify({ ...state.project, edits }));
    validateTrackChanges(state.project, candidate);
    await checkProjectMedia(candidate, state.project);
    checkRequest();
    const error = editProject(edits => Object.assign(edits, candidate.edits));
    if (error) throw new Error(error);
  } else if (name === 'seek_timeline') {
    if ((args.timeMs as number) > map.duration) throw new Error(tr('project.timeExceeded'));
    stopPlaying(); seekTime(args.timeMs as number);
  } else if (name === 'undo' || name === 'redo') {
    stopPlaying(); undoEdit(name === 'redo');
  }
  const snapshot = editorSnapshot();
  const result = { revision: currentMcpRevision(), projectName: state.projectName, dirty: state.dirty,
    timeMs: state.timeMs, durationMs: map.duration, canUndo: history.canUndo, canRedo: history.canRedo };
  if (name === 'get_project') {
    const project = JSON.parse(serializeProject(state.project));
    if (args.includeAssetData !== true) for (const asset of project.edits.assets || []) if (asset.source.kind === 'embedded') delete asset.source.data;
    return { ...result, assetDataIncluded: args.includeAssetData === true, project,
      scene: { objects: snapshot.project.objects, clips: snapshot.project.clips, segments: snapshot.project.segments } };
  }
  return result;
}
function renderAnalysisProgress(job: AnalysisJob) {
  $('engineStatus').textContent = job.engine ? tr('review.analyzingWith', { engine: job.engine.name }) : tr('engine.loading');
  const progress = job.progress;
  $('progressText').textContent = progress ? tr('review.positionProgress', { done: progress.done, total: progress.total }) : tr('common.preparing');
  $('progress').value = progress ? progress.done / progress.total : 0;
}
export async function analyze() {
  if (state.job) { cancelAnalysis(); return; }
  if (engineSnapshot().busy) return;
  stopPlaying();
  let finish!: () => void;
  const done = new Promise<void>(resolve => { finish = resolve; });
  const job: AnalysisJob = { engine: null, signal: { cancelled: false }, done, game: state.game };
  state.job = job; syncAnalyzeButton(); $('depth').disabled = true;
  setEngineAnalyzing(true);
  renderAnalysisProgress(job);
  try {
    job.engine = await readyEngine();
    if (state.job !== job || job.signal.cancelled) return;
    const settings = { ...job.engine.settings };
    renderAnalysisProgress(job);
    const result = await reviewGame(job.engine, job.game.moves, job.game.startFen, { ...settings, signal: job.signal,
      onProgress(done, total) {
        if (state.job !== job) return;
        job.progress = { done, total };
        renderAnalysisProgress(job);
      } });
    if (!result || state.job !== job || job.signal.cancelled || state.game !== job.game) return;
    finishEdit(); stopPlaying();
    const project = regenerateProject(state.project, { analysis: { review: result, depth: settings.depth, engine: job.engine.name, settings } });
    state.review = result; updateProject(project);
    renderReviewStatus();
    const time = state.timeMs; configurePlayback(); renderMoves(); playback.seek(time);
    message(project.edits.pending?.length ? tr('review.donePending', { count: project.edits.pending.length }) : tr('review.done'));
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught));
    if (state.job !== job) return;
    const cancelled = error.name === 'AbortError' || job.signal.cancelled;
    $('engineStatus').textContent = cancelled ? tr('review.cancelled') : tr('review.failed');
    $('progressText').textContent = cancelled ? tr('review.canRestart') : tr('common.retry');
    if (!cancelled) message(error.message);
  } finally {
    if (state.job === job) {
      const status = $('engineStatus').textContent;
      state.job = null; setEngineAnalyzing(false);
      $('engineStatus').textContent = status;
      syncAnalyzeButton();
    }
    finish();
  }
}

let savingProject = false;
export async function saveCurrentProject(saveAs = false) {
  if (savingProject) return false;
  finishEdit();
  const project = state.project, previousBusy = state.fileBusy;
  savingProject = true; state.fileBusy = true; notifyEditor();
  try {
    await checkProjectMedia(project, savedProject);
    const content = serializeProject(project);
    const result = await window.__TAURI__.core.invoke<string | { path: string; warning?: string } | null>('save_project', { content, path: saveAs ? null : state.projectPath });
    if (!result) return false;
    const { path, warning } = typeof result === 'string' ? { path: result, warning: undefined } : result;
    state.projectPath = path; state.projectName = projectTitle();
    savedProject = project; state.dirty = hasChanges();
    if (!state.dirty) void autosave.reset();
    const status = state.dirty ? tr('project.snapshotSaved') : tr('project.saved');
    message(status + (warning || ''));
    return !state.dirty;
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(tr('project.saveFailed', { error: error.message || error })); return false; }
  finally { savingProject = false; state.fileBusy = previousBusy; notifyEditor(); }
}
type AssetReport = { files: { file: string; name: string; bytes: number }[]; backup: string | null };
export async function organizeProjectAssets() {
  if (state.fileBusy) return;
  const path = state.projectPath;
  if (!path || state.dirty || editBase) { message(tr('archive.saveFirst')); return; }
  state.fileBusy = true; notifyEditor();
  try {
    const { files } = await window.__TAURI__.core.invoke<AssetReport>('organize_project_assets', { path, confirmed: null });
    if (!files.length) { message(tr('archive.none')); return; }
    const dialog = $('archiveDialog');
    const bytes = files.reduce((n, f) => n + f.bytes, 0);
    $('archiveSummary').textContent = tr('archive.summary', { count: files.length, bytes: bytes.toLocaleString(locale) });
    $('archiveFiles').textContent = files.map(f => `${f.name}  ·  ${f.file}`).join('\n');
    dialog.returnValue = 'cancel'; dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    if (dialog.returnValue !== 'archive') return;
    if (path !== state.projectPath || state.dirty || editBase) { message(tr('archive.projectChanged')); return; }
    const { backup } = await window.__TAURI__.core.invoke<AssetReport>('organize_project_assets', { path, confirmed: files.map(f => f.file) });
    message(backup ? tr('archive.moved', { count: files.length, backup }) : tr('archive.none'));
  } catch (error) { message(tr('archive.failed', { error: error instanceof Error ? error.message : error })); }
  finally { state.fileBusy = false; notifyEditor(); }
}

function sameProjectPath(a: string, b: string) {
  if (a === b) return true;
  // The Windows picker and WebView2 can disagree on drive case and separators.
  const windowsPath = (path: string) => path.replaceAll('/', '\\').replace(/^\\\\\?\\/, '').toLowerCase();
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(a) && windowsPath(a) === windowsPath(b);
}
async function confirmProjectReplacement(openingPath: string | null = null) {
  if (!state.dirty) return true;
  const dialog = $('unsavedDialog');
  dialog.returnValue = 'cancel'; dialog.showModal();
  const choice = await new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
  if (choice !== 'save') return choice === 'discard';
  if (!await saveCurrentProject()) return false;
  // The candidate was read before saving. Keep the new state and undo history
  // if Save (including the first Save As) just overwrote that same file.
  return !openingPath || !state.projectPath || !sameProjectPath(openingPath, state.projectPath);
}

function installCloseHandlers() {
  // Tauri already holds the window open until the editor approves closing.
  let closePending = false;
  const requestClose = async () => {
    if (closePending) return;
    if (state.fileBusy) { message(tr('project.closeBusy')); return; }
    closePending = true;
    try {
      finishEdit();
      // A shortcut can edit the project after the dialog disappears but
      // before its queued close event resolves the confirmation.
      const closingProject = state.project;
      if (!await confirmProjectReplacement()) { closePending = false; return; }
      await autosave.reset();
      if (closingProject !== state.project || editBase) {
        closePending = false;
        notifyEditor();
        message(tr('project.closeChanged'));
        return;
      }
      // Ignore repeated close requests until the native window is gone.
      await window.__TAURI__.core.invoke('close_project_window');
    } catch (error) {
      closePending = false;
      console.error(tr('app.closeFailed'), error);
      notifyEditor();
      message(tr('project.closeFailed'));
    }
  };
  window.addEventListener('plymotion-close', requestClose);
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase(), modifier = event.ctrlKey || event.metaKey;
    if (document.querySelector('.shortcut-dialog:modal')) {
      if (key === 'f5' || modifier && ['w', 'f4', 'r', 's', 'o'].includes(key)) event.preventDefault();
      return;
    }
    if (modifier && (key === 'w' || key === 'f4')) {
      event.preventDefault();
      if (!event.repeat) void requestClose();
    } else if ((key === 'f5' || (modifier && key === 'r')) && (state.dirty || state.fileBusy || editBase || closePending)) {
      // A browser refresh bypasses the native close request entirely.
      event.preventDefault();
    }
  }, true);
}

async function checkProjectAssets(project: Project) {
  await checkProjectMedia(project);
  const source = project.assets.find(a => a.id === 'pieces')!.source;
  if (source.kind !== 'builtin' || source.id !== 'chesscom-neo') return;
  const paths = ['manifest.json', ...['w', 'b'].flatMap(color => ['k', 'q', 'r', 'b', 'n', 'p'].map(piece => `pieces/${color}${piece}.png`))];
  const available = await Promise.all(paths.map(path => fetch(`assets/chesscom/${path}`, { method: 'HEAD' }).then(r => r.ok && !r.headers.get('content-type')?.includes('text/html')).catch(() => false)));
  if (available.includes(false)) throw new Error(tr('project.neoRequired'));
}
export async function restoreProjectSnapshot(id: string, name: string) {
  if (state.fileBusy || editBase) return false;
  state.fileBusy = true; notifyEditor();
  try {
    const content = await window.__TAURI__.core.invoke<string>('read_project_snapshot', { id });
    const project = parseProject(content);
    await checkProjectAssets(project);
    if (!await confirmProjectReplacement()) return false;
    loadGame(parsePgn(project.pgn), project, null, stripRecoverySuffix(name), true);
    if (id.startsWith('draft-')) {
      try { await window.__TAURI__.core.invoke('remove_project_snapshot', { id, archive: true }); }
      catch (error) { message(tr('recovery.archiveFailed', { error })); return true; }
    }
    message(tr('recovery.restored'));
    return true;
  } finally { state.fileBusy = false; notifyEditor(); }
}
async function openProjectContent(content: string, path: string, relocated = 0) {
  const project = parseProject(content); // Validate before offering to discard the current work.
  await checkProjectAssets(project);
  if (!await confirmProjectReplacement(path)) return;
  loadGame(parsePgn(project.pgn), project, path, null, relocated > 0);
  message(relocated ? tr('project.relocated', { count: relocated }) : tr('project.opened'));
}
let dropRequestId = 0;
async function droppedProjectPath(file: File): Promise<string | null> {
  const webview = window.chrome?.webview;
  const post = webview?.postMessageWithAdditionalObjects?.bind(webview);
  if (!post) return null;

  // A missing native handler must not keep the editor busy indefinitely.
  // Ignore late replies once the picker or a subsequent drop has taken over.
  const requestId = ++dropRequestId;
  return new Promise(resolve => {
    function finish(path: string | null) {
      clearTimeout(timeout);
      window.removeEventListener('plymotion-file-drop', receive);
      resolve(path);
    }
    function receive(event: Event) {
      const detail = (event as CustomEvent<{ requestId: number; path?: string }>).detail;
      if (detail?.requestId === requestId) finish(detail.path || null);
    }
    const timeout = window.setTimeout(() => finish(null), 3000);
    window.addEventListener('plymotion-file-drop', receive);
    try { post(JSON.stringify({ type: 'plymotion-file-drop', requestId }), [file]); }
    catch { finish(null); }
  });
}
export async function openCurrentProject(file?: File) {
  if (state.fileBusy) return;
  state.fileBusy = true; notifyEditor();
  try {
    const path = file ? await droppedProjectPath(file) : null;
    if (file && !path) message(tr('project.dropNoPath'));
    const opened = await window.__TAURI__.core.invoke<{ content: string; path: string; relocated?: number } | null>('open_project', { path });
    if (opened) await openProjectContent(opened.content, opened.path, opened.relocated);
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(tr('project.openFailed', { error: error.message || error })); }
  finally { state.fileBusy = false; notifyEditor(); }
}

const readVideoSettings = () => videoSettings({ width: $('videoWidth').value, height: $('videoHeight').value,
  fps: $('videoFps').value, crf: $('videoCrf').value, bitrate: $('videoBitrate').value,
  speed: $('videoPlaybackRate').value, sound: $('videoSound').checked, showNames: $('videoShowNames').checked,
  showMove: $('videoShowMove').checked, showEvaluation: $('videoShowEvaluation').checked });
function readVideoPlan() {
  const settings = readVideoSettings();
  const schedule = videoSchedule(rows(), state.game.outcome, settings, projectPlans(state.project), projectSounds(state.project), projectTimeMap(state.project).duration);
  return { settings, source: schedule, schedule: exportSpan(schedule, settings, $('videoRange').value === 'range' ? state.project.edits.workArea : undefined) };
}
// Only user changes commit output options. Refreshing an estimate is read-only.
function changeVideoSettings() {
  let settings;
  try { settings = readVideoPlan().settings; }
  catch { videoEstimate(); return; }
  const output = { ...settings, flip: state.flip };
  if (same(output, state.project.output)) { videoEstimate(); return; }
  state.sound = settings.sound;
  updateProject({ ...state.project, output });
  if (!$('videoDialog').matches(':modal')) videoEstimate();
}
function videoEstimate(previewTime?: number) {
  try {
    const { settings, source, schedule } = readVideoPlan();
    const limit = exportDurationError(schedule.duration);
    $('videoEstimate').textContent = limit || tr('video.estimate', { width: settings.width, height: settings.height, fps: settings.fps, seconds: (schedule.frames / settings.fps).toFixed(1), frames: schedule.frames });
    if (!limit && $('videoTitle').hidden && $('videoDialog').matches(':modal')) {
      const { sequence, renders } = premiereTimeline(state.projectName, state.project, source, schedule, settings);
      $('videoEstimate').textContent += '\n' + tr('premiere.nativeSummary', { clips: renders.length, beats: sequence.beats.length });
    }
    $('videoCrf').disabled = settings.bitrate > 0;
    if (!videoJob) $('startVideo').disabled = !!(limit || sendingPackage);
    if ($('videoDialog').matches(':modal')) void videoPreview?.update(state.project, settings, state.chesscom, $('videoRange').value === 'range', previewTime);
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('videoEstimate').textContent = error.message;
    if (!videoJob) $('startVideo').disabled = true;
    if ($('videoDialog').matches(':modal')) videoPreview?.dispose(error.message);
  }
}
// The progress dialog stays open while the user works in the editor. Keep its
// current message translatable even while the encoder is waiting for a write.
let videoStatus: { label: () => string; metrics?: VideoExportMetrics | null; saved?: boolean } | undefined;
function renderVideoStatus(status = videoStatus) {
  if (!status) return;
  videoStatus = status;
  const { label, metrics, saved } = status;
  $('videoStatus').textContent = label();
  $('videoSpeed').textContent = metrics ? tr('video.speedSummary', { fps: metrics.fps.toFixed(1), speed: metrics.speed.toFixed(2) }) : '—';
  if (saved) $('videoEta').textContent = tr('common.done');
  else if (!metrics) $('videoEta').textContent = '—';
  else if (metrics.remainingSeconds === null) $('videoEta').textContent = tr('video.muxing');
  else {
    const seconds = Math.ceil(metrics.remainingSeconds);
    $('videoEta').textContent = (seconds >= 3600 ? tr('time.hours', { value: Math.floor(seconds / 3600) }) : '') +
      (seconds >= 60 ? tr('time.minutes', { value: Math.floor(seconds / 60) % 60 }) : '') + tr('time.seconds', { value: seconds % 60 });
  }
}
function renderVideoRange() {
  const area = state.project.edits.workArea, { start, end } = workBounds(area, map.duration);
  const option = $('videoRange').options[1];
  option.text = area ? tr('video.range', { start: (start / 1000).toFixed(3), end: (end / 1000).toFixed(3) }) : tr('video.unmarked');
  option.disabled = !area;
  return area ? start : state.timeMs;
}
export function setOutputSize(width: number, height: number) {
  finishEdit(); stopPlaying();
  const output = { ...state.project.output, ...videoSettings({ ...state.project.output, width, height }) };
  updateProject({ ...state.project, output }); syncOutput(); rebuildPreview();
}
export function openVideoExport() { openExport(false); }
export function openPremiereExport() { openExport(true); }

let nativePackage = '', sendingPackage = '';
let premiereTarget: ReturnType<typeof premierePicker>;

type Handoff = { state: 'saved' | 'offline' | 'pending'; path?: string; detail?: string };
async function sendPremiere(path: string, launch: Launch) {
  const wait = new AbortController();
  $('stopPremiere').hidden = false;
  $('stopPremiere').onclick = () => wait.abort();
  sendingPackage = path;
  $('startVideo').disabled = true;
  $('sendPremiere').hidden = true;
  $('videoStatus').className = '';
  const report = (label: () => string) => renderVideoStatus({ label });
  report(() => tr('premiere.connecting', { name: launch.target.name }));
  try {
    await waitForPremiere(launch, wait.signal, report);
    if (wait.signal.aborted || nativePackage !== path) return;
    $('stopPremiere').hidden = true;
    report(() => tr('premiere.building'));
    const result = await window.__TAURI__.core.invoke<Handoff>('send_premiere_project', { path, target: launch.target.path });
    if (nativePackage !== path) return;
    if (result.state === 'saved' && result.path) {
      renderVideoStatus({ label: () => tr('premiere.created', {path: result.path}) +
        (result.detail ? '\n' + tr('premiere.notes', { detail: result.detail }) : ''), saved: true });
    } else if (result.state === 'pending') {
      renderVideoStatus({ label: () => tr('premiere.pending', { path }) });
    } else {
      $('sendPremiere').hidden = false;
      renderVideoStatus({ label: () => tr('premiere.packageReady', { path }) });
    }
  } catch (error) {
    if (nativePackage !== path) return;
    $('sendPremiere').hidden = false;
    if (wait.signal.aborted) { report(() => tr('premiere.packageReady', { path })); return; }
    $('videoStatus').className = 'error';
    renderVideoStatus({ label: () => tr('premiere.bridgeError', { path, error: String(error) }) });
  } finally {
    if (sendingPackage === path) {
      sendingPackage = '';
      $('startVideo').disabled = !!videoJob;
      $('stopPremiere').hidden = true;
      $('stopPremiere').onclick = null;
    }
  }
}

function openExport(premiere: boolean) {
  if (videoJob || sendingPackage) { if (!$('videoDialog').open) $('videoDialog').show(); return; }
  if ($('videoDialog').open) $('videoDialog').close();
  $('videoTitle').hidden = premiere;
  $('nativePanel').hidden = $('nativeTitle').hidden = !premiere;
  $('videoDialog').setAttribute('aria-labelledby', premiere ? 'nativeTitle' : 'videoTitle');
  nativePackage = sendingPackage = '';
  $('sendPremiere').hidden = $('copyNativePath').hidden = true;
  premiereTarget.close();
  syncOutput();
  stopPlaying(); videoStatus = undefined; $('videoStatus').textContent = ''; $('videoStatus').className = '';
  $('videoProgress').hidden = true; $('videoMetrics').hidden = true;
  $('videoSpeed').textContent = $('videoEta').textContent = '—';
  $('startVideo').disabled = false;
  const initialTime = renderVideoRange();
  $('videoRange').value = state.project.edits.workArea ? 'range' : 'all';
  $('videoDialog').showModal(); videoEstimate(initialTime);
  if (premiere) premiereTarget.open();
};

export function flipBoard() {
  stopPlaying(); state.flip = !state.flip;
  updateProject({ ...state.project, output: { ...state.project.output, flip: state.flip } });
  refreshPreview();
}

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

export function runEditorCommand(command: Command) {
  if (state.fileBusy) return;
  switch (command) {
    case 'save': case 'saveAs': void saveCurrentProject(command === 'saveAs'); break;
    case 'open': void openCurrentProject(); break;
    case 'shortcuts': openShortcuts(); break;
    case 'markIn': case 'markOut': setWorkPoint(command === 'markIn' ? 'inMs' : 'outMs'); break;
    case 'goIn': case 'goOut': {
      const { start, end } = workBounds(state.project.edits.workArea, map.duration);
      seekTime(command === 'goIn' ? start : end);
      window.dispatchEvent(new Event('plymotion-reveal-time'));
      break;
    }
    case 'clearIn': case 'clearOut': clearWorkPoint(command === 'clearIn' ? 'inMs' : 'outMs'); break;
    case 'clearRange': changeWorkArea(); break;
    case 'playRange': playWorkArea(); break;
    case 'loop': toggleLoop(); break;
    case 'undo': case 'redo': undoEdit(command === 'redo'); break;
    case 'mark': addBeatAtPlayhead(); break;
    case 'beatNext': case 'beatPrev': jumpBeat(command === 'beatNext' ? 1 : -1); break;
    case 'removeBeat': removeCurrentBeat(); break;
    case 'audition': auditionBeat(); break;
    case 'framePrev': case 'frameNext': stepFrame(command === 'framePrev' ? -1 : 1); break;
    case 'play': case 'prev': case 'next': case 'first': case 'last': $(command).click(); break;
    case 'duplicate': copyClips(); break;
    case 'snap': message(toggleSnap() ? tr('timeline.snapOn') : tr('timeline.snapOff')); break;
    case 'zoomIn': case 'zoomOut': case 'fit':
      window.dispatchEvent(new CustomEvent('plymotion-zoom', { detail: command })); break;
  }
}

export function openPgnImport() {
  if (state.fileBusy) return;
  stopPlaying();
  $('pgn').value = state.game === initialGame ? SAMPLE_PGN : state.game.pgn;
  $('importError').textContent = '';
  $('importDialog').showModal();
}

export async function initializeApp(roots: HTMLElement[] = []) {
detachedRoots = roots;
premiereTarget = premierePicker($('nativePanel'), $('startVideo'), message);
videoPreview = createVideoPreview($('videoPreview'));
subscribeEditor(() => { if ($('videoDialog').matches(':modal') && !videoJob) videoEstimate(); });
$('closeImport').onclick = () => $('importDialog').close();
$('fileButton').onclick = () => $('pgnFile').click();
$('pgnFile').onchange = async event => {
  const file = (event.target as HTMLInputElement).files![0]; if (!file) return;
  try { if (file.size > 1_000_000) throw new Error(tr('pgn.fileLimit')); $('pgn').value = await file.text(); $('importError').textContent = ''; }
  catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('importError').textContent = error.message; }
  (event.target as HTMLInputElement).value = '';
};
$('sampleButton').onclick = () => { $('pgn').value = SAMPLE_PGN; $('importError').textContent = ''; };
$('importForm').onsubmit = async event => {
  event.preventDefault();
  if (state.fileBusy) return;
  const shouldAnalyze = event.submitter?.id === 'importAnalyze';
  state.fileBusy = true; notifyEditor();
  try { const game = parsePgn($('pgn').value); const project = newAnimationProject(game, state.chesscom);
    if (await confirmProjectReplacement()) {
      if (shouldAnalyze) await cancelEngineAnalysis();
      loadGame(game, project); $('importDialog').close();
      if (shouldAnalyze) void analyze();
    } }
  catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('importError').textContent = tr('pgn.importFailed', { error: error.message }); }
  finally { state.fileBusy = false; notifyEditor(); }
};
$('analyze').onclick = analyze;
$('flip').onclick = flipBoard;
for (const [id, target] of [['first', () => 0], ['prev', () => state.ply - 1], ['next', () => state.ply + 1], ['last', () => rows().length]] as const) {
  $(id).onclick = () => { stopPlaying(); navigate(target()); };
}
$('play').onclick = togglePlaying;
$('replayMove').onclick = replayMove;
reducedMotion.addEventListener('change', refreshPreview);
document.addEventListener('visibilitychange', refreshPreview);
$('framePrev').onclick = () => stepFrame(-1); $('frameNext').onclick = () => stepFrame(1);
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
      const at = state.timeMs - map.ranges[source.ply - 1].start;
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
  inspection = { kind: 'annotations' };
  annotationRequest = { moveId: segment.id, section: 'move' };
  notifyEditor();
  if (time !== state.timeMs) seekTime(time);
  revealProperties();
};
$('board').addEventListener('click', pick);
$('board').addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); pick(event); } });
$('videoPreset').onchange = () => {
  if ($('videoPreset').value !== 'custom') [$('videoWidth').value, $('videoHeight').value] = $('videoPreset').value.split('x');
};
for (const id of ['videoWidth', 'videoHeight']) $(id).oninput = () => { $('videoPreset').value = 'custom'; videoEstimate(); };
$('videoFields').addEventListener('change', changeVideoSettings);
const cancelVideo = () => { videoJob?.abort(); };
$('cancelVideo').onclick = cancelVideo;
$('closeVideo').onclick = () => { if (videoJob) cancelVideo(); else $('videoDialog').close(); };
$('videoDialog').addEventListener('cancel', event => { if (videoJob) { event.preventDefault(); cancelVideo(); } });
$('videoDialog').addEventListener('close', () => {
  if (!$('videoDialog').matches(':modal')) videoPreview?.dispose();
  if (!$('videoDialog').open) premiereTarget.close();
});
$('videoForm').onsubmit = async event => {
  event.preventDefault(); if (videoJob || sendingPackage || $('startVideo').disabled) return;
  videoPreview?.dispose();
  nativePackage = '';
  $('sendPremiere').hidden = $('copyNativePath').hidden = true;
  const job = new AbortController(); videoJob = job;
  $('videoFields').disabled = $('nativeDetail').disabled = $('startVideo').disabled = true;
  $('cancelVideo').hidden = false; $('videoProgress').hidden = false; $('videoProgress').value = 0;
  $('videoMetrics').hidden = false; $('videoStatus').className = '';
  const premiere = !$('nativePanel').hidden;
  renderVideoStatus({ label: () => premiere ? tr('premiere.choose') : tr('video.choosePath') });
  try {
    const settings = readVideoSettings();
    const detail = $('nativeDetail').value === 'pieces' ? 'pieces' : 'groups';
    const target = premiere && premiereTarget.host();
    premiereTarget.close();
    let launch: Launch | undefined;
    const onAccepted = () => { if (target) launch = launchPremiere(target); };
    const task = exportVideo({ project: state.project, settings,
      premiere: premiere ? { name: state.projectName, script: false, detail, onAccepted } : undefined,
      useRange: $('videoRange').value === 'range', chesscom: state.chesscom, signal: job.signal,
      onProgress(value, label, metrics) {
        $('videoProgress').value = value;
        renderVideoStatus({ label, metrics });
      } });
    $('videoDialog').close(); $('videoDialog').show();
    const path = await task;
    if (premiere && path) {
      nativePackage = path;
      $('videoMetrics').hidden = $('videoProgress').hidden = true;
      $('copyNativePath').hidden = false;
      $('copyNativePath').onclick = async () => {
        try { await navigator.clipboard.writeText(path); message(tr('premiere.jobCopied')); }
        catch { message(tr('premiere.copyFailed')); }
      };
      if (target && launch) {
        $('sendPremiere').onclick = () => void sendPremiere(path, launchPremiere(target));
        void sendPremiere(path, launch);
      } else renderVideoStatus({ label: () => tr('premiere.packageReady', { path }) });
      return;
    }
    renderVideoStatus({ label: () => !path ? tr('video.pathCancelled') : tr('video.saved', { path }),
      metrics: videoStatus?.metrics, saved: !!path });
    if (!path) $('videoMetrics').hidden = true;
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught));
    $('videoStatus').className = job.signal.aborted ? '' : 'error';
    renderVideoStatus({ label: () => job.signal.aborted ? tr('video.cancelledClean') : tr('video.failed', { error: error.message || error }) });
    $('videoMetrics').hidden = true;
  } finally {
    videoJob = null; $('videoFields').disabled = $('nativeDetail').disabled = false;
    $('startVideo').disabled = !!sendingPackage; $('cancelVideo').hidden = true;
    videoEstimate();
  }
};
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal')) return;
  if (event.key === 'Escape' && editBase) { event.preventDefault(); finishEdit(true); return; }
  if (event.key === 'Escape' && selectedMoves.size && !(event.target as Element).closest('input,textarea,select,[contenteditable],[role=menu]')) {
    resetSelection(); moveAnchor = undefined; decorateSelection(); refreshMoveSelection();
  }
  const command = shortcutCommand(event), target = event.target as Element;
  if (!command || target.closest('[role="menu"],[role="dialog"]')) return;
  // Dock tabs use the navigation keys themselves. Keep file shortcuts and manual beat marking available.
  if (target.closest('[role="tablist"]') && !['save', 'saveAs', 'open', 'shortcuts', 'mark', 'undo', 'redo'].includes(command)) return;
  if (target.closest('input,textarea,select,[contenteditable]') &&
      !((event.ctrlKey || event.metaKey) && ['save', 'saveAs', 'open', 'shortcuts'].includes(command))) return;
  if (event.key === ' ' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && target.closest('button')) return;
  if (Object.hasOwn(audioCommands, command)) {
    if (command === 'audioSpeed') event.preventDefault();
    return; // Audio shortcuts are scoped to the focused timeline.
  }
  if (command === 'duplicate' && !target.closest('.timeline-panel')) return;
  event.preventDefault();
  if (event.repeat && !['frameNext', 'framePrev', 'prev', 'next', 'zoomIn', 'zoomOut'].includes(command)) return;
  runEditorCommand(command);
});
installCloseHandlers();
document.addEventListener('visibilitychange', () => { if (document.hidden) autosave.flush(); });
window.addEventListener('pagehide', () => { cancelAnimationFrame(evalFrame); videoPreview?.dispose(); cancelVideo(); cancelAnalysis(); stopEngine(); stopPlaying(); cancelMotion(); });

subscribeEngine(syncEngineControls);
subscribeLocale(refreshLanguage);
$('depth').onchange = () => { try { setEngineDepth(Number($('depth').value)); } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(error.message); syncEngineControls(); } };
loadGame(initialGame, undefined, null, null, false);
try {
  const response = await fetch('assets/chesscom/manifest.json');
  if (response.ok) {
    await response.json();
    stopPlaying();
    state.chesscom = true;
    loadGame(state.game, newAnimationProject(state.game, true), null, null, false);
  }
} catch { /* Without the optional Neo set, keep the included cburnett pieces. */ }
}
