// Frequency-local increases suppress sustained notes; refine candidates to the attack, not its loudest peak.
export function detectBeats(channels: readonly Float32Array[], sampleRate: number): number[] {
  if (!channels.length || !Number.isFinite(sampleRate) || sampleRate <= 0) return [];
  const stride = Math.max(1, Math.floor(sampleRate / 11025)), rate = sampleRate / stride;
  const size = 256, hop = Math.max(1, Math.round(rate * .005)), length = Math.ceil(channels[0].length / stride);
  const signals = channels.map(samples => {
    const signal = new Float32Array(length);
    for (let i = 0; i < samples.length; i++) signal[Math.floor(i / stride)] += samples[i] / stride;
    return signal;
  });
  const frames = Math.ceil(length / hop), bands = [0, 1, 2].map(() => new Float64Array(frames));
  const levels = bands.map(() => new Float64Array(frames));
  const real = new Float64Array(size), imaginary = new Float64Array(size), spectrum = new Float64Array(size / 2), previous = new Float64Array(size / 2);
  const reverse = new Uint16Array(size), window = new Float64Array(size), cos = new Float64Array(size / 2), sin = new Float64Array(size / 2);
  for (let i = 0; i < size; i++) {
    let n = i, r = 0; for (let bit = 0; bit < 8; bit++) { r = (r << 1) | (n & 1); n >>= 1; }
    reverse[i] = r; window[i] = .5 - .5 * Math.cos(2 * Math.PI * i / (size - 1));
    if (i < size / 2) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = -Math.sin(2 * Math.PI * i / size); }
  }
  for (let frame = 0; frame < frames; frame++) {
    spectrum.fill(0);
    for (const signal of signals) {
      imaginary.fill(0);
      for (let i = 0; i < size; i++) real[reverse[i]] = (signal[frame * hop + i - size / 2] || 0) * window[i];
      for (let span = 2; span <= size; span *= 2) for (let start = 0; start < size; start += span) for (let j = 0; j < span / 2; j++) {
        const a = start + j, b = a + span / 2, phase = j * size / span;
        const x = real[b] * cos[phase] - imaginary[b] * sin[phase], y = real[b] * sin[phase] + imaginary[b] * cos[phase];
        real[b] = real[a] - x; imaginary[b] = imaginary[a] - y; real[a] += x; imaginary[a] += y;
      }
      for (let k = 1; k < spectrum.length; k++) spectrum[k] += (real[k] ** 2 + imaginary[k] ** 2) / signals.length;
    }
    const level = [0, 0, 0]; let strongestBin = 0;
    for (let k = 1; k < spectrum.length; k++) {
      const band = k * rate / size < 250 ? 0 : k * rate / size < 2000 ? 1 : 2;
      const value = Math.sqrt(spectrum[k]) / size;
      const reference = Math.max(previous[k - 1], previous[k], previous[k + 1] || 0);
      bands[band][frame] += Math.max(0, value - reference); level[band] += value;
      strongestBin = Math.max(strongestBin, value);
      spectrum[k] = value;
    }
    const total = level[0] + level[1] + level[2];
    for (let band = 0; band < 3; band++) {
      levels[band][frame] = level[band];
      if (bands[band][frame] < level[band] * .06 || level[band] < total * .12 || band !== 0 && strongestBin > total * .3) bands[band][frame] = 0;
    }
    previous.set(spectrum);
  }
  const ms = Math.max(1, Math.round(rate / 1000)), energy = new Float64Array(Math.ceil(length / ms));
  for (const signal of signals) for (let i = 0; i < signal.length; i++) energy[Math.floor(i / ms)] += signal[i] ** 2 / ms / signals.length;
  const envelope = energy.map((_, i) => {
    let sum = 0; for (let j = i - 7; j <= i + 7; j++) sum += energy[j] || 0;
    return sum / 15;
  });
  const candidates: { time: number; strength: number }[] = [];
  for (const [band, novelty] of bands.entries()) for (let i = 1; i < frames - 1; i++) {
    const value = novelty[i];
    if (value < .00001 || value < novelty[i - 1] || value <= novelty[i + 1]) continue;
    let sum = 0, peak = 0, levelPeak = 0;
    const from = Math.max(0, i - 40), to = Math.min(frames - 1, i + 40);
    for (let j = from; j <= to; j++) { sum += novelty[j]; peak = Math.max(peak, novelty[j]); levelPeak = Math.max(levelPeak, levels[band][j]); }
    if (value < levelPeak * .01 || value < sum / (to - from + 1) * (band === 1 ? 2.5 : 1.8) + peak * .08) continue;
    const center = Math.round(i * hop / ms), left = Math.max(1, center - 12), right = Math.min(envelope.length - 1, center + 24);
    let before = 0, after = 0;
    for (let j = 5; j <= 20; j++) { before += energy[center - j] || 0; after += energy[center + j] || 0; }
    if (after <= before * 1.08 + 1e-9) continue;
    let attack = left, slope = 0;
    for (let j = left; j <= right; j++) { const rise = envelope[j] - envelope[j - 1]; if (rise > slope) { slope = rise; attack = j; } }
    if (!slope) continue;
    let start = attack;
    const floor = Math.max(0, attack - 50);
    for (let j = floor; j < attack; j++) if (envelope[j] <= envelope[start]) start = j;
    const threshold = envelope[start] + (envelope[attack] - envelope[start]) * .04;
    while (start < attack && envelope[start] < threshold) start++;
    // Compensate the seven-bin lookahead of the centered energy envelope.
    candidates.push({ time: Math.min(Math.round((start + 7) * ms * 1000 / rate), Math.floor(length * 1000 / rate)), strength: value / Math.max(.00001, sum / (to - from + 1)) });
  }
  candidates.sort((a, b) => a.time - b.time);
  const beats: typeof candidates = [];
  for (const candidate of candidates) {
    const last = beats.at(-1);
    if (last && candidate.time - last.time < 60) { if (candidate.strength > last.strength) beats[beats.length - 1] = candidate; }
    else beats.push(candidate);
  }
  return beats.map(b => b.time);
}
