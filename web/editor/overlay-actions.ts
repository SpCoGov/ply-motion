import { create } from 'zustand';
import { getCurrentProject } from '../app/state.ts';
import { clearOverlaySelection, openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { commitPose, validPose, type OverlayPose } from '../lib/overlay-transform.ts';
import type { Overlay } from '../lib/types.ts';
import { overlayLocked, type SelectionActions } from './preview-selection';
import { useEditor } from './store';

// Drag feedback is disposable. Only pointer-up should change history, running
// exports or the document revision used by the independent preview.
export const useOverlayDraft = create<{ draft?: Overlay }>(() => ({}));

export function commitOverlayPose(id: string, pose: OverlayPose) {
  const { fileBusy, editing, timeMs, autoKey } = useEditor.getState(), project = getCurrentProject();
  const original = project.edits.overlays?.find(o => o.id === id);
  if (!original || editing || fileBusy || overlayLocked(project, original) || !validPose(pose)) return false;
  return !editProject(e => {
    const index = e.overlays!.findIndex(o => o.id === id);
    e.overlays![index] = commitPose(e.overlays![index], pose, timeMs, autoKey);
  });
}

export function editorOverlayActions(): SelectionActions {
  const source = getCurrentProject();
  return {
    autoKey: () => useEditor.getState().autoKey,
    available: () => {
      const { fileBusy, editing } = useEditor.getState();
      return !fileBusy && !editing && source === getCurrentProject();
    },
    select(id, drag, frameTime) {
      if (id) openOverlay(id, drag ? 'transform' : 'preview', frameTime);
      else clearOverlaySelection();
    },
    draft: draft => useOverlayDraft.setState({ draft }),
    commit: (id, pose) => source === getCurrentProject() && commitOverlayPose(id, pose),
  };
}
