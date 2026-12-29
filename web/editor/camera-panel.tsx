import { tr } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { CameraPose } from '../lib/types.ts';
import { getCurrentProject } from '../app/state.ts';
import { selectShake } from '../app/selection.ts';
import { seekTime } from '../app/transport.ts';
import { clearDirectorOverride, editProject } from '../app/edits.ts';
import { addBeatAtPlayhead, auditionBeat, clearBeats, jumpBeat } from '../app/timeline-marks.ts';
import { CAMERA_DEFAULT, FOLLOW_FOCUS_DEFAULT, alignMovesToBeats, beatsFromTempo, cameraPose, emptyCamera, focusCamera, putCameraKey, resolveCamera } from '../lib/camera-beats.ts';
import { ariaShortcut, shortcutHint } from '../lib/shortcuts';
import { useShortcuts } from './shortcut-store';
import { importEditorMedia, resetMusicImport, setMusicStatus, useMusicImport } from './media-import';
import { assignMusic, changeMusicTiming, AUDIO_ACCEPT } from '../lib/assets.ts';
import { trackState } from '../lib/editing.ts';
import type { IDockviewPanelProps } from 'dockview-react';
import { useEditor, usePanelTime } from './store';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import { effectNames } from '../lib/chess-labels.ts';
import { AudioLevelField } from './audio-controls';
import { CameraKeyframes } from './camera-keyframes';
import { MaterialIcon } from './ui/material-icon';
import './camera-panel.css';

function Section({ title, info, hint, collapsed = false, children }: {
  title: string; info?: string; hint?: string; collapsed?: boolean; children: ReactNode;
}) {
  return <details className="camera-section" open={!collapsed}>
    <summary><MaterialIcon name="chevron_right" size={15} /><span>{title}</span>
      {info && <small>{info}</small>}{hint && <small className="camera-collapsed-info">{hint}</small>}
    </summary>
    {children}
  </details>;
}

// The editor stores milliseconds. Keep the existing drag speed and sub-millisecond trims.
function SecondsField({ label, value, min = 0, max, step, disabled, change, cancel }: {
  label: string; value: number; min?: number; max: number; step: number; disabled?: boolean;
  change: (value: number) => void; cancel?: (value: number) => void;
}) {
  const toMs = (seconds: number) => Math.max(min, Math.min(max, Number((seconds * 1000).toFixed(6))));
  return <span className="camera-unit"><NumberField label={label} value={value / 1000} min={min / 1000} max={max / 1000}
    disabled={disabled} step={.001} dragStep={step / 1000} digits={value % 10 === 0 ? 2 : undefined}
    change={v => change(toMs(v))} cancel={cancel && (v => cancel(toMs(v)))} />{tr('unit.seconds')}</span>;
}

function panelEdit(setStatus: (text: string) => void) {
  return (change: Parameters<typeof editProject>[0], message = '') => setStatus(editProject(change) || message);
}

export function CameraPanel({ api }: IDockviewPanelProps) {
  const game = useEditor(s => s.game);
  const [status, setStatus] = useState('');
  useEffect(() => setStatus(''), [game]);
  const apply = panelEdit(setStatus);
  const project = useEditor(s => s.project), time = usePanelTime(api), selected = useEditor(s => s.selectedObjectId), ply = useEditor(s => s.ply);
  const [draft, setDraft] = useState<CameraPose | null>(null), [square, setSquare] = useState('e4'), [travel, setTravel] = useState(500), [zoom, setZoom] = useState(1.8);
  const [shakeDuration, setShakeDuration] = useState(350), [strength, setStrength] = useState(.12);
  const { camera, steps } = resolveCamera(project);
  const locked = trackState(project, 'camera').locked;
  const follow = project.edits.camera?.follow, following = !!follow?.enabled;
  const focusStep = steps.filter(s => s.startMs <= time + .0001).at(-1) || steps.find(s => s.durationMs > 0);
  const focusSetting = focusStep && (follow?.moves[focusStep.id] || FOLLOW_FOCUS_DEFAULT);
  const pose = draft || cameraPose(camera, time, false);
  useEffect(() => { if (draft) setDraft(null); }, [camera, time, game]);
  useEffect(() => {
    const segment = project.segments[Math.max(0, ply - 1)];
    const sq = Object.entries(ply ? segment?.after || {} : segment?.before || {}).find(([, id]) => id === selected)?.[0];
    if (sq) setSquare(sq);
  }, [selected, ply, project.pgn]);
  const selectedKey = camera?.keys.find(k => Math.abs(k.time - time) < .001);
  return <div id="camera-settings" className="panel-body inspector camera-panel camera-page" aria-label={tr('panel.camera')}>
    <label className="camera-follow-toggle"><input type="checkbox" checked={following} disabled={locked || !project.segments.length}
      onChange={event => apply(e => { const cam = e.camera ||= emptyCamera(); (cam.follow ||= { enabled: false, moves: {} }).enabled = event.target.checked; })} />{tr('camera.follow')}</label>
    <CameraKeyframes time={time} pose={pose} change={(axis, value) => {
      if (selectedKey) apply(e => putCameraKey(e.camera!, { ...selectedKey, [axis]: value }));
      else setDraft({ ...pose, [axis]: value });
    }} record={() => apply(e => putCameraKey(e.camera ||= emptyCamera(), { ...pose, time, easing: selectedKey?.easing || [.25, .1, .25, 1] }))} />
    {!following && <fieldset disabled={locked} className="camera-bar">
      <label>{tr('camera.transition')}<select aria-label={tr('camera.interpolation')} title={tr('camera.toNextKey')} value={selectedKey?.easing === 'linear' ? 'linear' : selectedKey?.easing === 'hold' ? 'hold' : 'smooth'}
        onChange={event => apply(e => { const cam = e.camera ||= emptyCamera(); putCameraKey(cam, { ...pose, time, easing: event.target.value === 'smooth' ? [.25, .1, .25, 1] : event.target.value === 'hold' ? 'hold' : 'linear' }); })}>
        <option value="smooth">{tr('easing.smooth')}</option><option value="linear">{tr('easing.constant')}</option><option value="hold">{tr('camera.cut')}</option></select></label>
      <div className="camera-actions">
        <Button icon="restart_alt" size="sm" variant="ghost" onClick={() => apply(e => putCameraKey(e.camera ||= emptyCamera(), { ...CAMERA_DEFAULT, time, easing: [.25, .1, .25, 1] }))}>{tr('camera.resetView')}</Button>
        {selectedKey && <Button icon="delete" size="sm" variant="ghost" aria-label={tr('camera.deleteKey')}
          onClick={() => apply(e => { e.camera!.keys = e.camera!.keys.filter(k => k.time !== selectedKey.time); })} />}
      </div>
    </fieldset>}
    <Section title={following ? tr('camera.autofocus') : tr('camera.focus')} hint={following ? undefined : `${square} · ${zoom}×`}>
      {following ? focusStep && focusSetting && <div className="camera-grid">
        <label className="camera-wide">{tr('panel.moves')}<select aria-label={tr('camera.focusMove')} value={focusStep.id} onChange={event => seekTime(steps.find(s => s.id === event.target.value)!.startMs)}>
          {steps.map(s => <option key={s.id} value={s.id} disabled={!s.durationMs}>{tr('camera.step', { ply: s.ply, san: game.moves[s.ply - 1]?.san, square: s.square })}</option>)}
        </select></label>
        <label>{tr('camera.stepZoom')}<span className="camera-unit"><NumberField label={tr('camera.stepFocus')} value={focusSetting.scale} min={.25} max={8} step={.1} disabled={locked}
          change={value => apply(e => { e.camera!.follow!.moves[focusStep.id] = { ...focusSetting, scale: value }; })} />×</span></label>
        <label>{tr('camera.travel')}<SecondsField disabled={locked} label={tr('camera.stepTravel')} value={focusSetting.durationMs} min={1} max={60000} step={50}
          change={value => apply(e => { e.camera!.follow!.moves[focusStep.id] = { ...focusSetting, durationMs: value }; })} /></label>
        {focusStep.durationMs < focusSetting.durationMs && <span className="muted">{tr('camera.actualTravel', { time: Number((focusStep.durationMs / 1000).toFixed(3)) })}</span>}
        <div className="camera-actions camera-wide"><Button icon="swap_horiz" size="sm" disabled={locked} onClick={() => apply(e => {
          for (const step of steps) e.camera!.follow!.moves[step.id] = { ...focusSetting };
        }, tr('camera.applied', { count: steps.length }))}>{tr('camera.applyAll')}</Button></div>
      </div> : <fieldset disabled={locked} className="camera-grid">
        <label>{tr('path.target')}<input className="camera-square" aria-label={tr('camera.focusSquare')} value={square} maxLength={2} onChange={e => setSquare(e.target.value.toLowerCase())} /></label>
        <label>{tr('camera.zoomFactor')}<span className="camera-unit"><NumberField label={tr('camera.focusZoom')} value={zoom} min={.25} max={8} step={.1} change={setZoom} cancel={setZoom} />×</span></label>
        <label>{tr('camera.travel')}<SecondsField label={tr('camera.travel')} value={travel} min={1} max={60000} step={50} change={setTravel} cancel={setTravel} /></label>
        <div className="camera-actions"><Button icon="visibility" variant="accent" size="sm" disabled={!/^[a-h][1-8]$/.test(square)}
          onClick={() => apply(e => focusCamera(e.camera ||= emptyCamera(), time, travel, square, zoom))}>{tr('camera.focus')}</Button></div>
      </fieldset>}
    </Section>
    <Section title={tr('camera.shake')} collapsed hint={tr('camera.shakeSummary', { duration: shakeDuration / 1000, strength })}>
      <fieldset disabled={locked} className="camera-grid">
        <label>{tr('timing.duration')}<SecondsField label={tr('camera.shakeDuration')} value={shakeDuration} min={1} max={10000} step={25} change={setShakeDuration} cancel={setShakeDuration} /></label>
        <label>{tr('camera.strength')}<span className="camera-unit"><NumberField label={tr('camera.shakeStrength')} value={strength} min={0} max={.5} step={.01} change={setStrength} cancel={setStrength} />{tr('unit.square')}</span></label>
        <div className="camera-actions camera-wide"><Button icon="add" size="sm" aria-label={tr('camera.addShake')} onClick={() => {
          const id = crypto.randomUUID();
          const error = editProject(e => { (e.camera ||= emptyCamera()).shakes.push({ id, startMs: time, durationMs: shakeDuration, strength }); });
          if (error) setStatus(error); else selectShake(id);
        }}>{tr('camera.addShakeShort')}</Button></div>
      </fieldset>
    </Section>
    {status && <p role="status">{status}</p>}
    {!!project.edits.pending?.length && <Section title={tr('camera.pendingEdits', { count: project.edits.pending.length })} collapsed>
      {project.edits.pending.map(c => <div className="camera-entry" key={c.id}><span>{effectNames[c.effect]}</span><Button icon="delete" size="sm" onClick={() => clearDirectorOverride('pending', c.id)}>{tr('animation.clearCopies')}</Button></div>)}
    </Section>}
  </div>;
}

export function MusicPanel() {
  const project = useEditor(s => s.project);
  const game = useEditor(s => s.game);
  const { job, mode, status } = useMusicImport();
  const setStatus = setMusicStatus, apply = panelEdit(setMusicStatus), busy = !!job;
  const input = useRef<HTMLInputElement>(null);
  const keys = useShortcuts(s => s.bindings);
  const [bpm, setBpm] = useState(120);
  const [every, setEvery] = useState(1), [offsetMs, setOffset] = useState(0);
  const [fromPlayhead, setFromPlayhead] = useState(false);
  const music = project.edits.music, beats = project.edits.beats || [];
  const musicLocked = trackState(project, music?.trackId ?? 'music').locked, beatsLocked = trackState(project, 'beats').locked;
  const asset = project.edits.assets?.find(a => a.id === music?.assetId);
  const source = asset?.source.kind === 'embedded' ? asset.source : undefined;
  const tempo = useMemo(() => {
    if (beats.length < 4) return;
    const gaps = beats.slice(1).map((t, i) => t - beats[i]).sort((a, b) => a - b);
    const median = gaps[Math.floor(gaps.length / 2)];
    if (median >= 200 && median <= 2000 && gaps.filter(t => Math.abs(t - median) < median * .1).length > gaps.length * .6)
      return Math.round(60000 / median);
  }, [beats]);
  useEffect(() => {
    setBpm(120); setEvery(1); setOffset(0); setFromPlayhead(false);
    return resetMusicImport;
  }, [game]);
  // Every digit or drag position trims the original beats, including when the value grows again.
  const retimeMusic = (timing: Parameters<typeof changeMusicTiming>[1]) =>
    setStatus(editProject(edits => changeMusicTiming(edits, timing), true) || '');
  const add = <Button icon="add" size="sm" variant="ghost" disabled={beatsLocked || busy} aria-label={tr('beat.addAtPlayhead')}
    aria-keyshortcuts={ariaShortcut(keys.mark)} title={tr('beat.addAtPlayhead') + ' ' + shortcutHint(keys.mark)}
    onClick={() => setStatus(addBeatAtPlayhead() || '')}>{tr('beat.add')}</Button>;
  return <div id="music-settings" className="panel-body camera-panel camera-page">
    <Section title={tr('beat.name')} info={beats.length ? tr('beat.count', { count: beats.length, tempo: tempo ? tr('beat.approximate', { tempo }) : '' }) : undefined}>
      <div className="camera-grid">
        <label>{tr('beat.detectionMode')}<select value={mode} disabled={busy} onChange={e => useMusicImport.setState({ mode: e.target.value as typeof mode, status: '' })}>
          <option value="pulse">{tr('beat.pulse')}</option><option value="onsets">{tr('beat.onsets')}</option><option value="fixed">{tr('beat.fixed')}</option>
        </select></label>
        {mode === 'fixed' && <label>{tr('common.speed')}<span className="camera-unit"><NumberField label={tr('beat.fixedTempo')} value={bpm} min={30} max={300} change={setBpm} cancel={setBpm} />{tr('unit.bpm')}</span></label>}
        <div className={mode === 'fixed' ? 'camera-actions camera-wide' : 'camera-actions'}>
          {!beats.length && add}
          {mode === 'fixed' && <Button icon="timeline" size="sm" disabled={busy || beatsLocked} aria-label={tr('beat.replaceFromPlayhead')}
            title={tr('beat.replaceFromPlayhead')} onClick={() => apply(e => {
              const { timeMs, durationMs } = useEditor.getState();
              const end = music ? music.startMs + music.durationMs : durationMs;
              e.beats = beatsFromTempo(timeMs, end, bpm);
            }, tr('beat.replaced', { bpm }))}>{beats.length ? tr('beat.generateReplace') : tr('beat.generate')}</Button>}
          {busy ? <Button icon="close" variant="ghost" size="sm" onClick={() => { job.abort(); setStatus(tr('beat.cancelled')); }}>{tr('beat.cancel')}</Button>
            : <>
              <Button icon="file_upload" size="sm" disabled={musicLocked || (mode !== 'fixed' && beatsLocked)}
                aria-label={mode === 'fixed' ? tr(music ? 'music.replace' : 'music.import') : tr(music ? 'music.replaceDetect' : 'music.importAndDetect')}
                title={musicLocked ? tr('music.unlock') : beatsLocked && mode !== 'fixed' ? tr('beat.unlock') : tr('music.dropHint')}
                onClick={() => { input.current!.value = ''; input.current!.click(); }}>{music ? tr('music.replace') : mode === 'fixed' ? tr('music.import') : tr('music.importDetect')}</Button>
              {music && mode !== 'fixed' && <Button icon="refresh" size="sm" disabled={beatsLocked}
                aria-label={beats.length ? tr('beat.redetectFull') : tr('beat.detect')} onClick={() => void importEditorMedia({ music: 'redetect' })}>{beats.length ? tr('beat.redetect') : tr('beat.detect')}</Button>}
            </>}
        </div>
        <input ref={input} type="file" accept={AUDIO_ACCEPT} hidden aria-label={tr('music.forSync')} onChange={e => { if (e.target.files?.[0]) void importEditorMedia({ music: e.target.files[0] }); }} />
        {beats.length > 0 && <div className="camera-wide beat-transport">
          <div className="camera-actions">
            <Button icon="skip_previous" size="sm" variant="ghost" aria-label={tr('beat.previous')} aria-keyshortcuts={ariaShortcut(keys.beatPrev)} title={tr('beat.previous') + ' ' + shortcutHint(keys.beatPrev)} onClick={() => jumpBeat(-1)} />
            <Button icon="play_arrow" size="sm" variant="ghost" aria-label={tr('beat.preview')} aria-keyshortcuts={ariaShortcut(keys.audition)} title={tr('beat.preview') + ' ' + shortcutHint(keys.audition)} onClick={auditionBeat} />
            <Button icon="skip_next" size="sm" variant="ghost" aria-label={tr('beat.next')} aria-keyshortcuts={ariaShortcut(keys.beatNext)} title={tr('beat.next') + ' ' + shortcutHint(keys.beatNext)} onClick={() => jumpBeat(1)} />
          </div>
          <div className="camera-actions">{add}
            <Button icon="delete" size="sm" variant="ghost" aria-label={tr('beat.clear')} disabled={busy || beatsLocked} onClick={() => setStatus(clearBeats() || tr('beat.cleared'))} />
          </div>
        </div>}
      </div>
    </Section>
    {status && <p role="status">{status}</p>}
    {music && <Section title={tr('music.settings')} info={source?.name || tr('music.name')} collapsed>
      <fieldset disabled={musicLocked || busy} className="camera-grid">
        <label>{tr('music.start')}<SecondsField label={tr('music.start')} value={music.startMs} max={120000000 - music.durationMs} step={10} change={value => retimeMusic({ startMs: value })} /></label>
        <label>{tr('media.start')}<SecondsField label={tr('music.sourceStart')} value={music.offsetMs} max={source ? source.durationMs! - (music.rate || 1) : 0} step={10} change={value => retimeMusic({ offsetMs: value })} /></label>
        <label>{tr('music.duration')}<SecondsField label={tr('music.duration')} value={music.durationMs} min={1} max={Math.min(120000000 - music.startMs, source ? (source.durationMs! - music.offsetMs) / (music.rate || 1) : 1)} step={100} change={value => retimeMusic({ durationMs: value })} /></label>
        <AudioLevelField mix={music} start={music.startMs} duration={music.durationMs} />
        {(['fadeInMs', 'fadeOutMs'] as const).map(key => {
          const label = key === 'fadeInMs' ? tr('audio.fadeIn') : tr('audio.fadeOut');
          return <label key={key}>{label}<SecondsField label={tr('music.property', { label })} value={music[key] || 0} max={music.durationMs} step={50} change={value => apply(e => {
            e.music![key] = value;
            delete e.music![key === 'fadeInMs' ? 'fadeStart' : 'fadeEnd'];
          })} /></label>;
        })}
        <div className="camera-actions camera-wide"><Button icon="delete" size="sm" variant="ghost" onClick={() => apply(e => assignMusic(e, null))}>{tr('music.remove')}</Button></div>
      </fieldset>
    </Section>}
    <Section title={tr('beat.syncMoves')}>
      <div className="camera-grid">
        <label>{tr('timing.start')}<select aria-label={tr('beat.syncStart')} value={fromPlayhead ? 'playhead' : 'start'} onChange={e => setFromPlayhead(e.target.value === 'playhead')}>
          <option value="start">{tr('beat.fromStart')}</option><option value="playhead">{tr('beat.fromPlayhead')}</option>
        </select></label>
        <label>{tr('common.interval')}<select aria-label={tr('beat.syncInterval')} value={every} onChange={e => setEvery(Number(e.target.value))}>
          {[1, 2, 4].map(n => <option key={n} value={n}>{n === 1 ? tr('beat.each') : tr('beat.every', { count: n }) }</option>)}
        </select></label>
        <label title={tr('beat.offsetHint')}>{tr('beat.offset')}<SecondsField label={tr('beat.offset')} value={offsetMs} min={-500} max={500} step={1} change={setOffset} cancel={setOffset} /></label>
        <div className="camera-actions"><Button icon="timeline" variant="accent" size="sm" disabled={!beats.length || busy} onClick={() => apply(e => {
          const aligned = alignMovesToBeats(getCurrentProject(), { every, offsetMs, fromMs: fromPlayhead ? useEditor.getState().timeMs : 0 });
          Object.assign(e, aligned);
          delete e.beatOffsets;
          delete e.movePauses;
        }, tr('beat.synced', { every, offset: offsetMs / 1000 }))}>{tr('beat.autoSync')}</Button></div>
        <div className="camera-wide"><label className="camera-follow-toggle" title={tr('beat.fadePathsHint')}>
          <input type="checkbox" checked={!!project.edits.fadePreviousPaths}
            onChange={event => apply(e => { if (event.target.checked) e.fadePreviousPaths = true; else delete e.fadePreviousPaths; })} />{tr('beat.fadePaths')}
        </label></div>
      </div>
    </Section>
  </div>;
}
