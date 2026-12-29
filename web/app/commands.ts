// Keyboard shortcuts and the commands behind them.
import { tr } from '../lib/i18n.ts';
import { audioCommands, type Command } from '../lib/shortcuts.ts';
import { openShortcuts, shortcutCommand, toggleSnap } from '../editor/shortcut-store';
import { workBounds } from '../lib/work-area.ts';
import { $, message } from './dom.ts';
import { state } from './state.ts';
import { updateProject } from './session.ts';
import { resetSelection, decorateSelection, refreshMoveSelection } from './selection.ts';
import { stopPlaying, refreshPreview, seekTime, stepFrame, toggleLoop, playWorkArea } from './transport.ts';
import { finishEdit, copyClips } from './edits.ts';
import { addBeatAtPlayhead, jumpBeat, auditionBeat, removeCurrentBeat, changeWorkArea, setWorkPoint, clearWorkPoint } from './timeline-marks.ts';
import { undoEdit } from './loaded-project.ts';
import { saveCurrentProject, openCurrentProject } from './project-files.ts';

export function flipBoard() {
  stopPlaying(); state.flip = !state.flip;
  updateProject({ ...state.project, output: { ...state.project.output, flip: state.flip } });
  refreshPreview();
}

export function runEditorCommand(command: Command) {
  if (state.fileBusy) return;
  switch (command) {
    case 'save': case 'saveAs': void saveCurrentProject(command === 'saveAs'); break;
    case 'open': void openCurrentProject(); break;
    case 'shortcuts': openShortcuts(); break;
    case 'markIn': case 'markOut': setWorkPoint(command === 'markIn' ? 'inMs' : 'outMs'); break;
    case 'goIn': case 'goOut': {
      const { start, end } = workBounds(state.project.edits.workArea, state.timeMap.duration);
      seekTime(command === 'goIn' ? start : end);
      window.dispatchEvent(new Event('plymotion-reveal-time'));
      break;
    }
    case 'clearIn': case 'clearOut': clearWorkPoint(command === 'clearIn' ? 'inMs' : 'outMs'); break;
    case 'clearRange': changeWorkArea(); break;
    case 'playRange': playWorkArea(); break;
    case 'loop': toggleLoop(); break;
    case 'undo': case 'redo': undoEdit(command === 'redo'); break;
    case 'mark': addBeatAtPlayhead(); break;
    case 'beatNext': case 'beatPrev': jumpBeat(command === 'beatNext' ? 1 : -1); break;
    case 'removeBeat': removeCurrentBeat(); break;
    case 'audition': auditionBeat(); break;
    case 'framePrev': case 'frameNext': stepFrame(command === 'framePrev' ? -1 : 1); break;
    case 'play': case 'prev': case 'next': case 'first': case 'last': $(command).click(); break;
    case 'duplicate': copyClips(); break;
    case 'snap': message(toggleSnap() ? tr('timeline.snapOn') : tr('timeline.snapOff')); break;
    case 'zoomIn': case 'zoomOut': case 'fit':
      window.dispatchEvent(new CustomEvent('plymotion-zoom', { detail: command })); break;
  }
}

export function connectShortcuts() {
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.isComposing || document.querySelector('dialog:modal')) return;
    if (event.key === 'Escape' && state.editBase) { event.preventDefault(); finishEdit(true); return; }
    if (event.key === 'Escape' && state.selectedMoves.size && !(event.target as Element).closest('input,textarea,select,[contenteditable],[role=menu]')) {
      resetSelection(); state.moveAnchor = undefined; decorateSelection(); refreshMoveSelection();
    }
    const command = shortcutCommand(event), target = event.target as Element;
    if (!command || target.closest('[role="menu"],[role="dialog"]')) return;
    // Dock tabs use the navigation keys themselves. Keep file shortcuts and manual beat marking available.
    if (target.closest('[role="tablist"]') && !['save', 'saveAs', 'open', 'shortcuts', 'mark', 'undo', 'redo'].includes(command)) return;
    if (target.closest('input,textarea,select,[contenteditable]') &&
        !((event.ctrlKey || event.metaKey) && ['save', 'saveAs', 'open', 'shortcuts'].includes(command))) return;
    if (event.key === ' ' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && target.closest('button')) return;
    if (Object.hasOwn(audioCommands, command)) {
      if (command === 'audioSpeed') event.preventDefault();
      return; // Audio shortcuts are scoped to the focused timeline.
    }
    if (command === 'duplicate' && !target.closest('.timeline-panel')) return;
    event.preventDefault();
    if (event.repeat && !['frameNext', 'framePrev', 'prev', 'next', 'zoomIn', 'zoomOut'].includes(command)) return;
    runEditorCommand(command);
  });
}
