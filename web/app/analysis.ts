// Engine controls and the analysis of the whole game.
import { tr } from '../lib/i18n.ts';
import { readyEngine, stopEngine, engineSnapshot, currentEngineProfile, setEngineAnalyzing } from '../lib/engine-manager.ts';
import { reviewGame } from '../lib/review.ts';
import { analysisAction, setButtonContent } from '../editor/ui/dom-button';
import { regenerateProject } from '../lib/project.ts';
import { $, message } from './dom.ts';
import { type AnalysisJob, state } from './state.ts';
import { updateProject } from './session.ts';
import { playback, stopPlaying, configurePlayback } from './transport.ts';
import { renderMoves, renderReviewStatus } from './move-list.ts';
import { finishEdit } from './edits.ts';

export function cancelAnalysis() {
  if (state.job) { state.job.signal.cancelled = true; stopEngine(); }
}
export async function cancelEngineAnalysis() { const job = state.job; cancelAnalysis(); if (job) await job.done; }

export function syncAnalyzeButton() {
  const { icon, label } = analysisAction(!!state.job, !!state.review);
  setButtonContent($('analyze'), icon, label);
}

export function syncEngineControls() {
  const snapshot = engineSnapshot(), depth = snapshot.settings.depth;
  if (![...$('depth').options].some(o => Number(o.value) === depth)) $('depth').add(new Option(depth ? String(depth) : tr('engine.timeOnly'), String(depth)));
  const timeOnly = $('depth').querySelector('option[value="0"]');
  if (timeOnly) timeOnly.textContent = tr('engine.timeOnly');
  $('depth').value = String(depth);
  $('depth').disabled = snapshot.busy || snapshot.analyzing;
  $('analyze').disabled = snapshot.busy && !state.job;
  if (!state.job) $('engineStatus').textContent = state.review ? tr('review.engineDone', { engine: state.project.analysis!.engine }) : `${currentEngineProfile().name} · ${snapshot.ready ? tr('engine.ready') : tr('engine.idle')}`;
}

export function renderAnalysisProgress(job: AnalysisJob) {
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
