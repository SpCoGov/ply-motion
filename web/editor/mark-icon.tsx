import { tr, localizedTable } from '../lib/i18n.ts';
import type { Project, SquareMark } from '../lib/types.ts';

export const shapeNames = localizedTable(() => ({ fill: tr('marker.fill'), ring: tr('marker.circle'), border: tr('marker.box'), dot: tr('marker.dot'), cross: tr('marker.cross'), image: tr('overlay.image') }));
export type Shape = Exclude<SquareMark['shape'], 'image'>;

export function ShapeIcon({ shape }: { shape: Shape }) {
  return <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
    {shape === 'ring' && <circle cx="10" cy="10" r="7.5" />}
    {shape === 'dot' && <circle cx="10" cy="10" r="4" fill="currentColor" />}
    {shape === 'cross' && <path d="M4 4L16 16M16 4L4 16" strokeLinecap="round" strokeWidth="2.6" />}
    {(shape === 'border' || shape === 'fill') && <rect x="3" y="3" width="14" height="14" fill={shape === 'fill' ? 'currentColor' : 'none'} />}
  </svg>;
}

export function MarkIcon({ mark, project }: { mark: SquareMark; project: Project }) {
  if (mark.shape !== 'image') return <span style={{ color: mark.paint.color }}><ShapeIcon shape={mark.shape} /></span>;
  const source = project.edits.assets?.find(a => a.id === mark.assetId)?.source;
  return source?.kind === 'embedded' ? <img src={source.data} alt="" draggable={false} /> : null;
}
