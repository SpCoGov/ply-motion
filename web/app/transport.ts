// Playback, seeking and the frame shown on the board.
import { effectEnabled } from '../lib/effect-switches.ts';
import { tr } from '../lib/i18n.ts';
import type { ScheduledAudio } from '../lib/audio-stretch.ts';
import { startMix, stopMix, setMixMutes } from '../lib/audio-monitor.ts';
import { outcomeMarkers } from '../lib/game.ts';
import { renderBoard } from '../lib/board.ts';
import { setPlayButton } from '../editor/ui/dom-button';
import { createSequenceScene, staticSpans } from '../lib/animation.ts';
import { staticAnnotations, spanningAnnotations, type PaintSampler } from '../lib/annotation-paint.ts';
import { locateTime, adjacentFrame, previewFrameTime, createPlayback } from '../lib/playback.ts';
import { workBounds } from '../lib/work-area.ts';
import { updateCameraFrame } from '../editor/camera-frame.ts';
import { projectPlans, projectSounds, mutedAudioTracks, projectTimeMap } from '../lib/project.ts';
import { soundBuffers, scheduleSounds, type SoundBuffers } from '../lib/audio.ts';
import { editedProject, applyEdit, applyVisuals } from '../lib/editing.ts';
import { $, message } from './dom.ts';
import { state, rows, reducedMotion } from './state.ts';
import { notifyEditor, updateProject } from './session.ts';
import { resetSelection, decorateSelection, selectObject } from './selection.ts';
import { renderPosition } from './position-view.ts';

export let playback: ReturnType<typeof createPlayback>;
let audioContext: AudioContext | undefined, staticKey: string | null = null;
export let replayIndex: number | null = null;
let staticPaints: PaintSampler[] = [];
let soundEpoch = 0, pendingPlay = false;
let playbackNow = () => performance.now();
const sounding = new Set<ScheduledAudio>();
let buffers: SoundBuffers | null = null;

function stopSounds() {
  stopMix();
  soundEpoch++; pendingPlay = false;
  for (const source of sounding) { try { source.stop(); } catch { /* Already ended. */ } }
  sounding.clear();
}

export function stopPlaying() { playback?.pause(); stopSounds(); }

export async function startPlaying(until: number, onlyMove: number | null = null, completed?: () => void, loopStart?: number) {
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
  clock.play(until, completed, () => state.loopPlayback ? loopStart : undefined);
}

// Mute and solo are live mix controls. Switching them must not reset the clock.
export function toggleAudioSwitch(id: string, key: 'muted' | 'solo') {
  if (state.editBase || state.fileBusy) return;
  const project = applyEdit(state.project, e => {
    const row = ((e.trackStates ||= {})[id] ||= {});
    row[key] = !row[key];
  });
  updateProject(project);
  setMixMutes(mutedAudioTracks(project));
}

export function cancelMotion() {
  staticPaints = [];
  state.motion?.scene.dispose(); state.motion = null; staticKey = null;
  $('board').removeAttribute('aria-busy');
}

export function configurePlayback() {
  stopPlaying(); cancelMotion();
  state.plans = projectPlans(state.project); state.timeMap = projectTimeMap(state.project);
  let initial = true;
  playback = createPlayback({ duration: state.timeMap.duration,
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
      if (playing) state.navigation = null;
      else { replayIndex = null; stopSounds(); }
      state.playing = playing; setPlayButton($('play'), playing);
      notifyEditor();
    },
  });
}

export function moveStop(index: number, local = state.plans[index].events.find(e => e.type === 'settle')!.at) {
  return { index, local, time: state.timeMap.ranges[index].start + local };
}

function samplePosition(time: number, force = false) {
  // During a single-move replay, overlapping moves and the next segment's first
  // frame must not change the move being edited. Keep its last frame on pause.
  if (replayIndex !== null && time === state.timeMap.ranges[replayIndex].end)
    state.navigation = { index: replayIndex, local: state.plans[replayIndex].duration };
  // Keep the exact settled board across redraws, even on a shared segment boundary.
  const stop = state.navigation && state.plans[state.navigation.index] && moveStop(state.navigation.index, state.navigation.local);
  if (stop?.time !== time) state.navigation = null;
  const at = replayIndex !== null ? { index: replayIndex, local: time - state.timeMap.ranges[replayIndex].start, time }
    : stop?.time === time && !state.navigation?.carried ? stop : locateTime(state.timeMap, time);
  const oldPly = state.ply, plan = state.plans[at.index], segment = state.project.segments[at.index];
  const source = state.selectedPropertySource;
  if (at.time !== state.timeMs && source && typeof source === 'object') {
    const selected = editedProject(state.project).clips.find(c => c.id === source.clipId);
    const moving = plan?.events.find(e => e.type === 'move' && e.objectId === state.selectedObjectId);
    // Only follow another move from a move clip. An overlapping effect can belong to an earlier ply.
    if (selected?.effect === 'move' && selected.moveId !== segment.id && moving?.clipId && state.selectedClipIds.length === 1 && !state.selectedBeatTimes.length) {
      state.selectedPropertySource = { clipId: moving.clipId };
      state.selectedClipId = moving.clipId; state.selectedClipIds = [moving.clipId];
      state.selectedProperty = null; state.selectedKeyTime = null;
    }
  }
  state.timeMs = at.time; state.ply = at.time <= state.timeMap.ranges[0].start ? 0 : at.index + 1;
  $('first').disabled = at.time === 0; $('last').disabled = at.time >= state.timeMap.duration;
  $('framePrev').disabled = at.time === 0; $('frameNext').disabled = at.time >= state.timeMap.duration;
  if (force || oldPly !== state.ply) renderPosition();
  // A hidden desktop window still needs its initial board before it can be shown.
  const board = $('board'), visible = board.getClientRects().length && (!state.ply || document.visibilityState !== 'hidden');
  if (!visible) { cancelMotion(); notifyEditor(); return; }
  const reduced = reducedMotion.matches;
  if (!state.ply || reduced) {
    const landedIndex = (state.navigation?.carried ? undefined : state.navigation?.index) ?? (state.ply ? state.plans.reduce((found, p, i) =>
      i <= at.index && state.timeMap.ranges[i].start + p.events.find(e => e.type === 'land')!.at <= at.time ? i : found, -1) : -1);
    const kingFallen = landedIndex === state.plans.length - 1 && plan.events.some(e => e.type === 'king-fall' && !e.hidden && at.local >= e.at);
    const key = `${landedIndex}:${state.ply}:${state.flip}:${kingFallen}`;
    if (force || staticKey !== key || state.motion) {
      cancelMotion();
      const landed = state.plans[landedIndex], move = landed?.move;
      const fen = move?.fenAfter || state.game.startFen;
      renderBoard(board, fen, { flip: state.flip, chesscom: state.chesscom, lastMove: move, project: state.project, kingFallen,
        hlClass: landed?.cls, badge: landed?.cls && !state.project.edits.annotations?.[state.project.segments[landedIndex].id]?.nagSpan && landed.events.some(e => e.type === 'nag' && !e.hidden && !e.copied) ? { square: move.to, cls: landed.cls } : null,
        outcomeBadges: outcomeMarkers(landedIndex === state.plans.length - 1 ? state.game.outcome : null, fen)
          .filter(m => effectEnabled(state.project,landedIndex+1,m.icon === 'win' ? 'winner' : 'result')) });
      if (landed) {
        const offset = state.timeMap.ranges[at.index].start - state.timeMap.ranges[landedIndex].start;
        for (const sample of staticAnnotations(board, state.project, landed)) staticPaints.push(time => sample(time + offset));
      }
      if (state.ply) staticPaints.push(...staticSpans(board, state.project, plan, spanningAnnotations(state.project, state.plans, state.timeMap, at.index)));
      const positions = state.project.segments[landedIndex]?.after || state.project.segments[0]?.before || {};
      for (const [sq, id] of Object.entries(positions)) { const pc = board.querySelector<HTMLElement>(`[data-sq="${sq}"] .pc`); if (pc) pc.dataset.objectId = id; }
      staticKey = key;
    }
    for (const sample of staticPaints) sample(at.local);
  } else {
    if (!state.motion || state.motion.index !== at.index || force) {
      cancelMotion();
      state.motion = { index: at.index, scene: createSequenceScene(board, state.plans, state.project.segments, at.index, { flip: state.flip, chesscom: state.chesscom, project: state.project }) };
    }
    state.motion.scene.seek(Math.max(0, at.local));
  }
  const effective = editedProject(state.project);
  applyVisuals(board, effective, at.time, reduced, false);
  updateCameraFrame(board, effective, at.time, reduced);
  decorateSelection();
  notifyEditor();
}

// Layout and visibility refreshes must not interrupt the shared transport or audio.
export function refreshPreview() { cancelMotion(); if (state.game) samplePosition(state.timeMs, true); }
export function seekTime(time: number) { state.navigation = null; stopSounds(); playback?.seek(time); }
export function stepFrame(direction: number) { seekTime(adjacentFrame(state.timeMs, direction, state.project.output.fps)); }

export function stepPreviewFrame(direction: number) {
  const { fps, speed } = state.project.output;
  const shown = previewFrameTime(state.timeMs / speed, fps, state.timeMap.duration / speed);
  seekTime(adjacentFrame(shown, direction, fps) * speed);
}

export function navigate(ply: number, keepSelection = false) {
  const target = Math.max(0, Math.min(rows().length, ply));
  if (target === 0 || target === rows().length) seekTime(target ? state.timeMap.duration : 0);
  else {
    state.navigation = { index: target - 1 };
    playback.seek(moveStop(state.navigation.index).time);
  }
  if (target && !keepSelection) selectObject(state.project.segments[target - 1].objectId);
}

export function selectMove(ply: number) { stopPlaying(); return navigate(ply); }

export function viewAnnotation(moveId: string, localMs: number) {
  const index = state.project.segments.findIndex(s => s.id === moveId);
  if (index < 0) return;
  stopPlaying();
  const selected = state.selectedClipId && editedProject(state.project).clips.find(c => c.id === state.selectedClipId);
  if (selected && selected.moveId !== moveId && (selected.effect === 'nag' || selected.effect === 'nag-exit')) {
    resetSelection();
    state.inspection = { kind: 'annotations' };
    state.selectedObjectId = state.project.segments[index].objectId;
  }
  // An annotation may start several moves earlier or later. Show the real position
  // at that time, while keeping the annotation panel on its authoring move.
  const annotations = state.project.edits.annotations?.[moveId];
  const carried = (localMs < 0 || localMs > state.plans[index].duration) && !!(annotations?.nagSpan || annotations?.marks?.some(m => m.span));
  const limit = carried ? state.timeMap.duration - state.timeMap.ranges[index].start : state.plans[index].duration;
  const first = carried ? .001 - state.timeMap.ranges[index].start : .001;
  state.navigation = { index, carried, local: Math.max(first, Math.min(limit, localMs)) };
  playback.seek(moveStop(index, state.navigation.local).time);
}

export function toggleLoop() { state.loopPlayback = !state.loopPlayback; notifyEditor(); }

export function playWorkArea(restart = true) {
  const { start, end } = workBounds(state.project.edits.workArea, state.timeMap.duration);
  if (restart || state.timeMs < start || state.timeMs >= end) seekTime(start);
  void startPlaying(end, null, undefined, start);
}

export function togglePlaying() {
  if (playback?.playing || pendingPlay) { stopPlaying(); return; }
  playWorkArea(false);
}

export function replayMove() { replayMoveAt(Math.max(0, state.ply - 1)); }

export function replayMoveAt(index: number) {
  const range = state.timeMap.ranges[index];
  if (!range) return;
  seekTime(range.start); void startPlaying(range.end, index);
}
