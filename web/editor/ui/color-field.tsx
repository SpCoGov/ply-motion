import { useLayoutEffect, useRef } from 'react';
import { createStore } from 'zustand/vanilla';
import type { ColorPreview } from '../../lib/color-preview.ts';

export const previewColor = createStore<{ draft?: ColorPreview }>(() => ({}));

type Props = {
  label: string;
  value: string;
  disabled?: boolean;
  change: (color: string) => void;
  preview?: (color: string) => ColorPreview | void;
  reset?: () => void;
};

// React maps onChange to every input from the native color dialog. A native
// change commits the final value. Coalesce intermediate paints to one per frame.
export function ColorField(props: Props) {
  const ref = useRef<HTMLInputElement>(null), latest = useRef(props);
  useLayoutEffect(() => { latest.current = props; });
  useLayoutEffect(() => {
    const field = ref.current!, initial = props.value.toLowerCase();
    field.value = initial;
    let frame = 0, current: ColorPreview | undefined, active = false;
    const clear = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      if (current && previewColor.getState().draft === current) previewColor.setState({ draft: undefined });
      current = undefined;
      if (active) latest.current.reset?.();
      active = false;
    };
    const input = () => {
      if (frame || field.matches(':disabled')) return;
      active = true;
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (field.value === initial) { clear(); return; }
        const draft = latest.current.preview?.(field.value);
        if (draft) { current = draft; previewColor.setState({ draft }); }
      });
    };
    const commit = () => {
      const value = field.value;
      try {
        if (!field.matches(':disabled') && value !== initial) latest.current.change(value);
      } finally { clear(); }
    };
    const blur = () => { if (active) { clear(); field.value = initial; } };
    field.addEventListener('input', input);
    field.addEventListener('change', commit);
    field.addEventListener('blur', blur);
    return () => {
      clear();
      field.removeEventListener('input', input);
      field.removeEventListener('change', commit);
      field.removeEventListener('blur', blur);
    };
  }, [props.value, props.label, props.disabled]);
  return <input type="color" ref={ref} aria-label={props.label} defaultValue={props.value} disabled={props.disabled} />;
}
