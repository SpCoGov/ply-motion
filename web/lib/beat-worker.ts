import { detectBeats, type BeatMode } from './beat-detection.ts';

self.onmessage = ({ data }: MessageEvent<{ channels: Float32Array[]; sampleRate: number; mode: BeatMode }>) => {
  self.postMessage(detectBeats(data.channels, data.sampleRate, data.mode));
};
