import { activeOverlays, frameOverlays, measureOverlay, type OverlayLayout } from '../lib/creation.ts';
import { boardSquareStyle } from '../lib/assets.ts';
import { overlayPicker, paintBoard } from '../lib/video.ts';
import type { Overlay, Project } from '../lib/types.ts';
import { attachOverlaySelection } from './preview-selection';
import { editorOverlayActions } from './overlay-actions';
import { useEditor } from './store';
import { previewBoardColors, previewText, type ColorPreview } from '../lib/color-preview.ts';
import { previewColor } from './ui/color-field';

// A cropped canvas per active item lets native pieces and grid fills interleave
// with text/images without repainting a second copy of the board each frame.
function tile(id: string) {
  const root = document.createElement('div'), canvas = document.createElement('canvas');
  root.className = 'board-overlay';
  root.dataset.overlayId = id;
  root.setAttribute('aria-hidden', 'true');
  root.append(canvas);
  const target = canvas.getContext('2d')!;
  let last: OverlayLayout | undefined, lastSize = 0;
  const paint = (box: OverlayLayout, size: number, side: number) => {
    if (last === box && lastSize === size) return;
    last = box; lastSize = size;
    const scale = size / side;
    const angle = box.rotation * Math.PI / 180;
    const sin = Math.sin(angle), cos = Math.cos(angle);
    const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
    const x = box.x + cx * cos - cy * sin, y = box.y + cx * sin + cy * cos;
    const w = (Math.abs(box.width * cos) + Math.abs(box.height * sin)) / 2;
    const h = (Math.abs(box.width * sin) + Math.abs(box.height * cos)) / 2;
    const left = Math.max(0, Math.floor((x - w) * scale) - 3);
    const top = Math.max(0, Math.floor((y - h) * scale) - 3);
    const width = Math.min(size, Math.ceil((x + w) * scale) + 3) - left;
    const height = Math.min(size, Math.ceil((y + h) * scale) + 3) - top;
    root.hidden = width <= 0 || height <= 0 || !box.width;
    if (root.hidden) return;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    const percent = (px: number) => px * 100 / size + '%';
    Object.assign(canvas.style, { left: percent(left), top: percent(top), width: percent(width), height: percent(height) });
    target.resetTransform(); target.clearRect(0, 0, width, height);
    target.setTransform(scale, 0, 0, scale, -left, -top);
    box.paint(1, target);
  };
  return { root, paint };
}

function boardView(board: HTMLElement, project: Project, previous?: Map<string, HTMLImageElement>) {
  const host = board.parentElement!;
  const side = project.output.width, canvas = { width: side, height: side };
  const tiles = new Map<string, ReturnType<typeof tile>>();
  const images = new Map<string, HTMLImageElement>(), pending = new Set<HTMLImageElement>();
  const sources = new Map<string, string>();
  const ctx = document.createElement('canvas').getContext('2d')!;
  const layouts = new WeakMap<Overlay, OverlayLayout>();
  let items: ReturnType<typeof activeOverlays> = [];
  let time = 0, draft: Overlay | undefined;
  const measure = (o: Overlay) => {
    if (!layouts.has(o)) layouts.set(o, measureOverlay(ctx, project, images, o, canvas));
    return layouts.get(o)!;
  };
  const paint = (probe: CanvasRenderingContext2D, layers: Parameters<typeof paintBoard>[4]) => {
    if (board.style.filter === 'opacity(0)') return;
    for (const image of board.querySelectorAll('img')) images.set(image.src, image);
    paintBoard(probe, board, images, () => probe.scale(side / board.clientWidth, side / board.clientHeight), layers);
  };
  const overlayAt = overlayPicker(canvas, () => items, measure, paint);
  // Opacity on #board filters all its descendants. Only during a board fade,
  // composite the native passes and independent overlays like the video does.
  // Keep the original DOM available for piece selection and animation.
  ctx.canvas.className = 'board-composite';
  ctx.canvas.setAttribute('aria-hidden', 'true');
  const clearComposite = () => {
    if (!ctx.canvas.parentNode) return;
    board.classList.remove('board-composite-source');
    ctx.canvas.remove();
  };
  const render = () => {
    items = activeOverlays(project, time, draft ?? previewText(project, previewColor.getState().draft, time)).filter(({ o }) => o.kind === 'text' ||
      !!images.get(sources.get(o.assetId!)!)?.naturalWidth);
    const composite = !!items.length && !!board.style.filter && board.style.filter !== 'none';
    const active = new Set(composite ? [] : items.map(({ o }) => o.id));
    for (const [id, layer] of tiles) if (!active.has(id)) { layer.root.remove(); tiles.delete(id); }
    if (composite) {
      const size = Math.min(2048, Math.ceil(board.clientWidth * devicePixelRatio));
      if (ctx.canvas.width !== size || ctx.canvas.height !== size) ctx.canvas.width = ctx.canvas.height = size;
      ctx.setTransform(size / side, 0, 0, size / side, 0, 0);
      ctx.clearRect(0, 0, side, side);
      const layers = frameOverlays(items, measure);
      paint(ctx, layers);
      layers?.paintBefore(Infinity);
      if (ctx.canvas.parentNode !== host) host.append(ctx.canvas);
      board.classList.add('board-composite-source');
      return;
    }
    clearComposite();
    if (!items.length) return;
    // The board panel is a square working surface. Keep screen items upright
    // independently of the native board's position, scale, rotation and flip.
    const [dx, dy = 0] = board.style.translate.split(' ').map(parseFloat);
    const [sx, sy = sx] = board.style.scale.split(' ').map(Number);
    const degrees = parseFloat(board.style.rotate) || 0;
    const inverse = dx || dy || degrees || sx !== 1 || sy !== 1 ?
      `scale(${1 / (sx || 1)},${1 / (sy || 1)}) rotate(${-degrees}deg) translate(${-dx || 0}px,${-dy || 0}px)` : '';
    const size = Math.ceil(Math.min(2048, 4096 / Math.sqrt(items.length), Math.max(512, board.clientWidth * devicePixelRatio)));
    for (const { o, z, alpha } of items) {
      let layer = tiles.get(o.id);
      if (!layer) { layer = tile(o.id); tiles.set(o.id, layer); }
      layer.paint(measure(o), size, side);
      layer.root.style.zIndex = String(z);
      layer.root.style.opacity = String(alpha);
      layer.root.style.transform = inverse;
      if (layer.root.parentNode !== board) board.append(layer.root);
    }
  };
  const selection = attachOverlaySelection(host, {
    canvas, project, measure, overlayAt, frameTime: () => time,
    overlayBounds(id) {
      const item = items.find(({ o }) => o.id === id);
      return item && measure(item.o);
    },
    previewOverlay(value) { draft = value; render(); },
  }, editorOverlayActions(), host);
  const update = () => {
    const state = useEditor.getState();
    time = state.timeMs;
    render();
    selection.sync(state.overlayRequest?.id ?? null, state.playing);
  };
  let refresh = 0;
  const imageLoaded = () => {
    if (ctx.canvas.parentNode && !refresh) refresh = requestAnimationFrame(() => { refresh = 0; update(); });
  };
  board.addEventListener('load', imageLoaded, true);
  const load = (source: string) => {
    if (images.has(source)) return;
    // A style edit, drag or undo replaces the project. Keep decoded images
    // that are still referenced so the layer cannot blink on pointer-up.
    const decoded = previous?.get(source);
    if (decoded?.naturalWidth) { images.set(source, decoded); return; }
    const image = new Image();
    image.onload = image.onerror = () => {
      image.onload = image.onerror = null;
      pending.delete(image);
      if (image.naturalWidth) update();
    };
    pending.add(image); images.set(source, image);
    image.src = source;
  };
  for (const asset of project.edits.assets || []) if (asset.kind === 'image' && asset.source.kind === 'embedded')
    sources.set(asset.id, asset.source.data);
  for (const o of project.edits.overlays || []) if (o.assetId && sources.has(o.assetId)) load(sources.get(o.assetId)!);
  for (const tone of ['light', 'dark'] as const) {
    const source = boardSquareStyle(project, tone).texture;
    if (source) load(source);
  }
  previous?.clear();
  return {
    project, update, images,
    dispose() {
      selection.dispose();
      cancelAnimationFrame(refresh);
      board.removeEventListener('load', imageLoaded, true);
      clearComposite();
      for (const image of pending) image.onload = image.onerror = null;
      for (const layer of tiles.values()) layer.root.remove();
    },
  };
}

export function installBoardOverlays(board: HTMLElement, visible: () => boolean) {
  let view: ReturnType<typeof boardView> | undefined;
  let last: ColorPreview | undefined;
  const update = () => {
    const { project } = useEditor.getState();
    const color = previewColor.getState().draft;
    if (project && (last || color)) previewBoardColors(board, project, color, last);
    last = color;
    if (!project?.edits.overlays?.length || !visible() || !board.clientWidth) {
      view?.dispose(); view = undefined; return;
    }
    if (view?.project !== project) {
      view?.dispose();
      view = boardView(board, project, view?.images);
    }
    view.update();
  };
  const unsubscribe = useEditor.subscribe(update);
  const unsubscribeColor = previewColor.subscribe(update);
  update();
  return () => { unsubscribe(); unsubscribeColor(); view?.dispose(); };
}
