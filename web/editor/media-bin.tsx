import { tr } from '../lib/i18n.ts';
import { useRef } from 'react';
import { AUDIO_ACCEPT, IMAGE_ACCEPT, usedMediaIds } from '../lib/assets.ts';
import { importToLibrary, LIBRARY_TYPE, placeLibraryItem, removeLibraryItem, useLibraryImport } from './media-library';
import { useEditor } from './store';
import { Button } from './ui/button';
import { MaterialIcon } from './ui/material-icon';
import './media-bin.css';

export function MediaBin() {
  const edits = useEditor(s => s.project.edits);
  const busy = useEditor(s => s.fileBusy || s.editing);
  const { job, progress } = useLibraryImport();
  const input = useRef<HTMLInputElement>(null);
  const ids = edits.library || [], used = usedMediaIds(edits);
  const choose = () => { input.current!.value = ''; input.current!.click(); };
  return <section className="media-bin" aria-label={tr('media.projectAssets')}>
    <div className="media-bin-header">
      <strong>{tr('media.projectAssets')}</strong><span>{ids.length}</span>
      {job ? <Button variant="ghost" icon="close" size="sm" aria-label={tr('media.cancelImport')} onClick={() => job.abort()}>{progress}</Button> :
        <Button variant="ghost" icon="file_upload" size="sm" disabled={busy} aria-label={tr('media.importAssets')} onClick={choose}>{tr('common.import')}</Button>}
    </div>
    <input type="file" hidden multiple ref={input} accept={IMAGE_ACCEPT + ',' + AUDIO_ACCEPT} aria-label={tr('media.choose')}
      onChange={e => void importToLibrary(Array.from(e.target.files || []))} />
    {!ids.length && <Button variant="plain" className="media-bin-empty" icon="folder_open"
      disabled={busy || !!job} onClick={choose}>{tr('media.drop')}</Button>}
    {ids.length > 0 && <ul className="media-bin-items">{ids.map(id => {
      const asset = edits.assets?.find(a => a.id === id);
      if (asset?.source.kind !== 'embedded') return null;
      const { name, data, durationMs } = asset.source;
      const audio = asset.kind === 'audio';
      return <li key={id} className="media-bin-item" data-kind={asset.kind} data-duration={durationMs} draggable={!busy}
        onDragStart={event => {
          event.stopPropagation();
          event.dataTransfer.setData(LIBRARY_TYPE, id);
          event.dataTransfer.effectAllowed = 'copy';
          event.currentTarget.dataset.dragging = 'true';
        }}
        onDragEnd={event => { delete event.currentTarget.dataset.dragging; }}>
        <div className="media-bin-thumb">{audio ? <MaterialIcon name="volume_up" size={20} /> :
          <img alt="" src={data} draggable={false} />}</div>
        <div className="media-bin-info" title={name}>
          <span>{name}</span>
          <small>{audio ? tr('media.audioDuration', { duration: (durationMs! / 1000).toFixed(2) }) : tr('overlay.image')}{used.has(id) && tr('media.used')}</small>
        </div>
        <Button icon="add" variant="ghost" size="sm" disabled={busy} aria-label={tr('media.insertAtPlayhead', { name })} onClick={() => placeLibraryItem(id)} />
        <Button icon="close" variant="ghost" size="sm" disabled={busy} aria-label={tr('media.removeFromBin', { name })}
          title={tr('media.removeHint')} onClick={() => removeLibraryItem(id)} />
      </li>;
    })}</ul>}
  </section>;
}
