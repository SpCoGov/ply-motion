import type { VideoSettings } from './types.ts';

export function videoSettings(values: Partial<Record<keyof VideoSettings, unknown>>): VideoSettings {
  const keys = ['width', 'height', 'fps', 'crf', 'bitrate', 'speed'] as const;
  const settings = Object.fromEntries(keys.map(key => [key, Number(values[key])])) as Pick<VideoSettings, typeof keys[number]>;
  const { width, height, fps, crf, bitrate, speed } = settings;
  if (![width, height].every(n => Number.isInteger(n) && n >= 256 && n <= 3840 && n % 2 === 0) || width * height > 3840 * 2160)
    throw new Error('宽高须为 256–3840 的偶数，总像素不超过 3840×2160。');
  if (![24, 25, 30, 50, 60].includes(fps)) throw new Error('请选择支持的帧率。');
  if (!Number.isInteger(crf) || crf < 0 || crf > 40 || !Number.isInteger(bitrate) || bitrate < 0 || bitrate > 100000 || bitrate > 0 && bitrate < 500)
    throw new Error('画质须为 0–40；码率须为 0（自动）或 500–100000 kbps。');
  if (![.5, 1, 1.5, 2].includes(speed)) throw new Error('请选择支持的播放速度。');
  for (const key of ['showNames', 'showMove', 'showEvaluation'] as const)
    if (values[key] !== undefined && typeof values[key] !== 'boolean') throw new Error('视频显示选项须为布尔值。');
  return { ...settings, sound: !!values.sound, showNames: values.showNames !== false,
    showMove: values.showMove !== false, showEvaluation: values.showEvaluation === true };
}

// The encoder and its offline audio mix are bounded. Preview can sample longer timelines.
export const exportDurationError = (durationMs: number) => durationMs > 600000
  ? '单次导出最长 10 分钟，请缩短时间线或提高导出倍速。' : '';
