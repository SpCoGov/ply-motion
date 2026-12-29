import { tr, locale } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { message } from '../app/dom.ts';
import { selectAudioItem } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { deleteTimelineSelection, editProject } from '../app/edits.ts';
import { runEditorCommand } from '../app/commands.ts';
import { mutedAudioTracks } from '../lib/project.ts';
import { storeAsset } from '../lib/assets.ts';
import type { SoundBuffers } from '../lib/audio.ts';
import { audioItems, audioLocked, duplicateAudio, newAudioTrack, removeAudioItems, splitAudio, writeAudio, audioBounds, type AudioItem } from '../lib/audio-edit.ts';
import { audioEnd, audioTrackIds, levelAt, MUSIC, SFX, setVolumeKey } from '../lib/audio-envelope.ts';
import { audioCommands, type Command } from '../lib/shortcuts.ts';
import type { Asset } from '../lib/types.ts';
import { AudioDialog, AudioHandles } from './audio-controls';
import { adjustHandle, cutAt, useAudioDrag, type AudioView } from './audio-drag';
import { AudioMeter } from './audio-meter';
import { AudioWaveform } from './audio-waveform';
import { useEditor } from './store';
import { shortcutCommand, useShortcuts } from './shortcut-store';
import { TrackRow } from './track-row';
import { Button } from './ui/button';
import { Action, Divider, showContextMenu } from './ui/context-menu';
import { seconds, showClipMenu } from './timeline-menu';
import './audio-track.css';

type View = AudioView & { left: number; right: number; waveforms: SoundBuffers; highlighted: (string | number)[] };
type Clipboard = { item: AudioItem; asset?: Asset };

function lanes(items: AudioItem[]) {
  const ends: number[] = [];
  const clips = items.sort((a, b) => a.startMs - b.startMs).map(item => {
    let lane = ends.findIndex(end => end <= item.startMs + .00001);
    if (lane < 0) lane = ends.length;
    ends[lane] = audioEnd(item);
    return { item, lane };
  });
  return { clips, rows: Math.max(1, ends.length) };
}

export function MusicTrack(view: View) {
  const project = useEditor(s => s.project), game = useEditor(s => s.game);
  const { start, scale, left, right, waveforms } = view;
  const ripple = useShortcuts(s => s.ripple);
  const inspection = useEditor(s => s.inspection);
  const selected = inspection?.kind === 'music' ? inspection.ids.at(-1) : undefined;
  const [target, setTarget] = useState<string>();
  const [dialog, setDialog] = useState<{ clip: AudioItem; speed: boolean }>();
  const clipboard = useRef<Clipboard | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const items = useMemo(() => audioItems(project), [project, locale]);
  const muted = useMemo(() => mutedAudioTracks(project), [project]);
  const tracks = useMemo(() => audioTrackIds(project.edits).map((id, index) => ({
    id, label: index === 1 ? tr('music.name') : tr('audio.trackId', { index: index + 1 }),
    ...lanes(items.filter(c => c.track === id)),
  })), [project, items, locale]);
  const select = (c: AudioItem, additive = false) => {
    setTarget(c.track);
    selectAudioItem(c.id, !!c.sound, additive);
  };
  const drag = useAudioDrag(view, items, select);
  useEffect(() => {
    setTarget(undefined); setDialog(undefined); clipboard.current = null;
  }, [game]);
  const addTrack = () => {
    const state = useEditor.getState();
    if (state.fileBusy || state.editing) return;
    let id = '';
    if (editProject(e => { id = newAudioTrack(e); })) return;
    setTarget(id);
    requestAnimationFrame(() => root.current?.querySelector('[data-track-id="' + id + '"]')?.scrollIntoView({ block: 'nearest' }));
  };
  const paste = (time: number, track: string, source = clipboard.current) => {
    if (!source || audioLocked(project, track)) return;
    const next = duplicateAudio(source.item, time, track);
    if (!editProject(e => {
      if (source.asset) next.assetId = storeAsset(e, source.asset, 'audio');
      writeAudio(e, next);
    })) select(next);
  };
  const update = (c: AudioItem, next: AudioItem) => editProject(e => writeAudio(e, next, c));
  // Deleting a selected clip removes the rest of the selection with it.
  const selection = (c: AudioItem) => {
    const ids = [...inspection?.kind === 'music' ? inspection.ids : [], ...useEditor.getState().selectedClipIds];
    return ids.includes(c.id) ? ids : [c.id];
  };
  const run = (command: Command | 'remove', c: AudioItem, time = useEditor.getState().timeMs) => {
    const asset = c.sound ? undefined : project.edits.assets?.find(a => a.id === c.assetId);
    if (command === 'copyAudio') { clipboard.current = { item: c, asset }; return; }
    // The selection may also hold clips of other tracks.
    if (command === 'remove' && inspection?.kind === 'music' && inspection.ids.includes(c.id)) return void deleteTimelineSelection();
    if (command === 'remove' || command === 'rippleAudio') {
      const ids = selection(c), clips = items.filter(item => ids.includes(item.id) && !audioLocked(project, item.track));
      if (clips.length) editProject(e => removeAudioItems(e, clips, command === 'rippleAudio' ? ripple : false, project));
      return;
    }
    if (audioLocked(project, c.track)) return;
    switch (command) {
      case 'duplicate': return paste(audioEnd(c), c.track, { item: c, asset });
      case 'audioGain': case 'audioSpeed':
        setDialog({ clip: c, speed: command === 'audioSpeed' }); break;
      case 'splitAudio': {
        let id = '';
        if (!editProject(e => { id = splitAudio(e, c, time); })) {
          const right = audioItems(useEditor.getState().project).find(item => item.id === id);
          if (right) select(right);
        }
        break;
      }
      case 'audioTransition': {
        const fade = Math.min(500, c.durationMs / 2);
        const mix = { ...c.mix, fadeInMs: fade, fadeOutMs: fade };
        delete mix.fadeStart; delete mix.fadeEnd;
        return update(c, { ...c, mix });
      }
    }
  };
  const clearHandle = (c: AudioItem, action: string, index: number) => {
    if (audioLocked(project, c.track)) return;
    const mix = { ...c.mix };
    if (action === 'key') {
      mix.volumeKeys = mix.volumeKeys?.filter((_, i) => i !== index);
      if (!mix.volumeKeys?.length) delete mix.volumeKeys;
    } else if (action === 'fadeInMs' || action === 'fadeOutMs') {
      delete mix[action];
      delete mix[action === 'fadeInMs' ? 'fadeStart' : 'fadeEnd'];
    } else return;
    update(c, { ...c, mix });
  };
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const el = e.target as Element;
      const row = el.closest<HTMLElement>('.audio-track');
      if (row) setTarget(row.dataset.trackId);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.dragging.current) {
        e.preventDefault(); e.stopPropagation(); drag.end(true); return;
      }
      const el = e.target as Element;
      // The unsaved-project guard cancels browser reload in the capture phase.
      const command = shortcutCommand(e);
      const guardedReload = command === 'audioSpeed' && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'r';
      if (e.isComposing || (e.defaultPrevented && !guardedReload) || document.querySelector('dialog:modal,[role="menu"]:not([hidden])') ||
          el.closest('input,textarea,select,[contenteditable],[role="dialog"],[role="menu"]')) return;
      const { editing, fileBusy, selectedClipId, timeMs } = useEditor.getState();
      if (editing || fileBusy || !(el.closest('.timeline-panel') || el === document.body && (selected || selectedClipId))) return;
      if (command === 'play' && el.closest('.audio-clip')) {
        e.preventDefault(); e.stopPropagation();
        if (!e.repeat) runEditorCommand('play');
        return;
      }
      const focused = el.closest<HTMLElement>('[data-audio-id]')?.dataset.audioId;
      let c = items.find(item => item.id === (selected || selectedClipId || focused));
      const handle = el.closest<HTMLElement>('[data-audio-action],[data-edge]')?.dataset;
      const action = handle?.audioAction || handle?.edge;
      const remove = !command && (e.key === 'Delete' || e.key === 'Backspace');
      if (action && focused && (remove && action === 'key' || ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key))) {
        e.preventDefault(); e.stopPropagation();
        const item = items.find(a => a.id === focused);
        if (!item || audioLocked(project, item.track)) return;
        const i = Number(handle?.index);
        if (remove) return clearHandle(item, action, i);
        const dx = (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0) * (e.shiftKey ? 10 : 1);
        const dy = (e.key === 'ArrowDown' ? .01 : e.key === 'ArrowUp' ? -.01 : 0) * (e.shiftKey ? 10 : 1);
        if (action === 'right' || action === 'left')
          return update(item, cutAt(item, action, (action === 'right' ? audioEnd(item) : item.startMs) + dx));
        return update(item, adjustHandle(item, action, i, dx, dy, 0).next);
      }
      if (command === 'pasteAudio' && clipboard.current) {
        e.preventDefault(); e.stopPropagation();
        const lane = tracks.find(t => t.id === target)?.id ?? c?.track ?? MUSIC;
        if (audioLocked(project, lane)) return message(tr('audio.destinationLocked'));
        if (!e.repeat) paste(timeMs, lane);
        return;
      }
      if (command === 'splitAudio' && !c) c = items.find(item => item.track === (target ?? MUSIC) && item.startMs < timeMs && audioEnd(item) > timeMs);
      if (!c) return;
      const audioCommand = command && Object.hasOwn(audioCommands, command);
      if (!audioCommand && (c.sound || !(remove || command === 'duplicate'))) return;
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) run(remove ? 'remove' : command!, c);
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', key, true);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', key, true);
    };
  });

  const context = (event: MouseEvent<HTMLDivElement>, c: AudioItem) => {
    const { fileBusy, editing, timeMs } = useEditor.getState();
    if (fileBusy || editing) return;
    const locked = audioLocked(project, c.track);
    const keys = useShortcuts.getState().bindings;
    const local = Math.max(0, Math.min(c.durationMs, (event.clientX - event.currentTarget.getBoundingClientRect().left) / scale));
    const k = (event.target as Element).closest<HTMLElement>('.audio-key');
    const at = event.detail === 0 && event.clientX === 0 ? timeMs : c.startMs + local;
    const extra = <>
      <Action icon="timeline" label={tr('audio.splitHere')} shortcut={keys.splitAudio[0]} disabled={locked || at < c.startMs + 1 || at > audioEnd(c) - 1}
        run={() => run('splitAudio', c, at)} />
      <Action icon="content_copy" label={tr('audio.copy')} shortcut={keys.copyAudio[0]} run={() => run('copyAudio', c)} />
      <Action icon="volume_up" label={tr('audio.gainDialog')} shortcut={keys.audioGain[0]} disabled={locked} run={() => run('audioGain', c)} />
      <Action icon="swap_horiz" label={tr('audio.speedDialog')} shortcut={keys.audioSpeed[0]} disabled={locked} run={() => run('audioSpeed', c)} />
      <Action icon="diamond" label={k ? tr('audio.deleteKey') : tr('audio.addKey')} disabled={locked} run={() => {
        if (k) return clearHandle(c, 'key', Number(k.dataset.index));
        const mix = { ...c.mix };
        setVolumeKey(mix, { time: local, value: levelAt(mix, local) });
        update(c, { ...c, mix });
      }} />
      <Action icon="analytics" label={tr('audio.applyFades')} shortcut={keys.audioTransition[0]} disabled={locked} run={() => run('audioTransition', c)} />
      <Divider />
      <Action icon="delete" label={tr('ripple.delete')} shortcut={keys.rippleAudio[0]} danger disabled={locked} run={() => run('rippleAudio', c)} />
    </>;
    if (c.sound) return showClipMenu(event, { ...c.sound, at: c.startMs }, c.name, extra);
    // As on the other tracks, a menu on a selected clip keeps the selection.
    const count = selection(c).length;
    if (inspection?.kind !== 'music' || !inspection.ids.includes(c.id)) select(c);
    showContextMenu(event, c.name, <>
      <Action icon="first_page" label={tr('music.goToStart')} run={() => seekTime(c.startMs)} />
      <Action icon="last_page" label={tr('music.goToEnd')} run={() => seekTime(audioEnd(c))} />
      {c.id === 'main' && <Action icon="tune" label={tr('panel.music')} run={() => window.dispatchEvent(new Event('plymotion-music'))} />}
      <Divider />
      {extra}
      <Action icon="delete" label={count > 1 ? tr('common.deleteSelected') : tr('common.delete')} shortcut="Del" danger disabled={locked} run={() => run('remove', c)} />
    </>, count > 1 ? tr('common.selectionCount', { count }) : seconds(c.durationMs));
  };
  const { preview } = drag;
  const place = (c: AudioItem) => ({ left: (c.startMs - start) * scale, width: Math.max(3, c.durationMs * scale) });
  return <div ref={root} className="audio-rows">
    {tracks.map(({ id, label, rows, clips }, index) => {
      const locked = audioLocked(project, id);
      const ghost = preview?.ghost;
      const sync = project.edits.trackStates?.[id]?.sync !== false;
      return <TrackRow key={id} track={id} label={label} className="audio-track" data-sync={sync} data-target={id === target} data-silent={muted.has(id)} audio rows={rows}
        header={<div className="audio-strip">
          <div className="audio-title" title={sync ? tr('ripple.include') : tr('ripple.disabled')}>
            <span title={index > 1 ? project.edits.audioTracks![index - 2].name : label}>{tr('audio.trackCaption', { index: index + 1, name: index === 0 ? tr('audio.effects') : index === 1 ? tr('music.name') : tr('audio.name') })}</span>
            {index === 0 && <Button icon="add" iconSize={14} variant="ghost" size="sm" className="audio-track-add"
              aria-label={tr('audio.addTrack')} title={tr('audio.addTrack')} onClick={addTrack} />}
          </div>
          <AudioMeter id={id} />
        </div>}
        extraActions={<>
          <Action icon="add" label={tr('audio.addTrack')} run={addTrack} />
          <Action icon={sync ? 'check' : 'swap_horiz'} label={tr('ripple.include')} disabled={locked} run={() => editProject(e => {
            ((e.trackStates ||= {})[id] ||= {}).sync = !sync;
          })} />
          <Action icon="content_copy" label={tr('audio.pasteHere')} shortcut={useShortcuts.getState().bindings.pasteAudio[0]}
            disabled={!clipboard.current || locked} run={() => paste(useEditor.getState().timeMs, id)} />
          {index >= 2 && <Action icon="delete" danger label={tr('audio.deleteEmpty')} disabled={locked || clips.length > 0} run={() => editProject(e => {
            e.audioTracks = e.audioTracks?.filter(t => t.id !== id);
            if (!e.audioTracks?.length) delete e.audioTracks;
            if (e.trackStates) delete e.trackStates[id];
            // Deleted built-in cues remain as hidden overrides until reset.
            for (const mix of Object.values(e.audio || {})) if (mix.trackId === id) delete mix.trackId;
          })} />}
          <Divider />
        </>}>
        <div className="track-lane" data-clip-object={SFX} data-audio-track={id}>
          {clips.map(({ item: c, lane }) => {
            if (drag.dragging.current?.c.id !== c.id && (c.startMs > right || audioEnd(c) < left)) return null;
            const active = c.sound ? view.highlighted.includes(c.id) : inspection?.kind === 'music' && inspection.ids.includes(c.id);
            const width = c.durationMs * scale;
            const name = c.sound ? tr('audio.effectAt', { name: c.name, time: seconds(c.startMs) }) : c.id === 'main' ? tr('music.clip') : tr('audio.clipNamed', { name: c.name });
            const detail = [c.name, seconds(c.durationMs), c.mix.rate && c.mix.rate !== 1 ? +(c.mix.rate * 100).toFixed(1) + '%' : '',
              c.mix.gainDb ? tr('unit.decibels', { value: (c.mix.gainDb > 0 ? '+' : '') + c.mix.gainDb }) : ''].filter(Boolean).join(' · ');
            return <div className={'timeline-clip audio-clip ' + (c.sound ? 'event-sound' : 'music-clip') + (active ? ' selected' : '')}
              key={c.id} data-audio-id={c.id} data-clip-id={c.sound?.id} aria-pressed={active} title={detail}
              style={{ ...place(c), top: 'calc(' + lane / rows * 100 + '% + 5px)', height: 'calc(' + 100 / rows + '% - 9px)' }}
              onContextMenu={e => context(e, c)}
              onPointerDown={e => {
                if (e.button !== 0) return;
                e.preventDefault(); e.stopPropagation();
                const el = (e.target as Element).closest('button') || e.currentTarget.querySelector('button');
                el?.focus({ preventScroll: true });
                if (useEditor.getState().fileBusy || useEditor.getState().editing) return;
                const additive = !(e.target as Element).closest('[data-audio-action]') && (e.shiftKey || e.ctrlKey || e.metaKey);
                select(c, additive);
                if (!locked) drag.start(e, c);
              }}
              onDoubleClick={e => {
                const handle = (e.target as Element).closest<HTMLElement>('[data-audio-action]')?.dataset;
                if (handle) clearHandle(c, handle.audioAction!, Number(handle.index));
              }}
              onPointerMove={drag.move} onPointerUp={() => drag.end()} onPointerCancel={() => drag.end(true)} onLostPointerCapture={() => drag.end(true)}>
              <Button variant="plain" className={c.sound ? 'audio-body' : 'audio-body music-body'} aria-label={name} aria-pressed={active} aria-haspopup="menu"
                onClick={e => { if (e.detail === 0) { select(c); seekTime(c.startMs); } }}
                icon={<AudioWaveform buffer={waveforms[c.assetId]} startMs={c.startMs} durationMs={c.durationMs} offsetMs={c.mix.offsetMs}
                  rate={c.mix.rate} scale={scale} left={left} right={right} />} />
              {width > 90 && <span className="audio-caption">{detail}</span>}
              {width >= 16 && <AudioHandles clip={c} width={width} />}
              {(!c.sound || width >= 18) && (['left', 'right'] as const).map(side => {
                const bounds = audioBounds(c, side), at = side === 'right' ? audioEnd(c) : c.startMs;
                return <Button variant="plain" icon="drag_handle" iconSize={12} key={side} className={'clip-edge ' + side}
                  data-edge={side} disabled={locked} role="slider" aria-label={(side === 'left' ? tr('music.trimStart') : tr('music.trimEnd')) + (c.id === 'main' ? '' : ' · ' + c.name)}
                  aria-orientation="horizontal" aria-valuemin={bounds[0]} aria-valuemax={bounds[1]} aria-valuenow={at} aria-valuetext={seconds(at)} />;
              })}
            </div>;
          })}
          {ghost?.track === id && <div className="audio-ghost" data-invalid={preview?.blocked} style={place(ghost)} />}
        </div>
      </TrackRow>;
    })}
    {preview && <div className="audio-hint" style={{ left: preview.x, top: preview.y }}>{preview.text}</div>}
    {dialog && <AudioDialog {...dialog} close={() => setDialog(undefined)} />}
  </div>;
}
