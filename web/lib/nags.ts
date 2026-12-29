import { tr, localizedTable } from './i18n.ts';
import type { ClassId, Move, NagId, StoredNag } from './types.ts';
import { isNagId, NAG_ICONS, STATUS_NAGS } from './glyphs.ts';
import { CLASS_INFO, CLASS_ORDER, CLASSES, NAG_CLASS } from './review.ts';

export const MOVE_NAGS = Object.keys(NAG_ICONS) as readonly NagId[];

const extra: Record<Exclude<NagId, ClassId>, [string, string]> = localizedTable(() => ({
  alternative: [tr('nag.alternative'), '#96af8b'], deviation: [tr('nag.deviation'), '#d5a47d'], critical: [tr('nag.critical'), '#ad5b8c'],
  fast_win: [tr('nag.fastWin'), '#96af8b'], gift: [tr('nag.gift'), '#ec6250'], bidirectional: [tr('nag.bidirectional'), '#7979a1'],
  missed_win: [tr('nag.missedWin'), '#dbac16'], sharp: [tr('nag.sharp'), '#ad5b8c'], threat: [tr('nag.threat'), '#ec6250'],
  repeat: [tr('nag.repeat'), '#8a8886'], warning: [tr('nag.warning'), '#ec6250'], '$5': [tr('nag.trap'), '#7a66f4'], '$10': [tr('nag.equal'), '#a88865'],
  'win-w': [tr('chess.win'), '#dbac16'], 'loss-w': [tr('chess.loss'), '#e02828'], 'draw-b': [tr('chess.draw'), '#8b939c'],
  'mate-w': [tr('chess.mate'), '#c44d50'], 'timeout-b': [tr('nag.timeout'), '#d58749'], 'resign-b': [tr('nag.resign'), '#ac6896'],
}));
const nagCatalog = localizedTable(() => {
  const entries = {} as Record<NagId, { label: string; color: string; detail: string }>;
  for (const id of CLASS_ORDER) {
    const { label, v } = CLASSES[id];
    entries[id] = { label, color: `var(${v})`, detail: tr('review.classDetails', { label, detail: CLASS_INFO[id] }) };
  }
  for (const id of Object.keys(extra) as (keyof typeof extra)[]) {
    const [label, color] = extra[id];
    entries[id] = { label, color, detail: label };
  }
  return entries;
});
export function nagInfo(id: NagId) {
  return nagCatalog[id];
}

// Read older files without changing their saved annotations, timing or original PGN.
// Only palette entries can reach the renderer or be chosen for a new annotation.
const aliases = new Map<string, NagId>([['$11', '$10'], ['$12', '$10']]);
for (const [kind, id] of Object.entries(STATUS_NAGS)) {
  aliases.set(kind + '-w', id);
  aliases.set(kind + '-b', id);
}
export function isStoredNag(value: unknown): value is StoredNag {
  if (typeof value !== 'string') return false;
  if (isNagId(value) || aliases.has(value)) return true;
  const code = Number(value.slice(1));
  return /^\$[1-9]\d{0,2}$/.test(value) && code <= 255 && !NAG_CLASS[code];
}
export function displayNag(id: StoredNag | null): NagId | null {
  if (!id || isNagId(id)) return id;
  return aliases.get(id) ?? null;
}
export function moveNag(move?: Move | null): NagId | null {
  if (move?.cls) return move.cls;
  for (const code of move?.nags ?? []) {
    const id = NAG_CLASS[code] ?? displayNag(`$${code}`);
    if (id) return id;
  }
  return null;
}
export function nagColor(id: NagId | null) {
  return id ? nagInfo(id).color : '#edf272';
}
