import { tr, localizedTable } from './i18n.ts';
const workAreaCommands = localizedTable(() => ({
  markIn: [tr('range.name'), tr('range.markIn'), 'I', 'Alt+['],
  markOut: [tr('range.name'), tr('range.markOut'), 'O', 'Alt+]'],
  goIn: [tr('range.name'), tr('range.goIn'), 'Shift+I'],
  goOut: [tr('range.name'), tr('range.goOut'), 'Shift+O'],
  clearIn: [tr('range.name'), tr('range.clearIn'), 'Ctrl+Shift+I'],
  clearOut: [tr('range.name'), tr('range.clearOut'), 'Ctrl+Shift+O'],
  clearRange: [tr('range.name'), tr('range.clear'), 'Ctrl+Shift+X'],
  playRange: [tr('range.name'), tr('range.play'), 'Ctrl+Shift+Space'],
  loop: [tr('range.name'), tr('range.loop')],
} as const));

export const audioCommands = localizedTable(() => ({
  splitAudio: [tr('audio.name'), tr('audio.splitAtPlayhead'), 'Ctrl+K'],
  copyAudio: [tr('audio.name'), tr('audio.copy'), 'Ctrl+C'],
  pasteAudio: [tr('audio.name'), tr('audio.pasteAtPlayhead'), 'Ctrl+V'],
  rippleAudio: [tr('audio.name'), tr('audio.rippleDelete'), 'Shift+Delete', 'Alt+Backspace'],
  audioGain: [tr('audio.name'), tr('audio.gain'), 'G'],
  audioSpeed: [tr('audio.name'), tr('audio.speedDuration'), 'Ctrl+R'],
  audioTransition: [tr('audio.name'), tr('audio.applyTransition'), 'Ctrl+Shift+D'],
} as const));

export const commands = localizedTable(() => ({
  ...audioCommands,
  play: [tr('menu.playback'), tr('playback.toggle'), 'Space'],
  framePrev: [tr('menu.playback'), tr('playback.previousFrame'), 'ArrowLeft', ','],
  frameNext: [tr('menu.playback'), tr('playback.nextFrame'), 'ArrowRight', '.'],
  prev: [tr('menu.playback'), tr('playback.previousMove'), 'ArrowUp'],
  next: [tr('menu.playback'), tr('playback.nextMove'), 'ArrowDown'],
  first: [tr('menu.playback'), tr('playback.first'), 'Home'],
  last: [tr('menu.playback'), tr('playback.last'), 'End'],
  ...workAreaCommands,
  mark: [tr('beat.name'), tr('beat.addAtPlayhead'), 'M', 'B'],
  beatNext: [tr('beat.name'), tr('beat.next'), 'Shift+M'],
  beatPrev: [tr('beat.name'), tr('beat.previous'), 'Ctrl+Shift+M'],
  audition: [tr('beat.name'), tr('beat.preview'), 'Shift+Space'],
  removeBeat: [tr('beat.name'), tr('beat.removeCurrent'), 'Ctrl+Alt+M'],
  undo: [tr('menu.edit'), tr('common.undo'), 'Ctrl+Z'],
  redo: [tr('menu.edit'), tr('common.redo'), 'Ctrl+Shift+Z', 'Ctrl+Y'],
  duplicate: [tr('panel.timeline'), tr('clip.duplicate'), 'Ctrl+D'],
  snap: [tr('panel.timeline'), tr('timeline.toggleSnap'), 'S'],
  zoomIn: [tr('panel.timeline'), tr('timeline.zoomIn'), '='],
  zoomOut: [tr('panel.timeline'), tr('timeline.zoomOut'), '-'],
  fit: [tr('panel.timeline'), tr('timeline.fit'), '\\'],
  open: [tr('menu.project'), tr('project.open'), 'Ctrl+O'],
  save: [tr('menu.project'), tr('project.save'), 'Ctrl+S'],
  saveAs: [tr('menu.project'), tr('project.saveAs'), 'Ctrl+Shift+S'],
  shortcuts: [tr('menu.project'), tr('shortcut.title'), 'Ctrl+Alt+K'],
} as const));

export type Command = keyof typeof commands;
export type Bindings = Record<Command, string[]>;
export const commandIds = Object.keys(commands) as Command[];
export const defaultBindings = Object.fromEntries(commandIds.map(id => [id, commands[id].slice(2)])) as Bindings;
export const classicBindings: Bindings = {
  ...defaultBindings, framePrev: [','], frameNext: ['.'], prev: ['ArrowLeft'], next: ['ArrowRight'],
};

const symbols: Record<string, string> = {
  Equal: '=', Minus: '-', Backslash: '\\', Comma: ',', Period: '.', Slash: '/',
  BracketLeft: '[', BracketRight: ']', Semicolon: ';', Quote: "'", Backquote: '\x60',
};
type Key = Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;
export function shortcutKey(event: Key) {
  const key = symbols[event.code] ?? (/^Digit\d$/.test(event.code) ? event.code.at(-1)
    : event.key === ' ' ? 'Space' : event.key.length === 1 ? event.key.toUpperCase() : event.key);
  if (!key || ['Control', 'Alt', 'Meta', 'Shift', 'AltGraph'].includes(key)) return '';
  return (event.ctrlKey || event.metaKey ? 'Ctrl+' : '') + (event.altKey ? 'Alt+' : '') + (event.shiftKey ? 'Shift+' : '') + key;
}

export function bindable(key: string) {
  const base = key.split('+').at(-1)!;
  if (base === 'Delete' || base === 'Backspace') return key === 'Shift+Delete' || key === 'Alt+Backspace';
  if (base === 'F5' || base === 'F4' || (key.startsWith('Ctrl+') && base === 'W')) return false;
  return /^(Ctrl\+)?(Alt\+)?(Shift\+)?([A-Z0-9]|Space|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown|F([1-9]|1[0-2])|[=,./\\;'\x60\[\]\-])$/.test(key);
}

export function commandFor(bindings: Bindings, key: string) {
  return commandIds.find(id => bindings[id].includes(key));
}

export function readBindings(value: unknown): Bindings {
  if (!value || typeof value !== 'object') return defaultBindings;
  const result = { ...defaultBindings, ...value }, used = new Set<string>();
  for (const id of commandIds) {
    if (!Object.hasOwn(value, id) && (Object.hasOwn(workAreaCommands, id) || Object.hasOwn(audioCommands, id))) continue;
    const keys = result[id];
    if (!Array.isArray(keys) || keys.length > 2) return defaultBindings;
    for (const key of keys) {
      if (typeof key !== 'string' || !bindable(key) || used.has(key)) return defaultBindings;
      used.add(key);
    }
  }
  // Newly introduced defaults must not replace shortcuts saved by an older version.
  for (const id of commandIds) if (!Object.hasOwn(value, id) && (Object.hasOwn(workAreaCommands, id) || Object.hasOwn(audioCommands, id)))
    result[id] = defaultBindings[id].filter(key => !used.has(key));
  return result;
}

const labels: Record<string, string> = localizedTable(() => ({ ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Space: tr('shortcut.space') }));
export const shortcutLabel = (key: string) => key.split('+').map(part => labels[part] ?? part).join('+');
export const shortcutHint = (keys: string[]) => keys.map(shortcutLabel).join(' / ');
export const ariaShortcut = (keys: string[]) => keys.map(key => key.replace('Ctrl+', 'Control+')).join(' ') || undefined;
