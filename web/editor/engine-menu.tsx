import { tr } from '../lib/i18n.ts';
import { useRef, useState, useSyncExternalStore } from 'react';
import { engineSnapshot, subscribeEngine, currentEngineProfile, readyEngine, selectEngine, addEngine, restartEngine, saveEngineSettings } from '../lib/engine-manager.ts';
import { cancelEngineAnalysis } from '../app/analysis.ts';
import { Button } from './ui/button';
import { SaveDialogActions } from './ui/dialog-actions';
import { DropdownSubmenu, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator } from './ui/dropdown-menu';
import { isComponent } from '../lib/components';

export function useEngineMenu() {
  const state = useSyncExternalStore(subscribeEngine, engineSnapshot);
  const dialog = useRef<HTMLDialogElement>(null);
  const [view, setView] = useState('settings');
  const [draft, setDraft] = useState(state.settings);
  const [error, setError] = useState('');
  const [working, setWorking] = useState(false);
  const run = async (action: () => Promise<unknown>) => {
    setError(''); setWorking(true);
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setWorking(false); }
  };
  const show = (mode: string) => {
    setView(mode); setError(''); setDraft({ ...engineSnapshot().settings }); dialog.current!.showModal();
    if (mode === 'settings' || mode === 'info') void run(async () => { await readyEngine(); setDraft({ ...engineSnapshot().settings }); });
  };
  const limits = (name: string, cap: number) => {
    const o = state.info?.options[name];
    return o?.type === 'spin' ? { min: Math.max(1, o.min ?? 1), max: Math.min(cap, o.max ?? 1), disabled: (o.max ?? 1) <= 1 } : { min: 1, max: 1, disabled: true };
  };
  const locked = working || state.busy;
  return {
    analyzing: state.analyzing, locked,
    menu: <DropdownSubmenu icon="memory" label={tr('engine.name')}>
      <DropdownMenuLabel>{currentEngineProfile().name}{state.analyzing ? tr('engine.analyzingSuffix') : state.ready ? tr('engine.readySuffix') : tr('engine.idleSuffix')}</DropdownMenuLabel>
      <DropdownMenuItem icon="memory" disabled={locked || state.analyzing} onSelect={() => show('select')}>{tr('engine.selectDialog')}</DropdownMenuItem>
      <DropdownMenuItem icon="add" disabled={locked || state.analyzing} onSelect={() => { setView('select'); dialog.current!.showModal(); void run(addEngine); }}>{tr('engine.add')}</DropdownMenuItem>
      <DropdownMenuItem icon="restart_alt" disabled={locked} onSelect={() => { setView('info'); dialog.current!.showModal(); void run(async () => { await cancelEngineAnalysis(); await restartEngine(); }); }}>{tr('engine.restart')}</DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem icon="info" disabled={locked} onSelect={() => show('info')}>{tr('engine.infoDialog')}</DropdownMenuItem>
      <DropdownMenuItem icon="settings" disabled={locked || state.analyzing} onSelect={() => show('settings')}>{tr('engine.settingsDialog')}</DropdownMenuItem>
    </DropdownSubmenu>,
    dialog: <dialog ref={dialog} className="engine-dialog" aria-labelledby="engine-dialog-title" onCancel={e => { if (locked) e.preventDefault(); }}>
      <form onChange={() => setError('')} onSubmit={e => { e.preventDefault(); if (view === 'settings') void run(async () => { await saveEngineSettings(draft); dialog.current!.close(); }); }}>
        <h2 id="engine-dialog-title">{view === 'settings' ? tr('engine.settings') : view === 'select' ? tr('engine.select') : tr('engine.info')}</h2>
        <p>{currentEngineProfile().name}</p>
        {view === 'select' && <>
          <label>{tr('engine.current')}<select value={state.selected} disabled={locked || state.analyzing} onChange={e => void run(() => selectEngine(e.target.value))}>
            {state.entries.map((entry: { id: string; name: string }) => <option key={entry.id} value={entry.id}>{entry.name}{entry.id === 'builtin' ? tr('engine.builtinNote') : ''}</option>)}
          </select></label>
          <p>{tr('engine.startAfterAdd')}</p>
          <Button icon="add" disabled={locked || state.analyzing} onClick={() => void run(addEngine)}>{tr('engine.add')}</Button>
        </>}
        {view === 'settings' && <>
          <fieldset disabled={locked || state.analyzing} className="engine-fields">
            <label>{tr('engine.threads')}<input aria-label={tr('engine.threads')} type="number" required {...limits('Threads', 256)} value={draft.threads} onChange={e => setDraft({ ...draft, threads: Number(e.target.value) })} /></label>
            <label>{tr('engine.hash')}<input aria-label={tr('engine.hash')} type="number" required {...limits('Hash', 65536)} value={draft.hash} onChange={e => setDraft({ ...draft, hash: Number(e.target.value) })} /></label>
            <label>{tr('engine.timeLimit')}<input aria-label={tr('engine.secondsPerPosition')} type="number" required min={0} max={300} step={0.1} value={draft.movetime / 1000} onChange={e => setDraft({ ...draft, movetime: Math.round(Number(e.target.value) * 1000) })} /></label>
            <label>{tr('engine.depthLimit')}<input aria-label={tr('engine.depth')} type="number" required min={0} max={128} value={draft.depth} onChange={e => setDraft({ ...draft, depth: Number(e.target.value) })} /></label>
            <label>{tr('engine.lines')}<input aria-label={tr('engine.lines')} type="number" required {...limits('MultiPV', 16)} value={draft.multipv} onChange={e => setDraft({ ...draft, multipv: Number(e.target.value) })} /></label>
          </fieldset>
        </>}
        {view === 'info' && <dl className="engine-info">
          <dt>{tr('common.status')}</dt><dd>{locked ? tr('engine.starting') : state.analyzing ? tr('engine.analyzing') : state.ready ? tr('engine.ready') : tr('engine.notStarted')}</dd>
          <dt>{tr('common.name')}</dt><dd>{state.info?.name || currentEngineProfile().name}</dd>
          <dt>{tr('common.author')}</dt><dd>{state.info?.author || '—'}</dd>
          <dt>{tr('common.type')}</dt><dd>{state.info?.type || '—'}</dd>
          <dt>{tr('common.location')}</dt><dd>{isComponent(state.info?.path) ? tr('engine.directory') : state.info?.path || tr('engine.bundled')}</dd>
          <dt>{tr('engine.parameters')}</dt><dd>{tr('engine.threadCount', { count: state.settings.threads })} · {state.info?.options.Hash ? tr('engine.hashSize', { size: state.settings.hash }) : tr('engine.hashFixed')} · {tr('engine.lineCount', { count: state.settings.multipv })}</dd>
          <dt>{tr('engine.limits')}</dt><dd>{tr('engine.depth')} {state.settings.depth || tr('common.unlimited')} · {state.settings.movetime ? tr('engine.timePerPosition', { time: state.settings.movetime / 1000 }) : tr('engine.unlimitedTime')}</dd>
        </dl>}
        {(error || state.error) && <p role="alert" className="engine-error">{error || state.error}</p>}
        <SaveDialogActions closeLabel={tr('common.close')} saveLabel={view === 'settings' ? tr('common.saveSettings') : undefined}
          busy={locked} saveDisabled={state.analyzing} onClose={() => dialog.current!.close()} />
      </form>
    </dialog>,
  };
}
