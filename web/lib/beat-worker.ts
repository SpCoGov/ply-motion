import { detectBeats } from './beat-detection.ts';

self.onmessage = ({ data }: MessageEvent<{ channels: Float32Array[]; sampleRate: number }>) => {
  self.postMessage(detectBeats(data.channels, data.sampleRate));
};
