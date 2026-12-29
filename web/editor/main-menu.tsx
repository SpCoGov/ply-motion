import { isLocale, languageName, languagePreference, setLanguagePreference, subscribePreference, supportedLocales, tr } from '../lib/i18n.ts';
import { rippleScopes, type RippleScope } from '../lib/sequence-ripple';
import { useRef, useSyncExternalStore } from 'react';
import { productName, version } from '../../tauri.conf.json';
import { message } from '../app/dom.ts';
import { setFollow } from '../app/selection.ts';
import { deleteTimelineSelection } from '../app/edits.ts';
import { analyze } from '../app/analysis.ts';
import { openPremiereExport, openVideoExport } from '../app/video-export.ts';
import { organizeProjectAssets } from '../app/project-files.ts';
import { openPgnImport } from '../app/pgn-import.ts';
import { flipBoard, runEditorCommand } from '../app/commands.ts';
import { openComponents } from '../lib/components';
import { trackState } from '../lib/editing';
import type { MaterialIconName } from '../lib/material-icons';
import { ariaShortcut, commands, shortcutHint, type Command } from '../lib/shortcuts';
import { useEditor } from './store';
import { useShortcuts } from './shortcut-store';
import { selectionActions } from './timeline-menu';
import { basicAnimations, openAnimations } from './animation-actions';
import { AnimationPresetHost } from './animation-dialog';
import { useLayerInsert } from './layer-controls';
import { useEngineMenu } from './engine-menu';
import { useFfmpegSettings } from './export-menu';
import { useMcpMenu } from './mcp-menu';
import { SaveDialogActions } from './ui/dialog-actions';
import { analysisAction, playAction } from './ui/dom-button';
import { DropdownMenu, DropdownSubmenu, DropdownMenuItem as Item, DropdownMenuLabel, DropdownMenuSeparator as Divider, DropdownRadioGroup, DropdownRadioItem } from './ui/dropdown-menu';

function CommandItem({ id, icon, label, disabled, run }: {
  id: Command; icon: MaterialIconName; label?: string; disabled?: boolean; run?: () => void;
}) {
  const keys = useShortcuts(s => s.bindings[id]);
  const busy = useEditor(s => s.fileBusy);
  return <Item icon={icon} disabled={busy || disabled} aria-keyshortcuts={ariaShortcut(keys)}
    onSelect={run ?? (() => runEditorCommand(id))}>
    {label ?? commands[id][1]}{keys.length > 0 && <kbd aria-hidden="true">{shortcutHint(keys)}</kbd>}
  </Item>;
}

export function ProjectMenu({ recover }: { recover: () => void }) {
  const name = useEditor(s => s.projectName), dirty = useEditor(s => s.dirty), busy = useEditor(s => s.fileBusy);
  return <DropdownMenu label={tr('menu.project')} mnemonic="F" disabled={busy}>
    <DropdownMenuLabel>{name}{dirty ? tr('project.unsaved') : ''}</DropdownMenuLabel>
    <CommandItem id="open" icon="folder_open" label={tr('menu.openProject')} />
    <Item icon="file_upload" onSelect={openPgnImport}>{tr('menu.loadPgn')}</Item>
    <Divider />
    <CommandItem id="save" icon="save" />
    <CommandItem id="saveAs" icon="save_as" label={tr('menu.saveAs')} />
    <Item icon="replay" onSelect={recover}>{tr('menu.recover')}</Item>
    <Item icon="list" onSelect={() => void organizeProjectAssets()}>{tr('menu.organize')}</Item>
    <Divider />
    <Item icon="video_file" onSelect={openVideoExport}>{tr('menu.exportVideo')}</Item>
    <Item icon="save_as" onSelect={openPremiereExport}>{tr('premiere.nativeMenu')}<kbd aria-hidden="true">{tr('premiere.projectFormat')}</kbd></Item>
  </DropdownMenu>;
}

export function EditMenu() {
  const undo = useEditor(s => s.canUndo), redo = useEditor(s => s.canRedo);
  const busy = useEditor(s => s.fileBusy || s.editing);
  return <DropdownMenu label={tr('menu.edit')} mnemonic="E" disabled={busy}>
    <CommandItem id="undo" icon="undo" disabled={!undo} />
    <CommandItem id="redo" icon="redo" disabled={!redo} />
    <Divider />
    <ClipCommands />
  </DropdownMenu>;
}

function ClipCommands() {
  const project = useEditor(s => s.project), ids = useEditor(s => s.selectedClipIds), beats = useEditor(s => s.selectedBeatTimes);
  const inspection = useEditor(s => s.inspection);
  const { canCopy, canDelete } = selectionActions(project, ids, beats, inspection?.kind === 'music' ? inspection.ids : []);
  return <>
    <CommandItem id="duplicate" icon="content_copy" disabled={!canCopy} />
    <Item icon="delete" disabled={!canDelete} onSelect={() => deleteTimelineSelection()}>{tr('menu.deleteSelection')}</Item>
  </>;
}

type PanelMenuProps = { openPanel: (id: string) => void };

export function ChessMenu({ openPanel }: PanelMenuProps) {
  const engine = useEngineMenu();
  const flip = useEditor(s => s.flip), busy = useEditor(s => s.fileBusy || s.editing);
  const reviewed = useEditor(s => !!s.project.analysis);
  const action = analysisAction(engine.analyzing, reviewed);
  return <>
    <DropdownMenu label={tr('menu.game')} mnemonic="C">
      <Item icon={action.icon} disabled={!engine.analyzing && (engine.locked || busy)}
        onSelect={() => { if (!engine.analyzing) openPanel('analysis'); void analyze(); }}>{action.label}</Item>
      {engine.menu}
      <Divider />
      <Item icon={flip ? 'check' : 'rotate_right'} disabled={busy} onSelect={flipBoard}>{tr('board.flip')}</Item>
      <Item icon="dashboard" onSelect={() => openPanel('annotations')}>{tr('panel.annotations')}</Item>
    </DropdownMenu>
    {engine.dialog}
  </>;
}

export function TimelineMenu({ zoom, openPanel }: PanelMenuProps & { zoom: (id: 'zoomIn' | 'zoomOut' | 'fit') => void }) {
  const busy = useEditor(s => s.fileBusy || s.editing);
  const snap = useShortcuts(s => s.snap);
  const ripple = useShortcuts(s => s.ripple);
  const area = useEditor(s => s.project.edits.workArea);
  const hasBeats = useEditor(s => !!s.project.edits.beats?.length);
  const beatsLocked = useEditor(s => trackState(s.project, 'beats').locked);
  return <DropdownMenu label={tr('panel.timeline')} mnemonic="T" disabled={busy}>
    <Item icon="diamond" onSelect={() => openAnimations('batch')}>{tr('motion.batchMenu')}</Item>
    <Item icon="visibility_off" onSelect={() => basicAnimations()}>{tr('motion.basic')}</Item>
    <Divider />
    <CommandItem id="markIn" icon="first_page" />
    <CommandItem id="markOut" icon="last_page" />
    <CommandItem id="clearIn" icon="close" disabled={area?.inMs == null} />
    <CommandItem id="clearOut" icon="close" disabled={area?.outMs == null} />
    <CommandItem id="clearRange" icon="restart_alt" disabled={!area} />
    <Divider />
    <Item icon="volume_up" onSelect={() => openPanel('music')}>{tr('panel.music')}</Item>
    <DropdownSubmenu label={tr('beat.name')} icon="volume_up">
      <CommandItem id="mark" icon="add" disabled={beatsLocked} />
      <CommandItem id="beatPrev" icon="skip_previous" disabled={!hasBeats} />
      <CommandItem id="beatNext" icon="skip_next" disabled={!hasBeats} />
      <CommandItem id="audition" icon="volume_up" disabled={!hasBeats} />
      <CommandItem id="removeBeat" icon="delete" disabled={!hasBeats || beatsLocked} />
    </DropdownSubmenu>
    <DropdownSubmenu label={tr('menu.rippleScope')} icon="swap_horiz">
      {(Object.keys(rippleScopes) as RippleScope[]).map(scope => <Item key={scope}
        icon={scope === ripple ? 'check' : scope === 'sequence' ? 'timeline' : 'volume_up'}
        onSelect={() => useShortcuts.setState({ ripple: scope })}>{rippleScopes[scope]}</Item>)}
    </DropdownSubmenu>
    <CommandItem id="snap" icon={snap ? 'check' : 'swap_horiz'} label={tr('menu.snap')} />
    <Divider />
    <CommandItem id="zoomIn" icon="add" run={() => zoom('zoomIn')} />
    <CommandItem id="zoomOut" icon="timeline" run={() => zoom('zoomOut')} />
    <CommandItem id="fit" icon="swap_horiz" run={() => zoom('fit')} />
  </DropdownMenu>;
}

export function VisualMenu({ openPanel }: PanelMenuProps) {
  const insert = useLayerInsert(tr('menu.importGraphic'));
  const blocked = useEditor(s => s.fileBusy || s.editing || trackState(s.project, 'annotations').locked);
  return <>
    <DropdownMenu label={tr('menu.visual')} mnemonic="V">
      <Item icon="description" disabled={blocked || insert.busy} onSelect={insert.addText}>{tr('overlay.addText')}</Item>
      <Item icon="image" disabled={blocked || insert.busy} onSelect={insert.addImage}>{tr('menu.addImage')}</Item>
      <Divider />
      <Item icon="tune" onSelect={() => openPanel('creation')}>{tr('panel.composition')}</Item>
      <Item icon="timeline" onSelect={() => openPanel('camera')}>{tr('panel.camera')}</Item>
      <Item icon="image" onSelect={() => openPanel('camera-preview')}>{tr('panel.cameraPreview')}</Item>
    </DropdownMenu>
    {insert.input}
  </>;
}

export function PlaybackMenu() {
  const playing = useEditor(s => s.playing), loop = useEditor(s => s.loopPlayback), follow = useEditor(s => s.follow);
  return <DropdownMenu label={tr('menu.playback')} mnemonic="P">
    <CommandItem id="play" {...playAction(playing)} />
    <CommandItem id="playRange" icon="play_arrow" />
    <CommandItem id="loop" icon={loop ? 'check' : 'replay'} />
    <Item icon={follow ? 'check' : 'play_arrow'} onSelect={() => setFollow(!follow)}>{tr('playback.follow')}</Item>
    <Divider />
    <CommandItem id="framePrev" icon="skip_previous" />
    <CommandItem id="frameNext" icon="skip_next" />
    <CommandItem id="prev" icon="skip_previous" />
    <CommandItem id="next" icon="skip_next" />
    <Divider />
    <CommandItem id="goIn" icon="skip_previous" />
    <CommandItem id="goOut" icon="skip_next" />
    <CommandItem id="first" icon="first_page" />
    <CommandItem id="last" icon="last_page" />
  </DropdownMenu>;
}

function LanguageMenu() {
  const preference = useSyncExternalStore(subscribePreference, languagePreference);
  const select = async (value: string) => {
    if (value !== 'system' && !isLocale(value)) return;
    if (!await setLanguagePreference(value)) message(tr('language.saveFailed'));
  };
  const globe = <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <circle cx="12" cy="12" r="9.5" /><ellipse cx="12" cy="12" rx="4.3" ry="9.5" /><path d="M2.5 12h19" />
  </svg>;
  return <DropdownSubmenu icon={globe} label={tr('language.name')}>
    <DropdownRadioGroup aria-label={tr('language.name')} value={preference} onValueChange={select}>
      <DropdownRadioItem value="system">{tr('language.system')}</DropdownRadioItem>
      <Divider />
      {supportedLocales.map(language =>
        <DropdownRadioItem key={language} value={language} lang={language}>{languageName(language)}</DropdownRadioItem>)}
    </DropdownRadioGroup>
  </DropdownSubmenu>;
}

export function SettingsMenu() {
  const help = useRef<HTMLDialogElement>(null);
  const mcp = useMcpMenu(), ffmpeg = useFfmpegSettings();
  return <>
    <DropdownMenu label={tr('menu.settings')} mnemonic="S" align="end">
      <Item icon="diamond" onSelect={() => openAnimations('defaults')}>{tr('motion.menu')}</Item>
      <CommandItem id="shortcuts" icon="settings" label={tr('menu.shortcuts')} />
      <LanguageMenu />
      {mcp.menu}
      {ffmpeg.menu}
      <Item icon="dashboard" onSelect={openComponents}>{tr('menu.components')}</Item>
      <Divider />
      <Item icon="info" onSelect={() => help.current!.showModal()}>{tr('menu.quickStart')}</Item>
      <DropdownMenuLabel>{productName} {version}</DropdownMenuLabel>
    </DropdownMenu>
    {mcp.dialog}
    {ffmpeg.dialog}
    <AnimationPresetHost />
    <dialog ref={help} aria-labelledby="quick-start-title">
      <h2 id="quick-start-title">{tr('help.quickStart')}</h2>
      <p>{tr('help.import')}</p>
      <p>{tr('help.edit')}</p>
      <p>{tr('help.range')}</p>
      <p>{tr('help.export')}</p>
      <SaveDialogActions closeLabel={tr('common.close')} onClose={() => help.current!.close()} />
    </dialog>
  </>;
}
