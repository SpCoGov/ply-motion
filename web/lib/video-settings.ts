import { tr } from './i18n.ts';
import type { VideoSettings } from './types.ts';

export function videoSettings(values: Partial<Record<keyof VideoSettings, unknown>>): VideoSettings {
  const keys = ['width', 'height', 'fps', 'crf', 'bitrate', 'speed'] as const;
  const settings = Object.fromEntries(keys.map(key => [key, Number(values[key])])) as Pick<VideoSettings, typeof keys[number]>;
  const { width, height, fps, crf, bitrate, speed } = settings;
  if (![width, height].every(n => Number.isInteger(n) && n >= 256 && n <= 3840 && n % 2 === 0) || width * height > 3840 * 2160)
    throw new Error(tr('video.dimensionLimits'));
  if (![24, 25, 30, 50, 60].includes(fps)) throw new Error(tr('video.invalidFps'));
  if (!Number.isInteger(crf) || crf < 0 || crf > 40 || !Number.isInteger(bitrate) || bitrate < 0 || bitrate > 100000 || bitrate > 0 && bitrate < 500)
    throw new Error(tr('video.qualityLimits'));
  if (![.5, 1, 1.5, 2].includes(speed)) throw new Error(tr('video.invalidSpeed'));
  for (const key of ['showNames', 'showMove', 'showEvaluation'] as const)
    if (values[key] !== undefined && typeof values[key] !== 'boolean') throw new Error(tr('video.invalidFlags'));
  return { ...settings, sound: !!values.sound, showNames: values.showNames !== false,
    showMove: values.showMove !== false, showEvaluation: values.showEvaluation === true };
}

// The encoder and its offline audio mix are bounded. Preview can sample longer timelines.
export const exportDurationError = (durationMs: number) => durationMs > 600000
  ? tr('video.durationLimit') : '';
