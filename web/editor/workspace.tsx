import { currentLocale, subscribeLocale, tr } from '../lib/i18n.ts';
import { dockMessages } from './dock-messages.ts';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ComponentType } from 'react';
import { productName, version } from '../../tauri.conf.json';
import { DockviewReact, themeDark, type DockviewApi, type DockviewReadyEvent, type IDockviewPanelProps, type SerializedDockview } from 'dockview-react';
import type { MaterialIconName } from '../lib/material-icons.ts';
import { message as notify } from '../app/dom.ts';
import { selectCamera } from '../app/selection.ts';
import { refreshPreview } from '../app/transport.ts';
import { showAnnotations } from '../app/annotations.ts';
import { runEditorCommand } from '../app/commands.ts';
import { useEditor } from './store';
import { TimelinePanel } from './timeline';
import { Inspector } from './inspector';
import { showBoardMenu, showMoveMenu } from './board-menu';
import { installBoardOverlays } from './board-overlays';
import { showTextMenu } from './text-menu';
import { ContextMenuHost, dismissContextMenu } from './ui/context-menu';
import { Assets } from './assets';
import { installFileDrops } from './media-import';
import { legacyPanels } from './legacy';
import { SaveDialogActions } from './ui/dialog-actions';
import { MenuBar, DropdownMenu, DropdownMenuItem, DropdownSubmenu, DropdownMenuSeparator } from './ui/dropdown-menu';
import { layoutVersion, panelMinimumWidths, panelTitles, parseLayout, storageKey, usePanelMinimumWidth } from './workspace-layout';
import { ChessMenu, EditMenu, PlaybackMenu, ProjectMenu, SettingsMenu, TimelineMenu, VisualMenu } from './main-menu';
import { openDetachedPreview } from './preview-bridge';
import { CreationPanel } from './creation-panel';
import { MusicPanel } from './camera-panel';
import { CameraPreview } from './camera-preview';
import { ShortcutDialog } from './shortcut-dialog';
import { ProjectRecovery } from './project-recovery';
import { ComponentManager } from './component-manager';

function LegacyContent({ name }: { name: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const content = legacyPanels.get(name)!;
    ref.current!.append(content);
    return () => { document.getElementById('legacy-parking')!.append(content); };
  }, [name]);
  return <div className={`legacy-host host-${name}`} ref={ref} />;
}

function LegacyPanel({ api }: IDockviewPanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  usePanelMinimumWidth(api);
  useLayoutEffect(() => {
    if (api.id !== 'preview') return;
    const removeOverlays = installBoardOverlays(ref.current!.querySelector<HTMLElement>('#board')!, () => api.isVisible);
    let previous = '', frame = 0;
    const fit = (bounds: HTMLElement = ref.current!) => {
      const host = ref.current!;
      if (!api.isVisible || !bounds.clientWidth) { refreshPreview(); return; }
      const size = Math.max(180, Math.min(bounds.clientWidth - 36, bounds.clientHeight - 90));
      const value = `${Math.round(size)}px`;
      if (value !== previous) {
        previous = value;
        (host.querySelector('.board-panel') as HTMLElement).style.width = value;
        refreshPreview();
      }
    };
    const scheduleFit = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => fit());
    };
    // The group is sized before Dockview positions its overlay on the first frame.
    fit(document.getElementById(api.group.model.contentContainerId) || ref.current!);
    const observer = new ResizeObserver(scheduleFit); observer.observe(ref.current!);
    const visibility = api.onDidVisibilityChange(() => { previous = ''; scheduleFit(); });
    return () => { removeOverlays(); observer.disconnect(); visibility.dispose(); cancelAnimationFrame(frame); refreshPreview(); };
  }, [api]);
  return <div ref={ref} className={`panel-body pane-${api.id}`} onContextMenu={event => {
    const target = event.target as Element;
    if (api.id === 'preview') showBoardMenu(event);
    const move = api.id === 'moves' && target.closest<HTMLElement>('.move-button[data-ply]');
    if (move) showMoveMenu(event, Number(move.dataset.ply) - 1);
  }}><LegacyContent name={api.id} /></div>;
}

// Dockview keeps its portals mounted, including inactive and floating panels.
// Subscribe each portal without remounting tools, losing selections or resetting zoom.
function localizedPanel(Panel: ComponentType<IDockviewPanelProps>) {
  return function LocalizedPanel(props: IDockviewPanelProps) {
    useSyncExternalStore(subscribeLocale, currentLocale);
    return <Panel {...props} />;
  };
}
const components = {
  // Old layouts are deserialized before their retired panels are closed.
  camera: () => null, annotations: () => null,
  creation: localizedPanel(CreationPanel), legacy: LegacyPanel,
  inspector: localizedPanel(Inspector), assets: localizedPanel(Assets), timeline: localizedPanel(TimelinePanel),
  music: localizedPanel(MusicPanel), 'camera-preview': localizedPanel(CameraPreview),
};
const panelIcons: Record<string, MaterialIconName> = { creation: 'tune', annotations: 'dashboard', preview: 'image', moves: 'list', assets: 'folder_open', analysis: 'analytics', inspector: 'tune', timeline: 'timeline', camera: 'tune', music: 'volume_up', 'camera-preview': 'image' };
const panelComponent = (id: string) => ['preview', 'moves', 'analysis'].includes(id) ? 'legacy' : id;

export function App({ onReady }: { onReady: () => void }) {
  const language = useSyncExternalStore(subscribeLocale, currentLocale);
  const projectName = useEditor(s => s.projectName), dirty = useEditor(s => s.dirty);
  const projectPath = useEditor(s => s.projectPath);
  const title = `${productName} ${version} - ${projectPath || projectName}${dirty ? ' *' : ''}`;
  const apiRef = useRef<DockviewApi | null>(null), saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [layoutReady, setLayoutReady] = useState(false);
  const [recoveryRequest, setRecoveryRequest] = useState(0);
  const [customNames, setCustomNames] = useState<string[]>([]);
  const [customLayoutName, setLayoutName] = useState<string | null>(null);
  const layoutName = customLayoutName ?? tr('workspace.mine');
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cleanup = useRef<(() => void) | undefined>(undefined);
  const write = (key: string, value: unknown) => {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { notify(tr('workspace.saveFailed')); return false; }
  };
  const openPanel = (id: string, inactive = false) => {
    const api = apiRef.current!;
    if (id === 'camera') return selectCamera();
    if (id === 'annotations') return showAnnotations();
    const existing = api.getPanel(id);
    if (existing) { existing.api.setActive(); return existing; }
    const side = ['creation', 'inspector', 'music'].includes(id);
    const group = side ? api.getPanel('inspector') || api.getPanel('analysis') || api.getPanel('creation') || api.getPanel('music') : api.activePanel;
    return api.addPanel({ id, component: panelComponent(id), title: panelTitles[id], renderer: 'always',
      minimumWidth: panelMinimumWidths[id], inactive,
      ...(group ? { position: { referencePanel: group.id, direction: 'within' as const } } :
        side ? { position: { direction: 'right' as const }, initialWidth: 366 } : {}) });
  };
  const detachPreview = () => {
    void openDetachedPreview().then(open => {
      if (open) apiRef.current?.getPanel('camera-preview')?.api.close();
    }).catch(error => notify(error instanceof Error ? error.message : String(error)));
  };
  const resetWorkspace = () => {
    const api = apiRef.current!; api.clear();
    api.addPanel({ id: 'preview', title: panelTitles.preview, component: 'legacy', renderer: 'always', minimumWidth: panelMinimumWidths.preview });
    api.addPanel({ id: 'camera-preview', title: panelTitles['camera-preview'], component: 'camera-preview', renderer: 'always', inactive: true,
      minimumWidth: panelMinimumWidths['camera-preview'], position: { referencePanel: 'preview', direction: 'within' } });
    const compact = window.innerWidth < 900;
    api.addPanel({ id: 'moves', title: panelTitles.moves, component: 'legacy', renderer: 'always', initialWidth: 310, minimumWidth: panelMinimumWidths.moves,
      position: { referencePanel: 'preview', direction: compact ? 'within' : 'left' } });
    api.addPanel({ id: 'assets', title: panelTitles.assets, component: 'assets', renderer: 'always', inactive: true, position: { referencePanel: 'moves', direction: 'within' } });
    // Allow 364px inside the shared properties dock and its two 1px borders. Restored workspaces keep their own sizes.
    api.addPanel({ id: 'analysis', title: panelTitles.analysis, component: 'legacy', renderer: 'always', initialWidth: window.innerWidth >= 960 ? 366 : 305,
      position: { referencePanel: 'preview', direction: compact ? 'within' : 'right' } });
    for (const id of ['inspector', 'music']) api.addPanel({ id, title: panelTitles[id], component: panelComponent(id), renderer: 'always', inactive: true,
      position: { referencePanel: 'analysis', direction: 'within' } });
    // Reserve space for the ruler, move strip and at least one complete V track.
    const timelineHeight = Math.max(244, Math.min(342, Math.round(window.innerHeight * .32)));
    api.addPanel({ id: 'timeline', title: panelTitles.timeline, component: 'timeline', initialHeight: timelineHeight,
      position: { direction: 'below' } });
    api.getPanel('preview')!.api.setActive();
  };
  const restore = (key: string) => {
    try {
      const { layout, splitCamera } = parseLayout(localStorage.getItem(key));
      const api = apiRef.current!;
      api.fromJSON(layout as SerializedDockview);
      const old = api.panels.filter(p => p.id === 'camera' || p.id === 'annotations');
      const visible = old.find(p => p.api.isVisible);
      if (old.length && !api.getPanel('inspector')) {
        api.addPanel({ id: 'inspector', title: panelTitles.inspector, component: 'inspector', renderer: 'always',
          inactive: !visible, position: { referencePanel: (visible || old[0]).id, direction: 'within' } });
      }
      for (const panel of old) panel.api.close();
      if (visible) api.getPanel('inspector')?.api.setActive();
      // Only old layouts combined these panels. New layouts can intentionally omit music.
      if (splitCamera) openPanel('music', true);
      if (key !== storageKey) notify(tr('workspace.restored'));
      return true;
    } catch {
      if (key !== storageKey) notify(tr('workspace.unavailable'));
      return false;
    }
  };
  const deleteLayout = (name: string) => {
    localStorage.removeItem(`${storageKey}:${name}`);
    setCustomNames(names => names.filter(n => n !== name));
    notify(tr('workspace.deleted', { name }));
  };
  const ready = ({ api }: DockviewReadyEvent) => {
    apiRef.current = api;
    if (!restore(storageKey)) resetWorkspace();
    try { setCustomNames(Object.keys(localStorage).filter(k => k.startsWith(`${storageKey}:`)).map(k => k.slice(storageKey.length + 1))); } catch { /* Defaults remain available. */ }
    const persist = () => write(storageKey, { version: layoutVersion, layout: api.toJSON() });
    const subscription = api.onDidLayoutChange(() => { clearTimeout(saveTimer.current); saveTimer.current = setTimeout(persist, 250); });
    window.addEventListener('pagehide', persist);
    cleanup.current = () => { clearTimeout(saveTimer.current); subscription.dispose(); window.removeEventListener('pagehide', persist); };
    setLayoutReady(true);
  };
  // Dockview queues its panel portals in ready(). Wait for React to commit them.
  useEffect(() => { if (layoutReady) onReady(); }, [layoutReady, onReady]);
  useLayoutEffect(() => {
    dismissContextMenu();
    // Do not leave notifications about earlier panel actions in the old language.
    for (const live of document.querySelectorAll('.dv-live-region, .dv-live-region-assertive')) live.textContent = '';
    for (const panel of apiRef.current?.panels ?? []) {
      const title = panelTitles[panel.id];
      if (!title) continue;
      if (panel.title !== title) panel.api.setTitle(title);
      // Dockview skips its title event when two languages share the same tab text.
      else panel.view.tab.element.querySelector('.dv-default-tab-action')?.setAttribute('aria-label', dockMessages.closeTab(title));
    }
  }, [language]);
  useEffect(() => () => cleanup.current?.(), []);
  useEffect(() => installFileDrops(() => openPanel('assets')), []);
  useEffect(() => useEditor.subscribe((state, previous) => {
    if (state.project !== previous.project || state.fileBusy || state.editing) dismissContextMenu();
  }), []);
  useEffect(() => {
    const compose = () => openPanel('creation');
    const inspect = () => {
      if (!apiRef.current?.getPanel('inspector')?.api.isVisible) openPanel('inspector');
    };
    const music = () => openPanel('music');
    document.addEventListener('contextmenu', showTextMenu);
    window.addEventListener('plymotion-music', music);
    window.addEventListener('plymotion-detach-preview', detachPreview);
    window.addEventListener('plymotion-inspector', inspect);
    window.addEventListener('plymotion-creation', compose);
    return () => {
      document.removeEventListener('contextmenu', showTextMenu);
      window.removeEventListener('plymotion-music', music);
      window.removeEventListener('plymotion-detach-preview', detachPreview);
      window.removeEventListener('plymotion-inspector', inspect);
      window.removeEventListener('plymotion-creation', compose);
    };
  }, []);
  useEffect(() => { const restorePreview = () => openPanel('camera-preview'); window.addEventListener('plymotion-return-preview', restorePreview); return () => window.removeEventListener('plymotion-return-preview', restorePreview); }, []);
  useLayoutEffect(() => {
    document.title = title;
    void window.__TAURI__.window?.getCurrentWindow().setTitle(title).catch(error => console.error(tr('workspace.titleFailed'), error));
  }, [title]);
  return <div className="editor-shell workspace"><MenuBar first="F">
    <ProjectMenu recover={() => setRecoveryRequest(n => n + 1)} />
    <EditMenu />
    <ChessMenu openPanel={openPanel} />
    <VisualMenu openPanel={openPanel} />
    <TimelineMenu openPanel={openPanel} zoom={id => {
      if (apiRef.current?.getPanel('timeline')?.api.isVisible) return runEditorCommand(id);
      openPanel('timeline');
      requestAnimationFrame(() => runEditorCommand(id));
    }} />
    <PlaybackMenu />
    <DropdownMenu label={tr('menu.window')} mnemonic="W">
      <DropdownSubmenu icon="dashboard" label={tr('workspace.name')}>
        <DropdownMenuItem icon="save" onSelect={() => dialogRef.current!.showModal()}>{tr('workspace.saveAs')}</DropdownMenuItem>
        {customNames.map(name => <DropdownMenuItem icon="dashboard" key={name} onSelect={() => { if (!restore(`${storageKey}:${name}`)) resetWorkspace(); }}>{name}</DropdownMenuItem>)}
        {customNames.length > 0 && <DropdownSubmenu icon="delete" label={tr('workspace.delete')}>
          {customNames.map(name => <DropdownMenuItem icon="delete" key={name} onSelect={() => deleteLayout(name)}>{name}</DropdownMenuItem>)}
        </DropdownSubmenu>}
        <DropdownMenuSeparator /><DropdownMenuItem icon="restart_alt" onSelect={() => { resetWorkspace(); notify(tr('workspace.defaultRestored')); }}>{tr('workspace.reset')}</DropdownMenuItem>
      </DropdownSubmenu>
      <DropdownMenuSeparator />
      {Object.entries(panelTitles).filter(([id]) => id !== 'camera' && id !== 'annotations').map(([id, title]) => <DropdownMenuItem icon={panelIcons[id]} key={id} onSelect={() => openPanel(id)}>{title}</DropdownMenuItem>)}
      <DropdownMenuSeparator /><DropdownMenuItem icon="open_in_new" onSelect={() => { const api = apiRef.current!; if (api.activePanel) api.addFloatingGroup(api.activePanel, { x: 90, y: 65, width: 580, height: 480 }); }}>{tr('workspace.floatPanel')}</DropdownMenuItem>
      <DropdownMenuItem icon="open_in_new" onSelect={detachPreview}>{tr('preview.detached')}</DropdownMenuItem>
      <DropdownMenuItem icon="close" onSelect={() => apiRef.current?.activePanel?.api.close()}>{tr('workspace.closePanel')}</DropdownMenuItem>
    </DropdownMenu>
    <SettingsMenu />
  </MenuBar><div className="dock-container"><DockviewReact components={components} theme={themeDark} onReady={ready} messages={dockMessages}
    watermarkComponent={() => <div className="empty-state">{tr('workspace.empty')}</div>} /></div>
    <ContextMenuHost />
    <ShortcutDialog />
    <ProjectRecovery request={recoveryRequest} />
    <ComponentManager />
    <dialog ref={dialogRef} aria-labelledby="layout-title"><form onSubmit={e => { e.preventDefault(); const name = layoutName.trim(); if (!name) return;
      if (write(`${storageKey}:${name}`, { version: layoutVersion, layout: apiRef.current!.toJSON() })) { setCustomNames(names => [...new Set([...names, name])]); notify(tr('workspace.saved', { name })); dialogRef.current!.close(); }
    }}><h2 id="layout-title">{tr('workspace.saveDialog')}</h2>
      <label>{tr('workspace.layoutName')}<input autoFocus required maxLength={40} value={layoutName} onChange={e => setLayoutName(e.target.value)} /></label>
      <SaveDialogActions saveLabel={tr('workspace.save')} onClose={() => dialogRef.current!.close()} />
    </form></dialog>
  </div>;
}
