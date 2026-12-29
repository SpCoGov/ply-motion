import { boardGrid, gridFills, paintNode, paintTransform } from './board-paint.ts';
import { tr } from './i18n.ts';
import type { Move, Game, Outcome, VideoSettings, AnimationPlan, TimelineDriver, BoardElement, Project, Scene, SoundCue, NagId } from './types.ts';
export type VideoSchedule = ReturnType<typeof videoSchedule>;
export type VideoExportMetrics = { fps: number; speed: number; remainingSeconds: number | null };
import { createSequenceScene } from './animation.ts';
import { buildAnimationPlan, timelineTime } from './animation-plan.ts';
import { renderBoard, pieceSource } from './board.ts';
import { nagImage, STATUS_NAGS } from './glyphs.ts';
import { winPct, formatEval } from './review.ts';
import { timeMap, locateTime, frameTime } from './playback.ts';
import { layerRecorder, premiereAudio, type Detail } from './premiere-layers.ts';
import { premiereTimeline } from './premiere.ts';
import { exportSpan } from './work-area.ts';
import { editedProject, applyVisuals } from './editing.ts';
import { projectGame, projectPlans, projectSounds, projectTimeMap } from './project.ts';
import { soundBuffers, scheduleSounds } from './audio.ts';
import { COMPOSITION, activeOverlays, frameOverlays, measureOverlay, type FrameSize, type OverlayLayout } from './creation.ts';
import { OVERLAY_FONT, canvasFont, formattedRanges } from './text-format.ts';
import type { Composition, Overlay } from './types.ts';
import { boardSquareStyle, cloneEdits, usedMediaIds } from './assets.ts';
import { previewBoardColors, previewText, type ColorPreview } from './color-preview.ts';
import { exportDurationError, videoSettings } from './video-settings.ts';
export { videoSettings } from './video-settings.ts';

export function videoSchedule(moves: Move[], outcome: Outcome | null, settings: VideoSettings, plans: AnimationPlan[] | null = null, audio: SoundCue[] = [], endMs = 0) {
  if (!moves.length) throw new Error(tr('video.noMoves'));
  if (settings.showEvaluation && moves.some(move => !Number.isFinite(move.cpWhite)))
    throw new Error(tr('video.analyzeFirst'));
  const resolved = plans || moves.map((move, i) => buildAnimationPlan(move, { outcome: i === moves.length - 1 ? outcome : null }));
  const { ranges, duration } = timeMap(resolved, settings.speed, Math.max(endMs, ...audio.map(c => c.at + c.durationMs)));
  const clips = moves.map((move, i) => {
    const plan = resolved[i];
    return { start: ranges[i].start, duration: ranges[i].end - ranges[i].start,
      land: ranges[i].start + timelineTime(plan.events.find(e => e.type === 'land')!.at, settings.speed), move };
  });
  // Include the final settled position without adding a hold between moves.
  return { clips, sounds: audio.map(c => ({ ...c, at: c.at / settings.speed, durationMs: c.durationMs / settings.speed })), frames: Math.ceil(duration * settings.fps / 1000) + 1, duration };
}

// Sample video time, so seeking and slow encoding produce the same eased score.
export function videoEvaluation(schedule: VideoSchedule, time: number, initial: Partial<Move> | null = null, speed = 1) {
  let index = -1;
  for (let i = 0; i < schedule.clips.length && schedule.clips[i].land <= time; i++) index = i;
  const from = index > 0 ? schedule.clips[index - 1].move : initial;
  const to = index >= 0 ? schedule.clips[index].move : initial;
  const duration = index < 0 ? 0 : Math.min(350 / speed,
    (schedule.clips[index + 1]?.land ?? schedule.duration) - schedule.clips[index].land);
  const t = index < 0 || duration <= 0 ? 1 : Math.max(0, Math.min(1, (time - schedule.clips[index].land) / duration));
  const eased = 1 - (1 - t) ** 3;
  const white = (move: Partial<Move> | null) => move?.mateWhite != null ? (move.mateWhite > 0 ? 1 : 0)
    : move?.cpWhite == null ? .5 : winPct(move.cpWhite) / 100;
  const cp = from?.cpWhite != null && to?.cpWhite != null && from.mateWhite == null && to.mateWhite == null && !to.san?.endsWith('#')
    ? from.cpWhite + (to.cpWhite - from.cpWhite) * eased : to?.cpWhite ?? null;
  return { cp, white: white(from) + (white(to) - white(from)) * eased,
    label: formatEval(to ? { ...to, cpWhite: cp ?? undefined } : null) };
}

export function exportMetrics(done: number, total: number, elapsedMs: number, videoFps: number): VideoExportMetrics | null {
  if (done <= 0 || elapsedMs <= 0 || !Number.isFinite(elapsedMs)) return null;
  const fps = done * 1000 / elapsedMs;
  return { fps, speed: fps / videoFps, remainingSeconds: Math.max(0, total - done) / fps };
}

// A single frame grid spans the whole game. Slow rendering never drops frames
// or changes the timing of a move, a path, a badge, or a sound.
export function frameTimeline(fps: number, clock: { frame: number; elapsed: number }, capture: (frame: number) => Promise<unknown>): TimelineDriver {
  return async (events, duration, { signal, dispatch, seek }) => {
    let eventIndex = 0;
    const advance = (time: number) => {
      while (eventIndex < events.length && events[eventIndex].at <= time) dispatch(events[eventIndex++]);
      seek!(time);
    };
    while (clock.frame * 1000 / fps < clock.elapsed + duration - 1e-7) {
      signal?.throwIfAborted();
      advance(clock.frame * 1000 / fps - clock.elapsed);
      await capture(clock.frame);
      clock.frame++;
    }
    signal?.throwIfAborted();
    advance(duration);
    clock.elapsed += duration;
    return true;
  };
}

export function pcmWave(samples: Float32Array | number[], sampleRate = 48000, right?: Float32Array) {
  if (right && right.length !== samples.length) throw new Error(tr('video.channelMismatch'));
  const channels = right ? 2 : 1, stride = 2 * channels;
  const bytes = new Uint8Array(44 + samples.length * stride), view = new DataView(bytes.buffer);
  const tag = (at: number, text: string) => [...text].forEach((ch, i) => view.setUint8(at + i, ch.charCodeAt(0)));
  tag(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE'); tag(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate * stride, true);
  view.setUint16(32, stride, true); view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, samples.length * stride, true);
  const pcm = (v: number) => Math.round(Math.min(1, Math.max(-1, v)) * (v < 0 ? 32768 : 32767));
  for (let i = 0, index = 44; i < samples.length; i++, index += stride) {
    view.setInt16(index, pcm(samples[i]), true);
    if (right) view.setInt16(index + 2, pcm(right[i]), true);
  }
  return bytes;
}

async function soundtrack(schedule: Pick<ReturnType<typeof exportSpan>, 'start' | 'end' | 'frames'>, settings: VideoSettings,
  signal: AbortSignal, cues: SoundCue[], buffers: Awaited<ReturnType<typeof soundBuffers>>, forceStereo = false) {
  // Keep the compact mono export for the built-in move cues and silent ranges.
  const stereo = forceStereo || cues.some(c => !c.muted && c.assetId && c.at < schedule.end && c.at + c.durationMs > schedule.start &&
    (buffers[c.assetId]?.numberOfChannels ?? 1) > 1);
  const ctx = new OfflineAudioContext(stereo ? 2 : 1, Math.ceil(schedule.frames * 48000 / settings.fps), 48000);
  scheduleSounds(ctx, cues, schedule.start, schedule.end, buffers, settings.speed);
  const rendered = await ctx.startRendering(); signal?.throwIfAborted();
  return pcmWave(rendered.getChannelData(0), 48000, stereo ? rendered.getChannelData(1) : undefined);
}

// Follow the UI language for generated captions. Keep authored text in its project font.
let captionFamily: string;
const captionFont = () => captionFamily ??= getComputedStyle(document.body).fontFamily;

async function loadImages(chesscom: boolean, signal: AbortSignal, project: Project) {
  const sources = new Set<string>();
  for (const side of ['w', 'b']) for (const piece of 'pnbrqk') sources.add(pieceSource(piece, side, chesscom, project));
  for (const tone of ['light', 'dark'] as const) { const texture = boardSquareStyle(project, tone).texture; if (texture) sources.add(texture); }
  const used = usedMediaIds(project.edits);
  for (const asset of project.edits.assets || []) if (used.has(asset.id) && asset.kind === 'image' && asset.source.kind === 'embedded') sources.add(asset.source.data);
  const includeIcon = (id: NagId) => {
    const src = nagImage(id);
    if (src) sources.add(src);
  };
  for (const plan of projectPlans(project)) if (plan.cls) includeIcon(plan.cls);
  includeIcon('gift');
  for (const icon of ['win', 'loss', 'draw'] as const) includeIcon(STATUS_NAGS[icon]);
  const images = new Map<string, HTMLImageElement>();
  await Promise.all([...sources].map(async src => {
    const image = new Image(); image.src = src;
    await image.decode().catch(() => { throw new Error(tr('video.imageFailed', { source: src.startsWith('data:') ? tr('media.customImage') : src })); });
    signal?.throwIfAborted(); images.set(image.src, image);
  }));
  const fonts = new Set([`600 40px ${OVERLAY_FONT}`, `600 40px ${captionFont()}`]);
  for (const o of project.edits.overlays || []) if (o.kind === 'text') {
    for (const { style } of formattedRanges(o)) fonts.add(canvasFont(style, 40));
  }
  await Promise.all([...fonts].map(font => document.fonts.load(font)));
  await document.fonts.ready;
  return images;
}

// Paint only the board primitives already produced by the live renderer. WAAPI
// computes transforms/easing; this does not maintain a second animation model.
const boardLayers = new WeakMap<CanvasRenderingContext2D, HTMLCanvasElement>();

type FrameLayers = Pick<NonNullable<ReturnType<typeof frameOverlays>>, 'z' | 'paintBefore'>;
export function paintBoard(ctx: CanvasRenderingContext2D, board: BoardElement, images: Map<string, HTMLImageElement>,
  position?: () => void, screen?: FrameLayers) {
  const style = (el: HTMLElement) => getComputedStyle(el);
  const root = style(board);
  if (root.display === 'none' || root.visibility === 'hidden' || Number(root.opacity) === 0) return;
  const grouped = root.filter && root.filter !== 'none' || Number(root.opacity) !== 1;
  const output = ctx;
  let layer: HTMLCanvasElement | undefined;
  if (grouped) {
    layer = boardLayers.get(output);
    if (!layer) { layer = document.createElement('canvas'); boardLayers.set(output, layer); }
    if (layer.width !== output.canvas.width || layer.height !== output.canvas.height) {
      layer.width = output.canvas.width; layer.height = output.canvas.height;
    }
    const target = layer.getContext('2d');
    if (!target) throw new Error(tr('video.compositeCanvas'));
    ctx = target;
  }
  const beginPass = () => {
    output.save();
    position?.();
    if (layer) {
      ctx.resetTransform(); ctx.clearRect(0, 0, layer.width, layer.height);
      ctx.setTransform(output.getTransform()); ctx.globalAlpha = 1; ctx.filter = 'none';
    }
    ctx.save(); paintTransform(ctx, root, board.clientWidth, board.clientHeight);
  };
  const finishPass = () => {
    ctx.restore();
    if (layer) {
      output.resetTransform();
      output.globalAlpha *= Number(root.opacity); output.filter = root.filter || 'none';
      output.drawImage(layer, 0, 0);
    }
    output.restore();
  };
  beginPass();
  try {
  const paint = (ctx: CanvasRenderingContext2D, el: HTMLElement, x: number, y: number) => paintNode(images, ctx, el, x, y);
  // Read each stacking order once. Re-querying computed styles inside the sort
  // is particularly expensive when a sequence retains many annotations.
  const layers: { el: HTMLElement; x: number; y: number; z: number }[] = [];
  const addLayer = (el: HTMLElement, x = 0, y = 0) => {
    layers.push({ el, x: x + el.offsetLeft, y: y + el.offsetTop, z: Number(style(el).zIndex) || 0 });
  };
  const overlays = boardGrid(board, ctx, images, board.dataset.moving === 'true');
  for (const el of [...board.children] as HTMLElement[]) {
    if (el.classList.contains('board-overlay')) continue;
    if (!el.classList.contains('sq')) { addLayer(el); continue; }
    const x = el.offsetLeft, y = el.offsetTop;
    const highlight = el.classList.contains('hl') && getComputedStyle(el, '::after');
    if (highlight && highlight.display !== 'none') {
      const grid = overlays.begin();
      grid.save(); grid.globalAlpha = Number(highlight.opacity); grid.fillStyle = highlight.backgroundColor;
      grid.fillRect(x, y, el.offsetWidth, el.offsetHeight); grid.restore();
    }
    for (const child of [...el.children] as HTMLElement[]) addLayer(child, x, y);
  }
  layers.sort((a, b) => a.z - b.z);
  // The grid is prepared above, but only composited after all underlays.
  // Camera-space marks follow the board. Frame images and text stay outside
  // its transform and clip, including the part that extends past the board.
  const screenBefore = (z: number) => {
    if (!screen || screen.z >= z) return;
    if (z > 0) overlays.flush();
    finishPass();
    try { screen.paintBefore(z); } finally { beginPass(); }
  };
  let next = 0;
  while (next < layers.length && layers[next].z < 0) {
    const { el, x, y, z } = layers[next++];
    screenBefore(z);
    paint(ctx, el, x, y);
  }
  screenBefore(0);
  for (; next < layers.length; next++) {
    const { el, x, y, z } = layers[next];
    screenBefore(z);
    if (el.matches(gridFills)) {
      const s = style(el);
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) continue;
      if ([s.translate, s.rotate, s.scale, s.transform].every(v => !v || v === 'none')) {
        paint(overlays.begin(), el, x, y);
        continue;
      }
    }
    overlays.flush();
    paint(ctx, el, x, y);
  }
  overlays.flush();
  } finally { finishPass(); }
}

export function paintVideoFrame(ctx: CanvasRenderingContext2D, board: BoardElement, images: Map<string, HTMLImageElement>, game: Game, move: Move | null, settings: Pick<VideoSettings, 'width' | 'height'> & Partial<Pick<VideoSettings, 'showNames' | 'showMove' | 'showEvaluation'>>, flip: boolean, evaluation: ReturnType<typeof videoEvaluation> | null = null, composition: Composition = COMPOSITION, screen?: FrameLayers) {
  const { width, height } = settings, baseSize = Math.min(width, height) * .84, size = baseSize * composition.scale;
  const barWidth = Math.max(20, size * .045), gap = size * .02;
  const x = (width - size + (settings.showEvaluation ? gap + barWidth : 0)) / 2 + composition.x * width / 1000, y = (height - size) / 2 + composition.y * height / 1000;
  ctx.fillStyle = composition.background; ctx.fillRect(0, 0, width, height);
  paintBoard(ctx, board, images, () => {
    ctx.translate(x + size / 2, y + size / 2); ctx.rotate(composition.rotation * Math.PI / 180);
    ctx.translate(-size / 2, -size / 2); ctx.scale(size / 640, size / 640);
    if (board.dataset.cameraActive === 'true') { ctx.beginPath(); ctx.rect(0, 0, 640, 640); ctx.clip(); }
  }, screen);
  const fontSize = Math.max(12, Math.round(Math.min(width, height) * .02));
  // Keep the minimum-size text centered in the available margin on small canvases.
  const labelOffset = Math.min(fontSize * 1.7, (height - baseSize) / 4);
  const topLabel = y - labelOffset, bottomLabel = y + size + labelOffset;
  ctx.font = `600 ${fontSize}px ${captionFont()}`; ctx.fillStyle = '#e9efeb'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  if (settings.showNames !== false) {
    ctx.fillText(game.headers[flip ? 'White' : 'Black'] || tr(flip ? 'chess.white' : 'chess.black'), x, topLabel, size);
    ctx.fillText(game.headers[flip ? 'Black' : 'White'] || tr(flip ? 'chess.black' : 'chess.white'), x, bottomLabel, size * (settings.showMove === false ? 1 : .55));
  }
  if (settings.showMove !== false) {
    const label = move ? `${move.moveNo}${move.color === 'w' ? '.' : '...'} ${move.san}` : '';
    ctx.textAlign = 'right'; ctx.fillStyle = '#b9e583'; ctx.fillText(label, x + size, bottomLabel, size * .4);
  }
  if (settings.showEvaluation) {
    const barX = x - gap - barWidth, white = evaluation?.white ?? .5;
    ctx.fillStyle = '#3a3835'; ctx.fillRect(barX, y, barWidth, size);
    ctx.fillStyle = '#f8f8f8'; ctx.fillRect(barX, y + (flip ? 0 : size * (1 - white)), barWidth, size * white);
    const whiteAhead = white >= .5, labelTop = whiteAhead ? flip : !flip, scoreFont = Math.max(8, Math.round(barWidth * .38));
    ctx.font = `700 ${scoreFont}px ${captionFont()}`; ctx.textAlign = 'center';
    ctx.fillStyle = whiteAhead ? '#262522' : '#f8f8f8';
    ctx.fillText(evaluation?.label ?? '—', barX + barWidth / 2, labelTop ? y + scoreFont : y + size - scoreFont, barWidth - 2);
  }
  ctx.textAlign = 'left';
  screen?.paintBefore(Infinity);
}

export function overlayPicker(canvas: FrameSize, active: () => { o: Overlay; z: number }[] | undefined,
  measure: (o: Overlay) => OverlayLayout, paint: (target: CanvasRenderingContext2D, layers: FrameLayers) => void) {
  let sample: CanvasRenderingContext2D | null = null;
  return (x: number, y: number) => {
    const items = active();
    if (!items?.length || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const { o, z } = items[i], box = measure(o);
      if (!box.contains(x, y)) continue;
      if (!sample) {
        const pixel = document.createElement('canvas');
        pixel.width = pixel.height = 1;
        sample = pixel.getContext('2d', { willReadFrequently: true });
        if (!sample) return null;
      }
      if (o.kind === 'image' && !box.contains(x, y, sample)) continue;
      // Replay just the pointer's pixel. Clear at the candidate's layer so
      // the remaining alpha measures coverage by the board, pieces and marks
      // in front of it, including their camera transforms and clipping.
      const probe = sample;
      probe.save();
      try {
        probe.translate(-Math.floor(x), -Math.floor(y));
        let pending = true;
        const layers: FrameLayers = {
          get z() { return pending ? z : Infinity; },
          paintBefore(limit) {
            if (!pending || z >= limit) return;
            pending = false;
            probe.save(); probe.resetTransform(); probe.clearRect(0, 0, 1, 1); probe.restore();
          },
        };
        paint(probe, layers);
        layers.paintBefore(Infinity);
        return probe.getImageData(0, 0, 1, 1).data[3] === 255 ? null : o;
      } finally { probe.restore(); }
    }
    return null;
  };
}

// The export dialog and encoder sample the same scene and finished-video layout.
export async function createVideoRenderer(project: Project, settings: VideoSettings, chesscom: boolean, signal: AbortSignal, mode: 'preview' | 'export' = 'preview') {
  const { edits, ...base } = project;
  const snapshot = { ...structuredClone(base), edits: cloneEdits(edits) }, effective = editedProject(snapshot);
  const source = projectGame(snapshot), plans = projectPlans(snapshot), moves = plans.map(plan => plan.move), flip = snapshot.output.flip;
  // Keep an in-flight movie in one language. Never write generated names to the
  // cached game shared with the editor and live previews.
  const game = mode === 'preview' ? source : { ...source, headers: {
    ...source.headers, White: source.headers.White || tr('chess.white'), Black: source.headers.Black || tr('chess.black'),
  } };
  settings = videoSettings(settings);
  const schedule = videoSchedule(moves, game.outcome, settings, plans, projectSounds(snapshot), projectTimeMap(snapshot).duration);
  const first = snapshot.analysis?.review.moves[0];
  const initialScore = first ? { cpWhite: first.bestCpWhite, mateWhite: first.bestMateWhite } : null;
  const map = timeMap(plans, settings.speed, schedule.duration * settings.speed);
  const images = await loadImages(chesscom, signal, snapshot); signal.throwIfAborted();
  const board = document.createElement('div'); board.className = 'export-board'; board.setAttribute('aria-hidden', 'true'); document.body.append(board);
  const canvas = document.createElement('canvas'); canvas.width = settings.width; canvas.height = settings.height;
  // Keep the same raster path for preview and export. Otherwise repeated
  // PNG readbacks can switch the encoder canvas to software mid-animation
  // and change antialiasing on rotated badges.
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: false });
  let index = -1, scene: Scene | null = null;
  const dispose = () => { scene?.dispose(); scene = null; board.remove(); };
  const initial = () => {
    scene?.dispose(); scene = null; index = -1;
    renderBoard(board, game.startFen, { flip, chesscom, project: snapshot });
    for (const [sq, id] of Object.entries(effective.segments[0].before)) {
      const piece = board.querySelector<HTMLElement>(`[data-sq="${sq}"] .pc`); if (piece) piece.dataset.objectId = id;
    }
  };
  try {
    if (!ctx) throw new Error(tr('video.canvasFailed'));
    initial();
    let screen: ReturnType<typeof frameOverlays>, move: Move | null = null;
    let evaluation: ReturnType<typeof videoEvaluation> | null = null;
    let color: ColorPreview | undefined;
    const paint = (target: CanvasRenderingContext2D, layers?: FrameLayers) =>
      paintVideoFrame(target, board, images, game, move, settings, flip, evaluation, color?.kind === 'background'
        ? { ...snapshot.edits.composition ?? COMPOSITION, background: color.color } : snapshot.edits.composition, layers);

    // The scene and the list here belong to the last painted frame. Pointer
    // events must not reconstruct them using a newer playback time.
    const bounds = new WeakMap<Overlay, ReturnType<typeof measureOverlay>>();
    const measure = (o: Overlay) => {
      if (!bounds.has(o)) bounds.set(o, measureOverlay(ctx, snapshot, images, o));
      return bounds.get(o)!;
    };
    const overlayBounds = (id: string) => {
      const item = screen?.items.find(({ o }) => o.id === id);
      return item && measure(item.o);
    };
    const overlayAt = overlayPicker(canvas, () => screen?.items, measure, paint);
    let overlayTime = 0;
    const previewOverlay = (draft?: Overlay) => {
      screen = frameOverlays(activeOverlays(snapshot, overlayTime, draft ?? previewText(snapshot, color, overlayTime)), measure);
      paint(ctx, screen);
    };
    const previewColor = (value?: ColorPreview) => {
      previewBoardColors(board, snapshot, value, color);
      color = value;
      previewOverlay();
    };
    return { canvas, board, images, game, current: () => ({ move, evaluation, screen }), schedule, project: snapshot, dispose, measure, previewOverlay, previewColor, overlayBounds, overlayAt,
      frameTime: () => overlayTime, render(time: number) {
      signal.throwIfAborted();
      const at = locateTime(map, time);
      const begun = at.time > map.ranges[0].start;
      if (begun) {
        if (index !== at.index) {
          scene?.dispose(); index = at.index;
          scene = createSequenceScene(board, plans, effective.segments, index, { flip, chesscom, project: snapshot });
        }
        scene!.seek(Math.max(0, at.local * settings.speed));
      } else if (scene) initial();
      applyVisuals(board, effective, at.time * settings.speed);
      move = begun ? moves[at.index] : null;
      evaluation = settings.showEvaluation ? videoEvaluation(schedule, at.time, initialScore, settings.speed) : null;
      overlayTime = at.time * settings.speed;
      if (color) previewBoardColors(board, snapshot, color);
      previewOverlay();
    } };
  } catch (error) { dispose(); throw error; }
}

const ffmpegPathKey = 'plymotion.ffmpeg.path';
export function getFfmpegPath() {
  try { return localStorage.getItem(ffmpegPathKey) || ''; } catch { return ''; }
}
export function saveFfmpegPath(path: string) { localStorage.setItem(ffmpegPathKey, path.trim()); }

export async function exportVideo({ project, settings, useRange = false, chesscom, signal, onProgress, premiere }: {
  project: Project; settings: VideoSettings; useRange?: boolean; chesscom: boolean; signal: AbortSignal;
  premiere?: { name: string; script: boolean; detail?: Detail; onAccepted?: () => void };
  onProgress: (value: number, label: () => string, metrics?: VideoExportMetrics | null) => void;
}): Promise<string | null> {
  const invoke = window.__TAURI__.core.invoke;
  const path = getFfmpegPath() || null;
  settings = videoSettings(settings);
  onProgress(0, () => tr('video.preparingPieces'));
  const renderer = await createVideoRenderer(project, settings, chesscom, signal, 'export'), { canvas } = renderer;
  const schedule = exportSpan(renderer.schedule, settings, useRange ? renderer.project.edits.workArea : undefined);
  const { width, height, fps, crf, bitrate, sound } = settings;
  let id: string | null = null;
  const cancel = () => { if (id) void invoke('cancel_video_export', { id }).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    const limit = exportDurationError(schedule.duration);
    if (limit) throw new Error(limit);
    const timeline = premiere === undefined ? undefined :
      premiereTimeline(premiere.name, renderer.project, renderer.schedule, schedule, settings, premiere.script);
    id = await invoke<string | null>('start_video_export', { path, ...(timeline && { premiere: premiere?.detail ? { ...timeline.sequence, native: true } : timeline.sequence }),
      settings: { width, height, fps, crf, bitrate, sound: sound && !timeline, frames: schedule.frames } });
    if (!id) return null;
    signal.throwIfAborted();
    premiere?.onAccepted?.();
    const exportId = id;
    const writeData = (kind: string, data: ArrayBuffer | Uint8Array) => {
      signal.throwIfAborted();
      return invoke('write_video_data', data, { headers: { 'x-export-id': exportId, 'x-export-kind': kind } });
    };
    const layers = premiere?.detail && layerRecorder(renderer, settings, premiere.detail, writeData);
    signal.throwIfAborted();
    if (sound && (!timeline || timeline.renders.length)) {
      onProgress(0, () => tr('video.renderingAudio'));
      const buffers = await soundBuffers(renderer.project, signal);
      const write = (audio: Uint8Array) => writeData('audio', audio);
      if (timeline) {
        for (const [index, { start, end, cue }] of timeline.renders.entries()) {
          signal.throwIfAborted();
          onProgress(0, () => tr('premiere.audio', { current: index + 1, total: timeline.renders.length }));
          const from = schedule.start + frameTime(start, fps) * settings.speed;
          const span = { start: from, end: schedule.end, frames: end - start };
          const mix = await soundtrack(span, settings, signal, [cue], buffers, true);
          await write(mix);
          if (layers) {
            const clean = cue.volumeKeys?.length || cue.fadeInMs || cue.fadeOutMs || (cue.volume ?? 1) !== 1
              ? await soundtrack(span, settings, signal, [{ ...cue, volume: 1, volumeKeys: [], fadeInMs: 0, fadeOutMs: 0 }], buffers, true) : mix;
            await writeData('stem/' + (index + 1), clean);
          }
        }
      } else {
        await write(await soundtrack(schedule, settings, signal, projectSounds(renderer.project), buffers));
      }
    }
    signal.throwIfAborted();
    // Count rendering, PNG conversion and encoder backpressure, excluding setup and the save dialog.
    const started = performance.now();
    onProgress(0, () => tr('video.startingFrames', { total: schedule.frames }));
    const capture = async (frame: number) => {
      signal.throwIfAborted();
      renderer.render(schedule.start / settings.speed + frameTime(frame, fps));
      if (layers) await layers.capture(frame);
      const png = await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error(tr('video.frameFailed'))), 'image/png'));
      signal.throwIfAborted();
      await writeData('frame', await png.arrayBuffer());
      const metrics = exportMetrics(frame + 1, schedule.frames, performance.now() - started, fps);
      onProgress((frame + 1) / schedule.frames, () => tr('video.frames', { current: frame + 1, total: schedule.frames }), metrics);
    };
    for (let frame = 0; frame < schedule.frames; frame++) await capture(frame);
    if (layers && timeline) {
      const { name, beats, video: moves } = timeline.sequence;
      const manifest = { ...layers.finish(schedule.frames), name, beats, moves,
        audio: premiereAudio(timeline, schedule.start, settings) };
      await writeData('manifest', new TextEncoder().encode(JSON.stringify(manifest)));
    }
    const metrics = exportMetrics(schedule.frames, schedule.frames, performance.now() - started, fps);
    signal.throwIfAborted(); onProgress(1, () => tr('video.packaging'), metrics ? { ...metrics, remainingSeconds: null } : null);
    return await invoke<string>('finish_video_export', { id });
  } catch (error) {
    if (id) await invoke('cancel_video_export', { id }).catch(() => {});
    if (signal.aborted) throw signal.reason;
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel); renderer.dispose();
  }
}
