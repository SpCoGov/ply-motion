import { tr } from '../lib/i18n.ts';
import type { AnalyzedMove, Move, NagId } from '../lib/types.ts';
import { glyphSvg } from '../lib/glyphs.ts';
import { nagInfo } from '../lib/nags.ts';
import { CLASS_INFO, formatEval } from '../lib/review.ts';

// Keep the move list filter separate from the board, annotation tracks and export.
export const KEY_MOVE_NAGS: ReadonlySet<NagId> = new Set(['brilliant', 'great', 'mistake', 'blunder']);

export function nagBadge(cls: NagId, withTitle = true) {
  const element = document.createElement('span');
  element.className = 'mini-badge';
  if (withTitle) element.title = nagInfo(cls).label;
  element.innerHTML = glyphSvg(cls);
  return element;
}

let dismiss: (() => void) | undefined;

export function dismissMoveEvaluation() {
  dismiss?.();
}

export function attachMoveEvaluation(button: HTMLButtonElement, move: Move, review: AnalyzedMove | undefined,
  original: NagId | null, manual: NagId | null | undefined) {
  if (!review && !original && manual === undefined) return;
  const notation = `${move.moveNo}${move.color === 'w' ? '.' : '...'} ${move.san}`;
  const fields: [name: string, value: string, nag?: NagId][] = [];
  const addNag = (name: string, id: NagId | null) => {
    fields.push(id ? [name, nagInfo(id).label, id] : [name, tr('common.none')]);
  };
  if (manual !== undefined) addNag(tr('review.manual'), manual);
  if (review) {
    const { cls, bestSan, expectedPointsLoss, moveAccuracy } = review;
    addNag(tr('review.engine'), cls);
    fields.push([tr('review.whiteScore'), formatEval(review)]);
    if (bestSan) fields.push([tr('review.best'), bestSan]);
    if (moveAccuracy != null) fields.push([tr('review.moveAccuracy'), moveAccuracy.toFixed(1) + '%']);
    if (expectedPointsLoss != null) fields.push([tr('review.loss'), tr('review.percentagePoints', { value: (expectedPointsLoss * 100).toFixed(1) })]);
  } else if (original) {
    addNag(tr('review.pgn'), original);
  }
  const detail = review ? CLASS_INFO[review.cls] : tr('review.notAnalyzed');
  button.setAttribute('aria-description', [...fields.map(([name, value]) => name + ' ' + value), detail].join(tr('review.separator')));

  const schedule = (keyboard: boolean) => {
    dismissMoveEvaluation();
    const events = new AbortController();
    const { signal } = events;
    const tip = document.createElement('div');
    const hide = () => {
      clearTimeout(timer);
      events.abort();
      tip.remove();
      button.removeAttribute('aria-describedby');
      dismiss = undefined;
    };
    dismiss = hide;
    const timer = window.setTimeout(() => {
      if (!button.getClientRects().length || !button.matches(keyboard ? ':focus-visible' : ':hover')) return hide();
      tip.id = 'move-evaluation';
      tip.setAttribute('role', 'tooltip');
      const heading = document.createElement('strong');
      heading.textContent = notation;
      tip.append(heading);
      for (const [name, value, nag] of fields) {
        const label = document.createElement('span'), text = document.createElement('b');
        label.textContent = name;
        if (nag) text.append(nagBadge(nag, false));
        text.append(value);
        tip.append(label, text);
      }
      const description = document.createElement('div');
      description.textContent = detail;
      tip.append(description);
      document.body.append(tip);
      button.setAttribute('aria-describedby', tip.id);
      // Position outside the scrollable list so the other side's moves stay visible.
      const row = button.closest('.move-row')!.getBoundingClientRect();
      const { width, height } = tip.getBoundingClientRect();
      let left = row.right + 8, top = row.top + (row.height - height) / 2;
      if (left + width > innerWidth - 8) left = row.left - width - 8;
      if (left < 8) {
        left = Math.min(button.getBoundingClientRect().left, innerWidth - width - 8);
        top = row.bottom + height + 16 <= innerHeight ? row.bottom + 8 : row.top - height - 8;
      }
      tip.style.left = Math.max(8, left) + 'px';
      tip.style.top = Math.max(8, Math.min(top, innerHeight - height - 8)) + 'px';
      // Scrolling a move into view can itself have triggered pointerenter.
      window.addEventListener('scroll', hide, { signal, capture: true });
    }, keyboard ? 0 : 280);
    button.addEventListener(keyboard ? 'blur' : 'pointerleave', hide, { signal });
    window.addEventListener('pointerdown', hide, { signal, capture: true });
    window.addEventListener('resize', hide, { signal });
    window.addEventListener('blur', hide, { signal });
    window.addEventListener('keydown', hide, { signal, capture: true });
  };
  button.onpointerenter = event => { if (event.pointerType !== 'touch') schedule(false); };
  button.onfocus = () => { if (button.matches(':focus-visible')) schedule(true); };
}
