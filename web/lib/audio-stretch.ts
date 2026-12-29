// Waveform-similarity overlap-add (WSOLA). Grains are read at the source
// sample rate. Only their placement in time changes. Use one alignment for
// all channels to keep stereo phase and transients together.
export function timeStretch(data: Float32Array[], sampleRate: number, rate: number, first: number, last: number, starts: number[] = []) {
  const begin = Math.max(0, Math.round(first)), end = Math.min(data[0].length, Math.round(last));
  const length = Math.max(0, Math.round((end - begin) / rate));
  const hop = Math.max(1, Math.min(Math.round(sampleRate * .022), Math.floor((end - begin) / 3)));
  const range = Math.min(Math.floor(hop * .6), Math.round(sampleRate * .012));
  const window = Float32Array.from({ length: hop }, (_, i) => .5 - .5 * Math.cos(Math.PI * (i + .5) / hop));
  if (!starts.length) starts.push(begin);
  const upper = Math.max(begin, end - hop * 2);

  function bestStart(previous: number, expected: number) {
    const center = Math.min(upper, Math.max(begin, expected));
    const lo = Math.max(begin, center - range), hi = Math.min(upper, center + range);
    if (hi === lo) return lo;
    // Use the louder overlap for alignment, including one-sided stereo.
    const ref = previous + hop;
    let signal = data[0], energy = 0;
    for (const channel of data) {
      let sum = 0;
      for (let i = ref; i < ref + hop; i += 4) sum += channel[i] ** 2;
      if (sum > energy) { energy = sum; signal = channel; }
    }
    if (energy < 1e-10) return center;
    // Coarse search, then refine to single-sample precision. The small
    // distance penalty prevents periodic signals from gradually drifting.
    const search = (a: number, b: number, step: number, stride: number, seed: number) => {
      let best = seed, score = -Infinity;
      for (let j = a - step; j <= b; j += step) {
        const pos = j < a ? seed : j;
        let dot = 0, norm = 0;
        for (let k = 0; k < hop; k += stride) {
          const v = signal[pos + k];
          dot += signal[ref + k] * v;
          norm += v * v;
        }
        const match = dot / Math.sqrt(norm + 1e-15) - .005 * Math.sqrt(energy * 4 / stride) * Math.abs(pos - center) / range;
        if (match > score) { best = pos; score = match; }
      }
      return best;
    };
    const rough = search(lo, hi, 6, 8, center);
    return search(Math.max(lo, rough - 5), Math.min(hi, rough + 5), 1, 2, rough);
  }

  // Follow the previous overlap across every block, even at very low
  // speeds. Reseeding a page can crossfade two opposite phases.
  function position(grain: number) {
    while (starts.length <= grain) {
      const expected = begin + Math.round(starts.length * hop * rate);
      starts.push(bestStart(starts[starts.length - 1], expected));
    }
    return starts[grain];
  }

  // A seek and a range export reproduce the same samples as continuous playback.
  function render(offset: number, output: Float32Array[]) {
    const limit = Math.min(length, offset + output[0].length);
    for (let t = offset; t < limit;) {
      const grain = Math.floor(t / hop), within = t % hop;
      const count = Math.min(hop - within, limit - t);
      const current = position(grain);
      const previous = grain ? position(grain - 1) + hop : current;
      for (let ch = 0; ch < output.length; ch++) {
        const src = data[ch], out = output[ch];
        for (let i = 0; i < count; i++) {
          const k = within + i;
          const a = src[Math.min(end - 1, previous + k)], b = src[Math.min(end - 1, current + k)];
          out[t - offset + i] = a + (b - a) * window[k];
        }
      }
      t += count;
    }
  }
  return { length, render };
}

// Cache only the source positions. Repeated seeks, loops and exports can
// reuse the alignment without retaining any additional decoded audio.
const plans = new WeakMap<AudioBuffer, Map<string, number[]>>();
function offsets(source: AudioBuffer, key: string) {
  let cache = plans.get(source);
  if (!cache) { cache = new Map(); plans.set(source, cache); }
  const result = cache.get(key) || [];
  cache.delete(key);
  cache.set(key, result);
  if (cache.size > 8) cache.delete(cache.keys().next().value!);
  return result;
}

export type ScheduledAudio = EventTarget & { stop(): void };

// Queue a short lookahead in real time. OfflineAudioContext must have all
// its sources scheduled before startRendering, so it uses the full interval.
export function scheduleStretch(ctx: BaseAudioContext, source: AudioBuffer, destination: AudioNode, at: number,
  offset: number, duration: number, rate: number, skip: number, play: number, volume: number): ScheduledAudio | null {
  const hz = source.sampleRate, channels = source.numberOfChannels;
  const data = Array.from({ length: channels }, (_, i) => source.getChannelData(i));
  const stretch = timeStretch(data, hz, rate, offset * hz, (offset + duration) * hz,
    offsets(source, [rate, offset, duration].join('/')));
  const first = Math.round(skip * hz), stop = Math.min(stretch.length, Math.round((skip + play) * hz));
  if (first >= stop || volume === 0) return null;
  const active = new Set<AudioBufferSourceNode>();
  const gain = ctx.createGain();
  gain.gain.value = volume; gain.connect(destination);
  const offline = 'startRendering' in ctx;
  let cursor = first, timer = 0, done = false;
  const handle = Object.assign(new EventTarget(), { stop() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    for (const node of active) { node.stop(); node.disconnect(); }
    active.clear();
    gain.disconnect();
    handle.dispatchEvent(new Event('ended'));
  } });
  const pump = () => {
    if (done) return;
    while (cursor < stop) {
      const when = at + (cursor - first) / hz;
      if (!offline && when > ctx.currentTime + .65) {
        timer = window.setTimeout(pump, Math.max(25, (when - ctx.currentTime - .55) * 1000));
        return;
      }
      const size = Math.min(stop - cursor, offline ? hz * 8 : Math.ceil(hz / 2));
      // Starting an unstretched copy of this asset may transfer ownership
      // of its channel arrays back to Web Audio between calls to pump().
      if (!data[0].length) for (let i = 0; i < channels; i++) data[i] = source.getChannelData(i);
      const block = ctx.createBuffer(channels, size, hz);
      stretch.render(cursor, Array.from({ length: channels }, (_, i) => block.getChannelData(i)));
      const node = ctx.createBufferSource();
      node.buffer = block; node.connect(gain);
      active.add(node);
      node.onended = () => {
        node.disconnect(); active.delete(node);
        if (cursor === stop && !active.size) handle.stop();
      };
      // Do not replay stale chunks after a suspended or busy renderer.
      const late = Math.max(0, ctx.currentTime - when);
      node.start(when, late > .02 ? Math.min(block.duration, late) : 0);
      cursor += size;
    }
  };
  pump();
  return handle;
}
