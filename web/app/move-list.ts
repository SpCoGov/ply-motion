// The move list, the review table and the source of the marks.
import { tr } from '../lib/i18n.ts';
import type { NagId, StatusKind, Outcome } from '../lib/types.ts';
import { displayNag, nagInfo } from '../lib/nags.ts';
import { outcomeLabel } from '../lib/game.ts';
import { CLASSES, EXPECTED_SCORE_MODEL } from '../lib/review.ts';
import { statusGlyph } from '../lib/glyphs.ts';
import { attachMoveEvaluation, dismissMoveEvaluation, KEY_MOVE_NAGS, nagBadge } from '../editor/move-evaluation';
import { $ } from './dom.ts';
import { state, rows } from './state.ts';
import { selectMoveRange } from './selection.ts';
import { pieceIcon } from './position-view.ts';
import { stopPlaying, navigate } from './transport.ts';
import { openAnnotations } from './annotations.ts';

export let displayedNags: Record<string, NagId | null> = {};

function statusBadge(icon: StatusKind, title: string) {
  const element = document.createElement('span');
  element.className = `status-icon status-${icon}`;
  element.title = title; element.setAttribute('aria-label', title);
  element.innerHTML = statusGlyph(icon);
  return element;
}

function outcomeText(outcome: Outcome) {
  return `${outcomeLabel(outcome)} · ${outcome.result}`;
}

function renderReviewStats() {
  $('reviewStats').hidden = !state.review;
  $('reviewStatsBody').replaceChildren();
  if (!state.review) return;
  for (const cls of ['brilliant', 'great', 'book', 'best', 'excellent', 'good', 'inaccuracy', 'mistake', 'miss', 'blunder', 'forced'] as const) {
    const row = document.createElement('tr'); row.dataset.class = cls; row.style.color = `var(${CLASSES[cls].v})`;
    const name = document.createElement('th'); name.scope = 'row'; name.textContent = CLASSES[cls].label; name.title = nagInfo(cls).detail; row.append(name);
    for (const color of ['w', 'b'] as const) {
      if (color === 'b') { const icon = document.createElement('td'); icon.append(nagBadge(cls)); row.append(icon); }
      const count = document.createElement('td'); count.dataset.side = color; count.textContent = String(state.review.counts[color][cls]); row.append(count);
    }
    $('reviewStatsBody').append(row);
  }
}

export function manualNags() {
  const values: Record<string, NagId | null> = {};
  for (const [id, edit] of Object.entries(state.project.edits.annotations || {}))
    if (edit.nag !== undefined) values[id] = displayNag(edit.nag);
  return values;
}

export function renderNagSource() {
  const count = Object.keys(manualNags()).length;
  const source = state.review ? state.review.scoreModel === EXPECTED_SCORE_MODEL ? tr('review.engineMarks') : tr('review.outdated') : tr('review.notAnalyzed');
  $('nagSource').textContent = count ? tr('review.manualMarks', { source, count }) : source;
}

export function renderMoves() {
  dismissMoveEvaluation();
  displayedNags = manualNags();
  renderReviewStats();
  $('moves').replaceChildren();
  let row: HTMLDivElement; let number: number | undefined;
  rows().forEach((move, index) => {
    if (move.moveNo !== number) {
      number = move.moveNo; row = document.createElement('div'); row.className = 'move-row';
      const label = document.createElement('span'); label.className = 'move-number'; label.textContent = number + '.';
      row.append(label); $('moves').append(row);
      if (move.color === 'b') row.append(document.createElement('span'));
    }
    const button = document.createElement('button');
    button.className = 'move-button'; button.dataset.ply = String(index + 1);
    const segment = state.project.segments[index], original = displayNag(segment.snapshot.cls);
    const manual = displayedNags[segment.id], cls = manual === undefined ? original : manual;
    button.setAttribute('aria-label', `${move.moveNo}${move.color === 'w' ? '. ' + tr('chess.white') : '... ' + tr('chess.black')} ${move.san}${cls ? ' ' + nagInfo(cls).label : ''}`);
    const review = state.review?.moves[index];
    if (review && cls && KEY_MOVE_NAGS.has(cls)) {
      button.append(nagBadge(cls, false));
    } else {
      button.append(pieceIcon(segment.snapshot.pieces[0].type, move.color));
    }
    const san = document.createElement('span'); san.className = 'move-san'; san.textContent = move.san; button.append(san);
    if (manual !== undefined) button.dataset.manualNag = manual || 'none';
    attachMoveEvaluation(button, move, review, original, manual);
    button.setAttribute('aria-haspopup', 'menu');
    button.setAttribute('aria-pressed',String(state.selectedMoves.has(segment.id)));
    button.onclick = event => {
      selectMoveRange(index,event);
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      if ((event.target as Element).closest('.mini-badge')) openAnnotations(segment.id, { section: 'move', fromTrack: true });
      else { stopPlaying(); navigate(index + 1, true); }
    };
    row.append(button);
  });
  const outcome = state.game.outcome;
  if (outcome) {
    const end = document.createElement('button'); end.className = 'move-outcome';
    end.append(statusBadge(outcome.winner ? 'win' : 'draw', outcomeLabel(outcome)), document.createTextNode(outcomeText(outcome)));
    end.onclick = () => { stopPlaying(); navigate(rows().length); };
    $('moves').append(end);
  }
}

export function renderReviewStatus() {
  const result = state.review;
  renderNagSource();
  if (!result) {
    $('opening').textContent = tr('chess.standard'); $('opening').title = '';
    if (!state.job) { $('progressText').textContent = tr('review.waiting'); $('progress').value = 0; }
    return;
  }
  $('engineStatus').textContent = tr('review.engineDone', { engine: state.project.analysis!.engine });
  $('progressText').textContent = tr('review.markedCount', { count: result.moves.length }); $('progress').value = 1;
  $('opening').textContent = result.opening ? result.opening.join(' · ') : tr('review.unknownOpening');
  $('opening').title = $('opening').textContent;
}
