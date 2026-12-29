import { tr, localizedTable } from './i18n.ts';
import type { PieceKey, PieceSymbol, SceneObject } from './types.ts';

export const pieceNames: Record<PieceSymbol, string> = localizedTable(() => ({
  k: tr('piece.king'), q: tr('piece.queen'), r: tr('piece.rook'),
  b: tr('piece.bishop'), n: tr('piece.knight'), p: tr('piece.pawn'),
}));

export function pieceName(key: PieceKey) {
  return tr(key[0] === 'w' ? 'piece.white' : 'piece.black', { piece: pieceNames[key[1] as PieceSymbol] });
}

export function objectName(object: Pick<SceneObject, 'kind' | 'color' | 'initialType' | 'initialSquare'>) {
  if (object.kind === 'board') return tr('board.name');
  if (object.kind === 'audio') return tr('audio.trackId', { index: 1 });
  return pieceName(`${object.color!}${object.initialType!}`) + ' · ' + object.initialSquare;
}

export const effectNames: Record<string, string> = localizedTable(() => ({
  move: tr('chess.move'), capture: tr('chess.capture'), promotion: tr('chess.promotion'),
  nag: tr('nag.entrance'), 'nag-exit': tr('nag.departure'), previous: tr('effect.position'),
  target: tr('effect.target'), land: tr('effect.landing'), sound: tr('audio.effects'),
  settle: tr('effect.settle'), check: tr('chess.check'), hit: tr('effect.hit'), relation: tr('effect.relation'),
  'relation-square': tr('effect.pathEnter'), 'relation-exit': tr('effect.pathExit'),
  gift: tr('effect.tactic'), result: tr('effect.result'), 'king-fall': tr('effect.kingFall'), winner: tr('chess.win'),
}));
