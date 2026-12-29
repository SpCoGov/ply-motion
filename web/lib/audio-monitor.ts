// Monitor the post-fader signal. Export uses the same cue envelopes without
// these taps. A muted source stays scheduled so it can rejoin in sync.
function meter(ctx: AudioContext, source: AudioNode) {
  const splitter = ctx.createChannelSplitter(2);
  source.channelCount = 2;
  source.channelCountMode = 'explicit';
  source.connect(splitter);
  const channels = [0, 1].map(channel => {
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 4096;
    splitter.connect(analyser, channel);
    const samples = new Float32Array(analyser.fftSize);
    return () => {
      analyser.getFloatTimeDomainData(samples);
      let peak = 0;
      for (const s of samples) peak = Math.max(peak, Math.abs(s));
      return peak;
    };
  });
  return () => channels.map(read => read());
}

function mixer(ctx: AudioContext, muted: Set<string>) {
  const master = ctx.createGain();
  master.connect(ctx.destination);
  const meters = new Map([['master', meter(ctx, master)]]);
  const buses = new Map<string, GainNode>();
  return {
    output(id: string) {
      let node = buses.get(id);
      if (!node) {
        node = ctx.createGain();
        node.gain.value = muted.has(id) ? 0 : 1;
        node.connect(master);
        buses.set(id, node);
        meters.set(id, meter(ctx, node));
      }
      return node;
    },
    update(ids: Set<string>) {
      for (const [id, node] of buses) node.gain.setTargetAtTime(ids.has(id) ? 0 : 1, ctx.currentTime, .003);
    },
    read: (id: string) => meters.get(id)?.(),
    stop() { for (const node of buses.values()) node.disconnect(); master.disconnect(); },
  };
}

let current: ReturnType<typeof mixer> | undefined;
export const startMix = (ctx: AudioContext, muted: Set<string>) => (current = mixer(ctx, muted)).output;
export const setMixMutes = (ids: Set<string>) => current?.update(ids);
export const readPeak = (id: string) => current?.read(id);
export function stopMix() { current?.stop(); current = undefined; }
