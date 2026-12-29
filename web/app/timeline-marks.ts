// Beats and the marked work area.
import { tr } from '../lib/i18n.ts';
import type { Edits } from '../lib/types.ts';
import { markPoint, type WorkPoint } from '../lib/work-area.ts';
import { applyEdit, trackState } from '../lib/editing.ts';
import { same } from '../lib/value.ts';
import { message } from './dom.ts';
import { state } from './state.ts';
import { updateProject } from './session.ts';
import { selectBeat } from './selection.ts';
import { playback, replayIndex, startPlaying, seekTime, togglePlaying } from './transport.ts';
import { editProject } from './edits.ts';

export function addBeatAtPlayhead() { return addBeat(playback.currentTime); }

export function addBeat(time: number) {
  if (state.fileBusy || state.editBase) return;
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
  if (time === undefined || time > state.timeMap.duration) return message(direction > 0 ? tr('beat.noNext') : tr('beat.noPrevious'));
  seekTime(time); selectBeat(time);
}

export function auditionBeat() {
  const beats = state.project.edits.beats || [], now = playback.currentTime;
  if (!beats.length) return message(tr('beat.addFirst'));
  const time = beats.reduce((best, t) => Math.abs(t - now) < Math.abs(best - now) ? t : best);
  if (time > state.timeMap.duration) return message(tr('beat.outOfRange'));
  seekTime(Math.max(0, time - 300));
  selectBeat(time);
  void startPlaying(Math.min(state.timeMap.duration, time + 350), null, () => seekTime(time));
}

export function removeCurrentBeat() {
  const now = playback.currentTime;
  const index = state.project.edits.beats?.findIndex(t => Math.abs(t - now) < .0001) ?? -1;
  if (index < 0) return message(tr('beat.emptyAtPlayhead'));
  editProject(edits => { edits.beats!.splice(index, 1); });
}

export function changeWorkArea(area?: Edits['workArea']) {
  if (state.fileBusy || state.editBase || same(area, state.project.edits.workArea)) return;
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
