// The audio buffer is shared with playback and waveforms. Transfer private
// channel copies and terminate the CPU-bound job on cancellation or unmount.
export function analyzeBeats(buffer: AudioBuffer, signal: AbortSignal): Promise<number[]> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('../lib/beat-worker.ts', import.meta.url), { type: 'module' });
  let abort: () => void;
  return new Promise<number[]>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = event => resolve(event.data);
    worker.onerror = event => reject(new Error(event.message || '节拍检测失败。'));
    worker.onmessageerror = () => reject(new Error('节拍检测结果读取失败。'));
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i).slice());
    worker.postMessage({ channels, sampleRate: buffer.sampleRate }, channels.map(c => c.buffer));
  }).finally(() => {
    worker.terminate();
    signal.removeEventListener('abort', abort);
  });
}
