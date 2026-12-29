import { tr } from '../lib/i18n.ts';
import { useRef, useState } from 'react';
import { getFfmpegPath, saveFfmpegPath } from '../lib/video.ts';
import { componentCatalog, componentKey, componentName, isComponent, type ComponentEntry } from '../lib/components';
import { Button } from './ui/button';
import { SaveDialogActions } from './ui/dialog-actions';
import { DropdownMenuItem } from './ui/dropdown-menu';

export function useFfmpegSettings() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(''), [busy, setBusy] = useState(false);
  const [installed, setInstalled] = useState<ComponentEntry[]>([]);
  const [custom, setCustom] = useState(false);
  const [error, setError] = useState(''), [status, setStatus] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    setError(''); setStatus(''); setBusy(true);
    try { await action(); } catch (caught) { setError(caught instanceof Error ? caught.message : String(caught)); }
    finally { setBusy(false); }
  };
  const check = () => {
    if (custom && !path.trim()) throw new Error(tr('ffmpeg.selectLocal'));
    return window.__TAURI__.core.invoke<string>('check_ffmpeg', { path: path.trim() || null });
  };
  const configure = () => {
    const value = getFfmpegPath();
    setPath(value); setCustom(!!value && value !== 'system' && !isComponent(value));
    setError(''); setStatus(''); dialog.current!.showModal();
    void componentCatalog().then(c => setInstalled(c.entries.filter(item => item.kind === 'ffmpeg' && item.installed)))
      .catch(() => setInstalled([]));
  };
  return {
    menu: <DropdownMenuItem icon="video_file" onSelect={configure}>{tr('ffmpeg.settingsDialog')}</DropdownMenuItem>,
    dialog: <dialog ref={dialog} aria-labelledby="ffmpeg-title" onCancel={e => { if (busy) e.preventDefault(); }}>
      <form onSubmit={e => { e.preventDefault(); void run(async () => { await check(); saveFfmpegPath(path); dialog.current!.close(); }); }}>
        <h2 id="ffmpeg-title">{tr('ffmpeg.settings')}</h2>
        <label>{tr('component.videoEncoder')}<select disabled={busy} value={custom ? 'custom' : path} onChange={e => {
          const local = e.target.value === 'custom';
          setCustom(local); setPath(local ? '' : e.target.value); setError(''); setStatus('');
        }}>
          <option value="">{tr('ffmpeg.bundled')}</option>
          {installed.map(item => <option key={item.id} value={componentKey(item.id)}>{componentName(item)}</option>)}
          <option value="system">{tr('ffmpeg.systemPath')}</option><option value="custom">{tr('ffmpeg.customPath')}</option>
        </select></label>
        {custom && <label>{tr('ffmpeg.path')}<input value={path} disabled={busy} spellCheck={false} placeholder={tr('ffmpeg.placeholder')} onChange={e => { setPath(e.target.value); setError(''); setStatus(''); }} /></label>}
        <div className="dialog-actions">
          <Button icon="folder_open" disabled={busy} onClick={() => void run(async () => {
            const selected = await window.__TAURI__.core.invoke<string | null>('pick_ffmpeg');
            if (selected) { setPath(selected); setCustom(true); }
          })}>{tr('common.browse')}</Button>
          <Button icon="check" disabled={busy} onClick={() => void run(async () => setStatus(await check()))}>{tr('common.check')}</Button>
        </div>
        {busy && <p role="status">{tr('common.working')}</p>}
        {status && <p role="status">{status}</p>}
        {error && <p role="alert" className="engine-error">{error}</p>}
        <SaveDialogActions saveLabel={tr('common.saveSettings')} busy={busy} onClose={() => dialog.current!.close()} />
      </form>
    </dialog>,
  };
}
