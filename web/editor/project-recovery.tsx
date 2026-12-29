import { tr, locale } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { message } from '../app/dom.ts';
import { restoreProjectSnapshot } from '../app/project-files.ts';
import { Button } from './ui/button';
import { SaveDialogActions } from './ui/dialog-actions';

type Snapshot = { id: string; name: string; path: string | null; time: number };
const isDraft = (item: Snapshot) => item.id.startsWith('draft-');

export function ProjectRecovery({ request }: { request: number }) {
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium', hour12: false }), [locale]);
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<Snapshot[]>([]);
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const startup = request === 0;
  useEffect(() => {
    let cancelled = false;
    const show = async () => {
      try {
        const entries = await window.__TAURI__.core.invoke<Snapshot[]>('list_project_snapshots') ?? [];
        const visible = startup ? entries.filter(isDraft) : entries;
        if (cancelled || startup && !visible.length) return;
        if (startup && document.querySelector('dialog:modal')) {
          message(tr('recovery.found'));
          return;
        }
        setConfirm(''); setError(''); setItems(visible);
        dialog.current!.showModal();
      } catch (e) {
        if (!cancelled) message(tr('recovery.readFailed', { error: e }));
      }
    };
    void show();
    return () => { cancelled = true; };
  }, [request, startup]);
  async function run(item: Snapshot, remove: boolean) {
    setBusy(true); setError('');
    try {
      if (remove) {
        await window.__TAURI__.core.invoke('remove_project_snapshot', { id: item.id, archive: false });
        setItems(items.filter(entry => entry.id !== item.id));
        setConfirm('');
        if (startup && items.length === 1) dialog.current!.close();
      } else if (await restoreProjectSnapshot(item.id, item.name)) {
        dialog.current!.close();
      }
    } catch (e) {
      setError(tr(remove ? 'recovery.deleteFailed' : 'recovery.restoreFailed', { error: e }));
    } finally { setBusy(false); }
  }
  return <dialog className="recovery-dialog" ref={dialog} aria-labelledby="recovery-title"
    onCancel={e => { if (busy) e.preventDefault(); }}>
    <h2 id="recovery-title">{startup ? tr('recovery.unsaved') : tr('recovery.title')}</h2>
    <p>{startup ? tr('recovery.laterHint') : tr('recovery.explanation')}{tr('recovery.copyHint')}</p>
    <ul className="recovery-list">
      {items.map(item => <li key={item.id}>
        <div>
          <strong>{item.name}</strong>
          <span>{isDraft(item) ? tr('recovery.autosave') : tr('recovery.history')} · {date.format(item.time)}</span>
          {item.path && <span className="recovery-path" title={item.path}>{item.path}</span>}
        </div>
        {confirm === item.id ? <>
          <Button icon="close" variant="ghost" disabled={busy} onClick={() => setConfirm('')}>{tr('common.cancel')}</Button>
          <Button icon="delete" disabled={busy} onClick={() => void run(item, true)}>{tr('recovery.confirmDelete')}</Button>
        </> : <>
          <Button icon="replay" disabled={busy} onClick={() => void run(item, false)}>{tr('recovery.restoreCopy')}</Button>
          <Button icon="delete" variant="ghost" aria-label={tr('recovery.deleteRecord', { name: item.name })} disabled={busy} onClick={() => setConfirm(item.id)} />
        </>}
      </li>)}
    </ul>
    {!items.length && <p>{tr('recovery.none')}</p>}
    {error && <p role="alert">{error}</p>}
    <SaveDialogActions closeLabel={startup ? tr('common.later') : tr('common.close')} busy={busy} onClose={() => dialog.current!.close()} />
  </dialog>;
}
