import { tr, locale } from '../lib/i18n.ts';
import { getCurrentProject } from '../app/state.ts';
import { editorSnapshot, subscribeEditor } from '../app/session.ts';
import { selectObject } from '../app/selection.ts';
import { seekTime, stepPreviewFrame, togglePlaying } from '../app/transport.ts';
import { clearOverlaySelection, openOverlay } from '../app/annotations.ts';
import type { PreviewState } from './detached-preview';
import { commitOverlayPose } from './overlay-actions';
import { previewColor } from './ui/color-field';

const session = crypto.randomUUID(), channel = new BroadcastChannel(`plymotion-preview:${session}`);
let lastProject: ReturnType<typeof getCurrentProject> | undefined, revision = 0, sequence = 0, active = false;
const publish = (full = false, snapshot?: ReturnType<typeof editorSnapshot>) => {
  if (!active) return;
  const state = snapshot ?? editorSnapshot(), project = getCurrentProject(), changed = project !== lastProject;
  const reuseAssets = !full && changed && !!project.edits.assets && project.edits.assets === lastProject?.edits.assets;
  if (changed) { revision++; lastProject = project; }
  const value: PreviewState = { locale, revision, sequence: ++sequence, timeMs: state.timeMs, durationMs: state.durationMs,
    playing: state.playing, autoKey: state.autoKey, selectedObjectId: state.selectedObjectId, selectedOverlayId: state.overlayRequest?.id ?? null, chesscom: state.chesscom };
  if (full || changed) {
    value.reuseAssets = reuseAssets;
    value.project = reuseAssets ? { ...project, edits: { ...project.edits, assets: undefined } } : project;
  }
  channel.postMessage(value);
};
const restore = () => { if (active) { active = false; lastProject = undefined; window.dispatchEvent(new Event('plymotion-return-preview')); } };
channel.onmessage = ({ data }) => {
  if (!active || !data) return;
  if (data.action === 'ready') publish(true);
  else if (data.action === 'seek' && Number.isFinite(data.value) && data.value >= 0 && data.value <= editorSnapshot().durationMs) seekTime(data.value);
  else if (data.action === 'step' && [-1, 1].includes(data.value)) stepPreviewFrame(data.value);
  else if (data.action === 'playing' && typeof data.value === 'boolean' && data.value !== editorSnapshot().playing) togglePlaying();
  else if ((data.action === 'overlay' || data.action === 'transform') && data.revision === revision) {
    if (data.value === null) clearOverlaySelection();
    else if (typeof data.value === 'string') openOverlay(data.value, data.action === 'transform' ? 'transform' : 'preview',
      Number.isFinite(data.frameTime) ? data.frameTime : undefined);
  } else if (data.action === 'commit-transform') {
    if (data.revision !== revision || typeof data.value?.id !== 'string' || !commitOverlayPose(data.value.id, data.value.pose))
      publish(true);
  } else if (data.action === 'select' && (data.value === '' || getCurrentProject().objects.some(o => o.id === data.value))) selectObject(data.value);
};
const unsubscribe = subscribeEditor(snapshot => publish(false, snapshot)), timer = setInterval(() => publish(), 2000);
const unsubscribeColor = previewColor.subscribe(({ draft }) => {
  if (active) channel.postMessage({ action: 'color', revision, draft });
});
window.addEventListener('plymotion-preview-closed', restore);
window.addEventListener('pagehide', () => { active = false; clearInterval(timer); unsubscribe(); unsubscribeColor(); channel.postMessage({ action: 'close' }); channel.close(); }, { once: true });
let opening: Promise<boolean> | undefined;
export function openDetachedPreview() {
  return opening ??= openPreview().finally(() => { opening = undefined; });
}
async function openPreview() {
  const connected = active;
  active = true;
  try {
    await window.__TAURI__.core.invoke('open_preview', { session });
    // A close notification may have arrived while the window was being shown.
    publish(true);
    return active;
  } catch (error) {
    // A failed attempt to focus an existing preview must not sever its connection.
    if (!connected) active = false;
    console.error(tr('preview.openFailed'), error);
    throw new Error(connected ? tr('preview.taskbar') : tr('preview.openRetry'));
  }
}
