import { memo } from 'react';
import { waveformPath } from '../lib/audio.ts';
import { MaterialIcon } from './ui/material-icon';

export const AudioWaveform = memo(function AudioWaveform({ buffer, startMs, durationMs, offsetMs = 0, rate = 1, scale, left, right }:
  { buffer?: AudioBuffer; startMs: number; durationMs: number; offsetMs?: number; rate?: number; scale: number; left: number; right: number }) {
  const from = Math.max(startMs, left), to = Math.min(startMs + durationMs, right);
  if (to <= from || !buffer) return <MaterialIcon name="volume_up" size={14} />;
  const pixelsPerMs = Math.max(scale, 3 / durationMs), width = (to - from) * pixelsPerMs;
  return <svg className="audio-waveform" style={{ left: (from - startMs) * pixelsPerMs, width }} viewBox={`0 0 ${width} 26`} preserveAspectRatio="none" aria-hidden="true">
    <path d={waveformPath(buffer, (to - from) * rate, width, offsetMs + (from - startMs) * rate)} />
  </svg>;
});
