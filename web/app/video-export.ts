// The export dialog for videos and Premiere projects.
import { tr } from '../lib/i18n.ts';
import { exportVideo, videoSchedule, type VideoExportMetrics } from '../lib/video.ts';
import { launchPremiere, premierePicker, waitForPremiere, type Launch } from '../editor/premiere-connection';
import { premiereTimeline } from '../lib/premiere.ts';
import { exportSpan, workBounds } from '../lib/work-area.ts';
import { exportDurationError, videoSettings } from '../lib/video-settings.ts';
import { createVideoPreview } from '../editor/video-preview.ts';
import { projectPlans, projectSounds, projectTimeMap } from '../lib/project.ts';
import { same } from '../lib/value.ts';
import { $, message } from './dom.ts';
import { state, rows } from './state.ts';
import { subscribeEditor, updateProject } from './session.ts';
import { stopPlaying } from './transport.ts';
import { finishEdit, rebuildPreview } from './edits.ts';

let videoJob: AbortController | null = null;
let videoPreview: ReturnType<typeof createVideoPreview> | undefined;

export function syncOutput() {
  const project = state.project;
  state.sound = project.output.sound;
  for (const key of ['width', 'height', 'fps', 'crf', 'bitrate'] as const) $<HTMLInputElement>('video' + key[0].toUpperCase() + key.slice(1)).value = String(project.output[key]);
  $('videoSound').checked = project.output.sound; $('videoPreset').value = 'custom';
  $('videoPlaybackRate').value = String(project.output.speed);
  $('videoShowNames').checked = project.output.showNames;
  $('videoShowMove').checked = project.output.showMove;
  $('videoShowEvaluation').checked = project.output.showEvaluation;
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

export function videoEstimate(previewTime?: number) {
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

export function renderVideoStatus(status = videoStatus) {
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

export function renderVideoRange() {
  const area = state.project.edits.workArea, { start, end } = workBounds(area, state.timeMap.duration);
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
}

export function stopVideoExport() { videoPreview?.dispose(); videoJob?.abort(); }

export function connectVideoExport() {
  premiereTarget = premierePicker($('nativePanel'), $('startVideo'), message);
  videoPreview = createVideoPreview($('videoPreview'));
  subscribeEditor(() => { if ($('videoDialog').matches(':modal') && !videoJob) videoEstimate(); });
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
}
