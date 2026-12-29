import { tr } from '../lib/i18n.ts';
import { useRef, useState } from 'react';
import { openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import type { AnnotationBar, VisualTrack } from '../lib/annotation-track.ts';
import { IMAGE_ACCEPT } from '../lib/assets.ts';
import { newOverlay } from '../lib/creation.ts';
import { layerGap, overlayKey } from '../lib/layers.ts';
import { importEditorMedia } from './media-import';
import { insertOverlay } from './layer-target';
import { useEditor } from './store';
import { Button } from './ui/button';
import { Action } from './ui/context-menu';

export function useLayerInsert(label: string, reveal?: (key: string) => void) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const addText = () => {
    const o = newOverlay(useEditor.getState().timeMs);
    const error = editProject(e => insertOverlay(e, o));
    if (error) return;
    reveal?.(overlayKey(o.id));
    openOverlay(o.id, 'insert');
  };
  return {
    busy, addText, addImage: () => { input.current!.value = ''; input.current!.click(); },
    input: <input ref={input} type="file" accept={IMAGE_ACCEPT} multiple hidden aria-label={label} onChange={async event => {
      const images = Array.from(event.target.files || []);
      if (!images.length) return;
      setBusy(true);
      try { await importEditorMedia({ images, reveal }); } finally { setBusy(false); }
    }} />,
  };
}

export function LayerTools({ disabled, locked, reveal, insert }: {
  disabled: boolean; locked: boolean; reveal: (key: string) => void; insert: () => void;
}) {
  const { busy, addText, addImage, input } = useLayerInsert(tr('timeline.importImage'), reveal);
  const blocked = disabled || busy || locked;
  return <div className="layer-tools">
    <Button icon="add" size="sm" variant="ghost" aria-label={tr('track.addEmpty')} disabled={disabled || busy} onClick={insert}>{tr('track.name')}</Button>
    <Button icon="description" size="sm" variant="ghost" aria-label={tr('overlay.insertText')}
      disabled={blocked} onClick={addText}>{tr('overlay.text')}</Button>
    <Button icon="image" size="sm" variant="ghost" aria-label={tr('overlay.insertImage')}
      disabled={blocked} onClick={addImage}>{tr('overlay.image')}</Button>
    {input}
  </div>;
}

export function LayerActions({ bar, track, disabled, move }: {
  bar: AnnotationBar; track: VisualTrack; disabled: boolean; move: (index: number, step?: boolean) => void;
}) {
  const { lane } = bar, { lanes, rows } = track;
  const gap = layerGap(track.native, rows[lane]);
  const first = lane === 0 && gap === 0 && rows[lane].keys.length === 1;
  const last = lane === lanes - 1 && gap === track.native.length && rows[lane].keys.length === 1;
  return <div role="group" aria-label={tr('layer.order')} className="layer-actions">
    <Action icon="chevron_right" label={tr('layer.up')} shortcut="↑" disabled={disabled || first} run={() => move(lane - 1, true)} />
    <Action icon="chevron_right" label={tr('layer.down')} shortcut="↓" disabled={disabled || last} run={() => move(lane + 1, true)} />
    <Action icon="first_page" label={tr('layer.top')} shortcut="Home" disabled={disabled || first} run={() => move(-1)} />
    <Action icon="last_page" label={tr('layer.bottom')} shortcut="End" disabled={disabled || last} run={() => move(lanes)} />
  </div>;
}
