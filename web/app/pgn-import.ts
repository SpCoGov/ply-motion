// The dialog that imports a PGN.
import { tr } from '../lib/i18n.ts';
import { parsePgn, SAMPLE_PGN } from '../lib/game.ts';
import { $ } from './dom.ts';
import { newAnimationProject, initialGame, state } from './state.ts';
import { notifyEditor } from './session.ts';
import { stopPlaying } from './transport.ts';
import { cancelEngineAnalysis, analyze } from './analysis.ts';
import { loadGame } from './loaded-project.ts';
import { confirmProjectReplacement } from './project-files.ts';

export function openPgnImport() {
  if (state.fileBusy) return;
  stopPlaying();
  $('pgn').value = state.game === initialGame ? SAMPLE_PGN : state.game.pgn;
  $('importError').textContent = '';
  $('importDialog').showModal();
}

export function connectPgnImport() {
  $('closeImport').onclick = () => $('importDialog').close();
  $('fileButton').onclick = () => $('pgnFile').click();
  $('pgnFile').onchange = async event => {
    const file = (event.target as HTMLInputElement).files![0]; if (!file) return;
    try { if (file.size > 1_000_000) throw new Error(tr('pgn.fileLimit')); $('pgn').value = await file.text(); $('importError').textContent = ''; }
    catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('importError').textContent = error.message; }
    (event.target as HTMLInputElement).value = '';
  };
  $('sampleButton').onclick = () => { $('pgn').value = SAMPLE_PGN; $('importError').textContent = ''; };
  $('importForm').onsubmit = async event => {
    event.preventDefault();
    if (state.fileBusy) return;
    const shouldAnalyze = event.submitter?.id === 'importAnalyze';
    state.fileBusy = true; notifyEditor();
    try { const game = parsePgn($('pgn').value); const project = newAnimationProject(game, state.chesscom);
      if (await confirmProjectReplacement()) {
        if (shouldAnalyze) await cancelEngineAnalysis();
        loadGame(game, project); $('importDialog').close();
        if (shouldAnalyze) void analyze();
      } }
    catch (caught) { const error = caught instanceof Error ? caught : new Error(String(caught)); $('importError').textContent = tr('pgn.importFailed', { error: error.message }); }
    finally { state.fileBusy = false; notifyEditor(); }
  };
}
