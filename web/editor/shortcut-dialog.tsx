import { tr } from '../lib/i18n.ts';
import { useEffect, useRef, useState } from 'react';
import {
  bindable, classicBindings, commandFor, commandIds, commands, defaultBindings,
  shortcutHint, shortcutKey, shortcutLabel, type Command,
} from '../lib/shortcuts';
import { saveBindings, useShortcuts } from './shortcut-store';
import { Button } from './ui/button';
import { SaveDialogActions } from './ui/dialog-actions';
import './shortcut-dialog.css';

export function ShortcutDialog() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(defaultBindings);
  const [query, setQuery] = useState(''), [error, setError] = useState('');
  const [recording, setRecording] = useState<{ id: Command; slot: number } | null>(null);
  const cancel = () => { setRecording(null); setError(''); };
  useEffect(() => {
    const open = () => {
      cancel(); setQuery(''); setDraft(useShortcuts.getState().bindings);
      dialog.current!.showModal();
      dialog.current!.querySelector('input')!.focus();
      dialog.current!.querySelector('.shortcut-list')!.scrollTop = 0;
    };
    window.addEventListener('plymotion-shortcuts', open);
    return () => window.removeEventListener('plymotion-shortcuts', open);
  }, []);

  const filtered = commandIds.filter(id => {
    const keys = [...draft[id], ...defaultBindings[id]];
    return [...commands[id], ...keys, shortcutHint(keys)].join(' ').toLowerCase().includes(query.trim().toLowerCase());
  });
  const change = (id: Command, slot: number, key: string) => {
    const keys = [...draft[id]];
    keys[slot] = key;
    setDraft({ ...draft, [id]: keys.filter(Boolean) });
    cancel();
  };
  return <dialog className="shortcut-dialog" ref={dialog} aria-labelledby="shortcut-title"
    onKeyDownCapture={event => {
      if (!recording) return;
      if (event.key === 'Tab') { cancel(); return; }
      event.preventDefault(); event.stopPropagation();
      if (event.key === 'Escape') { cancel(); return; }
      const key = shortcutKey(event);
      if (!key || event.repeat || event.nativeEvent.isComposing) return;
      if (!bindable(key)) { setError(tr('shortcut.invalid')); return; }
      const { id, slot } = recording;
      const owner = commandFor(draft, key);
      if (owner && draft[id][slot] !== key) {
        setError(tr('shortcut.conflict', { key: shortcutLabel(key), command: commands[owner][1] }));
        return;
      }
      change(id, slot, key);
    }}>
    <form onSubmit={e => {
      e.preventDefault();
      if (recording) return;
      try { saveBindings(draft); dialog.current!.close(); }
      catch { setError(tr('shortcut.saveFailed')); }
    }}>
      <div className="dialog-heading">
        <h2 id="shortcut-title">{tr('shortcut.title')}</h2>
        <div className="property-actions">
          <Button size="sm" icon="swap_horiz" variant="ghost" onClick={() => { cancel(); setDraft(classicBindings); }}>{tr('shortcut.classic')}</Button>
          <Button size="sm" icon="restart_alt" onClick={() => { cancel(); setDraft(defaultBindings); }}>{tr('common.restoreDefaults')}</Button>
        </div>
      </div>
      <input type="search" value={query} aria-label={tr('shortcut.search')} placeholder={tr('shortcut.search')}
        onFocus={cancel} onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
      <div className="shortcut-list">
        <div className="shortcut-line shortcut-head"><span>{tr('shortcut.command')}</span><span>{tr('shortcut.name')}</span><span>{tr('shortcut.defaults')}</span></div>
        {filtered.map(id => {
          const [group, label] = commands[id], keys = draft[id];
          return <div className="shortcut-line" key={id}>
            <span><small>{group}</small>{label}</span>
            <div className="shortcut-keys">
              {Array.from({ length: Math.min(keys.length + 1, 2) }, (_, slot) => {
                const active = recording?.id === id && recording.slot === slot;
                const key = keys[slot], name = slot ? tr('shortcut.alternate', { label }) : label;
                return <span key={slot}>
                  <Button icon={key ? 'tune' : 'add'} size="sm" variant={key || active ? 'default' : 'ghost'}
                    aria-label={tr('shortcut.assign', { name })} aria-pressed={active} onClick={() => {
                      if (active) cancel();
                      else { setRecording({ id, slot }); setError(''); }
                    }}>{active ? tr('shortcut.record') : key ? shortcutLabel(key) : slot ? null : tr('shortcut.unset')}</Button>
                  {key && !active && <Button icon="close" size="sm" variant="ghost" aria-label={tr('shortcut.clear', { name })}
                    onClick={() => change(id, slot, '')} />}
                </span>;
              })}
            </div>
            <span className="shortcut-default">{shortcutHint(defaultBindings[id])}</span>
          </div>;
        })}
        {!filtered.length && <p>{tr('shortcut.noMatch')}</p>}
      </div>
      <div className="shortcut-footer">
        <span role="status" data-error={!!error}>{error || (recording ? tr('shortcut.cancelRecording') : '')}</span>
        <SaveDialogActions saveLabel={tr('shortcut.save')} saveDisabled={!!recording} onClose={() => dialog.current!.close()} />
      </div>
    </form>
  </dialog>;
}
