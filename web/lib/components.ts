import { tr } from './i18n.ts';
export type Kind = 'stockfish' | 'ffmpeg';
export type ComponentEntry = {
  id: string; kind: Kind; version: string; size: number; exeSize: number;
  archiveSha256: string; exeSha256: string; url: string; source: string;
  installed: boolean; broken: boolean;
};
export type Catalog = { directory: string; supported: boolean; entries: ComponentEntry[] };

export const componentKey = (id: string) => 'component:' + id;
export const isComponent = (path?: string) => !!path?.startsWith('component:');
export const componentCatalog = () => window.__TAURI__.core.invoke<Catalog>('component_catalog');
export const openComponents = () => window.dispatchEvent(new Event('plymotion-components'));
export const componentName = (entry: ComponentEntry) => entry.kind === 'stockfish'
  ? tr('component.stockfishNative', { version: entry.version }) : tr('component.ffmpegFull', { version: entry.version });
export function ffmpegName(path: string) {
  if (!path) return tr('component.ffmpegLite');
  if (path === 'system') return tr('ffmpeg.systemPath');
  if (isComponent(path)) return tr('component.ffmpegFull', { version: path.slice(componentKey('ffmpeg-').length) });
  return path.split(/[\\/]/).at(-1) || path;
}
