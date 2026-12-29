import { tr, localizedTable } from '../lib/i18n.ts';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { componentCatalog, componentKey, componentName, ffmpegName, isComponent, openComponents,
  type Catalog, type ComponentEntry, type Kind } from '../lib/components';
import { addEngine, engineSnapshot, selectEngine, subscribeEngine, syncInstalledEngines } from '../lib/engine-manager';
import { getFfmpegPath, saveFfmpegPath } from '../lib/video';
import { message } from '../app/dom.ts';
import { Button } from './ui/button';
import { MaterialIcon } from './ui/material-icon';
import { SaveDialogActions } from './ui/dialog-actions';
import gpl from '../../licenses/ffmpeg/COPYING.txt?raw';
import dependencies from '../../licenses/components/NOTICE.txt?raw';
import zlib from '../../licenses/ffmpeg/ZLIB.txt?raw';
import ffmpegSource from '../../licenses/ffmpeg/SOURCE.md?raw';
import stockfishSource from '../../licenses/stockfish/SOURCE.md?raw';
import './component-manager.css';

const kinds: Kind[] = ['stockfish', 'ffmpeg'];
const labels = localizedTable(() => ({ stockfish: tr('component.stockfish'), ffmpeg: tr('component.ffmpeg') }));
const names = localizedTable(() => ({ stockfish: tr('component.stockfishLite'), ffmpeg: tr('component.ffmpegLite') }));
const mb = (bytes: number) => tr('unit.mib', { value: (bytes / 1048576).toFixed(1) });
const welcomeKey = 'plymotion.components.welcome.v1';
const reason = (e: unknown) => e instanceof Error ? e.message : String(e);
type Notice = { kind: Kind; item?: ComponentEntry };
type Task = { item: ComponentEntry; bytes: number; cancelling: boolean };

function License({ notice, busy, run }: {
  notice: Notice; busy: boolean; run: (action: () => Promise<string>) => void;
}) {
  const { kind, item } = notice, chess = kind === 'stockfish';
  const details = item
    ? [tr('component.downloadUrl'), item.url, tr('component.sourceUrl'), item.source, tr('component.archiveSha'), item.archiveSha256, tr('component.exeSha'), item.exeSha256].join('\n')
    : chess ? stockfishSource : ffmpegSource + '\n\n' + zlib;
  return <>
    {item ? <>
      <p>{tr('component.platform', { name: componentName(item) })}<br/>
        {chess ? tr('component.stockfishPublisher') : tr('component.ffmpegPublisher')}
        {tr('component.directDownload')}</p>
      <Button icon="content_copy" disabled={busy} onClick={() => run(async () => {
        await navigator.clipboard.writeText(item.source); return tr('component.copied');
      })}>{tr('component.copyUrl')}</Button>
    </> : <>
      {chess ? <p>{tr('component.bundledStockfish')}<br/>{tr('component.stockfishCopyright')}</p>
        : <p>{tr('component.bundledFfmpeg')}<br/>{tr('component.ffmpegCopyright')}</p>}
      <p>{tr(chess ? 'component.stockfishLicense' : 'component.ffmpegLicense')}</p>
      <Button icon="file_download" disabled={busy} onClick={() => run(async () => {
        const saved = await window.__TAURI__.core.invoke<boolean>(chess ? 'export_stockfish_source' : 'export_ffmpeg_source');
        return saved ? tr('component.sourceSaved') : '';
      })}>{tr('component.exportSource')}</Button>
    </>}
    <details className="engine-source"><summary>{tr('component.sourceDetails')}</summary>
      <pre>{[details, '', tr('component.dependencies'), dependencies].join('\n')}</pre>
    </details>
    <textarea className="engine-license" aria-label={tr('component.gpl')} readOnly value={gpl} />
  </>;
}

export function ComponentManager() {
  const engines = useSyncExternalStore(subscribeEngine, engineSnapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const [catalog, setCatalog] = useState<Catalog>();
  const [choice, setChoice] = useState<Record<Kind, string>>({ stockfish: '', ffmpeg: '' });
  const [encoder, setEncoder] = useState(getFfmpegPath);
  const [notice, setNotice] = useState<Notice>();
  const [confirm, setConfirm] = useState<ComponentEntry>();
  const [busy, setBusy] = useState(false);
  const [task, setTask] = useState<Task>();
  const [status, setStatus] = useState(''), [error, setError] = useState('');
  const [welcome, setWelcome] = useState(false);
  const [background, setBackground] = useState(false);
  const current = (kind: Kind) => kind === 'stockfish' ? engines.selected : encoder;
  const label = (kind: Kind) => kind === 'stockfish' ? engines.entries.find(e => e.id === engines.selected)?.name : ffmpegName(encoder);
  const locked = (kind: Kind) => busy || kind === 'stockfish' && (engines.busy || engines.analyzing);
  const clear = () => { setConfirm(undefined); setError(''); setStatus(''); };
  const showNotice = (value?: Notice) => { clear(); setNotice(value); };
  const applyEncoder = (value: string) => { saveFfmpegPath(value); setEncoder(value); };
  const refresh = async () => {
    const result = await componentCatalog();
    if (!result?.entries) throw Error(tr('component.readFailed'));
    setCatalog(result);
    syncInstalledEngines(result.entries);
    const saved = getFfmpegPath();
    if (isComponent(saved) && !result.entries.some(e => e.installed && componentKey(e.id) === saved)) {
      applyEncoder('');
      message(tr('component.ffmpegRestored'));
    } else setEncoder(saved);
    return result;
  };
  useEffect(() => {
    const open = () => {
      setBackground(false); setWelcome(false);
      if (!busy) {
        showNotice();
        void refresh().catch(e => setError(reason(e)));
      }
      if (!dialog.current?.open) dialog.current?.showModal();
    };
    window.addEventListener('plymotion-components', open);
    return () => window.removeEventListener('plymotion-components', open);
  }, [busy]);
  useEffect(() => {
    void refresh().then(result => {
      if (result.supported && !localStorage.getItem(welcomeKey) && !document.querySelector('dialog:modal')) {
        setWelcome(true); localStorage.setItem(welcomeKey, '1');
      }
    }).catch(() => { /* Keep the editor usable even when the component directory is unavailable. */ });
  }, []);
  useEffect(() => {
    if (!welcome) return;
    const timer = window.setTimeout(() => setWelcome(false), 10000);
    return () => window.clearTimeout(timer);
  }, [welcome]);

  function run(action: () => Promise<string>) {
    clear(); setBusy(true);
    void action().then(text => {
      setStatus(text);
      if (!dialog.current?.open && text) message(text);
    }).catch(e => {
      setError(reason(e));
      if (!dialog.current?.open) message(reason(e));
    }).finally(() => { setTask(undefined); setBusy(false); setBackground(false); });
  }
  async function useVersion(kind: Kind, item?: ComponentEntry) {
    const key = item ? componentKey(item.id) : '';
    if (kind === 'stockfish') {
      await selectEngine(key || 'builtin');
    } else {
      await window.__TAURI__.core.invoke('check_ffmpeg', { path: key || null });
      applyEncoder(key);
    }
    return tr('component.enabled', { name: item ? componentName(item) : names[kind] });
  }
  async function install(item: ComponentEntry) {
    const before = current(item.kind);
    setTask({ item, bytes: 0, cancelling: false });
    const timer = window.setInterval(() => {
      void window.__TAURI__.core.invoke<number>('component_progress', { cancel: false })
        .then(bytes => setTask(t => t?.item === item && bytes > t.bytes ? { ...t, bytes } : t))
        .catch(() => {});
    }, 300);
    try {
      await window.__TAURI__.core.invoke('install_component', { id: item.id });
    } finally { window.clearInterval(timer); }
    await refresh();
    const now = item.kind === 'stockfish' ? engineSnapshot().selected : getFfmpegPath();
    if (now !== before || item.kind === 'stockfish' && (engineSnapshot().busy || engineSnapshot().analyzing)) {
      return tr('component.installed', { name: componentName(item) });
    }
    return useVersion(item.kind, item);
  }
  function cancel() {
    setTask(t => t && { ...t, cancelling: true });
    void window.__TAURI__.core.invoke('component_progress', { cancel: true }).catch(e => setError(reason(e)));
  }
  async function uninstall(item: ComponentEntry) {
    if (current(item.kind) === componentKey(item.id)) await useVersion(item.kind);
    await window.__TAURI__.core.invoke('uninstall_component', { id: item.id });
    await refresh();
    return tr('component.removed', { name: componentName(item) });
  }
  async function local(kind: Kind) {
    if (kind === 'stockfish') { await addEngine(); return ''; }
    const path = await window.__TAURI__.core.invoke<string | null>('pick_ffmpeg');
    if (!path) return '';
    const info = await window.__TAURI__.core.invoke<string>('check_ffmpeg', { path });
    applyEncoder(path);
    return info;
  }

  const progress = task && <div className="component-progress">
    <span>{task.cancelling ? tr('component.cancelling') : task.bytes === task.item.size ? tr('component.verifying') : tr('component.downloading')} · {componentName(task.item)}</span>
    <span>{mb(task.bytes)} / {mb(task.item.size)}</span>
    <progress aria-label={tr('component.progress')} value={task.bytes} max={task.item.size} />
    <Button size="sm" variant="ghost" icon="close" disabled={task.cancelling} onClick={cancel}>{tr('component.cancelDownload')}</Button>
  </div>;

  return <>
    {welcome && <aside className="component-float component-welcome">
      <span>{tr('component.welcome')}</span>
      <Button icon="dashboard" size="sm" onClick={openComponents}>{tr('component.manager')}</Button>
      <Button icon="close" size="sm" variant="ghost" aria-label={tr('component.later')} onClick={() => setWelcome(false)} />
    </aside>}
    {background && task && <aside className="component-float">{progress}
      <Button icon="dashboard" size="sm" onClick={openComponents}>{tr('component.open')}</Button>
    </aside>}
    <dialog ref={dialog} className="component-manager" aria-labelledby="component-title"
      onCancel={e => { if (busy && !task) e.preventDefault(); }}
      onClose={() => { if (task) setBackground(true); }}>
      <h2 id="component-title">{notice ? tr('component.licenseFor', { name: labels[notice.kind] }) : tr('component.manager')}</h2>
      {notice ? <License notice={notice} busy={busy} run={run} /> : <>
        {catalog && !catalog.supported && <p role="alert">{tr('component.localOnly')}</p>}
        {kinds.map(kind => {
          const options = catalog?.entries.filter(e => e.kind === kind) ?? [];
          const selected = options.find(e => e.id === choice[kind]) ?? options[0];
          const native = kind === 'stockfish', active = selected && current(kind) === componentKey(selected.id);
          const builtin = current(kind) === (native ? 'builtin' : '');
          const latest = options[0];
          const available = latest && !latest.installed && !latest.broken && options.some(e => e.installed);
          const upgrade = selected === latest && available;
          const disabled = !catalog || locked(kind) || !!confirm;
          return <section key={kind} aria-label={labels[kind]} className="component-section">
            <div className="component-heading">
              <MaterialIcon name={native ? 'memory' : 'video_file'} />
              <strong>{native ? tr('component.analysisEngine') : tr('component.videoEncoder')}</strong>
              <span title={native ? undefined : encoder}>{tr('component.current', { name: label(kind) })}</span>
              <Button size="sm" icon="folder_open" variant="ghost" disabled={disabled} onClick={() => run(() => local(kind))}>{tr('component.chooseLocal')}</Button>
            </div>
            <div className="component-row">
              <div><strong>{names[kind]}</strong><small>{native ? tr('component.wasm') : tr('component.codecs')}</small></div>
              <Button icon="description" size="sm" variant="ghost" disabled={busy || !!confirm} onClick={() => showNotice({ kind })}>{tr('component.license')}</Button>
              <Button icon="check" disabled={builtin || disabled} size="sm" onClick={() => run(() => useVersion(kind))}>{builtin ? tr('component.active') : tr('component.useBuiltIn')}</Button>
            </div>
            {selected && catalog?.supported && <div className="component-row">
              <div>
                <select aria-label={tr('component.versions', { name: labels[kind] })} disabled={disabled} value={selected.id} onChange={e => {
                  clear(); setChoice(s => ({ ...s, [kind]: e.target.value }));
                }}>
                  {options.map((opt, index) => <option value={opt.id} key={opt.id}>{componentName(opt)}{index === 0 ? tr('component.recommended') : ''}{opt.installed ? tr('component.installedSuffix') : ''}</option>)}
                </select>
                <small>{native ? tr('component.stockfishOfficial') : tr('component.gyan')} · {selected.broken ? tr('component.incomplete') : selected.installed ? tr('component.installedSize', { size: mb(selected.exeSize) }) : tr('component.downloadSize', { size: mb(selected.size) })}</small>
              </div>
              {available && selected !== latest && <Button icon="refresh" variant="ghost" size="sm" disabled={disabled}
                onClick={() => { clear(); setChoice(s => ({ ...s, [kind]: latest.id })); }}>{tr('component.latest', { version: latest.version })}</Button>}
              <Button icon="description" size="sm" variant="ghost" disabled={busy || !!confirm} onClick={() => showNotice({ kind, item: selected })}>{tr('component.license')}</Button>
              {(selected.installed || selected.broken) && <Button size="sm" icon="delete" variant="ghost" disabled={disabled} onClick={() => { clear(); setConfirm(selected); }}>{tr('component.uninstall')}</Button>}
              {!selected.broken && <Button size="sm" icon={selected.installed ? 'check' : upgrade ? 'refresh' : 'file_download'}
                disabled={disabled || active} variant={active ? 'default' : 'accent'}
                onClick={() => run(() => selected.installed ? useVersion(kind, selected) : install(selected))}>
                {active ? tr('component.active') : selected.installed ? tr('component.enable') : upgrade ? tr('component.update') : tr('component.install')}
              </Button>}
            </div>}
          </section>;
        })}
        {progress}
        {confirm && <div className="component-confirm">
          <span>{tr('component.confirm', { name: componentName(confirm) })}{' '}{current(confirm.kind) === componentKey(confirm.id) && tr('component.switchAutomatically')}</span>
          <Button icon="close" variant="ghost" onClick={clear}>{tr('common.cancel')}</Button>
          <Button icon="delete" onClick={() => run(() => uninstall(confirm))}>{tr('component.confirmUninstall')}</Button>
        </div>}
        {catalog && !confirm && !busy && <p className="component-path" title={catalog.directory}>{tr('component.installPath', { path: catalog.directory })}</p>}
      </>}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="component-actions">
        {notice && <Button icon="undo" disabled={busy} onClick={() => showNotice()}>{tr('component.back')}</Button>}
        {!notice && <Button icon="refresh" disabled={busy || !!confirm} variant="ghost" onClick={() => run(async () => { await refresh(); return tr('component.refreshed'); })}>{tr('component.refresh')}</Button>}
        <SaveDialogActions busy={busy && !task} closeLabel={task ? tr('component.background') : tr('common.close')} onClose={() => dialog.current!.close()} />
      </div>
    </dialog>
  </>;
}
