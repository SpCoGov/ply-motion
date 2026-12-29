export type BeatMode = 'pulse' | 'onsets';
type Onset = { time: number; strength: number };

// Score periodic attacks in overlapping sections so a tempo change doesn't shift
// every later marker. Keep the measured attack time, including the drummer's swing.
function mainBeats(points: Onset[]) {
  const result: Onset[] = [];
  for (let i = 0; i < points.length;) {
    const start = points[i].time, end = start + 10000;
    let from = i, to = i;
    while (from && points[from - 1].time >= start - 2000) from--;
    while (points[to]?.time < end + 2000) to++;
    while (points[i]?.time < end) i++;
    const section = points.slice(from, to);
    const votes = new Float64Array(1001);
    // Pairs spanning two beats also vote for the underlying pulse. Restrict
    // the search to 60–200 BPM to avoid following fast subdivisions.
    for (let a = 0; a < section.length; a++) for (let b = a + 1; b < section.length; b++) {
      const gap = section[b].time - section[a].time;
      if (gap > 2000) break;
      const weight = Math.min(section[a].strength, section[b].strength);
      if (gap >= 300 && gap <= 1000) votes[gap] += weight;
      if (gap >= 600) votes[Math.round(gap / 2)] += weight * .35;
    }
    const total = section.reduce((sum, point) => sum + point.strength, 0);
    let period = 0, best = 0;
    for (let t = 300; t <= 1000; t++) {
      let score = votes[t];
      for (let j = 1; j < 40; j++) score += ((votes[t - j] || 0) + (votes[t + j] || 0)) * (1 - j / 40);
      if (!score) continue;
      // Kick and snare may alternate in strength. At half tempo they have
      // opposite phases, while on the true pulse their contributions add.
      let x = 0, y = 0;
      for (const point of section) {
        const angle = (point.time - start) * 2 * Math.PI / t;
        x += point.strength * Math.cos(angle); y += point.strength * Math.sin(angle);
      }
      score *= .4 + Math.hypot(x, y) / total;
      // Break near-ties between a beat and its harmonics around 120 BPM.
      score *= 1 - .15 * Math.abs(Math.log2(t / 500));
      if (score > best) { period = t; best = score; }
    }
    let selected = section;
    if (period) {
      const tolerance = Math.min(55, period * .12);
      let phaseScore = total * .3;
      for (const anchor of section) {
        const matched: Onset[] = [];
        let score = 0, lastTick = -Infinity, lastScore = 0;
        for (const point of section) {
          const diff = point.time - anchor.time;
          const tick = Math.round(diff / period), error = Math.abs(diff - tick * period);
          if (error > tolerance) continue;
          const weight = point.strength * (1 - .5 * error / tolerance);
          if (tick === lastTick) {
            if (weight <= lastScore) continue;
            score -= lastScore; matched.pop();
          }
          lastTick = tick; lastScore = weight; score += weight;
          matched.push(point);
        }
        // Very short or irregular passages have no reliable grid.
        if (matched.length >= 4 && score > phaseScore) { selected = matched; phaseScore = score; }
      }
    }
    for (const point of selected) if (point.time >= start && point.time < end) result.push(point);
  }
  return result;
}

// Frequency-local increases suppress sustained notes; refine candidates to the attack, not its loudest peak.
export function detectBeats(channels: readonly Float32Array[], sampleRate: number, mode: BeatMode = 'pulse'): number[] {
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
  const candidates: Onset[] = [];
  for (const [band, novelty] of bands.entries()) for (let i = 0; i < frames - 1; i++) {
    const value = novelty[i];
    if (value < .00001 || value < (novelty[i - 1] || 0) || value <= novelty[i + 1]) continue;
    let sum = 0, peak = 0, levelPeak = 0;
    const from = Math.max(0, i - 40), to = Math.min(frames - 1, i + 40);
    for (let j = from; j <= to; j++) { sum += novelty[j]; peak = Math.max(peak, novelty[j]); levelPeak = Math.max(levelPeak, levels[band][j]); }
    if (value < levelPeak * .01 || value < sum / (to - from + 1) * (band === 1 ? 2.5 : 1.8) + peak * .08) continue;
    const center = Math.round(i * hop / ms), left = Math.max(1, center - 12), right = Math.min(envelope.length - 1, center + 24);
    let before = 0, after = 0;
    // Include the transient itself: a metronome click can be over in 1 ms.
    for (let j = 5; j <= 20; j++) before += energy[center - j] || 0;
    for (let j = -4; j <= 20; j++) after += energy[center + j] || 0;
    after *= 16 / 25;
    if (after <= before * 1.08 + 1e-9) continue;
    let attack = left, slope = 0;
    for (let j = left; j <= right; j++) { const rise = envelope[j] - envelope[j - 1]; if (rise > slope) { slope = rise; attack = j; } }
    if (!slope && center > 7) continue;
    let start = attack;
    const floor = Math.max(0, center - 16);
    for (let j = floor; j < attack; j++) if (envelope[j] <= envelope[start]) start = j;
    const threshold = envelope[start] + (envelope[attack] - envelope[start]) * .04;
    while (start < attack && envelope[start] < threshold) start++;
    // Compensate the seven-bin lookahead of the centered energy envelope.
    let onset = start + 7;
    if (center <= 12) {
      // The centered envelope cannot look back before the beginning of a file.
      for (let j = 0; j < onset; j++) if (energy[j] > after / 16 * .04) { onset = j; break; }
    }
    const time = Math.round(onset * ms * 1000 / rate);
    candidates.push({ time: Math.min(time, Math.floor(length * 1000 / rate)), strength: Math.sqrt(after - before) * [1.5, 1, .75][band] });
  }
  candidates.sort((a, b) => a.time - b.time);
  const beats: typeof candidates = [];
  for (const candidate of candidates) {
    const last = beats.at(-1);
    if (last && candidate.time - last.time < 60) { if (candidate.strength > last.strength) beats[beats.length - 1] = candidate; }
    else beats.push(candidate);
  }
  return (mode === 'pulse' ? mainBeats(beats) : beats).map(b => b.time);
}
