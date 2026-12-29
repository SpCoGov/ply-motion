import { tr } from './i18n.ts';
// Keep large soundtracks within the same embedded-asset budget as other media.
// ADTS packets can be concatenated and decoded directly by Web Audio.
export async function compressMusic(buffer: AudioBuffer, signal: AbortSignal): Promise<Blob> {
  const { numberOfChannels, sampleRate, length } = buffer;
  const config: AudioEncoderConfig = {
    codec: 'mp4a.40.2', aac: { format: 'adts' }, numberOfChannels, sampleRate,
    bitrate: numberOfChannels === 1 ? 96000 : 192000,
  };
  if (numberOfChannels > 2 || typeof AudioEncoder === 'undefined' || !(await AudioEncoder.isConfigSupported(config).catch(() => null))?.supported)
    throw new Error(tr('music.noCompression'));
  const packets: ArrayBuffer[] = [];
  let failure: DOMException | undefined, resume: (() => void) | undefined;
  const wake = () => resume?.();
  const encoder = new AudioEncoder({
    output(chunk) {
      const bytes = new ArrayBuffer(chunk.byteLength);
      chunk.copyTo(bytes);
      packets.push(bytes);
    },
    error(error) { failure = error; wake(); },
  });
  encoder.ondequeue = wake;
  signal.addEventListener('abort', wake);
  try {
    signal.throwIfAborted();
    encoder.configure(config);
    const channels = Array.from({ length: numberOfChannels }, (_, i) => buffer.getChannelData(i));
    // Bound queued PCM and yield periodically so the import stays cancellable.
    const block = 8192;
    for (let start = 0; start < length; start += block) {
      if (encoder.encodeQueueSize >= 8) {
        await new Promise<void>(resolve => { resume = resolve; });
        resume = undefined;
      }
      signal.throwIfAborted();
      if (failure) throw failure;
      const frames = Math.min(block, length - start);
      const data = new Float32Array(frames * numberOfChannels);
      channels.forEach((samples, i) => data.set(samples.subarray(start, start + frames), i * frames));
      const frame = new AudioData({
        format: 'f32-planar', sampleRate, numberOfChannels, numberOfFrames: frames,
        timestamp: Math.round(start * 1e6 / sampleRate), data,
      });
      try { encoder.encode(frame); } finally { frame.close(); }
    }
    await encoder.flush();
    signal.throwIfAborted();
    return new Blob(packets, { type: 'audio/aac' });
  } catch {
    signal.throwIfAborted();
    throw new Error(tr('music.compressionFailed'));
  } finally {
    signal.removeEventListener('abort', wake);
    if (encoder.state !== 'closed') encoder.close();
  }
}
