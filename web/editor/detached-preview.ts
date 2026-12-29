import { tr, isLocale, locale, syncPreviewLocale, type Locale } from '../lib/i18n.ts';
import type { Project } from '../lib/types.ts';
import { createVideoRenderer } from '../lib/video.ts';
import { objectName } from '../lib/chess-labels.ts';
import { livePreviewTime } from '../lib/playback.ts';
import { localizeMarkup } from './ui/localize-markup';
import { setPlayButton } from './ui/dom-button';
import { showPreviewMenu } from './ui/preview-menu';
import { dismissContextMenu } from './ui/context-menu';
import { attachOverlaySelection } from './preview-selection';
import { overlayKey } from '../lib/layers.ts';

export type PreviewState = { locale: Locale; revision: number; sequence: number; timeMs: number; durationMs: number; autoKey: boolean; playing: boolean; selectedObjectId: string | null; selectedOverlayId: string | null; project?: Project; reuseAssets?: boolean; chesscom: boolean };
export async function startDetachedPreview(session: string) {
  const channel = new BroadcastChannel(`plymotion-preview:${session}`), root = document.getElementById('root')!;
  root.innerHTML = `<main class="detached-preview camera-preview"><h1>{{preview.detached}}</h1><div class="camera-preview-frame"></div><p role="status">{{preview.connecting}}</p>
    <div class="camera-preview-transport">
      <button id="detachedPrevious" data-icon="skip_previous" disabled>{{playback.previousFrame}}</button>
      <button id="detachedPlay" data-icon="play_arrow" disabled>{{playback.play}}</button>
      <button id="detachedNext" data-icon="skip_next" disabled>{{playback.nextFrame}}</button>
      <label>{{playback.position}}<input id="detachedSeek" type="range" min="0" step="1" value="0" disabled></label><output></output>
      <label>{{preview.selectedObject}}<select id="detachedObject" disabled><option value="">{{common.none}}</option></select></label>
      <button id="detachedReturn" data-icon="undo">{{preview.return}}</button>
    </div></main>`;
  localizeMarkup(root);
  const frame = root.querySelector<HTMLElement>('.camera-preview-frame')!, status = root.querySelector<HTMLElement>('[role=status]')!, play = root.querySelector<HTMLButtonElement>('#detachedPlay')!, seek = root.querySelector<HTMLInputElement>('#detachedSeek')!, object = root.querySelector<HTMLSelectElement>('#detachedObject')!;
  let state: PreviewState | null = null, project: Project | undefined, renderer: Awaited<ReturnType<typeof createVideoRenderer>> | undefined, job: AbortController | undefined, revision = -1, sequence = -1, seen = performance.now();
  let selection: ReturnType<typeof attachOverlaySelection> | undefined;
  const send = (action: string, value?: unknown, frameTime?: number) => channel.postMessage({ action, value, revision, frameTime });
  const previous = root.querySelector<HTMLButtonElement>('#detachedPrevious')!, next = root.querySelector<HTMLButtonElement>('#detachedNext')!;
  let statusLabel: (() => string) | undefined;
  const showStatus = (label: () => string) => {
    statusLabel = label;
    status.textContent = label();
  };
  let disconnected = false, committing = false, lastTime = -1, pendingFrame = 0;
  const draw = () => {
    if (!renderer || !state || !project) return;
    try {
      const { speed, fps } = project.output;
      const sample = livePreviewTime(state.timeMs / speed, state.playing, fps, renderer.schedule.duration);
      if (sample !== lastTime) {
        renderer.render(sample);
        lastTime = sample;
        renderer.canvas.dataset.timeMs = String(sample * speed);
      }
      selection?.sync(state.selectedOverlayId, state.playing);
    }
    catch (error) { showStatus(() => tr('preview.failed', { error: String(error) })); }
  };
  const returnButton = root.querySelector<HTMLButtonElement>('#detachedReturn')!;
  const closePreview = async () => {
    if (returnButton.disabled) return;
    returnButton.disabled = true;
    try {
      await window.__TAURI__.core.invoke('close_preview');
    } catch (error) {
      returnButton.disabled = false;
      console.error(tr('preview.closeFailed'), error);
      showStatus(() => tr('preview.closeRetry'));
    }
  };
  channel.onmessage = async ({ data }) => {
    if (data?.action === 'close') { await closePreview(); return; }
    if (data?.action === 'color') {
      if (data.revision === revision && renderer && !committing) {
        renderer.previewColor(data.draft);
        draw();
      }
      return;
    }
    if (!data || !Number.isInteger(data.sequence) || data.sequence <= sequence) return;
    // During a reload, a playback tick can arrive before the full project snapshot.
    if (!project && !data.project) return;
    if (data.project && data.reuseAssets) {
      // A new or reconnected window may have missed the full snapshot.
      if (!project?.edits.assets || data.revision !== revision + 1) { send('ready'); return; }
      data.project.edits.assets = project.edits.assets;
    }
    const relabel = isLocale(data.locale) && data.locale !== locale;
    if (relabel) {
      syncPreviewLocale(data.locale);
      renderer?.canvas.setAttribute('aria-label', tr('preview.detachedFrame'));
      if (statusLabel) status.textContent = statusLabel();
      lastTime = -1;
    }
    if (relabel || state?.playing !== data.playing || disconnected || data.project) dismissContextMenu();
    if (relabel || state?.playing !== data.playing) setPlayButton(play, data.playing);
    if (state?.durationMs !== data.durationMs) seek.max = String(data.durationMs);
    if (!state || disconnected) previous.disabled = next.disabled = play.disabled = seek.disabled = object.disabled = false;
    seen = performance.now(); sequence = data.sequence; state = data;
    if (disconnected && renderer) showStatus(() => tr('preview.mainAudio'));
    disconnected = false;
    seek.value = String(data.timeMs);
    root.querySelector('output')!.textContent = tr('unit.shortSeconds', { value: (data.timeMs / 1000).toFixed(3) });
    const selected = data.selectedOverlayId ? overlayKey(data.selectedOverlayId) : data.selectedObjectId || '';
    if (relabel || data.project && data.revision !== revision) {
      const source: Project = data.project ?? project!;
      const overlays = (source.edits.overlays || []).map((o, i) =>
        new Option(o.kind === 'text' ? o.text.slice(0, 24) || tr('overlay.text') : tr('preview.image', { index: i + 1 }), overlayKey(o.id)));
      object.replaceChildren(new Option(tr('common.none'), ''), ...overlays, ...source.objects.filter(o => o.kind !== 'audio').map(o => new Option(objectName(o), o.id)));
    }
    if (object.value !== selected) object.value = selected;
    // A refused drag gets a full snapshot at the same revision. Discard the
    // temporary pose even when the playhead has not moved.
    if (data.project && committing) {
      committing = false;
      lastTime = -1;
    }
    if (data.project && data.revision !== revision) {
      revision = data.revision; project = data.project; lastTime = -1;
      job?.abort(); selection?.dispose(); selection = undefined; renderer?.dispose(); renderer = undefined;
      const active = new AbortController(); job = active;
      if (!frame.firstChild) showStatus(() => tr('preview.preparing'));
      try {
        const view = await createVideoRenderer(project!, project!.output, data.chesscom, active.signal);
        if (active.signal.aborted) { view.dispose(); return; }
        renderer = view; view.canvas.setAttribute('aria-label', tr('preview.detachedFrame')); frame.replaceChildren(view.canvas);
        if (project!.edits.overlays?.length) selection = attachOverlaySelection(frame, view, {
          autoKey: () => !!state?.autoKey,
          available: () => !disconnected && !committing && !active.signal.aborted,
          select: (id, drag, frameTime) => send(drag ? 'transform' : 'overlay', id, frameTime),
          commit: (id, pose) => { committing = true; send('commit-transform', { id, pose }); return true; },
        }, view.canvas);
        showStatus(() => tr('preview.mainAudio')); draw();
      } catch (error) {
        if (!active.signal.aborted) { frame.replaceChildren(); showStatus(() => tr('preview.failed', { error: String(error) })); }
      }
    } else {
      // If several messages arrive during one repaint, draw the newest one only.
      if (data.playing) {
        if (!pendingFrame) pendingFrame = requestAnimationFrame(() => { pendingFrame = 0; draw(); });
      } else {
        cancelAnimationFrame(pendingFrame); pendingFrame = 0;
        draw();
      }
    }
  };
  play.onclick = () => send('playing', !state?.playing);
  seek.oninput = () => send('seek', seek.valueAsNumber);
  object.onchange = () => {
    const item = project?.edits.overlays?.find(o => overlayKey(o.id) === object.value);
    if (item) send('overlay', item.id);
    else send('select', object.value);
  };
  previous.onclick = () => send('step', -1);
  next.onclick = () => send('step', 1);
  returnButton.onclick = closePreview;
  frame.oncontextmenu = event => showPreviewMenu(event, {
    playing: !!state?.playing, disabled: play.disabled,
    toggle: () => play.click(), start: () => send('seek', 0),
    step: direction => send('step', direction), returnToEditor: closePreview,
  });
  const timer = setInterval(() => {
    if (!project) send('ready');
    if (performance.now() - seen > 6000) {
      if (!disconnected) dismissContextMenu();
      disconnected = true; showStatus(() => tr('preview.disconnected'));
      previous.disabled = next.disabled = play.disabled = seek.disabled = object.disabled = true;
    }
  }, 2000);
  // Reload also fires pagehide. Only Tauri's window destruction event restores the docked panel.
  window.addEventListener('pagehide', () => { clearInterval(timer); cancelAnimationFrame(pendingFrame); job?.abort(); selection?.dispose(); renderer?.dispose(); channel.close(); }, { once: true });
  send('ready');
}
