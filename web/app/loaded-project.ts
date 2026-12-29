// Replacing the whole project: opening, undo and a new interface language.
import { tr } from '../lib/i18n.ts';
import type { Game } from '../lib/types.ts';
import { setEngineAnalyzing } from '../lib/engine-manager.ts';
import { setPlayButton } from '../editor/ui/dom-button';
import { $ } from './dom.ts';
import { newAnimationProject, initialGame, state } from './state.ts';
import { history, autosave, hasChanges } from './session.ts';
import { resetEvaluation } from './position-view.ts';
import { playback, stopPlaying, cancelMotion, configurePlayback, refreshPreview } from './transport.ts';
import { renderMoves, renderReviewStatus } from './move-list.ts';
import { flushDrag, finishEdit, rebuildPreview } from './edits.ts';
import { cancelAnalysis, syncAnalyzeButton, syncEngineControls, renderAnalysisProgress } from './analysis.ts';
import { syncOutput, videoEstimate, renderVideoStatus, renderVideoRange } from './video-export.ts';

let recoveryName: string | null = null;

export function projectTitle() {
  if (state.projectPath) return state.projectPath.split(/[\\/]/).at(-1)!;
  if (recoveryName !== null) return recoveryName + tr('recovery.copySuffix');
  return state.game === initialGame ? tr('project.sample') : tr('project.untitled');
}

function renderEventName() {
  const { headers } = state.game;
  $('eventName').textContent = state.game === initialGame ? tr('pgn.sampleTitle') :
    headers.Event || tr('chess.matchup', { white: headers.White || tr('chess.white'), black: headers.Black || tr('chess.black') });
}

export function loadGame(game: Game, project = newAnimationProject(game, state.chesscom), path: string | null = null, recovered: string | null = null, dirty = true) {
  flushDrag(true);
  resetEvaluation();
  cancelAnalysis(); stopPlaying(); cancelMotion(); state.job = null; setEngineAnalyzing(false);
  state.selectedMoves = new Set(); state.moveAnchor = undefined;
  state.game = game; state.review = project.analysis?.review || null; state.ply = 0; state.navigation = null;
  void autosave.reset();
  history.clear(); state.editBase = null; state.savedProject = dirty ? null : project;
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
  state.selectedPropertySource = null; state.inspection = null; state.annotationRequest = null; state.overlayRequest = null;
  configurePlayback(); renderMoves(); playback.seek(0);
}

export function undoEdit(redo = false) {
  if (state.editBase) { finishEdit(true); return; }
  const project = redo ? history.redo(state.project) : history.undo(state.project);
  if (project === state.project) return;
  state.project = project; state.dirty = hasChanges();
  state.review = project.analysis?.review || null; state.flip = project.output.flip;
  syncOutput(); renderMoves(); syncAnalyzeButton(); renderReviewStatus(); syncEngineControls();
  rebuildPreview();
}

export function refreshLanguage() {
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
