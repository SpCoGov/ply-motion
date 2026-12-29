import { tr, localizedTable, locale } from '../lib/i18n.ts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { seekTime } from '../app/transport.ts';
import { PlayButton } from './play-button';
import type { CameraPose } from '../lib/types.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { NumberField } from './ui/number-field';
import { CAMERA_AXES, TimeMarker, useCameraTimeline } from './camera-tracks';
import { KeyframeNavigation, PropertyPlayhead, PropertyTimeHeader, PropertyTimeRange } from './property-timeline';

const cameraFields = localizedTable(() => ({
  x: { label: tr('camera.centerX'), unit: tr('unit.square'), min: -32, max: 32, step: .05 },
  y: { label: tr('camera.centerY'), unit: tr('unit.square'), min: -32, max: 32, step: .05 },
  scale: { label: tr('transform.zoom'), unit: '×', min: .25, max: 8, step: .05 },
  rotation: { label: tr('transform.rotation'), unit: '°', min: -3600, max: 3600, step: 1 },
}));

export function CameraKeyframes({ pose, change, record, time }: { time: number; pose: CameraPose; change: (axis: keyof CameraPose, value: number) => void; record: () => void }) {
  const project = useEditor(s => s.project), duration = useEditor(s => s.durationMs);
  const editing = useEditor(s => s.editing), game = useEditor(s => s.game);
  const { keys, markers, following, locked, keyLocked } = useCameraTimeline(project);
  const total = Math.max(1, duration), fps = project.output.fps, minSpan = Math.min(total, 2000 / fps);
  const [range, setRange] = useState([0, total]), previousTotal = useRef(total);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (editing) return;
    const before = previousTotal.current; previousTotal.current = total;
    setRange(r => r[0] === 0 && Math.abs(r[1] - before) < .0001 ? [0, total] : r);
  }, [total, editing]);
  useEffect(() => { setRange([0, total]); }, [game]);
  // Freeze the ruler while moving a key that changes the project's duration.
  const extent = editing ? Math.max(total, previousTotal.current) : total;
  const from = Math.min(range[0], extent - minSpan), to = Math.min(extent, Math.max(from + minSpan, range[1]));
  // The header also reaches explicit holds. Each row follows only the diamonds in its own lane.
  const times = useMemo(() => markers.map(k => k.time), [markers]);
  const rows = useMemo(() => CAMERA_AXES.map(axis => {
    const points = markers.filter(k => k.axes.includes(axis));
    return { axis, axisName: axis === 'x' || axis === 'y' ? axis : cameraFields[axis].label,
      points, times: points.map(k => k.time), ...cameraFields[axis] };
  }), [markers, locale]);
  const navigate = (at: number) => {
    if (at < from || at > to) { const left = Math.max(0, Math.min(total - (to - from), at - (to - from) / 2)); setRange([left, left + to - from]); }
    seekTime(at);
  };
  const navigation = { time, navigate, record, disabled: keyLocked, recordTitle: tr('camera.recordPose') };
  return <div className="effect-controls camera-keyframes" data-folded={!expanded} id="camera-time-rows">
    <PropertyTimeHeader label={tr('panel.camera')} time={time} from={from} to={to} total={extent} fps={fps} reset={() => setRange([0, total])}>
      <span className="camera-keyframe-controls">
        <Button size="sm" className="time-toggle" variant="ghost" icon={expanded ? 'expand_more' : 'chevron_right'}
          aria-expanded={expanded} aria-controls="camera-keyframe-lanes" onClick={() => setExpanded(!expanded)}>
          {following ? tr('camera.autoKeys') : tr('camera.keys')}{locked ? tr('track.lockedSuffix') : ''}
        </Button>
        <PlayButton context={tr('camera.timeline')} size="sm" />
        <KeyframeNavigation label={{ previous: tr('camera.previousKey'), record: tr('camera.recordKey'), next: tr('camera.nextKey') }} times={times} {...navigation} />
      </span>
    </PropertyTimeHeader>
    <div id="camera-keyframe-lanes">
      {rows.map(({ axis, axisName, label, unit, min, max, step, points, times }) => <div className="inspector-row property" data-camera-property={axis} key={axis}>
        <div className="property-value">
          <label>{label}<small>{unit}</small>
            <span className="property-numbers"><NumberField label={tr('camera.axis', { axis: axisName })} value={pose[axis]} disabled={keyLocked} min={min} max={max} step={step} change={v => change(axis, v)} cancel={v => change(axis, v)} /></span>
          </label>
          <KeyframeNavigation label={tr('camera.property', { label })} times={times} {...navigation} />
        </div>
        <div className="effect-time-cell camera-keyframe-cell"><div className="camera-keyframe-lane" role="group" aria-label={tr('camera.axisLane', { axis: axisName })}>
          {points.map(({ time: at, i }) => <TimeMarker key={`${following}:${i}`} time={at} label={tr('camera.axisKey', { axis: axisName })} start={from} rangeEnd={to} locked={keyLocked} selected={Math.abs(at - time) < .0001}
            min={i ? keys[i - 1].time + .001 : 0} max={keys[i + 1] ? keys[i + 1].time - .001 : 120000000}
            change={(e, at) => { e.camera!.keys[i].time = at; }} remove={e => { e.camera!.keys.splice(i, 1); }} />)}
        </div><PropertyPlayhead time={time} from={from} to={to} /></div>
      </div>)}
      <PropertyTimeRange label={tr('camera.timeline')} controls="camera-time-rows" total={extent} from={from} to={to} minSpan={minSpan} setRange={setRange} />
    </div>
  </div>;
}
