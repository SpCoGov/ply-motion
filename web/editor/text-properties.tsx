import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { editProject } from '../app/edits.ts';
import { undoEdit } from '../app/loaded-project.ts';
import { baseFormat, formattedRanges, formatRange, formatText, replaceText } from '../lib/text-format.ts';
import type { Overlay, TextFormat, TextRange } from '../lib/types.ts';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import { FontPicker } from './font-picker';
import { ColorField } from './ui/color-field';

const readSelection = (field: HTMLTextAreaElement): TextRange => ({ start: field.selectionStart, end: field.selectionEnd });

export function TextProperties({ overlay, field }: { overlay: Overlay; field: RefObject<HTMLTextAreaElement | null> }) {
  const [selection, setSelection] = useState<TextRange>({ start: 0, end: 0 });
  const before = useRef<TextRange | null>(null);
  const range = formatRange(overlay.text, selection);
  const local = range.start > 0 || range.end < overlay.text.length;
  const styles = formattedRanges(overlay).filter(r => r.start < range.end && r.end > range.start).map(r => r.style);
  const style = styles[0] ?? baseFormat(overlay);
  const mixed = (key: keyof TextFormat) => styles.some(s => s[key] !== style[key]);
  const edit = (fn: (o: Overlay) => void) => editProject(edits => {
    const item = edits.overlays?.find(o => o.id === overlay.id);
    if (item) fn(item);
  });
  const format = (patch: Partial<TextFormat> | null) => edit(o => formatText(o, range, patch));
  const preview = (patch: Partial<TextFormat>) => ({ kind: 'text' as const, id: overlay.id, range, patch });
  const outline = (strokeColor: string) => ({
    strokeColor, ...(!style.strokeWidth && !mixed('strokeWidth') && { strokeWidth: 1 }),
  });
  const toggle = (key: 'fontWeight' | 'italic' | 'underline') => {
    const on = mixed(key) || !(key === 'fontWeight' ? style.fontWeight === 700 : style[key]);
    format(key === 'fontWeight' ? { fontWeight: on ? 700 : 400 } : { [key]: on });
  };
  const actions = [
    ['fontWeight', 'format_bold', tr('text.bold'), 'b'],
    ['italic', 'format_italic', tr('text.italic'), 'i'],
    ['underline', 'format_underlined', tr('text.underline'), 'u'],
  ] as const;
  const updateSelection = (el: HTMLTextAreaElement) => {
    const next = readSelection(el);
    setSelection(prev => prev.start === next.start && prev.end === next.end ? prev : next);
  };
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const update = () => updateSelection(el);
    el.addEventListener('select', update);
    el.addEventListener('selectionchange', update);
    return () => {
      el.removeEventListener('select', update);
      el.removeEventListener('selectionchange', update);
    };
  }, [field]);

  return <>
    <textarea ref={field} aria-label={tr('text.content')} placeholder={tr('text.placeholder')} rows={3} maxLength={2000}
      value={overlay.text} onSelect={e => updateSelection(e.currentTarget)}
      onBlur={e => updateSelection(e.currentTarget)}
      onBeforeInput={e => { before.current = readSelection(e.currentTarget); }}
      onChange={e => {
        const el = e.currentTarget, value = el.value, caret = el.selectionStart, prior = before.current ?? selection;
        before.current = null;
        edit(o => replaceText(o, value, prior, caret));
        updateSelection(el);
      }}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing || !(e.ctrlKey || e.metaKey) || e.altKey) return;
        const key = e.key.toLowerCase(), action = actions.find(a => a[3] === key);
        if (action) { e.preventDefault(); toggle(action[0]); }
        if (key === 'z' || key === 'y') { e.preventDefault(); undoEdit(key === 'y' || e.shiftKey); }
      }} />
    <div className="text-toolbar" role="group" aria-label={tr('text.format')} data-scope={local ? 'selection' : 'all'}>
      {actions.map(([key, icon, label, shortcut]) =>
        <Button key={key} icon={icon} size="sm" aria-label={label} aria-keyshortcuts={'Control+' + shortcut}
          aria-pressed={mixed(key) ? 'mixed' : key === 'fontWeight' ? style.fontWeight === 700 : style[key]}
          onMouseDown={e => e.preventDefault()} onClick={() => toggle(key)} />)}
      <Button icon="format_clear" size="sm" variant="ghost" aria-label={tr('text.clear')}
        disabled={!overlay.runs?.some(r => r.start < range.end && r.end > range.start)}
        onMouseDown={e => e.preventDefault()} onClick={() => format(null)} />
      <span>{local ? tr('text.selection') : tr('text.all')}</span>
    </div>
    <FontPicker value={mixed('fontFamily') ? '' : style.fontFamily} mixed={mixed('fontFamily')}
      change={fontFamily => format({ fontFamily })} />
    <div className="overlay-fields text-fields">
      <label>{tr('font.size')}<NumberField label={tr('text.fontSize')} value={style.fontSize} min={1} max={300} change={fontSize => format({ fontSize })} /></label>
      <label>{tr('paint.color')}<ColorField label={tr('text.color')} value={style.color} change={color => format({ color })}
        preview={color => preview({ color })} /></label>
      <label>{tr('text.stroke')}<NumberField label={tr('text.strokeWidth')} value={style.strokeWidth} min={0} max={50} step={.25} change={strokeWidth => format({ strokeWidth })} /></label>
      <label>{tr('text.outline')}<ColorField label={tr('text.strokeColor')} value={style.strokeColor} change={color => format(outline(color))}
        preview={color => preview(outline(color))} /></label>
      <label>{tr('font.spacing')}<NumberField label={tr('text.letterSpacing')} value={style.letterSpacing} min={-50} max={200} step={.5}
        change={letterSpacing => format({ letterSpacing })} /></label>
      <label>{tr('font.lineHeight')}<NumberField label={tr('text.lineHeight')} value={overlay.lineHeight ?? 1.2} min={.5} max={5} step={.05}
        change={value => edit(o => { o.lineHeight = value; })} /></label>
    </div>
  </>;
}
