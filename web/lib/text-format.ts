import type { Overlay, TextFormat, TextRange, TextRun } from './types.ts';

export const OVERLAY_FONT = '"Segoe UI", "Microsoft YaHei", sans-serif';
export const validFontFamily = (name: string) => name === '' ||
  name.length <= 256 && name.trim() === name && !/[\p{Cc}\p{Cf}"\\<>]/u.test(name);

// Older projects used a semibold face and a line advance of 1.2 em.
export function baseFormat(o: Overlay): TextFormat {
  return {
    fontFamily: o.fontFamily ?? '', fontSize: o.fontSize, fontWeight: o.fontWeight ?? 600, color: o.color,
    italic: o.italic ?? false, underline: o.underline ?? false, strokeWidth: o.strokeWidth ?? 0,
    strokeColor: o.strokeColor ?? '#000000', letterSpacing: o.letterSpacing ?? 0,
  };
}
export const textKeys = ['fontFamily', 'fontSize', 'fontWeight', 'color', 'italic', 'underline',
  'strokeWidth', 'strokeColor', 'letterSpacing'] as const;

export function canvasFont(style: TextFormat, size: number) {
  const family = style.fontFamily ? `"${style.fontFamily}", ` : '';
  return `${style.italic ? 'italic ' : ''}${style.fontWeight} ${size}px ${family}${OVERLAY_FONT}`;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export const lastGrapheme = (text: string) => graphemes.segment(text).containing(text.length - 1)?.segment ?? '';

export function formatRange(text: string, range: TextRange) {
  const start = Math.min(range.start, text.length), end = Math.min(range.end, text.length);
  if (start >= end || start === 0 && end === text.length) return { start: 0, end: text.length };
  const parts = graphemes.segment(text);
  const first = parts.containing(start)!, last = parts.containing(end - 1)!;
  return { start: first.index, end: last.index + last.segment.length };
}

export function validateText(o: Overlay, fail: () => never) {
  const number = (v: unknown, min: number, max: number) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
  const validate = (style: Partial<TextFormat>) => {
    if (style.fontFamily !== undefined && (typeof style.fontFamily !== 'string' || !validFontFamily(style.fontFamily))) fail();
    if (style.fontSize !== undefined && !number(style.fontSize, 1, 300)) fail();
    if (style.fontWeight !== undefined && ![400, 600, 700].includes(style.fontWeight)) fail();
    if (style.letterSpacing !== undefined && !number(style.letterSpacing, -50, 200)) fail();
    if (style.strokeWidth !== undefined && !number(style.strokeWidth, 0, 50)) fail();
    for (const c of [style.color, style.strokeColor]) if (c !== undefined && (typeof c !== 'string' || !/^#[\da-f]{6}$/i.test(c))) fail();
    for (const b of [style.italic, style.underline]) if (b !== undefined && typeof b !== 'boolean') fail();
  };
  validate(o);
  if (o.lineHeight !== undefined && !number(o.lineHeight, .5, 5)) fail();
  if (o.runs === undefined) return;
  if (!Array.isArray(o.runs) || o.runs.length > o.text.length) fail();
  let end = 0;
  const boundaries = new Set([o.text.length, ...Array.from(graphemes.segment(o.text), part => part.index)]);
  for (const run of o.runs) {
    if (!run || typeof run !== 'object' || Object.keys(run).some(k => !['start', 'end', 'style'].includes(k)) ||
        !boundaries.has(run.start) || !boundaries.has(run.end) || run.start < end || run.end <= run.start ||
        !run.style || typeof run.style !== 'object' || Array.isArray(run.style) ||
        Object.keys(run.style).some(k => !textKeys.includes(k as keyof TextFormat))) fail();
    validate(run.style);
    end = run.end;
  }
}

// Fill the gaps with the base style for layout. Only local overrides are saved.
export function formattedRanges(o: Overlay) {
  const base = baseFormat(o), result: (TextRange & { style: TextFormat })[] = [];
  let start = 0;
  for (const run of o.runs || []) {
    if (run.start > start) result.push({ start, end: run.start, style: base });
    result.push({ start: run.start, end: run.end, style: { ...base, ...run.style } });
    start = run.end;
  }
  if (start < o.text.length || !result.length) result.push({ start, end: o.text.length, style: base });
  return result;
}

type Style = Partial<TextFormat>;
function styleMap(o: Overlay) {
  const map: Style[] = Array(o.text.length).fill({});
  for (const { start, end, style } of o.runs || []) map.fill(style, start, end);
  return map;
}

// Joining text can turn two code points into one grapheme (IME, emoji).
// Retain the first character's format across that complete grapheme.
function saveStyles(o: Overlay, map: Style[]) {
  const base = baseFormat(o), runs: TextRun[] = [];
  let previous: Style | undefined, delta: Style = {};
  for (const { index, segment } of graphemes.segment(o.text)) {
    const style = map[index];
    if (style !== previous) {
      previous = style;
      delta = Object.fromEntries(Object.entries(style).filter(([key, value]) => value !== base[key as keyof TextFormat]));
    }
    if (!Object.keys(delta).length) continue;
    const last = runs.at(-1), end = index + segment.length;
    if (last?.end === index && textKeys.every(k => last.style[k] === delta[k])) last.end = end;
    else runs.push({ start: index, end, style: delta });
  }
  if (runs.length) o.runs = runs;
  else delete o.runs;
}

export function formatText(o: Overlay, selection: TextRange, patch: Style | null) {
  const { start, end } = formatRange(o.text, selection);
  const whole = start === 0 && end === o.text.length;
  if (whole && patch) Object.assign(o, patch);
  if (whole && !o.runs) return;
  const map = styleMap(o);
  for (let i = start; i < end; i++) map[i] = patch ? { ...map[i], ...patch } : {};
  saveStyles(o, map);
}

// Find the replaced interval using the pre-input selection first. A common
// prefix alone cannot distinguish e.g. the two identically spelled words.
export function replaceText(o: Overlay, next: string, selection: TextRange, caret: number) {
  const old = o.text;
  if (old === next) return;
  if (!o.runs) { o.text = next; return; }
  const map = styleMap(o), delta = next.length - old.length;
  let { start, end } = selection;
  const matches = () => end + delta >= start && old.slice(0, start) === next.slice(0, start) &&
    old.slice(end) === next.slice(end + delta);
  if (!matches()) {
    start = Math.max(0, caret - Math.max(0, delta));
    end = Math.min(old.length, caret - delta);
  }
  if (end < start || !matches()) {
    start = 0;
    while (start < Math.min(old.length, next.length) && old[start] === next[start]) start++;
    end = old.length;
    while (end > start && end + delta > start && old[end - 1] === next[end + delta - 1]) end--;
  }
  const at = start === end && start && old[start - 1] !== '\n' ? start - 1 : start;
  const inherit = start === 0 && end === old.length ? {} : map[at] || {};
  map.splice(start, end - start, ...Array(end + delta - start).fill(inherit));
  o.text = next;
  saveStyles(o, map);
}
