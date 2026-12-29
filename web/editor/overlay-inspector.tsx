import { tr } from '../lib/i18n.ts';
import { useLayoutEffect, useMemo, useRef } from 'react';
import type { IDockviewPanelProps } from 'dockview-react';
import type { OverlayRequest } from '../app/state.ts';
import { seekTime } from '../app/transport.ts';
import { openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { cleanAssets } from '../lib/assets.ts';
import { trackState } from '../lib/editing.ts';
import { layerOrder, overlayKey } from '../lib/layers.ts';
import type { Overlay } from '../lib/types.ts';
import { insertOverlay } from './layer-target';
import { useEditor } from './store';
import { useOverlayDraft } from './overlay-actions';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import { TextProperties } from './text-properties';
import { overlayObject } from '../lib/overlay-motion.ts';
import { TransformTracks } from './transform-tracks';
import './overlay-inspector.css';

export function OverlayInspector({ api, overlay: saved, request }: { api: IDockviewPanelProps['api']; overlay: Overlay; request: OverlayRequest }) {
  const draft = useOverlayDraft(s => s.draft);
  const overlay = draft?.id === saved.id ? draft : saved;
  const object = useMemo(() => overlayObject(saved), [saved]);
  const project = useEditor(s => s.project), fileBusy = useEditor(s => s.fileBusy);
  const panel = useRef<HTMLDivElement>(null), text = useRef<HTMLTextAreaElement>(null);
  const isText = overlay.kind === 'text', title = isText ? tr('overlay.text') : tr('overlay.image');
  const asset = !isText && project.edits.assets?.find(a => a.id === overlay.assetId)?.source;
  const rowLocked = trackState(project, 'annotations').locked || !!layerOrder(project).get(overlayKey(overlay.id))?.row?.locked;
  const disabled = fileBusy || rowLocked || overlay.locked;

  // Focus once on explicit selection, never on updates to the text or its style.
  useLayoutEffect(() => {
    if (panel.current) panel.current.scrollTop = 0;
    if (request.source === 'timeline' || request.source === 'transform' || !text.current) return;
    const frame = requestAnimationFrame(() => {
      const field = text.current;
      if (!field || field.matches(':disabled') || !field.getClientRects().length) return;
      field.focus({ preventScroll: true });
      field.select();
    });
    return () => cancelAnimationFrame(frame);
  }, [request]);

  const change = <K extends keyof Overlay>(key: K, value: Overlay[K]) => editProject(edits => {
    const item = edits.overlays?.find(o => o.id === overlay.id);
    if (item) item[key] = value;
  });
  const numeric = (key: 'startMs' | 'durationMs' | 'width' | 'fadeInMs' | 'fadeOutMs',
    name: string, label: string, min: number, max: number, step = 1) =>
    <label>{name}<NumberField label={label} value={overlay[key]} min={min} max={max} step={step} change={value => change(key, value)} /></label>;

  return <div ref={panel} className="panel-body inspector overlay-inspector" data-overlay-id={overlay.id} aria-label={tr('inspector.properties', { title })}>
    <header>
      <h3>{title}</h3>
      <Button variant="ghost" size="sm" icon="first_page" aria-label={tr('overlay.locateStart')} disabled={fileBusy} onClick={() => seekTime(overlay.startMs)} />
      <Button variant="ghost" size="sm" icon={overlay.hidden ? 'visibility_off' : 'visibility'} aria-label={tr('overlay.hide')}
        aria-pressed={overlay.hidden} disabled={disabled} onClick={() => change('hidden', !overlay.hidden)} />
      <Button variant="ghost" size="sm" icon={overlay.locked || rowLocked ? 'lock' : 'lock_open'} aria-label={tr('overlay.lock')}
        aria-pressed={overlay.locked || rowLocked} disabled={fileBusy || rowLocked} onClick={() => change('locked', !overlay.locked)} />
      <Button variant="ghost" size="sm" icon="content_copy" aria-label={tr('overlay.duplicate')} disabled={disabled} onClick={() => {
        const copy = { ...overlay, id: crypto.randomUUID() };
        if (!editProject(edits => insertOverlay(edits, copy))) openOverlay(copy.id, 'insert');
      }} />
      <Button variant="ghost" size="sm" icon="delete" aria-label={tr('overlay.deleteElement')} disabled={disabled} onClick={() => editProject(edits => {
        edits.overlays = edits.overlays!.filter(o => o.id !== overlay.id);
        cleanAssets(edits);
      })} />
    </header>
    <fieldset disabled={disabled}>
      {isText ? <TextProperties overlay={overlay} field={text} />
        : asset && asset.kind === 'embedded' && <div className="overlay-image"><img src={asset.data} alt="" />{asset.name}</div>}
      <div className="overlay-fields">
        {numeric('width', isText ? tr('overlay.maxWidth') : tr('common.width'), tr('overlay.width'), 1, 3000)}
        <label>{tr('overlay.align')}<select aria-label={tr('overlay.alignment')} value={overlay.align} onChange={e => change('align', e.target.value as Overlay['align'])}>
          <option value="left">{tr('overlay.left')}</option><option value="center">{tr('overlay.center')}</option><option value="right">{tr('overlay.right')}</option>
        </select></label>
      </div>
      <h4>{tr('transform.name')}</h4>
      <TransformTracks api={api} object={object} locked={disabled} overlay={saved} draft={overlay !== saved ? overlay : undefined} />
      <h4>{tr('common.time')} <span>{tr('unit.ms')}</span></h4>
      <div className="overlay-fields">
        {numeric('startMs', tr('timing.start'), tr('overlay.start'), 0, 120000000 - overlay.durationMs)}
        {numeric('durationMs', tr('timing.duration'), tr('overlay.duration'), 1, Math.min(600000, 120000000 - overlay.startMs))}
        {numeric('fadeInMs', tr('audio.fadeIn'), tr('overlay.fadeIn'), 0, 600000)}
        {numeric('fadeOutMs', tr('audio.fadeOut'), tr('overlay.fadeOut'), 0, 600000)}
      </div>
    </fieldset>
  </div>;
}
