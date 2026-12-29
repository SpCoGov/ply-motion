import { tr, localizedTable } from '../lib/i18n.ts';
import { useLayoutEffect } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';

export const storageKey = 'plymotion.workspace.v1';
export const layoutVersion = 3;
export const MOVES_MIN_WIDTH = 170;
export const PREVIEW_MIN_WIDTH = 270;
export const panelMinimumWidths: Partial<Record<string, number>> = {
  moves: MOVES_MIN_WIDTH, preview: PREVIEW_MIN_WIDTH, 'camera-preview': PREVIEW_MIN_WIDTH,
};
export const panelTitles: Record<string, string> = localizedTable(() => ({
  creation: tr('panel.composition'), preview: tr('panel.boardPreview'), moves: tr('panel.moves'), assets: tr('media.assets'), analysis: tr('menu.game'),
  inspector: tr('panel.properties'), annotations: tr('panel.annotations'), timeline: tr('panel.timeline'), camera: tr('panel.camera'), music: tr('panel.music'), 'camera-preview': tr('panel.cameraPreview'),
}));

export function usePanelMinimumWidth(api: IDockviewPanelProps['api']) {
  useLayoutEffect(() => {
    const minimum = panelMinimumWidths[api.id];
    if (minimum === undefined) return;
    // A sibling tab can leave the shared group narrower than this panel's minimum.
    const fit = () => {
      const group = api.group.api;
      if (api.isVisible && group.width < minimum) group.setSize({ width: minimum });
    };
    fit();
    const visibility = api.onDidVisibilityChange(fit);
    return () => visibility.dispose();
  }, [api]);
}

export function parseLayout(raw: string | null) {
  if (!raw || raw.length > 200_000) throw new Error(tr('workspace.emptyLayout'));
  const value = JSON.parse(raw);
  if (![1, 2, layoutVersion].includes(value.version) || !value.layout?.grid || !value.layout.panels || typeof value.layout.panels !== 'object') throw new Error(tr('workspace.invalidLayout'));
  for (const [id, panel] of Object.entries(value.layout.panels) as [string, { id: string; contentComponent: string; title: string; params?: unknown; tabComponent?: string; minimumWidth?: number }][]) {
    const component = ['preview', 'moves', 'analysis'].includes(id) ? 'legacy' : id;
    if (!Object.hasOwn(panelTitles, id) || panel.id !== id || panel.contentComponent !== component || panel.tabComponent) throw new Error(tr('workspace.unknownPanel'));
    panel.title = panelTitles[id]; delete panel.params;
    const minimum = panelMinimumWidths[id];
    if (minimum !== undefined) panel.minimumWidth = minimum;
  }
  // Native preview geometry is restored by Rust, never from Dockview browser popouts.
  if (value.layout.popoutGroups?.length) throw new Error(tr('workspace.popoutUnsupported'));
  const splitCamera = value.version === 1 && !!value.layout.panels.camera && !value.layout.panels.music;
  return { layout: value.layout, splitCamera };
}
