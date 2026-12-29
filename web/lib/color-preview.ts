import { boardSquareStyle } from './assets.ts';
import { sampleOverlay } from './overlay-motion.ts';
import { formatText } from './text-format.ts';
import type { BoardTone, Overlay, Project, SquarePaint, TextRange, TextFormat } from './types.ts';

type PaintPreview = { kind: 'paint'; key: string; value: SquarePaint };
type TextPreview = { kind: 'text'; id: string; range: TextRange; patch: Partial<Pick<TextFormat, 'color' | 'strokeColor' | 'strokeWidth'>> };
export type ColorPreview = TextPreview
  | { kind: 'background'; color: string }
  | PaintPreview
  | { kind: 'square'; tone: BoardTone; color: string };

// Send only the color and selection to the detached window. Even a caption
// with many text runs and motion keys sends a constant-size message.
const captions = new WeakMap<TextPreview, { original: Overlay; item: Overlay }>();
export function previewText(project: Project, draft: ColorPreview | undefined, time: number) {
  if (draft?.kind !== 'text') return;
  const original = project.edits.overlays?.find(o => o.id === draft.id);
  if (original?.kind !== 'text') return;
  let cached = captions.get(draft);
  if (cached?.original !== original) {
    const item = { ...original };
    formatText(item, draft.range, draft.patch);
    cached = { original, item };
    captions.set(draft, cached);
  }
  return sampleOverlay(cached.item, time);
}

export function coordinateColor(color: string) {
  const [r, g, b] = color.match(/[\da-f]{2}/ig)!.map(n => parseInt(n, 16));
  return r * .299 + g * .587 + b * .114 > 140 ? '#242424' : '#f4f4f4';
}

export const paintKey = (move: string | undefined | null, type: 'from' | 'to' | 'path' | 'mark', id = '', square = '') =>
  JSON.stringify([move, type, id, square]);

// Preserve a gradient's position in the path and the local time of animated
// colors when repainting. A carried mark still belongs to its source move.
const painters = new WeakMap<HTMLElement, (draft?: PaintPreview) => void>();
export function colorSampler(tile: HTMLElement, key: string, original: SquarePaint, draw: (value: SquarePaint, time: number) => void) {
  let current = original, lastTime = 0;
  painters.set(tile, draft => {
    const next = draft?.key === key ? draft.value : original;
    if (current === next) return;
    current = next;
    draw(current, lastTime);
  });
  return (time: number) => { lastTime = time; draw(current, time); };
}

// Only touch the current scene's surfaces. A color gesture must never
// invalidate the playback plan or replace the renderer's project snapshot.
export function previewBoardColors(board: HTMLElement, project: Project, draft: ColorPreview | undefined, previous?: ColorPreview) {
  if (draft?.kind === 'paint' || previous?.kind === 'paint') {
    for (const tile of board.querySelectorAll<HTMLElement>('[data-paint]'))
      painters.get(tile)?.(draft?.kind === 'paint' ? draft : undefined);
  }
  const last = previous?.kind === 'square' ? previous.tone : undefined;
  const tone = draft?.kind === 'square' ? draft.tone : undefined;
  if (last && last !== tone) {
    const color = project.edits.boardStyle ? boardSquareStyle(project, last).color : '';
    tint(last, color);
  }
  if (draft?.kind === 'square') tint(draft.tone, draft.color);
  function tint(key: BoardTone, color: string) {
    const foreground = color && coordinateColor(color);
    for (const square of board.querySelectorAll<HTMLElement>(key === 'light' ? '.sq.l' : '.sq.d')) {
      square.style.backgroundColor = color;
      for (const coord of square.querySelectorAll<HTMLElement>('.coord')) coord.style.color = foreground;
    }
  }
}
