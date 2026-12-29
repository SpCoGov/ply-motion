import { tr } from '../../lib/i18n.ts';
import type { MouseEvent as ReactMouseEvent } from 'react';
import { Action, Divider, showContextMenu } from './context-menu';

type PlaybackActions = {
  playing: boolean; disabled?: boolean;
  toggle: () => void; start: () => void; step: (direction: number) => void;
} & ({ returnToEditor: () => void } | { settings: () => void; detach: () => void });

// The detached preview has its own document and sends transport commands to the editor.
export function showPreviewMenu(event: MouseEvent | ReactMouseEvent, actions: PlaybackActions) {
  const { playing, disabled, toggle, start, step } = actions;
  const detached = 'returnToEditor' in actions;
  showContextMenu(event, detached ? tr('preview.detached') : tr('panel.cameraPreview'), <>
    <Action icon={playing ? 'pause' : 'play_arrow'} label={playing ? tr('playback.pause') : tr('playback.play')} disabled={disabled} run={toggle} />
    <Action icon="first_page" label={tr('playback.toStart')} disabled={disabled} run={start} />
    <Action icon="skip_previous" label={tr('playback.previousFrame')} disabled={disabled} run={() => step(-1)} />
    <Action icon="skip_next" label={tr('playback.nextFrame')} disabled={disabled} run={() => step(1)} />
    <Divider />
    {detached ? <Action icon="undo" label={tr('preview.return')} run={actions.returnToEditor} /> : <>
      <Action icon="settings" label={tr('video.outputSettings')} run={actions.settings} />
      <Action icon="open_in_new" label={tr('preview.detached')} run={actions.detach} />
    </>}
  </>);
}
