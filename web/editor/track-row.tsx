import { tr } from '../lib/i18n.ts';
import { useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { toggleAudioSwitch } from '../app/transport.ts';
import { editProject } from '../app/edits.ts';
import { trackState } from '../lib/editing.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { Action, Divider, showContextMenu } from './ui/context-menu';

type TrackRowProps = ComponentProps<'div'> & {
  track: string;
  label: string;
  header?: ReactNode;
  audio?: boolean;
  rows?: number;
  headingHeight?: number;
  bodyHeight?: number;
  extraActions?: ReactNode;
  onHeightChange?: (id: string, height: number) => void;
};

export function storedTrackHeight(track: string, fallback = 36) {
  try {
    const value = Number(localStorage.getItem('plymotion.track-height.v1:' + track));
    return Number.isFinite(value) && value >= 28 && value <= 240 ? Math.round(value) : fallback;
  } catch { return fallback; }
}

export function TrackRow({ track, label, header = label, audio = false, rows = 1, headingHeight = 0, bodyHeight, extraActions, onHeightChange, children, ...props }: TrackRowProps) {
  const key = `plymotion.track-height.v1:${track}`, min = 28, max = 240;
  const initialHeight = audio ? track === 'audio:sfx' ? 42 : 62 : 36;
  const [height, setHeight] = useState(() => storedTrackHeight(track, initialHeight));
  const solo = useEditor(s => s.project.edits.trackStates?.[track]?.solo ?? false);
  const drag = useRef<{ y: number; height: number; value: number } | null>(null);
  const change = (value: number, save = true) => {
    value = Math.max(min, Math.min(max, Math.round(value))); setHeight(value); onHeightChange?.(track, value);
    if (save) { try { localStorage.setItem(key, String(value)); } catch { /* Keep the height for this session. */ } }
    return value;
  };
  const cancel = () => { if (drag.current) { change(drag.current.height, false); drag.current = null; } };

  const project = useEditor(s => s.project), state = trackState(project, track);
  const inherited = trackState(project, track, true);
  const toggle = (key: 'locked' | 'hidden' | 'muted') => key === 'muted' ? toggleAudioSwitch(track, key) : editProject(edits => {
    const settings = edits.trackStates ||= {};
    settings[track] = { ...settings[track], [key]: !state[key] };
  });
  const output = audio ? 'muted' : 'hidden';
  const lockLabel = tr(state.locked ? 'track.unlockId' : 'track.lockId', { id: label }), outputLabel = tr(audio ? state.muted ? 'track.unmuteId' : 'track.muteId' : state.hidden ? 'track.showId' : 'track.hideId', { id: label });

  return <div {...props} className={`timeline-row ${props.className || ''}`} style={{ ...props.style, height: headingHeight + (bodyHeight ?? height * rows) }}
    data-track-id={track} data-locked={state.locked} data-disabled={state.hidden || state.muted}>
    <div className="track-name" onContextMenu={event => {
      const { fileBusy, editing } = useEditor.getState();
      if (fileBusy || editing || drag.current) return;
      showContextMenu(event, label, <>
        {extraActions}
        <Action icon={state.locked ? 'lock_open' : 'lock'} label={state.locked ? tr('track.unlock') : tr('track.lock')}
          disabled={inherited.locked} run={() => toggle('locked')} />
        <Action icon={audio ? state.muted ? 'volume_up' : 'volume_off' : state.hidden ? 'visibility' : 'visibility_off'}
          label={audio ? state.muted ? tr('track.unmute') : tr('track.mute') : state.hidden ? tr('track.show') : tr('track.hide')}
          disabled={inherited[output]} run={() => toggle(output)} />
        {audio && <Action icon="volume_up" label={solo ? tr('track.unsolo') : tr('track.solo')} run={() => toggleAudioSwitch(track, 'solo')} />}
        {bodyHeight === undefined && <><Divider />
          <Action icon="restart_alt" label={tr('track.resetHeight')} disabled={height === initialHeight} run={() => change(initialHeight)} /></>}
      </>, bodyHeight === undefined ? tr('unit.px', { value: height }) : undefined);
    }}>
      {typeof header === 'string' ? <span className="track-label">{header}</span> : header}
      <span className="track-controls">
        <Button variant="ghost" size="sm" className="track-control" icon={state.locked ? 'lock' : 'lock_open'} aria-label={lockLabel}
          title={inherited.locked ? tr('track.parentLocked') : lockLabel} aria-pressed={state.locked} disabled={inherited.locked} onClick={() => toggle('locked')} />
        <Button variant="ghost" size="sm" className={'track-control' + (audio ? ' audio-mute' : '')} icon={audio ? state.muted ? 'volume_off' : 'volume_up' : state.hidden ? 'visibility_off' : 'visibility'}
          aria-label={outputLabel} title={outputLabel} aria-pressed={state[output]} disabled={inherited[output]} onClick={() => toggle(output)}>{audio ? tr('track.muteShort') : undefined}</Button>
        {audio && <Button variant="ghost" size="sm" className="track-control audio-solo" icon="volume_up"
          aria-label={tr(solo ? 'track.unsoloId' : 'track.soloId', { id: label })} title={solo ? tr('track.unsolo') : tr('track.solo')}
          aria-pressed={solo} onClick={() => toggleAudioSwitch(track, 'solo')}>{tr('track.soloShort')}</Button>}
      </span>
      {bodyHeight === undefined && rows > 0 && <div className="track-resize" role="separator" tabIndex={0} aria-orientation="horizontal"
        aria-label={tr('track.adjustLabel', { label })} aria-valuemin={min} aria-valuemax={max} aria-valuenow={height} aria-valuetext={tr('unit.pixels', { height })}
        onPointerDown={e => { if (e.button !== 0) return; e.preventDefault(); e.stopPropagation(); e.currentTarget.focus();
          drag.current = { y: e.clientY, height, value: height }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => { if (drag.current) drag.current.value = change(drag.current.height + (e.clientY - drag.current.y) / rows, false); }}
        onPointerUp={() => { if (drag.current) { change(drag.current.value); drag.current = null; } }} onPointerCancel={cancel} onLostPointerCapture={cancel}
        onDoubleClick={e => { e.preventDefault(); e.stopPropagation(); change(initialHeight); }}
        onKeyDown={e => {
          if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); return; }
          const step = e.shiftKey ? 16 : 4, value = { ArrowUp: height - step, ArrowDown: height + step, Home: min, End: max }[e.key];
          if (value !== undefined) { e.preventDefault(); e.stopPropagation(); change(value); }
        }} />}
    </div>
    {children}
  </div>;
}
