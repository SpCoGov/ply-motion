// Starts the editor once the static panels exist.
import { subscribeLocale } from './lib/i18n.ts';
import { stopEngine, subscribeEngine, setEngineDepth } from './lib/engine-manager.ts';
import { attachRoots, $, message } from './app/dom.ts';
import { newAnimationProject, initialGame, state, rows, reducedMotion } from './app/state.ts';
import { autosave } from './app/session.ts';
import { resetEvaluation } from './app/position-view.ts';
import { stopPlaying, cancelMotion, refreshPreview, stepFrame, navigate, togglePlaying, replayMove } from './app/transport.ts';
import { cancelAnalysis, syncEngineControls, analyze } from './app/analysis.ts';
import { stopVideoExport, connectVideoExport } from './app/video-export.ts';
import { loadGame, refreshLanguage } from './app/loaded-project.ts';
import { installCloseHandlers } from './app/project-files.ts';
import { connectPgnImport } from './app/pgn-import.ts';
import { flipBoard, connectShortcuts } from './app/commands.ts';
import { connectBoard } from './app/board-picking.ts';

export async function initializeApp(roots: HTMLElement[] = []) {
  attachRoots(roots);
  connectVideoExport();
  connectPgnImport();
  connectBoard();
  connectShortcuts();
  $('analyze').onclick = analyze;
  $('flip').onclick = flipBoard;
  for (const [id, target] of [['first', () => 0], ['prev', () => state.ply - 1], ['next', () => state.ply + 1], ['last', () => rows().length]] as const) {
    $(id).onclick = () => { stopPlaying(); navigate(target()); };
  }
  $('play').onclick = togglePlaying;
  $('replayMove').onclick = replayMove;
  reducedMotion.addEventListener('change', refreshPreview);
  document.addEventListener('visibilitychange', refreshPreview);
  $('framePrev').onclick = () => stepFrame(-1); $('frameNext').onclick = () => stepFrame(1);
  installCloseHandlers();
  document.addEventListener('visibilitychange', () => { if (document.hidden) autosave.flush(); });
  window.addEventListener('pagehide', () => { resetEvaluation(); stopVideoExport(); cancelAnalysis(); stopEngine(); stopPlaying(); cancelMotion(); });

  subscribeEngine(syncEngineControls);
  subscribeLocale(refreshLanguage);
  $('depth').onchange = () => { try { setEngineDepth(Number($('depth').value)); } catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); message(error.message); syncEngineControls(); } };
  loadGame(initialGame, undefined, null, null, false);
  try {
    const response = await fetch('assets/chesscom/manifest.json');
    if (response.ok) {
      await response.json();
      stopPlaying();
      state.chesscom = true;
      loadGame(state.game, newAnimationProject(state.game, true), null, null, false);
    }
  } catch { /* Without the optional Neo set, keep the included cburnett pieces. */ }
}
