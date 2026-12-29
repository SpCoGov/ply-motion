import { useEffect, useState } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import { create } from 'zustand';
import { editorSnapshot, subscribeEditor } from '../app/session.ts';
export type { Easing, Keyframe, SceneObject, Clip } from '../lib/types.ts';
type Snapshot = ReturnType<typeof editorSnapshot>;
export const useEditor = create<Snapshot>(() => editorSnapshot());
// Dockview keeps inactive panels mounted. Freeze at the current playhead so
// switching tabs never looks like a seek to zero to a pending keyframe edit.
export function usePanelTime(api: IDockviewPanelProps['api']) {
  const [frozen, setFrozen] = useState<number | null>(() => api.isVisible ? null : useEditor.getState().timeMs);
  useEffect(() => {
    const sync = () => setFrozen(api.isVisible ? null : useEditor.getState().timeMs);
    sync();
    const sub = api.onDidVisibilityChange(sync);
    return () => sub.dispose();
  }, [api]);
  return useEditor(state => frozen ?? state.timeMs);
}

const unsubscribe = subscribeEditor(snapshot => useEditor.setState(snapshot));
if (import.meta.hot) import.meta.hot.dispose(unsubscribe);
