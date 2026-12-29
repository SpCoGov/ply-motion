import { tr, subscribeLocale } from '../lib/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { getCurrentProject } from '../app/state.ts';
import { seekTime, stepPreviewFrame, togglePlaying } from '../app/transport.ts';
import { openVideoExport } from '../app/video-export.ts';
import { PlayButton } from './play-button';
import { createVideoRenderer } from '../lib/video.ts';
import { livePreviewTime } from '../lib/playback.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { showPreviewMenu } from './ui/preview-menu';
import { attachOverlaySelection } from './preview-selection';
import { editorOverlayActions } from './overlay-actions';
import { previewColor } from './ui/color-field';
import { usePanelMinimumWidth } from './workspace-layout';

export function CameraPreview({ api }: IDockviewPanelProps) {
  usePanelMinimumWidth(api);
  const project = useEditor(s => s.project), chesscom = useEditor(s => s.chesscom);
  const [visible, setVisible] = useState(api.isVisible);
  const [status, setStatus] = useState<'preparing' | { error: unknown } | null>(null);
  const frame = useRef<HTMLDivElement>(null), clock = useRef<HTMLOutputElement>(null);
  useEffect(() => { const event = api.onDidVisibilityChange(() => setVisible(api.isVisible)); return () => event.dispose(); }, [api]);
  useEffect(() => {
    if (!visible) { frame.current?.replaceChildren(); return; }
    const job = new AbortController(), host = frame.current!;
    let renderer: Awaited<ReturnType<typeof createVideoRenderer>> | undefined, lastTime = -1;
    let selection: ReturnType<typeof attachOverlaySelection> | undefined;
    const settings = project.output;
    const draw = () => {
      if (!renderer || job.signal.aborted || !clock.current || !host.isConnected) return;
      const state = useEditor.getState(), time = state.timeMs / settings.speed;
      const sample = livePreviewTime(time, state.playing, settings.fps, renderer.schedule.duration);
      clock.current.value = tr('unit.clock', { current: (state.timeMs / 1000).toFixed(3), total: (state.durationMs / 1000).toFixed(3) });
      try {
        if (sample !== lastTime) {
          renderer.render(sample); lastTime = sample;
          renderer.canvas.dataset.timeMs = String(sample * settings.speed);
        }
        selection?.sync(state.overlayRequest?.id ?? null, state.playing);
      } catch (error) { job.abort(); selection?.dispose(); host.replaceChildren(); renderer.dispose(); setStatus({ error }); }
    };
    if (!host.firstChild) setStatus('preparing');
    const unsubscribe = useEditor.subscribe(draw);
    const unsubscribeLanguage = subscribeLocale(() => {
      if (!renderer || job.signal.aborted) return;
      renderer.canvas.setAttribute('aria-label', tr('camera.output'));
      lastTime = -1;
      draw();
    });
    const unsubscribeColor = previewColor.subscribe(({ draft }) => {
      // The final change can already be rebuilding the renderer. Leave the
      // last painted draft visible until its committed replacement arrives.
      if (!renderer || job.signal.aborted || useEditor.getState().project !== project) return;
      renderer.previewColor(draft);
      draw();
    });
    // Use the saved source: reapplying edits to an effective snapshot would duplicate copies.
    void createVideoRenderer(getCurrentProject(), settings, chesscom, job.signal).then(view => {
      if (job.signal.aborted) { view.dispose(); return; }
      renderer = view; view.canvas.setAttribute('role', 'img'); view.canvas.setAttribute('aria-label', tr('camera.output'));
      host.replaceChildren(view.canvas);
      if (project.edits.overlays?.length) selection = attachOverlaySelection(host, view, editorOverlayActions(), view.canvas);
      setStatus(null); draw();
      if (previewColor.getState().draft) view.previewColor(previewColor.getState().draft);
    }).catch(error => {
      if (job.signal.aborted) return;
      host.replaceChildren();
      setStatus({ error });
    });
    // Leave the last frame visible until its replacement is ready during typing.
    return () => { job.abort(); unsubscribe(); unsubscribeColor(); unsubscribeLanguage(); selection?.dispose(); renderer?.dispose(); };
  }, [project, chesscom, visible]);
  return <div className="panel-body camera-preview">
    <div className="camera-preview-heading">
      <span>{tr('camera.outputSize', { width: project.output.width, height: project.output.height, fps: project.output.fps })}<span className="camera-preview-caption"> {tr('camera.finalFrame')}</span></span>
      <Button icon="settings" onClick={openVideoExport}>{tr('video.outputSettings')}</Button>
    </div>
    <div ref={frame} className="camera-preview-frame" onContextMenu={event => {
      const { fileBusy, editing, playing } = useEditor.getState();
      if (fileBusy || editing) return;
      showPreviewMenu(event, {
        playing, start: () => seekTime(0), step: stepPreviewFrame,
        toggle: () => { if (useEditor.getState().playing === playing) togglePlaying(); },
        settings: openVideoExport, detach: () => window.dispatchEvent(new Event('plymotion-detach-preview')),
      });
    }} />
    {status && <p className="camera-preview-status" role="status">{status === 'preparing'
      ? tr('camera.preparing') : tr('camera.previewFailed', { error: status.error instanceof Error ? status.error.message : status.error })}</p>}
    <div className="camera-preview-transport">
      <Button icon="first_page" aria-label={tr('camera.goToStart')} onClick={() => seekTime(0)} />
      <Button icon="skip_previous" aria-label={tr('camera.previousFrame')} onClick={() => stepPreviewFrame(-1)} />
      <PlayButton context={tr('panel.cameraPreview')} />
      <Button icon="skip_next" aria-label={tr('camera.nextFrame')} onClick={() => stepPreviewFrame(1)} />
      <output ref={clock} aria-label={tr('camera.previewTime')} />
    </div>
  </div>;
}
