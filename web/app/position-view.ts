// Players, evaluation and the active move for the position on the board.
import { tr } from '../lib/i18n.ts';
import type { Move } from '../lib/types.ts';
import { winPct, formatEval } from '../lib/review.ts';
import { pieceSource } from '../lib/board.ts';
import { $ } from './dom.ts';
import { state, rows, current, reducedMotion } from './state.ts';

let evalFrame = 0, displayedCp: number | null = null, evalTarget: string | null = null;

export function pieceIcon(type: string, color: string) {
  const icon = document.createElement('img');
  icon.className = 'piece-icon'; icon.alt = ''; icon.draggable = false;
  icon.src = pieceSource(type, color);
  return icon;
}

function renderEvaluation(move: Move | null | undefined) {
  const target = `${move?.cpWhite}:${move?.mateWhite}:${move?.san?.endsWith('#')}`;
  if (evalTarget === target) return;
  evalTarget = target;
  cancelAnimationFrame(evalFrame);
  $('evalFill').style.width = (move?.cpWhite == null ? 50 : move.mateWhite != null ? (move.mateWhite > 0 ? 100 : 0) : winPct(move.cpWhite)) + '%';
  const label = $('evalText'), text = formatEval(move);
  label.dataset.target = text;
  const cp = move?.mateWhite == null && !move?.san?.endsWith('#') && Number.isFinite(move?.cpWhite) ? move!.cpWhite! : null;
  if (cp === null || displayedCp === null || reducedMotion.matches) {
    displayedCp = cp; label.textContent = text; return;
  }
  const from = displayedCp, start = performance.now();
  const tick = (now: number) => {
    const t = reducedMotion.matches ? 1 : Math.min(1, (now - start) / 350);
    displayedCp = from + (cp - from) * (1 - (1 - t) ** 3);
    label.textContent = t === 1 ? text : formatEval({ ...move!, cpWhite: displayedCp });
    evalFrame = t < 1 ? requestAnimationFrame(tick) : 0;
  };
  evalFrame = requestAnimationFrame(tick);
}

export function resetEvaluation() { cancelAnimationFrame(evalFrame); evalFrame = 0; displayedCp = null; evalTarget = null; }

export function renderPosition() {
  const move = current();
  $('board').setAttribute('aria-label', move ? tr('board.currentMove', { ply: state.ply, san: move.san }) : tr('board.initialPosition'));
  const headers = state.game.headers;
  for (const [where, color] of [['top', 'b'], ['bottom', 'w']]) {
    $(where + 'Player').textContent = headers[color === 'w' ? 'White' : 'Black'] || (color === 'w' ? tr('chess.white') : tr('chess.black'));
    $(where + 'Side').textContent = (color === 'w' ? tr('chess.white') : tr('chess.black')) + (headers[color === 'w' ? 'WhiteElo' : 'BlackElo'] ? ' · ' + headers[color === 'w' ? 'WhiteElo' : 'BlackElo'] : '');
    const avatar = $(where + 'Player').parentElement!.previousElementSibling!;
    if (!avatar.firstElementChild) avatar.append(pieceIcon('p', color));
    const acc = state.review?.[color === 'w' ? 'accWhite' : 'accBlack'];
    $(where + 'Accuracy').replaceChildren(document.createTextNode(acc == null ? '—' : acc.toFixed(1)));
    const small = document.createElement('small'); small.textContent = tr('review.accuracy'); $(where + 'Accuracy').append(small);
  }
  $('positionCount').textContent = `${state.ply} / ${rows().length}`;
  $('prev').disabled = state.ply === 0;
  $('next').disabled = state.ply === rows().length;
  $('moves').querySelectorAll<HTMLButtonElement>('.move-button').forEach(button => {
    const active = Number(button.dataset.ply) === state.ply;
    button.classList.toggle('active', active); button.setAttribute('aria-current', active ? 'step' : 'false');
  });
  const selected = $('moves').querySelector<HTMLElement>('.move-button.active');
  if (selected && state.follow) {
    const top = selected.offsetTop - $('moves').offsetTop;
    if (top < $('moves').scrollTop || top + selected.offsetHeight > $('moves').scrollTop + $('moves').clientHeight) $('moves').scrollTop = top - $('moves').clientHeight / 2;
  }
  renderEvaluation(move);
}
