import { subscribeLocale, tr } from './i18n.ts';
import type { EngineSource, EngineSettings } from './types.ts';
import type { UciOption } from './engine.ts';
import { componentKey, componentName, isComponent, type ComponentEntry } from './components.ts';
type Profile = EngineSource & { id: string; settings: EngineSettings };
type EngineInfo = { name: string; author: string; options: Record<string, UciOption>; path: string; type: string };
type EngineSnapshot = { entries: Profile[]; selected: string; settings: EngineSettings; busy: boolean; analyzing: boolean; info: EngineInfo | null; error: string; ready: boolean };
import { Engine, BUILTIN_ENGINE_URL, DEFAULT_ENGINE_SETTINGS, engineSettings } from './engine.ts';

const key = 'plymotion.engines.v1';
let builtinEngineName: string | undefined;
const builtin: Profile = { id: 'builtin', get name() { return builtinEngineName ?? tr('component.stockfishLite'); }, url: BUILTIN_ENGINE_URL, settings: { ...DEFAULT_ENGINE_SETTINGS } };
let installedProfiles: ComponentEntry[] = [];
const engineType = (path?: string) => isComponent(path) ? tr('engine.installedUci') : path ? tr('engine.localUci') : tr('engine.builtinWasm');
let entries: Profile[] = [builtin], selected = builtin.id, instance: Engine | null = null, booting: Promise<Engine> | null = null, busy = false, analyzing = false, info: EngineInfo | null = null, error = '';
try {
  const saved = JSON.parse(localStorage.getItem(key) || 'null');
  if (saved && Array.isArray(saved.entries)) {
    for (const entry of saved.entries.slice(0, 64)) {
      try {
        const settings = engineSettings(entry.settings);
        if (entry.id === 'builtin') builtin.settings = settings;
        else if (typeof entry.id === 'string' && typeof entry.name === 'string' && entry.name.length <= 200 && typeof entry.path === 'string' && entry.path.length <= 4096 && !entries.some(e => e.id === entry.id)) {
          entries.push({ id: entry.id, name: entry.name, path: entry.path, settings });
        }
      } catch { /* Ignore only the invalid profile. */ }
    }
    if (entries.some(e => e.id === saved.selected)) selected = saved.selected;
  }
} catch { /* First launch or unavailable storage uses the bundled engine. */ }
const listeners = new Set<() => void>();
export const currentEngineProfile = () => entries.find(e => e.id === selected) || builtin;
let snapshot: EngineSnapshot;
function publish() {
  snapshot = { entries, selected, settings: currentEngineProfile().settings, busy, analyzing, info, error, ready: !!instance?.worker };
  for (const listener of listeners) listener();
}
function persist() {
  try { localStorage.setItem(key, JSON.stringify({ entries, selected })); }
  catch { error = tr('engine.sessionOnly'); }
  publish();
}
publish();
subscribeLocale(() => {
  for (const item of installedProfiles) {
    const profile = entries.find(entry => entry.id === componentKey(item.id));
    if (profile) profile.name = componentName(item);
  }
  if (info) info = { ...info, type: engineType(info.path) };
  publish();
});
export const engineSnapshot = () => snapshot;
export function subscribeEngine(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }
export function setEngineAnalyzing(value: boolean) { analyzing = value; publish(); }
export function stopEngine() { instance?.quit(); instance = null; publish(); }
export async function readyEngine(): Promise<Engine> {
  if (booting) return booting;
  if (instance?.worker) return instance;
  const profile = currentEngineProfile();
  const engine = instance = new Engine(profile, profile.settings);
  busy = true; error = ''; publish();
  booting = (async () => {
    try {
      await engine.boot();
      if (instance !== engine) { engine.quit(); throw new DOMException(tr('engine.switched'), 'AbortError'); }
      if (profile === builtin) builtinEngineName = engine.name;
      else if (!isComponent(profile.path)) profile.name = engine.name;
      profile.settings = { ...engine.settings };
      info = { name: engine.name, author: engine.author, options: engine.options, path: profile.path || '', type: engineType(profile.path) };
      persist(); return engine;
    } catch (e) {
      engine.quit();
      if (instance === engine) {
        // Keep discovered ranges editable when applying a setting (e.g. Hash) failed.
        if (Object.keys(engine.options).length) info = { name: engine.name, author: engine.author, options: engine.options, path: profile.path || '', type: engineType(profile.path) };
        instance = null;
      }
      error = e instanceof Error ? e.message : String(e); throw e;
    }
    finally { booting = null; busy = false; publish(); }
  })();
  return booting;
}
function editable() { if (busy || analyzing) throw new Error(tr('engine.cancelBeforeChange')); }
export function syncInstalledEngines(catalog: ComponentEntry[]) {
  const installed = catalog.filter(item => item.kind === 'stockfish' && item.installed);
  installedProfiles = installed;
  const profiles = installed.map(item => {
    const id = componentKey(item.id), name = componentName(item);
    const existing = entries.find(entry => entry.id === id);
    // Managed profiles can have a display name persisted in a different language.
    if (existing) return existing.name === name ? existing : { ...existing, name };
    return { id, name, path: id, settings: { ...DEFAULT_ENGINE_SETTINGS } };
  });
  const next = [...entries.filter(entry => !isComponent(entry.path)), ...profiles];
  if (next.length === entries.length && next.every((profile, i) => profile === entries[i])) return;
  if (!next.some(entry => entry.id === selected)) {
    editable();
    stopEngine(); selected = builtin.id; info = null; error = '';
  }
  entries = next;
  persist();
}
export async function selectEngine(id: string) {
  editable();
  if (!entries.some(e => e.id === id)) throw new Error(tr('engine.notFound'));
  const prior = selected;
  stopEngine(); selected = id; info = null; error = '';
  try { return await readyEngine(); }
  catch (e) {
    if (selected === id && prior !== id) {
      stopEngine(); selected = prior; info = null; persist();
    }
    throw e;
  }
}
export async function restartEngine() { editable(); stopEngine(); return readyEngine(); }
export async function addEngine() {
  editable();
  busy = true; publish();
  let path: string | null;
  try { path = await window.__TAURI__.core.invoke<string | null>('pick_engine'); }
  finally { busy = false; publish(); }
  if (!path) return;
  let profile = entries.find(e => e.path?.toLowerCase() === path.toLowerCase());
  if (!profile) {
    if (entries.filter(e => !isComponent(e.path)).length >= 32) throw new Error(tr('engine.localLimit'));
    profile = { id: crypto.randomUUID(), name: path.split(/[\\/]/).at(-1)!, path, settings: { ...DEFAULT_ENGINE_SETTINGS } };
    entries = [...entries, profile];
  }
  return selectEngine(profile.id);
}
export async function saveEngineSettings(settings: Partial<EngineSettings>) {
  editable(); currentEngineProfile().settings = engineSettings(settings); persist();
  return restartEngine();
}
export function setEngineDepth(depth: number) {
  editable(); currentEngineProfile().settings = engineSettings({ ...currentEngineProfile().settings, depth });
  if (instance) instance.settings.depth = depth;
  persist();
}
