import { tr } from '../lib/i18n.ts';
import { useState } from 'react';
import { ColorField } from './ui/color-field';
import { openOverlay } from '../app/annotations.ts';
import { editProject } from '../app/edits.ts';
import { setOutputSize } from '../app/video-export.ts';
import { assignBoardStyle, boardSquareStyle } from '../lib/assets';
import { COMPOSITION } from '../lib/creation.ts';
import { properties, trackState } from '../lib/editing.ts';
import { useLayerInsert } from './layer-controls';
import { useEditor } from './store';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';

export function CreationPanel() {
  const project = useEditor(s => s.project), fileBusy = useEditor(s => s.fileBusy);
  const [status, setStatus] = useState('');
  const { busy, addImage, addText, input } = useLayerInsert(tr('overlay.importImage'));
  const composition = project.edits.composition || COMPOSITION, overlays = project.edits.overlays || [];
  const locked = trackState(project, 'annotations').locked;
  const apply = (change: Parameters<typeof editProject>[0]) => {
    const error = editProject(change);
    setStatus(error || '');
  };
  return <div className="panel-body creation-panel camera-panel">
    <h3>{tr('composition.title')}</h3>
    <fieldset disabled={fileBusy || trackState(project, 'board').locked} className="camera-fields">
      <label>{tr('composition.ratio')}<select aria-label={tr('composition.preset')} value={`${project.output.width}:${project.output.height}`} onChange={e => { const [w, h] = e.target.value.split(':').map(Number); setOutputSize(w, h); }}>
        <option value={`${project.output.width}:${project.output.height}`}>{tr('composition.currentSize', { width: project.output.width, height: project.output.height })}</option>
        <option value="1080:1080">{tr('composition.square')}</option><option value="1920:1080">{tr('composition.landscape')}</option><option value="1080:1920">{tr('composition.portrait')}</option>
      </select></label>
      {(['x', 'y', 'scale', 'rotation'] as const).map(key => <label key={key}>{{ x: tr('composition.horizontal'), y: tr('composition.vertical'), scale: tr('composition.scale'), rotation: tr('composition.rotation') }[key]}<NumberField label={{ x: tr('composition.horizontal'), y: tr('composition.vertical'), scale: tr('composition.scale'), rotation: tr('composition.rotation') }[key]} value={composition[key]} min={key === 'scale' ? .1 : -2000} max={key === 'scale' ? 3 : 2000} step={key === 'scale' ? .01 : 1} change={value => apply(e => { e.composition = { ...composition, [key]: value }; })} /></label>)}
      <label>{tr('composition.background')}<ColorField label={tr('composition.background')} value={composition.background} preview={color => ({ kind: 'background', color })}
        change={background => apply(edits => { edits.composition = { ...composition, background }; })} /></label>
      <label><input type="checkbox" checked={composition.coordinates} onChange={e => apply(edits => { edits.composition = { ...composition, coordinates: e.target.checked }; })} />{tr('board.showCoordinates')}</label>
      <details><summary>{tr('board.coordinates')}</summary>{Object.entries(properties).filter(([key]) => key !== 'stretch').map(([key, p]) => <label key={key}>{p.label}<NumberField label={tr('board.coordinateSetting', { label: p.label })} value={project.edits.coordinates?.[key as 'x'] ?? p.value} min={key === 'scale' ? .1 : p.min} max={p.max} step={p.step} change={value => apply(e => { e.coordinates = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, ...e.coordinates, [key]: value }; })} /></label>)}<Button icon="restart_alt" size="sm" onClick={() => apply(e => { delete e.coordinates; })}>{tr('board.resetCoordinates')}</Button></details>
      <Button icon="restart_alt" size="sm" onClick={() => apply(e => { delete e.composition; })}>{tr('composition.reset')}</Button>
    </fieldset>
    <h3>{tr('overlay.heading')}</h3>
    <div className="property-actions"><Button icon="description" size="sm" disabled={fileBusy || locked} onClick={addText}>{tr('overlay.addText')}</Button>
      <Button icon="image" size="sm" disabled={fileBusy || busy || locked} onClick={addImage}>{tr('overlay.addImage')}</Button></div>
    {input}
    {overlays.length > 0 && <label>{tr('overlay.elements')}<select aria-label={tr('overlay.elements')} value="" onChange={e => { if (e.target.value) openOverlay(e.target.value); }}><option value="" disabled>{tr('overlay.select')}</option>{overlays.map((o, i) => <option key={o.id} value={o.id}>{i + 1}. {o.kind === 'text' ? o.text.slice(0, 24) || tr('overlay.text') : tr('overlay.image')}</option>)}</select></label>}
    <p role="status">{status}</p>
  </div>;
}

export function BoardProperties() {
  const project = useEditor(s => s.project);
  const composition = project.edits.composition || COMPOSITION;
  return <fieldset className="clip-properties" disabled={trackState(project, 'board').locked}>
    {(['light', 'dark'] as const).map(tone => {
      const label = tone === 'light' ? tr('board.lightSquares') : tr('board.darkSquares');
      return <label key={tone}>{label}<ColorField label={label} value={boardSquareStyle(project, tone).color}
        preview={color => ({ kind: 'square', tone, color })}
        change={color => editProject(e => assignBoardStyle(e, tone, { color }))} /></label>;
    })}
    <label>{tr('board.showCoordinates')}<input type="checkbox" checked={composition.coordinates}
      onChange={event => editProject(e => { e.composition = { ...composition, coordinates: event.target.checked }; })} /></label>
  </fieldset>;
}
