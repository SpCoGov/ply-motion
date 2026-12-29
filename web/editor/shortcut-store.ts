import type { RippleScope } from '../lib/sequence-ripple.ts';
import { create } from 'zustand';
import { commandFor, defaultBindings, readBindings, shortcutKey, type Bindings } from '../lib/shortcuts.ts';

const storage = 'plymotion.shortcuts.v1';
function load() {
  try { return readBindings(JSON.parse(localStorage.getItem(storage) || 'null')); }
  catch { return defaultBindings; }
}

export const useShortcuts = create(() => ({ bindings: load(), snap: true, ripple: 'linked' as RippleScope }));
export function saveBindings(bindings: Bindings) {
  localStorage.setItem(storage, JSON.stringify(bindings));
  useShortcuts.setState({ bindings });
}
export const shortcutCommand = (event: KeyboardEvent) => commandFor(useShortcuts.getState().bindings, shortcutKey(event));
export function toggleSnap() {
  const snap = !useShortcuts.getState().snap;
  useShortcuts.setState({ snap });
  return snap;
}
export const openShortcuts = () => window.dispatchEvent(new Event('plymotion-shortcuts'));
