import { tr } from '../lib/i18n.ts';
import type { ScheduledAudio } from '../lib/audio-stretch.ts';
import type { Project, VideoSettings } from '../lib/types.ts';
import { createVideoRenderer } from '../lib/video.ts';
import { createPlayback, frameTime, livePreviewTime } from '../lib/playback.ts';
import { exportSpan } from '../lib/work-area.ts';
import { soundBuffers, scheduleSounds, type SoundBuffers } from '../lib/audio.ts';
import { projectSounds } from '../lib/project.ts';
import { setPlayButton } from './ui/dom-button';

export function createVideoPreview(root: HTMLElement) {
  const frame = root.querySelector<HTMLElement>('.video-preview-frame')!;
  const play = root.querySelector<HTMLButtonElement>('#videoPreviewPlay')!;
  const replay = root.querySelector<HTMLButtonElement>('#videoPreviewReplay')!;
  const seek = root.querySelector<HTMLInputElement>('#videoPreviewSeek')!;
  const clock = root.querySelector<HTMLOutputElement>('#videoPreviewTime')!;
  clock.value = tr('unit.clock', { current: '0.000', total: '0.000' });
  const status = root.querySelector<HTMLElement>('.video-preview-status')!;
  let job: AbortController | null = null, renderer: Awaited<ReturnType<typeof createVideoRenderer>> | null = null;
  let playback: ReturnType<typeof createPlayback> | null = null, audio: AudioContext | null = null;
  let sources: ScheduledAudio[] = [], buffers: SoundBuffers | null = null;
  let currentProject: Project | null = null;
  let settings: VideoSettings, chesscom = false, pending = false, epoch = 0;
  let ranged = false, origin = 0;
  const stopSources = () => { for (const source of sources) { try { source.stop(); } catch { /* Already ended. */ } } sources = []; };
  const playLabel = () => setPlayButton(play, pending || !!playback?.playing, tr('video.preview'));
  const stop = () => { ++epoch; pending = false; stopSources(); playback?.pause(); playLabel(); };
  const dispose = (message = '') => {
    stop(); job?.abort(); job = null; renderer?.dispose(); renderer = null; playback = null; currentProject = null;
    if (audio) void audio.close().catch(() => {}); audio = null; buffers = null;
    frame.replaceChildren(); play.disabled = replay.disabled = seek.disabled = true;
    root.setAttribute('aria-busy', 'false'); status.hidden = !message; status.textContent = message;
  };
  seek.oninput = () => { stop(); playback?.seek(seek.valueAsNumber); };
  replay.onclick = () => { stop(); playback?.seek(0); };
  play.onclick = async () => {
    if (pending || playback?.playing) { stop(); return; }
    if (!playback || !renderer || !job) return;
    const active = job, token = ++epoch;
    if (playback.time >= Number(seek.max)) playback.seek(0);
    pending = true; playLabel();
    try {
      if (settings.sound) {
        audio ||= new AudioContext();
        const [, loaded] = await Promise.all([audio.resume(), buffers || soundBuffers(renderer.project, active.signal)]);
        if (active.signal.aborted || token !== epoch) return;
        buffers = loaded;
      }
      if (active.signal.aborted || token !== epoch) return;
      playback.play();
    } catch (error) {
      if (!active.signal.aborted && token === epoch) { status.hidden = false; status.textContent = tr('video.previewPlaybackFailed', { error: error instanceof Error ? error.message : error }); }
    } finally { if (token === epoch) { pending = false; playLabel(); } }
  };
  return { dispose, async update(project: Project, output: VideoSettings, useChesscom: boolean, useRange: boolean, initialTime?: number) {
    if (initialTime === undefined && project === currentProject && useRange === ranged && useChesscom === chesscom && JSON.stringify(output) === JSON.stringify(settings)) return;
    const time = initialTime ?? (ranged === useRange ? origin + (playback?.time ?? Number(seek.value)) * (settings?.speed ?? 1) : 0);
    ranged = useRange;
    dispose(); currentProject = project; settings = { ...output }; chesscom = useChesscom;
    const active = new AbortController(); job = active;
    root.setAttribute('aria-busy', 'true'); status.hidden = false; status.textContent = tr('video.preparing');
    try {
      const view = await createVideoRenderer(project, settings, chesscom, active.signal);
      if (active.signal.aborted) { view.dispose(); return; }
      renderer = view; view.canvas.setAttribute('role', 'img'); view.canvas.setAttribute('aria-label', tr('video.previewOutput'));
      const span = exportSpan(view.schedule, settings, useRange ? view.project.edits.workArea : undefined);
      origin = span.start;
      frame.replaceChildren(view.canvas); seek.max = String(span.duration);
      let lastTime = -1;
      playback = createPlayback({ duration: span.duration,
        now: () => audio?.state === 'running' ? audio.currentTime * 1000 : performance.now(),
        sample(at) {
          const relative = livePreviewTime(at, !!playback?.playing, settings.fps, span.duration);
          const sampled = origin / settings.speed + (useRange ? Math.min(relative, frameTime(span.frames - 1, settings.fps)) : relative);
          if (sampled !== lastTime) { view.render(sampled); lastTime = sampled; }
          seek.value = String(at);
          clock.value = tr('unit.clock', { current: (at / 1000).toFixed(3), total: (span.duration / 1000).toFixed(3) });
        },
        onStart(from, _until, speed, anchor) {
          stopSources();
          if (settings.sound && audio && buffers) sources = scheduleSounds(audio, projectSounds(view.project), origin + from * settings.speed, span.end, buffers, speed * settings.speed, anchor / 1000);
        },
        onState(playing) { if (!playing) stopSources(); playLabel(); },
      });
      playback.seek(useRange && time >= span.end ? 0 : (time - origin) / settings.speed);
      play.disabled = replay.disabled = seek.disabled = false; status.hidden = true;
    } catch (error) {
      if (!active.signal.aborted) dispose(tr('video.previewFailed', { error: error instanceof Error ? error.message : error }));
    } finally { if (job === active) root.setAttribute('aria-busy', 'false'); }
  } };
}
