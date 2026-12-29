import { tr, locale } from '../lib/i18n.ts';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { validFontFamily } from '../lib/text-format.ts';
import { Button } from './ui/button';

const rowHeight = 32, maxRows = 7;
type Family = { name: string; aliases: string[]; search: string };
const system = { name: '', aliases: [''], search: '' };
let fonts: Promise<Family[]> | undefined;
let fontLocale = locale;
function systemFonts() {
  if (fontLocale !== locale) { fonts = undefined; fontLocale = locale; }
  return fonts ??= window.__TAURI__.core.invoke<string[][]>('system_fonts').then(groups => {
    const unique = new Map<string, Family>();
    for (const group of groups) {
      const aliases = group.filter(n => n && !n.startsWith('@') && validFontFamily(n));
      const name = aliases[0], key = name?.toLowerCase();
      if (key && !unique.has(key)) unique.set(key, { name, aliases, search: aliases.join('\n').toLowerCase() });
    }
    const collator = new Intl.Collator(locale, { numeric: true, sensitivity: 'base' });
    return [...unique.values()].sort((a, b) => collator.compare(a.name, b.name));
  }).catch(() => { fonts = undefined; return []; });
}

export function FontPicker({ value, mixed, change }: { value: string; mixed: boolean; change: (name: string) => void }) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const [families, setFamilies] = useState<Family[]>([]);
  const closing = useRef(false);
  const [open, setOpen] = useState(false), [typed, setTyped] = useState<string | null>(null);
  const [top, setTop] = useState(0), [active, setActive] = useState(-1);
  const query = typed?.trim().toLowerCase();
  const matches = useMemo(() => query ? families.filter(f => f.search.includes(query))
    : [system, ...families], [families, query]);
  const selected = useMemo(() => mixed ? -1 : matches.findIndex(f => f.aliases.includes(value)), [matches, value, mixed]);
  const first = Math.max(0, Math.floor(top / rowHeight) - 1);
  const visible = matches.slice(first, first + maxRows + 3);
  const commit = (name: string | null) => {
    closing.current = true;
    input.current?.blur();
    closing.current = false;
    setOpen(false);
    setTyped(null);
    setActive(-1);
    if (name === null) return;
    const family = name.trim();
    if (validFontFamily(family) && (family !== value || mixed)) change(family);
  };
  // Leaving the field keeps a cleared name or an installed font. Anything else is
  // an unfinished search; a font that is not installed is confirmed with Enter.
  const leave = () => {
    const name = query && families.flatMap(f => f.aliases).find(a => a.toLowerCase() === query);
    commit(query === '' ? '' : name || null);
  };
  useEffect(() => {
    let live = true;
    void systemFonts().then(result => { if (live) setFamilies(result); });
    return () => { live = false; };
  }, [locale]);
  useLayoutEffect(() => {
    const popup = list.current, field = input.current;
    if (!open || !popup || !field) return;
    const place = () => {
      const r = field.getBoundingClientRect();
      const below = innerHeight - r.bottom - 8;
      const height = Math.min(maxRows, Math.max(1, matches.length)) * rowHeight + 2;
      const up = below < height && r.top > below;
      const available = Math.min(height, up ? r.top - 8 : below);
      const width = Math.min(innerWidth - 12, Math.max(235, r.width));
      Object.assign(popup.style, {
        left: Math.max(6, Math.min(r.left, innerWidth - width - 6)) + 'px',
        top: (up ? r.top - available - 3 : r.bottom + 3) + 'px',
        width: width + 'px', height: available + 'px',
      });
    };
    place();
    popup.scrollTop = typed === null && !mixed ? Math.max(0, selected - 2) * rowHeight : 0;
    setTop(popup.scrollTop);
    const resize = new ResizeObserver(place);
    resize.observe(field);
    const scroll = (e: Event) => { if (e.target !== popup) place(); };
    window.addEventListener('scroll', scroll, true);
    window.addEventListener('resize', place);
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', scroll, true);
      window.removeEventListener('resize', place);
    };
  }, [open, matches, selected, mixed, typed]);

  return <div className="overlay-font">
    <label htmlFor={id}>{tr('font.name')}</label>
    <div className="font-picker">
      <input id={id} ref={input} role="combobox" aria-label={tr('font.text')} autoComplete="off" aria-autocomplete="list"
        aria-expanded={open} aria-controls={open ? id + '-list' : undefined}
        aria-activedescendant={open && active >= 0 ? id + '-' + active : undefined}
        placeholder={mixed ? tr('common.mixed') : tr('font.system')} value={typed ?? value} maxLength={256}
        onFocus={e => { e.currentTarget.select(); setOpen(true); }}
        onClick={() => setOpen(true)}
        onChange={e => { setTyped(e.target.value); setActive(-1); setOpen(true); }}
        onBlur={() => { if (!closing.current) leave(); }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commit(null); }
          if (e.key === 'Enter') {
            e.preventDefault();
            commit(matches[active]?.name ?? typed);
          }
          if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
          e.preventDefault();
          setOpen(true);
          if (!matches.length) return;
          const from = active >= 0 ? active : typed === null ? selected : -1;
          const index = Math.max(0, Math.min(matches.length - 1, from + (e.key === 'ArrowUp' ? -1 : 1)));
          setActive(index);
          const el = list.current;
          if (el) el.scrollTop = Math.max((index + 1) * rowHeight - el.clientHeight, Math.min(el.scrollTop, index * rowHeight));
        }} />
      <Button icon="expand_more" size="sm" variant="ghost" aria-label={tr('font.choose')} tabIndex={-1}
        onMouseDown={e => e.preventDefault()} onClick={() => {
          if (open) input.current?.blur();
          else { input.current?.focus(); setOpen(true); }
        }} />
    </div>
    {open && createPortal(<div ref={list} id={id + '-list'} role="listbox" className="font-list" aria-label={tr('font.systemFonts')}
      onScroll={e => setTop(e.currentTarget.scrollTop)} onMouseDown={e => e.preventDefault()}>
      <div style={{ height: matches.length * rowHeight, position: 'relative' }}>
        {visible.map(({ name }, i) => <div key={name} id={id + '-' + (first + i)} role="option"
          aria-selected={first + i === selected} data-active={first + i === active || undefined}
          style={{ top: (first + i) * rowHeight, height: rowHeight }} onClick={() => commit(name)}>
          <span>{name || tr('font.system')}</span>
          <span aria-hidden="true" style={{ fontFamily: name ? '"' + name + '"' : undefined }}>{tr('font.sample')}</span>
        </div>)}
        {!matches.length && <div className="font-empty">{tr('font.noMatch')}</div>}
      </div>
    </div>, document.body)}
  </div>;
}
