import { subscribeLocale, tr } from './i18n.ts';
import type { Game, Move, Outcome, OutcomeMarker } from './types.ts';
import { Chess, DEFAULT_POSITION } from '../vendor/chess.ts';

// Let the board and video renderer supply localized side labels for this
// unnamed game. Explicit White/Black headers in imported PGNs are user data.
const samplePgn = () => `[Event "${tr('pgn.sampleTitle')}"]
[Result "1-0"]

1. e4 e5 2. Nc3 Nc6 3. Nf3 Nf6 4. d4 exd4 5. Nxd4 Bb4
6. Nxc6 bxc6 7. Bd3 d5 8. exd5 O-O 9. O-O cxd5 10. Bg5 c6
11. Qf3 Bd6 12. Rae1 Rb8 13. b3 Bb4 14. Qg3 Be6 15. Qh4 h6
16. Bxh6 gxh6 17. Qxh6 Bxc3 18. Rxe6 Ne4 19. Rxe4 dxe4 20. Bxe4 f5 1-0`;
export let SAMPLE_PGN = samplePgn();
subscribeLocale(() => { SAMPLE_PGN = samplePgn(); });

export function gameOutcome(chess: Chess, headers: Record<string, string> = {}): Outcome | null {
  let result = headers.Result;
  if (chess.isCheckmate()) result = chess.turn() === 'w' ? '0-1' : '1-0';
  else if (chess.isStalemate() || chess.isInsufficientMaterial()) result = '1/2-1/2';
  // Claimable draws and incomplete PGNs do not establish a finished result.
  return ['1-0', '0-1', '1/2-1/2'].includes(result) ? { result, winner: result === '1-0' ? 'w' : result === '0-1' ? 'b' : null } : null;
}

export const outcomeLabel = (outcome: Outcome) => outcome.winner === 'w' ? tr('chess.whiteWins') : outcome.winner === 'b' ? tr('chess.blackWins') : tr('chess.draw');

export function outcomeMarkers(outcome: Outcome | null, fen: string): OutcomeMarker[] {
  if (!outcome) return [];
  const chess = new Chess(fen), markers: OutcomeMarker[] = [];
  for (const row of chess.board()) for (const piece of row) {
    if (piece?.type !== 'k') continue;
    const won = outcome.winner === piece.color;
    markers.push({ square: piece.square, icon: won ? 'win' : outcome.winner ? 'loss' : 'draw', side: piece.color,
      title: (piece.color === 'w' ? tr('chess.white') : tr('chess.black')) + ' · ' + (won ? tr('chess.win') : outcome.winner ? tr('chess.loss') : tr('chess.draw')) });
  }
  return markers;
}

// Comments and tag pairs, matched in one pass: a bracket inside a comment never
// opens a tag pair and a brace inside a tag value never opens a comment.
const ASIDES = /\{[^}]*\}|;[^\r\n]*|\[(?:[^"\]]|"(?:\\.|[^"\\])*")*\]/g;

// Read only mainline annotations; chess.js remains the authority on SAN and legality.
function readNags(pgn: string) {
  let variation = 0, text = '';
  for (const char of pgn.replace(ASIDES, ' ')) {
    if (char === '(') { variation++; text += ' '; }
    else if (char === ')') { variation--; if (variation < 0) throw new Error(tr('pgn.variation')); }
    else if (!variation) text += char;
  }
  if (variation) throw new Error(tr('pgn.variation'));
  const moves: number[][] = [];
  let result = null;
  const symbolic: Record<string, number> = { '!': 1, '?': 2, '!!': 3, '??': 4, '!?': 5, '?!': 6 };
  for (const token of text.replace(/\d+\.(?:\.\.)?/g, ' ').match(/\$\d+|[^\s$]+/g) || []) {
    if (/^(1-0|0-1|1\/2-1\/2|\*)$/.test(token)) { result = token; continue; }
    if (/^\.+$/.test(token)) continue;
    if (/^\$/.test(token)) {
      const value = Number(token.slice(1));
      if (value > 255) throw new Error(tr('pgn.nagRange'));
      if (moves.length) moves.at(-1)!.push(value);
    } else if (symbolic[token]) {
      if (moves.length) moves.at(-1)!.push(symbolic[token]);
    } else {
      const suffix = token.match(/[!?]+$/)?.[0];
      moves.push(suffix && symbolic[suffix] ? [symbolic[suffix]] : []);
    }
  }
  return { moves, result };
}

export function parsePgn(text: string): Game {
  if (typeof text !== 'string' || !text.trim()) throw new Error(tr('pgn.empty'));
  if (text.length > 1_000_000) throw new Error(tr('pgn.limit'));
  if ((text.match(/\[Event\s+"/gi) || []).length > 1) throw new Error(tr('pgn.singleGame'));
  const chess = new Chess();
  try {
    // chess.js needs a space around every comment, which PGN does not require.
    // Nothing here reads comments, so leave a space in their place.
    chess.loadPgn(text.replace(ASIDES, part => part[0] === '[' ? part : ' '));
  } catch (cause) {
    throw new Error(tr('pgn.invalid'), { cause });
  }
  const headers = chess.getHeaders();
  if (headers.Variant && !/^(standard|chess|normal)$/i.test(headers.Variant)) throw new Error(tr('pgn.standardOnly'));
  const history = chess.history({ verbose: true });
  if (!history.length) throw new Error(tr('pgn.noMoves'));
  if (history.length > 2000) throw new Error(tr('pgn.tooLong'));
  const annotations = readNags(text), nags = annotations.moves;
  if (annotations.result && (!headers.Result || headers.Result === '*')) headers.Result = annotations.result;
  if (nags.length !== history.length) throw new Error(tr('pgn.unmatchedMoves'));
  const moves: Move[] = history.map((m, i) => ({ san: m.san, uci: m.from + m.to + (m.promotion || ''), from: m.from, to: m.to,
    promotion: m.promotion, color: m.color, captured: m.captured, flags: m.flags,
    fenBefore: m.before, fenAfter: m.after, moveNo: Number(m.before.split(' ')[5]), nags: nags[i], ply: i + 1 }));
  const replay = new Chess(moves[0].fenBefore);
  for (const move of moves) {
    if (replay.moves().length === 1) {
      move.cls = 'forced';
    }
    replay.move(move.san);
  }
  return { headers, startFen: moves[0]?.fenBefore || headers.FEN || DEFAULT_POSITION, moves, pgn: text, outcome: gameOutcome(replay, headers) };
}
