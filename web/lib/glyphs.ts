// One list for the picker, board, video renderer and desktop asset bundle.
// File order follows the three rows of the supplied palette. The IDs are saved in projects.
export const NAG_ICONS = {
  alternative: '009-alternative.svg', best: '010-best.svg', blunder: '011-blunder.svg',
  book: '012-book.svg', brilliant: '013-Brilliant.svg', 'mate-w': '015-checkmate_white.svg',
  deviation: '016-deviation.svg', critical: '018-critical.svg', 'loss-w': '020-defeat_white.svg', 'draw-b': '021-draw_black.svg',

  excellent: '023-excellent.svg', fast_win: '024-fast_win.svg', gift: '025-free_piece.svg',
  bidirectional: '026-exe.svg', great: '027-great_find.svg', forced: '028-forced.svg', good: '029-good.svg',
  inaccuracy: '030-inaccuracy.svg', missed_win: '033-missed_win.svg', mistake: '034-mistake.svg',

  'resign-b': '035-resign_black.svg', sharp: '037-sharp.svg', threat: '040-threat.svg', 'timeout-b': '041-Axe.svg',
  '$5': '043-tricky.svg', repeat: '044-Ixe.svg', 'win-w': '046-winner-white.svg',
  warning: '048-warning.svg', '$10': '049-equal.svg', miss: '064-_jt.svg',
} as const;
export type NagId = keyof typeof NAG_ICONS;
export const STATUS_NAGS = {
  win: 'win-w', loss: 'loss-w', draw: 'draw-b', mate: 'mate-w', timeout: 'timeout-b', resign: 'resign-b',
} as const satisfies Record<string, NagId>;
export type StatusKind = keyof typeof STATUS_NAGS;

export function isNagId(value: unknown): value is NagId {
  return typeof value === 'string' && Object.hasOwn(NAG_ICONS, value);
}
export function nagImage(id: string) {
  return isNagId(id) ? 'assets/icons/' + NAG_ICONS[id] : undefined;
}
export function glyphSvg(id: string) {
  const src = nagImage(id);
  return src ? `<img class="clsglyph original-icon" src="${src}" alt="" aria-hidden="true">` : '';
}
export function statusGlyph(icon: StatusKind) {
  return glyphSvg(STATUS_NAGS[icon]);
}
export function tacticGlyph(kind: string) {
  return kind === 'free_piece' ? glyphSvg('gift') : '';
}
