import { tr } from '../lib/i18n.ts';
import type { Project } from '../lib/types.ts';

type Work = { project: Project; projectName: string; projectPath: string | null };
const FIRST_SAVE = 15_000, INTERVAL = 120_000;

// Track committed projects only. Playback notifications and pointer moves can
// happen every frame, so neither serialize here nor restart a timer on each edit.
export function createAutosave(warn: (message: string) => void) {
  let pending: Work | undefined;
  let last: Project | undefined;
  let id: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let queue = Promise.resolve();
  function schedule(delay: number) {
    if (timer === undefined) timer = setTimeout(flush, delay);
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    const { project, projectName: name, projectPath: path } = pending;
    pending = undefined;
    const key = id ??= 'draft-' + crypto.randomUUID();
    queue = queue.then(async () => {
      if (id !== key) return;
      try {
        await window.__TAURI__.core.invoke('save_project_draft', { id: key, name, path, content: JSON.stringify(project) });
      } catch (error) {
        if (id !== key) return;
        warn(tr('recovery.autosaveFailed', { error }));
        pending ??= { project, projectName: name, projectPath: path };
        schedule(INTERVAL);
      }
    });
  }
  function reset() {
    clearTimeout(timer);
    timer = undefined;
    pending = last = undefined;
    if (id) {
      const old = id;
      id = undefined;
      // An in-flight write must finish before discard. Otherwise a stale draft
      // could reappear on the next launch after a successful save or close.
      queue = queue.then(async () => {
        try { await window.__TAURI__.core.invoke('remove_project_snapshot', { id: old, archive: false }); }
        catch (error) { warn(tr('recovery.cleanupFailed', { error })); }
      });
    }
    return queue;
  }
  function observe(work: Work & { dirty: boolean }) {
    if (!work.dirty) {
      if (last) void reset();
      return;
    }
    if (last === work.project) return;
    last = work.project;
    pending = { project: work.project, projectName: work.projectName, projectPath: work.projectPath };
    schedule(id ? INTERVAL : FIRST_SAVE);
  }
  return { observe, reset, flush };
}
