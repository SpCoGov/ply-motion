// Saving, opening and closing project files.
import { tr, locale, stripRecoverySuffix } from '../lib/i18n.ts';
import type { Project } from '../lib/types.ts';
import { parsePgn } from '../lib/game.ts';
import { parseProject, serializeProject } from '../lib/project.ts';
import { checkProjectMedia } from '../lib/assets.ts';
import { $, message } from './dom.ts';
import { state } from './state.ts';
import { autosave, hasChanges, notifyEditor } from './session.ts';
import { finishEdit } from './edits.ts';
import { projectTitle, loadGame } from './loaded-project.ts';

let savingProject = false;

export async function saveCurrentProject(saveAs = false) {
  if (savingProject) return false;
  finishEdit();
  const project = state.project, previousBusy = state.fileBusy;
  savingProject = true; state.fileBusy = true; notifyEditor();
  try {
    await checkProjectMedia(project, state.savedProject);
    const content = serializeProject(project);
    const result = await window.__TAURI__.core.invoke<string | { path: string; warning?: string } | null>('save_project', { content, path: saveAs ? null : state.projectPath });
    if (!result) return false;
    const { path, warning } = typeof result === 'string' ? { path: result, warning: undefined } : result;
    state.projectPath = path; state.projectName = projectTitle();
    state.savedProject = project; state.dirty = hasChanges();
    if (!state.dirty) void autosave.reset();
    const status = state.dirty ? tr('project.snapshotSaved') : tr('project.saved');
    message(status + (warning || ''));
    return !state.dirty;
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(tr('project.saveFailed', { error: error.message || error })); return false; }
  finally { savingProject = false; state.fileBusy = previousBusy; notifyEditor(); }
}

type AssetReport = { files: { file: string; name: string; bytes: number }[]; backup: string | null };

export async function organizeProjectAssets() {
  if (state.fileBusy) return;
  const path = state.projectPath;
  if (!path || state.dirty || state.editBase) { message(tr('archive.saveFirst')); return; }
  state.fileBusy = true; notifyEditor();
  try {
    const { files } = await window.__TAURI__.core.invoke<AssetReport>('organize_project_assets', { path, confirmed: null });
    if (!files.length) { message(tr('archive.none')); return; }
    const dialog = $('archiveDialog');
    const bytes = files.reduce((n, f) => n + f.bytes, 0);
    $('archiveSummary').textContent = tr('archive.summary', { count: files.length, bytes: bytes.toLocaleString(locale) });
    $('archiveFiles').textContent = files.map(f => `${f.name}  ·  ${f.file}`).join('\n');
    dialog.returnValue = 'cancel'; dialog.showModal();
    await new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }));
    if (dialog.returnValue !== 'archive') return;
    if (path !== state.projectPath || state.dirty || state.editBase) { message(tr('archive.projectChanged')); return; }
    const { backup } = await window.__TAURI__.core.invoke<AssetReport>('organize_project_assets', { path, confirmed: files.map(f => f.file) });
    message(backup ? tr('archive.moved', { count: files.length, backup }) : tr('archive.none'));
  } catch (error) { message(tr('archive.failed', { error: error instanceof Error ? error.message : error })); }
  finally { state.fileBusy = false; notifyEditor(); }
}

function sameProjectPath(a: string, b: string) {
  if (a === b) return true;
  // The Windows picker and WebView2 can disagree on drive case and separators.
  const windowsPath = (path: string) => path.replaceAll('/', '\\').replace(/^\\\\\?\\/, '').toLowerCase();
  return /^(?:[a-z]:[\\/]|\\\\)/i.test(a) && windowsPath(a) === windowsPath(b);
}

export async function confirmProjectReplacement(openingPath: string | null = null) {
  if (!state.dirty) return true;
  const dialog = $('unsavedDialog');
  dialog.returnValue = 'cancel'; dialog.showModal();
  const choice = await new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
  if (choice !== 'save') return choice === 'discard';
  if (!await saveCurrentProject()) return false;
  // The candidate was read before saving. Keep the new state and undo history
  // if Save (including the first Save As) just overwrote that same file.
  return !openingPath || !state.projectPath || !sameProjectPath(openingPath, state.projectPath);
}

export function installCloseHandlers() {
  // Tauri already holds the window open until the editor approves closing.
  let closePending = false;
  const requestClose = async () => {
    if (closePending) return;
    if (state.fileBusy) { message(tr('project.closeBusy')); return; }
    closePending = true;
    try {
      finishEdit();
      // A shortcut can edit the project after the dialog disappears but
      // before its queued close event resolves the confirmation.
      const closingProject = state.project;
      if (!await confirmProjectReplacement()) { closePending = false; return; }
      await autosave.reset();
      if (closingProject !== state.project || state.editBase) {
        closePending = false;
        notifyEditor();
        message(tr('project.closeChanged'));
        return;
      }
      // Ignore repeated close requests until the native window is gone.
      await window.__TAURI__.core.invoke('close_project_window');
    } catch (error) {
      closePending = false;
      console.error(tr('app.closeFailed'), error);
      notifyEditor();
      message(tr('project.closeFailed'));
    }
  };
  window.addEventListener('plymotion-close', requestClose);
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented) return;
    const key = event.key.toLowerCase(), modifier = event.ctrlKey || event.metaKey;
    if (document.querySelector('.shortcut-dialog:modal')) {
      if (key === 'f5' || modifier && ['w', 'f4', 'r', 's', 'o'].includes(key)) event.preventDefault();
      return;
    }
    if (modifier && (key === 'w' || key === 'f4')) {
      event.preventDefault();
      if (!event.repeat) void requestClose();
    } else if ((key === 'f5' || (modifier && key === 'r')) && (state.dirty || state.fileBusy || state.editBase || closePending)) {
      // A browser refresh bypasses the native close request entirely.
      event.preventDefault();
    }
  }, true);
}

async function checkProjectAssets(project: Project) {
  await checkProjectMedia(project);
  const source = project.assets.find(a => a.id === 'pieces')!.source;
  if (source.kind !== 'builtin' || source.id !== 'chesscom-neo') return;
  const paths = ['manifest.json', ...['w', 'b'].flatMap(color => ['k', 'q', 'r', 'b', 'n', 'p'].map(piece => `pieces/${color}${piece}.png`))];
  const available = await Promise.all(paths.map(path => fetch(`assets/chesscom/${path}`, { method: 'HEAD' }).then(r => r.ok && !r.headers.get('content-type')?.includes('text/html')).catch(() => false)));
  if (available.includes(false)) throw new Error(tr('project.neoRequired'));
}

export async function restoreProjectSnapshot(id: string, name: string) {
  if (state.fileBusy || state.editBase) return false;
  state.fileBusy = true; notifyEditor();
  try {
    const content = await window.__TAURI__.core.invoke<string>('read_project_snapshot', { id });
    const project = parseProject(content);
    await checkProjectAssets(project);
    if (!await confirmProjectReplacement()) return false;
    loadGame(parsePgn(project.pgn), project, null, stripRecoverySuffix(name), true);
    if (id.startsWith('draft-')) {
      try { await window.__TAURI__.core.invoke('remove_project_snapshot', { id, archive: true }); }
      catch (error) { message(tr('recovery.archiveFailed', { error })); return true; }
    }
    message(tr('recovery.restored'));
    return true;
  } finally { state.fileBusy = false; notifyEditor(); }
}

async function openProjectContent(content: string, path: string, relocated = 0) {
  const project = parseProject(content); // Validate before offering to discard the current work.
  await checkProjectAssets(project);
  if (!await confirmProjectReplacement(path)) return;
  loadGame(parsePgn(project.pgn), project, path, null, relocated > 0);
  message(relocated ? tr('project.relocated', { count: relocated }) : tr('project.opened'));
}

let dropRequestId = 0;

async function droppedProjectPath(file: File): Promise<string | null> {
  const webview = window.chrome?.webview;
  const post = webview?.postMessageWithAdditionalObjects?.bind(webview);
  if (!post) return null;

  // A missing native handler must not keep the editor busy indefinitely.
  // Ignore late replies once the picker or a subsequent drop has taken over.
  const requestId = ++dropRequestId;
  return new Promise(resolve => {
    function finish(path: string | null) {
      clearTimeout(timeout);
      window.removeEventListener('plymotion-file-drop', receive);
      resolve(path);
    }
    function receive(event: Event) {
      const detail = (event as CustomEvent<{ requestId: number; path?: string }>).detail;
      if (detail?.requestId === requestId) finish(detail.path || null);
    }
    const timeout = window.setTimeout(() => finish(null), 3000);
    window.addEventListener('plymotion-file-drop', receive);
    try { post(JSON.stringify({ type: 'plymotion-file-drop', requestId }), [file]); }
    catch { finish(null); }
  });
}

export async function openCurrentProject(file?: File) {
  if (state.fileBusy) return;
  state.fileBusy = true; notifyEditor();
  try {
    const path = file ? await droppedProjectPath(file) : null;
    if (file && !path) message(tr('project.dropNoPath'));
    const opened = await window.__TAURI__.core.invoke<{ content: string; path: string; relocated?: number } | null>('open_project', { path });
    if (opened) await openProjectContent(opened.content, opened.path, opened.relocated);
  } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(tr('project.openFailed', { error: error.message || error })); }
  finally { state.fileBusy = false; notifyEditor(); }
}
