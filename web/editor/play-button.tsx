import { togglePlaying } from '../app/transport.ts';
import { useEditor } from './store';
import { Button } from './ui/button';
import { playAction } from './ui/dom-button';

export function PlayButton({ context, size }: { context: string; size?: 'sm' }) {
  const playing = useEditor(s => s.playing);
  const { icon, label } = playAction(playing, context);
  return <Button icon={icon} size={size} title={label} aria-label={label} aria-pressed={playing} onClick={togglePlaying} />;
}
