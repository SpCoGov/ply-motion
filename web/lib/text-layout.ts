import type { Overlay, TextFormat } from './types.ts';
import { canvasFont, formattedRanges, lastGrapheme } from './text-format.ts';

export const alignedLeft = (o: Overlay, w: number) => o.align === 'center' ? -w / 2 : o.align === 'right' ? -w : 0;

type Fragment = {
  value: string; style: TextFormat; x: number; y: number; width: number; size: number; metrics: TextMetrics;
  font: string; spacing: string; stroke: number; underline?: { y: number; height: number };
};

// Measure once per immutable overlay. Fit an overlong line as a unit, so
// changing colour halfway through a line cannot apply the width limit twice.
export function layoutText(ctx: CanvasRenderingContext2D, o: Overlay, unit: number) {
  const rows: Fragment[][] = [[]];
  ctx.save();
  ctx.textBaseline = 'top'; ctx.textAlign = 'left';
  for (const { start, end, style } of formattedRanges(o)) {
    const size = style.fontSize * unit, font = canvasFont(style, size);
    const spacing = Math.max(-size * .45, style.letterSpacing * unit) + 'px';
    ctx.font = font; ctx.letterSpacing = spacing;
    const lines = o.text.slice(start, end).split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (i) rows.push([]);
      const value = lines[i];
      if (!value) continue;
      const row = rows[rows.length - 1], last = row.at(-1);
      const metrics = ctx.measureText(value);
      row.push({ value, style, x: last ? last.x + last.width : 0, y: 0, width: metrics.width, metrics,
        size, font, spacing, stroke: style.strokeWidth * unit });
    }
  }
  // Canvas includes tracking after the last glyph in the advance, even though
  // no glyph follows it. Keep the gap between styled runs, but remove it once
  // per line. Measure the actual gap since some scripts ignore letterSpacing.
  for (const row of rows) {
    const last = row.at(-1);
    if (!last || last.spacing === '0px') continue;
    const tail = lastGrapheme(last.value);
    ctx.font = last.font;
    ctx.letterSpacing = last.spacing;
    const spaced = ctx.measureText(tail).width;
    ctx.letterSpacing = '0px';
    last.width -= spaced - ctx.measureText(tail).width;
  }
  ctx.restore();

  let cursor = 0, left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const lines = rows.map(parts => {
    const last = parts.at(-1);
    const natural = last ? Math.max(0, last.x + last.width) : 0, width = Math.min(o.width * unit, natural);
    const scale = natural ? width / natural : 1, x = alignedLeft(o, width);
    const size = parts.length ? Math.max(...parts.map(p => p.size)) : o.fontSize * unit;
    const y = cursor;
    cursor += size * (o.lineHeight ?? 1.2);
    // Advances place the next fragment or line. Only painted ink contributes
    // to the selection and hit area, including overhangs, strokes and underlines.
    let l = Infinity, r = -Infinity, t = Infinity, b = -Infinity;
    const include = (x1: number, y1: number, x2: number, y2: number) => {
      l = Math.min(l, x + scale * x1);
      r = Math.max(r, x + scale * x2);
      t = Math.min(t, y + y1);
      b = Math.max(b, y + y2);
    };
    const baseline = Math.max(0, ...parts.map(p => -p.metrics.alphabeticBaseline));
    for (const part of parts) {
      const { metrics, stroke } = part;
      part.y = baseline ? baseline + metrics.alphabeticBaseline : (size - part.size) * .88;
      if (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent > 0) {
        include(part.x - metrics.actualBoundingBoxLeft - stroke, part.y - metrics.actualBoundingBoxAscent - stroke,
          part.x + metrics.actualBoundingBoxRight + stroke, part.y + metrics.actualBoundingBoxDescent + stroke);
      }
      if (part.style.underline && part.width) {
        const underline = { y: part.y + part.size * 1.03, height: part.size * .055 };
        part.underline = underline;
        include(part.x + Math.min(0, part.width), underline.y,
          part.x + Math.max(0, part.width), underline.y + underline.height);
      }
    }
    const visible = r > l && b > t;
    if (visible) {
      left = Math.min(left, l); right = Math.max(right, r);
      top = Math.min(top, t); bottom = Math.max(bottom, b);
    }
    return { parts, x, y, scale, visible, l, r, t, b };
  });

  if (left === Infinity) left = right = top = bottom = 0;
  return {
    left, top, width: right - left, height: bottom - top,
    contains: (x: number, y: number) => lines.some(line => line.visible && x >= line.l && x < line.r && y >= line.t && y < line.b),
    paint(target: CanvasRenderingContext2D) {
      target.textAlign = 'left'; target.textBaseline = 'top'; target.lineJoin = 'round';
      for (const line of lines) {
        if (!line.visible) continue;
        target.save(); target.translate(line.x, line.y); target.scale(line.scale, 1);
        for (const part of line.parts) {
          const { style, x, y, value, stroke, underline } = part;
          target.font = part.font; target.letterSpacing = part.spacing;
          if (stroke) {
            target.strokeStyle = style.strokeColor;
            target.lineWidth = stroke * 2;
            target.strokeText(value, x, y);
          }
          target.fillStyle = style.color;
          target.fillText(value, x, y);
          if (underline) target.fillRect(x, underline.y, part.width, underline.height);
        }
        target.restore();
      }
    },
  };
}
