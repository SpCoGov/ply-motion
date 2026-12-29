import { tr } from '../lib/i18n.ts';
import type { BeatMode } from '../lib/beat-detection.ts';

// The audio buffer is shared with playback and waveforms. Transfer private
// channel copies and terminate the CPU-bound job on cancellation or unmount.
export function analyzeBeats(buffer: AudioBuffer, signal: AbortSignal, mode: BeatMode): Promise<number[]> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('../lib/beat-worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  return new Promise<number[]>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = event => resolve(event.data);
    worker.onerror = event => reject(new Error(event.message || tr('beat.detectionFailed')));
    worker.onmessageerror = () => reject(new Error(tr('beat.readFailed')));
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i).slice());
    worker.postMessage({ channels, sampleRate: buffer.sampleRate, mode }, channels.map(c => c.buffer));
  }).finally(() => {
    worker.terminate();
    signal.removeEventListener('abort', abort);
  });
}
