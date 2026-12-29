import { materialIconMask, type MaterialIconName } from '../../lib/material-icons.ts';

export function MaterialIcon({ name, size }: { name: MaterialIconName; size?: number }) {
  return <span className="material-icon" data-icon={name} aria-hidden="true" style={{ maskImage: materialIconMask(name), width: size, height: size }} />;
}
