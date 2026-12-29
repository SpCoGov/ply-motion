import { tr } from '../lib/i18n.ts';
import { audioLocked } from '../lib/audio-edit.ts';
import { useEffect, useState, type DragEvent } from 'react';
import { trackState } from '../lib/editing.ts';
import { dropMediaFiles } from './media-import';
import { LIBRARY_TYPE, placeLibraryItem } from './media-library';
import { useEditor } from './store';

type Preview = { x: number; y: number; height: number; width: number; time: number; invalid: boolean; audio: boolean };

export function useTimelineMedia(start: number, scale: number, label: number, timeAt: (x: number, alt: boolean) => number) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const clear = () => setPreview(null);
  useEffect(() => {
    window.addEventListener('dragend', clear);
    window.addEventListener('drop', clear, true);
    return () => {
      window.removeEventListener('dragend', clear);
      window.removeEventListener('drop', clear, true);
    };
  }, []);
  const handle = (event: DragEvent<HTMLDivElement>) => {
    const { dataTransfer: data, clientX, clientY, currentTarget: view } = event;
    const internal = data.types.includes(LIBRARY_TYPE);
    if (!internal && !data.types.includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    const dropping = event.type === 'drop', rect = view.getBoundingClientRect();
    const { project, editing, fileBusy } = useEditor.getState();
    if (fileBusy || editing || clientX < rect.left + label || document.querySelector('dialog:modal')) {
      data.dropEffect = 'none';
      clear();
      return;
    }
    if (!dropping) {
      if (clientX > rect.right - 14) view.scrollLeft += 18;
      if (clientX < rect.left + label + 14) view.scrollLeft -= 18;
    }
    if (!dropping) {
      if (clientY > rect.bottom - 18) view.scrollTop += 10;
      if (clientY < rect.top + 24) view.scrollTop -= 10;
    }
    // The browser hides drag data until drop. Only the visual preview needs
    // the source row. Commit against the actual transfer and current project.
    const source = internal ? document.querySelector<HTMLElement>('.media-bin-item[data-dragging]') : null;
    const audio = internal ? source?.dataset.kind === 'audio' : data.items[0]?.type.startsWith('audio/') ?? false;
    const row = Array.from(view.querySelectorAll<HTMLElement>('.visual-row')).find(el => {
      const { top, bottom } = el.getBoundingClientRect();
      return clientY >= top && clientY < bottom;
    });
    const laneUnderCursor = (event.target as Element).closest<HTMLElement>('.audio-track');
    const audioTrack = laneUnderCursor?.dataset.trackId ?? 'music';
    const timeMs = timeAt(clientX, event.altKey);
    if (dropping) {
      const placement = { timeMs, target: row?.dataset.mediaTarget, audioTrack };
      if (internal) placeLibraryItem(data.getData(LIBRARY_TYPE), placement);
      else dropMediaFiles([...data.files], placement);
      clear();
      return;
    }
    const invalid = audio ? audioLocked(project, audioTrack) :
      trackState(project, 'annotations').locked || row?.dataset.locked === 'true';
    data.dropEffect = invalid ? 'none' : 'copy';
    const lane = audio ? laneUnderCursor ?? view.querySelector('[data-track-id="music"]') : row ?? view.querySelector('.visual-row,.annotation-track');
    const box = lane?.getBoundingClientRect();
    const height = box?.height || 32;
    const top = box && box.top >= rect.top && box.bottom <= rect.bottom ? box.top : clientY - height / 2;
    const x = (timeMs - start) * scale + label;
    const width = Math.min(view.scrollWidth - x, (Number(source?.dataset.duration) || (audio ? 0 : 3000)) * scale);
    setPreview({ x, y: top - rect.top + view.scrollTop, height, width, time: timeMs, invalid, audio });
  };
  return {
    events: {
      onDragEnterCapture: handle, onDragOverCapture: handle, onDropCapture: handle,
      onDragLeaveCapture: (event: DragEvent<HTMLDivElement>) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) clear();
      },
    },
    guide: preview && <div className="media-drop-guide" style={{ left: preview.x }} data-invalid={preview.invalid}
      data-audio={preview.audio} aria-hidden="true">
      <span>{preview.invalid ? tr('track.lockedLabel') : tr('unit.shortSeconds', { value: (preview.time / 1000).toFixed(3) })}</span>
      <i style={{ top: preview.y + 2, height: preview.height - 4, width: preview.width }} />
    </div>,
  };
}
