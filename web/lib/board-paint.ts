import type { BoardElement } from './types.ts';
import { tr } from './i18n.ts';

// Composite the surface and all aligned highlights on the same integer grid.
// Per-rectangle antialiasing would mix in the background at fractional edges.
// A still board snaps its borders to whole pixels. On a moving board every border
// would snap on a different frame and the squares would shake, so there the grid is
// drawn close to its final size and its borders may land between two pixels.
export const gridFills = '.move-highlight,.relation-flash,.square-mark[data-shape="fill"]';
const gridLayers = new WeakMap<BoardElement, CanvasRenderingContext2D>();
export function boardGrid(board: BoardElement, output: CanvasRenderingContext2D, images: Map<string, HTMLImageElement>, moving = false) {
  const width = board.clientWidth, height = board.clientHeight;
  const tones = ['.sq.l', '.sq.d'].map(selector => {
    const s = getComputedStyle(board.querySelector(selector)!);
    const url = s.backgroundImage.match(/^url\("(.+)"\)$/)?.[1];
    const image = url ? images.get(url) : undefined;
    if (url && !image) throw new Error(tr('video.textureMissing'));
    return { color: s.backgroundColor, image };
  });

  // A solid square needs just one texel. Preserve the native gradient resolution.
  // For textures and moving boards, allocate in steps as the camera zooms, up to a 4096px board.
  const gradient = board.querySelector<HTMLCanvasElement>(`:is(${gridFills}) > canvas.annotation-paint`);
  const m = output.getTransform();
  const extent = Math.max(width * Math.hypot(m.a, m.b), height * Math.hypot(m.c, m.d));
  const step = 64 * Math.min(8, Math.max(1, Math.ceil(extent / 512)));
  let cell = gradient?.width || 1;
  if (moving) cell = Math.min(step, Math.max(1, Math.ceil(extent / 8)));
  else if (tones.some(tone => tone.image)) cell = Math.max(cell, step);
  const grid = gridLayers.get(board) || document.createElement('canvas').getContext('2d');
  if (!grid) throw new Error(tr('video.baseCanvas'));
  gridLayers.set(board, grid);
  const side = cell * 8, size = moving ? step * 8 : side;
  if (grid.canvas.width !== size) grid.canvas.width = grid.canvas.height = size;
  grid.resetTransform();
  if (board.dataset.surfaceHidden === 'true') grid.clearRect(0, 0, side, side);
  else for (let row = 0; row < 8; row++) for (let col = 0; col < 8; col++) {
    const { color, image } = tones[(row + col) % 2], x = col * cell, y = row * cell;
    grid.fillStyle = color;
    grid.fillRect(x, y, cell, cell);
    if (image) {
      const w = image.naturalWidth, h = image.naturalHeight, crop = Math.min(w, h);
      grid.drawImage(image, (w - crop) / 2, (h - crop) / 2, crop, crop, x, y, cell, cell);
    }
  }
  grid.setTransform(side / width, 0, 0, side / height, 0, 0);

  // Flush before a piece, image or independently transformed effect to keep its z-order.
  let pending = true;
  return {
    begin() {
      if (!pending) grid.clearRect(0, 0, width, height);
      pending = true;
      return grid;
    },
    flush() {
      if (!pending) return;
      output.save();
      output.imageSmoothingEnabled = moving;
      output.drawImage(grid.canvas, 0, 0, side, side, 0, 0, width, height);
      output.restore();
      pending = false;
    },
  };
}

export function paintTransform(ctx: CanvasRenderingContext2D, s: CSSStyleDeclaration, width: number, height: number) {
  const active = (value: string) => value && value !== 'none';
  if (![s.translate, s.rotate, s.scale, s.transform].some(active)) return;
  const origin = s.transformOrigin.split(' ').map(parseFloat);
  const length = (value: string | undefined, size: number) => value ? parseFloat(value) * (value.endsWith('%') ? size / 100 : 1) : 0;
  const translation = active(s.translate) ? s.translate.split(' ') : [];
  // CSS individual transforms compose before the animated transform, around the same origin.
  ctx.translate(length(translation[0], width), length(translation[1], height));
  ctx.translate(origin[0], origin[1]);
  if (active(s.rotate)) ctx.rotate(parseFloat(s.rotate) * Math.PI / 180);
  if (active(s.scale)) { const [x, y = x] = s.scale.split(' ').map(Number); ctx.scale(x, y); }
  if (active(s.transform)) { const m = new DOMMatrix(s.transform); ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f); }
  ctx.translate(-origin[0], -origin[1]);
}

export function paintNode(images: Map<string, HTMLImageElement>, ctx: CanvasRenderingContext2D, el: HTMLElement, x = el.offsetLeft, y = el.offsetTop, sprite = false) {
  const style = (node: HTMLElement) => getComputedStyle(node);
  const s = style(el), w = parseFloat(s.width), h = parseFloat(s.height);
  if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return;
  ctx.save(); ctx.translate(x, y); if (!sprite) { ctx.globalAlpha *= Number(s.opacity); paintTransform(ctx, s, w, h); }
  if (el.classList.contains('nag-particle')) {
    ctx.fillStyle = s.backgroundColor; ctx.shadowColor = s.color; ctx.shadowBlur = parseFloat(s.fontSize) * .07;
    ctx.beginPath(); ctx.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, Math.PI * 2); ctx.fill();
  } else if (el.classList.contains('nag-halo')) {
    const glow = ctx.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, Math.hypot(w, h) * .35);
    glow.addColorStop(0, s.color); glow.addColorStop(1, 'transparent'); ctx.fillStyle = glow; ctx.fillRect(0, 0, w, h);
  } else if (el.classList.contains('nag-ring')) {
    ctx.strokeStyle = s.borderTopColor; ctx.lineWidth = parseFloat(s.borderTopWidth);
    ctx.shadowColor = s.color; ctx.shadowBlur = 5;
    ctx.beginPath(); ctx.ellipse(w / 2, h / 2, (w - ctx.lineWidth) / 2, (h - ctx.lineWidth) / 2, 0, 0, Math.PI * 2); ctx.stroke();
  } else {
    if (s.backgroundColor !== 'rgba(0, 0, 0, 0)') { ctx.fillStyle = s.backgroundColor; ctx.fillRect(0, 0, w, h); }
    if (el instanceof HTMLCanvasElement) {
      ctx.drawImage(el, 0, 0, w, h);
    } else if (el.tagName === 'IMG') {
      const image = images.get((el as HTMLImageElement).src);
      if (!image) throw new Error(tr('video.imageMissing', { source: (el as HTMLImageElement).src }));
      ctx.filter = sprite ? s.filter.replace(/opacity\([^)]+\)/g, '').trim() || 'none' : s.filter;
      const scale = Math.min(w / image.naturalWidth, h / image.naturalHeight);
      const iw = image.naturalWidth * scale, ih = image.naturalHeight * scale;
      ctx.drawImage(image, (w - iw) / 2, (h - ih) / 2, iw, ih); ctx.filter = 'none';
    } else if (el.classList.contains('coord')) {
      ctx.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`; ctx.fillStyle = s.color; ctx.textBaseline = 'top'; ctx.fillText(el.textContent ?? "", 0, 0);
    }
  }
  ([...el.children] as HTMLElement[]).sort((a, b) => (Number(style(a).zIndex) || 0) - (Number(style(b).zIndex) || 0)).forEach(child => {
    if (!sprite || !child.matches('.nag-ring,.nag-halo,.nag-particle')) paintNode(images, ctx, child);
  });
  ctx.restore();
}
